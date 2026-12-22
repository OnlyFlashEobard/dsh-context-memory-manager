/**
 * Host service of dsh-context-memory-manager: the `memory` Cordis service.
 *
 * Owns the durable `memory` storage domain, the `memory` Remote namespace the
 * browser panel calls (plain `@Remote` markers, served by the Gateway in SRC
 * mode), and the synchronous reads the prompt context and tools use.
 *
 * SRC mode requires JSON-only parameters with unique identifier names and no
 * destructuring, defaults, or rest parameters; every Remote method below
 * follows that.
 *
 * Implementation note: members are ordinary underscore-prefixed properties,
 * never `#private`. Cordis exposes services through a tracking Proxy, so a
 * method invoked through `ctx.memory` receives the Proxy as `this`; JS private
 * names fail their brand check across that Proxy ("Receiver must be an
 * instance of class ..."), which is why DSH's own services use erased
 * TypeScript `private` instead.
 */
import { createHash, randomUUID } from 'node:crypto'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import { planInjection, readAdmittedMemory, summarizeInjectedText } from './planner.js'

export const name = 'memory'
export const inject = ['storageDomain']

/**
 * Mark one method as a Remote endpoint from hand-written source.
 *
 * DSH's compiled packages emit `__esDecorate(this, null, [Remote("name")],
 * { kind: "method", name, ... })`, which runs the decorator's initializer on
 * each instance. Plain Node rejects `@` decorator syntax without a transform,
 * so this reproduces that call with the standard method-decorator context the
 * protocol's `Remote("name")` factory expects: it only reads `private`,
 * `static`, `name`, and `addInitializer`, and runs the initializer against
 * the live service so the prototype marker is installed exactly once.
 */
function markRemote(instance, methodName, exportName) {
  Remote(exportName)(instance[methodName], {
    kind: 'method',
    name: methodName,
    static: false,
    private: false,
    addInitializer(initializer) { initializer.call(instance) },
  })
}

// ---------------------------------------------------------------------------
// Record schema. `defineDomain` only needs a zod-compatible `ZodType`, i.e.
// `{ parse(value) }` (storage-domain calls `valueSchema.parse(raw)` and nothing
// else). This tiny validator keeps the bundle free of a runtime dependency on
// zod, which a locally linked directory cannot resolve by itself.
// ---------------------------------------------------------------------------

const MAX_TEXT = 2000
const isStr = (v) => typeof v === 'string'

export const memoryRecordSchema = {
  parse(raw) {
    if (raw === null || typeof raw !== 'object') throw new Error('memory record must be an object')
    const r = raw
    if (!isStr(r.id) || r.id === '') throw new Error('memory record id must be a non-empty string')
    if (r.scope !== 'global' && r.scope !== 'session') throw new Error('memory record scope must be global|session')
    if (!isStr(r.sessionId)) throw new Error('memory record sessionId must be a string')
    if (!isStr(r.text) || r.text.trim() === '') throw new Error('memory record text must be a non-empty string')
    if (r.text.length > MAX_TEXT) throw new Error(`memory record text exceeds ${MAX_TEXT} characters`)
    if (r.source !== 'user' && r.source !== 'agent') throw new Error('memory record source must be user|agent')
    if (typeof r.active !== 'boolean') throw new Error('memory record active must be a boolean')
    if (!isStr(r.createdAt) || !isStr(r.updatedAt)) throw new Error('memory record timestamps must be strings')
    // Soft deletion: absent on records written before this field existed, so
    // it parses to null rather than requiring a domain version bump.
    if (r.deletedAt !== undefined && r.deletedAt !== null && !isStr(r.deletedAt)) {
      throw new Error('memory record deletedAt must be a string or null')
    }
    for (const field of ['sourceSessionId', 'sourceCallId', 'sourceRootCallId']) {
      if (r[field] !== undefined && !isStr(r[field])) throw new Error(`memory record ${field} must be a string`)
    }
    return {
      id: r.id,
      scope: r.scope,
      sessionId: r.scope === 'global' ? '' : r.sessionId,
      text: r.text,
      source: r.source,
      active: r.active,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
      deletedAt: r.deletedAt === undefined ? null : r.deletedAt,
      // Provenance is optional so records written before these fields existed
      // still parse; an empty string means "source unknown".
      sourceSessionId: isStr(r.sourceSessionId) ? r.sourceSessionId : '',
      sourceCallId: isStr(r.sourceCallId) ? r.sourceCallId : '',
      sourceRootCallId: isStr(r.sourceRootCallId) ? r.sourceRootCallId : '',
    }
  },
}

