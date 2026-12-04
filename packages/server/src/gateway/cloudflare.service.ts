import { Injectable, Logger } from '@nestjs/common';

const CF_API = 'https://api.cloudflare.com/client/v4';

export interface CfZone {
  id: string;
  name: string;
}

export interface CfRecord {
  id: string;
  name: string;
  type: string;
  content: string;
  proxied?: boolean;
  ttl?: number;
}

interface CfEnvelope<T> {
  success: boolean;
  errors?: Array<{ code: number; message: string }>;
  result: T;
}

export class CloudflareError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: number,
  ) {
    super(message);
  }
}

/**
 * Cloudflare API 客户端（Zone:Read + DNS:Edit 权限的 API Token）。
 * 只做本项目需要的最小集合：列 zone、查/建/改/删 DNS 记录、探测公网 IP。
 */
@Injectable()
export class CloudflareService {
  private readonly logger = new Logger(CloudflareService.name);

  private async call<T>(token: string, path: string, init: RequestInit = {}): Promise<T> {
    const res = await fetch(`${CF_API}${path}`, {
      ...init,
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        ...(init.headers ?? {}),
      },
      signal: AbortSignal.timeout(20_000),
    });
    const text = await res.text();
    let json: CfEnvelope<T> | null = null;
    try {
      json = JSON.parse(text) as CfEnvelope<T>;
    } catch {
      throw new CloudflareError(`Cloudflare 返回非 JSON（HTTP ${res.status}）: ${text.slice(0, 200)}`, res.status);
    }
    if (!res.ok || !json.success) {
      const err = json.errors?.[0];
      throw new CloudflareError(err?.message ?? `Cloudflare HTTP ${res.status}`, res.status, err?.code);
    }
    return json.result;
  }

  /** 校验 token 并返回可见 zone，用户填 token 后点"测试"即调它 */
  async verifyToken(token: string): Promise<CfZone[]> {
    if (!token.trim()) throw new CloudflareError('API Token 为空', 400);
    return this.call<CfZone[]>(token, '/zones?per_page=50');
  }

  /** 按域名反查 zone（取最长后缀匹配，example.co.uk 这类也正确） */
  async resolveZoneId(token: string, domain: string): Promise<string> {
    const labels = domain.toLowerCase().split('.').filter(Boolean);
    for (let i = 0; i < labels.length - 1; i++) {
      const candidate = labels.slice(i).join('.');
      const zones = await this.call<CfZone[]>(token, `/zones?name=${encodeURIComponent(candidate)}`);
      if (zones.length > 0) return zones[0].id;
    }
    throw new CloudflareError(`Cloudflare 账号下找不到 ${domain} 所属的 zone`, 404);
  }

  async listRecords(token: string, zoneId: string, name: string, type?: string): Promise<CfRecord[]> {
    const q = new URLSearchParams({ name, per_page: '100' });
    if (type) q.set('type', type);
    return this.call<CfRecord[]>(token, `/zones/${zoneId}/dns_records?${q.toString()}`);
  }

  /** 建或改 A 记录（同名同类型只保留一条） */
  async upsertA(
    token: string,
    zoneId: string,
    name: string,
    ip: string,
    opts: { proxied?: boolean; ttl?: number } = {},
  ): Promise<CfRecord> {
    const body = JSON.stringify({
      type: 'A',
      name,
      content: ip,
      ttl: opts.ttl ?? 300,
      proxied: opts.proxied ?? false,
    });
    const existing = await this.listRecords(token, zoneId, name, 'A');
    if (existing.length > 0) {
      return this.call<CfRecord>(token, `/zones/${zoneId}/dns_records/${existing[0].id}`, {
        method: 'PUT',
        body,
      });
    }
    return this.call<CfRecord>(token, `/zones/${zoneId}/dns_records`, { method: 'POST', body });
  }

  async createTxt(token: string, zoneId: string, name: string, value: string): Promise<CfRecord> {
    const body = JSON.stringify({ type: 'TXT', name, content: value, ttl: 60 });
    return this.call<CfRecord>(token, `/zones/${zoneId}/dns_records`, { method: 'POST', body });
  }

  async deleteRecord(token: string, zoneId: string, recordId: string): Promise<void> {
    try {
      await this.call<unknown>(token, `/zones/${zoneId}/dns_records/${recordId}`, { method: 'DELETE' });
    } catch (e) {
      // 清理阶段失败不应阻塞签发
      this.logger.warn(`删除 DNS 记录失败 ${recordId}: ${String(e)}`);
    }
  }

  /** 探测本机公网 IP（用于自动 A 记录） */
  async detectPublicIp(): Promise<string | null> {
    const endpoints = ['https://api.ipify.org?format=json', 'https://api.cloudflare.com/cdn-cgi/trace'];
    for (const url of endpoints) {
      try {
        const res = await fetch(url, { signal: AbortSignal.timeout(8_000) });
        const text = await res.text();
        if (url.includes('ipify')) {
          const ip = (JSON.parse(text) as { ip?: string }).ip;
          if (ip) return ip;
        } else {
          const line = text.split('\n').find((l) => l.startsWith('ip='));
          if (line) return line.slice(3).trim();
        }
      } catch {
        /* 换下一个 */
      }
    }
    return null;
  }
}
