import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { PrismaService } from '../prisma/prisma.service';

/**
 * 数据目录（存规则响应文件、临时产物等）。
 * 优先 DATA_DIR 环境变量；否则按「容器 / 仓库根 / 单包目录」三种形态猜测。
 * 不抛错：目录不存在时返回最可能的默认值，由调用方 mkdirSync 创建。
 */
export function resolveDataDir(): string {
  const fromEnv = typeof process.env.DATA_DIR === 'string' ? process.env.DATA_DIR.trim() : '';
  if (fromEnv) return path.resolve(fromEnv);
  const candidates = [
    // 容器：cwd=/app
    path.resolve(process.cwd(), 'data'),
    // 仓库根启动
    path.resolve(process.cwd(), 'packages/server/data'),
    // src|dist/config -> packages/server/data
    path.resolve(__dirname, '..', '..', 'data'),
    // 单目录部署：dist/src/config -> 项目根
    path.resolve(__dirname, '..', '..', '..', 'data'),
  ];
  for (const dir of candidates) {
    if (existsSync(dir)) return dir;
  }
  return candidates[2];
}

export interface AppConfigView {
  upstreamBase: string;
  loginExpiredStatus: number | null;
  loginExpiredMessage: string | null;
  consolePath: string;
  consoleEnabled: boolean;
  consolePort: number;
  defaultProxy: boolean;
  theme: string;
  /** 错误率可信所需的最小样本数（低于该值时前端显示「样本不足」） */
  minErrorSamples: number;
  /** IP 封禁默认方式：drop=丢弃连接（999）/ status403=返回 403 */
  bannedDefaultMethod: string;
}

/** 规范化控制台路径：必须以 / 开头、不以 / 结尾，且不能是根 */
export function normalizeConsolePath(raw: string | undefined | null): string {
  let p = String(raw ?? '').trim();
  if (!p) return '/_console';
  if (!p.startsWith('/')) p = '/' + p;
  p = p.replace(/\/+$/, '');
  if (p === '' || p === '/') return '/_console';
  return p;
}

/**
 * 运行时配置。
 * - upstreamBase / 登录失效码 / defaultProxy / theme 存库，页面热改
 * - consolePath / consolePort 属于进程级参数，以 .env 为准（改后自动重启生效）
 */
@Injectable()
export class AppConfigService implements OnModuleInit {
  private readonly logger = new Logger(AppConfigService.name);
  private cache: AppConfigView | null = null;
  private cachedAt = 0;
  private static readonly TTL = 2_000;

  constructor(private readonly prisma: PrismaService) {}

  async onModuleInit(): Promise<void> {
    await this.ensureInitialized();
  }

  /** 数据目录（DATA_DIR 优先，缺省 packages/server/data） */
  dataDir(): string {
    return resolveDataDir();
  }

  private envConfig(): AppConfigView {
    const statusRaw = process.env.LOGIN_EXPIRED_STATUS;
    const status = statusRaw && statusRaw.trim() !== '' ? Number(statusRaw) : null;
    return {
      upstreamBase: process.env.UPSTREAM_BASE ?? 'https://s.boeyu.com',
      loginExpiredStatus: Number.isFinite(status as number) ? (status as number) : null,
      loginExpiredMessage: process.env.LOGIN_EXPIRED_MESSAGE ?? '登录失效，请重新登录',
      consolePath: normalizeConsolePath(process.env.CONSOLE_PATH),
      consoleEnabled: process.env.CONSOLE_ENABLED !== '0',
      consolePort: Number(process.env.CONSOLE_PORT ?? 0) || 0,
      defaultProxy: process.env.DEFAULT_PROXY !== '0',
      theme: process.env.THEME === 'dark' ? 'dark' : 'light',
      minErrorSamples: Number(process.env.MIN_ERROR_SAMPLES ?? 20) || 20,
      bannedDefaultMethod: process.env.BANNED_DEFAULT_METHOD === 'status403' ? 'status403' : 'drop',
    };
  }

