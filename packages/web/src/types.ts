/** 全局共享的数据结构（与 GraphQL schema 对齐，字段可为空的都用 | null）。 */

/** 一条流量记录（GraphQL `TrafficLog`） */
export interface TrafficRow {
  id: string;
  ts: string;
  method: string;
  path: string;
  query: string | null;
  reqHeaders: string;
  reqBody: string | null;
  status: number;
  respHeaders: string;
  respBody: string | null;
  durationMs: number;
  matchedRuleId: string | null;
  upstreamUrl: string | null;
  contentType: string | null;
  bodyIsBinary: boolean;
  timingRuleMs: number | null;
  timingUpstreamMs: number | null;
  timingBodyMs: number | null;
  reqSize: number | null;
  respSize: number | null;
  errorType: string | null;
  errorMessage: string | null;
  clientIp: string | null;
  /** 客户端 IP 归属地文本（内网为「内网」） */
  clientIpGeo: string | null;
  upstreamIp: string | null;
  upstreamPort: number | null;
  httpVersion: string | null;
  tlsVersion: string | null;
  timingDnsMs: number | null;
  timingTcpMs: number | null;
  timingTlsMs: number | null;
  timingTtfbMs: number | null;
  timingDownloadMs: number | null;
  reqContentType: string | null;
  userName: string | null;
  accountKey: string | null;
  deviceKey?: string | null;
  tokenHash: string | null;
  siteName?: string | null;
  siteId?: string | null;
  kind: string | null;
}

/** 代理规则（GraphQL `Rule`） */
export interface Rule {
  id: string;
  name: string;
  enabled: boolean;
  priority: number;
  matchMethod: string | null;
  matchPath: string;
  action: string;
  mockStatus: number | null;
  mockBody: string | null;
  rewritePatch: string | null;
  rewriteJsonPatch: string | null;
  rewriteReqBody: string | null;
  delayMs: number | null;
  note: string | null;
  /** 作用域：JSON 数组存 siteId；'[]' 表示全局 */
  scopeSiteIds: string | null;
  rewriteMode: string;
  rewriteResHeaders: string | null;
  rewriteReqHeaders: string | null;
  rewriteSteps: string | null;
  rewriteVariables: string | null;
  ruleGroupId: string | null;
  userGroupScope: string;
}

/** 规则组 */
export interface RuleGroup {
  id: string;
  name: string;
  createdAt: string;
}

/** 用户组 */
export interface UserGroup {
  id: string;
  name: string;
  createdAt: string;
}

/** 批量操作结果 */
export interface BatchResult {
  count: number;
}

/** 导出结果（JSON 文本） */
export interface ExportResult {
  json: string;
}

/** 踢人结果 */
export interface KickResult {
  id: string;
  ok: boolean;
  reason: string | null;
}

/** IP 黑名单条目 */
export interface BannedIp {
  id: string;
  ip: string;
  reason: string | null;
  createdAt: string;
  expiresAt: string | null;
}

/** 审计日志 */
export interface AuditLog {
  id: string;
  action: string;
  target: string | null;
  operator: string;
  sourceIp: string | null;
  detail: string;
  createdAt: string;
}

/** 版本信息 */
export interface VersionInfo {
  current: string;
  latest: string | null;
  updateAvailable: boolean;
  changelog: string;
  checkedAt: string | null;
}

/** 设备会话（GraphQL `Session`） */
export interface SessionRow {
  id: string;
  accountKey: string;
  userName: string | null;
  deviceKey: string | null;
  source: string;
  token: string | null;
  lastSeenAt: string;
  active: boolean;
  banned: boolean;
  banReason: string | null;
  userGroupId: string | null;
}

/** 24 小时统计（GraphQL `Stats`） */
export interface StatsBucket {
  hour: string;
  total: number;
  matched: number;
}

export interface Stats {
  total: number;
  matched: number;
  avgDurationMs: number;
  errorRate: number;
  /** 样本是否足够；false 时前端应显示「样本不足」 */
  errorRateReady: boolean;
  rangeHours: number;
  series: StatsBucket[];
  topPaths: Array<{ path: string; count: number }>;
}

/** 流量筛选条件 */
export interface TrafficFilter {
  path?: string;
  userName?: string;
  userNames?: string[];
  method?: string;
  kind?: string;
  status?: number;
  from?: string;
  to?: string;
  limit?: number;
  offset?: number;
}

/** 重放请求体（POST /replay） */
export interface ReplayInput {
  trafficId?: string;
  method?: string;
  path?: string;
  query?: string;
  headers?: Record<string, string>;
  body?: string;
  bodyBase64?: boolean;
}

/** 重放结果（POST /replay 响应） */
export interface ReplayResult {
  status: number;
  headers: Record<string, string>;
  body: string;
  bodyBase64: string | null;
  isBinary: boolean;
  durationMs: number;
  timing: {
    dnsMs: number;
    tcpMs: number;
    tlsMs: number;
    ttfbMs: number;
    downloadMs: number;
    totalMs: number;
  };
  upstreamUrl: string;
}

/** 转发站点（GraphQL `Site`） */
export interface Site {
  id: string;
  name: string;
  enabled: boolean;
  listenPort: number;
  tlsPort: number;
  /** both | http | https | legacy */
  protocols: string;
  serverNames: string;
  /** 入站路径前缀，如 /fzsz */
  sourcePath: string;
  tls: boolean;
  certificateId: string | null;
  targetScheme: string;
  targetHost: string;
  targetPort: number;
  targetPath: string;
  preserveHost: boolean;
  identityModuleId: string | null;
  extraHeaders: string;
  isConsole: boolean;
  orderNo: number;
  note: string | null;
  publicUrls: string[];
  upstream: string;
  createdAt: string;
  updatedAt: string;
}

/** TLS 证书 */
export interface CertificateRow {
  id: string;
  domain: string;
  altNames: string;
  provider: string;
  challenge: string;
  status: string;
  expiresAt: string | null;
  lastError: string | null;
  dnsAccountId: string | null;
  autoRenew: boolean;
  hasKey: boolean;
  daysLeft: number | null;
  note: string | null;
  createdAt: string;
}

/** Cloudflare 账号 */
export interface DnsAccount {
  id: string;
  name: string;
  provider: string;
  apiTokenMasked: string;
  zoneId: string;
  autoDns: boolean;
  publicIp: string;
  note: string | null;
  createdAt: string;
}

/** 身份模块 */
export interface IdentityModule {
  id: string;
  name: string;
  kind: string;
  config: string;
  enabled: boolean;
  note: string | null;
  siteIds: string[];
  createdAt: string;
}

/** 插件 */
export interface PluginInfo {
  id: string;
  name: string;
  version: string;
  enabled: boolean;
  config: string;
  note: string | null;
  capabilities: string[];
  description: string | null;
}

/** 端口状态 */
export interface PortStatus {
  port: number;
  tls: boolean;
  sites: number;
  console: boolean;
  listening: boolean;
  error: string | null;
}
