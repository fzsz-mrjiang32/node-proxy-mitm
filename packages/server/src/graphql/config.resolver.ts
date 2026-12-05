import { Args, Int, Mutation, Query, Resolver } from '@nestjs/graphql';
import { BadRequestException, UseGuards } from '@nestjs/common';
import { AppConfigService } from '../config/app-config.service';
import { TrafficService } from '../traffic/traffic.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { ConfigModel, StatsModel, UpdateConfigInput, VersionInfoModel } from './types';
import { VersionService } from '../version/version.service';

@Resolver()
@UseGuards(JwtAuthGuard)
export class ConfigResolver {
  constructor(
    private readonly appConfig: AppConfigService,
    private readonly trafficService: TrafficService,
    private readonly versionService: VersionService,
  ) {}

  @Query(() => ConfigModel)
  async config(): Promise<ConfigModel> {
    const c = await this.appConfig.get();
    return {
      upstreamBase: c.upstreamBase,
      loginExpiredStatus: c.loginExpiredStatus,
      loginExpiredMessage: c.loginExpiredMessage,
      consolePath: c.consolePath,
      consoleEnabled: c.consoleEnabled,
      consolePort: c.consolePort,
      defaultProxy: c.defaultProxy,
      theme: c.theme,
      minErrorSamples: c.minErrorSamples,
      bannedDefaultMethod: c.bannedDefaultMethod,
      otaBaseUrl: c.otaBaseUrl,
      otaShareCode: c.otaShareCode,
      cookieSecure: c.cookieSecure,
      corsOrigins: c.corsOrigins,
      trustedProxies: c.trustedProxies,
    };
  }

  @Mutation(() => ConfigModel)
  async updateConfig(@Args('input', { type: () => UpdateConfigInput }) input: UpdateConfigInput): Promise<ConfigModel> {
    let c;
    try {
      c = await this.appConfig.update({
        upstreamBase: input.upstreamBase,
        loginExpiredStatus: input.loginExpiredStatus,
        loginExpiredMessage: input.loginExpiredMessage,
        minErrorSamples: input.minErrorSamples,
        bannedDefaultMethod: input.bannedDefaultMethod,
        otaBaseUrl: input.otaBaseUrl,
        otaShareCode: input.otaShareCode,
        cookieSecure: input.cookieSecure,
        corsOrigins: input.corsOrigins,
        trustedProxies: input.trustedProxies,
      });
    } catch (e) {
      // 规范化函数抛的是普通 Error（地址非法 / 字符不在白名单），转成 400 语义
      throw new BadRequestException(String(e instanceof Error ? e.message : e));
    }
    // 更新源可能变了，版本缓存跟着作废
    this.versionService.clearCache();
    return {
      upstreamBase: c.upstreamBase,
      loginExpiredStatus: c.loginExpiredStatus,
      loginExpiredMessage: c.loginExpiredMessage,
      consolePath: c.consolePath,
      consoleEnabled: c.consoleEnabled,
      consolePort: c.consolePort,
      defaultProxy: c.defaultProxy,
      theme: c.theme,
      minErrorSamples: c.minErrorSamples,
      bannedDefaultMethod: c.bannedDefaultMethod,
      otaBaseUrl: c.otaBaseUrl,
      otaShareCode: c.otaShareCode,
      cookieSecure: c.cookieSecure,
      corsOrigins: c.corsOrigins,
      trustedProxies: c.trustedProxies,
    };
  }

  @Query(() => StatsModel)
  async stats(@Args('range', { type: () => Int, nullable: true }) range?: number): Promise<StatsModel> {
    const c = await this.appConfig.get();
    const s = await this.trafficService.stats(range ?? 24, c.minErrorSamples);
    // 显式映射：Service 的返回结构不直接暴露给 GraphQL Schema，
    // 以后 Service 内部字段调整（例如新增内部诊断字段）不会破坏对外的 GraphQL 契约。
    return {
      rangeHours: s.rangeHours,
      total: s.total,
      matched: s.matched,
      avgDurationMs: s.avgDurationMs,
      errorRate: s.errorRate,
      errorRateReady: s.errorRateReady,
      p50: s.p50,
      p95: s.p95,
      p99: s.p99,
      reqPerSec: s.reqPerSec,
      statusBuckets: {
        s2xx: s.statusBuckets.s2xx,
        s3xx: s.statusBuckets.s3xx,
        s4xx: s.statusBuckets.s4xx,
        s5xx: s.statusBuckets.s5xx,
      },
      series: s.series,
      hourly: s.hourly,
      topPaths: s.topPaths,
    };
  }

  /** refresh=true 时清掉 1h 缓存立即回源（关于页「检查更新」按钮用） */
  @Query(() => VersionInfoModel)
  async versionInfo(@Args('refresh', { type: () => Boolean, nullable: true }) refresh?: boolean): Promise<VersionInfoModel> {
    if (refresh) this.versionService.clearCache();
    return this.versionService.info();
  }
}
