import { endianness } from "node:os";

/** Numbers of the Linux kernel for each kind of processor. */
const KERNEL = {
  x64: { arch: 0xc000003e, socket: 41, socketpair: 53, keys: [248, 249, 250] },
  arm64: { arch: 0xc00000b7, socket: 198, socketpair: 199, keys: [217, 218, 219] },
} as const;
/** It can open a connection without the call that is checked here. The same number everywhere. */
const IO_URING = [425, 426, 427];
/** Local, IPv4, IPv6 and the questions about interfaces. */
const FAMILIES = [1, 2, 10, 16];

const LOAD = 0x20;
const EQUAL = 0x15;
const AT_LEAST = 0x35;
const RETURN = 0x06;
const ALLOW = 0x7fff0000;
const KILL = 0x80000000;
const refuse = (errno: number) => 0x00050000 | errno;
const NO_SUCH_CALL = refuse(38);
const NO_SUCH_FAMILY = refuse(97);

/**
 * A filter for the calls of a worker to the kernel. Without a network, a program in WSL2 can still
 * reach Windows with a "vsock", because that belongs to no network. So a worker can open only the
 * kinds of sockets that its own, empty network limits.
 */
export function callFilter(cpu: NodeJS.Architecture = process.arch): Buffer {
  const kernel = cpu === "x64" || cpu === "arm64" ? KERNEL[cpu] : undefined;
  if (!kernel || endianness() !== "LE") throw new Error(`No filter for a "${cpu}" processor.`);
  type Step = [code: number, value: number, yes?: number, no?: number];
  const steps: Step[] = [
    [LOAD, 4],
    [EQUAL, kernel.arch, 1, 0],
    [RETURN, KILL],
    [LOAD, 0],
    // On x64, the same calls with other numbers.
    [AT_LEAST, 0x40000000, 0, 1],
    [RETURN, NO_SUCH_CALL],
    ...[...IO_URING, ...kernel.keys].flatMap((call): Step[] => [
      [EQUAL, call, 0, 1],
      [RETURN, NO_SUCH_CALL],
    ]),
    [EQUAL, kernel.socket, 2, 0],
    [EQUAL, kernel.socketpair, 1, 0],
    [RETURN, ALLOW],
    // The first argument is the family.
    [LOAD, 16],
    ...FAMILIES.flatMap((family): Step[] => [
      [EQUAL, family, 0, 1],
      [RETURN, ALLOW],
    ]),
    [RETURN, NO_SUCH_FAMILY],
  ];
  const program = Buffer.alloc(steps.length * 8);
  for (const [i, [code, value, yes = 0, no = 0]] of steps.entries()) {
    program.writeUInt16LE(code, i * 8);
    program.writeUInt8(yes, i * 8 + 2);
    program.writeUInt8(no, i * 8 + 3);
    program.writeUInt32LE(value >>> 0, i * 8 + 4);
  }
  return program;
}
