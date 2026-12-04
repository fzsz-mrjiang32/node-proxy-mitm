import { Args, ID, Mutation, Query, Resolver } from '@nestjs/graphql';
import { UseGuards } from '@nestjs/common';
import type { RuleGroup, UserGroup } from '@prisma/client';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { RuleGroupService } from '../rules/rule-group.service';
import { RuleGroupModel, UserGroupModel } from './types';

@Resolver()
@UseGuards(JwtAuthGuard)
export class RuleGroupResolver {
  constructor(private readonly groups: RuleGroupService) {}

  @Query(() => [RuleGroupModel])
  async ruleGroups(): Promise<RuleGroup[]> {
    return this.groups.findAll();
  }

  @Query(() => [UserGroupModel])
  async userGroups(): Promise<UserGroup[]> {
    return this.groups.findAllUserGroups();
  }

  @Mutation(() => RuleGroupModel)
  async createRuleGroup(@Args('name') name: string): Promise<RuleGroup> {
    return this.groups.create(name);
  }

  @Mutation(() => RuleGroupModel)
  async renameRuleGroup(@Args('id', { type: () => ID }) id: string, @Args('name') name: string): Promise<RuleGroup> {
    return this.groups.rename(id, name);
  }

  @Mutation(() => Boolean)
  async deleteRuleGroup(@Args('id', { type: () => ID }) id: string): Promise<boolean> {
    return this.groups.delete(id);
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
