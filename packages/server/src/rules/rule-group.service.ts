import { Injectable, Logger } from '@nestjs/common';
import type { RuleGroup, UserGroup } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { UserGroupService } from '../traffic/user-group.service';

/**
 * 规则组 / 用户组 CRUD。
 *
 * 删除分组时不能留下悬空外键：Rule.ruleGroupId 与 Session.userGroupId
 * 都要置空（schema 里这两个字段没有 relation，必须手动 SetNull）。
 */
@Injectable()
export class RuleGroupService {
  private readonly logger = new Logger(RuleGroupService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly userGroups: UserGroupService,
  ) {}

  findAll(): Promise<RuleGroup[]> {
    return this.prisma.ruleGroup.findMany({ orderBy: { createdAt: 'asc' } });
  }

  findAllUserGroups(): Promise<UserGroup[]> {
    return this.userGroups.list();
  }

  async create(name: string): Promise<RuleGroup> {
    const clean = String(name ?? '').trim();
    if (!clean) throw new Error('规则组名称不能为空');
    return this.prisma.ruleGroup.create({ data: { name: clean } });
  }

  createUserGroup(name: string): Promise<UserGroup> {
    return this.userGroups.create(name);
  }

  async rename(id: string, name: string): Promise<RuleGroup> {
    const clean = String(name ?? '').trim();
    if (!clean) throw new Error('规则组名称不能为空');
    return this.prisma.ruleGroup.update({ where: { id }, data: { name: clean } });
  }

  renameUserGroup(id: string, name: string): Promise<UserGroup> {
    return this.userGroups.rename(id, name);
  }

  async delete(id: string): Promise<boolean> {
    await this.prisma.$transaction([
      this.prisma.rule.updateMany({ where: { ruleGroupId: id }, data: { ruleGroupId: null } }),
      this.prisma.ruleGroup.delete({ where: { id } }),
    ]);
    this.logger.log(`规则组已删除并置空关联规则: ${id}`);
    return true;
  }

  async deleteUserGroup(id: string): Promise<boolean> {
    return this.userGroups.remove(id);
  }
}
