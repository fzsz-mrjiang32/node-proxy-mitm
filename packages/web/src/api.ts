import { hmacSha256Hex, randomNonce, sha256Hex } from './utils/hmac';
import { CONSOLE_BASE, withBase } from './base';
import type { ReplayInput, ReplayResult } from './types';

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

/** 复制文本：优先 Clipboard API，非 secure context 回退 execCommand */
export async function copyText(text: string): Promise<void> {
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
