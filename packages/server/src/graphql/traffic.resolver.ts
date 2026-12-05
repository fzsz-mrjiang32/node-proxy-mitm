import { Args, ID, Int, Query, Resolver } from '@nestjs/graphql';
import { UseGuards } from '@nestjs/common';
import type { TrafficLog } from '@prisma/client';
import { TrafficService } from '../traffic/traffic.service';
import { toJsonText } from '../common/json-field';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { TrafficFilterInput, TrafficLogModel, TrafficPageModel } from './types';

function toTrafficModel(t: TrafficLog): TrafficLogModel {
  return {
    id: t.id,
    ts: t.ts,
    method: t.method,
    path: t.path,
    query: t.query,
    reqHeaders: toJsonText(t.reqHeaders),
    reqBody: t.reqBody,
    status: t.status,
    respHeaders: toJsonText(t.respHeaders),
    respBody: t.respBody,
    durationMs: t.durationMs,
    matchedRuleId: t.matchedRuleId,
    upstreamUrl: t.upstreamUrl,
    contentType: t.contentType,
    bodyIsBinary: t.bodyIsBinary,
    timingRuleMs: t.timingRuleMs,
    timingUpstreamMs: t.timingUpstreamMs,
    timingBodyMs: t.timingBodyMs,
    reqSize: t.reqSize,
    respSize: t.respSize,
    errorType: t.errorType,
    errorMessage: t.errorMessage,
    clientIp: t.clientIp,
    clientIpGeo: t.clientIpGeo ?? '',
    upstreamIp: t.upstreamIp,
    upstreamPort: t.upstreamPort,
    httpVersion: t.httpVersion,
    tlsVersion: t.tlsVersion,
    timingDnsMs: t.timingDnsMs,
    timingTcpMs: t.timingTcpMs,
    timingTlsMs: t.timingTlsMs,
    timingTtfbMs: t.timingTtfbMs,
    timingDownloadMs: t.timingDownloadMs,
    reqContentType: t.reqContentType,
    userName: t.userName,
    accountKey: t.accountKey,
    deviceKey: t.deviceKey,
    tokenHash: t.tokenHash,
    kind: t.kind,
    siteId: t.siteId,
    siteName: t.siteName,
    note: t.note,
  };
}

@Resolver(() => TrafficLogModel)
@UseGuards(JwtAuthGuard)
export class TrafficResolver {
  constructor(private readonly trafficService: TrafficService) {}

  @Query(() => TrafficPageModel)
  async traffic(@Args('filter', { type: () => TrafficFilterInput, nullable: true }) filter?: TrafficFilterInput): Promise<TrafficPageModel> {
    const f = filter ?? {};
    const { items, total, hasMore } = await this.trafficService.query({
      path: f.path,
      method: f.method,
      status: f.status,
      userName: f.userName,
      userNames: f.userNames,
      deviceKey: f.deviceKey,
      kind: f.kind,
      banned: f.banned === 'only' || f.banned === 'all' ? f.banned : 'hide',
      from: f.from,
      to: f.to,
      limit: f.limit,
      offset: f.offset,
    });
    return { items: items.map(toTrafficModel), total, hasMore };
  }

  /** 单条详情：列表不再带请求/响应体，点开抽屉时按需拉取 */
  @Query(() => TrafficLogModel)
  async trafficDetail(@Args('id', { type: () => ID }) id: string): Promise<TrafficLogModel> {
    return toTrafficModel(await this.trafficService.findById(id));
  }

  /** 用户筛选下拉选项 */
  @Query(() => [String])
  async trafficUserOptions(@Args('search', { type: () => String, nullable: true }) search?: string): Promise<string[]> {
    return this.trafficService.distinctUsers(search ?? '');
  }

  /** 单点回溯：某条请求前后的同路径历史 */
  @Query(() => TrafficPageModel)
  async trafficNear(
    @Args('id', { type: () => ID }) id: string,
    @Args('radius', { type: () => Int, nullable: true }) radius?: number,
  ): Promise<TrafficPageModel> {
    const { items, index } = await this.trafficService.near(id, radius ?? 15);
    return { items: items.map(toTrafficModel), total: items.length, hasMore: false, anchorIndex: index };
  }
}
