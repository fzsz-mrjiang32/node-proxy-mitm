/**
 * 入库脱敏。原文只在内存中用于转发，任何持久化路径都必须先过这里。
 * 命名规则：password / token / device_key / authorization 为核心字段，
 * 另外把 cookie / set-cookie / access_token / sessionid 一并处理（防御性）。
 */
const SENSITIVE = new Set([
  'password',
  'token',
  'access_token',
  'device_key',
  'authorization',
  'cookie',
  'set-cookie',
  'sessionid',
  'session_id',
]);

export const MASK = '***';

export function isSensitiveKey(key: string): boolean {
  return SENSITIVE.has(key.toLowerCase());
}

export function redactValue(key: string, value: unknown): unknown {
  return isSensitiveKey(key) ? MASK : value;
}

/** 深拷贝并脱敏对象（数组 / 嵌套对象都处理） */
export function redactObject<T>(input: T): T {
  if (Array.isArray(input)) {
    return input.map((v) => redactObject(v)) as unknown as T;
  }
  if (input && typeof input === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
      if (isSensitiveKey(k)) out[k] = MASK;
      else if (v && typeof v === 'object') out[k] = redactObject(v);
      else out[k] = v;
    }
    return out as T;
  }
  return input;
}

export function redactHeaders(headers: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(headers)) {
    out[k] = isSensitiveKey(k) ? MASK : v;
  }
  return out;
}

/** application/x-www-form-urlencoded 文本脱敏 */
export function redactForm(text: string): string {
  const params = new URLSearchParams(text);
  let changed = false;
  for (const key of Array.from(params.keys())) {
    if (isSensitiveKey(key)) {
      params.set(key, MASK);
      changed = true;
    }
  }
  return changed ? params.toString() : text;
}

/** JSON 文本脱敏（解析失败则原样返回，交由调用方标记） */
export function redactJsonText(text: string): string {
  try {
    const obj = JSON.parse(text) as unknown;
    return JSON.stringify(redactObject(obj));
  } catch {
    return text;
  }
}

/**
 * 按 content-type 选择脱敏策略：
 * - json     → 解析后深脱敏
 * - 表单      → 逐字段替换
 * - 其他文本  → 原样保留（未知字段原样透传是硬性约束）
 */
export function redactBody(contentType: string, text: string): string {
  const ct = (contentType || '').toLowerCase();
  if (ct.includes('json')) return redactJsonText(text);
  if (ct.includes('x-www-form-urlencoded')) return redactForm(text);
  return text;
}
