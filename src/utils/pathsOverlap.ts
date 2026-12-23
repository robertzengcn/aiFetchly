import path from "node:path";

function contains(parent: string, child: string): boolean {
  const relative = path.relative(parent, child);
  return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

export function pathsOverlap(left: string, right: string): boolean {
  return contains(left, right) || contains(right, left);
}

/** Resolve through aliases, including an existing ancestor of a missing path. */
export function resolveExistingPath(
  target: string,
  realpath: (path: string) => string
): string {
  let current = path.resolve(target);
  const missing: string[] = [];
  for (;;) {
    try {
      return path.join(realpath(current), ...missing.reverse());
    } catch (error) {
      const parent = path.dirname(current);
      if ((error as NodeJS.ErrnoException).code !== "ENOENT" || parent === current) {
        throw error;
      }
      missing.push(path.basename(current));
      current = parent;
    }
  }
}
