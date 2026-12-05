import { Controller, Get, Param, Query, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { TrafficService } from './traffic.service';

@Controller('raw')
@UseGuards(JwtAuthGuard)
export class RawController {
  constructor(private readonly traffic: TrafficService) {}

  /**
   * 原始响应体：二进制按 base64 还原，文本按原编码返回。
   * ?inline=1 时改为内联响应，供媒体预览取字节（不重复实现解码逻辑）。
   */
  @Get(':id')
  async download(
    @Param('id') id: string,
    @Query('inline') inline: string | undefined,
    @Res() res: Response,
  ): Promise<void> {
    const { buf, contentType, filename } = await this.traffic.rawBody(id);
    res.setHeader('content-type', contentType);
    res.setHeader(
      'content-disposition',
      `${inline === '1' ? 'inline' : 'attachment'}; filename="${filename}"`,
    );
    res.setHeader('content-length', String(buf.length));
    res.end(buf);
  }
}
