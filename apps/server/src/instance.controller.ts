import { Controller, Get } from '@nestjs/common';
import { DiscoveryService } from './discovery.service';

@Controller('instance')
export class InstanceController {
  constructor(private readonly discovery: DiscoveryService) {}

  @Get()
  getInstance() {
    return this.discovery.instance;
  }
}
