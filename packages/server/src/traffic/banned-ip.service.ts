import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import type { BannedIp } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { isLocalMachineIp, normalizeIp } from '../common/local-ip';

/** 整表快照缓存 TTL：与设备封禁同档 */
const CACHE_TTL_MS = 1_500;

interface SnapshotEntry {
  expiresAt: number | null;
}

/**
 * IP 封禁：代理热路径只查内存快照，写操作主动失效。
 * expiresAt 已过期的记录在判定阶段视为未封禁，并延迟清理数据库。
 */
@Injectable()
export class BannedIpService {
  private readonly logger = new Logger(BannedIpService.name);
  private cache = new Map<string, SnapshotEntry>();
  private cachedAt = 0;

  constructor(private readonly prisma: PrismaService) {}

  invalidate(): void {
    this.cachedAt = 0;
  }

  private async snapshot(): Promise<Map<string, SnapshotEntry>> {
    if (Date.now() - this.cachedAt < CACHE_TTL_MS) return this.cache;
    const rows = await this.prisma.bannedIp.findMany({ select: { ip: true, expiresAt: true } });
    this.cache = new Map(
      rows.map((r) => [r.ip.trim(), { expiresAt: r.expiresAt ? r.expiresAt.getTime() : null }]),
    );
    this.cachedAt = Date.now();
    return this.cache;
  }

  async isBanned(ip: string | null | undefined): Promise<boolean> {
    const key = typeof ip === 'string' ? ip.trim().replace(/^::ffff:/i, '') : '';
    if (!key) return false;
    try {
      const entry = (await this.snapshot()).get(key);
      if (!entry) return false;
      if (entry.expiresAt !== null && entry.expiresAt <= Date.now()) {
        // 过期即可清理，失败不影响判定
        void this.prisma.bannedIp.deleteMany({ where: { ip: key, expiresAt: { lt: new Date() } } })
          .then(() => this.invalidate())
          .catch(() => undefined);
        return false;
      }
      return true;
    } catch (e) {
      this.logger.warn(`读取 IP 封禁表失败，沿用旧快照: ${String(e)}`);
      const entry = this.cache.get(key);
      return !!entry && (entry.expiresAt === null || entry.expiresAt > Date.now());
    }
  }

  async ban(ip: string, reason?: string, expiresAt?: Date | null): Promise<BannedIp> {
    const key = normalizeIp(ip);
    if (!key) throw new BadRequestException({ status: 400, msg: 'ip 不能为空', data: null });
    // 硬性保护：本机地址一律不允许封禁，否则控制台会把自己锁死
    if (isLocalMachineIp(key)) {
      throw new BadRequestException({
        status: 400,
        msg: '这是本机 IP，封禁后你自己也会被挡在门外，已拒绝',
        data: null,
      });
    }
    const row = await this.prisma.bannedIp.upsert({
      where: { ip: key },
      update: { reason: reason?.trim() || null, expiresAt: expiresAt ?? null },
      create: { ip: key, reason: reason?.trim() || null, expiresAt: expiresAt ?? null },
    });
    this.invalidate();
    this.logger.warn(`IP 已封禁: ${key}${expiresAt ? ` 至 ${expiresAt.toISOString()}` : ''}`);
    return row;
  }

  async unban(ip: string): Promise<boolean> {
    const key = typeof ip === 'string' ? ip.trim().replace(/^::ffff:/i, '') : '';
    if (!key) return false;
    await this.prisma.bannedIp.deleteMany({ where: { ip: key } });
    this.invalidate();
    this.logger.log(`IP 已解封: ${key}`);
    return true;
  }

  list(): Promise<BannedIp[]> {
    return this.prisma.bannedIp.findMany({ orderBy: { createdAt: 'desc' } });
  }
}
