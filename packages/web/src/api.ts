import { hmacSha256Hex, randomNonce, sha256Hex } from './utils/hmac';
import { CONSOLE_BASE, withBase } from './base';
import type {
  DnsRecord,
  DnsRecordInput,
  DnsZone,
  GenerateStepInput,
  IpIdentityRange,
  IpIdentityRow,
  JsonSample,
  ReplayInput,
  ReplayResult,
  RewritePreview,
  RuleAssetUploadResult,
  StepPreview,
} from './types';

/**
 * 兼容旧引用：时间 / 字节格式化工具仍可从 api.ts 导入
 * （实现放在 utils/time.ts，便于跨层复用）。
 */
export { formatBytes, formatMs, formatRelative, formatTime } from './utils/time';

export class ApiError extends Error {
  status: number;

  constructor(message: string, status = 0) {
    super(message);
    this.status = status;
  }
}

interface SessionHooks {
  /** 当前会话签名密钥（由 auth store 注入；其持久化在 sessionStorage） */
  getSignKey: () => string | null;
  /** 401 时清空登录态并跳登录页（同时清掉 sessionStorage 里的密钥） */
  onUnauthorized: () => void;
}

let hooks: SessionHooks = {
  getSignKey: () => null,
  onUnauthorized: () => undefined,
};

/**
 * 由 auth store 在初始化时注入。用 hook 而不是直接 import store，
 * 避免 api ⇄ store 的循环依赖。
 */
export function setSessionHooks(next: SessionHooks): void {
  hooks = next;
}

/** 豁免签名的路径（登录前没有 signKey；/raw 供浏览器直接下载） */
const HMAC_EXEMPT_PATHS: readonly string[] = ['/health', '/auth/login', '/raw'];

function isHmacExempt(pathname: string): boolean {
  // 去掉控制台前缀后再比对（服务端的豁免规则也是按去前缀后的路径判定）
  const p =
    CONSOLE_BASE && (pathname === CONSOLE_BASE || pathname.startsWith(`${CONSOLE_BASE}/`))
      ? pathname.slice(CONSOLE_BASE.length) || '/'
      : pathname;
  return HMAC_EXEMPT_PATHS.some((e) => p === e || p.startsWith(`${e}/`));
}

export interface AuthFetchOptions {
  /** 静默模式：401 不触发全局跳转（用于探测登录态） */
  silent?: boolean;
}

/**
 * 控制台统一请求入口。
 *
 * - 自动带 cookie（credentials: include）
 * - 若持有 signKey（store 内存态，刷新后来自 sessionStorage）且路径不在豁免列表，
 *   计算 HMAC 并追加三个头
 * - 401 时清空登录态与本地密钥并跳登录页（silent 除外）
 */
export async function authFetch(
  input: string,
  init: RequestInit = {},
  opts: AuthFetchOptions = {},
): Promise<Response> {
  // 控制台所有请求都带前缀（/_console），签名也用带前缀的完整路径
  const url = new URL(withBase(input), location.origin);
  const headers = new Headers(init.headers ?? {});
  const method = (init.method ?? 'GET').toUpperCase();
  const signKey = hooks.getSignKey();

  if (signKey && !isHmacExempt(url.pathname)) {
    const timestamp = String(Date.now());
    const nonce = randomNonce();
    // 只对字符串 body 签名；GraphQL / replay 都是序列化后的 JSON 字符串
    const rawBody = typeof init.body === 'string' ? init.body : '';
    const stringToSign = `${method}\n${url.pathname}\n${timestamp}\n${nonce}\n${sha256Hex(rawBody)}`;
    headers.set('x-timestamp', timestamp);
    headers.set('x-nonce', nonce);
    headers.set('x-signature', hmacSha256Hex(signKey, stringToSign));
  }

  const res = await fetch(`${url.pathname}${url.search}`, {
    credentials: 'include',
    ...init,
    method,
    headers,
  });

  if (res.status === 401 && !opts.silent && !isHmacExempt(url.pathname)) {
    hooks.onUnauthorized();
  }
  return res;
}

interface GraphQLResponse<T> {
  data?: T;
  errors?: Array<{ message: string; extensions?: { code?: string } }>;
}

