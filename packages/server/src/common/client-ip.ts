import type { Request } from 'express';

/**
 * 客户端 IP 提取：唯一权威实现。
 *
 * 只有可信代理（本机 / 私网 / IPv6 ULA）才会被信任 X-Forwarded-For / X-Real-Ip，
 * 否则直接取 socket 对端地址，避免外部客户端伪造来源 IP 影响审计与封禁。
 */

/** 是否为可信代理来源（可信任其 XFF 声明） */
export function isTrustedPeer(raw: string | null | undefined): boolean {
  if (!raw) return false;
  const ip = stripMappedIpv4(raw);
  if (ip === '127.0.0.1' || ip === '::1') return true;
  if (/^10\./.test(ip)) return true;
  if (/^192\.168\./.test(ip)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(ip)) return true;
  // fc00::/7（ULA），与私网等价
  if (/^f[cd][0-9a-f]{2}:/i.test(ip)) return true;
  return false;
}

/** 去掉 ::ffff: 前缀，返回裸 IPv4 */
export function stripMappedIpv4(raw: string): string {
  return raw.replace(/^::ffff:/i, '');
}

/**
 * 从请求中取客户端 IP。
 * 代理链路可信时优先 XFF 第一跳，其次 X-Real-Ip；否则使用 socket 对端。
 */
export function pickClientIp(req: Request): string | null {
  const directRaw = req.socket?.remoteAddress ?? '';
  const direct = stripMappedIpv4(directRaw) || null;
  if (isTrustedPeer(directRaw)) {
    const xff = req.headers['x-forwarded-for'];
    const raw = Array.isArray(xff) ? xff[0] : xff;
    if (typeof raw === 'string' && raw.trim()) {
      return stripMappedIpv4(raw.split(',')[0].trim()) || null;
    }
    const real = req.headers['x-real-ip'];
    if (typeof real === 'string' && real.trim()) {
      return stripMappedIpv4(real.trim()) || null;
    }
  }
  return direct;
}
