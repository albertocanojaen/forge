type Known = { open?: string[]; closed?: string[]; merged?: string[]; fork?: string[] };

/** What GitHub says about blockers such as "o/r#4". It does not know the others. For tests. */
export function fakeBlockers(
  variables: Record<string, unknown>,
  { open = [], closed = [], merged = [], fork = [] }: Known,
) {
  const data: Record<string, unknown> = {};
  for (let i = 0; `o${i}` in variables; i += 1) {
    const key = `${variables[`o${i}`]}/${variables[`n${i}`]}#${variables[`i${i}`]}`;
    const known = [open, closed, merged, fork].some((list) => list.includes(key));
    const nodes = [
      ...(merged.includes(key) ? [{ isCrossRepository: false }] : []),
      ...(fork.includes(key) ? [{ isCrossRepository: true }] : []),
    ];
    data[`b${i}`] = { issue: known ? { closed: closed.includes(key) } : null, pulls: { nodes } };
  }
  return { data };
}
