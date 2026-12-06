import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import type { Prisma, Rule } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { isRuleMatch } from '../common/rule-match';
import { ruleInScope, ruleInUserGroupScope } from '../common/rule-scope';
import { redactObject } from '../common/redact';

/**
 * 规则引擎：matchAll 返回所有命中的启用规则（按 priority 升序），
 * match 返回第一条命中规则（向后兼容）。
 * 内存缓存 1.5s 自动刷新 + 写操作立即失效，满足"保存后 5 秒内生效"。
 */
@Injectable()
export class RulesService {
  private readonly logger = new Logger(RulesService.name);
  private cache: Rule[] = [];
  private cachedAt = 0;
  private static readonly TTL = 1_500;

  constructor(private readonly prisma: PrismaService) {}

  invalidate(): void {
    this.cachedAt = 0;
  }

  /**
   * 读取规则。Prisma 默认 select 返回全部标量字段，因此
   * rewriteMode / rewriteReqHeaders / rewriteResHeaders / rewriteSteps /
   * rewriteVariables / ruleGroupId / userGroupScope 以及阶段 B 新增的
   * dropMode / redirectTo / redirectStatus / overrideStatus / condition /
   * responseFile / responseFileType / smartContentType 都会随 Rule 一起载入。
   * 一旦改成显式 select，必须把上面这些字段补齐，否则代理层读不到动作配置。
   */
  private loadRules(): Promise<Rule[]> {
    return this.prisma.rule.findMany({
      where: { enabled: true },
      orderBy: [{ priority: 'asc' }, { createdAt: 'asc' }],
    });
  }

  private async activeRules(): Promise<Rule[]> {
    const now = Date.now();
    if (now - this.cachedAt < RulesService.TTL) return this.cache;
    this.cache = await this.loadRules();
    this.cachedAt = now;
    return this.cache;
  }

  /**
   * 返回所有命中的启用规则。
   * @param userGroupId 身份模块校验通过后的用户组 id；null 表示未识别到用户组
   */
  async matchAll(
    method: string,
    rawPath: string,
    siteId: string | null = null,
    userGroupId: string | null = null,
  ): Promise<Rule[]> {
    const rules = await this.activeRules();
    // 没有用户组身份时不做用户组作用域校验（exclude 规则仍按无限制处理）
    const verifyEnabled = userGroupId !== null && userGroupId !== '';
    return rules.filter(
      (rule) =>
        isRuleMatch(rule, method, rawPath) &&
        ruleInScope(rule, siteId) &&
        ruleInUserGroupScope(rule, userGroupId, verifyEnabled),
    );
  }

  async match(method: string, rawPath: string): Promise<Rule | null> {
    const all = await this.matchAll(method, rawPath);
    return all.length > 0 ? all[0] : null;
  }

  list(): Promise<Rule[]> {
    return this.prisma.rule.findMany({ orderBy: [{ priority: 'asc' }, { createdAt: 'asc' }] });
  }

  /** 单条规则（含统计/透传字段）；不存在时返回 null */
  async findById(id: string): Promise<Rule | null> {
    return this.prisma.rule.findUnique({ where: { id } });
  }

  async create(data: Prisma.RuleCreateInput): Promise<Rule> {
    const rule = await this.prisma.rule.create({ data });
    this.invalidate();
    return rule;
  }

  async update(id: string, data: Prisma.RuleUpdateInput): Promise<Rule> {
    const rule = await this.prisma.rule.update({ where: { id }, data });
    this.invalidate();
    return rule;
  }

  async remove(id: string): Promise<boolean> {
    // 幂等删除：规则已不存在时也返回成功，避免因为另一个标签页先删了而报错
    await this.prisma.rule.deleteMany({ where: { id } });
    this.invalidate();
    return true;
  }

  async toggle(id: string, enabled: boolean): Promise<Rule> {
    const rule = await this.prisma.rule.update({ where: { id }, data: { enabled } });
    this.invalidate();
    return rule;
  }

  /** 批量操作统一上限，避免一次事务拖垮 SQLite */
  static readonly BATCH_LIMIT = 200;

  private checkBatch(ids: string[]): string[] {
    if (!Array.isArray(ids)) {
      throw new BadRequestException({ status: 400, msg: 'batch_limit_exceeded', data: null });
    }
    if (ids.length > RulesService.BATCH_LIMIT) {
      throw new BadRequestException({ status: 400, msg: 'batch_limit_exceeded', data: null });
    }
    return [...new Set(ids.filter((id) => typeof id === 'string' && id.length > 0))];
  }

  async batchToggle(ids: string[], enabled: boolean): Promise<number> {
    const clean = this.checkBatch(ids);
    if (clean.length === 0) return 0;
    const result = await this.prisma.$transaction(
      clean.map((id) => this.prisma.rule.update({ where: { id }, data: { enabled } })),
    );
    this.invalidate();
    return result.length;
  }

  async batchDelete(ids: string[]): Promise<number> {
    const clean = this.checkBatch(ids);
    if (clean.length === 0) return 0;
    const result = await this.prisma.rule.deleteMany({ where: { id: { in: clean } } });
    this.invalidate();
    return result.count;
  }

  /** 从 start 开始按 step 递增设置 priority（线性执行，不跳号） */
  async batchSetPriority(ids: string[], start: number, step: number): Promise<number> {
    const clean = this.checkBatch(ids);
    if (clean.length === 0) return 0;
    const base = Number.isFinite(start) ? Math.trunc(start) : 100;
    const delta = Number.isFinite(step) ? Math.trunc(step) : 10;
    const rows = await this.prisma.rule.findMany({ where: { id: { in: clean } }, select: { id: true } });
    const order = new Map(clean.map((id, i) => [id, i]));
    const sorted = rows.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
    await this.prisma.$transaction(
      sorted.map((row, i) =>
        this.prisma.rule.update({ where: { id: row.id }, data: { priority: base + i * delta } }),
      ),
    );
    this.invalidate();
    return sorted.length;
  }

  async moveToGroup(ids: string[], groupId: string | null): Promise<number> {
    const clean = this.checkBatch(ids);
    if (clean.length === 0) return 0;
    const result = await this.prisma.rule.updateMany({
      where: { id: { in: clean } },
      data: { ruleGroupId: groupId },
    });
    this.invalidate();
    return result.count;
  }

  /** 导出前统一脱敏，避免把 token / cookie 等配置带出去 */
  /** 批量设置用户组生效范围（include:g1,g2 / exclude:g1） */
  async setUserGroupScope(ids: string[], scope: string): Promise<number> {
    const clean = this.checkBatch(ids);
    if (clean.length === 0) return 0;
    const value = typeof scope === 'string' ? scope.trim().slice(0, 512) : '';
    const result = await this.prisma.rule.updateMany({
      where: { id: { in: clean } },
      data: { userGroupScope: value },
    });
    this.invalidate();
    return result.count;
  }

  async exportRules(ids: string[]): Promise<string> {
    const clean = this.checkBatch(ids);
    const rules = clean.length > 0
      ? await this.prisma.rule.findMany({ where: { id: { in: clean } } })
      : [];
    return JSON.stringify(
      {
        version: 1,
        exportedAt: new Date().toISOString(),
        rules: rules.map((rule) => redactObject(rule)),
      },
      null,
      2,
    );
  }

  /** 批量改 priority（前端拖拽排序后调用） */
  async reorder(items: Array<{ id: string; priority: number }>): Promise<void> {
    await this.prisma.$transaction(
      items.map((it) => this.prisma.rule.update({ where: { id: it.id }, data: { priority: it.priority } })),
    );
    this.invalidate();
  }
}
