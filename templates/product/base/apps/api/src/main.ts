import { connect } from "@app/db";
import { NestFactory } from "@nestjs/core";
import { appModule } from "./app.module.ts";
import { readEnvironment } from "./environment.ts";
// forge:imports

const { DATABASE_URL, PORT } = readEnvironment(process.env);
const db = connect(DATABASE_URL);
const services = {
  db,
  // forge:services
};
const app = await NestFactory.create(appModule(services));
app.enableShutdownHooks();
// forge:setup
await app.listen(PORT);
