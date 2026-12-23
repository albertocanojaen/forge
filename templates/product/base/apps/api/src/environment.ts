import { z } from "zod";

const schema = z.object({
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  PORT: z.coerce.number().int().positive().default(4000),
});

/** Stops at the start when a value is missing, and not later in front of a user. */
export function readEnvironment(source: NodeJS.ProcessEnv) {
  const result = schema.safeParse(source);
  if (result.success) return result.data;
  throw new Error(
    `The environment is not complete. See .env.example.\n${z.prettifyError(result.error)}`,
  );
}
