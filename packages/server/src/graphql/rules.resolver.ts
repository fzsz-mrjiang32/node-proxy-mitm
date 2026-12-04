import { Args, Field, ID, InputType, Int, Mutation, Query, Resolver } from '@nestjs/graphql';
import { BadRequestException, UseGuards } from '@nestjs/common';
import type { Prisma, Rule } from '@prisma/client';
import { RulesService } from '../rules/rules.service';
import { TrafficService } from '../traffic/traffic.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { BatchResultModel, CreateRuleInput, ExportResultModel, RuleModel, UpdateRuleInput } from './types';

/** 二进制响应无法直接当 mockBody，退回一个标准成功信封 */
const DEFAULT_MOCK_BODY = JSON.stringify({ status: 200, msg: 'success', data: null });

@InputType()
export class PriorityInput {
  @Field(() => ID) id!: string;
  @Field(() => Int) priority!: number;
}

export function toRuleModel(r: Rule): RuleModel {
  return {
    id: r.id,
    name: r.name,
    enabled: r.enabled,
    priority: r.priority,
    matchMethod: r.matchMethod,
    matchPath: r.matchPath,
    action: r.action,
    mockStatus: r.mockStatus,
    mockBody: r.mockBody,
    rewritePatch: r.rewritePatch ?? null,
    rewriteJsonPatch: r.rewriteJsonPatch ?? null,
    rewriteReqBody: r.rewriteReqBody ?? null,
    delayMs: r.delayMs,
    note: r.note,
    scopeSiteIds: r.scopeSiteIds ?? null,
    rewriteMode: r.rewriteMode,
    rewriteResHeaders: r.rewriteResHeaders ?? '{}',
    rewriteReqHeaders: r.rewriteReqHeaders ?? '{}',
    rewriteSteps: r.rewriteSteps ?? '[]',
    rewriteVariables: r.rewriteVariables ?? '{}',
    ruleGroupId: r.ruleGroupId ?? null,
    userGroupScope: r.userGroupScope ?? '',
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

/** 校验并返回 JSON 文本（SQLite 无 Json 类型，统一以 TEXT 落库） */
function parsePatch(text: string | null | undefined): string | undefined {
  if (!text || text.trim() === '') return undefined;
  const parsed = JSON.parse(text) as unknown;
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('rewritePatch 必须是 JSON 对象');
  }
  return JSON.stringify(parsed);
}

/** 方法字段：逗号分隔多值、去空格转大写；空值回退 '*' */
function normalizeMethod(raw: string | null | undefined): string {
  const text = typeof raw === 'string' ? raw.trim() : '';
  if (!text) return '*';
  return text
    .split(',')
    .map((m) => m.trim().toUpperCase())
    .filter(Boolean)
    .join(',') || '*';
}

/** 归一化 JSON 对象字段；空值用 fallback，非法 JSON 直接拒绝 */
function normalizeJsonObject(text: string | null | undefined, field: string, fallback: string): string {
  if (text === undefined || text === null || text.trim() === '') return fallback;
  try {
    const parsed = JSON.parse(text) as unknown;
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new BadRequestException({ status: 400, msg: `${field} 必须是 JSON 对象`, data: null });
    }
    return JSON.stringify(parsed);
  } catch (e) {
    if (e instanceof BadRequestException) throw e;
    throw new BadRequestException({ status: 400, msg: `${field} 不是合法 JSON`, data: null });
  }
}

/** 归一化 JSON 数组字段（rewriteSteps）；空值用 '[]' */
function normalizeJsonArray(text: string | null | undefined, field: string): string {
  if (text === undefined || text === null || text.trim() === '') return '[]';
  try {
    const parsed = JSON.parse(text) as unknown;
    if (!Array.isArray(parsed)) {
      throw new BadRequestException({ status: 400, msg: `${field} 必须是 JSON 数组`, data: null });
    }
    return JSON.stringify(parsed.slice(0, 20));
  } catch (e) {
    if (e instanceof BadRequestException) throw e;
    throw new BadRequestException({ status: 400, msg: `${field} 不是合法 JSON`, data: null });
  }
}

@Resolver(() => RuleModel)
@UseGuards(JwtAuthGuard)
export class RulesResolver {
  constructor(
    private readonly rulesService: RulesService,
    private readonly trafficService: TrafficService,
  ) {}

