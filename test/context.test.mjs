import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { cleanup, load } from './support/fixture.mjs'

after(cleanup)

const render = async (...args) => {
  const { context } = await load()
  return context.renderContextText(...args)
}

test('no active memory renders nothing', async () => {
  assert.equal(await render([], []), '')
})

test('global memory renders before session memory', async () => {
  const text = await render([{ text: 'session fact' }], [{ text: 'global fact' }])
  const globalAt = text.indexOf('global fact')
  const sessionAt = text.indexOf('session fact')
  assert.ok(globalAt >= 0 && sessionAt >= 0)
  assert.ok(globalAt < sessionAt, 'global block comes first')
})

test('the injected block is capped and says what was left out', async () => {
  const { context } = await load()
  const limit = context.MAX_CONTEXT_CHARS
  const entries = Array.from({ length: 8 }, (_, index) => ({ text: `fact ${index} ` + 'x'.repeat(600) }))
  const text = context.renderContextText([], entries, limit)
  assert.ok(text.length <= limit + 600, `block stays near the budget (${text.length})`)
  assert.match(text, /not injected: the context budget was reached/)
  assert.match(text, /memory_search/)
})

test('a small memory set is rendered in full without a truncation note', async () => {
  const text = await render([{ text: 'second' }], [{ text: 'first' }])
  assert.doesNotMatch(text, /budget was reached/)
  assert.match(text, /- first/)
  assert.match(text, /- second/)
})

test('whitespace inside an entry is flattened for injection', async () => {
  const text = await render([], [{ text: 'multi\nline    spaced' }])
  assert.match(text, /- multi line spaced/)
})

test('the context row captures admitted memory from runtime-context session events', async () => {
  const { context } = await load()
  const recorded = []
  const invalidated = []
  const registeredTools = []
  const agentSaved = []
  let sessionEventHandler = null
  const fakeCtx = {
    memory: {
      activeFor: () => ({ global: [], session: [] }),
      recordAdmittedInjection: (sessionId, snapshot) => { recorded.push({ sessionId, snapshot }) },
      invalidateAdmittedInjection: (sessionId, seqs) => { invalidated.push({ sessionId, seqs }) },
      agentSave: async (entry, provenance) => {
        agentSaved.push({ entry, provenance })
        return { id: 'mem-test', ...entry, source: 'agent' }
      },
    },
    effect: (fn) => { fn(); return () => {} },
    systemPrompt: {
      section: () => () => {},
      context: () => () => {},
    },
    tools: { register: (definition) => { registeredTools.push(definition); return () => {} } },
    on: (name, handler) => {
      if (name === 'session/event') sessionEventHandler = handler
      return () => {}
    },
  }
  context.apply(fakeCtx)
  assert.equal(typeof sessionEventHandler, 'function')
  const saveTool = registeredTools.find(tool => tool.name === 'memory_save')
  assert.ok(saveTool)
  await saveTool.execute(
    { scope: 'global', text: 'Remember this' },
    { agent: { session: { id: 's1' } }, callId: 'call-9', rootCallId: 'root-9' },
  )
  assert.deepEqual(agentSaved, [{
    entry: { scope: 'global', sessionId: 's1', text: 'Remember this', id: undefined },
    provenance: { sessionId: 's1', callId: 'call-9', rootCallId: 'root-9' },
  }])

  const memoryText = 'The following facts were saved as memory. ...\n- alpha'
  sessionEventHandler({ id: 's1' }, {
    type: 'user/message', seq: 7, time: 1766440000000,
    data: {
      source: {
        kind: 'runtime-context', form: 'snapshot',
        sections: [{ name: 'memory:entries', text: memoryText }],
      },
    },
  })
  assert.deepEqual(recorded, [{
    sessionId: 's1',
    snapshot: { text: memoryText, found: true, legacy: false, seq: 7, time: 1766440000000 },
  }])

  // Ordinary user messages and other events are ignored.
  sessionEventHandler({ id: 's1' }, { type: 'user/message', data: { source: { kind: 'user' } } })
  sessionEventHandler({ id: 's1' }, { type: 'step/end', data: { turn: 1, step: 1 } })
  assert.equal(recorded.length, 1)

  // Legacy unstructured snapshots are not recorded as an empty memory block.
  sessionEventHandler({ id: 's1' }, {
    type: 'user/message', seq: 8, time: 1766440000001,
    data: { source: { kind: 'runtime-context', form: 'snapshot' } },
  })
  assert.equal(recorded.length, 1)

  // A replacement that removes the recorded snapshot invalidates it.
  sessionEventHandler({ id: 's1' }, {
    type: 'user/message', seq: 9, time: 1766440000002, surfaceOp: { op: 'replace', startSeq: 7, endSeq: 7 },
    sourceEventSeqs: [7], data: { source: { kind: 'compaction' } },
  })
  assert.deepEqual(invalidated, [{ sessionId: 's1', seqs: [7] }])
})
