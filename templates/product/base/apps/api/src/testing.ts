import type { Database } from "@app/db";
import { testDatabase } from "@app/db/testing";
import { NestFactory } from "@nestjs/core";
import { appModule } from "./app.module.ts";
// forge:imports

export type TestApi = { url: string; db: Database; close: () => Promise<void> };

/** The real API on a free port, with an empty database of its own. */
export async function startTestApi(): Promise<TestApi> {
  const { db, close } = await testDatabase();
  const services = {
    db,
    // forge:services
  };
  const app = await NestFactory.create(appModule(services), { logger: false });
  // forge:setup
  await app.listen(0, "127.0.0.1");
  return {
    url: await app.getUrl(),
    db,
    close: async () => {
      await app.close();
      await close();
      // forge:close
    },
  };
}
