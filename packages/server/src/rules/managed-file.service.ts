import { ForbiddenException, Injectable } from '@nestjs/common';
import type { ManagedFile } from '@prisma/client';
import path from 'node:path';
import { PrismaService } from '../prisma/prisma.service';
import { AssetService } from './asset.service';

export interface ManagedFileView extends ManagedFile {
  /** 引用它的规则名（含 id），由 Rule.responseFile 反查 */
  referencedBy: string[];
}

export interface ManagedFileUploadResult {
  ok: boolean;
  name: string;
  size: number;
  contentType: string;
}

export interface ManagedFileDeleteResult {
  ok: boolean;
  referenced: boolean;
}

/**
 * 文件管理元数据服务。
 *
 * 磁盘落点仍复用 AssetService（data/rule-assets，白名单扩展名 + 2MB 限制），
 * 这里只负责 ManagedFile 表元数据 CRUD 与"是否被规则引用"校验。
 */
@Injectable()
export class ManagedFileService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly assets: AssetService,
  ) {}

  /** 上传成功后 upsert 元数据（assetName 唯一，重复上传同一资产只更新时间） */
  async upsert(input: {
    assetName: string;
    originalName: string;
    contentType: string;
    size: number;
    note?: string | null;
  }): Promise<ManagedFile> {
    const original = path.basename(String(input.originalName ?? '')).slice(0, 255) || 'unnamed';
    const data = {
      originalName: original,
      contentType: String(input.contentType ?? '').slice(0, 128) || 'application/octet-stream',
      size: Math.max(0, Math.trunc(Number(input.size) || 0)),
      note: typeof input.note === 'string' ? input.note.trim().slice(0, 500) || null : null,
    };
    return this.prisma.managedFile.upsert({
      where: { assetName: input.assetName },
      create: { assetName: input.assetName, ...data },
      update: data,
    });
  }

  /** 按资产名取元数据（下载时确定 content-type 与原始文件名） */
  findByName(name: string): Promise<ManagedFile | null> {
    return this.prisma.managedFile.findUnique({ where: { assetName: String(name ?? '').trim() } });
  }

  /** 查 Rule.responseFile = assetName 的引用规则名 */
  async referencedBy(assetName: string): Promise<string[]> {
    const rules = await this.prisma.rule.findMany({
      where: { responseFile: assetName },
      select: { id: true, name: true },
      orderBy: { name: 'asc' },
    });
    return rules.map((r) => `${r.name}(${r.id})`);
  }

  /** 列表：每条带引用规则名 */
  async list(): Promise<ManagedFileView[]> {
    const files = await this.prisma.managedFile.findMany({ orderBy: { uploadedAt: 'desc' } });
    return Promise.all(
      files.map(async (file) => ({ ...file, referencedBy: await this.referencedBy(file.assetName) })),
    );
  }

  /** 上传：复用 AssetService 写盘 + 落元数据 */
  async upload(filename: string, base64: string): Promise<ManagedFileUploadResult> {
    const saved = await this.assets.save(filename, base64);
    await this.upsert({
      assetName: saved.name,
      originalName: filename,
      contentType: saved.contentType,
      size: saved.size,
    });
    return { ok: true, name: saved.name, size: saved.size, contentType: saved.contentType };
  }

  /** 删除：被引用则 FORBIDDEN（列出引用规则），未引用才删元数据与磁盘文件 */
  async remove(name: string): Promise<ManagedFileDeleteResult> {
    const assetName = String(name ?? '').trim();
    const refs = await this.referencedBy(assetName);
    if (refs.length > 0) {
      throw new ForbiddenException({
        status: 403,
        msg: `文件被 ${refs.length} 条规则引用，无法删除`,
        data: { referencedBy: refs },
      });
    }
    await this.prisma.managedFile.deleteMany({ where: { assetName } });
    this.assets.remove(assetName);
    return { ok: true, referenced: false };
  }

  /** 预览/下载：读回原始字节 */
  read(name: string): Buffer | null {
    return this.assets.read(name);
  }
}
