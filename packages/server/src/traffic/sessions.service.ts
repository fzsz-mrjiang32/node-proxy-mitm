import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import type { Session } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { redactObject } from '../common/redact';

/** 最近活跃写库节流：同一设备 60 秒内只写一次 */
const TOUCH_THROTTLE_MS = 60_000;
/** 节流 Map 的清理阈值，防止长期运行后无限增长 */
const TOUCH_PRUNE_AT = 5_000;
/** accountKey 解析失败时的占位值：这类行只是"观测不足"的占位，不允许覆盖已知账号 */
const UNKNOWN_ACCOUNT_KEY = 'unknown';
/** 同一 deviceKey 历史上可能已被写成多行，收敛时最多看这么多候选 */
const DEVICE_MERGE_CANDIDATES = 5;

export interface UpsertSessionInput {
  accountKey: string;
  userName?: string | null;
  deviceKey?: string | null;
  /** 调用方必须已掩码（MASK），本服务不接触明文 token */
  token?: string | null;
  source: 'cli' | 'client';
}

/**
 * 会话表仅做"观测 / 辅助"：登录响应是唯一事实来源。
 *
 * 关键语义（按使用者要求）：
 * - 会话只能由登录响应创建：普通业务请求只允许"刷新"已存在的会话，绝不新建；
 * - 同一 deviceKey 只有一行：重复登录原地更新（保留 id / createdAt），不追加新行；
 * - 同一 accountKey 同一时刻只有一条 active（账号单会话）；
 * - revoke 只改本地 active=false，绝不向厂商发起任何请求；
 * - token 一律落库为掩码 "***"，从不存明文；
 * - banned 是设备/会话的独立状态，登录流程不得清除（只有 BannedService 能解封）。
 */
@Injectable()
export class SessionsService {
  private readonly logger = new Logger(SessionsService.name);
  /** deviceKey -> 上次写 lastSeenAt 的时间 */
  private readonly touchedAt = new Map<string, number>();

  constructor(private readonly prisma: PrismaService) {}

  /**
   * 登录成功后落一条活跃会话（顶掉同账号旧的 active）。
   *
   * 去重顺序：
   * 1) 同 accountKey 的其它 active 先下线；
   * 2) deviceKey 已存在 → 原地更新（保留 id / createdAt / banned）；
   * 3) accountKey 已存在但没有 deviceKey（CLI 场景）→ 复用该行并补上 deviceKey；
   * 4) 确实没有可复用的行，才新建。
   */
  async upsertActive(input: UpsertSessionInput): Promise<Session> {
    const accountKey = normalizeAccountKey(input.accountKey);
    const userName = normalizeText(input.userName);
    const deviceKey = normalizeText(input.deviceKey);
    const now = new Date();

    // 1) 同 accountKey 的其它会话先下线（同 deviceKey 的行留给下面原地更新）
    await this.prisma.session.updateMany({
      where: { accountKey, active: true, ...(deviceKey ? { NOT: { deviceKey } } : {}) },
      data: { active: false },
    });

    // 2) deviceKey 已存在 → 原地更新，绝不新增行
    if (deviceKey) {
      const candidates = await this.prisma.session.findMany({
        where: { deviceKey },
        orderBy: { lastSeenAt: 'desc' },
        take: DEVICE_MERGE_CANDIDATES,
      });
      // 历史遗留可能同设备多行：优先复用账号信息最可信、且带封禁状态的那一行
      // （banned 只能由 BannedService 解除，丢了就再也补不回来）
      const existing =
        candidates.find((row) => row.accountKey === accountKey && row.banned) ??
        candidates.find((row) => row.banned) ??
        candidates.find((row) => row.accountKey === accountKey) ??
        candidates[0] ??
        null;
      if (existing) {
        // 顺手把同设备的历史重复行收敛掉，避免"一次登录两条记录"
        const stale = candidates.filter((row) => row.id !== existing.id);
        const mergedAccountKey = mergeAccountKey(existing.accountKey, accountKey);
        if (stale.length > 0) await this.dedupeSiblings(deviceKey, stale, mergedAccountKey);
        const session = await this.prisma.session.update({
          where: { id: existing.id },
          data: {
            accountKey: mergedAccountKey,
            userName: userName ?? existing.userName ?? null,
            token: input.token ?? existing.token ?? null,
            source: input.source,
            active: true,
            // 封禁状态只能由 BannedService 解除，登录不得覆盖
            banned: existing.banned,
            lastSeenAt: now,
          },
        });
        this.logger.log(
          `会话更新 ${session.accountKey} / ${deviceKey} / ${session.userName ?? '-'} (${input.source})`,
        );
        return session;
      }
    }

    // 3) accountKey 已存在但没有 deviceKey（CLI 场景）→ 同样复用，并把设备号补上，
    //    否则后续 touchByDevice 找不到这一行，又会多出一条新行。
    if (accountKey !== UNKNOWN_ACCOUNT_KEY) {
      const byAccount = await this.prisma.session.findFirst({
        where: { accountKey, deviceKey: null },
        orderBy: { lastSeenAt: 'desc' },
      });
      if (byAccount) {
        const session = await this.prisma.session.update({
          where: { id: byAccount.id },
          data: {
            userName: userName ?? byAccount.userName ?? null,
            token: input.token ?? byAccount.token ?? null,
            source: input.source,
            active: true,
            deviceKey: deviceKey ?? null,
            lastSeenAt: now,
          },
        });
        this.logger.log(`会话复用 ${accountKey} / ${deviceKey ?? '-'} (${input.source})`);
        return session;
      }
    }

    // 4) 全新会话
    const session = await this.prisma.session.create({
      data: {
        accountKey,
        userName: userName ?? null,
        deviceKey: deviceKey ?? null,
        token: input.token ?? null,
        source: input.source,
        active: true,
        banned: false,
        lastSeenAt: now,
      },
    });
    this.logger.log(
      `新会话 ${accountKey} / ${deviceKey ?? '-'} / ${userName ?? '-'} (${input.source})`,
    );
    return session;
  }

