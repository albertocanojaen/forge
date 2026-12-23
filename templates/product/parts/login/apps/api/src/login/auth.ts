import { MIN_PASSWORD } from "@app/contracts";
import type { Database } from "@app/db";
import { betterAuth } from "better-auth";
import { prismaAdapter } from "better-auth/adapters/prisma";
import { z } from "zod";

const schema = z.object({
  AUTH_SECRET: z.string().min(32),
  /** Where people open the product. Only this address can sign somebody in. */
  APP_URL: z.url({ protocol: /^https?$/ }),
});

/** Accounts and sessions. See https://better-auth.com/docs for more ways to sign in. */
export function createAuth(db: Database, environment: Record<string, string | undefined>) {
  const result = schema.safeParse(environment);
  if (!result.success) {
    throw new Error(`The settings of the login are wrong.\n${z.prettifyError(result.error)}`);
  }
  const { AUTH_SECRET, APP_URL } = result.data;
  return betterAuth({
    secret: AUTH_SECRET,
    baseURL: APP_URL,
    // From outside this is /api/auth.
    basePath: "/auth",
    trustedOrigins: [APP_URL],
    database: prismaAdapter(db, { provider: "postgresql" }),
    emailAndPassword: { enabled: true, minPasswordLength: MIN_PASSWORD },
    telemetry: { enabled: false },
  });
}
export type Auth = ReturnType<typeof createAuth>;
