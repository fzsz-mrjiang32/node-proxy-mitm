import { Controller, Get, Param, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { TrafficService } from '../traffic/traffic.service';

@Controller('raw')
@UseGuards(JwtAuthGuard)
export class RawController {
  constructor(private readonly traffic: TrafficService) {}

  /** 下载原始响应体：二进制按 base64 还原，文本原样返回 */
  @Get(':id')
  async download(@Param('id') id: string, @Res() res: Response): Promise<void> {
    const { buf, contentType, filename } = await this.traffic.rawBody(id);
    res.setHeader('content-type', contentType);
    res.setHeader('content-disposition', `attachment; filename="${filename}"`);
    res.setHeader('content-length', String(buf.length));
    res.end(buf);
  }
}
