import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { GraphQLModule } from '@nestjs/graphql';
import { ApolloDriver, ApolloDriverConfig } from '@nestjs/apollo';
import path from 'node:path';

import { PrismaModule } from './prisma/prisma.module';
import { AuthModule } from './auth/auth.module';
import { TrafficModule } from './traffic/traffic.module';
import { GraphqlAuthMiddleware } from './auth/graphql-auth.middleware';
import { normalizeConsolePath } from './config/app-config.service';
import { AppConfigModule } from './config/app-config.module';
import { RulesService } from './rules/rules.service';
import { SessionsService } from './traffic/sessions.service';
import { BannedService } from './traffic/banned.service';
import { IdentityService } from './traffic/identity.service';
import { RawController } from './traffic/raw.controller';
import { ToolsController } from './tools/tools.controller';
import { OtaController } from './ota/ota.controller';
import { ReplayController } from './replay/replay.controller';
import { EventsController } from './events/events.controller';
import { RulesResolver } from './graphql/rules.resolver';
import { RewriteToolResolver } from './graphql/rewrite-tool.resolver';
import { TrafficResolver } from './graphql/traffic.resolver';
import { SessionsResolver } from './graphql/sessions.resolver';
import { ConfigResolver } from './graphql/config.resolver';
import { RuleGroupResolver } from './graphql/rule-group.resolver';
import { AuditResolver } from './graphql/audit.resolver';
import { LogResolver } from './graphql/log.resolver';
import { KickResolver } from './graphql/kick.resolver';
import { WafResolver } from './graphql/waf.resolver';
import { IpIdentityResolver } from './graphql/ip-identity.resolver';
import { DnsResolver } from './graphql/dns.resolver';
import { IpIdentityService } from './traffic/ip-identity.service';

import { SiteService } from './gateway/site.service';
import { TlsService } from './gateway/tls.service';
import { CloudflareService } from './gateway/cloudflare.service';
import { AcmeService } from './gateway/acme.service';
import { IdentityModuleService } from './gateway/identity-module.service';
import { IdentityRunnerService } from './gateway/identity-runner.service';
import { ListenerManager } from './gateway/listener.manager';
import { SystemService } from './gateway/system.service';
import { GatewayResolver } from './gateway/gateway.resolver';
import { PluginService } from './plugins/plugin.service';
import { RuleGroupService } from './rules/rule-group.service';
import { AssetService } from './rules/asset.service';
import { AssetController } from './rules/asset.controller';
import { UserGroupService } from './traffic/user-group.service';
import { BannedIpService } from './traffic/banned-ip.service';
import { KickService } from './kick/kick.service';
import { VersionService } from './version/version.service';
import { AuditService } from './audit/audit.service';
import { AuditInterceptor } from './audit/audit.interceptor';

const CONSOLE_PATH = normalizeConsolePath(process.env.CONSOLE_PATH);

@Module({
  imports: [
    GraphQLModule.forRoot<ApolloDriverConfig>({
      driver: ApolloDriver,
      autoSchemaFile: path.join(process.cwd(), 'schema.gql'),
      sortSchema: true,
      csrfPrevention: false,
      // 默认关闭 introspection（减少 API 面暴露）；调试需要时设 GRAPHQL_INTROSPECTION=1
      introspection: process.env.GRAPHQL_INTROSPECTION === '1',
      // GraphQL 不受 setGlobalPrefix 影响，路径要显式带上控制台前缀
      path: `${CONSOLE_PATH}/graphql`,
      context: ({ req, res }: { req: unknown; res: unknown }) => ({ req, res }),
    }),
    PrismaModule,
    AppConfigModule,
    AuthModule,
    TrafficModule,
  ],
  controllers: [RawController, ToolsController, OtaController, ReplayController, EventsController, AssetController],
  providers: [
    RulesService,
    SessionsService,
    BannedService,
    IdentityService,
    RuleGroupService,
    AssetService,
    UserGroupService,
    BannedIpService,
    // IP 身份视图（聚合 + 绑定 + 封禁，最多 4 条查询）
    IpIdentityService,
    KickService,
    VersionService,
    AuditService,
    { provide: APP_INTERCEPTOR, useClass: AuditInterceptor },
    // ---- 网关 ----
    SiteService,
    TlsService,
    CloudflareService,
    AcmeService,
    IdentityModuleService,
    IdentityRunnerService,
    ListenerManager,
    SystemService,
    PluginService,
    // ---- GraphQL ----
    RulesResolver,
    RewriteToolResolver,
    TrafficResolver,
    SessionsResolver,
    ConfigResolver,
    RuleGroupResolver,
    AuditResolver,
    LogResolver,
    KickResolver,
    // WAF 预设组：把预设展开成普通 block 规则，规则页可继续微调
    WafResolver,
    // IP 身份页 / DNS 页
    IpIdentityResolver,
    DnsResolver,
    GatewayResolver,
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(GraphqlAuthMiddleware).forRoutes(`${CONSOLE_PATH.replace(/^\//, '')}/graphql`);
  }
}