const EVENT_TYPES = ['created', 'updated', 'paused', 'resumed', 'trashed', 'restored', 'purged', 'budget']
const EVENT_SCOPES = ['global', 'session', 'plan']
const EVENT_SOURCES = ['user', 'agent', 'system']
const EVENT_NUMBERS = [
  'limit', 'usedBefore', 'usedAfter', 'includedBefore', 'includedAfter',
  'omittedBefore', 'omittedAfter', 'pausedBefore', 'pausedAfter',
]

/** One timeline record: a memory lifecycle event or a budget-plan delta. */
export const memoryEventSchema = {
  parse(raw) {
    if (raw === null || typeof raw !== 'object') throw new Error('memory event must be an object')
    const r = raw
    if (!isStr(r.id) || r.id === '') throw new Error('memory event id must be a non-empty string')
    if (!isStr(r.at)) throw new Error('memory event at must be a string')
    if (!EVENT_TYPES.includes(r.type)) throw new Error('memory event type is invalid')
    if (!EVENT_SCOPES.includes(r.scope)) throw new Error('memory event scope is invalid')
    if (!EVENT_SOURCES.includes(r.source)) throw new Error('memory event source is invalid')
    for (const field of ['sessionId', 'memoryId', 'text', 'actorSessionId', 'callId', 'rootCallId']) {
      if (!isStr(r[field])) throw new Error(`memory event ${field} must be a string`)
    }
    const numbers = {}
    for (const field of EVENT_NUMBERS) {
      const value = r[field] === undefined ? 0 : r[field]
      if (!Number.isFinite(value) || value < 0) throw new Error(`memory event ${field} must be a non-negative number`)
      numbers[field] = value
    }
    return {
      ...numbers,
      id: r.id,
      at: r.at,
      type: r.type,
      scope: r.scope,
      source: r.source,
      sessionId: r.sessionId,
      memoryId: r.memoryId,
      text: r.text,
      actorSessionId: r.actorSessionId,
      callId: r.callId,
      rootCallId: r.rootCallId,
    }
  },
}

/** Last observed baseline plan for one session, used to emit budget deltas. */
export const memoryPlanStateSchema = {
  parse(raw) {
    if (raw === null || typeof raw !== 'object') throw new Error('memory plan state must be an object')
    const r = raw
    if (!isStr(r.sessionId)) throw new Error('memory plan state sessionId must be a string')
    if (!isStr(r.signature) || r.signature === '') throw new Error('memory plan state signature must be a non-empty string')
    if (!isStr(r.at)) throw new Error('memory plan state at must be a string')
    const out = { sessionId: r.sessionId, signature: r.signature, at: r.at }
    for (const field of ['limit', 'used', 'included', 'omitted', 'paused']) {
      if (!Number.isFinite(r[field]) || r[field] < 0) throw new Error(`memory plan state ${field} must be a non-negative number`)
      out[field] = r[field]
    }
    return out
  },
}

export const memoryDomain = defineDomain({
  name: 'memory',
  version: 1,
  layout: 'per-record',
  tables: {
    entries: domainTable(memoryRecordSchema),
    events: domainTable(memoryEventSchema),
    plans: domainTable(memoryPlanStateSchema),
  },
})

const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex')

/** Plain, bounded text for a timeline row (the full record stays in entries). */
function timelineText(text) {
  const compact = String(text ?? '').replace(/\s+/g, ' ').trim()
  return compact.length > 160 ? `${compact.slice(0, 157)}…` : compact
}

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

export class MemoryService extends TypertRemoteService {
  static inject = ['storageDomain']

