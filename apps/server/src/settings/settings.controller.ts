import { Body, Controller, Get, Param, Put } from '@nestjs/common';
import { serviceKeys, SettingsService } from './settings.service';

@Controller('settings')
export class SettingsController {
  constructor(private readonly settings: SettingsService) {}

  @Get()
  async list() {
    return Object.fromEntries(await Promise.all(serviceKeys.map(async (key) =>
      [key, await this.settings.publicConfig(key)])));
  }

  @Get(':key')
  get(@Param('key') key: string) { return this.settings.publicConfig(key); }

  @Put(':key')
  save(@Param('key') key: string, @Body() body: unknown) { return this.settings.save(key, body); }
}
