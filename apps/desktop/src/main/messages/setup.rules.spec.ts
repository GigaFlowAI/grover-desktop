import { textsSetupStatusSchema } from '@grover/device-protocol'
import { fakeMessagesPart } from '../../fakes'
import { createTextsControl, noMessagesPart, textsStatusOf } from './setup'

// texts setup over the Messages part's
// control port (a fake stands in for the part).

describe('checkAutomation raises the prompt on the step', () => {
  it('asks the running part to send its one harmless Apple Event', async () => {
    const part = fakeMessagesPart()
    const texts = createTextsControl(part)
    await texts.enable()
    await texts.checkAutomation()
    expect(part.calls).toEqual(['enable', 'check_automation'])
  })

  it('asks nothing once Automation is granted, or while the part is not running', async () => {
    const part = fakeMessagesPart()
    const texts = createTextsControl(part)
    await texts.checkAutomation() // texts not on: no part to ask
    await texts.enable()
    part.grant('automation_messages')
    await texts.checkAutomation()
    expect(part.calls).toEqual(['enable'])
  })

  it('a denied prompt is asked again on the next press (the step stays until granted)', async () => {
    const part = fakeMessagesPart()
    const texts = createTextsControl(part)
    await texts.enable()
    part.grant('automation_messages', 'missing')
    await texts.checkAutomation()
    await texts.checkAutomation()
    expect(part.calls.filter((c) => c === 'check_automation')).toHaveLength(2)
  })
})

describe('turning texts on, pausing and the exclusions', () => {
  it('enable answers ok, or why not (the part’s own dialog may decline)', async () => {
    expect(await createTextsControl(fakeMessagesPart()).enable()).toEqual({ ok: true })
    expect(await createTextsControl(fakeMessagesPart({ answer: 'declined' })).enable()).toEqual({
      ok: false,
      why: 'declined',
    })
    expect(
      await createTextsControl({
        ...fakeMessagesPart(),
        enable: () => Promise.resolve('part_not_started'),
      }).enable(),
    ).toEqual({ ok: false, why: 'part_not_started' })
    expect(await createTextsControl(noMessagesPart).enable()).toEqual({
      ok: false,
      why: 'unavailable',
    })
  })

  it('pause, resume, the exclusions and turning off reach the part', async () => {
    const part = fakeMessagesPart()
    const texts = createTextsControl(part)
    await texts.enable()
    await texts.pause(true)
    expect((await texts.status()).paused).toBe(true)
    await texts.pause(false)
    await texts.showExclusions()
    await texts.disable()
    expect(part.calls).toEqual(['enable', 'pause', 'resume', 'show_exclusions', 'disable'])
    expect((await texts.status()).state).toBe('off')
  })
})

describe('the texts status holds states only', () => {
  it('off, starting and on from the part’s report; the permissions and the extra grant pass', () => {
    const base = {
      enabled: false,
      running: false,
      paused: false,
      fullDiskAccess: 'granted',
      automation: 'unknown',
      background: 'needs_approval',
      extraGrant: true,
      failed: false,
    } as const
    expect(textsStatusOf(base).state).toBe('off')
    expect(textsStatusOf({ ...base, enabled: true }).state).toBe('starting')
    // A part that never answered is said to have failed, not to be starting forever.
    expect(textsStatusOf({ ...base, enabled: true, failed: true }).state).toBe('failed')
    expect(textsStatusOf({ ...base, failed: true }).state).toBe('off')
    const on = textsStatusOf({ ...base, enabled: true, running: true })
    expect(on).toEqual({
      state: 'on',
      paused: false,
      permissions: { full_disk_access: 'granted', automation_messages: 'unknown' },
      background: 'needs_approval',
      extraGrant: true,
    })
    expect(textsSetupStatusSchema.safeParse(on).success).toBe(true)
  })

  it('a build with no Messages part reports texts off, permissions unknown', async () => {
    expect(await createTextsControl(noMessagesPart).status()).toEqual({
      state: 'off',
      paused: false,
      permissions: { full_disk_access: 'unknown', automation_messages: 'unknown' },
      background: 'unknown',
      extraGrant: false,
    })
  })
})