/** 执行一次 GraphQL 查询 / 变更 */
export async function gql<T>(query: string, variables?: Record<string, unknown>): Promise<T> {
  const body = JSON.stringify({ query, variables });
  const res = await authFetch('/graphql', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body,
  });

  if (res.status === 401) throw new ApiError('unauthorized', 401);

  let json: GraphQLResponse<T>;
  try {
    json = (await res.json()) as GraphQLResponse<T>;
  } catch {
    throw new ApiError(`HTTP ${res.status}`, res.status);
  }

  if (json.errors?.length) {
    const code = json.errors[0].extensions?.code;
    if (code === 'UNAUTHENTICATED') hooks.onUnauthorized();
    throw new ApiError(json.errors[0].message, res.status);
  }
  if (!json.data) throw new ApiError(`HTTP ${res.status}`, res.status);
  return json.data;
}

/** 批量查询的一项：query 必须是 query（不支持 mutation 合批） */
export interface BatchQueryItem {
  query: string;
  variables?: Record<string, unknown>;
}

/** 按顶层逗号切分（GraphQL 变量定义里的 `[ID!]!` 不含逗号，简单实现足够） */
function splitTopLevel(text: string, sep: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let buf = '';
  for (const ch of text) {
    if (ch === '(' || ch === '[' || ch === '{') depth += 1;
    if (ch === ')' || ch === ']' || ch === '}') depth -= 1;
    if (ch === sep && depth === 0) {
      out.push(buf);
      buf = '';
    } else {
      buf += ch;
    }
  }
  if (buf.trim()) out.push(buf);
  return out;
}

/**
 * 合并多个只读查询为一次 HTTP 请求。
 *
 * 为什么需要：控制台一屏往往要同时拉 stats / config / 列表，
 * 逐个 POST 会在弱网下串行排队（HTTP/1.1 同域 6 连接），首屏明显变慢。
 * 这里把每个查询的顶层字段加别名 `b0/b1/...`，变量统一加前缀后拼成一个
 * `query Batch(...)`，服务端一次解析执行，前端再按顺序拆回。
 *
 * 约束：只支持 query；每个 document 只能有一个顶层选择集（常规写法）；
 * 不改变各字段原有的参数与变量类型。
 */
export async function gqlBatch<T extends unknown[] = unknown[]>(items: BatchQueryItem[]): Promise<T> {
  if (items.length === 0) return [] as unknown as T;
  if (items.length === 1) {
    return [await gql(items[0].query, items[0].variables)] as unknown as T;
  }
  const defs: string[] = [];
  const fields: string[] = [];
  const vars: Record<string, unknown> = {};

  items.forEach((item, i) => {
    const q = item.query.trim();
    const brace = q.indexOf('{');
    if (brace < 0) throw new ApiError('批量查询格式不合法');
    const header = q.slice(0, brace);
    const body = q.slice(brace + 1, q.lastIndexOf('}'));
    let bodyText = body;
    const defMatch = header.match(/\(([\s\S]*)\)\s*$/);
    if (defMatch) {
      for (const raw of splitTopLevel(defMatch[1], ',')) {
        const m = raw.trim().match(/^\$(\w+)\s*:\s*([\s\S]+)$/);
        if (!m) continue;
        const [, name, type] = m;
        const alias = `b${i}_${name}`;
        defs.push(`$${alias}: ${type.trim()}`);
        bodyText = bodyText.replace(new RegExp(`\\$${name}\\b`, 'g'), `$${alias}`);
        vars[alias] = item.variables?.[name] ?? null;
      }
    }
    // 别名后必须直接跟字段：b0: ipIdentities(...) { ... }
    // 之前写成 b0: { ... } 是非法文档，会报 "Expected Name, found '{'"
    fields.push(`b${i}: ${bodyText.trim()}`);
  });

  const doc = `query Batch(${defs.join(', ')}) {\n${fields.join('\n')}\n}`;
  const data = await gql<Record<string, unknown>>(doc, vars);
  return items.map((_, i) => data[`b${i}`]) as unknown as T;
}

export interface LoginResponse {
  ok: boolean;
  expiresIn: number;
  signKey: string;
}

/**
 * 登录：返回 signKey，由 auth store 写入 sessionStorage（刷新可复用）。
 * 登录接口本身豁免签名。
 */
export async function loginRequest(password: string): Promise<LoginResponse> {
  const res = await fetch(withBase('/auth/login'), {
    method: 'POST',
    credentials: 'include',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ password }),
  });
  const data = (await res.json().catch(() => ({}))) as {
    msg?: string;
    message?: string;
    ok?: boolean;
    expiresIn?: number;
    signKey?: string;
  };
  if (!res.ok) throw new ApiError(data.msg ?? data.message ?? `HTTP ${res.status}`, res.status);
  if (!data.signKey) throw new ApiError('missing signKey', res.status);
  return { ok: true, expiresIn: data.expiresIn ?? 0, signKey: data.signKey };
}