  /** Resolves to the open domain once storage is ready. */
  ready
  /** Open domain handle; assigned once `ready` settles. */
  _domain
  /** Latest admitted runtime-context memory snapshot per session (process-local). */
  _admitted
  /** Sessions already checked against the session log for an older admitted snapshot. */
  _admittedChecked
  /** In-flight session-log backfills, so concurrent polls share one read. */
  _backfillPending
  /** Monotonic change counter driving Memory strata's long-poll subscription. */
  _revision
  _revisionListeners
  _planNotePending

  constructor(ctx) {
    super(ctx, 'memory')
    this._admitted = new Map()
    this._admittedChecked = new Set()
    this._backfillPending = new Map()
    this._revision = 0
    this._revisionListeners = new Set()
    this._planNotePending = new Map()
    // Install the Remote markers (see markRemote). Endpoint names are prefixed
    // with `entry`/`entries`: the client's Remote namespace service already owns
    // `remove`, `has`, `install*`, and the reserved fields `ctx`/`methods`/
    // `name`/`namespace`, and a method sharing one of those names is refused
    // at mount ("method ... conflicts with its namespace service").
    markRemote(this, 'listGlobal', 'entriesGlobal')
    markRemote(this, 'listSession', 'entriesSession')
    markRemote(this, 'listTrash', 'entriesTrash')
    markRemote(this, 'save', 'entrySave')
    markRemote(this, 'setActive', 'entrySetActive')
    markRemote(this, 'remove', 'entryDelete')
    markRemote(this, 'restore', 'entryRestore')
    markRemote(this, 'purge', 'entryPurge')
    markRemote(this, 'pruneOrphans', 'pruneOrphans')
    this.ready = ctx.storageDomain.open(memoryDomain).then((domain) => {
      this._domain = domain
      return domain
    })
    ctx.effect(() => async () => {
      const domain = await this.ready.catch(() => undefined)
      await domain?.close()
    }, 'memory-manager: domain')
  }

  // --- internals ---------------------------------------------------------

  _table() {
    if (this._domain === undefined) throw new Error('memory storage is not open yet')
    return this._domain.table('entries')
  }

  _eventsTable() {
    if (this._domain === undefined) throw new Error('memory storage is not open yet')
    return this._domain.table('events')
  }

  _plansTable() {
    if (this._domain === undefined) throw new Error('memory storage is not open yet')
    return this._domain.table('plans')
  }

  /** Notify every waiting snapshot viewer after a durable or observed change. */
  _bumpRevision() {
    this._revision += 1
    for (const listener of [...this._revisionListeners]) {
      try { listener(this._revision) } catch { /* a waiter must not break a write */ }
    }
  }

