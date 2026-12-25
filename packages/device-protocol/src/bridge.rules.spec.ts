import { CAPABILITIES } from './capabilities'
import {
  DRAG_TILE_LABEL,
  PERMISSION_PANES,
  SETUP_DONE_WORDS,
  SETUP_HINTS,
  SETUP_PANES,
  SETUP_POLL_MS,
  STEP_WORDS,
  STILL_WAITING_HINT_MS,
  TEXTS_PERMISSIONS,
  pairLinkHostOk,
  permissionsOf,
  setupHints,
  setupResultSchema,
  setupStatusSchema,
  textsSetupStatusSchema,
  textsSteps,
  type TextsSetupStatus,
} from './bridge'

// the `setup@1` contract.
const texts = (over: Partial<TextsSetupStatus> = {}): TextsSetupStatus => ({
  state: 'on',
  paused: false,
  permissions: { full_disk_access: 'missing', automation_messages: 'unknown' },
  background: 'allowed',
  extraGrant: false,
  ...over,
})

describe('the setup@1 shapes', () => {
  it('status is paired, an optional device name and optional texts', () => {
    expect(Object.keys(setupStatusSchema.shape).sort()).toEqual(['deviceName', 'paired', 'texts'])
    expect(Object.keys(textsSetupStatusSchema.shape).sort()).toEqual(
      ['background', 'extraGrant', 'paused', 'permissions', 'problem', 'state'].sort(),
    )
    expect(
      setupStatusSchema.safeParse({ paired: true, deviceName: 'Mac', texts: texts() }).success,
    ).toBe(true)
    expect(setupStatusSchema.safeParse({ paired: false }).success).toBe(true)
  })

  it('openSettings takes only the fixed panes; each maps a catalog permission or Login Items', () => {
    expect([...SETUP_PANES]).toEqual([
      'full_disk_access',
      'automation',
      'login_items',
      'screen_recording',
    ])
    for (const p of TEXTS_PERMISSIONS) expect(SETUP_PANES).toContain(PERMISSION_PANES[p])
  })

  it('a result is ok, or not ok with a reason; never an object with a code key', () => {
    expect(setupResultSchema.safeParse({ ok: true }).success).toBe(true)
    expect(setupResultSchema.safeParse({ ok: false, why: 'wrong_host' }).success).toBe(true)
    expect(setupResultSchema.safeParse({ ok: false, code: 'origin' }).success).toBe(false)
  })
})

describe('status carries no content and is polled at most every 2 s', () => {
  it('a message, chat name, handle or token is refused, at either level', () => {
    for (const extra of [
      { message: 'hi' },
      { chatName: 'Mom' },
      { handle: '+15551234567' },
      { token: 'secret' },
    ]) {
      expect(setupStatusSchema.safeParse({ paired: true, ...extra }).success).toBe(false)
      expect(textsSetupStatusSchema.safeParse({ ...texts(), ...extra }).success).toBe(false)
    }
    expect(
      textsSetupStatusSchema.safeParse({
        ...texts(),
        permissions: {
          full_disk_access: 'granted',
          automation_messages: 'granted',
          contacts: 'granted',
        },
      }).success,
    ).toBe(false)
  })

  it('the poll interval is 2 s', () => {
    expect(SETUP_POLL_MS).toBe(2_000)
  })
})

describe('a pair link is taken only for the build host', () => {
  const link = (host: string) =>
    `grover://pair?code=ABCDEFGH&host=${host}&verifier=${'v'.repeat(43)}`
  it('the build host passes; another, none, or another scheme does not', () => {
    expect(pairLinkHostOk(link('app.trygrover.ai'), 'app.trygrover.ai')).toBe(true)
    expect(pairLinkHostOk(link('APP.trygrover.ai'), 'app.trygrover.ai')).toBe(true)
    expect(pairLinkHostOk(link('evil.example'), 'app.trygrover.ai')).toBe(false)
    expect(pairLinkHostOk(link('app.trygrover.ai.evil.example'), 'app.trygrover.ai')).toBe(false)
    expect(pairLinkHostOk('grover://pair?code=ABCDEFGH', 'app.trygrover.ai')).toBe(false)
    expect(pairLinkHostOk('https://pair?host=app.trygrover.ai', 'app.trygrover.ai')).toBe(false)
    expect(pairLinkHostOk('grover://open?host=app.trygrover.ai', 'app.trygrover.ai')).toBe(false)
    expect(pairLinkHostOk('not a link', 'app.trygrover.ai')).toBe(false)
  })
})

