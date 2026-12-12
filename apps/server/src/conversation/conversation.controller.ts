import { Body, ConflictException, Controller, Delete, Get, Param, ParseIntPipe, Patch, Post, Query } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { DatabaseService } from '../database/database.service';
import { characters } from '../database/schema';
import { parseBody } from '../settings/settings.service';
import { ConversationService } from './conversation.service';

const characterSchema = z.object({
  name: z.string().trim().min(1).max(200),
  difficulty: z.enum(characters.difficulty.enumValues).nullable().optional(),
  systemPrompt: z.string().trim().min(1).max(20000),
}).strict();
const historyQuery = z.object({
  before: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

@Controller('characters')
export class CharacterController {
  constructor(private readonly database: DatabaseService, private readonly chat: ConversationService) {}

  @Get()
  list() { return this.database.db.select().from(characters).orderBy(characters.id); }

  @Post()
  async create(@Body() body: unknown) {
    const [row] = await this.database.db.insert(characters)
      .values({ ...parseBody(characterSchema, body), updatedAt: new Date() }).returning();
    return row;
  }

  @Get(':id')
  get(@Param('id', ParseIntPipe) id: number) { return this.chat.character(id); }

  @Patch(':id')
  async update(@Param('id', ParseIntPipe) id: number, @Body() body: unknown) {
    await this.chat.character(id);
    const [row] = await this.database.db.update(characters)
      .set({ ...parseBody(characterSchema.partial(), body), updatedAt: new Date() })
      .where(eq(characters.id, id)).returning();
    return row;
  }

  @Delete(':id')
  async remove(@Param('id', ParseIntPipe) id: number) {
    await this.chat.character(id);
    try { await this.database.db.delete(characters).where(eq(characters.id, id)); }
    catch (error) {
      const cause = (error as { cause?: { code?: string } }).cause;
      if (cause?.code === '23001' || cause?.code === '23503') throw new ConflictException('Character has conversations');
      throw error;
    }
    return { deleted: true };
  }

  @Post(':id/conversation')
  resume(@Param('id', ParseIntPipe) id: number) { return this.chat.resume(id); }
}

@Controller('conversations')
export class ConversationController {
  constructor(private readonly chat: ConversationService) {}

  @Get()
  list(@Query('characterId') characterId?: string) {
    const id = characterId === undefined ? undefined : parseBody(z.coerce.number().int().positive(), characterId);
    return this.chat.list(id);
  }

  @Get(':id')
  get(@Param('id', ParseIntPipe) id: number) { return this.chat.conversation(id); }

  @Get(':id/messages')
  history(@Param('id', ParseIntPipe) id: number, @Query() query: unknown) {
    const { before, limit } = parseBody(historyQuery, query);
    return this.chat.history(id, before, limit);
  }

  @Delete(':id')
  remove(@Param('id', ParseIntPipe) id: number) { return this.chat.remove(id); }
}
