/** Megabytes and processors. */
export type Machine = { memoryMb: number; freeMb: number; cpus: number };
/** The most that one local run takes at a time. */
export type Need = { memoryMb: number; cpus: number };

/** How many local runs fit in this computer at once. One always may try, as it did before. */
export const capacityOf = (machine: Pick<Machine, "memoryMb" | "cpus">, need: Need): number =>
  Math.max(
    1,
    Math.min(Math.floor(machine.memoryMb / need.memoryMb), Math.floor(machine.cpus / need.cpus)),
  );

type Waits = { repo: string; run: number };

/**
 * The order in which work starts: one run of each repo in turn, its oldest first. The repo whose last
 * start is the longest ago begins. So one that adds more and more work does not keep others waiting.
 */
export function inTurn<T extends Waits>(waiting: T[], starts: { repo: string; at: number }[]): T[] {
  const last = new Map<string, number>();
  for (const { repo, at } of starts) {
    const key = repo.toLowerCase();
    last.set(key, Math.max(at, last.get(key) ?? 0));
  }
  const repos = Map.groupBy(waiting, ({ repo }) => repo.toLowerCase());
  const turns = [...repos].flatMap(([key, runs]) =>
    runs
      .sort((a, b) => a.run - b.run)
      .map((one, turn) => ({ one, turn, last: last.get(key) ?? 0 })),
  );
  return turns
    .sort((a, b) => a.turn - b.turn || a.last - b.last || a.one.run - b.one.run)
    .map(({ one }) => one);
}
