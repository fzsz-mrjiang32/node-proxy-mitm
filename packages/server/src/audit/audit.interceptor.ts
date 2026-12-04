import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { GqlExecutionContext } from '@nestjs/graphql';
import type { Request } from 'express';
import { Observable, tap } from 'rxjs';
import { AuditService } from './audit.service';
import { pickClientIp } from '../common/client-ip';

/**
 * 只审计控制台 mutation 的白名单动作；query 与代理流量完全不记录。
 *
 * action 前缀匹配（fieldName.startsWith）覆盖批量与单个操作：
 * batch* / ban* / kick* / move* / createRule / updateRule / deleteRule /
 * createSite / updateSite / deleteSite / saveDnsAccount / deleteDnsAccount /
 * toggle* / ota* / revoke* / save*Plugin / delete*
 */
export const BULK_AUDIT_ACTIONS: readonly string[] = [
  'batch',
  'ban',
  'unban',
  'kick',
  'move',
  'createRule',
  'updateRule',
  'deleteRule',
  'createSite',
  'updateSite',
  'deleteSite',
  'createUserGroup',
  'renameUserGroup',
  'deleteUserGroup',
  'createRuleGroup',
  'renameRuleGroup',
  'deleteRuleGroup',
  'saveDnsAccount',
  'deleteDnsAccount',
  'toggle',
  'ota',
  'revoke',
  'savePluginConfig',
];

@Injectable()
export class AuditInterceptor implements NestInterceptor {
  constructor(private readonly audit: AuditService) {}

  intercept(ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (String(ctx.getType()) !== 'graphql') return next.handle();

    let fieldName = '';
    let req: Request | undefined;
    let args: Record<string, unknown> = {};
    try {
      const gql = GqlExecutionContext.create(ctx);
      fieldName = String(gql.getInfo()?.fieldName ?? '');
      req = (gql.getContext() as { req?: Request } | undefined)?.req;
      args = (gql.getArgs() ?? {}) as Record<string, unknown>;
    } catch {
      return next.handle();
    }
    if (!BULK_AUDIT_ACTIONS.some((prefix) => fieldName.startsWith(prefix))) return next.handle();

    const sourceIp = req ? pickClientIp(req) : null;
    const user = (req as (Request & { user?: { sub?: string } }) | undefined)?.user;
    const operator = user?.sub || 'unknown';

    return next.handle().pipe(
      tap(() => {
        void this.audit.record({
          action: fieldName,
          target: typeof args.id === 'string' ? args.id : typeof args.deviceKey === 'string' ? args.deviceKey : null,
          operator,
          sourceIp,
          detail: { args },
        });
      }),
    );
  }
}
