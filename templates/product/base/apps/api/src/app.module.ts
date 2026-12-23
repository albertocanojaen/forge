import "reflect-metadata";
import type { Database } from "@app/db";
import { type DynamicModule, Module } from "@nestjs/common";
import { DATABASE } from "./database.ts";
import { HealthController } from "./health.controller.ts";
import { NotesController } from "./notes/notes.controller.ts";
import { NotesService } from "./notes/notes.service.ts";

@Module({})
class AppModule {}

/** The database comes from outside, so tests can use their own. */
export const appModule = ({ db }: { db: Database }): DynamicModule => ({
  module: AppModule,
  controllers: [HealthController, NotesController],
  providers: [{ provide: DATABASE, useValue: db }, NotesService],
});
