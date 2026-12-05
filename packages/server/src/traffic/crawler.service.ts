import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import type { CrawlerPathMark } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { toJsonText } from '../common/json-field';

/** 单维度命中明细 */
export interface CrawlerDimensionHit {
  hit: boolean;
  evidence: string;
}

/** 三维度命中明细（JSON 文本落库前的内在结构） */
export interface CrawlerHits {
  path: CrawlerDimensionHit;
  header: CrawlerDimensionHit;
  cors: CrawlerDimensionHit;
}

export type CrawlerLabel = 'high' | 'medium' | 'low';

/** 实时评分结果（不落库） */
export interface CrawlerEvaluation {
  score: number;
  label: CrawlerLabel;
  hits: CrawlerHits;
  /** JSON 文本，沿用 json-field.ts 口径 */
  hitsText: string;
}

/** 标记库最小行（纯函数单测不必构造完整 Prisma 行） */
export interface CrawlerMarkRow {
  path: string;
  matchType: string;
}

export interface CrawlerEvaluateInput {
  path: string;
  reqHeaders: string | Record<string, unknown> | null | undefined;
  /** 仅用于"无头有体"降级：请求头未采集但有 body 时不凭缺头误判 */
  reqBody?: string | null;
}

/** 权重：路径 40 / 头 35 / CORS 25；≥70 high、40–69 medium、<40 low */
const WEIGHT_PATH = 40;
const WEIGHT_HEADER = 35;
const WEIGHT_CORS = 25;
const THRESHOLD_HIGH = 70;
const THRESHOLD_MEDIUM = 40;

/** 内置爬虫/扫描路径（不带前导 /） */
const BUILTIN_CRAWLER_PATHS: readonly string[] = [
  'wp-admin',
  'wp-login.php',
  'xmlrpc.php',
  'phpmyadmin',
  'adminer.php',
  '.git',
  '.env',
  '.svn',
  'cgi-bin',
  'actuator',
  'solr',
  'boaform',
];

/**
 * 爬虫 UA 关键词。用固定字符串 includes 而非用户可控正则，
 * 从根上杜绝 ReDoS（标记路径同样只支持 exact/prefix）。
 */
const BOT_UA_TOKENS: readonly string[] = [
  'bot',
  'crawler',
  'spider',
  'scrapy',
  'curl',
  'wget',
  'python',
  'go-http-client',
  'headless',
  'phantomjs',
  'selenium',
  'libwww',
  'postmanruntime',
  'axios',
  'java/',
];

/** 去掉首尾斜杠并转小写，与规则 matchPath 的 normalizePath 口径一致 */
function normalizeCrawlerPath(raw: string): string {
  return String(raw ?? '')
    .trim()
    .replace(/^\/+/, '')
    .replace(/\/+$/, '')
    .toLowerCase();
}

/** 请求头 → 小写键映射；兼容 JSON 文本与原始 "Key: Value" 文本 */
function parseHeaders(raw: CrawlerEvaluateInput['reqHeaders']): Record<string, string> {
  if (raw && typeof raw === 'object') {
    const out: Record<string, string> = {};
    for (const [key, value] of Object.entries(raw)) {
      out[key.toLowerCase()] = value === null || value === undefined ? '' : String(value);
    }
    return out;
  }
  const text = typeof raw === 'string' ? raw.trim() : '';
  if (!text) return {};
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const out: Record<string, string> = {};
      for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
        out[key.toLowerCase()] = value === null || value === undefined ? '' : String(value);
      }
      return out;
    }
  } catch {
    // 非 JSON：按 raw 头逐行解析
  }
  const out: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const idx = line.indexOf(':');
    if (idx > 0) out[line.slice(0, idx).trim().toLowerCase()] = line.slice(idx + 1).trim();
  }
  return out;
}

function hasSecFetchHeader(headers: Record<string, string>): boolean {
  return Object.keys(headers).some((k) => k.startsWith('sec-fetch-'));
}

function isBrowserUa(ua: string): boolean {
  return ua.includes('mozilla/') && ['chrome/', 'safari/', 'firefox/', 'edg/'].some((token) => ua.includes(token));
}

/**
 * 三维度爬虫特征度评分（纯函数，查询时调用）。
 *
 * 维度 1 路径：内置路径库或手动标记命中 → +40；
 * 维度 2 请求头：UA 命中爬虫特征，或缺少浏览器特征头 → +35；
 * 维度 3 CORS：缺 Origin / Sec-Fetch-Mode 且非浏览器 UA → +25。
 *
 * "无头有体"降级：请求头为空但有请求体时，不凭"缺头"误判为爬虫。
 */
