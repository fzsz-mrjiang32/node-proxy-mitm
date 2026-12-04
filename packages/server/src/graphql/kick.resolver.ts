import { Args, ID, Mutation, Resolver } from '@nestjs/graphql';
import { UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { KickService, type KickResult } from '../kick/kick.service';
import { KickResultModel } from './types';

@Resolver()
@UseGuards(JwtAuthGuard)
export class KickResolver {
  constructor(private readonly kick: KickService) {}

  /** 踢人：需要真实凭证，且速率受限（单 admin 每分钟 20 次） */
  @Mutation(() => [KickResultModel])
  async kickSessions(@Args('ids', { type: () => [ID] }) ids: string[]): Promise<KickResult[]> {
    return this.kick.kickSessions(ids);
  }
}
