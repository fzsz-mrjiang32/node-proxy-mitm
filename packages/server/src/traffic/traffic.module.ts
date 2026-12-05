import { Module } from '@nestjs/common';
import { ProtocolService } from '../protocol/protocol.service';
import { TrafficService } from './traffic.service';

/**
 * 流量落库共享模块。
 * TrafficService 除了 GraphQL/代理层使用外，AuthController（控制台登录记录）也要注入；
 * AuthModule 无法访问 AppModule 的裸 providers，所以单独成模块并 export，
 * 两边 import 同一份单例（清理定时器也只会装一次）。
 */
@Module({
  providers: [ProtocolService, TrafficService],
  exports: [ProtocolService, TrafficService],
})
export class TrafficModule {}
