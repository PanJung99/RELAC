import { Module } from '@nestjs/common';
import { DatabaseModule } from '../database/database.module';
import { SettingsController } from '../settings/settings.controller';
import { SettingsService } from '../settings/settings.service';
import { CharacterController, ConversationController } from './conversation.controller';
import { ConversationGateway } from './conversation.gateway';
import { ConversationService } from './conversation.service';
import { SpeechProviderService } from './speech-provider.service';
import { AssessmentService } from './assessment.service';

@Module({
  imports: [DatabaseModule],
  controllers: [SettingsController, CharacterController, ConversationController],
  providers: [SettingsService, ConversationService, SpeechProviderService, AssessmentService, ConversationGateway],
})
export class ConversationModule {}
