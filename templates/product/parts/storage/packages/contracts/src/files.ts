import { z } from "zod";

export const MAX_FILE_BYTES = 10_000_000;
/** Only types that a browser shows without running something in them. */
export const FILE_TYPES = ["image/png", "image/jpeg", "image/webp", "application/pdf"] as const;

export const newFileSchema = z.object({
  name: z.string().trim().min(1).max(200),
  type: z.enum(FILE_TYPES),
});
export const fileSchema = z.object({
  id: z.string(),
  name: z.string(),
  type: z.string(),
  size: z.number(),
});
export type StoredFile = z.infer<typeof fileSchema>;
