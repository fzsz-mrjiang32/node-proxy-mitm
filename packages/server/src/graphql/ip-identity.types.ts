import { Field, Int, ObjectType } from '@nestjs/graphql';

/**
 * IP 身份视图的一行：同一 IP 的请求量、归属、绑定身份与封禁状态。
 * 字段全部由 IpIdentityService 在内存合并后给出，前端不再二次聚合。
 */
@ObjectType('IpIdentity')
export class IpIdentityModel {
  @Field() ip!: string;
  /** 时间窗口内的请求量 */
  @Field(() => Int) count!: number;
  /** 最近一次出现时间 */
  @Field(() => Date) lastSeen!: Date;
  /** 归属地文本，未知为空串 */
  @Field() geo!: string;
  /** 绑定到的用户名（身份模块解析出来的），未绑定为 null */
  @Field(() => String, { nullable: true }) userName?: string | null;
  /** 账号键（uid / accountKey），可单独存在 */
  @Field(() => String, { nullable: true }) accountKey?: string | null;
  @Field() banned!: boolean;
  @Field(() => Date, { nullable: true }) banExpiresAt?: Date | null;
  /** 批量标记/备注，未标记为 null */
  @Field(() => String, { nullable: true }) tag?: string | null;
  /** 是否可信白名单 IP（命中封禁也放行） */
  @Field() whitelisted!: boolean;
}
