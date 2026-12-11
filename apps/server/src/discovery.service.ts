import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { Bonjour, Service } from 'bonjour-service';
import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import { createSocket } from 'node:dgram';

export async function defaultRouteAddress(): Promise<string> {
  const socket = createSocket('udp4');
  try {
    return await new Promise<string>((resolve, reject) => {
      socket.once('error', reject);
      // UDP connect 只让系统选择出口地址，不发送数据，也不要求外网可达。
      socket.connect(53, '1.1.1.1', () => resolve(socket.address().address));
    });
  } finally {
    socket.close();
  }
}

@Injectable()
export class DiscoveryService implements OnModuleDestroy {
  private readonly logger = new Logger(DiscoveryService.name);
  private bonjour?: Bonjour;
  private service?: Service;
  readonly instance = {
    application: 'relac' as const,
    protocolVersion: 1 as const,
    instanceId: randomUUID(),
    name: hostname(),
  };

  async start(port: number): Promise<void> {
    if (this.bonjour) return;
    try {
      const address = await defaultRouteAddress();
      // bonjour-service 的类型声明遗漏了底层 multicast-dns 的网络选项。
      const options: NonNullable<ConstructorParameters<typeof Bonjour>[0]> & { interface: string; bind: string } = {
        interface: address,
        bind: '0.0.0.0',
      };
      this.bonjour = new Bonjour(options, (error: Error) => this.logger.error(`局域网发现失败：${error.message}`));
      this.service = this.bonjour.publish({
        name: `RELAC ${this.instance.instanceId}`,
        host: `relac-${this.instance.instanceId}.local`,
        type: 'relac', protocol: 'tcp', port, disableIPv6: true,
        txt: { application: 'relac', protocol: '1', instance: this.instance.instanceId },
      });
      const records = this.service.records.bind(this.service);
      this.service.records = () => records().filter(record =>
        record.type !== 'AAAA' && (record.type !== 'A' || record.data === address));
      this.service.on('error', (error: Error) => this.logger.error(`局域网服务发布失败：${error.message}`));
    } catch (error) {
      this.logger.error(error instanceof Error ? error.message : String(error));
      this.bonjour?.destroy();
      this.bonjour = undefined;
    }
  }

  async onModuleDestroy(): Promise<void> {
    if (!this.bonjour) return;
    const bonjour = this.bonjour;
    await new Promise<void>(resolve => bonjour.unpublishAll(() => resolve()));
    bonjour.destroy();
    this.bonjour = undefined;
    this.service = undefined;
  }
}
