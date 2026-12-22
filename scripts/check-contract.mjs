#!/usr/bin/env node
/**
 * Static contract check for dsh-context-memory-manager.
 *
 * Catches the failure modes that are invisible until the browser mounts the
 * plugin, plus the ones that only show up when a user opens the panel:
 *
 *  1. Host `@Remote(exportName)` and client descriptor `method` must agree,
 *     otherwise every panel call fails with "unknown endpoint".
 *  2. Neither may use a name the client's Remote namespace service owns
 *     (`remove`, `has`, `install*`, ...) or a reserved field
 *     (`ctx`, `methods`, `name`, `namespace`, ...): `$mount` refuses those with
 *     "method ... conflicts with its namespace service".
 *  3. Every `t('key')` the panel uses must exist in both bundled dictionaries,
 *     otherwise the UI renders a bare key.
 *  4. The manifest must actually expose the files the runtime loads.
 *
 * Usage: node scripts/check-contract.mjs
 * Exit code 0 = all checks pass.
 */
import { readFileSync, existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const failures = []
const notes = []

const read = (file) => readFileSync(join(root, file), 'utf8')
const fail = (message) => failures.push(message)
const ok = (message) => notes.push(`ok   ${message}`)

const host = read('index.js')
const client = read('client.js')
const manifest = JSON.parse(read('package.json'))

// 1. Endpoint names agree between the two halves.
const hostNames = [...host.matchAll(/markRemote\(this,\s*'[^']+',\s*'([^']+)'\)/g)].map((m) => m[1])
const clientNames = [...client.matchAll(/service:\s*'memory',\s*namespace:\s*'memory',\s*method:\s*'([^']+)'/g)].map((m) => m[1])

if (hostNames.length === 0) fail('index.js declares no Remote endpoints (markRemote calls not found)')
if (clientNames.length === 0) fail('client.js declares no Remote descriptors')
if (hostNames.length !== clientNames.length) {
  fail(`endpoint count differs: host ${hostNames.length}, client ${clientNames.length}`)
}
for (const name of hostNames) {
  if (!clientNames.includes(name)) fail(`host endpoint "${name}" has no client descriptor`)
}
for (const name of clientNames) {
  if (!hostNames.includes(name)) fail(`client descriptor "${name}" has no host endpoint`)
}
if (hostNames.length > 0 && clientNames.length > 0 && failures.length === 0) {
  ok(`${hostNames.length} endpoint names agree: ${hostNames.join(', ')}`)
}

// 2. No reserved namespace member is used as an endpoint.
const RESERVED = new Set([
  'ctx', 'empty', 'invokeRemote', 'methods', 'name', 'namespace',
  'constructor', 'assertMethodAvailable', 'has', 'installDirect', 'installScoped', 'install', 'remove',
])
const clashes = clientNames.filter((name) => RESERVED.has(name))
for (const name of clashes) fail(`endpoint "${name}" conflicts with the Remote namespace service`)
if (clashes.length === 0 && clientNames.length > 0) ok('no endpoint collides with a reserved namespace member')

const duplicates = clientNames.filter((name, index) => clientNames.indexOf(name) !== index)
for (const name of new Set(duplicates)) fail(`endpoint "${name}" is declared twice`)

// 3. Every UI string used by the panel exists in both dictionaries.
const dictKeys = (lang) => {
  const start = client.indexOf(`var ${lang} = {`)
  if (start < 0) return new Set()
  const end = client.indexOf('\n    }', start)
  return new Set([...client.slice(start, end).matchAll(/(?:^|[\s{,])([A-Za-z][A-Za-z0-9]*)\s*:/g)].map((m) => m[1]))
}
const used = new Set([...client.matchAll(/\bt\(\s*'([^']+)'/g)].map((m) => m[1]))
for (const lang of ['en', 'zh']) {
  const keys = dictKeys(lang)
  if (keys.size === 0) { fail(`dictionary "${lang}" not found in client.js`); continue }
  for (const key of used) if (!keys.has(key)) fail(`string "${key}" is used but missing from the ${lang} dictionary`)
}
if (used.size > 0) ok(`${used.size} UI strings present in both dictionaries`)

// 4. Manifest exposes what the runtime loads.
const clientDecl = manifest.dsh && manifest.dsh.client
if (!clientDecl) fail('package.json has no dsh.client declaration')
else if (clientDecl.platform !== 'web') fail(`dsh.client.platform must be "web", got ${JSON.stringify(clientDecl.platform)}`)
else ok('dsh.client.platform is "web"')

const exportTarget = (key) => {
  const value = (manifest.exports || {})[key]
  if (typeof value === 'string') return value
  if (value && typeof value === 'object' && typeof value.default === 'string') return value.default
  return undefined
}
for (const [key, label] of [['.', 'host entry'], ['./client', 'browser bundle'], ['./context', 'context plugin']]) {
  const target = exportTarget(key)
  if (target === undefined) fail(`package.json exports["${key}"] (${label}) is missing`)
  else if (!existsSync(join(root, target))) fail(`package.json exports["${key}"] points at missing ${target}`)
}
if (failures.length === 0) ok('exports resolve to existing files')

// Report.
for (const note of notes) console.log(note)
if (failures.length > 0) {
  console.error('\ncontract check FAILED:')
  for (const message of failures) console.error(`  - ${message}`)
  process.exit(1)
}
console.log('\ncontract check passed.')
