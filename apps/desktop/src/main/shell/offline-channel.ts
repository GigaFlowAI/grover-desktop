import { z } from 'zod'
import { channelName, type ChannelSchema } from '../../contracts/ipc'

// the one channel the local offline page has, "Try
// again". It is not part of the bridge: only the offline page of the main view may call it.

export const OFFLINE_RETRY = channelName('offline', 'retry', 1)
export const offlineRetrySchema: ChannelSchema<undefined, null> = {
  args: z.undefined(),
  answer: z.null(),
}
export const OFFLINE_PAGE = 'offline.html'
export const UPDATE_PAGE = 'update.html'
