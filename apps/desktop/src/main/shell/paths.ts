import { join } from 'node:path'

// Where the bundle keeps what the shell loads: `dist/main.js` and `dist/preload.js` beside
// `static/` one level up.
export const staticPath = (name: string): string => join(__dirname, '..', 'static', name)
export const preloadPath = (): string => join(__dirname, 'preload.js')
/** the canvas tab's own, narrower preload (`src/preload/canvas.ts`). */
export const canvasPreloadPath = (): string => join(__dirname, 'canvas-preload.js')