  async ensureInitialized(): Promise<void> {
    const existing = await this.prisma.appConfig.findUnique({ where: { id: 'singleton' } });
    if (!existing) {
      const env = this.envConfig();
      await this.prisma.appConfig.create({
        data: {
          id: 'singleton',
          upstreamBase: env.upstreamBase,
          loginExpiredStatus: env.loginExpiredStatus,
          loginExpiredMessage: env.loginExpiredMessage,
          consolePath: env.consolePath,
          consoleEnabled: env.consoleEnabled,
          consolePort: env.consolePort,
          defaultProxy: env.defaultProxy,
          theme: env.theme,
          minErrorSamples: env.minErrorSamples,
          bannedDefaultMethod: env.bannedDefaultMethod,
        },
      });
      this.logger.log(`初始化 AppConfig: upstream=${env.upstreamBase} console=${env.consolePath}`);
    }
  }

  async get(): Promise<AppConfigView> {
    const now = Date.now();
    if (this.cache && now - this.cachedAt < AppConfigService.TTL) return this.cache;
    const env = this.envConfig();
    const row = await this.prisma.appConfig.findUnique({ where: { id: 'singleton' } });
    this.cache = row
      ? {
          upstreamBase: row.upstreamBase,
          loginExpiredStatus: row.loginExpiredStatus,
          loginExpiredMessage: row.loginExpiredMessage,
          // 进程级参数永远以 env 为准，避免 UI 改了没重启造成状态不一致
          consolePath: env.consolePath,
          consoleEnabled: env.consoleEnabled,
          consolePort: env.consolePort,
          defaultProxy: row.defaultProxy,
          theme: row.theme,
          minErrorSamples: row.minErrorSamples ?? env.minErrorSamples,
          bannedDefaultMethod: row.bannedDefaultMethod ?? env.bannedDefaultMethod,
        }
      : env;
    this.cachedAt = now;
    return this.cache;
  }

  async getUpstreamBase(): Promise<string> {
    return (await this.get()).upstreamBase;
  }

  async update(patch: Partial<AppConfigView>): Promise<AppConfigView> {
    await this.ensureInitialized();
    const current = await this.get();
    const next: AppConfigView = {
      upstreamBase: patch.upstreamBase ?? current.upstreamBase,
      loginExpiredStatus:
        patch.loginExpiredStatus === undefined ? current.loginExpiredStatus : patch.loginExpiredStatus,
      loginExpiredMessage: patch.loginExpiredMessage ?? current.loginExpiredMessage,
      consolePath: patch.consolePath ? normalizeConsolePath(patch.consolePath) : current.consolePath,
      consoleEnabled: patch.consoleEnabled ?? current.consoleEnabled,
      consolePort: patch.consolePort ?? current.consolePort,
      defaultProxy: patch.defaultProxy ?? current.defaultProxy,
      theme: patch.theme ?? current.theme,
      minErrorSamples:
        patch.minErrorSamples === undefined
          ? current.minErrorSamples
          : Math.min(100000, Math.max(1, Math.round(patch.minErrorSamples))),
      bannedDefaultMethod: patch.bannedDefaultMethod === 'status403' ? 'status403' : patch.bannedDefaultMethod === 'drop' ? 'drop' : current.bannedDefaultMethod,
    };
    await this.prisma.appConfig.update({
      where: { id: 'singleton' },
      data: {
        upstreamBase: next.upstreamBase,
        loginExpiredStatus: next.loginExpiredStatus,
        loginExpiredMessage: next.loginExpiredMessage,
        consolePath: next.consolePath,
        consoleEnabled: next.consoleEnabled,
        consolePort: next.consolePort,
        defaultProxy: next.defaultProxy,
        theme: next.theme,
        minErrorSamples: next.minErrorSamples,
        bannedDefaultMethod: next.bannedDefaultMethod,
      },
    });
    this.cache = next;
    this.cachedAt = Date.now();
    return next;
  }
}