describe('the texts steps come from the catalog', () => {
  it('one step per permission the texts capabilities need, in catalog order', () => {
    expect(TEXTS_PERMISSIONS).toEqual(['full_disk_access', 'automation_messages'])
    expect(permissionsOf(['browser.tabs'])).toEqual([])
    expect(permissionsOf(['texts.send', 'texts.read'])).toEqual([
      ...CAPABILITIES['texts.send'].permissions,
      ...CAPABILITIES['texts.read'].permissions,
    ])
    expect(textsSteps(texts()).steps.map((s) => s.id)).toEqual([
      'full_disk_access',
      'automation_messages',
    ])
  })

  it('resumes at the first missing step; unknown is not granted', () => {
    expect(textsSteps(texts()).next).toBe('full_disk_access')
    const fda = texts({
      permissions: { full_disk_access: 'granted', automation_messages: 'unknown' },
    })
    expect(textsSteps(fda).next).toBe('automation_messages')
    const both = texts({
      permissions: { full_disk_access: 'granted', automation_messages: 'granted' },
    })
    expect(textsSteps(both).next).toBeNull()
  })

  it('Allow in the background is a step only when macOS asks for it', () => {
    const ready = { full_disk_access: 'granted', automation_messages: 'granted' } as const
    expect(textsSteps(texts({ permissions: ready, background: 'unknown' })).next).toBeNull()
    expect(textsSteps(texts({ permissions: ready, background: 'needs_approval' }))).toEqual({
      steps: [
        { id: 'full_disk_access', pane: 'full_disk_access', done: true },
        { id: 'automation_messages', pane: 'automation', done: true },
        { id: 'login_items', pane: 'login_items', done: false },
      ],
      next: 'login_items',
    })
  })
})

describe('the Full Disk Access step, for the main Grover app', () => {
  it('the still-waiting hint appears 60 s after Open System Settings, only while access is missing', () => {
    expect(STILL_WAITING_HINT_MS).toBe(60_000)
    expect(setupHints(texts(), null)).toEqual([])
    expect(setupHints(texts(), 59_999)).toEqual([])
    expect(setupHints(texts(), 60_000)).toEqual([SETUP_HINTS.stillWaiting])
    expect(SETUP_HINTS.stillWaiting).toBe(
      'Still waiting? Drag the Grover tile from this window into the list, then turn it on.',
    )
    const granted = texts({
      permissions: { full_disk_access: 'granted', automation_messages: 'unknown' },
    })
    expect(setupHints(granted, 120_000)).toEqual([])
  })

  it('the app granted too is the grant that works: no words, texts keep working', () => {
    const twice = texts({
      extraGrant: true,
      permissions: { full_disk_access: 'granted', automation_messages: 'granted' },
    })
    expect(setupHints(twice, null)).toEqual([])
    expect(textsSteps(twice).next).toBeNull()
  })

  it('the tile is labelled Grover; the step drags it in, then Quit & Reopen if asked', () => {
    expect(DRAG_TILE_LABEL).toBe('Grover')
    expect(STEP_WORDS.full_disk_access.todo).toEqual([
      'Open System Settings',
      'Drag this tile into Full Disk Access',
      'Turn it on',
      'If macOS asks, click Quit & Reopen.',
    ])
    // Adding Grover from Applications is now right, so nothing warns against it.
    expect(JSON.stringify({ STEP_WORDS, SETUP_HINTS })).not.toMatch(/Applications|added twice/)
  })

  it('the Automation step opens Messages first (macOS asks only while it runs)', () => {
    expect(STEP_WORDS.automation_messages.todo).toEqual([
      'Open the Messages app',
      'Click Ask now',
      'Click Allow when macOS asks about Messages',
    ])
  })
})

describe('"Grover" is the only name the setup words give the app', () => {
  const all = JSON.stringify({ STEP_WORDS, SETUP_HINTS, SETUP_DONE_WORDS, DRAG_TILE_LABEL })
  it('no second name for the app or its Messages part', () => {
    // The retired product names themselves are refused in every exported file by the export's
    // leak check; these are the other second names the words must not use.
    expect(all).not.toMatch(/helper|Mac app|Messages part/i)
    expect(all).toContain('Grover')
  })
})
