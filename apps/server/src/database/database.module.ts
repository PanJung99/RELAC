import { Module } from '@nestjs/common';
import { DATABASE_DIRECTORY, getDatabaseDirectory } from './database-directory';
import { DatabaseService } from './database.service';

@Module({
  providers: [
    { provide: DATABASE_DIRECTORY, useFactory: getDatabaseDirectory },
    DatabaseService,
  ],
  exports: [DatabaseService],
})
export class DatabaseModule {}
