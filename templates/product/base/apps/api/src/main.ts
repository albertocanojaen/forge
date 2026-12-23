import { connect } from "@app/db";
import { NestFactory } from "@nestjs/core";
import { appModule } from "./app.module.ts";
import { readEnvironment } from "./environment.ts";

const { DATABASE_URL, PORT } = readEnvironment(process.env);
const db = connect(DATABASE_URL);
const app = await NestFactory.create(appModule({ db }));
app.enableShutdownHooks();
await app.listen(PORT);
