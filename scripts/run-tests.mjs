#!/usr/bin/env node
/**
 * Run the suite inside the DSH runtime.
 *
 * The fixtures read packages from inside `app.asar`, which only the DSH
 * executable (Electron acting as Node) can open. When the tests are launched
 * from a DSH shell, re-exec that exact runtime with `--test`; otherwise fall
 * back to the current Node, where the ASAR-dependent tests fail with a clear
 * message instead of a confusing module error.
 */
import { spawnSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const pkgRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
// The embedded runtime's test runner takes files, not a directory, so the
// suite is enumerated here.
const defaultFiles = readdirSync(join(pkgRoot, 'test'))
  .filter(name => name.endsWith('.test.mjs'))
  .sort()
  .map(name => join('test', name))
const target = process.argv.slice(2)
const args = target.length > 0 ? target : defaultFiles
const dsh = process.env.DSH_NODE_EXECUTABLE
const useDsh = typeof dsh === 'string' && dsh.length > 0

const command = useDsh ? dsh : process.execPath
const env = { ...process.env }
if (useDsh) env.ELECTRON_RUN_AS_NODE = '1'

console.log(`[test] ${args.join(' ')} using ${useDsh ? 'the DSH runtime' : 'the current Node'}`)
if (!useDsh) {
  console.log('[test] DSH_NODE_EXECUTABLE is not set; tests that need app.asar will fail.')
}

// Run each file directly rather than through `node --test`: on Windows the
// test runner spawns child processes with piped stdio, which some confined
// environments reject. A file run directly still executes its node:test
// cases in-process and exits non-zero on failure.
let exitCode = 0
for (const target of args) {
  const result = spawnSync(command, [target], { stdio: 'inherit', env, cwd: pkgRoot })
  if (result.status !== 0) exitCode = result.status ?? 1
}
process.exit(exitCode)
