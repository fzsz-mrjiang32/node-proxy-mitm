import { Injectable } from '@nestjs/common';
import type { IdentityModule } from '@prisma/client';
import { IdentityService, type Identity } from '../traffic/identity.service';
import { fromJsonText } from '../common/json-field';
import { sanitizeIdentityValue } from '../common/identity-sanitize';

export interface IdentityContext {
  headers: Record<string, unknown>;
  query: Record<string, unknown>;
  body: unknown;
  rawBodyText?: string;
  method: string;
  path: string;
}

export interface RequestIdentityHint {
  deviceKey: string | null;
  token: string | null;
  /** 直接从请求里就能确定的身份（header / jwt 模块） */
  direct: Identity | null;
}

interface HeaderConfig {
  userHeader?: string;
  deviceHeader?: string;
  tokenHeader?: string;
}

interface JwtConfig {
  /** 从哪个 header 取 JWT，默认 authorization（Bearer 前缀自动去掉） */
  header?: string;
  /** 用户名取哪个 claim，默认 sub */
  claim?: string;
}

/** 响应信封（boeyu 协议） */
interface SessionEnvelope {
  status?: number;
  msg?: string;
  data?: Record<string, unknown>;
}

function pickUserName(d: Record<string, unknown>): string | null {
  const keys = ['userName', 'username', 'nickName', 'nickname', 'realName', 'account', 'phone', 'mobile', 'userAccount'];
  for (const k of keys) {
    const v = d[k];
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  return null;
}

/**
 * 会话展示名：登录账号（userName，机器码式）+ 真实姓名（name / realName）。
 * boeyu 协议里 userName 是 FZ4779118240 这类设备账号，真人姓名在 name 字段，
 * 只显示账号时运维对不上人，所以合并成 `FZ4779118240（王玉玲）`；两者取其一存在即可。
 * F12.1：结果过加密串清洗，RSA deviceKey 密文不允许冒充用户名。
 */
function displayUserName(d: Record<string, unknown>): string | null {
  return sanitizeIdentityValue(composeDisplayUserName(d));
}

function composeDisplayUserName(d: Record<string, unknown>): string | null {
  const account = pickUserName(d);
  const realName = pickFromList(d, ['name', 'realName']);
  if (account && realName && account !== realName) return `${account}（${realName}）`;
  return account ?? realName;
}

function pickFromList(d: Record<string, unknown>, keys: string[]): string | null {
  for (const k of keys) {
    const v = d[k];
    if (typeof v === 'string' && v.trim()) return v.trim();
    if (typeof v === 'number') return String(v);
  }
  return null;
}

/** base64url 解码（JWT payload），不引入额外依赖 */
function b64urlDecode(s: string): string {
  const pad = s.length % 4 === 0 ? '' : '='.repeat(4 - (s.length % 4));
  return Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/') + pad, 'base64').toString('utf8');
}

/**
 * 身份模块执行器：把「用户是谁」从代理内核里拆出来。
 * 模块是数据（DB 行），执行逻辑按 kind 分派，站点通过 identityModuleId 挂载。
 */
@Injectable()
export class IdentityRunnerService {
  constructor(private readonly identity: IdentityService) {}

  /** 请求侧：提取 deviceKey / token，或直接给出身份（header / jwt） */
  inspect(mod: IdentityModule | null | undefined, ctx: IdentityContext): RequestIdentityHint {
    if (!mod || !mod.enabled) {
      // 无模块：仍抽取 deviceKey 供封禁判定用（兼容旧行为）
      return {
        deviceKey: this.identity.extractDeviceKey(ctx),
        token: this.identity.extractToken(ctx),
        direct: null,
      };
    }

    switch (mod.kind) {
      case 'header': {
        const cfg = fromJsonText<HeaderConfig>(mod.config, {});
        const userHeader = (cfg.userHeader ?? 'x-user-name').toLowerCase();
        const deviceHeader = (cfg.deviceHeader ?? 'x-device-key').toLowerCase();
        const tokenHeader = (cfg.tokenHeader ?? 'x-user-token').toLowerCase();
        const userName = strHeader(ctx.headers[userHeader]);
        const deviceKey = strHeader(ctx.headers[deviceHeader]) ?? this.identity.extractDeviceKey(ctx);
        const token = strHeader(ctx.headers[tokenHeader]) ?? this.identity.extractToken(ctx);
        return {
          deviceKey,
          token,
          // F12.1 规则①：deviceKey 不是身份记录——密文串兜底 accountKey 时丢弃
          direct: userName
            ? { userName, accountKey: sanitizeIdentityValue(deviceKey) ?? userName, deviceKey, lastSeenAt: Date.now() }
            : null,
        };
      }
      case 'jwt': {
        const cfg = fromJsonText<JwtConfig>(mod.config, {});
        const raw = strHeader(ctx.headers[(cfg.header ?? 'authorization').toLowerCase()]);
        const token = raw ? raw.replace(/^Bearer\s+/i, '') : this.identity.extractToken(ctx);
        let userName: string | null = null;
        if (token && token.split('.').length === 3) {
          try {
            const payload = JSON.parse(b64urlDecode(token.split('.')[1])) as Record<string, unknown>;
            const claim = cfg.claim ?? 'sub';
            userName = pickFromList(payload, [claim, 'name', 'username', 'preferred_username', 'email']);
          } catch {
            /* 非标准 JWT，忽略 */
          }
        }
        const deviceKey = this.identity.extractDeviceKey(ctx);
        return {
          deviceKey,
          token,
          // F12.1 规则①：deviceKey 不是身份记录——密文串兜底 accountKey 时丢弃
          direct: userName
            ? { userName, accountKey: sanitizeIdentityValue(deviceKey) ?? userName, deviceKey, lastSeenAt: Date.now() }
            : null,
        };
      }
      case 'boeyu':
      case 'none':
      default:
        return {
          deviceKey: this.identity.extractDeviceKey(ctx),
          token: this.identity.extractToken(ctx),
          direct: null,
        };
    }
  }

  /**
   * 响应侧：从登录 / 策略下发响应里补全身份。
   * 只有 boeyu 模块会做这件事，其他模块返回 null。
   */
  onJsonResponse(
    mod: IdentityModule | null | undefined,
    ctx: IdentityContext,
    json: SessionEnvelope,
    opts: { token: string | null; deviceKey: string | null; isSessionEndpoint: boolean; isStrategy: boolean },
  ): Identity | null {
    if (!mod || !mod.enabled || mod.kind !== 'boeyu') return null;

    const d = (json.data ?? {}) as Record<string, unknown>;
    if (opts.isSessionEndpoint && json.status === 200) {
      const token = pickFromList(d, ['token', 'access_token', 'sessionId']) ?? opts.token;
      const userName = displayUserName(d);
      const deviceKey = pickFromList(d, ['device_key', 'deviceKey', 'deviceId']) ?? opts.deviceKey;
      // userId / uid 与 userName 是两条独立线索：有的响应只给 uid，用户名必须留空
      // F12.1：身份值统一过加密串清洗，RSA deviceKey 密文不允许落成 accountKey
      const accountKey = sanitizeIdentityValue(pickFromList(d, ['userId', 'user_id', 'uid', 'accountKey', 'id']));
      if (userName || accountKey) {
        this.identity.remember({ token, userName: userName ?? null, accountKey, deviceKey });
        return { userName: userName ?? null, accountKey, deviceKey, lastSeenAt: Date.now() };
      }
      return null;
    }

    if (opts.isStrategy && opts.token) {
      const userName = displayUserName(d);
      const deviceKey = pickFromList(d, ['device_key', 'deviceKey', 'deviceId']) ?? opts.deviceKey;
      const accountKey = sanitizeIdentityValue(pickFromList(d, ['userId', 'user_id', 'uid', 'accountKey', 'id']));
      if (userName || accountKey) {
        this.identity.remember({ token: opts.token, userName: userName ?? null, accountKey, deviceKey });
        return { userName: userName ?? null, accountKey, deviceKey, lastSeenAt: Date.now() };
      }
    }
    return null;
  }

  /** 会话观测：登录成功后返回落库所需字段 */
  loginRecord(mod: IdentityModule | null | undefined, json: SessionEnvelope, hint: { token: string | null; deviceKey: string | null }) {
    if (!mod || !mod.enabled || mod.kind !== 'boeyu') return null;
    if (json.status !== 200) return null;
    const d = (json.data ?? {}) as Record<string, unknown>;
    return {
      // F12.1：uid 优先且过加密串清洗；密文 deviceKey 不允许冒充 accountKey
      accountKey:
        sanitizeIdentityValue(pickFromList(d, ['userId', 'user_id', 'uid', 'accountKey', 'id'])) ??
        sanitizeIdentityValue(hint.deviceKey) ??
        'unknown',
      userName: displayUserName(d),
      deviceKey: pickFromList(d, ['device_key', 'deviceKey', 'deviceId']) ?? hint.deviceKey,
      token: hint.token,
    };
  }
}

function strHeader(v: unknown): string | null {
  if (Array.isArray(v)) return typeof v[0] === 'string' ? v[0] : null;
  return typeof v === 'string' && v.trim() ? v.trim() : null;
}
