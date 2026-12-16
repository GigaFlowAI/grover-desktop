import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import { fakeDeviceSocket } from '../../src/fakes'
// eslint-disable-next-line local-rules/cross-domain-barrel -- an e2e is a test; the rule only knows *.spec.ts
import { CART_URL, PAIR_LINK, fakeApi } from '../../src/main/device/testing'
import { launchApp } from '../harness/launch'

// the real device module
// in Electron pairs with the fixture socket, answers tab_open, snapshot and click on the fixture
// cart, settles the act with masked proof, and sends frames only while asked.
const root = join(__dirname, '..', '..')

test('device: pairs, answers the tab tools with proof, frames only while asked', async () => {
  execFileSync('node', ['scripts/bundle.cjs', 'test/device/device-main.ts'], { cwd: root })
  const api = fakeApi()
  const socket = await fakeDeviceSocket({ http: api.http, accept: api.accept })
  const app = await launchApp({
    main: join(root, 'dist', 'device-main.js'),
    env: { GROVER_ORIGIN: socket.httpUrl, GROVER_PAIR_LINK: PAIR_LINK },
  })
  const out: string[] = []
  app.process().stdout?.on('data', (d: Buffer) => out.push(String(d)))
  app.process().stderr?.on('data', (d: Buffer) => out.push(String(d)))
  try {
    await socket.waitForHello(30_000)
    expect(socket.hellos[0]).toMatchObject({ manifest: { platform: 'linux' } })

    const open = await socket.call('tools/call', {
      name: 'tab_open',
      arguments: { title: 'Cart', url: CART_URL },
    })
    expect(open.kind).toBe('answer')
    const snap = await socket.call('tools/call', { name: 'snapshot', arguments: { tab: 't1' } })
    expect(JSON.stringify(snap)).toContain('Add Apple')
    const click = await socket.call('tools/call', {
      name: 'click',
      arguments: { tab: 't1', ref: 'e2' },
    })
    expect(click.kind).toBe('answer')
    expect(JSON.stringify(click)).toContain('proof')

    const frames = (): number =>
      socket.notifications.filter((n) => n.method === 'notifications/grover/frame').length
    expect(frames()).toBe(0) // nothing until it asks
    socket.setFrames('t1', 2)
    await expect.poll(frames, { timeout: 10_000 }).toBeGreaterThan(0)
    socket.setFrames('t1', 0)
    await new Promise((r) => setTimeout(r, 1500))
    const stopped = frames()
    await new Promise((r) => setTimeout(r, 1500))
    expect(frames()).toBe(stopped) // fps 0 stops
  } catch (e) {
    console.log(out.join(''))
    throw e
  } finally {
    await app.close()
    await socket.close()
  }
})
