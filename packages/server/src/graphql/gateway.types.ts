import { Field, ID, InputType, Int, ObjectType } from '@nestjs/graphql';

@ObjectType('Site')
export class SiteModel {
  @Field(() => ID) id!: string;
  @Field() name!: string;
  @Field() enabled!: boolean;
  @Field(() => Int) listenPort!: number;
  @Field(() => Int) tlsPort!: number;
  /** both | http | https | legacy */
  @Field() protocols!: string;
  @Field() serverNames!: string;
  /** 入站路径前缀，如 /fzsz；空 = 该域名下所有路径 */
  @Field() sourcePath!: string;
  @Field() tls!: boolean;
  @Field(() => String, { nullable: true }) certificateId?: string | null;
  @Field() targetScheme!: string;
  @Field() targetHost!: string;
  @Field(() => Int) targetPort!: number;
  @Field() targetPath!: string;
  @Field() preserveHost!: boolean;
  @Field(() => String, { nullable: true }) identityModuleId?: string | null;
  @Field() extraHeaders!: string;
  @Field() isConsole!: boolean;
  @Field(() => Int) orderNo!: number;
  @Field(() => String, { nullable: true }) note?: string | null;
  /** 计算字段：对外可访问地址 */
  @Field(() => [String]) publicUrls!: string[];
  /** 计算字段：上游基地址 */
  @Field() upstream!: string;
  @Field(() => Date) createdAt!: Date;
  @Field(() => Date) updatedAt!: Date;
}

@ObjectType('Certificate')
export class CertificateModel {
  @Field(() => ID) id!: string;
  @Field() domain!: string;
  @Field() altNames!: string;
  @Field() provider!: string;
  @Field() challenge!: string;
  @Field() status!: string;
  @Field(() => Date, { nullable: true }) expiresAt?: Date | null;
  @Field(() => String, { nullable: true }) lastError?: string | null;
  @Field(() => String, { nullable: true }) dnsAccountId?: string | null;
  @Field() autoRenew!: boolean;
  @Field() hasKey!: boolean;
  @Field(() => Int, { nullable: true }) daysLeft?: number | null;
  @Field(() => String, { nullable: true }) note?: string | null;
  @Field(() => Date) createdAt!: Date;
}

@ObjectType('DnsAccount')
export class DnsAccountModel {
  @Field(() => ID) id!: string;
  @Field() name!: string;
  @Field() provider!: string;
  /** 只下发掩码，明文永不出网 */
  @Field() apiTokenMasked!: string;
  @Field() zoneId!: string;
  @Field() autoDns!: boolean;
  @Field() publicIp!: string;
  @Field(() => String, { nullable: true }) note?: string | null;
  @Field(() => Date) createdAt!: Date;
}

@ObjectType('IdentityModule')
export class IdentityModuleModel {
  @Field(() => ID) id!: string;
  @Field() name!: string;
  @Field() kind!: string;
  @Field() config!: string;
  @Field() enabled!: boolean;
  @Field(() => String, { nullable: true }) note?: string | null;
  /** 作用域：引用该模块的站点 id */
  @Field(() => [String]) siteIds!: string[];
  @Field(() => Date) createdAt!: Date;
}

@ObjectType('Plugin')
export class PluginModel {
  @Field(() => ID) id!: string;
  @Field() name!: string;
  @Field() version!: string;
  @Field() enabled!: boolean;
  @Field() config!: string;
  @Field(() => String, { nullable: true }) note?: string | null;
  /** 插件声明的能力，前端据此决定展示哪个配置面板 */
  @Field(() => [String]) capabilities!: string[];
  @Field(() => String, { nullable: true }) description?: string | null;
}

@ObjectType('PortStatus')
export class PortStatusModel {
  @Field(() => Int) port!: number;
  @Field() tls!: boolean;
  @Field(() => Int) sites!: number;
  @Field() console!: boolean;
  @Field() listening!: boolean;
  @Field(() => String, { nullable: true }) error?: string | null;
}

@InputType()
export class SiteInput {
  @Field() name!: string;
  @Field() enabled!: boolean;
  @Field(() => Int) listenPort!: number;
  @Field(() => Int) tlsPort!: number;
  /** both | http | https | legacy */
  @Field() protocols!: string;
  @Field() serverNames!: string;
  /** 入站路径前缀，如 /fzsz；空 = 该域名下所有路径 */
  @Field() sourcePath!: string;
  @Field() tls!: boolean;
  @Field(() => String, { nullable: true }) certificateId?: string | null;
  @Field() targetScheme!: string;
  @Field() targetHost!: string;
  @Field(() => Int) targetPort!: number;
  @Field() targetPath!: string;
  @Field() preserveHost!: boolean;
  @Field(() => String, { nullable: true }) identityModuleId?: string | null;
  @Field(() => String, { nullable: true }) extraHeaders?: string;
  @Field(() => Int, { nullable: true }) orderNo?: number;
  @Field(() => String, { nullable: true }) note?: string | null;
  /** 保存后自动申请 Let's Encrypt 证书（仅当站点要求 HTTPS 且还没有证书） */
  @Field(() => Boolean, { nullable: true }) autoCert?: boolean;
}