  /** 按 accountKey 刷新最近活跃（保留旧接口，供 CLI 侧兼容调用；只更新不创建） */
  async touch(accountKey: string): Promise<void> {
    await this.prisma.session.updateMany({
      where: { accountKey, active: true },
      data: { lastSeenAt: new Date() },
    });
  }

  /**
   * 代理每次看到某 deviceKey 就刷新 lastSeenAt。
   *
   * 只更新、绝不创建：普通业务请求不是会话的来源，会话只能由代理观测到的
   * 登录响应（upsertActive）创建。否则一个只带 device-key 头的策略请求就会
   * 凭空写出一条 accountKey=unknown 的假会话。
   *
   * 节流：同一设备 60 秒内只写一次库（SQLite 单写者，没必要每个请求都写）。
   * 用户名是"已知即补写"，用于补全早期创建时还没解析到用户名的行。
   */
  async touchByDevice(
    deviceKey: string | null | undefined,
    userName?: string | null,
    accountKey?: string | null,
  ): Promise<void> {
    const key = normalizeText(deviceKey);
    if (!key) return;

    const now = Date.now();
    const last = this.touchedAt.get(key) ?? 0;
    if (now - last < TOUCH_THROTTLE_MS) return;
    if (this.touchedAt.size > TOUCH_PRUNE_AT) this.touchedAt.clear();
    this.touchedAt.set(key, now);

    const name = normalizeText(userName);
    const acct = normalizeText(accountKey);
    try {
      await this.prisma.session.updateMany({
        where: { deviceKey: key },
        data: {
          lastSeenAt: new Date(now),
          ...(name ? { userName: name } : {}),
        },
      });

      // 只补占位账号（历史行把 deviceKey 当 accountKey 用），绝不覆盖已知真实账号
      if (acct && acct !== key && acct !== UNKNOWN_ACCOUNT_KEY) {
        await this.prisma.session.updateMany({
          where: { deviceKey: key, OR: [{ accountKey: key }, { accountKey: UNKNOWN_ACCOUNT_KEY }] },
          data: { accountKey: acct },
        });
      }
    } catch (e) {
      // 调用方是 fire-and-forget（void），这里必须吞掉异常，否则会变成 unhandled rejection
      this.logger.warn(`刷新会话活跃时间失败 ${key}: ${String(e)}`);
    }
  }

  async get(id: string): Promise<Session> {
    const row = await this.prisma.session.findUnique({ where: { id } });
    if (!row) throw new NotFoundException(`Session ${id} 不存在`);
    return row;
  }

  /**
   * 收敛同一 deviceKey 下的历史重复行。
   *
   * - 空占位行（accountKey=unknown 且无用户名、无 token）没有任何观测价值，
   *   直接删掉——就是"普通业务请求顺手写出来的假会话"；
   * - 与本行同账号的重复行同样直接删掉（同设备同账号只应有一行）；
   * - 其余重复行（例如换账号登录留下的旧行）保留为历史，但置为下线，
   *   保证"同一设备同一时刻只有一条 active"。
   */
  private async dedupeSiblings(deviceKey: string, stale: Session[], mergedAccountKey: string): Promise<void> {
    const dropIds = stale
      .filter(
        (row) =>
          !row.banned &&
          (row.accountKey === mergedAccountKey ||
            (row.accountKey === UNKNOWN_ACCOUNT_KEY && !row.userName && !row.token)),
      )
      .map((row) => row.id);
    const keepIds = stale.filter((row) => !dropIds.includes(row.id)).map((row) => row.id);

    if (dropIds.length > 0) {
      await this.prisma.session.deleteMany({ where: { id: { in: dropIds } } });
    }
    if (keepIds.length > 0) {
      await this.prisma.session.updateMany({ where: { id: { in: keepIds } }, data: { active: false } });
    }
    this.logger.warn(
      `设备 ${deviceKey} 存在 ${stale.length} 条历史重复会话：删除 ${dropIds.length} 条、下线 ${keepIds.length} 条`,
    );
  }

