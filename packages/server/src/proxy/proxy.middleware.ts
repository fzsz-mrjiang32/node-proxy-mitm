import type { NextFunction, Request, Response } from 'express';
import { Logger, type INestApplication } from '@nestjs/common';
import type { Rule, Site } from '@prisma/client';
import { AppConfigService } from '../config/app-config.service';
import { ProtocolService } from '../protocol/protocol.service';
import { RulesService } from '../rules/rules.service';
import { TrafficService } from '../traffic/traffic.service';
import { SessionsService } from '../traffic/sessions.service';
import { BannedService } from '../traffic/banned.service';
import { IdentityService } from '../traffic/identity.service';
import { buildUpstreamUrl } from '../common/ssrf';
import { normalizePath, sleep } from '../common/path';
import { fromJsonText, parseStringMap } from '../common/json-field';
import { applyJsonPatch } from '../common/json-patch';
import { pickClientIp } from '../common/client-ip';
import { lookupGeo } from '../common/ip-geo';
import { applyHeaderRewrite } from '../common/rewrite/header-rewrite';
import { runRewriteSteps } from '../common/rewrite/steps';
import type { ReqHeaderConfig, ResHeaderConfig, RewriteContext, RewriteStep, RewriteWorkspace } from '../common/rewrite/types';
import * as liveCredentials from '../common/live-credentials';
import { MASK } from '../common/redact';
import { requestUpstream } from './upstream-client';
import { SiteService, siteUpstreamBase, upstreamPathFor } from '../gateway/site.service';
import { IdentityRunnerService } from '../gateway/identity-runner.service';
import { IdentityModuleService } from '../gateway/identity-module.service';
import { PluginService } from '../plugins/plugin.service';
import { BannedIpService } from '../traffic/banned-ip.service';
import { UserGroupService } from '../traffic/user-group.service';

const ALLOWED_METHODS = new Set(['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS']);
/** 控制台自己的路径前缀（不含 consolePath，后者运行时注入） */
export const RESERVED_PREFIXES = ['/graphql', '/auth', '/raw', '/tools', '/health', '/ota', '/replay'];
const SKIP_REQUEST_HEADERS = new Set(['host', 'content-length', 'connection', 'transfer-encoding', 'accept-encoding']);
const SKIP_RESPONSE_HEADERS = new Set(['content-encoding', 'content-length', 'transfer-encoding', 'connection']);
const UPSTREAM_TIMEOUT_MS = 15_000;

interface SessionEnvelope {
  status?: number;
  msg?: string;
  data?: Record<string, unknown>;
}

/**
 * 根据错误判定上游错误类别。
 * node 原生错误一定带 code，比字符串匹配可靠得多，所以优先看 code。
 */
function classifyError(e: unknown): { type: string; message: string } {
  const msg = e instanceof Error ? e.message : String(e);
  const code = (e as NodeJS.ErrnoException)?.code ?? '';
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN' || msg.includes('ENOTFOUND') || msg.includes('getaddrinfo'))
    return { type: 'dns_failed', message: msg };
  if (code === 'ECONNREFUSED') return { type: 'conn_refused', message: msg };
  if (code === 'ETIMEDOUT' || code === 'ECONNRESET' || code === 'ABORT_ERR' || msg.toLowerCase().includes('timeout'))
    return { type: 'timeout', message: msg };
  if (
    code.startsWith('ERR_TLS') ||
    code === 'CERT_HAS_EXPIRED' ||
    code === 'DEPTH_ZERO_SELF_SIGNED_CERT' ||
    code === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' ||
    code === 'EPROTO' ||
    msg.includes('certificate')
  )
    return { type: 'tls_error', message: msg };
  if (msg.includes('blocked_by_scope') || msg.includes('SSRF')) return { type: 'ssrf_blocked', message: msg };
  return { type: 'upstream_error', message: msg };
}

