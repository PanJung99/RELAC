import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { vector } from '@electric-sql/pglite-pgvector';
import {
  Inject,
  Injectable,
  Logger,
  OnApplicationShutdown,
  OnModuleInit,
} from '@nestjs/common';
import { drizzle, PgliteDatabase } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { DATABASE_DIRECTORY } from './database-directory';
import * as schema from './schema';

@Injectable()
export class DatabaseService implements OnModuleInit, OnApplicationShutdown {
  private readonly client: PGlite;
  private readonly logger = new Logger(DatabaseService.name);
  readonly db: PgliteDatabase<typeof schema>;

  constructor(@Inject(DATABASE_DIRECTORY) private readonly directory: string) {
    mkdirSync(directory, { recursive: true });
    this.client = new PGlite(directory, { extensions: { vector } });
    this.db = drizzle(this.client, { schema });
  }

  async onModuleInit(): Promise<void> {
    await this.client.waitReady;

    try {
      await migrate(this.db, { migrationsFolder: join(__dirname, 'migrations') });
    } catch (error) {
      await this.client.close();
      throw error;
    }

    this.logger.log(`Database ready: ${this.directory}`);
  }

  async onApplicationShutdown(): Promise<void> {
    if (!this.client.closed) {
      await this.client.close();
    }
  }
}
