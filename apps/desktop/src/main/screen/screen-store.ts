import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { z } from 'zod'
import type { ScreenAskedStore } from './screen-share'

// the desktop's own `screenAsked` mark, in the app's folder. macOS's preflight is a yes or
// no cached for the process, so whether its prompt was ever shown is kept here: without the mark a
// no is `not-asked`, with it `denied`. Nothing else is stored (on/off is never kept).

/** The mark's file in the app's folder. */
export const SCREEN_FILE = 'screen.json'

const storedSchema = z.strictObject({ v: z.literal(1), asked: z.literal(true) })

export function fileScreenStore(file: string): ScreenAskedStore {
  let cached: boolean | null = null
  return {
    read() {
      if (cached !== null) return cached
      try {
        cached = storedSchema.safeParse(JSON.parse(readFileSync(file, 'utf8'))).success
      } catch {
        cached = false
      }
      return cached
    },
    mark() {
      cached = true
      try {
        mkdirSync(dirname(file), { recursive: true })
        const next = `${file}.next`
        rmSync(next, { force: true })
        writeFileSync(next, JSON.stringify({ v: 1, asked: true }), { mode: 0o600 })
        renameSync(next, file)
      } catch {
        // a mark that can't be saved holds for this process; the next launch asks as not asked
      }
    },
  }
}

/** Memory only, for specs. */
export function memoryScreenStore(asked = false): ScreenAskedStore & { marks: number } {
  const s = {
    marks: 0,
    read: () => asked,
    mark() {
      asked = true
      s.marks++
    },
  }
  return s
}
