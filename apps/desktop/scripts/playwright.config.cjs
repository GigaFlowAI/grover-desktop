// the e2e config. Specs are `test/**/*.e2e.ts` and the ones
// kept beside their module in `src/**/e2e/` (the tabs e2e); Jest never picks them up (it matches
// `*.spec.ts`). One worker: each spec launches Electron, which is heavy.
// Run through `pnpm --dir apps/desktop test:e2e -- <name>` (host lease; under xvfb-run on Linux).
const path = require('node:path')

module.exports = {
  testDir: path.join(__dirname, '..'),
  testMatch: ['test/**/*.e2e.ts', 'src/**/e2e/*.e2e.ts'],
  workers: 1,
  fullyParallel: false,
  retries: 0,
  timeout: 60_000,
  reporter: 'list',
}
