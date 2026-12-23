import { type StoredFile, fileSchema, MAX_FILE_BYTES, newFileSchema } from "@app/contracts";
import type { Database } from "@app/db";
import type { Storage } from "@app/storage";
import {
  BadRequestException,
  Controller,
  type DynamicModule,
  Get,
  Inject,
  Module,
  NotFoundException,
  Param,
  PayloadTooLargeException,
  Post,
  Query,
  Req,
  Res,
} from "@nestjs/common";
import type { Request, Response } from "express";
import { z } from "zod";
import { DATABASE } from "../database.ts";
import { validate } from "../validate.ts";

const STORAGE = Symbol("storage");

@Controller("files")
class FilesController {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(STORAGE) private readonly storage: Storage,
  ) {}

  /** The body is the file, and `?name=` is its name. */
  @Post()
  async add(@Req() request: Request, @Query("name") name: unknown): Promise<StoredFile> {
    const file = validate(newFileSchema, { name, type: request.headers["content-type"] });
    const content = await read(request);
    if (content.length === 0) throw new BadRequestException("The file is empty.");
    const size = content.length;
    return this.db.$transaction(async (tx) => {
      const saved = await tx.file.create({ data: { ...file, size } });
      await this.storage.put(saved.id, content);
      return fileSchema.parse(saved);
    });
  }

  @Get(":id")
  async get(@Param("id") id: unknown, @Res() response: Response): Promise<void> {
    const file = await this.db.file.findUnique({ where: { id: validate(z.uuid(), id) } });
    const content = file && (await this.storage.get(file.id));
    if (!content) throw new NotFoundException("There is no such file.");
    response
      .set({
        "content-type": file.type,
        "content-disposition": `inline; filename*=UTF-8''${encodeURIComponent(file.name)}`,
        "x-content-type-options": "nosniff",
        "cache-control": "private, max-age=3600",
      })
      .send(Buffer.from(content));
  }
}

async function read(request: Request): Promise<Buffer> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of request) {
    size += part.length;
    if (size > MAX_FILE_BYTES) {
      throw new PayloadTooLargeException(`A file can have ${MAX_FILE_BYTES} bytes.`);
    }
    parts.push(part);
  }
  return Buffer.concat(parts);
}

@Module({})
class FilesModule {}

export const filesModule = (storage: Storage): DynamicModule => ({
  module: FilesModule,
  controllers: [FilesController],
  providers: [{ provide: STORAGE, useValue: storage }],
});
