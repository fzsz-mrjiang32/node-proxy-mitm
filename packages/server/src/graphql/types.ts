import { Field, Float, ID, InputType, Int, ObjectType } from '@nestjs/graphql';

@ObjectType('Rule')
export class RuleModel {
  @Field(() => ID) id!: string;
  @Field() name!: string;
  @Field() enabled!: boolean;
  @Field(() => Int) priority!: number;
  @Field(() => String, { nullable: true }) matchMethod?: string | null;
  @Field() matchPath!: string;
  @Field() action!: string;
  @Field(() => Int, { nullable: true }) mockStatus?: number | null;
  @Field(() => String, { nullable: true }) mockBody?: string | null;
  /** JSON 字符串（避免引入额外 scalar 依赖，前端 parse 后编辑） */
  @Field(() => String, { nullable: true }) rewritePatch?: string | null;
  @Field(() => String, { nullable: true }) rewriteJsonPatch?: string | null;
  @Field(() => String, { nullable: true }) rewriteReqBody?: string | null;
  @Field(() => Int, { nullable: true }) delayMs?: number | null;
  @Field(() => String, { nullable: true }) note?: string | null;
  /** 作用域：JSON 数组存 siteId；'[]' 表示全局 */
  @Field(() => String, { nullable: true }) scopeSiteIds?: string | null;
  /** LEGACY | HEADERS | STEPS */
  @Field() rewriteMode!: string;
  @Field(() => String, { nullable: true }) rewriteResHeaders?: string | null;
  @Field(() => String, { nullable: true }) rewriteReqHeaders?: string | null;
  @Field(() => String, { nullable: true }) rewriteSteps?: string | null;
  @Field(() => String, { nullable: true }) rewriteVariables?: string | null;
  @Field(() => String, { nullable: true }) ruleGroupId?: string | null;
  @Field() userGroupScope!: string;
  @Field(() => Date) createdAt!: Date;
  @Field(() => Date) updatedAt!: Date;
}

@ObjectType('RuleGroup')
export class RuleGroupModel {
  @Field(() => ID) id!: string;
  @Field() name!: string;
  @Field(() => Date) createdAt!: Date;
}

@ObjectType('UserGroup')
export class UserGroupModel {
  @Field(() => ID) id!: string;
  @Field() name!: string;
  @Field(() => Date) createdAt!: Date;
}

@ObjectType('BannedIp')
export class BannedIpModel {
  @Field(() => ID) id!: string;
  @Field() ip!: string;
  @Field(() => String, { nullable: true }) reason?: string | null;
  @Field(() => Date) createdAt!: Date;
  @Field(() => Date, { nullable: true }) expiresAt?: Date | null;
}

@ObjectType('AuditLog')
export class AuditLogModel {
  @Field(() => ID) id!: string;
  @Field() action!: string;
  @Field(() => String, { nullable: true }) target?: string | null;
  @Field() operator!: string;
  @Field(() => String, { nullable: true }) sourceIp?: string | null;
  @Field() detail!: string;
  @Field(() => Date) createdAt!: Date;
}

@ObjectType('TrafficLog')
export class TrafficLogModel {
  @Field(() => ID) id!: string;
  @Field(() => Date) ts!: Date;
  @Field() method!: string;
  @Field() path!: string;
  @Field(() => String, { nullable: true }) query?: string | null;
  @Field(() => String) reqHeaders!: string;
  @Field(() => String, { nullable: true }) reqBody?: string | null;
  @Field(() => Int) status!: number;
  @Field(() => String) respHeaders!: string;
  @Field(() => String, { nullable: true }) respBody?: string | null;
  @Field(() => Int) durationMs!: number;
  @Field(() => String, { nullable: true }) matchedRuleId?: string | null;
  @Field(() => String, { nullable: true }) upstreamUrl?: string | null;
  @Field(() => String, { nullable: true }) contentType?: string | null;
  @Field() bodyIsBinary!: boolean;
  @Field(() => Int, { nullable: true }) timingRuleMs?: number | null;
  @Field(() => Int, { nullable: true }) timingUpstreamMs?: number | null;
  @Field(() => Int, { nullable: true }) timingBodyMs?: number | null;
  @Field(() => Int, { nullable: true }) reqSize?: number | null;
  @Field(() => Int, { nullable: true }) respSize?: number | null;
  @Field(() => String, { nullable: true }) errorType?: string | null;
  @Field(() => String, { nullable: true }) errorMessage?: string | null;
  @Field(() => String, { nullable: true }) clientIp?: string | null;
  @Field() clientIpGeo!: string;
  @Field(() => String, { nullable: true }) upstreamIp?: string | null;
  @Field(() => Int, { nullable: true }) upstreamPort?: number | null;
  @Field(() => String, { nullable: true }) httpVersion?: string | null;
  @Field(() => String, { nullable: true }) tlsVersion?: string | null;
  @Field(() => Int, { nullable: true }) timingDnsMs?: number | null;
  @Field(() => Int, { nullable: true }) timingTcpMs?: number | null;
  @Field(() => Int, { nullable: true }) timingTlsMs?: number | null;
  @Field(() => Int, { nullable: true }) timingTtfbMs?: number | null;
  @Field(() => Int, { nullable: true }) timingDownloadMs?: number | null;
  @Field(() => String, { nullable: true }) reqContentType?: string | null;
  @Field(() => String, { nullable: true }) userName?: string | null;
  @Field(() => String, { nullable: true }) accountKey?: string | null;
  @Field(() => String, { nullable: true }) deviceKey?: string | null;
  @Field(() => String, { nullable: true }) tokenHash?: string | null;
  @Field(() => String, { nullable: true }) kind?: string | null;
  @Field(() => String, { nullable: true }) siteId?: string | null;
  @Field(() => String, { nullable: true }) siteName?: string | null;
}

