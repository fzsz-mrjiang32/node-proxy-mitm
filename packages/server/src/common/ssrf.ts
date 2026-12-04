import { ensureTrailingSlash } from './path';

/**
 * SSRF 防护：拼出的目标 URL 必须落在 UPSTREAM_BASE 的 origin + path 前缀之内。
 * 任何越界（换域名、换端口、../ 跳出前缀）都抛错。
 */
export function assertInScope(upstreamBase: string, targetHref: string): URL {
  const base = new URL(ensureTrailingSlash(upstreamBase));
  const target = new URL(targetHref);

  if (target.origin !== base.origin) {
    throw new Error(`SSRF: origin mismatch (${target.origin} != ${base.origin})`);
  }

  const basePath = base.pathname.endsWith('/') ? base.pathname : base.pathname + '/';
  if (target.pathname !== base.pathname && !target.pathname.startsWith(basePath)) {
    throw new Error(`SSRF: path prefix mismatch (${target.pathname} !~ ${basePath})`);
  }

  return target;
}

export function buildUpstreamUrl(upstreamBase: string, normalizedPath: string, queryString: string): URL {
  const base = ensureTrailingSlash(upstreamBase);
  const rel = normalizedPath + (queryString ? `?${queryString}` : '');
  return assertInScope(base, new URL(rel, base).href);
}
