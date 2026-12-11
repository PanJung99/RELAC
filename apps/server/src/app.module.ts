import { Module } from '@nestjs/common';
import { DatabaseModule } from './database/database.module';
import { HealthController } from './health.controller';
import { ConversationModule } from './conversation/conversation.module';
import { DiscoveryService } from './discovery.service';
import { InstanceController } from './instance.controller';

@Module({
  imports: [DatabaseModule, ConversationModule],
  controllers: [HealthController, InstanceController],
  providers: [DiscoveryService],
})
export class AppModule {}