  @Query(() => [RuleModel])
  async rules(): Promise<RuleModel[]> {
    return (await this.rulesService.list()).map(toRuleModel);
  }

  @Mutation(() => RuleModel)
  async createRule(@Args('input', { type: () => CreateRuleInput }) input: CreateRuleInput): Promise<RuleModel> {
    const rule = await this.rulesService.create({
      name: input.name,
      enabled: input.enabled ?? true,
      priority: input.priority ?? 100,
      matchMethod: normalizeMethod(input.matchMethod),
      matchPath: input.matchPath,
      action: input.action,
      mockStatus: input.mockStatus ?? null,
      mockBody: input.mockBody ?? null,
      rewritePatch: parsePatch(input.rewritePatch),
      rewriteJsonPatch: input.rewriteJsonPatch ?? null,
      rewriteReqBody: input.rewriteReqBody ?? null,
      delayMs: input.delayMs ?? null,
      note: input.note ?? null,
      scopeSiteIds: input.scopeSiteIds ?? '[]',
      rewriteMode: input.rewriteMode ?? 'LEGACY',
      rewriteResHeaders: normalizeJsonObject(input.rewriteResHeaders, 'rewriteResHeaders', '{}'),
      rewriteReqHeaders: normalizeJsonObject(input.rewriteReqHeaders, 'rewriteReqHeaders', '{}'),
      rewriteSteps: normalizeJsonArray(input.rewriteSteps, 'rewriteSteps'),
      rewriteVariables: normalizeJsonObject(input.rewriteVariables, 'rewriteVariables', '{}'),
      ruleGroupId: input.ruleGroupId ?? null,
      userGroupScope: input.userGroupScope ?? '',
    } as Prisma.RuleCreateInput);
    return toRuleModel(rule);
  }

  @Mutation(() => RuleModel)
  async updateRule(@Args('input', { type: () => UpdateRuleInput }) input: UpdateRuleInput): Promise<RuleModel> {
    const data: Prisma.RuleUpdateInput = {};
    if (input.name !== undefined) data.name = input.name;
    if (input.enabled !== undefined) data.enabled = input.enabled;
    if (input.priority !== undefined) data.priority = input.priority;
    if (input.matchMethod !== undefined) data.matchMethod = normalizeMethod(input.matchMethod);
    if (input.matchPath !== undefined) data.matchPath = input.matchPath;
    if (input.action !== undefined) data.action = input.action;
    if (input.mockStatus !== undefined) data.mockStatus = input.mockStatus;
    if (input.mockBody !== undefined) data.mockBody = input.mockBody;
    if (input.rewritePatch !== undefined) {
      data.rewritePatch = parsePatch(input.rewritePatch) ?? '{}';
    }
    if (input.rewriteJsonPatch !== undefined) data.rewriteJsonPatch = input.rewriteJsonPatch ?? null;
    if (input.rewriteReqBody !== undefined) data.rewriteReqBody = input.rewriteReqBody ?? null;
    if (input.delayMs !== undefined) data.delayMs = input.delayMs;
    if (input.note !== undefined) data.note = input.note;
    if (input.scopeSiteIds !== undefined) data.scopeSiteIds = input.scopeSiteIds;
    if (input.rewriteMode !== undefined) data.rewriteMode = input.rewriteMode;
    if (input.rewriteResHeaders !== undefined) {
      data.rewriteResHeaders = normalizeJsonObject(input.rewriteResHeaders, 'rewriteResHeaders', '{}');
    }
    if (input.rewriteReqHeaders !== undefined) {
      data.rewriteReqHeaders = normalizeJsonObject(input.rewriteReqHeaders, 'rewriteReqHeaders', '{}');
    }
    if (input.rewriteSteps !== undefined) data.rewriteSteps = normalizeJsonArray(input.rewriteSteps, 'rewriteSteps');
    if (input.rewriteVariables !== undefined) {
      data.rewriteVariables = normalizeJsonObject(input.rewriteVariables, 'rewriteVariables', '{}');
    }
    if (input.ruleGroupId !== undefined) data.ruleGroupId = input.ruleGroupId;
    if (input.userGroupScope !== undefined) data.userGroupScope = input.userGroupScope;
    const rule = await this.rulesService.update(input.id, data);
    return toRuleModel(rule);
  }

