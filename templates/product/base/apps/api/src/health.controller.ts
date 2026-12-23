import type { Database } from "@app/db";
import { Controller, Get, Inject } from "@nestjs/common";
import { DATABASE } from "./database.ts";

@Controller("health")
export class HealthController {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  /** Good only when the database answers too. */
  @Get()
  async check() {
    await this.db.$queryRaw`SELECT 1`;
    return { ok: true };
  }
}
