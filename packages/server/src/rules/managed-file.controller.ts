import { Body, Controller, Delete, Get, Param, Post, Query, Req, Res, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import path from 'node:path';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { AuditService } from '../audit/audit.service';
import { auditMeta } from '../common/audit-context';
import { ManagedFileService, type ManagedFileUploadResult } from './managed-file.service';

export interface UploadManagedFileBody {
  filename?: string;
  base64?: string;
}

/**
 * 文件管理 REST 入口（控制台前缀默认 /_console）。
 * 上传/下载都走 authFetch（HMAC 签名 + cookie），由 JwtAuthGuard 兜底鉴权。
 */
@Controller('managed-files')
@UseGuards(JwtAuthGuard)
export class ManagedFileController {
  constructor(
    private readonly files: ManagedFileService,
    private readonly audit: AuditService,
  ) {}

  /** 列表：元数据 + 引用它的规则名 */
  @Get()
  async list(): Promise<unknown[]> {
    return this.files.list();
  }

  /** 上传：复用 AssetService 白名单/2MB 校验，成功后落元数据 */
  @Post('upload')
  async upload(@Body() body: UploadManagedFileBody): Promise<ManagedFileUploadResult> {
    return this.files.upload(body?.filename ?? '', body?.base64 ?? '');
  }

  /** 下载/预览：inline=1 时用 content-disposition:inline，便于浏览器内联展示 */
  @Get(':name/download')
  async download(
    @Param('name') name: string,
    @Query('inline') inline: string | undefined,
    @Res() res: Response,
  ): Promise<void> {
    const meta = await this.files.findByName(name);
    const buf = this.files.read(name);
    if (!meta || !buf) {
      res.status(404).json({ ok: false, msg: '文件不存在' });
      return;
    }
    const safeName = path.basename(meta.originalName).replace(/["\r\n]/g, '_');
    res.setHeader('content-type', meta.contentType || 'application/octet-stream');
    res.setHeader(
      'content-disposition',
      `${inline === '1' ? 'inline' : 'attachment'}; filename="${safeName}"`,
    );
    res.setHeader('content-length', String(buf.length));
    res.end(buf);
  }

  /** 删除：被规则引用时返回 FORBIDDEN（由 ApiError 透出引用规则名）；成功写 file.delete 审计 */
  @Delete(':name')
  async remove(@Param('name') name: string, @Req() req: Request): Promise<{ ok: boolean; referenced: boolean }> {
    const result = await this.files.remove(name);
    await this.audit.record({
      action: 'file.delete',
      ...auditMeta({ req }),
      target: name,
      detail: { assetName: name, referencedBy: [] },
    });
    return result;
  }
}
