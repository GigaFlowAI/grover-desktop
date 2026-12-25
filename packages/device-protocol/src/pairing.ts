import { z } from 'zod'
import { deviceNameSchema, PLATFORMS, SEMVER, VENDOR_KEY } from './os'

// pairing a person's own device. The person's Connect card
// shows a code (and a `grover://pair` link); the device redeems it once with its PKCE verifier at
// `POST /local/pair` for an access token and a rotating refresh token (`POST /local/token`).
// Never a token in a list or a log: the two answers below are the only places one is returned.

/** An unambiguous alphabet: no 0/O, 1/I/L. */
export const PAIR_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'
export const PAIR_CODE_LENGTH = 8
const CODE_SHAPE = z
  .string()
  .length(PAIR_CODE_LENGTH)
  .regex(new RegExp(`^[${PAIR_CODE_ALPHABET}]+$`))
/** The code as people type it (any case, spaces or dashes) is read as the code it is. */
export const pairCodeSchema = z
  .string()
  .max(40)
  .transform((s) => s.toUpperCase().replace(/[\s-]/g, ''))
  .pipe(CODE_SHAPE)

/** PKCE S256's verifier (RFC 7636): 43–128 characters. */
export const codeVerifierSchema = z
  .string()
  .min(43)
  .max(128)
  .regex(/^[A-Za-z0-9\-._~]+$/)

/** What a device says of itself when it pairs (shown to the person; decides nothing). */
export const deviceInfoSchema = z.strictObject({
  name: deviceNameSchema,
  platform: z.enum(PLATFORMS),
  osVersion: z.string().trim().min(1).max(40),
  helperVersion: z.string().regex(SEMVER),
})
export type DeviceInfo = z.infer<typeof deviceInfoSchema>

/** `POST /local/pair`'s body. */
export const pairRedeemInputSchema = z.strictObject({
  code: pairCodeSchema,
  codeVerifier: codeVerifierSchema,
  device: deviceInfoSchema,
})
export type PairRedeemInput = z.infer<typeof pairRedeemInputSchema>

const tokenAnswer = {
  accessToken: z.string(),
  accessExpiresAt: z.string(),
  refreshToken: z.string(),
}
/** `POST /local/pair`'s answer: the new device and its first tokens. */
export const pairRedeemAnswerSchema = z.strictObject({ deviceId: z.string(), ...tokenAnswer })
export type PairRedeemAnswer = z.infer<typeof pairRedeemAnswerSchema>

/** `POST /local/token`'s body: the refresh token, used once. */
export const deviceRefreshInputSchema = z.strictObject({
  deviceId: z.string().min(1).max(80),
  refreshToken: z.string().min(1).max(200),
})
export type DeviceRefreshInput = z.infer<typeof deviceRefreshInputSchema>
/** `POST /local/token`'s answer: a new access token and the next refresh token. */
export const deviceRefreshAnswerSchema = z.strictObject(tokenAnswer)
export type DeviceRefreshAnswer = z.infer<typeof deviceRefreshAnswerSchema>

// one pairing. The person signs in to the Grover desktop
// app once (the host device); the app then pairs its Messages part (a child device) itself: it
// asks for a code with the host's access token and the part's PKCE challenge, and the part
// previews the code, confirms it and redeems it at `POST /local/pair` with its own verifier.

/** PKCE S256's challenge (RFC 7636): base64url of a SHA-256, 43 characters. */
export const codeChallengeSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/)

/** `POST /local/devices/child-pair`'s body (the host's access token is the proof). */
export const childPairInputSchema = z.strictObject({
  /** The child's vendor key (`imessage`): an entry hosted by the sending device's vendor. */
  vendor: z.string().regex(VENDOR_KEY),
  challenge: codeChallengeSchema,
})
export type ChildPairInput = z.infer<typeof childPairInputSchema>

/** `POST /local/devices/child-pair`'s answer: the one-use code only (no verifier, no link). */
export const childPairAnswerSchema = z.strictObject({
  code: pairCodeSchema,
  expiresAt: z.string(),
})
export type ChildPairAnswer = z.infer<typeof childPairAnswerSchema>

/**
 * `POST /local/devices/child-end`'s body (the host's access token is the proof): the app ends its
 * own part's device when the part can't be asked to forget.
 */
export const childEndInputSchema = z.strictObject({
  vendor: z.string().regex(VENDOR_KEY),
})
export type ChildEndInput = z.infer<typeof childEndInputSchema>

/** `POST /local/devices/child-end`'s answer: this computer holds no live part device now. */
export const childEndAnswerSchema = z.strictObject({ ok: z.literal(true) })
export type ChildEndAnswer = z.infer<typeof childEndAnswerSchema>

/** `POST /local/pair/preview`'s body. */
export const pairPreviewInputSchema = z.strictObject({ code: pairCodeSchema })
export type PairPreviewInput = z.infer<typeof pairPreviewInputSchema>

/** `POST /local/pair/preview`'s answer for a live, unused code: whose it is, names only. */
export const pairPreviewAnswerSchema = z.strictObject({
  firstName: z.string(),
  businessName: z.string(),
})
export type PairPreviewAnswer = z.infer<typeof pairPreviewAnswerSchema>
