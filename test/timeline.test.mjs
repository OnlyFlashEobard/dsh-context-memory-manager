import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { cleanup, createService, load } from './support/fixture.mjs'

after(cleanup)

test('agent provenance is stored on the record and shown on its created event', async () => {
  const { memory } = await createService()
  const record = await memory.agentSave(
    { scope: 'global', text: 'Prefers concise replies' },
    { sessionId: 'session-a', callId: 'call-1', rootCallId: 'root-1' },
  )
  assert.equal(record.sourceSessionId, 'session-a')
  assert.equal(record.sourceCallId, 'call-1')
  assert.equal(record.sourceRootCallId, 'root-1')

  const preview = await memory.injectionPreview('session-a')
  const created = preview.timeline.find(event => event.type === 'created' && event.memoryId === record.id)
  assert.ok(created)
  assert.equal(created.actorSessionId, 'session-a')
  assert.equal(created.callId, 'call-1')
  assert.equal(created.text, 'Prefers concise replies')
  assert.equal(preview.entries[0].sourceCallId, 'call-1')
})

test('user saves and lifecycle actions append a session timeline', async () => {
  const { memory, table } = await createService()
  const record = await memory.save({ scope: 'session', sessionId: 's1', text: 'Temporary note' })
  assert.equal(record.sourceSessionId, '')
  await memory.setActive(record.id, false)
  await memory.setActive(record.id, true)
  await memory.save({ id: record.id, scope: 'session', sessionId: 's1', text: 'Updated note' })
  await memory.remove(record.id)
  const preview = await memory.injectionPreview('s1')
  const types = preview.timeline.map(event => event.type)
  for (const type of ['created', 'paused', 'resumed', 'updated', 'trashed']) assert.ok(types.includes(type), `missing ${type}`)
  const trashed = preview.timeline.find(event => event.type === 'trashed')
  assert.equal(trashed.source, 'user')
  assert.equal(trashed.text, 'Updated note')
  assert.equal(table.get(record.id).deletedAt !== null, true)

  await memory.restore(record.id)
  const restored = (await memory.injectionPreview('s1')).timeline.find(event => event.type === 'restored')
  assert.ok(restored)
})

test('global memory events appear in every session timeline, session events stay scoped', async () => {
  const { memory } = await createService()
  await memory.save({ scope: 'global', text: 'Shared fact' })
  await memory.save({ scope: 'session', sessionId: 's1', text: 'Only s1' })
  const s1 = await memory.injectionPreview('s1')
  const s2 = await memory.injectionPreview('s2')
  assert.ok(s1.entries.some(entry => entry.text === 'Only s1'))
  assert.ok(s2.timeline.some(event => event.text === 'Shared fact'))
  assert.equal(s2.timeline.some(event => event.text === 'Only s1'), false)
})

test('timeline actor follows the operation, while the record keeps its first provenance', async () => {
  const { memory, table } = await createService()
  const record = await memory.agentSave(
    { scope: 'global', text: 'Original fact' },
    { sessionId: 'session-a', callId: 'call-a', rootCallId: 'root-a' },
  )
  await memory.setActive(record.id, false)
  let preview = await memory.injectionPreview('session-a')
  let event = preview.timeline.find(item => item.type === 'paused' && item.memoryId === record.id)
  assert.equal(event.source, 'user')
  assert.equal(event.actorSessionId, '')
  assert.equal(event.callId, '')

  await memory.setActive(record.id, true)
  await memory.agentSave(
    { id: record.id, scope: 'global', text: 'Updated fact' },
    { sessionId: 'session-b', callId: 'call-b', rootCallId: 'root-b' },
  )
  preview = await memory.injectionPreview('session-a')
  event = preview.timeline.find(item => item.type === 'updated' && item.memoryId === record.id)
  assert.equal(event.source, 'agent')
  assert.equal(event.actorSessionId, 'session-b')
  assert.equal(event.callId, 'call-b')
  // Stored provenance is still where the memory was first created.
  assert.equal(table.get(record.id).sourceSessionId, 'session-a')
  assert.equal(table.get(record.id).sourceCallId, 'call-a')

  await memory.agentRemove(record.id, { sessionId: 'session-b', callId: 'call-b2', rootCallId: 'root-b' })
  preview = await memory.injectionPreview('session-a')
  event = preview.timeline.find(item => item.type === 'trashed' && item.memoryId === record.id)
  assert.equal(event.source, 'agent')
  assert.equal(event.actorSessionId, 'session-b')
  assert.equal(event.callId, 'call-b2')
})

