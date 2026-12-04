import { globToRegExp, normalizePath } from './path';
import { parseMethods } from './rule-scope';

export interface MatchableRule {
  enabled?: boolean;
  matchMethod?: string | null;
  matchPath: string;
}

/**
 * 纯函数规则匹配：priority 排序由调用方负责，这里只判断"这条规则是否命中"。
 * 抽成独立模块便于单测（不触碰 Prisma / Nest 运行时）。
 */
export function isRuleMatch(rule: MatchableRule, method: string, rawPath: string): boolean {
  if (rule.enabled === false) return false;

  // 兼容旧单值（GET）与新的逗号多值（GET,POST）；'*' 通配；空值按通配处理
  const methods = parseMethods(rule.matchMethod);
  const upper = method.toUpperCase();
  const methodOk = methods.length === 0 || methods.includes('*') || methods.includes(upper);
  if (!methodOk) return false;

  try {
    return globToRegExp(rule.matchPath).test(normalizePath(rawPath));
  } catch {
    return false;
  }
}
