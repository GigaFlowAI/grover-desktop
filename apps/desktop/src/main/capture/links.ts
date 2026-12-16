import { toolLinkSchema, type ToolLink } from '../../contracts/device'

// an act's `links` hold the after URL, and the before URL if it
// changed. A label is the page's title (or its host when it has none). Only a link the shared
// `ToolLinks` shape accepts (https, or an app path) is kept.

const MAX_LINKS = 12

function labelOf(title: string, url: string): string {
  const t = title.trim()
  if (t) return t.slice(0, 120)
  try {
    return new URL(url).host.slice(0, 120)
  } catch {
    return url.slice(0, 120)
  }
}

export interface Place {
  readonly url: string
  readonly title: string
}

/** The after link, then the before link when its URL differs; invalid hrefs are dropped. */
export function linksFor(before: Place | undefined, after: Place | undefined): ToolLink[] {
  const wanted: Place[] = []
  if (after) wanted.push(after)
  if (before && (!after || before.url !== after.url)) wanted.push(before)
  const out: ToolLink[] = []
  for (const p of wanted) {
    const link = toolLinkSchema.safeParse({ label: labelOf(p.title, p.url), href: p.url })
    if (link.success && !out.some((l) => l.href === link.data.href)) out.push(link.data)
  }
  return out.slice(0, MAX_LINKS)
}
