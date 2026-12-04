import { Body, Controller, Post, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { AssetService } from './asset.service';

export interface UploadAssetBody {
  /** 用户看到的原始文件名，只用来取扩展名 */
  filename?: string;
  /** 文件内容，base64（允许带 data:...;base64, 前缀） */
  base64?: string;
}

export interface UploadAssetResult {
  ok: boolean;
  name: string;
  size: number;
  contentType: string;
}

/**
 * 规则响应文件上传入口。
 * 实际路径：`${consolePath}/rule-asset/upload`（控制台统一挂 global prefix，默认 /_console）。
 */
@Controller('rule-asset')
@UseGuards(JwtAuthGuard)
export class AssetController {
  constructor(private readonly assets: AssetService) {}

  @Post('upload')
  async upload(@Body() body: UploadAssetBody): Promise<UploadAssetResult> {
    const saved = await this.assets.save(body?.filename ?? '', body?.base64 ?? '');
    return { ok: true, name: saved.name, size: saved.size, contentType: saved.contentType };
  }
}
