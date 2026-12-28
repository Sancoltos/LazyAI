// Runs the tests inside Electron's own copy of Node: the runtime we ship, and the one the database needs.
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'

const { status } = spawnSync(
  createRequire(import.meta.url)('electron'),
  ['node_modules/vitest/vitest.mjs', 'run', ...process.argv.slice(2)],
  { stdio: 'inherit', env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } },
)
process.exit(status ?? 1)
