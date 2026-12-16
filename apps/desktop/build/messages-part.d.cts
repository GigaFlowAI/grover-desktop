// Types for build/messages-part.cjs, so a spec can import its pure parts.
import type { Flavour } from './flavour.cjs'

export interface PartContext {
  readonly flavour: Flavour
  readonly origin: string
  readonly app: string
  readonly repo: string
  readonly desktop: string
  readonly run: (cmd: string, args: readonly string[], opts?: object) => string
  /** The SHA-1 of the certificate the app is signed with; null when it is signed ad hoc. */
  readonly certHash: string | null
  /** a release app packaged for the command-line installer (the part built unpinned). */
  readonly packaging?: boolean
}

export const PART_IN_APP: readonly string[]
export function partPath(app: string): string
export function builtPart(desktop: string): string
export function builtReleasePart(desktop: string): string
export function builtListenerCheck(desktop: string): string
export function listenerCheckPath(app: string): string
export function listenerSignStep(app: string, identity: string): string[]
export function partBuildArgs(
  flavour: Flavour,
  origin: string,
  packaging?: boolean,
): string[] | null
export function partSignSteps(part: string, identity: string, buildDir: string): string[][]
export function partProblem(flavour: Flavour, bundleId: string): string | null
export function partSigningProblem(certHash: string | null | undefined): string | null
export function pinCertStep(part: string, certHash: string): string[]
export function buildMessagesPart(ctx: PartContext): Promise<boolean>
export function signMessagesPart(ctx: PartContext, identity: string): Promise<void>
