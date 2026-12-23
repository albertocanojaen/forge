/** Small choices of a person, kept in this browser. It can refuse, and then they last until a reload. */
export function remembered(name: string): string | undefined {
  try {
    return localStorage.getItem(`forge.${name}`) ?? undefined;
  } catch {
    return undefined;
  }
}

export function remember(name: string, value: string): void {
  try {
    localStorage.setItem(`forge.${name}`, value);
  } catch {
    // Nothing depends on it.
  }
}