  @Mutation(() => BatchResultModel)
  async batchToggleRules(
    @Args('ids', { type: () => [ID] }) ids: string[],
    @Args('enabled', { type: () => Boolean }) enabled: boolean,
  ): Promise<BatchResultModel> {
    return { count: await this.rulesService.batchToggle(ids, enabled) };
  }

  @Mutation(() => BatchResultModel)
  async batchDeleteRules(@Args('ids', { type: () => [ID] }) ids: string[]): Promise<BatchResultModel> {
    return { count: await this.rulesService.batchDelete(ids) };
  }

  @Mutation(() => BatchResultModel)
  async batchSetPriority(
    @Args('ids', { type: () => [ID] }) ids: string[],
    @Args('start', { type: () => Int }) start: number,
    @Args('step', { type: () => Int }) step: number,
  ): Promise<BatchResultModel> {
    return { count: await this.rulesService.batchSetPriority(ids, start, step) };
  }

  @Mutation(() => BatchResultModel)
  async moveRulesToGroup(
    @Args('ids', { type: () => [ID] }) ids: string[],
    @Args('groupId', { type: () => ID, nullable: true }) groupId?: string | null,
  ): Promise<BatchResultModel> {
    return { count: await this.rulesService.moveToGroup(ids, groupId ?? null) };
  }

  @Mutation(() => BatchResultModel)
  async setRulesUserGroupScope(
    @Args('ids', { type: () => [ID] }) ids: string[],
    @Args('scope', { type: () => String }) scope: string,
  ): Promise<BatchResultModel> {
    return { count: await this.rulesService.setUserGroupScope(ids, scope) };
  }

  @Mutation(() => ExportResultModel)
  async exportRules(@Args('ids', { type: () => [ID] }) ids: string[]): Promise<ExportResultModel> {
    return { json: await this.rulesService.exportRules(ids) };
  }

  @Mutation(() => Boolean)
  async deleteRule(@Args('id', { type: () => ID }) id: string): Promise<boolean> {
    return this.rulesService.remove(id);
  }

  @Mutation(() => RuleModel)
  async toggleRule(
    @Args('id', { type: () => ID }) id: string,
    @Args('enabled', { type: () => Boolean }) enabled: boolean,
  ): Promise<RuleModel> {
    return toRuleModel(await this.rulesService.toggle(id, enabled));
  }

  /** 前端拖拽排序后批量写回 priority */
  @Mutation(() => Boolean)
  async reorderRules(@Args('items', { type: () => [PriorityInput] }) items: PriorityInput[]): Promise<boolean> {
    await this.rulesService.reorder(items);
    return true;
  }

  /**
   * 一键从流量生成规则（默认 disabled，前端引导用户确认后再启用）。
   * - mock   ：把该条响应当成 mock 回包（二进制则用标准成功信封）
   * - rewrite：生成 JSON patch 骨架 '{}'，等用户填点路径
   */
  @Mutation(() => RuleModel)
  async createRuleFromTraffic(
    @Args('id', { type: () => ID }) id: string,
    @Args('action', { type: () => String }) action: string,
  ): Promise<RuleModel> {
    const act = String(action ?? '').toLowerCase();
    if (act !== 'mock' && act !== 'rewrite') {
      throw new BadRequestException({ status: 400, msg: 'action 只支持 mock / rewrite', data: null });
    }

    const log = await this.trafficService.findById(id);
    const path = log.path;
    const note = `由流量 ${log.id}（${log.method} /${path}）一键生成`;

    if (act === 'mock') {
      const mockBody = log.bodyIsBinary || !log.respBody ? DEFAULT_MOCK_BODY : log.respBody;
      const rule = await this.rulesService.create({
        name: `Mock ${path}`,
        enabled: false,
        priority: 100,
        matchMethod: log.method,
        matchPath: path,
        action: 'mock',
        mockStatus: log.status,
        mockBody,
        note,
      });
      return toRuleModel(rule);
    }

    const rule = await this.rulesService.create({
      name: `Rewrite ${path}`,
      enabled: false,
      priority: 100,
      matchMethod: log.method,
      matchPath: path,
      action: 'rewrite',
      rewriteJsonPatch: '{}',
      note,
    });
    return toRuleModel(rule);
  }
}
