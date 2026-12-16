const base = require('../../jest.base.cjs')

// Pure Node specs only: contracts, rules, the fakes and the fixture server; build/ holds
// the flavours and the dev build's checks. Electron is
// never launched here; the e2e specs (`*.e2e.ts`) run through Playwright (`pnpm test:e2e`).
// Of `@grover/*` the device protocol and, for LocalHost, the agent-session
// contracts and the session host core are mapped (to their source); the desktop imports no other
// workspace package.
module.exports = {
  ...base,
  roots: ['<rootDir>/src', '<rootDir>/test', '<rootDir>/build'],
  moduleNameMapper: {
    '^(\\.{1,2}/.*)\\.js$': '$1',
    '^@grover/device-protocol$': base.moduleNameMapper['^@grover/device-protocol$'],
    '^@grover/agent-session$': base.moduleNameMapper['^@grover/agent-session$'],
    '^@grover/agent-session/testing$': base.moduleNameMapper['^@grover/agent-session/testing$'],
    '^@grover/session-host$': base.moduleNameMapper['^@grover/session-host$'],
  },
}
