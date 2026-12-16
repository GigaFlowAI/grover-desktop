/** Every member an object answers to, its own and its classes', except `Object`'s. */
export function memberNames(o: object): string[] {
  const out = new Set<string>()
  for (
    let p: object | null = o;
    p && p !== Object.prototype;
    p = Object.getPrototypeOf(p) as object | null
  )
    for (const k of Object.getOwnPropertyNames(p)) if (k !== 'constructor') out.add(k)
  return [...out].sort()
}
