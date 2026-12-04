import { Args, Int, Mutation, Query, Resolver } from '@nestjs/graphql';
import { UseGuards } from '@nestjs/common';
import { AppConfigService } from '../config/app-config.service';
import { TrafficService } from '../traffic/traffic.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { ConfigModel, StatsModel, UpdateConfigInput, VersionInfoModel } from './types';
import { VersionService } from '../version/version.service';

@Resolver()
@UseGuards(JwtAuthGuard)
export class ConfigResolver {
  constructor(
    private readonly appConfig: AppConfigService,
    private readonly trafficService: TrafficService,
    private readonly versionService: VersionService,
  ) {}

  @Query(() => ConfigModel)
  async config(): Promise<ConfigModel> {
    const c = await this.appConfig.get();
    return {
      upstreamBase: c.upstreamBase,
      loginExpiredStatus: c.loginExpiredStatus,
      loginExpiredMessage: c.loginExpiredMessage,
      consolePath: c.consolePath,
      consoleEnabled: c.consoleEnabled,
      consolePort: c.consolePort,
      defaultProxy: c.defaultProxy,
      theme: c.theme,
    };
  }

  @Mutation(() => ConfigModel)
  async updateConfig(@Args('input', { type: () => UpdateConfigInput }) input: UpdateConfigInput): Promise<ConfigModel> {
    const c = await this.appConfig.update({
      upstreamBase: input.upstreamBase,
      loginExpiredStatus: input.loginExpiredStatus,
      loginExpiredMessage: input.loginExpiredMessage,
    });
    return {
      upstreamBase: c.upstreamBase,
      loginExpiredStatus: c.loginExpiredStatus,
      loginExpiredMessage: c.loginExpiredMessage,
      consolePath: c.consolePath,
      consoleEnabled: c.consoleEnabled,
      consolePort: c.consolePort,
      defaultProxy: c.defaultProxy,
      theme: c.theme,
    };
  }

  @Query(() => StatsModel)
  async stats(@Args('range', { type: () => Int, nullable: true }) range?: number): Promise<StatsModel> {
    return this.trafficService.stats(range ?? 24);
  }

  @Query(() => VersionInfoModel)
  async versionInfo(): Promise<VersionInfoModel> {
    return this.versionService.info();
  }
}
