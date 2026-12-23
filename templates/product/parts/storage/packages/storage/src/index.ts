import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { AwsClient } from "aws4fetch";
import { z } from "zod";

/** Keeps files by a key that this app made, never by a name from a user. */
export type Storage = {
  put: (key: string, content: Uint8Array) => Promise<void>;
  get: (key: string) => Promise<Uint8Array | undefined>;
  remove: (key: string) => Promise<void>;
};

const checked = (key: string) => {
  if (!/^[a-z0-9-]+(\/[a-z0-9-]+)*$/.test(key)) throw new Error("Wrong key for a file.");
  return key;
};

/** For your own computer, tests, and one small server. */
export function folderStorage(folder: string): Storage {
  const root = resolve(folder);
  const pathOf = (key: string) => join(root, checked(key));
  return {
    put: async (key, content) => {
      const path = pathOf(key);
      await mkdir(join(path, ".."), { recursive: true });
      await writeFile(path, content);
    },
    get: async (key) => {
      try {
        return await readFile(pathOf(key));
      } catch (error) {
        if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
        throw error;
      }
    },
    remove: (key) => rm(pathOf(key), { force: true }),
  };
}

const s3Schema = z.object({
  S3_ENDPOINT: z.url({ protocol: /^https?$/ }),
  S3_REGION: z.string().min(1).default("auto"),
  S3_ACCESS_KEY_ID: z.string().min(1),
  S3_SECRET_ACCESS_KEY: z.string().min(1),
  S3_BUCKET: z.string().min(1),
});

/** For any service that speaks S3, such as AWS, Cloudflare R2 or MinIO. */
export function s3Storage(options: z.infer<typeof s3Schema>, send = fetch): Storage {
  const client = new AwsClient({
    accessKeyId: options.S3_ACCESS_KEY_ID,
    secretAccessKey: options.S3_SECRET_ACCESS_KEY,
    region: options.S3_REGION,
    service: "s3",
  });
  const call = async (method: string, key: string, body?: Uint8Array) => {
    const url = `${options.S3_ENDPOINT.replace(/\/$/, "")}/${options.S3_BUCKET}/${checked(key)}`;
    const request = await client.sign(url, { method, ...(body && { body: new Uint8Array(body) }) });
    const response = await send(request);
    if (!response.ok && response.status !== 404) {
      throw new Error(`The storage answered ${response.status} to ${method}.`);
    }
    return response;
  };
  return {
    put: async (key, content) => {
      const { status } = await call("PUT", key, content);
      if (status === 404) throw new Error(`There is no bucket ${options.S3_BUCKET}.`);
    },
    get: async (key) => {
      const response = await call("GET", key);
      return response.ok ? new Uint8Array(await response.arrayBuffer()) : undefined;
    },
    remove: async (key) => void (await call("DELETE", key)),
  };
}

/** S3 when `S3_BUCKET` is there, and else the folder `FILES_FOLDER`. */
export function openStorage(environment: Record<string, string | undefined>): Storage {
  // Compose gives an empty text for a value that is not there.
  const given = Object.fromEntries(Object.entries(environment).filter(([, value]) => value));
  if (!given.S3_BUCKET) return folderStorage(given.FILES_FOLDER ?? "../../.files");
  const result = s3Schema.safeParse(given);
  if (result.success) return s3Storage(result.data);
  throw new Error(`The settings of S3 are not complete.\n${z.prettifyError(result.error)}`);
}
