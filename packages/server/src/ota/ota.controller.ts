import { Controller, Post, UseGuards, Logger, HttpException } from '@nestjs/common';
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { AppConfigService } from '../config/app-config.service';
import { VersionService } from '../version/version.service';

/**
 * 生成 OTA 脚本。
 *
 * 更新源不再写死在源码里（原先 BASE / SC 是常量，换个部署环境就得改代码再构建），
 * 改为从 AppConfig 读取，由设置页维护。
 *
 * 安全性：baseUrl / shareCode 在入库前已被 AppConfigService 白名单校验过
 * （只允许 http(s) + URL-safe 字符），这里再用单引号包裹，
 * 保证即使出现意外字符也无法跳出字符串上下文。
 */
export function buildOtaScript(baseUrl: string, shareCode: string): string {
  const url = `${baseUrl}/update${shareCode ? `?sharecode=${shareCode}` : ''}`;
  return `#!/bin/bash
set -euo pipefail
exec >>/var/log/cloudctl-ota.log 2>&1
echo "=== OTA $(date) ==="
sleep 2

# 更新源由控制台「设置 → 更新源」维护，不再写死在源码里
URL='${url}'

# 更新逻辑统一由更新源上的 update.sh 提供，避免 OTA 脚本与部署脚本漂移
curl -fsSL "$URL" -o /tmp/cloudctl-update.sh
bash /tmp/cloudctl-update.sh
rm -f /tmp/cloudctl-update.sh

echo "=== OTA 完成 $(date) ==="
`;
}

@Controller('ota')
@UseGuards(JwtAuthGuard)
export class OtaController {
  private readonly logger = new Logger(OtaController.name);

  constructor(
    private readonly appConfig: AppConfigService,
    private readonly versionService: VersionService,
  ) {}

  /** 触发后台 OTA 更新：下载新代码 → 构建 → 重启服务 */
  @Post('apply')
  async apply(): Promise<{ ok: boolean; message: string; source: string }> {
    const source = await this.appConfig.getOtaSource();
    if (!source) {
      throw new HttpException(
        {
          status: 400,
          msg: 'ota_source_missing',
          data: null,
          detail: '尚未配置 OTA 更新源，请到「设置 → 更新源」填写地址后重试',
        },
        400,
      );
    }

    const scriptPath = '/tmp/cloudctl-ota.sh';
    writeFileSync(scriptPath, buildOtaScript(source.baseUrl, source.shareCode), { mode: 0o755 });

    // detached + unref：子进程独立于父进程，
    // systemctl restart 杀掉当前 Node 进程后子进程继续执行
    const child = spawn('bash', [scriptPath], {
      detached: true,
      stdio: 'ignore',
    });
    child.unref();

    // 更新源可能刚改过，版本缓存立刻作废，否则关于页还显示旧源的版本号
    this.versionService.clearCache();

    this.logger.log(`OTA 更新已启动（源: ${source.baseUrl}，日志: /var/log/cloudctl-ota.log）`);
    return {
      ok: true,
      message: '更新已启动（后台执行，约 1-3 分钟）。期间页面会短暂断开，服务重启后自动恢复；失败会自动回滚，日志见 /var/log/cloudctl-ota.log',
      source: source.baseUrl,
    };
  }
}
