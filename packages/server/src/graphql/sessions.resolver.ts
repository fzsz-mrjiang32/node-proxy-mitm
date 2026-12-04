import { Args, ID, Int, Mutation, Query, Resolver } from '@nestjs/graphql';
import { UseGuards } from '@nestjs/common';
import type { Session } from '@prisma/client';
import { SessionsService } from '../traffic/sessions.service';
import { BannedService } from '../traffic/banned.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { BatchResultModel, BannedDeviceModel, ExportResultModel, SessionModel, SessionPageModel } from './types';

function toSessionModel(s: Session): SessionModel {
  return {
    id: s.id,
    accountKey: s.accountKey,
    userName: s.userName,
    deviceKey: s.deviceKey,
    // 库里本就是掩码 "***"，这里再兜一层，确保任何时候都不会把明文带到前端
    token: s.token ? '***' : null,
    source: s.source,
    lastSeenAt: s.lastSeenAt,
    active: s.active,
    banned: s.banned,
    banReason: s.banReason,
    userGroupId: s.userGroupId ?? null,
    createdAt: s.createdAt,
  };
}

@Resolver(() => SessionModel)
@UseGuards(JwtAuthGuard)
export class SessionsResolver {
  constructor(
    private readonly sessionsService: SessionsService,
    private readonly bannedService: BannedService,
  ) {}

  @Query(() => SessionPageModel)
  async sessions(
    @Args('limit', { type: () => Int, nullable: true }) limit?: number,
    @Args('offset', { type: () => Int, nullable: true }) offset?: number,
  ): Promise<SessionPageModel> {
    const { items, total, hasMore } = await this.sessionsService.list(limit ?? 100, offset ?? 0);
    return { items: items.map(toSessionModel), total, hasMore };
  }

  @Query(() => [BannedDeviceModel])
  async bannedDevices(): Promise<BannedDeviceModel[]> {
    const rows = await this.bannedService.list();
    return rows.map((r) => ({ deviceKey: r.deviceKey, reason: r.reason, createdAt: r.createdAt }));
  }

  /**
   * 封禁某条会话：会话行打 banned 标记；若该会话有 deviceKey，
   * 同时写入设备黑名单 —— 之后该设备的请求在代理层直接被 drop。
   */
  @Mutation(() => Boolean)
  async banSession(
    @Args('id', { type: () => ID }) id: string,
    @Args('reason', { type: () => String, nullable: true }) reason?: string,
  ): Promise<boolean> {
    const session = await this.sessionsService.get(id);
    await this.sessionsService.ban(id, reason);
    if (session.deviceKey) await this.bannedService.ban(session.deviceKey, reason);
    return true;
  }

  @Mutation(() => Boolean)
  async unbanSession(@Args('id', { type: () => ID }) id: string): Promise<boolean> {
    const session = await this.sessionsService.get(id);
    if (session.deviceKey) await this.bannedService.unban(session.deviceKey);
    else await this.sessionsService.unban(id);
    return true;
  }

  @Mutation(() => Boolean)
  async banDevice(
    @Args('deviceKey', { type: () => String }) deviceKey: string,
    @Args('reason', { type: () => String, nullable: true }) reason?: string,
  ): Promise<boolean> {
    await this.bannedService.ban(deviceKey, reason);
    return true;
  }

  @Mutation(() => Boolean)
  async unbanDevice(@Args('deviceKey', { type: () => String }) deviceKey: string): Promise<boolean> {
    await this.bannedService.unban(deviceKey);
    return true;
  }

  /** 本地 revoke：只把本地 active 置 false，不向厂商发起任何操作 */
  @Mutation(() => Boolean)
  async revokeSession(@Args('id', { type: () => ID }) id: string): Promise<boolean> {
    return this.sessionsService.revoke(id);
  }

  @Mutation(() => BatchResultModel)
  async batchBanSessions(
    @Args('ids', { type: () => [ID] }) ids: string[],
    @Args('reason', { type: () => String, nullable: true }) reason?: string,
  ): Promise<BatchResultModel> {
    const rows = await this.sessionsService.findByIds(ids);
    const count = await this.sessionsService.batchBan(ids, reason);
    const devices = rows.map((r) => r.deviceKey).filter((k): k is string => !!k);
    if (devices.length > 0) await this.bannedService.banMany(devices, reason);
    return { count };
  }

  @Mutation(() => BatchResultModel)
  async batchUnbanSessions(@Args('ids', { type: () => [ID] }) ids: string[]): Promise<BatchResultModel> {
    const rows = await this.sessionsService.findByIds(ids);
    const count = await this.sessionsService.batchUnban(ids);
    const devices = rows.map((r) => r.deviceKey).filter((k): k is string => !!k);
    if (devices.length > 0) await this.bannedService.unbanMany(devices);
    return { count };
  }

  @Mutation(() => BatchResultModel)
  async moveSessionsToGroup(
    @Args('ids', { type: () => [ID] }) ids: string[],
    @Args('groupId', { type: () => ID, nullable: true }) groupId?: string | null,
  ): Promise<BatchResultModel> {
    return { count: await this.sessionsService.moveToGroup(ids, groupId ?? null) };
  }

  @Mutation(() => ExportResultModel)
  async exportSessions(@Args('ids', { type: () => [ID] }) ids: string[]): Promise<ExportResultModel> {
    return { json: await this.sessionsService.exportSessions(ids) };
  }
}
