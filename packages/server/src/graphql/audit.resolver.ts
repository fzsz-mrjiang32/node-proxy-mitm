import { Args, Int, Query, Resolver } from '@nestjs/graphql';
import { UseGuards } from '@nestjs/common';
import type { AuditLog } from '@prisma/client';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PrismaService } from '../prisma/prisma.service';
import { toJsonText } from '../common/json-field';
import { AuditLogModel, AuditLogPageModel } from './types';

function toAuditModel(row: AuditLog): AuditLogModel {
  return {
    id: row.id,
    action: row.action,
    target: row.target,
    operator: row.operator,
    sourceIp: row.sourceIp,
    detail: toJsonText(row.detail),
    createdAt: row.createdAt,
  };
}

@Resolver()
@UseGuards(JwtAuthGuard)
export class AuditResolver {
  constructor(private readonly prisma: PrismaService) {}

  @Query(() => AuditLogPageModel)
  async auditLogs(
    @Args('limit', { type: () => Int, nullable: true }) limit?: number,
    @Args('offset', { type: () => Int, nullable: true }) offset?: number,
  ): Promise<AuditLogPageModel> {
    const take = Math.min(Math.max(limit ?? 50, 1), 200);
    const skip = Math.max(offset ?? 0, 0);
    const [rows, total] = await Promise.all([
      this.prisma.auditLog.findMany({ orderBy: { createdAt: 'desc' }, take, skip }),
      this.prisma.auditLog.count(),
    ]);
    return { items: rows.map(toAuditModel), total };
  }
}
