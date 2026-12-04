import { Body, Controller, Get, HttpCode, Post, Req, Res, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { AuthService } from './auth.service';
import { AUTH_COOKIE, JwtAuthGuard } from './jwt-auth.guard';

@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  /**
   * 登录：返回 { ok, expiresIn, signKey }。
   * signKey 只在这里出现一次，前端存内存（不落 localStorage），
   * 之后每个控制台请求都要用它算 HMAC 头。
   * 同时新建管理会话并顶掉旧会话（单点登录）。
   */
  @Post('login')
  @HttpCode(200)
  async login(
    @Body() body: { password?: string },
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<{ ok: true; expiresIn: number; signKey: string }> {
    const ip = req.ip ?? req.socket.remoteAddress ?? 'unknown';
    const ua = typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : null;
    const { token, signKey } = await this.auth.login(ip, String(body?.password ?? ''), ua);
    const maxAge = this.auth.ttlSeconds() * 1000;
    res.cookie(AUTH_COOKIE, token, {
      httpOnly: true,
      sameSite: 'lax',
      secure: false, // App/浏览器可能走 http；生产置于 TLS 终止之后可改 true
      maxAge,
      path: '/',
    });
    return { ok: true, expiresIn: this.auth.ttlSeconds(), signKey };
  }

  @Get('me')
  @UseGuards(JwtAuthGuard)
  me(@Req() req: Request): { ok: true; sid: string | null } {
    const user = (req as Request & { user?: { sid?: string } }).user;
    return { ok: true, sid: user?.sid ?? null };
  }

  @Post('logout')
  @HttpCode(200)
  async logout(@Res({ passthrough: true }) res: Response): Promise<{ ok: true }> {
    await this.auth.logout();
    res.clearCookie(AUTH_COOKIE, { path: '/' });
    return { ok: true };
  }
}