function classifyKind(pathOnly: string, authPatterns: RegExp[]): 'log' | 'auth' | 'api' {
  if (/^boeyuLog(\/|$)/i.test(pathOnly)) return 'log';
  if (authPatterns.some((re) => re.test(pathOnly))) return 'auth';
  return 'api';
}

/**
 * 反向代理处理函数。
 *
 * 与旧版的区别：上游不再来自全局 AppConfig，而是按 (监听端口, Host) 解析站点；
 * 规则按站点作用域过滤；身份解析交给站点挂载的身份模块。
 * 未匹配到站点时，按 defaultProxy 决定走默认上游还是直接 404。
 */
export function createProxyMiddleware(app: INestApplication) {
  const logger = new Logger('Proxy');

  return async function proxy(req: Request, res: Response, next: NextFunction): Promise<void> {
    void next;
    const method = (req.method || 'GET').toUpperCase();
    if (!ALLOWED_METHODS.has(method)) {
      res.statusCode = 405;
      res.end();
      return;
    }

    const started = Date.now();
    const rawUrl = req.url ?? '/';
    const qIndex = rawUrl.indexOf('?');
    const urlPath = qIndex >= 0 ? rawUrl.slice(0, qIndex) : rawUrl;
    const queryString = qIndex >= 0 ? rawUrl.slice(qIndex + 1) : '';
    const queryOnly = urlPath;
    const pathOnly = normalizePath(urlPath);
    const queryParams = parseQuery(queryString);
    // 代理 handler 不经过 express，请求体要自己读
    const reqBodyBuf = await readBody(req);

    const rulesService = app.get(RulesService);
    const trafficService = app.get(TrafficService);
    const configService = app.get(AppConfigService);
    const protocol = app.get(ProtocolService);
    const sessions = app.get(SessionsService);
    const identity = app.get(IdentityService);
    const bannedService = app.get(BannedService);
    const siteService = app.get(SiteService);
    const identityRunner = app.get(IdentityRunnerService);

    const incomingHeaders = req.headers as Record<string, unknown>;
    const reqContentType = (req.headers['content-type'] as string | undefined) ?? null;
    const reqBodyText = reqBodyBuf.length > 0 ? reqBodyBuf.toString('utf8') : null;

    const clientIp = pickClientIp(req);
    // 归属查询不阻塞转发：响应发出后再 await（私网立即返回，公网失败静默）
    const geoPromise = clientIp ? lookupGeo(clientIp) : Promise.resolve(null);
    const localPort = (req.socket as { localPort?: number } | undefined)?.localPort ?? 0;

    // ---------- IP 封禁（早于站点解析与设备封禁） ----------
    // 插件未启用时完全跳过；判定异常按放行处理，绝不因封禁表故障中断流量。
    try {
      const plugins = app.get(PluginService);
      if (await plugins.isEnabled('security.ipban')) {
        const bannedIps = app.get(BannedIpService);
        if (await bannedIps.isBanned(clientIp)) {
          req.socket?.destroy();
          await trafficService.record({
            method,
            path: pathOnly,
            query: queryString || null,
            reqHeaders: incomingHeaders,
            reqBody: reqBodyBuf,
            reqContentType,
            status: 0,
            respHeaders: {},
            respBody: Buffer.alloc(0),
            respContentType: null,
            durationMs: Date.now() - started,
            matchedRuleId: null,
            upstreamUrl: null,
            clientIp,
            clientIpGeo: '',
            kind: 'api',
            siteId: null,
            siteName: null,
            note: 'ip_banned',
          });
          return;
        }
      }
    } catch (e) {
      logger.warn(`IP 封禁判定失败，按放行处理: ${String(e)}`);
    }

    // ---------- 站点解析 ----------
    let resolvedSite: Site | null = null;
    try {
      // 带上路径：同一域名下 /fzsz 与 /other 可以是两个站点
      const hit = await siteService.resolve(localPort, req.headers.host, pathOnly);
      resolvedSite = hit?.site ?? null;
    } catch (e) {
      logger.warn(`站点解析失败: ${String(e)}`);
    }

    const cfg = await configService.get();
    if (!resolvedSite && !cfg.defaultProxy) {
      res.statusCode = 404;
      res.setHeader('content-type', 'text/plain; charset=utf-8');
      res.end('no site configured for this host');
      return;
    }

    // 身份模块：站点绑定的模块 > 内置 boeyu 兼容模式
    const identityModules = app.get(IdentityModuleService);
    const effectiveMod = await identityModules.forSite(resolvedSite?.identityModuleId ?? null);

    const ctx = {
      headers: incomingHeaders,
      query: queryParams,
      body: reqBodyBuf.length > 0 ? reqBodyBuf : null,
      rawBodyText: reqBodyText ?? undefined,
      method,
      path: pathOnly,
    };
    const hint = identityRunner.inspect(effectiveMod, ctx);
    const kind = classifyKind(pathOnly, [/Login/i, /login/, /qrCode/]);

    // ---------- 封禁 ----------
    if (hint.deviceKey) {
      const banned = await bannedService.isBanned(hint.deviceKey);
      if (banned) {
        logger.warn(`已封禁设备请求被丢弃: ${hint.deviceKey} ${method} /${pathOnly}`);
        req.socket?.destroy();
        await trafficService.record({
          method,
          path: pathOnly,
          query: queryString || null,
          reqHeaders: incomingHeaders,
          reqBody: reqBodyBuf,
          reqContentType,
          status: 0,
          respHeaders: {},
          respBody: Buffer.alloc(0),
          respContentType: null,
          durationMs: Date.now() - started,
          matchedRuleId: null,
          upstreamUrl: null,
          clientIp,
          deviceKey: hint.deviceKey,
          userName: null,
          accountKey: hint.deviceKey,
          tokenHash: null,
          kind,
          siteId: resolvedSite?.id ?? null,
          siteName: resolvedSite?.name ?? null,
          note: 'device_banned',
        });
        return;
      }
    }

    const tokenHash = hint.token ? identity.hashToken(hint.token) : null;
    const known = hint.direct ?? identity.resolve({ deviceKey: hint.deviceKey, tokenHash });

    // 用户 ID：请求里带 uid / userId 时用它做账号线索（用户名留空）。
    // 以前这里 fallback 到 deviceKey，导致页面把 deviceKey 显示成「uid xxx」——两者不是一回事。
    const userKey = identity.extractUserKey(ctx);

    // 只泄露了 uid + deviceKey 的接口：把两者绑起来，后续同设备请求就能认出来
    if (userKey && !known && (hint.deviceKey || hint.token)) {
      identity.remember({
        deviceKey: hint.deviceKey,
        token: hint.token,
        accountKey: userKey,
        userName: null,
      });
    }

    const accountKeyOut = known?.accountKey ?? userKey ?? null;
    const deviceKeyOut = known?.deviceKey ?? hint.deviceKey ?? null;

    if (deviceKeyOut) void sessions.touchByDevice(deviceKeyOut, known?.userName ?? null, accountKeyOut);

    // ---------- 规则（按站点作用域过滤） ----------
    let matchedRules: Rule[] = [];
    try {
      // 用户组归属来自 Session.userGroupId（短 TTL 缓存）；
      // 求组失败按未识别处理，不阻断规则匹配。
      const userGroups = app.get(UserGroupService);
      const userGroupId = await userGroups.groupOfDevice(deviceKeyOut);
      matchedRules = await rulesService.matchAll(method, pathOnly, resolvedSite?.id ?? null, userGroupId);
    } catch (e) {
      logger.warn(`规则匹配失败，按透传处理: ${String(e)}`);
    }
    const t1 = Date.now();

    const mockRule = matchedRules.find((r) => r.action === 'mock') ?? null;
    const rewriteRules = matchedRules.filter((r) => r.action === 'rewrite');
    const firstRule = matchedRules.length > 0 ? matchedRules[0] : null;

    // ---------- mock ----------
    if (mockRule) {
      if (mockRule.delayMs && mockRule.delayMs > 0) await sleep(mockRule.delayMs);
      const status = mockRule.mockStatus ?? 200;
      const body = mockRule.mockBody ?? protocol.successJson();
      res.statusCode = status;
      res.setHeader('content-type', 'application/json; charset=utf-8');
      res.setHeader('content-length', String(Buffer.byteLength(body, 'utf8')));
      res.end(body);

      const mockLog = await trafficService.record({
        method,
        path: pathOnly,
        query: queryString || null,
        reqHeaders: incomingHeaders,
        reqBody: reqBodyBuf,
        reqContentType,
        status,
        respHeaders: { 'content-type': 'application/json; charset=utf-8' },
        respBody: Buffer.from(body, 'utf8'),
        respContentType: 'application/json',
        durationMs: Date.now() - started,
        matchedRuleId: firstRule?.id ?? null,
        upstreamUrl: null,
        timingRuleMs: t1 - started,
        timingUpstreamMs: 0,
        timingBodyMs: 0,
        reqSize: reqBodyBuf?.length ?? 0,
        respSize: Buffer.byteLength(body, 'utf8'),
        clientIp,
        timingDnsMs: 0,
        timingTcpMs: 0,
        timingTlsMs: 0,
        timingTtfbMs: 0,
        timingDownloadMs: 0,
        userName: known?.userName ?? null,
        accountKey: accountKeyOut,
        deviceKey: deviceKeyOut,
        tokenHash,
        kind,
        siteId: resolvedSite?.id ?? null,
        siteName: resolvedSite?.name ?? null,
        note: 'mock',
      });
      if (mockLog) liveCredentials.put(mockLog.id, { headers: toHeaderMap(incomingHeaders as Record<string, unknown>) });
      return;
    }

    // ---------- 上游地址 ----------
    const upstreamBase = resolvedSite ? siteUpstreamBase(resolvedSite) : cfg.upstreamBase;
    let target: URL;
    try {
      target = resolvedSite
        ? new URL(
            upstreamPathFor(resolvedSite, pathOnly) + (queryString ? `?${queryString}` : ''),
            ensureSlash(upstreamBase),
          )
        : buildUpstreamUrl(cfg.upstreamBase, pathOnly, queryString);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      logger.error(`目标地址非法: ${msg}`);
      sendJson(res, 400, { status: 400, msg: 'blocked_by_scope', data: null });
      await trafficService.record({
        method,
        path: pathOnly,
        query: queryString || null,
        reqHeaders: incomingHeaders,
        reqBody: reqBodyBuf,
        reqContentType,
        status: 400,
        respHeaders: {},
        respBody: Buffer.from('{"status":400}'),
        respContentType: 'application/json',
        durationMs: Date.now() - started,
        matchedRuleId: firstRule?.id ?? null,
        upstreamUrl: null,
        timingRuleMs: t1 - started,
        errorType: 'bad_target',
        errorMessage: msg,
        clientIp,
        userName: known?.userName ?? null,
        accountKey: accountKeyOut,
        deviceKey: deviceKeyOut,
        tokenHash,
        kind,
        siteId: resolvedSite?.id ?? null,
        siteName: resolvedSite?.name ?? null,
        note: 'bad_target',
      });
      return;
    }

    // ---------- 请求头 ----------
    let fwdHeaders: Record<string, string> = {};
    for (const [k, v] of Object.entries(req.headers)) {
      const key = k.toLowerCase();
      if (SKIP_REQUEST_HEADERS.has(key)) continue;
      if (Array.isArray(v)) fwdHeaders[key] = v.join(', ');
      else if (typeof v === 'string') fwdHeaders[key] = v;
    }
    fwdHeaders['accept-encoding'] = 'identity';

    // 网关标准转发头
    if (clientIp) fwdHeaders['x-forwarded-for'] = clientIp;
    // 以实际 socket 是否加密为准：both 模式下同一站点 80 明文 / 443 TLS 都会进来
    const incomingTls = Boolean((req.socket as { encrypted?: boolean } | undefined)?.encrypted);
    fwdHeaders['x-forwarded-proto'] = incomingTls ? 'https' : 'http';
    fwdHeaders['x-forwarded-host'] = String(req.headers.host ?? '');
    if (!resolvedSite || !resolvedSite.preserveHost) {
      fwdHeaders['host'] = target.host;
    }
    if (resolvedSite) {
      const extra = fromJsonText<Record<string, string>>(resolvedSite.extraHeaders, {});
      for (const [k, v] of Object.entries(extra)) {
        if (typeof v === 'string') fwdHeaders[k.toLowerCase()] = v;
      }
    }

    // ---------- 请求改写（头 + 步骤） ----------
    // 所有改写异常一律吞掉：改写是增强能力，绝不能打断转发。
    const allSteps = rewriteRules.flatMap((r) => parseRewriteSteps(r.rewriteSteps));
    const initialVars: Record<string, string> = {};
    for (const r of rewriteRules) Object.assign(initialVars, parseStringMap(r.rewriteVariables));
    const rewriteCtx: RewriteContext = {
      clientIp,
      method,
      path: pathOnly,
      query: queryParams,
      reqHeaders: toHeaderMap(req.headers as Record<string, unknown>),
      resHeaders: {},
      resBody: '',
      user: known
        ? { accountKey: known.accountKey, userName: known.userName, deviceKey: known.deviceKey }
        : null,
      vars: initialVars,
    };
    const reqWs: RewriteWorkspace = {
      reqHeaders: fwdHeaders,
      resHeaders: {},
      resBodyBuf: '',
      vars: initialVars,
    };
    try {
      for (const rwRule of rewriteRules) {
        const cfg = fromJsonText<ReqHeaderConfig | null>(rwRule.rewriteReqHeaders, null);
        if (cfg && typeof cfg === 'object' && cfg.mode) {
          reqWs.reqHeaders = applyHeaderRewrite(reqWs.reqHeaders, cfg, rewriteCtx, 'req');
        }
      }
      runRewriteSteps(
        allSteps.filter(isRequestStep),
        reqWs,
        rewriteCtx,
      );
    } catch (e) {
      logger.warn(`请求改写失败，按原头转发: ${String(e)}`);
    }
    fwdHeaders = reqWs.reqHeaders;
    rewriteCtx.reqHeaders = fwdHeaders;

    const reqBodyRule = [...rewriteRules].reverse().find((r) => r.rewriteReqBody != null && r.rewriteReqBody !== '');
    let effectiveReqBody = reqBodyBuf;
    if (reqBodyRule && reqBodyRule.rewriteReqBody) {
      effectiveReqBody = Buffer.from(reqBodyRule.rewriteReqBody, 'utf8');
    }
    if (method !== 'GET' && method !== 'HEAD') {
      fwdHeaders['content-length'] = String(effectiveReqBody?.length ?? 0);
    }

    const t2 = Date.now();
    let up: Awaited<ReturnType<typeof requestUpstream>>;
    try {
      up = await requestUpstream(target, {
        method,
        headers: fwdHeaders,
        body: method === 'GET' || method === 'HEAD' ? null : (effectiveReqBody ?? null),
        timeoutMs: UPSTREAM_TIMEOUT_MS,
        servername: resolvedSite?.preserveHost ? String(req.headers.host ?? '').split(':')[0] : undefined,
      });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      const err = classifyError(e);
      logger.error(`上游请求失败 ${target.href}: ${msg}`);
      sendJson(res, 502, { status: 502, msg: 'upstream_error', data: null });
      await trafficService.record({
        method,
        path: pathOnly,
        query: queryString || null,
        reqHeaders: incomingHeaders,
        reqBody: reqBodyBuf,
        reqContentType,
        status: 502,
        respHeaders: {},
        respBody: Buffer.from('{"status":502,"msg":"upstream_error"}'),
        respContentType: 'application/json',
        durationMs: Date.now() - started,
        matchedRuleId: firstRule?.id ?? null,
        upstreamUrl: target.href,
        timingRuleMs: t1 - started,
        timingUpstreamMs: Date.now() - t2,
        reqSize: reqBodyBuf?.length ?? 0,
        respSize: 0,
        errorType: err.type,
        errorMessage: msg,
        clientIp,
        timingDnsMs: 0,
        timingTcpMs: 0,
        timingTlsMs: 0,
        timingTtfbMs: 0,
        timingDownloadMs: 0,
        userName: known?.userName ?? null,
        accountKey: accountKeyOut,
        deviceKey: deviceKeyOut,
        tokenHash,
        kind,
        siteId: resolvedSite?.id ?? null,
        siteName: resolvedSite?.name ?? null,
        note: 'upstream_error',
      });
      return;
    }

    const buf = up.body;
    const respContentType = typeof up.headers['content-type'] === 'string' ? up.headers['content-type'] : null;

    // ---------- 响应改写（按 priority 链式叠加） ----------
    let outBuf = buf;
    let skippedNonJson = false;
    if (rewriteRules.length > 0) {
      const isJson = (respContentType ?? '').toLowerCase().includes('json');
      if (!isJson) {
        skippedNonJson = true;
      } else {
        for (const rwRule of rewriteRules) {
          try {
            let current = outBuf;
            const jsonPatch = fromJsonText<Record<string, unknown> | null>(rwRule.rewriteJsonPatch, null);
            if (jsonPatch && Object.keys(jsonPatch).length > 0) {
              const patched = applyJsonPatch(current, jsonPatch);
              if (patched) current = patched;
            }
            const shallowPatch = fromJsonText<Record<string, unknown>>(rwRule.rewritePatch, {});
            if (Object.keys(shallowPatch).length > 0) {
              const parsed = JSON.parse(current.toString('utf8')) as Record<string, unknown>;
              current = Buffer.from(JSON.stringify({ ...parsed, ...shallowPatch }), 'utf8');
            }
            outBuf = current;
          } catch (e) {
            skippedNonJson = true;
            logger.warn(`规则 ${rwRule.id} rewrite 解析失败: ${String(e)}`);
          }
        }
      }
    }

    // 登录失效码改写
    let loginExpiredRewritten = false;
    if (cfg.loginExpiredStatus != null && (respContentType ?? '').toLowerCase().includes('json')) {
      try {
        const parsed = JSON.parse(outBuf.toString('utf8')) as SessionEnvelope;
        if (parsed.status === cfg.loginExpiredStatus) {
          parsed.msg = cfg.loginExpiredMessage ?? protocol.envelope.loginExpired.msg;
          outBuf = Buffer.from(JSON.stringify(parsed), 'utf8');
          loginExpiredRewritten = true;
        }
      } catch {
        /* 非 JSON */
      }
    }

    // ---------- 身份补全（用上游原始响应，不用改写后的） ----------
    let resolvedIdentity = known;
    if ((respContentType ?? '').includes('json')) {
      try {
        const env = JSON.parse(buf.toString('utf8')) as SessionEnvelope;
        const hitIdentity = identityRunner.onJsonResponse(effectiveMod, ctx, env, {
          token: hint.token,
          deviceKey: hint.deviceKey,
          isSessionEndpoint: protocol.isSessionEndpoint(pathOnly),
          isStrategy: /getUserStrategy/i.test(pathOnly),
        });
        if (hitIdentity) resolvedIdentity = hitIdentity;
      } catch {
        /* 非 JSON */
      }
    }

    // 登录会话落库（响应发出后再写，不占客户端等待）
    let loginSession: { accountKey: string; userName: string | null; deviceKey: string | null; token: string | null } | null =
      null;
    if (protocol.isSessionEndpoint(pathOnly) && (respContentType ?? '').includes('json')) {
      try {
        const env = JSON.parse(buf.toString('utf8')) as SessionEnvelope;
        loginSession = identityRunner.loginRecord(effectiveMod, env, { token: hint.token, deviceKey: hint.deviceKey });
      } catch {
        /* 非 JSON */
      }
    }

    // ---------- 响应改写（头 + 步骤） ----------
    // 先把上游头收集为纯字符串映射，setHeader 之前完成改写，最后统一重算 content-length。
    const resHeadersRaw: Record<string, string> = {};
    for (const [k, v] of Object.entries(up.headers)) {
      const key = k.toLowerCase();
      if (SKIP_RESPONSE_HEADERS.has(key) || key === 'set-cookie') continue;
      if (v === undefined) continue;
      resHeadersRaw[key] = Array.isArray(v) ? v.join(', ') : String(v);
    }
    const setCookies = up.headers['set-cookie'];
    const cookieList = setCookies ? (Array.isArray(setCookies) ? setCookies : [setCookies]) : null;

    const resWs: RewriteWorkspace = {
      reqHeaders: fwdHeaders,
      resHeaders: resHeadersRaw,
      resBodyBuf: outBuf.toString('utf8'),
      vars: reqWs.vars,
    };
    rewriteCtx.resHeaders = resHeadersRaw;
    rewriteCtx.resBody = resWs.resBodyBuf;
    rewriteCtx.vars = resWs.vars;
    try {
      for (const rwRule of rewriteRules) {
        const cfg = fromJsonText<ResHeaderConfig | null>(rwRule.rewriteResHeaders, null);
        if (cfg && typeof cfg === 'object' && cfg.mode) {
          resWs.resHeaders = applyHeaderRewrite(resWs.resHeaders, cfg, rewriteCtx, 'res');
        }
      }
      runRewriteSteps(allSteps.filter(isResponseStep), resWs, rewriteCtx);
      rewriteCtx.resBody = resWs.resBodyBuf;
      outBuf = Buffer.from(resWs.resBodyBuf, 'utf8');
    } catch (e) {
      logger.warn(`响应改写失败，按原样回写: ${String(e)}`);
    }
    const respHeadersOut = resWs.resHeaders;

    // ---------- 回写 ----------
    res.statusCode = up.status;
    for (const [k, v] of Object.entries(respHeadersOut)) {
      res.setHeader(k, v);
    }
    // cookie 由代理原样透传，不受头改写影响
    if (cookieList) {
      res.setHeader('set-cookie', cookieList);
      respHeadersOut['set-cookie'] = cookieList.join('; ');
    }
    res.setHeader('content-length', String(outBuf.length));
    res.end(outBuf);

    const t4 = Date.now();

    if (loginSession) {
      try {
        await sessions.upsertActive({
          accountKey: loginSession.accountKey,
          userName: loginSession.userName,
          deviceKey: loginSession.deviceKey,
          token: loginSession.token ? MASK : null,
          source: 'client',
        });
      } catch (e) {
        logger.warn(`会话记录失败: ${String(e)}`);
      }
    }

    const geo = await geoPromise;
    const log = await trafficService.record({
      method,
      path: pathOnly,
      query: queryString || null,
      reqHeaders: incomingHeaders,
      reqBody: reqBodyBuf,
      reqContentType,
      status: up.status,
      respHeaders: respHeadersOut,
      respBody: outBuf,
      respContentType,
      durationMs: t4 - started,
      matchedRuleId: firstRule?.id ?? null,
      upstreamUrl: target.href,
      timingRuleMs: t1 - started,
      timingUpstreamMs: up.timing.totalMs,
      timingBodyMs: up.timing.downloadMs,
      reqSize: reqBodyBuf?.length ?? 0,
      respSize: outBuf.length,
      clientIp,
      clientIpGeo: geo ? `${geo.country}${geo.region ? ' ' + geo.region : ''}${geo.city ? ' ' + geo.city : ''}`.trim() : '',
      upstreamIp: up.remoteIp,
      upstreamPort: up.remotePort,
      httpVersion: up.httpVersion,
      tlsVersion: up.tlsVersion,
      timingDnsMs: up.timing.dnsMs,
      timingTcpMs: up.timing.tcpMs,
      timingTlsMs: up.timing.tlsMs,
      timingTtfbMs: up.timing.ttfbMs,
      timingDownloadMs: up.timing.downloadMs,
      userName: resolvedIdentity?.userName ?? null,
      accountKey: resolvedIdentity?.accountKey ?? accountKeyOut,
      deviceKey: resolvedIdentity?.deviceKey ?? deviceKeyOut,
      tokenHash,
      kind,
      siteId: resolvedSite?.id ?? null,
      siteName: resolvedSite?.name ?? null,
      note: skippedNonJson
        ? 'skipped_non_json'
        : loginExpiredRewritten
          ? 'login_expired_rewritten'
          : rewriteRules.length > 1
            ? `rewrite×${rewriteRules.length}`
            : undefined,
    });
    // 活凭证只进内存（30min LRU），供 R4 重放预填与 R12 踢人复用；绝不落库明文
    if (log) {
      try {
        const auth = typeof incomingHeaders.authorization === 'string' ? incomingHeaders.authorization : null;
        liveCredentials.put(log.id, { headers: toHeaderMap(incomingHeaders as Record<string, unknown>), token: auth });
      } catch (e) {
        logger.warn(`活凭证缓存失败: ${String(e)}`);
      }
    }

    logger.debug(
      `${method} ${queryOnly} -> ${up.status} (${Date.now() - started}ms, site=${resolvedSite?.name ?? 'default'})`,
    );
  };
}

