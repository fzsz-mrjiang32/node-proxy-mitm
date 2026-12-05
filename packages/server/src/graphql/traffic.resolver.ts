import { Args, Context, ID, Int, Mutation, Parent, Query, ResolveField, Resolver } from '@nestjs/graphql';
import { UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import type { TrafficLog } from '@prisma/client';
import { TrafficService, type TrafficFilter } from '../traffic/traffic.service';
import { CrawlerService, type CrawlerEvaluation } from '../traffic/crawler.service';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { toJsonText } from '../common/json-field';
import { auditMeta } from '../common/audit-context';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import {
  ClearResultModel,
  ClearTrafficInput,
  ExportResultModel,
  TrafficFilterInput,
  TrafficLogModel,
  TrafficPageModel,
} from './types';

type ResolverContext = { req?: Request };

/** GraphQL 入参 → Service 过滤条件：列表与导出共用，保证筛选口径一致 */
function toTrafficFilter(f: TrafficFilterInput): TrafficFilter {
  return {
    path: f.path,
    method: f.method,
    status: f.status,
    statusPattern: f.statusPattern,
    fuzzyFields: f.fuzzyFields,
    fuzzyText: f.fuzzyText,
    userName: f.userName,
    userNames: f.userNames,
    deviceKey: f.deviceKey,
    kind: f.kind,
    banned: f.banned === 'only' || f.banned === 'all' || f.banned === 'hide' ? f.banned : 'hide',
    from: f.from,
    to: f.to,
    limit: f.limit,
    offset: f.offset,
  };
}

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
    matchedRules: t.matchedRules ?? null,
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
    // 以下三项由 @ResolveField 实时覆盖；这里只是满足 GraphQL 非空契约的占位
    crawlerScore: t.crawlerScore ?? 0,
    crawlerLabel: t.crawlerLabel ?? 'low',
    crawlerHits: t.crawlerHits ?? '{}',
    crawlerManualFlag: t.crawlerManualFlag ?? false,
  };
}

@Resolver(() => TrafficLogModel)
@UseGuards(JwtAuthGuard)
export class TrafficResolver {
  /** 规则名缓存：命中规则名在列表/详情里都要展示，短 TTL 缓存避免逐行查库 */
  private readonly ruleNames = new Map<string, string>();
  private ruleNamesAt = 0;
  private static readonly RULE_NAME_TTL = 10_000;

  constructor(
    private readonly trafficService: TrafficService,
    private readonly prisma: PrismaService,
    private readonly crawler: CrawlerService,
    private readonly audit: AuditService,
  ) {}

  /** 命中规则名：按 id 解析，规则已删除时回落为 id 本身 */
  @ResolveField(() => String, { name: 'matchedRuleName', nullable: true })
  async matchedRuleName(@Parent() row: TrafficLogModel): Promise<string | null> {
    if (!row.matchedRuleId) return null;
    const now = Date.now();
    if (now - this.ruleNamesAt > TrafficResolver.RULE_NAME_TTL) {
      this.ruleNames.clear();
      this.ruleNamesAt = now;
    }
    const cached = this.ruleNames.get(row.matchedRuleId);
    if (cached !== undefined) return cached;
    const rule = await this.prisma.rule.findUnique({
      where: { id: row.matchedRuleId },
      select: { name: true },
    });
    const name = rule?.name ?? row.matchedRuleId;
    this.ruleNames.set(row.matchedRuleId, name);
    return name;
  }

  /**
   * 爬虫特征度实时计算：三个 @ResolveField 共用一次评分，
   * 用 WeakMap 按 parent 对象缓存（同一条记录在一条 GraphQL 查询里只算一次）。
   */
  private readonly crawlerCache = new WeakMap<TrafficLogModel, CrawlerEvaluation>();

  private async evaluate(row: TrafficLogModel): Promise<CrawlerEvaluation> {
    const cached = this.crawlerCache.get(row);
    if (cached) return cached;
    const result = await this.crawler.evaluate({
      path: row.path,
      reqHeaders: row.reqHeaders,
      reqBody: row.reqBody,
    });
    this.crawlerCache.set(row, result);
    return result;
  }

  @ResolveField(() => Int, { name: 'crawlerScore' })
  async crawlerScore(@Parent() row: TrafficLogModel): Promise<number> {
    return (await this.evaluate(row)).score;
  }

  @ResolveField(() => String, { name: 'crawlerLabel' })
  async crawlerLabel(@Parent() row: TrafficLogModel): Promise<string> {
    return (await this.evaluate(row)).label;
  }

  @ResolveField(() => String, { name: 'crawlerHits' })
  async crawlerHits(@Parent() row: TrafficLogModel): Promise<string> {
    return (await this.evaluate(row)).hitsText;
  }

  @Query(() => TrafficPageModel)
  async traffic(@Args('filter', { type: () => TrafficFilterInput, nullable: true }) filter?: TrafficFilterInput): Promise<TrafficPageModel> {
    const f = filter ?? {};
    const { items, total, hasMore } = await this.trafficService.query(toTrafficFilter(f));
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

  /** 清空前显示影响条数（clear_body 只统计有响应体的记录） */
  @Query(() => Int)
  async countTrafficToClear(@Args('input', { type: () => ClearTrafficInput }) input: ClearTrafficInput): Promise<number> {
    return this.trafficService.countToClear(input);
  }

  /** 两模式清空：delete 物理删 / clear_body 仅清响应体；审计 traffic.clear */
  @Mutation(() => ClearResultModel)
  async clearTrafficResponses(
    @Args('input', { type: () => ClearTrafficInput }) input: ClearTrafficInput,
    @Context() ctx?: ResolverContext,
  ): Promise<ClearResultModel> {
    const result = await this.trafficService.clear(input);
    await this.audit.record({
      action: 'traffic.clear',
      ...auditMeta(ctx),
      detail: {
        mode: result.mode,
        before: input.before ? input.before.toISOString() : null,
        all: input.all === true,
        count: result.count,
      },
    });
    return result;
  }

  /** 按筛选条件导出响应 JSON（敏感头 <redacted> 占位），审计 traffic.exportResponses */
  @Mutation(() => ExportResultModel)
  async exportTrafficResponses(
    @Args('filter', { type: () => TrafficFilterInput }) filter: TrafficFilterInput,
    @Context() ctx?: ResolverContext,
  ): Promise<ExportResultModel> {
    const json = await this.trafficService.exportResponses(toTrafficFilter(filter));
    let count = 0;
    try {
      const parsed = JSON.parse(json) as { count?: number };
      count = typeof parsed.count === 'number' ? parsed.count : 0;
    } catch {
      count = 0;
    }
    await this.audit.record({
      action: 'traffic.exportResponses',
      ...auditMeta(ctx),
      detail: { filter, count },
    });
    return { json };
  }
}
