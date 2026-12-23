import { z } from "zod";

export const MIN_PASSWORD = 12;

export const userSchema = z.object({ id: z.string(), name: z.string(), email: z.string() });
export type User = z.infer<typeof userSchema>;