/** express IncomingHttpHeaders → 纯字符串映射（数组取第一项） */
function toHeaderMap(headers: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers ?? {})) {
    const lower = key.toLowerCase();
    if (lower === '__proto__' || lower === 'constructor' || lower === 'prototype') continue;
    if (typeof value === 'string') out[lower] = value;
    else if (Array.isArray(value) && typeof value[0] === 'string') out[lower] = value[0];
  }
  return out;
}

/** 从规则 JSON 文本解析步骤数组；非法元素直接过滤 */
function parseRewriteSteps(raw: string | null | undefined): RewriteStep[] {
  const parsed = fromJsonText<unknown>(raw, []);
  if (!Array.isArray(parsed)) return [];
  return parsed.filter((s): s is RewriteStep => !!s && typeof s === 'object' && typeof (s as { op?: unknown }).op === 'string');
}

/** 请求阶段跑：变量、延迟、请求头步骤、body 步骤 */
function isRequestStep(step: RewriteStep): boolean {
  if (step.op === 'setVar' || step.op === 'delay' || step.op === 'jsonPath') return true;
  return 'dir' in step && step.dir === 'req';
}

/** 响应阶段跑：响应头步骤、body 步骤（setVar/delay 已在请求阶段执行） */
function isResponseStep(step: RewriteStep): boolean {
  if (step.op === 'jsonPath') return true;
  return 'dir' in step && step.dir === 'res';
}

/** 原生 ServerResponse 没有 express 的 status/json，这里补一个 */
function sendJson(res: Response, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.statusCode = status;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('content-length', String(Buffer.byteLength(text, 'utf8')));
  res.end(text);
}

function ensureSlash(base: string): string {
  return base.endsWith('/') ? base : base + '/';
}

/** 轻量 query 解析（不引 qs，代理只用到一层键值） */
function parseQuery(raw: string): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  if (!raw) return out;
  for (const pair of raw.split('&')) {
    if (!pair) continue;
    const eq = pair.indexOf('=');
    const k = decodeURIComponent(eq >= 0 ? pair.slice(0, eq) : pair);
    const v = eq >= 0 ? decodeURIComponent(pair.slice(eq + 1)) : '';
    if (!k) continue;
    const prev = out[k];
    if (prev === undefined) out[k] = v;
    else if (Array.isArray(prev)) prev.push(v);
    else out[k] = [prev, v];
  }
  return out;
}

/** 读取请求体；express 已解析过就直接复用 */
async function readBody(req: Request): Promise<Buffer> {
  const cached = (req as Request & { body?: unknown }).body;
  if (Buffer.isBuffer(cached)) return cached;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string));
  }
  return Buffer.concat(chunks);
}
