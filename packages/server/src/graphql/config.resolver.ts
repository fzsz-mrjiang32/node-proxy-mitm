import { Args, Context, Int, Mutation, Query, Resolver } from '@nestjs/graphql';
import { BadRequestException, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { AppConfigService, normalizeBanScope, type AppConfigView } from '../config/app-config.service';
import { TrafficService } from '../traffic/traffic.service';
import { ConfigCryptoService } from '../config/config-crypto.service';
import {
  buildConfigPayload,
  diffConfig,
  payloadDigest,
  restartRequiredFields,
  sanitizeIncoming,
  type ConfigPayload,
} from '../config/config-export';
import { parseOtaFullUrl, toOtaFullUrl } from '../config/ota-url';
import { AuditService } from '../audit/audit.service';
import { auditMeta } from '../common/audit-context';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import {
  ConfigDiffModel,
  ConfigModel,
  StatsModel,
  UpdateConfigInput,
  VersionInfoModel,
  LicenseInfoModel,
} from './types';
import { VersionService } from '../version/version.service';
import { LicenseService } from '../version/license.service';

type ResolverContext = { req?: Request };

/** AppConfigView → GraphQL ConfigModel（含计算字段 otaFullUrl） */
function toConfigModel(c: AppConfigView): ConfigModel {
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
    banScope: c.banScope,
    otaBaseUrl: c.otaBaseUrl,
    otaShareCode: c.otaShareCode,
    otaFullUrl: toOtaFullUrl(c.otaBaseUrl, c.otaShareCode),
    cookieSecure: c.cookieSecure,
    corsOrigins: c.corsOrigins,
    trustedProxies: c.trustedProxies,
    maskSensitiveBody: c.maskSensitiveBody,
    wafTrustedIps: c.wafTrustedIps,
    deviceLookupEnabled: c.deviceLookupEnabled,
    deviceLookupUrl: c.deviceLookupUrl,
    deviceLookupParamTemplate: c.deviceLookupParamTemplate,
    deviceLookupProtocol: c.deviceLookupProtocol,
    deviceLookupUserFields: c.deviceLookupUserFields,
    maxUploadBytes: c.maxUploadBytes,
  };
}

@Resolver()
@UseGuards(JwtAuthGuard)
export class ConfigResolver {
  constructor(
    private readonly appConfig: AppConfigService,
    private readonly trafficService: TrafficService,
    private readonly versionService: VersionService,
    private readonly licenseService: LicenseService,
    private readonly crypto: ConfigCryptoService,
    private readonly audit: AuditService,
  ) {}

  @Query(() => ConfigModel)
  async config(): Promise<ConfigModel> {
    return toConfigModel(await this.appConfig.get());
  }

  @Mutation(() => ConfigModel)
  async updateConfig(@Args('input', { type: () => UpdateConfigInput }) input: UpdateConfigInput): Promise<ConfigModel> {
    let c: AppConfigView;
    try {
      c = await this.appConfig.update({
        upstreamBase: input.upstreamBase,
        loginExpiredStatus: input.loginExpiredStatus,
        loginExpiredMessage: input.loginExpiredMessage,
        minErrorSamples: input.minErrorSamples,
        bannedDefaultMethod: input.bannedDefaultMethod,
        banScope: input.banScope === undefined ? undefined : normalizeBanScope(input.banScope),
        otaBaseUrl: input.otaBaseUrl,
        otaShareCode: input.otaShareCode,
        cookieSecure: input.cookieSecure,
        corsOrigins: input.corsOrigins,
        trustedProxies: input.trustedProxies,
        maskSensitiveBody: input.maskSensitiveBody,
        wafTrustedIps: input.wafTrustedIps,
        deviceLookupEnabled: input.deviceLookupEnabled,
        deviceLookupUrl: input.deviceLookupUrl,
        deviceLookupParamTemplate: input.deviceLookupParamTemplate,
        deviceLookupProtocol: input.deviceLookupProtocol,
        deviceLookupUserFields: input.deviceLookupUserFields,
        maxUploadBytes: input.maxUploadBytes,
      });
    } catch (e) {
      // 规范化函数抛的是普通 Error（地址非法 / 字符不在白名单），转成 400 语义
      throw new BadRequestException(String(e instanceof Error ? e.message : e));
    }
    // 更新源可能变了，版本缓存跟着作废
    this.versionService.clearCache();
    return toConfigModel(c);
  }

