// Gives a new checkout its .env, and never changes one that is there.
import { copyFileSync, existsSync } from "node:fs";

if (!existsSync(".env")) copyFileSync(".env.example", ".env");