/** 登出：撤销服务端会话（失败忽略，前端照样清状态） */
export async function logoutRequest(): Promise<void> {
  try {
    await authFetch('/auth/logout', { method: 'POST' }, { silent: true });
  } catch {
    /* 网络异常时忽略 */
  }
}

/** 探测登录态（静默：401 不跳转） */
export async function meRequest(): Promise<boolean> {
  try {
    const res = await authFetch('/auth/me', { method: 'GET' }, { silent: true });
    return res.ok;
  } catch {
    return false;
  }
}

/** 取重放预填头：30min 内返回真实头，过期返回脱敏头（complete=false） */
export async function replayHeaders(
  id: string,
): Promise<{ headers: Record<string, string>; complete: boolean }> {
  const res = await authFetch(`/replay/${encodeURIComponent(id)}/headers`, { method: 'GET' });
  const data = (await res.json().catch(() => ({}))) as {
    headers?: Record<string, string>;
    complete?: boolean;
    msg?: string;
  };
  if (!res.ok) throw new ApiError(data.msg ?? `HTTP ${res.status}`, res.status);
  return { headers: data.headers ?? {}, complete: data.complete === true };
}

/** 重放一次请求（POST /replay，自动签名） */
export async function replayRequest(input: ReplayInput): Promise<ReplayResult> {
  const res = await authFetch('/replay', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  });
  const data = (await res.json().catch(() => ({}))) as Partial<ReplayResult> & { msg?: string };
  if (!res.ok) throw new ApiError(data.msg ?? `HTTP ${res.status}`, res.status);
  return data as ReplayResult;
}

/* ---------------------------- 可视化改写工具 ---------------------------- */

/** 取该规则最近一次命中的 JSON 响应作为样例（样例全部来自真实流量） */
export async function ruleJsonSample(ruleId: string, pathContains?: string): Promise<JsonSample> {
  const filter = typeof pathContains === 'string' ? pathContains.trim() : '';
  const data = await gql<{ ruleJsonSample: JsonSample }>(
    `query RuleJsonSample($ruleId: ID!, $pathContains: String) {
      ruleJsonSample(ruleId: $ruleId, pathContains: $pathContains) {
        ok body contentType capturedAt trafficId
      }
    }`,
    { ruleId, pathContains: filter === '' ? null : filter },
  );
  return data.ruleJsonSample;
}

/** 按样例 + 点路径生成一条 jsonPath 改写步骤（服务端纯计算，不落库） */
export async function generateRewriteStep(input: GenerateStepInput): Promise<StepPreview> {
  const data = await gql<{ generateRewriteStep: StepPreview }>(
    `mutation GenerateRewriteStep($input: JsonStepInput!) {
      generateRewriteStep(input: $input) { ok step patched error }
    }`,
    {
      input: {
        jsonSample: input.jsonSample,
        path: input.path,
        valueMode: input.valueMode || 'literal',
        value: input.value ?? '',
      },
    },
  );
  return data.generateRewriteStep;
}

/**
 * 追加一条改写步骤到规则。
 * mode='replace' 表示整组替换；服务端会把 rewriteMode 提升为 STEPS。
 */
export async function appendRewriteStep(
  ruleId: string,
  step: string,
  mode: 'append' | 'replace' = 'append',
): Promise<boolean> {
  const data = await gql<{ appendRewriteStep: boolean }>(
    `mutation AppendRewriteStep($ruleId: ID!, $step: String!, $mode: String) {
      appendRewriteStep(ruleId: $ruleId, step: $step, mode: $mode)
    }`,
    { ruleId, step, mode },
  );
  return data.appendRewriteStep;
}

/** 用给定样例跑一遍整组步骤，返回改写前后的 JSON 文本 */
export async function previewRewrite(ruleId: string, jsonSample: string): Promise<RewritePreview> {
  const data = await gql<{ previewRewrite: RewritePreview }>(
    `mutation PreviewRewrite($ruleId: ID!, $jsonSample: String!) {
      previewRewrite(ruleId: $ruleId, jsonSample: $jsonSample) { ok before after stepsApplied error }
    }`,
    { ruleId, jsonSample },
  );
  return data.previewRewrite;
}

/**
 * 上传规则响应文件（base64）。
 * 路径为相对控制台根，authFetch 内部已拼 withBase，因此不要再自己加前缀。
 */
