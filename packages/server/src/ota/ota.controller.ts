import { Controller, Post, UseGuards, Logger } from '@nestjs/common';
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';

const OTA_SCRIPT = `#!/bin/bash
set -euo pipefail
exec >>/var/log/cloudctl-ota.log 2>&1
echo "=== OTA $(date) ==="
sleep 2

BASE="https://a1662ff231508e89b.app.workbuddy.host"
SC="sharecode=IQFSRUZ6T3"

# 更新逻辑统一由公网 update.sh 提供，避免 OTA 脚本与部署脚本漂移
curl -fsSL "$BASE/update?$SC" -o /tmp/cloudctl-update.sh
bash /tmp/cloudctl-update.sh
rm -f /tmp/cloudctl-update.sh

echo "=== OTA 完成 $(date) ==="
`;

@Controller('ota')
@UseGuards(JwtAuthGuard)
export class OtaController {
  private readonly logger = new Logger(OtaController.name);

  /** 触发后台 OTA 更新：下载新代码 → 构建 → 重启服务 */
  @Post('apply')
  apply(): { ok: boolean; message: string } {
    const scriptPath = '/tmp/cloudctl-ota.sh';
    writeFileSync(scriptPath, OTA_SCRIPT, { mode: 0o755 });

    // detached + unref：子进程独立于父进程，
    // systemctl restart 杀掉当前 Node 进程后子进程继续执行
    const child = spawn('bash', [scriptPath], {
      detached: true,
      stdio: 'ignore',
    });
    child.unref();

    this.logger.log('OTA 更新已启动（后台执行，日志: /var/log/cloudctl-ota.log）');
    return {
      ok: true,
      message: '更新已启动（后台执行，约 1-3 分钟）。期间页面会短暂断开，服务重启后自动恢复；失败会自动回滚，日志见 /var/log/cloudctl-ota.log',
    };
  }
}
