import { Args, Int, Query, Resolver } from '@nestjs/graphql';
import { UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { IpIdentityService, type IpIdentityRange } from '../traffic/ip-identity.service';
import { IpIdentityModel } from './ip-identity.types';

/** 允许的时间范围，超出范围一律按 24h 处理 */
const RANGES: readonly IpIdentityRange[] = ['1h', '24h', '7d', '30d'];

/**
 * IP 身份页数据源。
 *
 * 封禁 / 解封复用 gateway.resolver 里已有的 banIp / unbanIp mutation，
 * 这里只负责读，不重复定义写接口。
 */
@Resolver(() => IpIdentityModel)
@UseGuards(JwtAuthGuard)
export class IpIdentityResolver {
  constructor(private readonly service: IpIdentityService) {}

  @Query(() => [IpIdentityModel])
  async ipIdentities(
    @Args('range', { nullable: true }) range?: string,
    @Args('keyword', { nullable: true }) keyword?: string,
    @Args('onlyBound', { type: () => Boolean, nullable: true }) onlyBound?: boolean,
    @Args('take', { type: () => Int, nullable: true }) take?: number,
  ): Promise<IpIdentityModel[]> {
    const normalized = RANGES.includes(range as IpIdentityRange) ? (range as IpIdentityRange) : undefined;
    const rows = await this.service.list({
      range: normalized,
      keyword: keyword ?? undefined,
      onlyBound: onlyBound === true,
      take: take ?? undefined,
    });
    return rows.map((r) => ({
      ip: r.ip,
      count: r.count,
      lastSeen: r.lastSeen,
      geo: r.geo,
      userName: r.userName,
      accountKey: r.accountKey,
      banned: r.banned,
      banExpiresAt: r.banExpiresAt,
      tag: r.tag,
      whitelisted: r.whitelisted,
    }));
  }
}
