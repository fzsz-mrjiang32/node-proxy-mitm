/** 把规则里的 matchPath（支持 * 通配）编译成正则，用于匹配去掉前导 / 后的路径 */
export function globToRegExp(pattern: string): RegExp {
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
    .replace(/\?/g, '.');
  return new RegExp(`^${escaped}$`, 'i');
}

/**
 * 路径归一化：去掉前后斜杠。
 * 入参防护（F10.20 缺陷 4）：null/undefined/非字符串返回 ''，绝不 throw。
 */
export function normalizePath(p: unknown): string {
  if (typeof p !== 'string') return '';
  return p.replace(/^\/+/, '').replace(/\/+$/, '');
}

/**
 * 规则模式归一化（F10.20）：
 * - null/undefined/空白 → 返回原值，由调用方按通配处理（空模式=通配）；
 * - 带前导斜杠的模式（/api/*）与请求路径同口径归一化（api/*），
 *   根除「pattern ^/api/.* vs 归一化路径 api/...」的系统性错位。
 * 与 normalizePath 的区别：这里只做编译前归一化，不改变空值语义。
 */
export function normalizeRulePattern(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return normalizePath(raw);
}

export function ensureTrailingSlash(url: string): string {
  return url.endsWith('/') ? url : url + '/';
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