/**
 * 会话视图：账号 / deviceKey / 来源 / token(掩码) / 最近活跃 / 状态，
 * 前端"封禁 / 解封 / 本地下线"都以 id 为入参，deviceKey 明文展示（用户明确要求）。
 */
@ObjectType('Session')
export class SessionModel {
  @Field(() => ID) id!: string;
  @Field() accountKey!: string;
  @Field(() => String, { nullable: true }) userName?: string | null;
  @Field(() => String, { nullable: true }) deviceKey?: string | null;
  @Field(() => String, { nullable: true }) token?: string | null;
  @Field() source!: string;
  @Field(() => Date) lastSeenAt!: Date;
  @Field() active!: boolean;
  @Field() banned!: boolean;
  @Field(() => String, { nullable: true }) banReason?: string | null;
  @Field(() => String, { nullable: true }) userGroupId?: string | null;
  @Field(() => Date) createdAt!: Date;
}

/** 设备黑名单条目（deviceKey 明文，便于人工核对） */
@ObjectType('BannedDevice')
export class BannedDeviceModel {
  @Field() deviceKey!: string;
  @Field(() => String, { nullable: true }) reason?: string | null;
  @Field(() => Date) createdAt!: Date;
}

@ObjectType('Config')
export class ConfigModel {
  @Field() upstreamBase!: string;
  @Field(() => Int, { nullable: true }) loginExpiredStatus?: number | null;
  @Field(() => String, { nullable: true }) loginExpiredMessage?: string | null;
  @Field() consolePath!: string;
  @Field() consoleEnabled!: boolean;
  @Field(() => Int) consolePort!: number;
  @Field() defaultProxy!: boolean;
  @Field() theme!: string;
}

@ObjectType('StatsBucket')
export class StatsBucketModel {
  @Field(() => Date) hour!: Date;
  @Field(() => Int) total!: number;
  @Field(() => Int) matched!: number;
}

@ObjectType('PathCount')
export class PathCountModel {
  @Field() path!: string;
  @Field(() => Int) count!: number;
}

@ObjectType('Stats')
export class StatsModel {
  @Field(() => Int) rangeHours!: number;
  @Field(() => Int) total!: number;
  @Field(() => Int) matched!: number;
  @Field(() => Float) avgDurationMs!: number;
  @Field(() => Float) errorRate!: number;
  /** 是否有足够样本让错误率可信；前端据此显示「样本不足」 */
  @Field() errorRateReady!: boolean;
  @Field(() => [StatsBucketModel]) series!: StatsBucketModel[];
  @Field(() => [PathCountModel]) topPaths!: PathCountModel[];
}

@ObjectType('RulePage')
export class RulePageModel {
  @Field(() => [RuleModel]) items!: RuleModel[];
  @Field(() => Int) total!: number;
  @Field() hasMore!: boolean;
}

@ObjectType('TrafficPage')
export class TrafficPageModel {
  @Field(() => [TrafficLogModel]) items!: TrafficLogModel[];
  @Field(() => Int) total!: number;
  @Field() hasMore!: boolean;
  /** trafficNear 返回：锚点（当前这条）在 items 中的下标 */
  @Field(() => Int, { nullable: true }) anchorIndex?: number | null;
}

@ObjectType('SessionPage')
export class SessionPageModel {
  @Field(() => [SessionModel]) items!: SessionModel[];
  @Field(() => Int) total!: number;
  @Field() hasMore!: boolean;
}

@ObjectType('BatchResult')
export class BatchResultModel {
  @Field(() => Int) count!: number;
}

@ObjectType('ExportResult')
export class ExportResultModel {
  @Field() json!: string;
}

