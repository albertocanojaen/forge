import { BadRequestException } from "@nestjs/common";
import { type ZodType, z } from "zod";

/** Checks what somebody sent. Everything from outside goes through this. */
export function validate<T>(schema: ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  throw new BadRequestException(z.prettifyError(result.error));
}
