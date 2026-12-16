import { z } from 'zod'

// a link a device's tool answer carries (a page it read, a conversation). An https URL or
// an app path; Grover decides who sees it.
export const toolLinkSchema = z.object({
  label: z.string().trim().min(1).max(120),
  href: z
    .string()
    .trim()
    .max(500)
    .refine(
      (v) => /^https:\/\/[^\s/]+\S*$/.test(v) || /^\/(?!\/)\S*$/.test(v),
      'https or app path',
    ),
  id: z.string().trim().min(1).max(200).exactOptional(),
})
export type ToolLink = z.infer<typeof toolLinkSchema>
