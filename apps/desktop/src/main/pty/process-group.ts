// A PTY's process group. node-pty starts each agent as a session and process-group leader
// (setsid), so signalling the negated pid reaches everything the agent started, a child that
// ignores SIGHUP included. Kept apart from node-pty, so main can signal a group without loading it
// (only the PTY's own process does).

/** How long the agent's process group has after SIGTERM before SIGKILL. */
export const PTY_KILL_GRACE_MS = 2_000

/** Signals a whole process group; a group already gone is no error. */
export function signalGroup(pid: number, signal: NodeJS.Signals): void {
  // -1 would be every process this user may signal: only a real group leader's pid is signalled.
  if (!Number.isInteger(pid) || pid <= 1) return
  try {
    process.kill(-pid, signal)
  } catch {
    // ESRCH: nothing left in the group
  }
}

/** Whether any process of the group is still there. */
export function groupAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 1) return false
  try {
    process.kill(-pid, 0)
    return true
  } catch {
    return false
  }
}

/**
 * Ends a group: SIGKILL at once when `now`; otherwise SIGTERM, then SIGKILL after the grace if
 * anything of it is still there (a job that ignores SIGTERM). The wait holds nothing open.
 */
export function killGroup(pid: number, now = false): void {
  if (now) return signalGroup(pid, 'SIGKILL')
  signalGroup(pid, 'SIGTERM')
  setTimeout(() => {
    if (groupAlive(pid)) signalGroup(pid, 'SIGKILL')
  }, PTY_KILL_GRACE_MS).unref()
}
