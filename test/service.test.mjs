import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { cleanup, createService, load } from './support/fixture.mjs'

after(cleanup)

// Every test gets its own service over a fresh in-memory table.
const service = (options) => createService(options)

test('restating a fact updates it instead of adding a row', async () => {
  const { memory, table } = await service()
  const first = await memory.save({ scope: 'global', text: 'Prefers Chinese' })
  const second = await memory.save({ scope: 'global', text: '  prefers   CHINESE ' })
  assert.equal(second.id, first.id)
  assert.equal(table.size, 1)
  assert.equal(second.text, 'prefers CHINESE', 'whitespace is normalized on write')
})

test('different text inserts a new row', async () => {
  const { memory, table } = await service()
  const before = table.size
  const other = await memory.save({ scope: 'global', text: 'Uses pnpm' })
  assert.equal(table.size, before + 1)
  assert.ok(other.id)
})

test('session memory is isolated per session', async () => {
  const { memory } = await service()
  const a = await memory.agentSave({ scope: 'session', sessionId: 's1', text: 'Debugging login' })
  const b = await memory.save({ scope: 'session', sessionId: 's2', text: 'Debugging login' })
  assert.notEqual(b.id, a.id)
  assert.equal(a.source, 'agent')
  assert.equal(b.source, 'user')
  assert.equal((await memory.listSession('s1')).length, 1)
  assert.equal((await memory.listSession('s2')).length, 1)
})

test('paused entries stay stored but leave the injected set', async () => {
  const { memory, raw } = await service()
  const entry = await memory.save({ scope: 'global', text: 'Paused fact' })
  await memory.setActive(entry.id, false)
  assert.equal(raw.activeFor('any').global.some(r => r.id === entry.id), false)
  assert.equal((await memory.listGlobal()).some(r => r.id === entry.id), true)
})

test('search is scoped to one session plus global, and skips paused', async () => {
  const { memory } = await service()
  await memory.save({ scope: 'global', text: 'Shared kw needle' })
  await memory.save({ scope: 'session', sessionId: 's1', text: 'Session kw needle' })
  await memory.save({ scope: 'session', sessionId: 's2', text: 'Foreign kw needle' })
  const paused = await memory.save({ scope: 'global', text: 'Paused kw needle' })
  await memory.setActive(paused.id, false)
  const hits = await memory.search('s1', 'needle')
  assert.equal(hits.length, 2)
  assert.deepEqual(hits.map(r => r.text).sort(), ['Session kw needle', 'Shared kw needle'])
})

test('delete is soft: the row moves to the trash and can be restored', async () => {
  const { memory, table } = await service()
  const entry = await memory.save({ scope: 'global', text: 'Trash candidate' })
  await memory.remove(entry.id)
  assert.equal((await memory.listGlobal()).length, 0, 'live list hides it')
  assert.equal(table.size, 1, 'the record is still stored')
  const trash = await memory.listTrash()
  assert.equal(trash.length, 1)
  assert.ok(trash[0].deletedAt, 'deletedAt is stamped')
  await memory.restore(entry.id)
  assert.equal((await memory.listGlobal()).length, 1, 'restore brings it back')
  assert.equal((await memory.listTrash()).length, 0)
})

test('trashed rows are never injected', async () => {
  const { memory, raw } = await service()
  const entry = await memory.save({ scope: 'global', text: 'Not for the prompt' })
  await memory.remove(entry.id)
  assert.equal(raw.activeFor('any').global.length, 0)
})

test('purge deletes permanently', async () => {
  const { memory, table } = await service()
  const entry = await memory.save({ scope: 'global', text: 'Purge me' })
  await memory.remove(entry.id)
  await memory.purge(entry.id)
  assert.equal(table.has(entry.id), false)
  assert.equal((await memory.listTrash()).length, 0)
})

test('pruneOrphans removes only sessions that no longer exist', async () => {
  const { memory, table } = await createService({
    sessions: { 's-alive': true },
  })
  const alive = await memory.agentSave({ scope: 'session', sessionId: 's-alive', text: 'Keep me' })
  const gone = await memory.agentSave({ scope: 'session', sessionId: 's-gone', text: 'Remove me' })
  const global = await memory.save({ scope: 'global', text: 'Untouched' })
  const result = await memory.pruneOrphans()
  assert.equal(result.removed, 1)
  assert.deepEqual(result.ids, [gone.id])
  assert.equal(table.has(alive.id), true)
  assert.equal(table.has(gone.id), false)
  assert.equal(table.has(global.id), true)
})

test('pruneOrphans reports when session storage is unavailable', async () => {
  const { memory } = await createService()
  const result = await memory.pruneOrphans()
  assert.equal(result.removed, 0)
  assert.equal(result.unavailable, true)
})

test('validation rejects malformed writes with plain messages', async () => {
  const { memory } = await service()
  await assert.rejects(() => memory.save({ scope: 'session', text: 'no session id' }), /session scope requires sessionId/)
  await assert.rejects(() => memory.save({ scope: 'global', text: '   ' }), /non-empty/)
  await assert.rejects(() => memory.save({ scope: 'nope', text: 'x' }), /scope must be/)
  await assert.rejects(() => memory.save({ scope: 'global', text: 'x'.repeat(2001) }), /exceeds 2000 characters/)
})

test('records written before soft delete still parse', async () => {
  const { service } = await load()
  const legacy = {
    id: 'mem-legacy', scope: 'global', sessionId: '', text: 'old row',
    source: 'user', active: true, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
  }
  const parsed = service.memoryRecordSchema.parse(legacy)
  assert.equal(parsed.deletedAt, null)
})
