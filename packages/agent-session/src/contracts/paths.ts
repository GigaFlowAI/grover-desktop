// A path an implementation hands back inside a root it does not own (a workspace, a config dir, a
// box): relative, POSIX, and unable to leave that root.

/** True for `a/b.txt`; false for `/a`, `../a`, `a/../b`, `a//b`, `./a`, `a\b` and the empty path. */
export function isInsideRoot(path: string): boolean {
  if (!path || path.startsWith('/') || path.includes('\\') || path.includes('\0')) return false
  return path.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
}

/** True when `child` is `parent` or under it (absolute POSIX paths, no trailing slash needed). */
export function isUnder(child: string, parent: string): boolean {
  const p = parent.endsWith('/') ? parent : `${parent}/`
  return child === parent || child.startsWith(p)
}
