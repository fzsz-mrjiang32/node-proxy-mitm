import { globToRegExp, normalizePath, normalizeRulePattern } from './path';
import { parseMethods } from './rule-scope';

export interface MatchableRule {
  enabled?: boolean;
  matchMethod?: string | null;
  matchPath: string;
}

/**
 * 纯函数规则匹配：priority 排序由调用方负责，这里只判断"这条规则是否命中"。
 * 抽成独立模块便于单测（不触碰 Prisma / Nest 运行时）。
 *
 * F10.20 路径匹配修复（口径见架构 §A.16 / §G.12）：
 * 1. pattern 双侧归一化：matchPath 编译前先 normalizePath，与请求路径同口径——
 *    缺陷 1（matchPath='/' 永不命中）/ 缺陷 2（'/api/*' 带斜杠前缀永不命中）根除；
 *    存量正常写法（api/* 不带前导斜杠）归一化后不变，零回归。
 * 2. 空/空白模式 = 通配（与 matchMethod 空值=通配的既有约定对齐，缺陷 3）；
 *    matchPath='/' 归一化为 '' → ^$ → 精确匹配根路径（请求 / 或空路径）；
 *    matchPath='/*' 归一化为 '*' → 命中所有请求。
 * 3. 请求路径经 normalizePath 入参防护：rawPath=null/undefined/非字符串按 '' 处理。
 */
export function isRuleMatch(rule: MatchableRule, method: string, rawPath: unknown): boolean {
  if (rule.enabled === false) return false;

  // 兼容旧单值（GET）与新的逗号多值（GET,POST）；'*' 通配；空值按通配处理
  const methods = parseMethods(rule.matchMethod);
  const upper = String(method ?? '').toUpperCase();
  const methodOk = methods.length === 0 || methods.includes('*') || methods.includes(upper);
  if (!methodOk) return false;

  try {
    const rawPattern = typeof rule.matchPath === 'string' ? rule.matchPath.trim() : '';
    // 空/空白模式 = 通配所有请求（缺陷 3 修复）
    if (!rawPattern) return true;
    // pattern 与路径双侧归一化（缺陷 1/2 修复）：'/' → '' 精确匹配根路径
    const pattern = normalizeRulePattern(rawPattern);
    return globToRegExp(pattern).test(normalizePath(rawPath));
  } catch {
    return false;
  }
}
