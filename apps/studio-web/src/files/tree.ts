export type Node = { name: string; path: string; inside?: Node[] };

/** Folders first, and then by name, as people know it from their editor. */
export function treeOf(files: string[]): Node[] {
  const top: Node[] = [];
  const folders = new Map<string, Node[]>([["", top]]);
  const folder = (path: string): Node[] => {
    const known = folders.get(path);
    if (known) return known;
    const cut = path.lastIndexOf("/");
    const inside: Node[] = [];
    folders.set(path, inside);
    folder(path.slice(0, Math.max(cut, 0))).push({ name: path.slice(cut + 1), path, inside });
    return inside;
  };
  for (const path of files) {
    const cut = path.lastIndexOf("/");
    folder(path.slice(0, Math.max(cut, 0))).push({ name: path.slice(cut + 1), path });
  }
  const { compare } = new Intl.Collator("en", { numeric: true });
  for (const inside of folders.values()) {
    inside.sort((a, b) => Number(!a.inside) - Number(!b.inside) || compare(a.name, b.name));
  }
  return top;
}

export const parentsOf = (path: string) =>
  path.split("/").flatMap((_, i, names) => (i > 0 ? [names.slice(0, i).join("/")] : []));