  /**
   * Long-poll subscription primitive: resolve on the next revision bump or
   * after the timeout. Memory strata waits here between changes instead of
   * fetching the full preview on a fixed interval.
   */
  async waitForMemoryChange(afterRevision, timeoutMs) {
    await this.ready
    const after = Number.isFinite(afterRevision) ? afterRevision : -1
    if (this._revision !== after) return this._revision
    const waitMs = Number.isFinite(timeoutMs) ? Math.max(10, Math.min(30000, Math.floor(timeoutMs))) : 15000
    return new Promise((resolve) => {
      let settled = false
      const finish = (revision) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        this._revisionListeners.delete(onRevision)
        resolve(revision)
      }
      const onRevision = (revision) => finish(revision)
      const timer = setTimeout(() => finish(this._revision), waitMs)
      this._revisionListeners.add(onRevision)
    })
  }

  _view(record) {
    return { ...record }
  }

  _sorted(records) {
    return [...records].sort((a, b) =>
      b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id))
  }

  /** A record is live unless it sits in the trash. */
  _isLive(record) {
    return record.deletedAt === null || record.deletedAt === undefined
  }

  _listGlobal() {
    const out = []
    for (const [, record] of this._table().entries()) {
      if (record.scope === 'global' && this._isLive(record)) out.push(record)
    }
    return this._sorted(out)
  }

  _listSession(sessionId) {
    const out = []
    for (const [, record] of this._table().entries()) {
      if (record.scope === 'session' && record.sessionId === sessionId && this._isLive(record)) out.push(record)
    }
    return this._sorted(out)
  }

  /** Trashed records, most recently deleted first. */
  _listTrash() {
    const out = []
    for (const [, record] of this._table().entries()) {
      if (!this._isLive(record)) out.push(record)
    }
    return [...out].sort((a, b) =>
      String(b.deletedAt).localeCompare(String(a.deletedAt)) || a.id.localeCompare(b.id))
  }

  async _put(record) {
    await this._table().put(record.id, record)
    return this._view(record)
  }

  /**
   * Canonicalize stored text: unify line endings, collapse runs of spaces and
   * tabs, and trim each line. Newlines survive (a note may be a short list),
   * but stray spacing from copy-paste does not reach storage or the prompt.
   * @param {string} raw - text as typed.
   * @returns {string} normalized text.
   */
  _normalizeText(raw) {
    return raw
      .replace(/\r\n?/g, '\n')
      .split('\n')
      .map(line => line.replace(/[ \t]+/g, ' ').trim())
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim()
  }

  /**
   * Normalize memory text for duplicate detection: collapse whitespace, trim,
   * and compare case-insensitively. The panel and the agent routinely restate
   * the same fact ("I prefer Chinese" / "i prefer chinese "), and duplicated
   * entries cost tokens on every single request.
   * @param {string} text - raw entry text.
   * @returns {string} comparison key.
   */
  _dedupeKey(text) {
    return this._normalizeText(text).replace(/\s+/g, ' ').toLowerCase()
  }

  /** Find an existing live record in the same scope whose text says the same thing. */
  _findDuplicate(scope, sessionId, text) {
    const key = this._dedupeKey(text)
    for (const [, record] of this._table().entries()) {
      if (!this._isLive(record)) continue
      if (record.scope !== scope) continue
      if (scope === 'session' && record.sessionId !== sessionId) continue
      if (this._dedupeKey(record.text) === key) return record
    }
    return undefined
  }

  /** Validate and normalize one write request shared by the panel and the tool. */
  _buildRecord(entry, source, provenance = {}) {
    if (entry === null || typeof entry !== 'object') throw new Error('entry must be an object')
    const scope = entry.scope
    if (scope !== 'global' && scope !== 'session') throw new Error('scope must be "global" or "session"')
    const text = this._normalizeText(typeof entry.text === 'string' ? entry.text : '')
    if (text === '') throw new Error('text must be a non-empty string')
    if (text.length > MAX_TEXT) throw new Error(`text exceeds ${MAX_TEXT} characters`)
    const sessionId = scope === 'session' ? (typeof entry.sessionId === 'string' ? entry.sessionId : '') : ''
    if (scope === 'session' && sessionId === '') throw new Error('session scope requires sessionId')
    const now = new Date().toISOString()
    const byId = typeof entry.id === 'string' && entry.id !== '' ? this._table().get(entry.id) : undefined
    // Restating an existing fact updates it in place instead of adding a
    // near-identical row (an explicit id always wins).
    const existing = byId ?? this._findDuplicate(scope, sessionId, text)
    const prov = provenance !== null && typeof provenance === 'object' ? provenance : {}
    const fromAgent = source === 'agent'
    return memoryRecordSchema.parse({
      id: existing?.id ?? `mem-${randomUUID()}`,
      scope: existing?.scope ?? scope,
      sessionId: existing?.sessionId ?? sessionId,
      text,
      source: existing?.source ?? source,
      active: typeof entry.active === 'boolean' ? entry.active : (existing?.active ?? true),
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      deletedAt: null,
      sourceSessionId: existing?.sourceSessionId || (fromAgent ? String(prov.sessionId ?? '') : ''),
      sourceCallId: existing?.sourceCallId || (fromAgent ? String(prov.callId ?? '') : ''),
      sourceRootCallId: existing?.sourceRootCallId || (fromAgent ? String(prov.rootCallId ?? '') : ''),
    })
  }

  async _appendEvent(event) {
    const parsed = memoryEventSchema.parse(event)
    const events = this._eventsTable()
    await events.put(parsed.id, parsed)
    // The timeline is a bounded diagnostic ring, not an audit archive. Keep
    // the newest 1000 events after the table grows past 1500.
    const all = []
    for (const [, record] of events.entries()) all.push(record)
    if (all.length > 1500) {
      all.sort((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id))
      const doomed = all.slice(1000).map(record => record.id)
      await events.deleteMany(doomed)
    }
  }

  async _safeRecordEvent(record, type, actor = {}) {
    try {
      const agent = actor.source === 'agent'
      await this._appendEvent({
        id: `evt-${randomUUID()}`,
        at: new Date().toISOString(),
        type,
        scope: record.scope,
        source: agent ? 'agent' : 'user',
        sessionId: record.sessionId,
        memoryId: record.id,
        text: timelineText(record.text),
        actorSessionId: agent ? String(actor.sessionId ?? '') : '',
        callId: agent ? String(actor.callId ?? '') : '',
        rootCallId: agent ? String(actor.rootCallId ?? '') : '',
      })
    } catch {
      // A diagnostics failure must never fail the memory write itself.
    }
  }

  _listTimeline(sessionId) {
    const events = []
    for (const [, event] of this._eventsTable().entries()) {
      if (event.scope === 'global') events.push(event)
      else if (event.sessionId === sessionId) events.push(event)
      else continue
    }
    return [...events]
      .sort((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id))
      .slice(0, 80)
      .map(event => ({ ...event }))
  }

  _planSignatureOf(preview) {
    return digest({
      limit: preview.limit,
      used: preview.used,
      remaining: preview.remaining,
      counts: {
        injected: preview.counts.injected,
        budget: preview.counts.budget,
        paused: preview.counts.paused,
      },
      included: preview.entries
        .filter(entry => entry.status === 'injected')
        .map(entry => [entry.id, entry.chars]),
    })
  }

  _contentHash(preview) {
    const { generatedAt: _generatedAt, revision: _revision, contentHash: _contentHash, ...content } = preview
    return digest(content)
  }

  /** Serialize plan-state updates per session so concurrent snapshots cannot double-log. */
  _notePlan(sessionId, preview) {
    if (sessionId === '') return Promise.resolve()
    const pending = this._planNotePending.get(sessionId) ?? Promise.resolve()
    const next = pending.catch(() => {}).then(() => this._notePlanNow(sessionId, preview))
    const tracked = next.finally(() => {
      if (this._planNotePending.get(sessionId) === tracked) this._planNotePending.delete(sessionId)
    })
    this._planNotePending.set(sessionId, tracked)
    return tracked
  }

  async _notePlanNow(sessionId, preview) {
    const table = this._plansTable()
    const at = new Date().toISOString()
    const signature = this._planSignatureOf(preview)
    const previous = table.get(sessionId)
    const state = memoryPlanStateSchema.parse({
      sessionId, signature, at, limit: preview.limit, used: preview.used,
      included: preview.counts.injected, omitted: preview.counts.budget, paused: preview.counts.paused,
    })
    if (previous === undefined) {
      await table.put(sessionId, state)
      return
    }
    if (previous.signature === signature) return
    // The deterministic id makes the event idempotent if the plan-state write
    // fails after this append. The event is written before the new baseline so
    // a failed append never advances the baseline and silently loses the delta.
    const event = memoryEventSchema.parse({
      id: `evt-budget-${digest({ sessionId, before: previous.signature, after: signature }).slice(0, 32)}`,
      at, type: 'budget', scope: 'plan', source: 'system',
      sessionId, memoryId: '', text: '', actorSessionId: '', callId: '', rootCallId: '',
      limit: preview.limit,
      usedBefore: previous.used, usedAfter: preview.used,
      includedBefore: previous.included, includedAfter: preview.counts.injected,
      omittedBefore: previous.omitted, omittedAfter: preview.counts.budget,
      pausedBefore: previous.paused, pausedAfter: preview.counts.paused,
    })
    await this._appendEvent(event)
    await table.put(sessionId, state)
    this._bumpRevision()
  }

  // --- Remote methods (browser panel) -----------------------------------
  // Marked from the constructor via markRemote (see its doc comment).

  async listGlobal() {
    await this.ready
    return this._listGlobal().map(r => this._view(r))
  }

  async listSession(sessionId) {
    await this.ready
    if (typeof sessionId !== 'string' || sessionId === '') return []
    return this._listSession(sessionId).map(r => this._view(r))
  }

  /** Trashed entries, so a delete stays reversible from the panel. */
  async listTrash() {
    await this.ready
    return this._listTrash().map(r => this._view(r))
  }

  async save(entry) {
    await this.ready
    return this._saveEntry(entry, 'user', {})
  }

  async _saveEntry(entry, source, provenance) {
    const table = this._table()
    const record = this._buildRecord(entry, source, provenance)
    const previous = table.get(record.id)
    const saved = await this._put(record)
    let type = 'updated'
    if (previous === undefined) type = 'created'
    else if (!this._isLive(previous) && saved.deletedAt === null) type = 'restored'
    else if (previous.active !== saved.active) type = saved.active ? 'resumed' : 'paused'
    const actor = source === 'agent'
      ? {
        source: 'agent',
        sessionId: provenance && provenance.sessionId !== undefined ? String(provenance.sessionId) : '',
        callId: provenance && provenance.callId !== undefined ? String(provenance.callId) : '',
        rootCallId: provenance && provenance.rootCallId !== undefined ? String(provenance.rootCallId) : '',
      }
      : { source: 'user' }
    await this._safeRecordEvent(saved, type, actor)
    this._bumpRevision()
    return saved
  }

  async setActive(id, active) {
    await this.ready
    const record = this._table().get(id)
    if (record === undefined) throw new Error(`entry "${id}" not found`)
    const saved = await this._put(memoryRecordSchema.parse({
      ...record, active: active === true, updatedAt: new Date().toISOString(),
    }))
    if (record.active !== saved.active) await this._safeRecordEvent(saved, saved.active ? 'resumed' : 'paused', { source: 'user' })
    this._bumpRevision()
    return saved
  }

  /** Soft delete: the row moves to the trash and can be restored. */
  async remove(id) {
    await this.ready
    return this._removeEntry(id, { source: 'user' })
  }

  /** Agent tool delete: same soft delete, attributed to the invoking call. */
  async agentRemove(id, provenance = {}) {
    await this.ready
    return this._removeEntry(id, {
      source: 'agent',
      sessionId: provenance.sessionId !== undefined ? String(provenance.sessionId) : '',
      callId: provenance.callId !== undefined ? String(provenance.callId) : '',
      rootCallId: provenance.rootCallId !== undefined ? String(provenance.rootCallId) : '',
    })
  }

  async _removeEntry(id, actor) {
    const record = this._table().get(id)
    if (record === undefined) throw new Error(`entry "${id}" not found`)
    if (!this._isLive(record)) return { id, deleted: true }
    const now = new Date().toISOString()
    const saved = await this._put(memoryRecordSchema.parse({ ...record, deletedAt: now, updatedAt: now }))
    await this._safeRecordEvent(saved, 'trashed', actor)
    this._bumpRevision()
    return { id, deleted: true }
  }

  /** Bring one trashed entry back, keeping its original text and timestamps. */
  async restore(id) {
    await this.ready
    const record = this._table().get(id)
    if (record === undefined) throw new Error(`entry "${id}" not found`)
    const saved = await this._put(memoryRecordSchema.parse({ ...record, deletedAt: null, updatedAt: new Date().toISOString() }))
    await this._safeRecordEvent(saved, 'restored', { source: 'user' })
    this._bumpRevision()
    return saved
  }

  /** Remove one entry for good (trash rows, or a deliberate purge). */
  async purge(id) {
    await this.ready
    const record = this._table().get(id)
    const removed = await this._table().delete(id)
    if (!removed) throw new Error(`entry "${id}" not found`)
    if (record !== undefined) await this._safeRecordEvent(record, 'purged', { source: 'user' })
    this._bumpRevision()
    return { id, purged: true }
  }

  /**
   * Delete session-scoped entries whose Session no longer exists on disk.
   *
   * Archiving keeps a Session's log, so an archived Session is still "existing"
   * and its memory stays manageable; this targets rows left behind by a Session
   * that was actually deleted, which the panel can no longer reach.
   * @returns {Promise<{ removed: number, ids: string[], unavailable?: true }>}
   */
  async pruneOrphans() {
    await this.ready
    const persistence = this.ctx.get('sessionPersistence')
    if (persistence === undefined) return { removed: 0, ids: [], unavailable: true }
    const doomed = []
    for (const [key, record] of [...this._table().entries()]) {
      if (record.scope !== 'session') continue
      if (!this._isLive(record)) continue
      if (record.sessionId === '') { doomed.push(key); continue }
      let exists = true
      try {
        exists = (await persistence.stat(record.sessionId)) !== undefined
      } catch {
        // An unreadable store must not authorize deletions.
        exists = true
      }
      if (!exists) doomed.push(key)
    }
    if (doomed.length > 0) {
      await this._table().deleteMany(doomed)
      this._bumpRevision()
    }
    return { removed: doomed.length, ids: doomed }
  }

  // --- Operations shared with the agent tools ------------------------------

  /** Agent save: same validation as `save`, attributed to the agent. */
  async agentSave(entry, provenance = {}) {
    await this.ready
    return this._saveEntry(entry, 'agent', provenance)
  }

  /** Keyword search over active memory visible to one session. */
  async search(sessionId, query) {
    await this.ready
    const needle = String(query ?? '').trim().toLowerCase()
    const pool = []
    for (const [, record] of this._table().entries()) {
      if (!record.active || !this._isLive(record)) continue
      if (record.scope === 'global' || record.sessionId === sessionId) pool.push(record)
    }
    return this._sorted(pool.filter(r => needle === '' || r.text.toLowerCase().includes(needle)))
      .map(r => this._view(r))
  }

  /** Synchronous snapshot for the prompt context; empty while the domain opens. */
  activeFor(sessionId) {
    if (this._domain === undefined) return { global: [], session: [] }
    const global = []
    const session = []
    for (const [, record] of this._table().entries()) {
      if (!record.active || !this._isLive(record)) continue
      if (record.scope === 'global') global.push(record)
      else if (record.sessionId === sessionId) session.push(record)
    }
    return { global: this._sorted(global), session: this._sorted(session) }
  }

  /**
   * Remember the exact memory block from a newly admitted runtime-context
   * snapshot. Called by the context row on `session/event`; it is process-local
   * diagnostics, never persisted and never written into the Session log.
   */
  recordAdmittedInjection(sessionId, admitted) {
    const sid = typeof sessionId === 'string' ? sessionId : ''
    if (sid === '') return
    const text = admitted && typeof admitted.text === 'string' ? admitted.text : ''
    const summary = summarizeInjectedText(text)
    const time = admitted && Number.isFinite(admitted.time) ? admitted.time : Date.now()
    const record = {
      at: new Date(time).toISOString(),
      seq: admitted && Number.isFinite(admitted.seq) ? admitted.seq : null,
      text,
      lines: summary.lines,
      used: summary.used,
      count: summary.count,
    }
    // Refresh LRU position and cap the map so long-lived Hosts cannot grow it
    // without bound just by visiting many sessions.
    this._admittedChecked.delete(sid)
    this._admitted.delete(sid)
    this._admitted.set(sid, record)
    while (this._admitted.size > 200) {
      const oldest = this._admitted.keys().next()
      if (oldest.done) break
      this._admitted.delete(oldest.value)
      this._admittedChecked.delete(oldest.value)
    }
    this._bumpRevision()
  }

  _trimAdmittedChecked() {
    while (this._admittedChecked.size > 500) {
      const oldest = this._admittedChecked.values().next()
      if (oldest.done) break
      this._admittedChecked.delete(oldest.value)
    }
  }

  /**
   * A surface replacement (for example compaction) can remove the message
   * that carried the recorded snapshot. Mirror the runtime's invalidation so
   * content no longer in the model surface is not reported as current actual.
   */
  invalidateAdmittedInjection(sessionId, sourceSeqs) {
    const sid = typeof sessionId === 'string' ? sessionId : ''
    const current = this._admitted.get(sid)
    if (current === undefined) return
    if (current.seq === null || !Array.isArray(sourceSeqs) || !sourceSeqs.includes(current.seq)) return
    this._admitted.delete(sid)
    this._admittedChecked.add(sid)
    this._trimAdmittedChecked()
    this._bumpRevision()
  }

  /**
   * Best-effort backfill after a reload: the latest current-surface structured
   * runtime-context message already in a Session's log carries the actual
   * memory snapshot. Failures are not cached; concurrent polls share one read.
   * A live admission arriving during the read wins over the older snapshot.
   */
  async _backfillAdmitted(sessionId) {
    if (sessionId === '' || this._admitted.has(sessionId) || this._admittedChecked.has(sessionId)) return
    const query = this.ctx.get('sessionQuery')
    if (query === undefined || query === null || typeof query.readSurface !== 'function') return
    const pending = this._backfillPending.get(sessionId)
    if (pending !== undefined) return pending
    const task = (async () => {
      try {
        const surface = await query.readSurface(sessionId)
        if (this._admitted.has(sessionId)) return
        const events = surface && Array.isArray(surface.events) ? surface.events : []
        for (let i = events.length - 1; i >= 0; i--) {
          const admitted = readAdmittedMemory(events[i])
          if (admitted === null) continue
          if (admitted.legacy) break
          if (!this._admitted.has(sessionId)) this.recordAdmittedInjection(sessionId, admitted)
          break
        }
        if (!this._admitted.has(sessionId)) {
          this._admittedChecked.add(sessionId)
          this._trimAdmittedChecked()
        }
      } catch {
        // Failed reads are not cached; a later poll may retry.
      } finally {
        this._backfillPending.delete(sessionId)
      }
    })()
    this._backfillPending.set(sessionId, task)
    return task
  }

  _previewWithPaused(sessionId, pausedIds) {
    const sid = typeof sessionId === 'string' ? sessionId : ''
    const global = this._sorted(this._listGlobal())
    const session = this._sorted(this._listSession(sid))
    const disabled = new Set(Array.isArray(pausedIds) ? pausedIds : [])
    const known = new Set([...global, ...session].map((record) => record.id))
    for (const id of [...disabled]) if (typeof id !== 'string' || !known.has(id)) disabled.delete(id)
    const effective = (record) => (disabled.has(record.id) ? { ...record, active: false } : record)
    const plan = planInjection(session.map(effective), global.map(effective))
    const records = new Map()
    for (const record of [...global, ...session]) records.set(record.id, record)
    const entries = plan.entries.map((planned) => {
      const record = records.get(planned.id)
      return {
        ...(record === undefined ? {} : this._view(record)),
        ...planned,
        simulatedPaused: disabled.has(planned.id),
      }
    })
    const actual = this._admitted.get(sid)
    return {
      generatedAt: new Date().toISOString(),
      sessionId: sid,
      limit: plan.limit,
      used: plan.used,
      remaining: plan.remaining,
      contextText: plan.text,
      counts: {
        total: entries.length,
        active: plan.activeTotal,
        injected: plan.includedCount,
        budget: plan.omittedCount,
        paused: plan.pausedCount,
        simulatedPaused: disabled.size,
      },
      omittedNotice: plan.omittedNotice,
      simulated: disabled.size > 0,
      simulatedPausedIds: [...disabled],
      actual: actual === undefined ? null : { ...actual, lines: [...actual.lines] },
      entries,
    }
  }

  /**
   * Read-only preview of what the next admitted memory block will contain.
   * Uses the same planner as `renderContextText`. `actual` is the latest
   * committed runtime-context memory snapshot for this session, when one has
   * been admitted in this Host process.
   */
  async injectionPreview(sessionId) {
    await this.ready
    const sid = typeof sessionId === 'string' ? sessionId : ''
    await this._backfillAdmitted(sid)
    const preview = this._previewWithPaused(sid, [])
    // Capture the revision and timeline in the same synchronous turn as the
    // plan. Anything that lands while _notePlan awaits its durable writes must
    // stay newer than the returned revision so the next long-poll re-reads it.
    preview.revision = this._revision
    preview.timeline = this._listTimeline(sid)
    preview.contentHash = this._contentHash(preview)
    try { await this._notePlan(sid, preview) } catch { /* timeline hints must not break the preview */ }
    return preview
  }

  /** Read-only what-if: apply extra paused ids for planning, changing nothing. */
  async simulateInjection(sessionId, pausedIds) {
    await this.ready
    const sid = typeof sessionId === 'string' ? sessionId : ''
    await this._backfillAdmitted(sid)
    const preview = this._previewWithPaused(sid, pausedIds)
    preview.revision = this._revision
    preview.contentHash = this._contentHash(preview)
    return preview
  }
}

export default MemoryService
