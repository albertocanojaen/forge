import type { Database } from "@app/db";
import { testDatabase } from "@app/db/testing";
import { NestFactory } from "@nestjs/core";
import { appModule } from "./app.module.ts";

export type TestApi = { url: string; db: Database; close: () => Promise<void> };

/** The real API on a free port, with an empty database of its own. */
export async function startTestApi(): Promise<TestApi> {
  const { db, close } = await testDatabase();
  const app = await NestFactory.create(appModule({ db }), { logger: false });
  await app.listen(0, "127.0.0.1");
  return {
    url: await app.getUrl(),
    db,
    close: async () => {
      await app.close();
      await close();
    },
  };
}
