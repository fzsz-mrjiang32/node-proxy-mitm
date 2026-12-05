import { Args, Context, ID, Mutation, Query, Resolver } from '@nestjs/graphql';
import { UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import type { RuleGroup, UserGroup } from '@prisma/client';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RuleGroupService, type RuleGroupInputLike } from '../rules/rule-group.service';
import { AuditService } from '../audit/audit.service';
import { auditMeta } from '../common/audit-context';
import { BatchResultModel, RuleGroupInput, RuleGroupModel, UserGroupModel } from './types';

type ResolverContext = { req?: Request };

@Resolver()
@UseGuards(JwtAuthGuard)
export class RuleGroupResolver {
  constructor(
    private readonly groups: RuleGroupService,
    private readonly audit: AuditService,
  ) {}

  @Query(() => [RuleGroupModel])
  async ruleGroups(): Promise<RuleGroup[]> {
    return this.groups.findAll();
  }

  @Query(() => [UserGroupModel])
  async userGroups(): Promise<UserGroup[]> {
    return this.groups.findAllUserGroups();
  }

  /** 新建规则组（名称唯一，前端可带描述/颜色/默认参数） */
  @Mutation(() => RuleGroupModel)
  async createRuleGroup(@Args('input', { type: () => RuleGroupInput }) input: RuleGroupInput): Promise<RuleGroup> {
    return this.groups.create(input as RuleGroupInputLike);
  }

  /** 编辑规则组字段 */
  @Mutation(() => RuleGroupModel)
  async updateRuleGroup(
    @Args('id', { type: () => ID }) id: string,
    @Args('input', { type: () => RuleGroupInput }) input: RuleGroupInput,
  ): Promise<RuleGroup> {
    return this.groups.update(id, input as RuleGroupInputLike);
  }

  @Mutation(() => RuleGroupModel)
  async renameRuleGroup(@Args('id', { type: () => ID }) id: string, @Args('name') name: string): Promise<RuleGroup> {
    return this.groups.rename(id, name);
  }

  /**
   * 删除规则组：detach=保留规则但解除分组；cascade=一并删除组内规则。
   * 审计 action 按架构 8.4：ruleGroup.delete。
   */
  @Mutation(() => Boolean)
  async deleteRuleGroup(
    @Args('id', { type: () => ID }) id: string,
    @Args('mode', { type: () => String, nullable: true }) mode?: string | null,
    @Context() ctx?: ResolverContext,
  ): Promise<boolean> {
    const strategy = mode === 'cascade' ? 'cascade' : 'detach';
    const ruleCount = await this.groups.countRules(id);
    const ok = await this.groups.delete(id, strategy);
    await this.audit.record({
      action: 'ruleGroup.delete',
      ...auditMeta(ctx),
      target: id,
      detail: { groupId: id, mode: strategy, ruleCount },
    });
    return ok;
  }

  /** 一键启用/禁用组内全部规则；审计 action：ruleGroup.setEnabled */
  @Mutation(() => BatchResultModel)
  async setGroupRulesEnabled(
    @Args('groupId', { type: () => ID }) groupId: string,
    @Args('enabled', { type: () => Boolean }) enabled: boolean,
    @Context() ctx?: ResolverContext,
  ): Promise<BatchResultModel> {
    const count = await this.groups.setEnabled(groupId, enabled);
    await this.audit.record({
      action: 'ruleGroup.setEnabled',
      ...auditMeta(ctx),
      target: groupId,
      detail: { groupId, enabled, count },
    });
    return { count };
  }

  @Mutation(() => UserGroupModel)
  async createUserGroup(@Args('name') name: string): Promise<UserGroup> {
    return this.groups.createUserGroup(name);
  }

  @Mutation(() => UserGroupModel)
  async renameUserGroup(@Args('id', { type: () => ID }) id: string, @Args('name') name: string): Promise<UserGroup> {
    return this.groups.renameUserGroup(id, name);
  }

  @Mutation(() => Boolean)
  async deleteUserGroup(@Args('id', { type: () => ID }) id: string): Promise<boolean> {
    return this.groups.deleteUserGroup(id);
  }
}
