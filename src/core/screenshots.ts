import { z } from "zod";

/** What `verify` says about the screenshots, next to the test results. */
export const SCREENSHOTS_FILE = "screenshots.json";
/** The folder with the copies. Its artifact has the same name. */
export const SCREENSHOTS_FOLDER = "screenshots";

export const SCREENSHOT_LIMITS = {
  fileBytes: 5_000_000,
  totalBytes: 50_000_000,
  files: 50,
  /** Files and folders to look at, so that a full disk of them cannot stop the job. */
  entries: 1_000,
  /** Characters in a path. */
  path: 200,
};

/** Fixed texts for why a file was skipped. */
export const SKIP_REASONS = {
  not_image: "It is not a PNG, JPEG, GIF or WebP image, or its extension does not match.",
  too_large: "It is larger than 5 MB.",
  too_many: "The limit of 50 screenshots or 50 MB in one run was reached.",
  link: "It is a link or behind a link.",
  old: "It was there before the tests ran, and they did not write it again.",
  bad_name: "Its name is too long, starts with a dot or has a character that cannot be uploaded.",
  bad_folder: "The path `app.screenshots` of `forge.yml` is not a folder in the repo.",
  unreadable: "It could not be read.",
} as const;

export type SkipReason = keyof typeof SKIP_REASONS;

export const screenshotsSchema = z.strictObject({
  /** Paths in the artifact. Empty when there are no screenshots. Untrusted text. */
  saved: z.array(z.string().min(1).max(SCREENSHOT_LIMITS.path)).max(SCREENSHOT_LIMITS.files),
  skipped: z
    .array(
      z.strictObject({
        /** The path, cut when it is very long. Untrusted text. */
        file: z.string().min(1).max(SCREENSHOT_LIMITS.path),
        reason: z.enum(Object.keys(SKIP_REASONS) as [SkipReason, ...SkipReason[]]),
      }),
    )
    .max(SCREENSHOT_LIMITS.entries),
  /** False when Forge could not look at all files, so some can be in neither list. */
  complete: z.boolean(),
});

export type Screenshots = z.infer<typeof screenshotsSchema>;