  /**
   * OTA 单输入框：后端把完整 URL 拆成 otaBaseUrl + otaShareCode 两字段存库，
   * 历史两字段配置零迁移（完整 URL 由计算字段回填）。
   */
  @Mutation(() => ConfigModel)
  async updateOtaFullUrl(@Args('url') url: string, @Context() ctx?: ResolverContext): Promise<ConfigModel> {
    const parts = parseOtaFullUrl(url);
    const c = await this.appConfig.update({ otaBaseUrl: parts.baseUrl, otaShareCode: parts.shareCode });
    this.versionService.clearCache();
    // 分享码是敏感项：审计只记 baseUrl，不记 shareCode
    await this.audit.record({
      action: 'config.updateOtaFullUrl',
      ...auditMeta(ctx),
      detail: { baseUrl: parts.baseUrl, hasShareCode: !!parts.shareCode },
    });
    return toConfigModel(c);
  }

  /** 加密导出：返回 base64 JSON 信封文本；口令不落库、不进审计 */
  @Query(() => String)
  async exportConfig(
    @Args('passphrase') passphrase: string,
    @Context() ctx?: ResolverContext,
  ): Promise<string> {
    const payload = buildConfigPayload(await this.appConfig.get());
    const envelope = this.crypto.encrypt(payload, passphrase);
    await this.audit.record({
      action: 'config.export',
      ...auditMeta(ctx),
      detail: { version: payload.version, digest: payloadDigest(payload) },
    });
    return envelope;
  }

  /** 恢复前差异预览：解密 + 逐字段比对，不落库 */
  @Query(() => ConfigDiffModel)
  async previewConfigImport(
    @Args('passphrase') passphrase: string,
    @Args('payload') payload: string,
  ): Promise<ConfigDiffModel> {
    const incoming = this.crypto.decrypt(payload, passphrase) as unknown as ConfigPayload;
    return diffConfig(await this.appConfig.get(), incoming);
  }

  /**
   * 恢复配置：apply=false 只预览（复用 preview 口径）；apply=true 白名单写库。
   * 未知字段忽略，进程级字段恢复后由前端提示"需重启"。
   */
  @Mutation(() => ConfigDiffModel)
  async importConfig(
    @Args('passphrase') passphrase: string,
    @Args('payload') payload: string,
    @Args('apply') apply: boolean,
    @Context() ctx?: ResolverContext,
  ): Promise<ConfigDiffModel> {
    const incoming = this.crypto.decrypt(payload, passphrase) as unknown as ConfigPayload;
    const diff = diffConfig(await this.appConfig.get(), incoming);
    if (!apply) return diff;

    const changedFields = diff.changes.filter((c) => c.changed).map((c) => c.field);
    await this.audit.record({
      action: 'config.import',
      ...auditMeta(ctx),
      detail: {
        version: diff.version,
        digest: payloadDigest(incoming),
        changedFields,
        restartRequired: restartRequiredFields(diff),
      },
    });
    try {
      await this.appConfig.update(sanitizeIncoming(incoming));
    } catch (e) {
      throw new BadRequestException(`恢复配置失败：${String(e instanceof Error ? e.message : e)}`);
    }
    this.versionService.clearCache();
    return diff;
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
        sBlocked: s.statusBuckets.sBlocked,
      },
      series: s.series,
      hourly: s.hourly,
      topPaths: s.topPaths,
      byMethod: s.byMethod,
      byStatus: s.byStatus,
      topRules: s.topRules,
    };
  }

  /** refresh=true 时清掉 1h 缓存立即回源（关于页「检查更新」按钮用） */
  @Query(() => VersionInfoModel)
  async versionInfo(@Args('refresh', { type: () => Boolean, nullable: true }) refresh?: boolean): Promise<VersionInfoModel> {
    if (refresh) this.versionService.clearCache();
    return this.versionService.info();
  }

  /** 许可证信息（关于页展示）：元信息 + LICENSE 全文 */
  @Query(() => LicenseInfoModel)
  licenseInfo(): LicenseInfoModel {
    return this.licenseService.info();
  }
}
