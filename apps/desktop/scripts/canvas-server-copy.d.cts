// Types for scripts/canvas-server-copy.cjs, so a spec can import them.
/** where the canvas server's files come from (the box template). */
export const CANVAS_SERVER_SOURCE: string
/** the canvas server's files copied beside the bundle. */
export const CANVAS_SERVER_FILES: readonly string[]
/** their folder in the output (`dist/canvas-server/`). */
export const CANVAS_SERVER_DIR: string
/** copies them into `<outdir>/canvas-server/`; returns the copies' paths. */
export function copyCanvasServer(outdir: string): string[]
