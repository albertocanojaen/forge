import "reflect-metadata";
import type { Database } from "@app/db";
import { type DynamicModule, Module } from "@nestjs/common";
import { DATABASE } from "./database.ts";
import { HealthController } from "./health.controller.ts";
import { NotesController } from "./notes/notes.controller.ts";
import { NotesService } from "./notes/notes.service.ts";
// forge:imports

/** What the API gets from outside, so that tests can give their own. */
export type Services = {
  db: Database;
  // forge:services
};

@Module({})
class AppModule {}

export const appModule = (services: Services): DynamicModule => ({
  module: AppModule,
  // Every module can ask for the database.
  global: true,
  exports: [DATABASE],
  imports: [
    // forge:modules
  ],
  controllers: [HealthController, NotesController],
  providers: [{ provide: DATABASE, useValue: services.db }, NotesService],
});
