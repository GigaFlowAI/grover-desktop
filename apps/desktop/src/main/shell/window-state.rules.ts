import { z } from 'zod'

// size and position of the window, kept in the user-data
// folder. Nothing about Grover's data is stored here.

export const WINDOW_STATE_FILE = 'window-state.json'
export const DEFAULT_SIZE = { width: 1280, height: 860 } as const

export const windowStateSchema = z.strictObject({
  x: z.number().int().exactOptional(),
  y: z.number().int().exactOptional(),
  width: z.number().int().min(400).max(10_000),
  height: z.number().int().min(300).max(10_000),
  maximized: z.boolean(),
})
export type WindowState = z.infer<typeof windowStateSchema>

export interface Area {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

/** A saved file that is missing, unreadable or malformed is no state. */
export function parseWindowState(text: string): WindowState | null {
  try {
    const parsed = windowStateSchema.safeParse(JSON.parse(text))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

/** A window saved on a monitor that is gone returns without a position (the OS centres it). */
export function fitToDisplays(state: WindowState, workAreas: readonly Area[]): WindowState {
  if (state.x === undefined || state.y === undefined) return state
  const { x, y } = state
  const onScreen = workAreas.some(
    (a) =>
      x < a.x + a.width &&
      y < a.y + a.height &&
      x + state.width > a.x + 40 &&
      y + state.height > a.y + 40,
  )
  if (onScreen) return state
  return { width: state.width, height: state.height, maximized: state.maximized }
}

export const initialState = (saved: WindowState | null, workAreas: readonly Area[]): WindowState =>
  saved ? fitToDisplays(saved, workAreas) : { ...DEFAULT_SIZE, maximized: false }
