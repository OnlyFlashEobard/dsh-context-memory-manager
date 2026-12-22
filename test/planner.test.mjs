import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { cleanup, createService, load } from './support/fixture.mjs'

after(cleanup)

const entry = (id, text, extra = {}) => ({
  id,
  scope: 'global',
  sessionId: '',
  text,
  source: 'user',
  active: true,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  deletedAt: null,
  ...extra,
})

test('planner records injection order, budget cost, and paused entries', async () => {
  const { planner } = await load()
  const alpha = entry('g1', 'alpha')
  const beta = entry('g2', 'beta')
  const paused = entry('p1', 'never injected', { active: false })
  const plan = planner.planInjection([], [alpha, paused, beta], 100)

  assert.deepEqual(plan.entries.map(item => item.status), ['injected', 'paused', 'injected'])
  assert.deepEqual(plan.entries.map(item => item.position), [1, null, 2])
  assert.equal(plan.entries[0].chars, '- alpha'.length + 1)
  assert.equal(plan.used, ('- alpha'.length + 1) + ('- beta'.length + 1))
  assert.equal(plan.remaining, plan.limit - plan.used)
  assert.equal(plan.activeTotal, 2)
  assert.equal(plan.includedCount, 2)
  assert.equal(plan.omittedCount, 0)
  assert.equal(plan.pausedCount, 1)
  assert.match(plan.text, /## Global memory[^\n]*\n- alpha\n- beta/)
  assert.doesNotMatch(plan.text, /never injected/)
})

test('a long entry can be skipped while a later short entry still fits', async () => {
  const { planner } = await load()
  const first = entry('g1', 'A'.repeat(30))
  const tooLong = entry('g2', 'B'.repeat(30))
  const short = entry('s1', 'C'.repeat(5), { scope: 'session', sessionId: 's1' })
  const plan = planner.planInjection([short], [first, tooLong], 42)

  assert.equal(plan.entries[0].status, 'injected')
  assert.equal(plan.entries[1].status, 'budget')
  assert.equal(plan.entries[2].status, 'injected')
  assert.equal(plan.entries[1].remainingBefore, 9)
  assert.equal(plan.entries[1].needed, 33)
  assert.equal(plan.entries[2].remainingBefore, 9)
  assert.equal(plan.entries[2].position, 2)
  assert.equal(plan.used, 33 + ('- CCCCC'.length + 1))
  assert.equal(plan.omittedCount, 1)
  assert.match(plan.text, /- A{30}/)
  assert.match(plan.text, /## Session memory[^\n]*\n- CCCCC/)
  assert.doesNotMatch(plan.text, /B{30}/)
  assert.match(plan.omittedNotice, /1 more active entry is stored but not injected/)
})

test('paused entries take no budget and an all-paused set renders no prompt text', async () => {
  const { planner } = await load()
  const onlyPaused = planner.planInjection([], [
    entry('p1', 'X'.repeat(4000), { active: false }),
    entry('p2', 'Y'.repeat(4000), { active: false }),
  ], 10)
  assert.equal(onlyPaused.used, 0)
  assert.equal(onlyPaused.remaining, 10)
  assert.equal(onlyPaused.text, '')
  assert.equal(onlyPaused.includedCount, 0)
  assert.equal(onlyPaused.pausedCount, 2)

  const mixed = planner.planInjection([], [
    entry('g1', 'small'),
    entry('p1', 'Z'.repeat(4000), { active: false }),
  ], 11)
  assert.equal(mixed.includedCount, 1, 'the paused entry did not use any budget')
  assert.equal(mixed.entries.find(item => item.id === 'g1').status, 'injected')
})

test('renderContextText is the planner text, byte for byte', async () => {
  const { planner, context } = await load()
  const session = [entry('s1', 'session\nfact', { scope: 'session', sessionId: 's1' })]
  const global = [entry('g1', 'global fact')]
  const plan = planner.planInjection(session, global, 100)
  assert.equal(context.renderContextText(session, global, 100), plan.text)
})

test('readAdmittedMemory reads only committed runtime-context snapshots', async () => {
  const { planner } = await load()
  const event = {
    type: 'user/message', seq: 17, time: 1766440000000,
    data: {
      content: [{ type: 'text', text: 'wrapped' }],
      source: {
        kind: 'runtime-context', form: 'snapshot',
        sections: [
          { name: 'other:context', text: 'not memory' },
          { name: 'memory:entries', text: '- alpha\n- beta' },
        ],
      },
    },
  }
  assert.deepEqual(planner.readAdmittedMemory(event), {
    text: '- alpha\n- beta', found: true, legacy: false, seq: 17, time: 1766440000000,
  })
  assert.equal(planner.readAdmittedMemory({ type: 'step/start', data: { turn: 1, step: 1 } }), null)
  assert.equal(planner.readAdmittedMemory({ type: 'user/message', data: { source: { kind: 'user' } } }), null)

  const withoutMemory = {
    type: 'user/message', seq: 18, time: 1766440000001,
    data: { source: { kind: 'runtime-context', form: 'snapshot', sections: [{ name: 'other:context', text: 'other' }] } },
  }
  assert.deepEqual(planner.readAdmittedMemory(withoutMemory), {
    text: '', found: false, legacy: false, seq: 18, time: 1766440000001,
  })
  const legacy = {
    type: 'user/message', seq: 19, time: 1766440000002,
    data: { source: { kind: 'runtime-context', form: 'snapshot' } },
  }
  assert.deepEqual(planner.readAdmittedMemory(legacy), {
    text: '', found: false, legacy: true, seq: 19, time: 1766440000002,
  })
})

test('summarizeInjectedText recovers the exact lines and their budget cost', async () => {
  const { planner } = await load()
  const plan = planner.planInjection(
    [entry('s1', 'session fact', { scope: 'session', sessionId: 's1' })],
    [entry('g1', 'global fact')],
    100,
  )
  const summary = planner.summarizeInjectedText(plan.text)
  assert.deepEqual(summary.lines, ['global fact', 'session fact'])
  assert.equal(summary.count, 2)
  assert.equal(summary.used, plan.used)
  assert.deepEqual(planner.summarizeInjectedText(''), { lines: [], used: 0, count: 0 })
})

test('injectionPreview annotates live records without changing prompt order', async () => {
  const { memory, raw } = await createService()
  const global = await memory.save({ scope: 'global', text: 'Global\nfact' })
  const session = await memory.agentSave({ scope: 'session', sessionId: 's1', text: 'Session fact' })
  const paused = await memory.save({ scope: 'global', text: 'Paused fact' })
  await memory.setActive(paused.id, false)
  const preview = await memory.injectionPreview('s1')

  assert.equal(preview.sessionId, 's1')
  assert.equal(preview.limit, 4000)
  assert.deepEqual(preview.counts, { total: 3, active: 2, injected: 2, budget: 0, paused: 1, simulatedPaused: 0 })
  const g = preview.entries.find(item => item.id === global.id)
  const s = preview.entries.find(item => item.id === session.id)
  const p = preview.entries.find(item => item.id === paused.id)
  assert.equal(g.status, 'injected')
  assert.equal(g.injectedText, 'Global fact')
  assert.equal(g.source, 'user')
  assert.equal(s.status, 'injected')
  assert.equal(s.source, 'agent')
  assert.ok(g.position < s.position, 'global memory precedes session memory')
  assert.equal(p.status, 'paused')
  assert.equal(p.position, null)
  assert.equal(p.injectedText, null)
  assert.equal(preview.omittedNotice, null)

  const active = raw.activeFor('s1')
  const { planner } = await load()
  const activePlan = planner.planInjection(active.session, active.global)
  const injectedIds = preview.entries.filter(item => item.status === 'injected').map(item => item.id)
  assert.deepEqual(injectedIds, activePlan.entries.filter(item => item.status === 'injected').map(item => item.id))
  assert.equal(activePlan.text, (await load()).context.renderContextText(active.session, active.global))
})

test('recordAdmittedInjection is exposed as the last actual snapshot', async () => {
  const { memory, raw } = await createService()
  const { planner } = await load()
  await memory.save({ scope: 'global', text: 'Global fact' })
  const active = raw.activeFor('s1')
  const plan = planner.planInjection(active.session, active.global)
  raw.recordAdmittedInjection('s1', { text: plan.text, seq: 42, time: 1766440000000 })
  const preview = await memory.injectionPreview('s1')
  assert.equal(preview.actual.seq, 42)
  assert.equal(preview.actual.at, new Date(1766440000000).toISOString())
  assert.deepEqual(preview.actual.lines, ['Global fact'])
  assert.equal(preview.actual.count, 1)
  assert.equal(preview.actual.used, plan.used)
  assert.equal(preview.contextText, plan.text)
  assert.equal((await memory.injectionPreview('other')).actual, null)
})

test('injectionPreview backfills the latest actual snapshot from the session surface once', async () => {
  let reads = 0
  const snapshot = (seq, text) => ({
    type: 'user/message', seq, time: 1766440000000 + seq,
    data: {
      source: {
        kind: 'runtime-context', form: 'snapshot',
        sections: [{ name: 'memory:entries', text }],
      },
    },
  })
  const sessionQuery = {
    async readSurface(id) {
      reads += 1
      return id === 's1'
        ? { events: [snapshot(4, 'old block\n- old fact'), snapshot(9, 'new block\n- newest fact')] }
        : { events: [] }
    },
  }
  const { memory } = await createService({ sessionQuery })
  const preview = await memory.injectionPreview('s1')
  assert.equal(reads, 1)
  assert.equal(preview.actual.seq, 9)
  assert.deepEqual(preview.actual.lines, ['newest fact'])
  assert.equal(preview.actual.count, 1)

  // The backfill is remembered; polling does not read the surface again.
  await memory.injectionPreview('s1')
  assert.equal(reads, 1)
})

test('a failed backfill is retried instead of poisoning the session', async () => {
  let reads = 0
  const event = {
    type: 'user/message', seq: 5, time: 1766440000005,
    data: { source: { kind: 'runtime-context', form: 'snapshot', sections: [{ name: 'memory:entries', text: '- recovered' }] } },
  }
  const sessionQuery = {
    async readSurface() {
      reads += 1
      if (reads === 1) throw new Error('session store is busy')
      return { events: [event] }
    },
  }
  const { memory } = await createService({ sessionQuery })
  assert.equal((await memory.injectionPreview('s1')).actual, null)
  assert.equal(reads, 1)
  const preview = await memory.injectionPreview('s1')
  assert.equal(reads, 2)
  assert.equal(preview.actual.seq, 5)
  assert.deepEqual(preview.actual.lines, ['recovered'])
})

test('concurrent backfills share one read, and a live admission wins over an older read', async () => {
  let reads = 0
  let resolveRead
  const oldEvent = {
    type: 'user/message', seq: 5, time: 1766440000005,
    data: { source: { kind: 'runtime-context', form: 'snapshot', sections: [{ name: 'memory:entries', text: '- old' }] } },
  }
  const sessionQuery = {
    readSurface() {
      reads += 1
      return new Promise((resolve) => { resolveRead = resolve })
    },
  }
  const { memory, raw } = await createService({ sessionQuery })
  const first = memory.injectionPreview('s1')
  const second = memory.injectionPreview('s1')
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(reads, 1, 'the in-flight backfill is shared')

  raw.recordAdmittedInjection('s1', { text: '- live', seq: 11, time: 1766440000011 })
  resolveRead({ events: [oldEvent] })
  const [a, b] = await Promise.all([first, second])
  assert.equal(a.actual.seq, 11)
  assert.equal(b.actual.seq, 11)
  assert.deepEqual(a.actual.lines, ['live'])
})

test('a legacy snapshot without sections is not mistaken for or skipped by an older one', async () => {
  let reads = 0
  const structured = {
    type: 'user/message', seq: 4, time: 1766440000004,
    data: { source: { kind: 'runtime-context', form: 'snapshot', sections: [{ name: 'memory:entries', text: '- older structured' }] } },
  }
  const legacy = {
    type: 'user/message', seq: 9, time: 1766440000009,
    data: { source: { kind: 'runtime-context', form: 'snapshot' } },
  }
  const sessionQuery = {
    async readSurface() { reads += 1; return { events: [structured, legacy] } },
  }
  const { memory } = await createService({ sessionQuery })
  assert.equal((await memory.injectionPreview('s1')).actual, null)
  await memory.injectionPreview('s1')
  assert.equal(reads, 1, 'a successful legacy read is remembered and not retried')
})

test('a replacement event invalidates the snapshot it removes', async () => {
  const { memory, raw } = await createService()
  raw.recordAdmittedInjection('s1', { text: '- before compaction', seq: 7, time: 1766440000007 })
  assert.equal((await memory.injectionPreview('s1')).actual.seq, 7)
  raw.invalidateAdmittedInjection('s1', [7])
  assert.equal((await memory.injectionPreview('s1')).actual, null)
  raw.recordAdmittedInjection('s1', { text: '- after compaction', seq: 12, time: 1766440000012 })
  assert.equal((await memory.injectionPreview('s1')).actual.seq, 12)
})

test('simulateInjection makes a long entry pause and lets a previously skipped entry fit', async () => {
  const { memory, table } = await createService()
  const first = await memory.save({ scope: 'global', text: 'A'.repeat(2000) })
  const second = await memory.save({ scope: 'global', text: 'B'.repeat(2000) })
  const short = await memory.agentSave({ scope: 'session', sessionId: 's1', text: 'C'.repeat(50) })
  table.get(first.id).updatedAt = '2026-01-03T00:00:00.000Z'
  table.get(second.id).updatedAt = '2026-01-02T00:00:00.000Z'
  table.get(short.id).updatedAt = '2026-01-01T00:00:00.000Z'

  const base = await memory.injectionPreview('s1')
  assert.equal(base.entries.find(item => item.id === first.id).status, 'injected')
  assert.equal(base.entries.find(item => item.id === second.id).status, 'budget')
  assert.equal(base.entries.find(item => item.id === short.id).status, 'injected')
  assert.equal(base.simulated, false)

  const simulated = await memory.simulateInjection('s1', [first.id])
  assert.equal(simulated.simulated, true)
  assert.deepEqual(simulated.simulatedPausedIds, [first.id])
  assert.equal(simulated.entries.find(item => item.id === first.id).status, 'paused')
  assert.equal(simulated.entries.find(item => item.id === first.id).simulatedPaused, true)
  assert.equal(simulated.entries.find(item => item.id === second.id).status, 'injected')
  assert.equal(simulated.entries.find(item => item.id === short.id).status, 'injected')
  assert.equal(simulated.counts.simulatedPaused, 1)
  assert.equal(simulated.counts.injected, 2)

  // The simulation left every stored record and the baseline preview untouched.
  const after = await memory.injectionPreview('s1')
  assert.equal(after.entries.find(item => item.id === first.id).status, 'injected')
  assert.equal(table.get(first.id).active, true)
  assert.equal(table.get(first.id).paused, undefined)

  const unknown = await memory.simulateInjection('s1', ['not-a-real-id'])
  assert.equal(unknown.simulated, false)
  assert.deepEqual(unknown.simulatedPausedIds, [])
})

test('injectionPreview reports a trashed entry as absent', async () => {
  const { memory } = await createService()
  const gone = await memory.save({ scope: 'global', text: 'Will be trashed' })
  await memory.remove(gone.id)
  const preview = await memory.injectionPreview('s1')
  assert.equal(preview.entries.some(item => item.id === gone.id), false)
})
