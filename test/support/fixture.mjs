/**
 * Test fixture: loads the real host/context modules against the DSH packages
 * inside the installed runtime.
 *
 * The bundle is a locally linked directory, so `@deepseek-ai/*` does not resolve
 * from it under a plain Node process. These tests therefore rewrite the two
 * import specifiers to absolute ASAR URLs and import the result; everything
 * else runs unmodified. Inside app.asar only the DSH runtime can read files,
 * so run these tests through `npm test` (see scripts/run-tests.mjs).
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
export const pkgRoot = resolve(here, '..', '..')
const tmp = join(pkgRoot, 'test', '.tmp')

/** Directory holding the installed `@deepseek-ai` packages. */
export const DSH_MODULES = process.env.MEMORY_TEST_DSH_MODULES
  ?? 'D:/DeepSeekHarness/resources/app.asar/dsh/node_modules'

const modulesUrl = () => pathToFileURL(join(DSH_MODULES, '@deepseek-ai')).href

const rewrite = (file, pairs) => {
  let source = readFileSync(join(pkgRoot, file), 'utf8')
  for (const [from, to] of pairs) source = source.replace(from, to)
  mkdirSync(tmp, { recursive: true })
  const target = join(tmp, file.replace(/[\\/]/g, '_'))
  writeFileSync(target, source)
  return pathToFileURL(target).href
}

let cached

/**
 * Import the host service and the context module against the installed DSH.
 * @returns {Promise<object>} modules, a Cordis Context constructor, and helpers.
 */
export async function load() {
  if (cached !== undefined) return cached
  const asar = modulesUrl()
  // index.js and context.js both import the shared planner by relative path;
  // write its twin beside theirs before importing either module.
  rewrite('planner.js', [])
  const service = await import(rewrite('index.js', [
    ["from '@deepseek-ai/dsh-typert-protocol'", `from '${asar}/dsh-typert-protocol/lib/index.js'`],
    ["from '@deepseek-ai/dsh-storage-domain'", `from '${asar}/dsh-storage-domain/lib/index.js'`],
  ]))
  const context = await import(rewrite('context.js', [
    ["from '@deepseek-ai/dsh-tools'", `from '${asar}/dsh-tools/lib/index.js'`],
  ]))
  const { Context } = await import(`${asar}/cordis/lib/index.js`)
  const planner = await import(pathToFileURL(join(tmp, 'planner.js')).href)
  cached = { service, context, planner, Context }
  return cached
}

/** Remove the generated twins. */
export function cleanup() {
  rmSync(tmp, { recursive: true, force: true })
}

/**
 * Build one isolated service over an in-memory table, wrapped in the tracking
 * Proxy Cordis puts around services (methods then run with `this` = proxy).
 * @param {object} [options] - `sessions` maps a session id to whether the log
 *   exists, so pruneOrphans can be exercised without a real session store.
 */
export async function createService(options = {}) {
  const { service, Context } = await load()
  const tables = {
    entries: new Map(),
    events: new Map(),
    plans: new Map(),
  }
  const tableFor = (name) => {
    if (tables[name] === undefined) tables[name] = new Map()
    return tables[name]
  }
  const domain = {
    table: (name = 'entries') => {
      const table = tableFor(name)
      return {
        get: key => table.get(key),
        put: async (key, value) => { table.set(key, value) },
        delete: async key => table.delete(key),
        deleteMany: async keys => {
          let removed = 0
          for (const key of keys) if (table.delete(key)) removed += 1
          return removed
        },
        entries: () => table.entries(),
      }
    },
    close: async () => {},
  }
  const ctx = new Context()
  ctx.provide('storageDomain', { open: async () => domain })
  if (options.sessions !== undefined) {
    ctx.provide('sessionPersistence', {
      stat: async (id) => (options.sessions[id] === true ? { header: { id } } : undefined),
    })
  }
  if (options.sessionQuery !== undefined) ctx.provide('sessionQuery', options.sessionQuery)
  const raw = new service.default(ctx)
  await raw.ready
  const memory = new Proxy(raw, {
    get: (target, prop) => {
      const value = Reflect.get(target, prop, target)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
  return { memory, raw, table: tables.entries, tables }
}
