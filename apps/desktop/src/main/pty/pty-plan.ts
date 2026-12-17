import { randomUUID } from 'node:crypto'
import {
  PTY_PLAN_DIRS,
  PTY_PLAN_FRAME,
  ptyPlanAnswerFrameSchema,
  ptyPlanAskFrameSchema,
  type PtyPlan,
  type PtyPlanAskFrame,
} from '@grover/device-protocol'
import type { PtyFile, PtyFolder } from './pty-folders'

// A launch grant redeemed for its plan. The page hands `spawn` a grant, never argv: the desktop
// asks the API for the plan over its own device socket (`pty.plan {rid, grant}`) and waits for the
// answer with the same `rid`. The socket down, a protocol without `pty.plan`, no answer within
// PLAN_WAIT_MS, a refusal, or an answer that is not a well-formed plan: the grant is refused and
// nothing spawns. The plan is built with placeholder folders (`PTY_PLAN_DIRS`), replaced here
// with the PTY's real ones.

/** How long an answer may take. */
export const PLAN_WAIT_MS = 10_000

/** The device socket, as the redeemer uses it. */
export interface PlanChannel {
  /** The socket is open and the negotiated protocol has `pty.plan`. */
  ready(): boolean
  /** Sends one frame up; false when it can't go. */
  send(frame: PtyPlanAskFrame): boolean
  /** Hears every `pty.plan` frame the server sends (as read from the socket). */
  onAnswer(fn: (frame: unknown) => void): () => void
  /** Hears the socket close: no answer can come on it any more. */
  onDown?(fn: () => void): () => void
}

export type Redeemed = { readonly ok: true; readonly plan: PtyPlan } | { readonly ok: false }

export interface PlanRedeemerOptions {
  /** The device's channel, or null where this computer has none (yet). */
  readonly channel: () => PlanChannel | null
  readonly waitMs?: number
  readonly uuid?: () => string
}

const REFUSED: Redeemed = { ok: false }

export function createPlanRedeemer(o: PlanRedeemerOptions): (grant: string) => Promise<Redeemed> {
  const waitMs = o.waitMs ?? PLAN_WAIT_MS
  const uuid = o.uuid ?? randomUUID
  return (grant) => {
    let channel: PlanChannel | null
    try {
      channel = o.channel()
    } catch {
      channel = null
    }
    if (!channel || !channel.ready()) return Promise.resolve(REFUSED)
    const ask = ptyPlanAskFrameSchema.safeParse({ type: PTY_PLAN_FRAME, rid: uuid(), grant })
    if (!ask.success) return Promise.resolve(REFUSED)
    const rid = ask.data.rid
    const ch = channel
    return new Promise<Redeemed>((resolve) => {
      let settled = false
      let off: () => void = () => undefined
      let offDown: () => void = () => undefined
      const settle = (r: Redeemed): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        off()
        offDown()
        resolve(r)
      }
      const timer = setTimeout(() => settle(REFUSED), waitMs)
      timer.unref?.()
      off = ch.onAnswer((raw) => {
        const head = raw as { rid?: unknown } | null
        if (!head || typeof head !== 'object' || head.rid !== rid) return
        const answer = ptyPlanAnswerFrameSchema.safeParse(raw)
        settle(answer.success && answer.data.plan ? { ok: true, plan: answer.data.plan } : REFUSED)
      })
      // The socket closing ends the wait at once: the answer would come on a socket that's gone.
      offDown = ch.onDown?.(() => settle(REFUSED)) ?? offDown
      if (!ch.send(ask.data)) settle(REFUSED)
    })
  }
}

/** `text` with the plan's placeholder folders replaced by the PTY's real ones. */
export function placeFolders(text: string, folder: PtyFolder): string {
  return text
    .split(PTY_PLAN_DIRS.workspace)
    .join(folder.workspace)
    .split(PTY_PLAN_DIRS.config)
    .join(folder.config)
}

/** What a plan becomes once its folders are real. */
export interface PlacedPlan {
  readonly args: readonly string[]
  readonly env: Readonly<Record<string, string>>
  readonly inherit: readonly string[]
  readonly files: readonly PtyFile[]
  /** Each signal's file, inside the config folder. */
  readonly signals: readonly { readonly name: string; readonly file: string }[]
}

/**
 * The plan with its folders placed; null when a signal's file would leave the config folder (the
 * files' paths are checked when they are written).
 */
export function placePlan(
  plan: PtyPlan,
  folder: PtyFolder,
  inside: (root: 'workspace' | 'config', path: string) => string | null,
): PlacedPlan | null {
  const signals: { name: string; file: string }[] = []
  for (const s of plan.signals) {
    const file = inside('config', s.file)
    if (!file) return null
    signals.push({ name: s.name, file })
  }
  return {
    args: plan.argv.map((a) => placeFolders(a, folder)),
    env: Object.fromEntries(Object.entries(plan.env).map(([k, v]) => [k, placeFolders(v, folder)])),
    inherit: [...plan.inherit],
    files: plan.files.map((f) => ({
      root: f.root,
      path: f.path,
      text: placeFolders(f.text, folder),
      ...(f.mode === undefined ? {} : { mode: f.mode }),
    })),
    signals,
  }
}