export function evaluateCrawler(input: CrawlerEvaluateInput, marks: readonly CrawlerMarkRow[] = []): CrawlerEvaluation {
  const path = normalizeCrawlerPath(input.path ?? '');
  const headers = parseHeaders(input.reqHeaders);
  const ua = String(headers['user-agent'] ?? '').toLowerCase();
  const hasBody = typeof input.reqBody === 'string' ? input.reqBody.trim().length > 0 : input.reqBody != null;

  // ---- 维度 1：路径 ----
  let pathHit: CrawlerDimensionHit = { hit: false, evidence: '路径未命中爬虫路径库' };
  const manual = marks.find((m) => {
    const marked = normalizeCrawlerPath(m.path);
    if (!marked) return false;
    if (m.matchType === 'exact') return path === marked;
    // prefix：整段前缀匹配，避免 /admin 误伤 /administrator
    return path === marked || path.startsWith(`${marked}/`);
  });
  if (manual) {
    pathHit = {
      hit: true,
      evidence: `命中手动标记：${manual.path}（${manual.matchType === 'exact' ? '精确' : '前缀'}）`,
    };
  } else {
    const builtin = BUILTIN_CRAWLER_PATHS.find((p) => path === p || path.startsWith(`${p}/`));
    if (builtin) pathHit = { hit: true, evidence: `命中爬虫路径库：/${builtin}` };
  }

  // ---- 维度 2：请求头 ----
  let headerHit: CrawlerDimensionHit = { hit: false, evidence: '请求头未命中爬虫特征' };
  const bot = BOT_UA_TOKENS.find((token) => ua.includes(token));
  if (bot) {
    headerHit = { hit: true, evidence: `UA 命中爬虫特征：${bot}` };
  } else if (!ua && !hasBody && !headers['accept-language'] && !hasSecFetchHeader(headers)) {
    headerHit = { hit: true, evidence: '缺少 User-Agent / Accept-Language / Sec-Fetch-* 浏览器特征头' };
  } else if (!ua && hasBody) {
    headerHit = { hit: false, evidence: '请求头未采集但有请求体，跳过头特征判定' };
  }

  // ---- 维度 3：CORS ----
  let corsHit: CrawlerDimensionHit = { hit: false, evidence: 'CORS / Sec-Fetch 特征正常' };
  if (!ua && hasBody) {
    corsHit = { hit: false, evidence: '请求头未采集但有请求体，跳过 CORS 判定' };
  } else if (!headers['origin'] && !headers['sec-fetch-mode'] && !isBrowserUa(ua)) {
    corsHit = { hit: true, evidence: '缺少 Origin / Sec-Fetch-Mode 且 UA 非浏览器' };
  }

  const score = (pathHit.hit ? WEIGHT_PATH : 0) + (headerHit.hit ? WEIGHT_HEADER : 0) + (corsHit.hit ? WEIGHT_CORS : 0);
  const label: CrawlerLabel = score >= THRESHOLD_HIGH ? 'high' : score >= THRESHOLD_MEDIUM ? 'medium' : 'low';
  const hits: CrawlerHits = { path: pathHit, header: headerHit, cors: corsHit };
  return { score, label, hits, hitsText: toJsonText(hits) };
}

/** 路径标记 matchType 白名单；regex 本期禁用（ReDoS 防护） */
export function normalizeMarkMatchType(raw: string | undefined | null): 'exact' | 'prefix' {
  const type = String(raw ?? '').trim().toLowerCase();
  if (type === 'exact' || type === 'prefix') return type;
  throw new BadRequestException({ status: 400, msg: 'matchType 只支持 exact / prefix', data: null });
}

/** 标记路径归一化：不带前导 /、长度 ≤200、禁控制字符 */
export function normalizeMarkPath(raw: string | undefined | null): string {
  const path = normalizeCrawlerPath(String(raw ?? ''));
  if (!path) throw new BadRequestException({ status: 400, msg: '标记路径不能为空', data: null });
  if (path.length > 200) throw new BadRequestException({ status: 400, msg: '标记路径过长（上限 200 字符）', data: null });
  if (/[\x00-\x1f\x7f]/.test(path)) throw new BadRequestException({ status: 400, msg: '标记路径含控制字符', data: null });
  return path;
}

/**
 * 爬虫特征度服务：标记增删查 + 实时评分。
 * 判定不写代理热路径：@ResolveField 查询时实时计算，标记后历史请求立即重判。
 */
@Injectable()
export class CrawlerService {
  constructor(private readonly prisma: PrismaService) {}

  /** 列出全部手动标记（新标记在前） */
  listMarks(): Promise<CrawlerPathMark[]> {
    return this.prisma.crawlerPathMark.findMany({ orderBy: { createdAt: 'desc' } });
  }

  /** 新增标记：同 path+matchType 去重，重复返回 CONFLICT */
  async addMark(path: string, matchType: string, note?: string | null): Promise<CrawlerPathMark> {
    const cleanPath = normalizeMarkPath(path);
    const type = normalizeMarkMatchType(matchType);
    const dup = await this.prisma.crawlerPathMark.findFirst({ where: { path: cleanPath, matchType: type } });
    if (dup) throw new ConflictException({ status: 409, msg: '该路径已按相同方式标记', data: null });
    const cleanNote = typeof note === 'string' ? note.trim().slice(0, 500) : null;
    return this.prisma.crawlerPathMark.create({
      data: { path: cleanPath, matchType: type, note: cleanNote || null },
    });
  }

  /** 删除标记（幂等） */
  async removeMark(id: string): Promise<boolean> {
    const result = await this.prisma.crawlerPathMark.deleteMany({ where: { id: String(id ?? '') } });
    return result.count > 0;
  }

  /** 给单条流量打手动标记（审计由 resolver 负责） */
  async markTraffic(id: string): Promise<boolean> {
    const result = await this.prisma.trafficLog.updateMany({
      where: { id: String(id ?? '') },
      data: { crawlerManualFlag: true },
    });
    return result.count > 0;
  }

  /**
   * 实时评分：每次查标记库（不缓存），保证"标记后历史立即重判"。
   * 标记库为空时仍会走一次轻量查询，量级可控（标记数个位/十位）。
   */
  async evaluate(row: {
    path: string;
    reqHeaders: string | Record<string, unknown> | null;
    reqBody?: string | null;
  }): Promise<CrawlerEvaluation> {
    const marks = await this.listMarks();
    return evaluateCrawler(
      { path: row.path, reqHeaders: row.reqHeaders, reqBody: row.reqBody },
      marks.map((m) => ({ path: m.path, matchType: m.matchType })),
    );
  }
}
