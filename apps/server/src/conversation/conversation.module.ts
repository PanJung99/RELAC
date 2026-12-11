import { Module } from '@nestjs/common';
import { DatabaseModule } from '../database/database.module';
import { SettingsController } from '../settings/settings.controller';
import { SettingsService } from '../settings/settings.service';
import { CharacterController, ConversationController } from './conversation.controller';
import { ConversationGateway } from './conversation.gateway';
import { ConversationService } from './conversation.service';
import { SpeechProviderService } from './speech-provider.service';

@Module({
  imports: [DatabaseModule],
  controllers: [SettingsController, CharacterController, ConversationController],
  providers: [SettingsService, ConversationService, SpeechProviderService, ConversationGateway],
})
export class ConversationModule {}