test('a changed budget plan appends one budget event and repeated previews do not duplicate it', async () => {
  const { memory } = await createService()
  const first = await memory.save({ scope: 'global', text: 'First fact' })
  assert.ok(first)
  const baseline = await memory.injectionPreview('s1')
  assert.equal(baseline.timeline.some(event => event.type === 'budget'), false)

  await memory.save({ scope: 'global', text: 'Second fact' })
  // The preview captures its timeline/revision before the plan note awaits its
  // durable write; the next long-poll pass sees the appended budget event.
  await memory.injectionPreview('s1')
  const changed = await memory.injectionPreview('s1')
  const budgets = changed.timeline.filter(event => event.type === 'budget')
  assert.equal(budgets.length, 1)
  assert.equal(budgets[0].scope, 'plan')
  assert.equal(budgets[0].sessionId, 's1')
  assert.equal(budgets[0].includedBefore, 1)
  assert.equal(budgets[0].includedAfter, 2)
  assert.ok(budgets[0].usedAfter > budgets[0].usedBefore)

  const repeated = await memory.injectionPreview('s1')
  assert.equal(repeated.timeline.filter(event => event.type === 'budget').length, 1)
  assert.equal(repeated.contentHash, changed.contentHash)
})

test('a preview revision never covers a concurrent write missing from its entries', async () => {
  const { memory, raw } = await createService()
  await memory.save({ scope: 'global', text: 'Baseline fact' })
  const originalNote = raw._notePlan.bind(raw)
  raw._notePlan = async function (sessionId, preview) {
    await originalNote(sessionId, preview)
    await memory.save({ scope: 'global', text: 'Concurrent write' })
  }
  const first = await memory.injectionPreview('s1')
  assert.equal(first.entries.some(entry => entry.text === 'Concurrent write'), false)
  assert.ok(raw._revision > first.revision)
  const nextRevision = await raw.waitForMemoryChange(first.revision, 50)
  assert.ok(nextRevision > first.revision)
  const second = await memory.injectionPreview('s1')
  assert.equal(second.entries.some(entry => entry.text === 'Concurrent write'), true)
  assert.ok(second.revision >= nextRevision)
})

test('a failed budget-event write does not advance the baseline and is retried once', async () => {
  const { memory, raw } = await createService()
  await memory.save({ scope: 'global', text: 'One fact' })
  await memory.injectionPreview('s1')
  await memory.save({ scope: 'global', text: 'Two fact' })
  const originalAppend = raw._appendEvent.bind(raw)
  let failed = false
  raw._appendEvent = async function (event) {
    if (event.type === 'budget' && !failed) {
      failed = true
      throw new Error('event storage is unavailable')
    }
    return originalAppend(event)
  }
  await memory.injectionPreview('s1') // budget event write fails; baseline stays old
  assert.equal(raw._plansTable().get('s1').included, 1)
  raw._appendEvent = originalAppend
  await memory.injectionPreview('s1') // retry writes the event and advances the baseline
  const after = await memory.injectionPreview('s1')
  const budgets = after.timeline.filter(event => event.type === 'budget')
  assert.equal(budgets.length, 1)
  assert.equal(budgets[0].includedAfter, 2)
  assert.equal(after.timeline.filter(event => event.type === 'budget').length, 1)
})

test('contentHash is stable while unchanged and changes after a memory write', async () => {
  const { memory } = await createService()
  await memory.save({ scope: 'global', text: 'Stable fact' })
  const a = await memory.injectionPreview('s1')
  const b = await memory.injectionPreview('s1')
  assert.equal(a.contentHash, b.contentHash)
  assert.equal(a.revision, b.revision)
  await memory.save({ scope: 'global', text: 'Another fact' })
  const c = await memory.injectionPreview('s1')
  assert.notEqual(c.contentHash, a.contentHash)
  assert.ok(c.revision > a.revision)
})

test('waitForMemoryChange resolves on the next write or on timeout', async () => {
  const { memory } = await createService()
  const before = await memory.injectionPreview('s1') // establishes ready, initial plan state
  const waiting = memory.waitForMemoryChange(before.revision, 2000)
  await memory.save({ scope: 'global', text: 'Wakes subscribers' })
  const next = await waiting
  assert.ok(next > before.revision)
  const same = await memory.waitForMemoryChange(next, 20)
  assert.equal(same, next)
  const immediate = await memory.waitForMemoryChange(next - 1, 1000)
  assert.equal(immediate, next)
})

test('records written before provenance fields existed still parse as unknown source', async () => {
  const { service } = await load()
  const legacy = {
    id: 'mem-legacy', scope: 'global', sessionId: '', text: 'old row', source: 'user', active: true,
    createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', deletedAt: null,
  }
  const parsed = service.memoryRecordSchema.parse(legacy)
  assert.equal(parsed.sourceSessionId, '')
  assert.equal(parsed.sourceCallId, '')
  assert.equal(parsed.sourceRootCallId, '')
})
