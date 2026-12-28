export const NPM_NAME = "@albertocanojaen/forge";
const VERSION = /^(\d{1,6})\.(\d{1,6})\.(\d{1,6})(?:-([a-z]{1,20})\.(\d{1,6}))?$/;

/** Only the kind of versions that Forge has, such as "0.1.0" and "0.1.0-beta.4". */
export const isVersion = (text: string): boolean => VERSION.test(text);

/** Below 0 when `a` is older than `b`. A version with a word, such as "beta", is before its release. */
export function compareVersions(a: string, b: string): number {
  const [one, two] = [VERSION.exec(a), VERSION.exec(b)];
  if (!one || !two) throw new Error("This is no version of Forge.");
  for (const part of [1, 2, 3]) {
    if (one[part] !== two[part]) return Number(one[part]) - Number(two[part]);
  }
  const [word = "~", other = "~"] = [one[4], two[4]];
  if (word !== other) return word < other ? -1 : 1;
  return Number(one[5] ?? 0) - Number(two[5] ?? 0);
}

/** The newest version for a person who has `current`. Who has a release never gets a beta. */
export function newestFor(current: string, tags: Record<string, string>): string | undefined {
  const names = current.includes("-") ? ["latest", "beta"] : ["latest"];
  return names
    .flatMap((name) => tags[name] ?? [])
    .filter((version) => isVersion(version) && compareVersions(version, current) > 0)
    .sort(compareVersions)
    .at(-1);
}

export const notesUrl = (version: string) =>
  `https://github.com/albertocanojaen/forge/releases/tag/v${version}`;

export type ServiceVersion = {
  running: boolean;
  /** `undefined` when it does not say it, so it is from before beta 5. */
  version: string | undefined;
  /** It runs, and not with the installed files. */
  isOld: boolean;
};

export type VersionState = {
  /** Of the process that answers. After an update it is older than the installed one. */
  own: string;
  installed: string;
  service: ServiceVersion;
  /** Only when there is a newer one. */
  newest?: string;
  notes?: string;
  /** Why Forge cannot look or update now. */
  problem?: string;
};

export type Updater = {
  installed(): string;
  newest(): Promise<string | undefined>;
  look(): Promise<VersionState>;
  serviceVersion(): Promise<ServiceVersion>;
  /** Throws when npm did not install this Forge. */
  requireNpm(): Promise<void>;
  /** Throws while a local run works or waits. */
  requireQuiet(): void;
  /** Lets the service go on with the installed files. */
  restart(): Promise<ServiceVersion>;
  /** Installs a version, and lets a service that runs go on with it. */
  update(version: string): Promise<ServiceVersion>;
};