@ObjectType('KickResult')
export class KickResultModel {
  @Field(() => ID) id!: string;
  @Field() ok!: boolean;
  @Field(() => String, { nullable: true }) reason?: string | null;
}

@ObjectType('AuditLogPage')
export class AuditLogPageModel {
  @Field(() => [AuditLogModel]) items!: AuditLogModel[];
  @Field(() => Int) total!: number;
}

@ObjectType('VersionInfo')
export class VersionInfoModel {
  @Field() current!: string;
  @Field(() => String, { nullable: true }) latest?: string | null;
  @Field() updateAvailable!: boolean;
  @Field() changelog!: string;
  @Field(() => Date, { nullable: true }) checkedAt?: Date | null;
}

@InputType()
export class TrafficFilterInput {
  @Field(() => String, { nullable: true }) path?: string;
  @Field(() => String, { nullable: true }) method?: string;
  @Field(() => Int, { nullable: true }) status?: number;
  @Field(() => String, { nullable: true }) userName?: string;
  @Field(() => [String], { nullable: true }) userNames?: string[];
  @Field(() => String, { nullable: true }) deviceKey?: string;
  @Field(() => String, { nullable: true }) kind?: string;
  @Field(() => Date, { nullable: true }) from?: Date;
  @Field(() => Date, { nullable: true }) to?: Date;
  @Field(() => Int, { nullable: true }) limit?: number;
  @Field(() => Int, { nullable: true }) offset?: number;
}

@InputType()
export class CreateRuleInput {
  @Field() name!: string;
  @Field(() => Boolean, { nullable: true }) enabled?: boolean;
  @Field(() => Int, { nullable: true }) priority?: number;
  @Field(() => String, { nullable: true }) matchMethod?: string;
  @Field() matchPath!: string;
  @Field() action!: string;
  @Field(() => Int, { nullable: true }) mockStatus?: number;
  @Field(() => String, { nullable: true }) mockBody?: string;
  @Field(() => String, { nullable: true }) rewritePatch?: string;
  @Field(() => String, { nullable: true }) rewriteJsonPatch?: string;
  @Field(() => String, { nullable: true }) rewriteReqBody?: string;
  @Field(() => Int, { nullable: true }) delayMs?: number;
  @Field(() => String, { nullable: true }) note?: string;
  @Field(() => String, { nullable: true }) scopeSiteIds?: string;
  @Field(() => String, { nullable: true }) rewriteMode?: string;
  @Field(() => String, { nullable: true }) rewriteResHeaders?: string;
  @Field(() => String, { nullable: true }) rewriteReqHeaders?: string;
  @Field(() => String, { nullable: true }) rewriteSteps?: string;
  @Field(() => String, { nullable: true }) rewriteVariables?: string;
  @Field(() => String, { nullable: true }) ruleGroupId?: string;
  @Field(() => String, { nullable: true }) userGroupScope?: string;
}

@InputType()
export class UpdateRuleInput {
  @Field(() => ID) id!: string;
  @Field(() => String, { nullable: true }) name?: string;
  @Field(() => Boolean, { nullable: true }) enabled?: boolean;
  @Field(() => Int, { nullable: true }) priority?: number;
  @Field(() => String, { nullable: true }) matchMethod?: string;
  @Field(() => String, { nullable: true }) matchPath?: string;
  @Field(() => String, { nullable: true }) action?: string;
  @Field(() => Int, { nullable: true }) mockStatus?: number;
  @Field(() => String, { nullable: true }) mockBody?: string;
  @Field(() => String, { nullable: true }) rewritePatch?: string;
  @Field(() => String, { nullable: true }) rewriteJsonPatch?: string;
  @Field(() => String, { nullable: true }) rewriteReqBody?: string;
  @Field(() => Int, { nullable: true }) delayMs?: number;
  @Field(() => String, { nullable: true }) note?: string;
  @Field(() => String, { nullable: true }) scopeSiteIds?: string;
  @Field(() => String, { nullable: true }) rewriteMode?: string;
  @Field(() => String, { nullable: true }) rewriteResHeaders?: string;
  @Field(() => String, { nullable: true }) rewriteReqHeaders?: string;
  @Field(() => String, { nullable: true }) rewriteSteps?: string;
  @Field(() => String, { nullable: true }) rewriteVariables?: string;
  @Field(() => String, { nullable: true }) ruleGroupId?: string;
  @Field(() => String, { nullable: true }) userGroupScope?: string;
}

@InputType()
export class UpdateConfigInput {
  @Field(() => String, { nullable: true }) upstreamBase?: string;
  @Field(() => Int, { nullable: true }) loginExpiredStatus?: number;
  @Field(() => String, { nullable: true }) loginExpiredMessage?: string;
}
