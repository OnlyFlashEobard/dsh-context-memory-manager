/**
 * Model-facing wiring of dsh-context-memory-manager: the prompt section that
 * explains the memory tools, the three tools themselves, and the per-agent
 * runtime context that renders active memory at every model step.
 *
 * This is a separate plugin row from the `memory` service so the service keeps
 * the class export form; it injects `memory` so it activates only once the
 * service (and its domain) is ready.
 */
import { defineTool } from '@deepseek-ai/dsh-tools'
import { MAX_CONTEXT_CHARS, planInjection, readAdmittedMemory } from './planner.js'

export const name = 'memory-manager-context'
export const inject = ['memory', 'systemPrompt', 'tools']

const CONTEXT_NAME = 'memory:entries'

export { MAX_CONTEXT_CHARS }

/**
 * Render the model-facing memory block. The heavy lifting is in the shared
 * planner so the Memory Strata page can show the same inclusion decisions.
 */
export function renderContextText(sessionEntries, globalEntries, limit = MAX_CONTEXT_CHARS) {
  return planInjection(sessionEntries, globalEntries, limit).text
}

const TOOL_SECTION_TEXT = `## Memory

You have durable memory with two scopes: \`global\` (about the user, shared by every session) and \`session\` (this session only). Active entries are listed in the runtime context above. When the user states a durable preference, fact, or decision worth keeping, save it with memory_save; when a saved fact is corrected or outdated, delete it with memory_delete. Keep entries short and factual.`

// ---------------------------------------------------------------------------
// Tools
// ---------------------------------------------------------------------------

/** Canonical output shape of one stored memory record (declared in full:
 *  the framework validates the returned value with additionalProperties:false). */
const RECORD_SCHEMA = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    scope: { type: 'string' },
    sessionId: { type: 'string' },
    text: { type: 'string' },
    source: { type: 'string' },
    active: { type: 'boolean' },
    createdAt: { type: 'string' },
    updatedAt: { type: 'string' },
    // null while live, an ISO timestamp once the row is in the trash.
    deletedAt: { oneOf: [{ type: 'string' }, { type: 'null' }] },
    sourceSessionId: { type: 'string' },
    sourceCallId: { type: 'string' },
    sourceRootCallId: { type: 'string' },
  },
  additionalProperties: false,
}

const saveTool = (memory) => defineTool({
  name: 'memory_save',
  description: 'Save a durable fact to memory. scope "global" = about the user, shared across all sessions; scope "session" = this session only. Keep entries short and factual.',
  parameters: {
    scope: { type: 'string', enum: ['global', 'session'], required: true, description: 'Which memory scope to write to.' },
    text: { type: 'string', required: true, description: 'The fact or note to remember, one or two sentences.' },
    id: { type: 'string', description: 'Optional existing entry id to update in place.' },
  },
  output: {
    schema: RECORD_SCHEMA,
    render: (_args, value) => [{ type: 'text', text: `Saved ${value.scope} memory ${value.id}: ${value.text}` }],
  },
  async execute(args, exec) {
    const sessionId = exec.agent?.session.id ?? ''
    const provenance = {
      sessionId,
      callId: typeof exec.callId === 'string' ? exec.callId : '',
      rootCallId: typeof exec.rootCallId === 'string' ? exec.rootCallId : '',
    }
    return memory.agentSave({ scope: args.scope, sessionId, text: args.text, id: args.id }, provenance)
  },
})

const searchTool = (memory) => defineTool({
  name: 'memory_search',
  description: 'Search active memory (global and this session) by keyword. An empty query lists everything active.',
  parameters: {
    query: { type: 'string', description: 'Case-insensitive substring to look for. Empty lists all.' },
  },
  output: {
    schema: { type: 'array', items: RECORD_SCHEMA },
    render: (_args, value) => value.length === 0
      ? [{ type: 'text', text: 'No memory matched.' }]
      : [{ type: 'text', text: value.map(e => `[${e.scope}] ${e.id}: ${e.text}`).join('\n') }],
  },
  async execute(args, exec) {
    const sessionId = exec.agent?.session.id ?? ''
    return memory.search(sessionId, args.query ?? '')
  },
})

const deleteTool = (memory) => defineTool({
  name: 'memory_delete',
  description: 'Delete one memory entry by id when it is outdated or wrong.',
  parameters: {
    id: { type: 'string', required: true, description: 'Entry id from memory_search or the runtime context.' },
  },
  output: {
    schema: {
      type: 'object',
      properties: { id: { type: 'string' }, deleted: { type: 'boolean' } },
      additionalProperties: false,
    },
    render: (_args, value) => [{ type: 'text', text: value.deleted ? `Deleted memory ${value.id}` : `No memory ${value.id}` }],
  },
  async execute(args, exec) {
    try {
      const sessionId = exec.agent?.session.id ?? ''
      const provenance = {
        sessionId,
        callId: typeof exec.callId === 'string' ? exec.callId : '',
        rootCallId: typeof exec.rootCallId === 'string' ? exec.rootCallId : '',
      }
      return await memory.agentRemove(args.id, provenance)
    } catch {
      return { id: args.id, deleted: false }
    }
  },
})

// ---------------------------------------------------------------------------
// Plugin
// ---------------------------------------------------------------------------

export function apply(ctx) {
  // 1. Static prompt section: how the memory tools work.
  ctx.effect(() => ctx.systemPrompt.section({
    name: 'memory:tools',
    order: 400,
    text: TOOL_SECTION_TEXT,
  }), 'memory-manager: prompt section')

  // 2. Tools, global so every agent sees them.
  ctx.tools.register(saveTool(ctx.memory))
  ctx.tools.register(searchTool(ctx.memory))
  ctx.tools.register(deleteTool(ctx.memory))

  // 3. Runtime context: the assembling agent's active memory, re-rendered at
  //    every assembly. Registered globally and read from the assembly's own
  //    `agent`, rather than attached per agent on `agent/created`:
  //    a resumed Session can exist before this plugin activates, so a
  //    creation-only hook would miss the conversation already on screen.
  //    `ctx.agents` is therefore not needed at all.
  const memory = ctx.memory

  ctx.effect(() => ctx.systemPrompt.context({
    name: CONTEXT_NAME,
    order: 150,
    required: false,
    // A context provider must never throw: a failure would fail the whole
    // assembly and therefore the model step.
    text: (assemblyContext) => {
      try {
        const agent = assemblyContext?.agent
        if (agent === undefined || agent === null) return ''
        const { global, session } = memory.activeFor(agent.session.id)
        return renderContextText(session, global)
      } catch {
        return ''
      }
    },
  }), 'memory-manager: runtime context')

  // A runtime-context user message is committed only after a step is accepted.
  // Reading the memory section back from it gives the exact admitted snapshot;
  // the system-prompt provider above stays side-effect free because it also
  // runs for proposals that are never accepted.
  ctx.on('session/event', (session, event) => {
    try {
      if (typeof session?.id !== 'string') return
      const admitted = readAdmittedMemory(event)
      if (admitted !== null) {
        // Legacy snapshots without structured sections cannot distinguish an
        // empty memory block from an unknown one, so they are not recorded.
        if (!admitted.legacy) memory.recordAdmittedInjection(session.id, admitted)
        return
      }
      if (event.surfaceOp && event.surfaceOp.op === 'replace' && Array.isArray(event.sourceEventSeqs)) {
        memory.invalidateAdmittedInjection(session.id, event.sourceEventSeqs)
      }
    } catch {
      // Observation must never affect admission or the model step.
    }
  })
}
