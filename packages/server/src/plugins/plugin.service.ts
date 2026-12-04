import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

export interface PluginDef {
  id: string;
  name: string;
  version: string;
  description: string;
  /** 能力标签：identity / dns / certificate / proxy */
  capabilities: string[];
  defaultEnabled: boolean;
  defaultConfig: Record<string, unknown>;
}

/**
 * 编译期插件清单。
 * 这里声明能力与默认配置，实际逻辑由对应 service 实现；
 * 运行期只控制"启用/禁用"，不做动态 require（保证 OTA 包可预测）。
 */
export const PLUGIN_DEFS: PluginDef[] = [
  {
    id: 'identity.boeyu',
    name: 'boeyu 协议解析',
    version: '1.1.0',
    description: '从登录 / 策略下发响应中解析用户名、deviceKey、token，建立身份映射',
    capabilities: ['identity'],
    defaultEnabled: true,
    defaultConfig: { parseLogin: true, parseStrategy: true, ttlHours: 12 },
  },
  {
    id: 'dns.cloudflare',
    name: 'Cloudflare DNS',
    version: '1.0.0',
    description: '管理域名 A 记录、为 ACME 写入 TXT 记录（Zone:Read + DNS:Edit）',
    capabilities: ['dns'],
    defaultEnabled: true,
    defaultConfig: { defaultProxied: false, defaultTtl: 300 },
  },
  {
    id: 'cert.letsencrypt',
    name: "Let's Encrypt 自动签发",
    version: '1.0.0',
    description: 'DNS-01 校验，支持通配符，30 天内自动续期',
    capabilities: ['certificate'],
    defaultEnabled: true,
    defaultConfig: { directory: 'production', renewBeforeDays: 30 },
  },
  {
    id: 'security.ipban',
    name: 'IP 封禁',
    version: '1.0.0',
    description: '命中黑名单的客户端 IP 在代理层直接断连，支持过期时间',
    capabilities: ['security'],
    defaultEnabled: false,
    defaultConfig: {},
  },
  {
    id: 'gateway.multisite',
    name: '多站点转发',
    version: '1.0.0',
    description: '按端口 + 域名分发到不同上游，支持 SNI 证书',
    capabilities: ['proxy'],
    defaultEnabled: true,
    defaultConfig: {},
  },
];

@Injectable()
export class PluginService implements OnModuleInit {
  private readonly logger = new Logger(PluginService.name);

  constructor(private readonly prisma: PrismaService) {}

  async onModuleInit(): Promise<void> {
    for (const def of PLUGIN_DEFS) {
      await this.prisma.plugin.upsert({
        where: { id: def.id },
        update: { name: def.name, version: def.version, note: def.description },
        create: {
          id: def.id,
          name: def.name,
          version: def.version,
          enabled: def.defaultEnabled,
          config: JSON.stringify(def.defaultConfig),
          note: def.description,
        },
      });
    }
    this.logger.log(`插件清单已同步：${PLUGIN_DEFS.length} 个`);
  }

  def(id: string): PluginDef | undefined {
    return PLUGIN_DEFS.find((d) => d.id === id);
  }

  async list() {
    const rows = await this.prisma.plugin.findMany();
    return PLUGIN_DEFS.map((def) => {
      const row = rows.find((r) => r.id === def.id);
      return {
        ...def,
        enabled: row?.enabled ?? def.defaultEnabled,
        config: row?.config ?? JSON.stringify(def.defaultConfig),
        note: row?.note ?? def.description,
      };
    });
  }

  async isEnabled(id: string): Promise<boolean> {
    const row = await this.prisma.plugin.findUnique({ where: { id } });
    if (!row) return PLUGIN_DEFS.find((d) => d.id === id)?.defaultEnabled ?? false;
    return row.enabled;
  }

  async toggle(id: string, enabled: boolean) {
    const def = this.def(id);
    if (!def) throw new Error(`未知插件 ${id}`);
    await this.prisma.plugin.upsert({
      where: { id },
      update: { enabled },
      create: {
        id,
        name: def.name,
        version: def.version,
        enabled,
        config: JSON.stringify(def.defaultConfig),
        note: def.description,
      },
    });
    return this.list();
  }

  async saveConfig(id: string, config: string) {
    const def = this.def(id);
    if (!def) throw new Error(`未知插件 ${id}`);
    let parsed: unknown;
    try {
      parsed = JSON.parse(config || '{}');
    } catch {
      throw new Error('配置必须是合法 JSON');
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error('配置必须是 JSON 对象');
    await this.prisma.plugin.upsert({
      where: { id },
      update: { config: JSON.stringify(parsed) },
      create: {
        id,
        name: def.name,
        version: def.version,
        enabled: def.defaultEnabled,
        config: JSON.stringify(parsed),
        note: def.description,
      },
    });
    return this.list();
  }
}