export async function uploadRuleAsset(filename: string, base64: string): Promise<RuleAssetUploadResult> {
  const res = await authFetch('/rule-asset/upload', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ filename, base64 }),
  });
  const data = (await res.json().catch(() => ({}))) as Partial<RuleAssetUploadResult> & { msg?: string };
  if (!res.ok) throw new ApiError(data.msg ?? `HTTP ${res.status}`, res.status);
  return {
    ok: data.ok === true,
    name: typeof data.name === 'string' ? data.name : '',
    size: typeof data.size === 'number' ? data.size : 0,
    contentType: typeof data.contentType === 'string' ? data.contentType : '',
  };
}

/** 复制文本：优先 Clipboard API，非 secure context 回退 execCommand */export async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', 'true');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    document.body.removeChild(ta);
  }
}

/** 触发浏览器下载 */
export function downloadText(filename: string, content: string, type = 'application/json'): void {
  const blob = new Blob([content], { type });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  URL.revokeObjectURL(a.href);
}

/* ---------------------------- IP 身份 ---------------------------- */

/** IP 身份列表（聚合在后端完成，前端只负责展示） */
export async function fetchIpIdentities(params: {
  range?: IpIdentityRange;
  keyword?: string;
  onlyBound?: boolean;
  take?: number;
}): Promise<IpIdentityRow[]> {
  const data = await gql<{ ipIdentities: IpIdentityRow[] }>(
    `query IpIdentities($range: String, $keyword: String, $onlyBound: Boolean, $take: Int) {
      ipIdentities(range: $range, keyword: $keyword, onlyBound: $onlyBound, take: $take) {
        ip count lastSeen geo userName accountKey banned banExpiresAt
      }
    }`,
    {
      range: params.range ?? null,
      keyword: params.keyword && params.keyword.trim() ? params.keyword.trim() : null,
      onlyBound: params.onlyBound === true,
      take: typeof params.take === 'number' ? params.take : null,
    },
  );
  return data.ipIdentities;
}

/** 封禁 IP（复用网关页已有的 banIp mutation）；method: drop=丢弃连接 / status403=返回 403，缺省用全局默认 */
export async function banIp(ip: string, reason?: string, method?: string): Promise<boolean> {
  const data = await gql<{ banIp: { id: string } | null }>(
    `mutation BanIp($ip: String!, $reason: String, $method: String) { banIp(ip: $ip, reason: $reason, method: $method) { id } }`,
    {
      ip,
      reason: reason && reason.trim() ? reason.trim() : null,
      method: method === 'drop' || method === 'status403' ? method : null,
    },
  );
  return Boolean(data.banIp);
}

/** 解封 IP */
export async function unbanIp(ip: string): Promise<boolean> {
  const data = await gql<{ unbanIp: boolean }>(`mutation UnbanIp($ip: String!) { unbanIp(ip: $ip) }`, { ip });
  return data.unbanIp;
}

/* ---------------------------- DNS（Cloudflare） ---------------------------- */

const DNS_RECORD_FIELDS = 'id type name content ttl proxied modifiedOn';

export async function fetchDnsZones(accountId: string): Promise<DnsZone[]> {
  const data = await gql<{ dnsZones: DnsZone[] }>(
    `query DnsZones($accountId: String!) { dnsZones(accountId: $accountId) { id name status } }`,
    { accountId },
  );
  return data.dnsZones;
}

export async function fetchDnsRecords(accountId: string, zoneId: string): Promise<DnsRecord[]> {
  const data = await gql<{ dnsRecords: DnsRecord[] }>(
    `query DnsRecords($accountId: String!, $zoneId: String!) {
      dnsRecords(accountId: $accountId, zoneId: $zoneId) { ${DNS_RECORD_FIELDS} }
    }`,
    { accountId, zoneId },
  );
  return data.dnsRecords;
}

export async function upsertDnsRecord(
  accountId: string,
  zoneId: string,
  input: DnsRecordInput,
): Promise<DnsRecord> {
  const data = await gql<{ upsertDnsRecord: DnsRecord }>(
    `mutation UpsertDnsRecord($accountId: String!, $zoneId: String!, $input: DnsRecordInput!) {
      upsertDnsRecord(accountId: $accountId, zoneId: $zoneId, input: $input) { ${DNS_RECORD_FIELDS} }
    }`,
    { accountId, zoneId, input },
  );
  return data.upsertDnsRecord;
}

export async function deleteDnsRecord(accountId: string, zoneId: string, recordId: string): Promise<boolean> {
  const data = await gql<{ deleteDnsRecord: boolean }>(
    `mutation DeleteDnsRecord($accountId: String!, $zoneId: String!, $recordId: String!) {
      deleteDnsRecord(accountId: $accountId, zoneId: $zoneId, recordId: $recordId)
    }`,
    { accountId, zoneId, recordId },
  );
  return data.deleteDnsRecord;
}
