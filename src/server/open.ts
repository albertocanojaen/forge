import { spawn } from "node:child_process";

type Machine = { platform: NodeJS.Platform; environment: NodeJS.ProcessEnv };

/** The programs that can open an address in the browser, best first. */
export function openers({ platform, environment }: Machine): [string, ...string[]][] {
  if (platform === "darwin") return [["open"]];
  const windows: [string, ...string[]] = ["rundll32.exe", "url.dll,FileProtocolHandler"];
  if (platform === "win32") return [windows];
  // WSL2 sends 127.0.0.1 of Windows on to Linux. Its PATH can be without the folders of Windows.
  if (environment.WSL_DISTRO_NAME) {
    const [program, ...args] = windows;
    return [windows, [`/mnt/c/Windows/System32/${program}`, ...args], ["xdg-open"]];
  }
  return [["xdg-open"]];
}

/** Gives `false` when no program could be started. */
export async function openInBrowser(url: string, machine: Machine = systemMachine()) {
  for (const [program, ...args] of openers(machine)) {
    const started = await new Promise<boolean>((resolve) => {
      const child = spawn(program, [...args, url], { detached: true, stdio: "ignore" });
      child.once("error", () => resolve(false));
      child.once("spawn", () => {
        child.unref();
        resolve(true);
      });
    });
    if (started) return true;
  }
  return false;
}

const systemMachine = (): Machine => ({
  platform: process.platform,
  environment: process.env,
});
