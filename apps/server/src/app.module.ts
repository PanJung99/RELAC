import { Module } from '@nestjs/common';
import { DatabaseModule } from './database/database.module';
import { HealthController } from './health.controller';
import { ConversationModule } from './conversation/conversation.module';

@Module({
  imports: [DatabaseModule, ConversationModule],
  controllers: [HealthController],
})
export class AppModule {}
