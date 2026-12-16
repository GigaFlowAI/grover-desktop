// Shared Jest settings for every package of this repository. Tests run the TypeScript source
// through ts-jest, so nothing needs building first.
const path = require('node:path')

// Two workers unless GROVER_TEST_WORKERS says otherwise: Jest's own default (cores - 1) starts a
// worker per core even for a handful of spec files.
const workers = Number(process.env.GROVER_TEST_WORKERS)

module.exports = {
  maxWorkers: Number.isInteger(workers) && workers > 0 ? workers : 2,
  testEnvironment: 'node',
  transform: {
    '^.+\\.tsx?$': ['ts-jest', { tsconfig: { isolatedModules: true } }],
  },
  testMatch: ['**/*.spec.ts'],
  moduleNameMapper: {
    '^@grover/device-protocol$': path.join(__dirname, 'packages/device-protocol/src/index.ts'),
    '^@grover/local-imessage$': path.join(__dirname, 'packages/local-imessage/src/index.ts'),
    '^@grover/agent-session$': path.join(__dirname, 'packages/agent-session/src/index.ts'),
    '^@grover/agent-session/testing$': path.join(
      __dirname,
      'packages/agent-session/src/testing.ts',
    ),
    '^@grover/session-host$': path.join(__dirname, 'packages/session-host/src/index.ts'),
    '^(\\.{1,2}/.*)\\.js$': '$1',
  },
}
