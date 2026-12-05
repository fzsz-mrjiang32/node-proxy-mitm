import { Injectable, Logger } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { IpMetaService, type IpMetaView } from './ip-meta.service';

/** 一行的最终形态（GraphQL IpIdentity 直接映射它） */
export interface IpIdentityRow {
  ip: string;
  count: number;
  lastSeen: Date;
  geo: string;
  userName: string | null;
  accountKey: string | null;
  banned: boolean;
  banExpiresAt: Date | null;
  /** 批量标记/备注（IpMeta.tag），未标记为 null */
  tag: string | null;
  /** 是否可信白名单 IP（IpMeta.whitelisted） */
  whitelisted: boolean;
}

/** 聚合查询（trafficLog.groupBy）产出的原始行 */
export interface IpAggregateRow {
  ip: string;
  count: number;
  lastSeen: Date;
}

/** 绑定关系行（同一 ip 可能有多条，按 lastSeen 取最新） */
export interface IpBindingRow {
  ip: string;
  userName: string | null;
  accountKey: string | null;
  lastSeen: Date;
}

/** 封禁行（与 BannedIpService 的判定口径保持一致） */
export interface IpBanRow {
  ip: string;
  expiresAt: Date | null;
}

export type IpIdentityRange = '1h' | '24h' | '7d' | '30d';

export interface IpIdentityQuery {
  range?: IpIdentityRange;
  keyword?: string;
  onlyBound?: boolean;
  take?: number;
}

/** 时间范围 → 毫秒 */
const RANGE_MS: Record<IpIdentityRange, number> = {
  '1h': 3600_000,
  '24h': 24 * 3600_000,
  '7d': 7 * 24 * 3600_000,
  '30d': 30 * 24 * 3600_000,
};

/** 聚合上限：单次最多看 200 个 IP，与 groupBy 的 take 保持一致 */
const MAX_AGGREGATE_ROWS = 200;
/** 返回上限（前端一屏放不下更多） */
const MAX_ROWS = 200;
const DEFAULT_ROWS = 100;

/** 归一化 IP 键（去掉 IPv4-mapped 前缀），与封禁表写入口径一致 */
export function normalizeIpKey(raw: string | null | undefined): string {
  return typeof raw === 'string' ? raw.trim().replace(/^::ffff:/i, '') : '';
}

/**
 * 把四路查询结果合并成最终行。
 *
 * 纯函数（不做 IO、不读时钟以外的外部状态），单测直接覆盖：
 * - 绑定判定：同一 IP 有多条身份记录时取 lastSeen 最新的那条
 * - 封禁判定：过期记录视为未封禁（与 BannedIpService.isBanned 一致）
 * - 排序：请求量降序 → 最近访问降序 → IP 升序（保证结果稳定可复现）
 */
export function mergeIdentityRows(
  aggregates: readonly IpAggregateRow[],
  bindings: readonly IpBindingRow[],
  bans: readonly IpBanRow[],
  geo: ReadonlyMap<string, string>,
  now: number = Date.now(),
  meta: ReadonlyMap<string, IpMetaView> = new Map<string, IpMetaView>(),
): IpIdentityRow[] {
  // 1) 每个 ip 只保留最新的一条身份记录
  const bindingByIp = new Map<string, IpBindingRow>();
  for (const b of bindings) {
    const key = normalizeIpKey(b.ip);
    if (!key) continue;
    if (!b.userName && !b.accountKey) continue;
    const prev = bindingByIp.get(key);
    if (!prev || b.lastSeen.getTime() > prev.lastSeen.getTime()) {
      bindingByIp.set(key, { ...b, ip: key });
      continue;
    }
    // 时间相同：优先有用户名的记录，避免展示成「未知」
    if (b.lastSeen.getTime() === prev.lastSeen.getTime() && !prev.userName && b.userName) {
      bindingByIp.set(key, { ...b, ip: key });
    }
  }

  // 2) 封禁表 → Map（只保留未过期的）
  const banByIp = new Map<string, IpBanRow>();
  for (const row of bans) {
    const key = normalizeIpKey(row.ip);
    if (!key) continue;
    if (row.expiresAt && row.expiresAt.getTime() <= now) continue;
    banByIp.set(key, { ip: key, expiresAt: row.expiresAt });
  }

  // 3) 合并
  const merged: IpIdentityRow[] = [];
  for (const agg of aggregates) {
    const key = normalizeIpKey(agg.ip);
    if (!key) continue;
    const binding = bindingByIp.get(key) ?? null;
    const ban = banByIp.get(key) ?? null;
    merged.push({
      ip: key,
      count: Number.isFinite(agg.count) ? agg.count : 0,
      lastSeen: agg.lastSeen instanceof Date ? agg.lastSeen : new Date(agg.lastSeen),
      geo: geo.get(key) ?? '',
      userName: binding?.userName ?? null,
      accountKey: binding?.accountKey ?? null,
      banned: ban !== null,
      banExpiresAt: ban?.expiresAt ?? null,
      tag: meta.get(key)?.tag ?? null,
      whitelisted: meta.get(key)?.whitelisted === true,
    });
  }

  // 4) 稳定排序
  merged.sort((a, b) => {
    if (b.count !== a.count) return b.count - a.count;
    const dt = b.lastSeen.getTime() - a.lastSeen.getTime();
    if (dt !== 0) return dt;
    return a.ip < b.ip ? -1 : a.ip > b.ip ? 1 : 0;
  });
  return merged;
}

