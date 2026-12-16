import { FixtureDb, typedstream } from './chat-db-fixtures'

// One invented desk used by the reader, tools and exclusion specs: Ana (iMessage, a phone handle),
// Ben (SMS), a group "Family" with an email handle, and a chat the person excludes.

export const ANA = 'iMessage;-;+15550100'
export const BEN = 'SMS;-;+15550111'
export const FAMILY = 'iMessage;+;chat-family'
export const DENTIST = 'iMessage;-;dentist@example.com'

export function scene(): FixtureDb {
  const f = new FixtureDb()
  f.chat({ guid: ANA, handles: ['+15550100'] })
  f.chat({ guid: BEN, handles: ['+15550111'], service: 'SMS' })
  f.chat({ guid: FAMILY, handles: ['mom@example.com', '+15550122'], group: true, name: 'Family' })
  f.chat({ guid: DENTIST, handles: ['dentist@example.com'] })

  f.message(ANA, {
    guid: 'a1',
    at: '2026-11-28T09:00:00Z',
    text: 'Lunch tomorrow?',
    from: '+15550100',
  })
  f.message(ANA, { guid: 'a2', at: '2026-11-28T09:05:00Z', text: 'Sure, noon', fromMe: true })
  // Newer macOS: no text column, the words are only in attributedBody.
  f.message(ANA, {
    guid: 'a3',
    at: '2026-11-29T10:00:00Z',
    body: typedstream('Running 10 min late'),
    from: '+15550100',
    read: false,
  })
  f.message(ANA, {
    guid: 'a4',
    at: '2026-11-29T10:01:00Z',
    text: 'Love',
    from: '+15550100',
    tapback: 2000,
  })
  f.message(ANA, {
    guid: 'a5',
    at: '2026-11-29T10:02:00Z',
    text: 'at the door',
    from: '+15550100',
    read: false,
    replyTo: 'a3',
  })
  f.message(ANA, {
    guid: 'a6',
    at: '2026-11-29T10:03:00Z',
    text: '￼',
    from: '+15550100',
    read: false,
    attachments: [
      {
        name: 'IMG_0042.heic',
        filename: '/Users/someone/Library/Messages/Attachments/ab/IMG_0042.heic',
        mime: 'image/heic',
        bytes: 2_345_678,
      },
      {
        filename: '~/Library/Messages/Attachments/cd/contract.pdf',
        uti: 'com.adobe.pdf',
        bytes: 88_000,
      },
    ],
  })
  f.message(ANA, {
    guid: 'a7',
    at: '2026-11-29T10:04:00Z',
    body: Buffer.from('unreadable-blob-bytes-here'),
    from: '+15550100',
    read: false,
  })

  f.message(BEN, {
    guid: 'b1',
    at: '2026-11-27T18:00:00Z',
    text: 'Invoice is attached',
    from: '+15550111',
  })

  f.message(FAMILY, {
    guid: 'f1',
    at: '2026-11-29T08:00:00Z',
    text: 'Dinner at mom’s Sunday',
    from: 'mom@example.com',
    read: false,
  })
  f.message(FAMILY, {
    guid: 'f2',
    at: '2026-11-29T08:30:00Z',
    text: 'I can bring dessert',
    from: '+15550122',
    read: false,
  })
  f.message(FAMILY, { guid: 'f3', at: '2026-11-29T08:40:00Z', text: 'Great', fromMe: true })
  f.message(FAMILY, {
    guid: 'f4',
    at: '2026-11-29T08:41:00Z',
    text: 'Renamed the group',
    itemType: 2,
    from: 'mom@example.com',
  })

  f.message(DENTIST, {
    guid: 'l1',
    at: '2026-11-26T12:00:00Z',
    text: 'Your appointment is on Tuesday',
    from: 'dentist@example.com',
  })
  return f
}
