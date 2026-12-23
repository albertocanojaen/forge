import { plain, type Run } from "./run.js";

/** `sleep` adds its numbers up, so the second one only makes this process easy to find. */
const KEEP_AWAKE = "sleep infinity 4680";

export type WindowsTask = { name: string; program: string; args: string };

/**
 * WSL stops a distro without open terminals, also when systemd runs services in it. One program
 * that Windows started and that never ends keeps it alive.
 */
export function keepAwakeTask(distro: string, user: string): WindowsTask {
  // Both names are checked by `isSafeName`. Without conhost, an empty window would stay open.
  return {
    name: `Forge (${distro})`,
    program: "conhost.exe",
    args: `--headless wsl.exe --distribution ${distro} --user ${user} --exec ${KEEP_AWAKE}`,
  };
}

/** Nothing that a command line of Windows or PowerShell could read in another way. */
export const isSafeName = (name: string) => /^[\w][\w.-]{0,99}$/.test(name);

const literal = (text: string) => `'${text.replaceAll("'", "''")}'`;

export function registerScript({ name, program, args }: WindowsTask): string {
  return `$ErrorActionPreference = 'Stop'
$me = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$action = New-ScheduledTaskAction -Execute ${literal(program)} -Argument ${literal(args)}
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $me
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew
Register-ScheduledTask -TaskName ${literal(name)} -Description 'Keeps WSL open for Forge. Made by forge daemon install.' -Action $action -Trigger $trigger -Settings $settings -Force | Out-Null
Start-ScheduledTask -TaskName ${literal(name)}`;
}

export function unregisterScript({ name }: WindowsTask): string {
  return `$ErrorActionPreference = 'Stop'
$task = Get-ScheduledTask | Where-Object TaskName -eq ${literal(name)}
if ($task) { $task | Unregister-ScheduledTask -Confirm:$false; 'removed' }`;
}

/** Windows does not end what a task started when the task is removed. */
export const endKeepAwake = (run: Run, user: string) =>
  run("pkill", ["--uid", user, "--full", "--exact", KEEP_AWAKE]);

export const existsScript = ({ name }: WindowsTask) =>
  `if (Get-ScheduledTask | Where-Object TaskName -eq ${literal(name)}) { 'yes' } else { 'no' }`;

/** Gives the output, or the reason when Windows did not do it. */
export async function powershell(run: Run, script: string) {
  // Without a progress bar, which PowerShell writes to the errors, and with every letter right.
  const source = `[Console]::OutputEncoding = [Text.Encoding]::UTF8\n$ProgressPreference = 'SilentlyContinue'\n${script}`;
  const encoded = Buffer.from(source, "utf16le").toString("base64");
  const args = ["-NoProfile", "-NonInteractive", "-EncodedCommand", encoded];
  // Its folder can be missing in PATH.
  const folder = "/mnt/c/Windows/System32/WindowsPowerShell/v1.0/";
  for (const program of ["powershell.exe", `${folder}powershell.exe`]) {
    const { code, stdout, stderr } = await run(program, args);
    if (code === 0) return { output: plain(stdout) };
    if (code !== undefined) {
      // As XML, because the command is encoded. The lines after the first say where in the script.
      const line = /<S S="Error">(.*?)(?:_x000D__x000A_)?<\/S>/.exec(stderr)?.[1];
      const reason = plain(line ?? stderr);
      return { problem: reason.slice(0, 300) || `PowerShell ended with code ${code}` };
    }
  }
  return { problem: "powershell.exe cannot be started from WSL" };
}