  async list(limit = 100, offset = 0): Promise<{ items: Session[]; total: number; hasMore: boolean }> {
    const [items, total] = await Promise.all([
      this.prisma.session.findMany({
        orderBy: [{ active: 'desc' }, { lastSeenAt: 'desc' }],
        take: limit,
        skip: offset,
      }),
      this.prisma.session.count(),
    ]);
    return { items, total, hasMore: offset + items.length < total };
  }

  /** 本地 revoke：只置 active=false，不向厂商发起任何操作 */
  async revoke(id: string): Promise<boolean> {
    await this.prisma.session.update({ where: { id }, data: { active: false } });
    this.logger.log(`会话已本地下线（未通知厂商）: ${id}`);
    return true;
  }

  /** 会话级封禁标记（设备级 drop 由 BannedService 负责） */
  async ban(id: string, reason?: string): Promise<Session> {
    return this.prisma.session.update({
      where: { id },
      data: { banned: true, banReason: reason?.trim() ? reason.trim() : null },
    });
  }

  async unban(id: string): Promise<Session> {
    return this.prisma.session.update({ where: { id }, data: { banned: false, banReason: null } });
  }

  /** 批量上限：与规则批量操作一致 */
  static readonly BATCH_LIMIT = 200;

  private checkBatch(ids: string[]): string[] {
    if (!Array.isArray(ids) || ids.length > SessionsService.BATCH_LIMIT) {
      throw new BadRequestException({ status: 400, msg: 'batch_limit_exceeded', data: null });
    }
    return [...new Set(ids.filter((id) => typeof id === 'string' && id.length > 0))];
  }

  async batchBan(ids: string[], reason?: string): Promise<number> {
    const clean = this.checkBatch(ids);
    if (clean.length === 0) return 0;
    const why = reason?.trim() ? reason.trim() : null;
    const result = await this.prisma.session.updateMany({
      where: { id: { in: clean } },
      data: { banned: true, banReason: why },
    });
    // 设备黑名单同步由 BannedService 在 resolver 层处理（避免服务互相依赖）
    return result.count;
  }

  async batchUnban(ids: string[]): Promise<number> {
    const clean = this.checkBatch(ids);
    if (clean.length === 0) return 0;
    const result = await this.prisma.session.updateMany({
      where: { id: { in: clean } },
      data: { banned: false, banReason: null },
    });
    return result.count;
  }

  async moveToGroup(ids: string[], groupId: string | null): Promise<number> {
    const clean = this.checkBatch(ids);
    if (clean.length === 0) return 0;
    const result = await this.prisma.session.updateMany({
      where: { id: { in: clean } },
      data: { userGroupId: groupId },
    });
    return result.count;
  }

  async exportSessions(ids: string[]): Promise<string> {
    const clean = this.checkBatch(ids);
    const rows = clean.length > 0 ? await this.prisma.session.findMany({ where: { id: { in: clean } } }) : [];
    return JSON.stringify(
      {
        version: 1,
        exportedAt: new Date().toISOString(),
        sessions: rows.map((row) => redactObject(row)),
      },
      null,
      2,
    );
  }

  /** 供踢人服务使用：按 id 批量取会话 */
  findByIds(ids: string[]): Promise<Session[]> {
    const clean = this.checkBatch(ids);
    if (clean.length === 0) return Promise.resolve([]);
    return this.prisma.session.findMany({ where: { id: { in: clean } } });
  }

  /** 供踢人服务使用：是否存在该 deviceKey 的活跃会话 */
  async hasActiveDevice(deviceKey: string): Promise<boolean> {
    const key = normalizeText(deviceKey);
    if (!key) return false;
    const count = await this.prisma.session.count({ where: { deviceKey: key, active: true } });
    return count > 0;
  }
}

/** accountKey 归一：去空白，空值退化为占位账号 */
function normalizeAccountKey(v: string | null | undefined): string {
  const trimmed = normalizeText(v);
  return trimmed ?? UNKNOWN_ACCOUNT_KEY;
}

/** 去掉首尾空白，空串归一为 null */
function normalizeText(v: string | null | undefined): string | null {
  if (typeof v !== 'string') return null;
  const trimmed = v.trim();
  return trimmed ? trimmed : null;
}

/**
 * 合并 accountKey：已有行是真实账号、本次只是占位 "unknown" 时保留原值。
 * 否则一次解析失败的登录观测就会把已知账号改写成 unknown。
 */
function mergeAccountKey(current: string | null | undefined, incoming: string): string {
  const oldOne = normalizeText(current);
  if (incoming === UNKNOWN_ACCOUNT_KEY && oldOne && oldOne !== UNKNOWN_ACCOUNT_KEY) return oldOne;
  return incoming || oldOne || UNKNOWN_ACCOUNT_KEY;
}