/**
 * IP 身份视图：把「同一个 IP 打过多少次、绑定到谁、是否被封」聚合成一屏。
 *
 * 关键约束：整个 list() 最多 4 条查询（聚合 / 绑定 / 封禁 / 归属），
 * 绝不在循环里按 IP 逐条查库（N+1 会让 200 个 IP 变成 200 次往返）。
 */
@Injectable()
export class IpIdentityService {
  private readonly logger = new Logger(IpIdentityService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly ipMeta: IpMetaService,
  ) {}

  async list(dto: IpIdentityQuery = {}): Promise<IpIdentityRow[]> {
    const range: IpIdentityRange = dto.range && RANGE_MS[dto.range] ? dto.range : '24h';
    const since = new Date(Date.now() - RANGE_MS[range]);
    const take = Math.min(Math.max(Math.trunc(dto.take ?? DEFAULT_ROWS) || DEFAULT_ROWS, 1), MAX_ROWS);

    // ① 按 IP 聚合请求量
    const grouped = await this.prisma.trafficLog.groupBy({
      by: ['clientIp'],
      where: { ts: { gte: since }, clientIp: { not: null } },
      _count: { _all: true, clientIp: true },
      _max: { ts: true },
      orderBy: { _count: { clientIp: 'desc' } },
      take: MAX_AGGREGATE_ROWS,
    });

    const aggregates: IpAggregateRow[] = [];
    for (const row of grouped) {
      const ip = normalizeIpKey(row.clientIp);
      if (!ip) continue;
      aggregates.push({
        ip,
        count: row._count?._all ?? 0,
        lastSeen: row._max?.ts ?? new Date(0),
      });
    }
    if (aggregates.length === 0) return [];

    const ips = aggregates.map((a) => a.ip);

    // ② 绑定账号（一次 groupBy 拿到所有 IP 的身份组合）
    const bindings = await this.queryBindings(ips);
    // ③ 封禁列表
    const bans = await this.queryBans(ips);
    // ④ 归属地
    const geo = await this.queryGeo(ips);
    // ⑤ 附加元数据（标记 + 白名单），与封禁一样一次查询取全，不逐 IP 查库
    const meta = await this.ipMeta.mapFor(ips);

    let rows = mergeIdentityRows(aggregates, bindings, bans, geo, undefined, meta);

    const keyword = typeof dto.keyword === 'string' ? dto.keyword.trim().toLowerCase() : '';
    if (keyword) {
      rows = rows.filter(
        (r) =>
          r.ip.toLowerCase().includes(keyword) ||
          (r.userName ?? '').toLowerCase().includes(keyword) ||
          (r.accountKey ?? '').toLowerCase().includes(keyword) ||
          (r.tag ?? '').toLowerCase().includes(keyword),
      );
    }
    if (dto.onlyBound) rows = rows.filter((r) => !!r.userName || !!r.accountKey);

    return rows.slice(0, take);
  }

  /** 绑定关系：按 (ip, userName, accountKey) 分组取最近一次出现时间 */
  private async queryBindings(ips: string[]): Promise<IpBindingRow[]> {
    try {
      const where: Prisma.TrafficLogWhereInput = { clientIp: { in: ips }, userName: { not: null } };
      const grouped = await this.prisma.trafficLog.groupBy({
        by: ['clientIp', 'userName', 'accountKey'],
        where,
        _max: { ts: true },
      });
      return grouped.map((row) => ({
        ip: normalizeIpKey(row.clientIp),
        userName: row.userName,
        accountKey: row.accountKey,
        lastSeen: row._max?.ts ?? new Date(0),
      }));
    } catch (e) {
      this.logger.warn(`IP 身份绑定查询失败，按未绑定处理: ${String(e)}`);
      return [];
    }
  }

  private async queryBans(ips: string[]): Promise<IpBanRow[]> {
    try {
      const rows = await this.prisma.bannedIp.findMany({
        where: { ip: { in: ips } },
        select: { ip: true, expiresAt: true },
      });
      return rows.map((r) => ({ ip: normalizeIpKey(r.ip), expiresAt: r.expiresAt }));
    } catch (e) {
      this.logger.warn(`IP 封禁查询失败，按未封禁处理: ${String(e)}`);
      return [];
    }
  }

  /**
   * 归属地：优先用 distinct 一次取全（SQLite 下由 Prisma 内存去重）。
   * distinct 不受支持时退化为按 IP 逐个 findFirst —— 只在异常路径发生，
   * 正常路径仍然只有 1 条查询。
   */
  private async queryGeo(ips: string[]): Promise<Map<string, string>> {
    const map = new Map<string, string>();
    try {
      const rows = await this.prisma.trafficLog.findMany({
        where: { clientIp: { in: ips } },
        distinct: ['clientIp'],
        select: { clientIp: true, clientIpGeo: true },
      });
      for (const row of rows) {
        const ip = normalizeIpKey(row.clientIp);
        if (ip && row.clientIpGeo) map.set(ip, row.clientIpGeo);
      }
      return map;
    } catch (e) {
      this.logger.warn(`IP 归属地 distinct 查询失败，降级为逐个查询: ${String(e)}`);
    }
    for (const ip of ips) {
      try {
        const row = await this.prisma.trafficLog.findFirst({
          where: { clientIp: ip, clientIpGeo: { not: '' } },
          orderBy: { ts: 'desc' },
          select: { clientIpGeo: true },
        });
        if (row?.clientIpGeo) map.set(ip, row.clientIpGeo);
      } catch {
        // 单条失败不影响整体视图
      }
    }
    return map;
  }
}
