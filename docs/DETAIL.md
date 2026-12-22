# Memory manager for DeepSeek Harness

A context-memory plugin with two scopes and an explicit management panel.

## What it does

- **Global memory** — facts about the user, their preferences, and long-lived project knowledge. Every session sees it.
- **Session memory** — notes scoped to the current session. Only that session sees it.

Both live in a durable storage domain (not the session log) and survive restarts.

## How memory reaches the model

Active (non-paused) entries are rendered into the **runtime context** on every model step
(`systemPrompt.context`), so the agent always knows what is remembered without spending
tokens on repeated instructions. A paused entry stays stored but is not injected.

The agent can also manage memory itself through three tools:

| Tool | Purpose |
|---|---|
| `memory_save` | Save a fact. `scope: "global"` or `scope: "session"`. |
| `memory_search` | Keyword search across global and session memory. |
| `memory_delete` | Delete an entry by id. |

## The panel

Click **Memory / 记忆** in the left sidebar (same level as **Plugins**). The page has two tabs:

- **Global memory** — add, edit, pause/resume, delete user-level facts.
- **Session memory** — the same for one session, chosen in the panel's session picker
  (the picker lists non-blank sessions, newest first). With no sessions, the tab asks you to
  open one first.

Every row shows its text, an **Active/Paused** badge, its source (you or the agent), when it was
last updated, a pause/resume switch, Edit, and Delete. Delete asks for a second confirmation on
the row itself.

Keys: **Ctrl+Enter** adds a memory or saves an edit; **Esc** cancels an edit.

## Storage

Records are stored through `ctx.storageDomain` in the `memory` domain (one JSON file per
record on the `json` backend, under `~/.dsh/storages/memory/entries/`). Deleting a record
deletes its file.

## Behaviour worth knowing

- **Restating a fact does not duplicate it.** Saving text that matches an existing entry in the
  same scope (ignoring case and spacing) updates that entry instead of adding a second row.
- **Text is normalized on write**: line endings unified, runs of spaces/tabs collapsed, lines
  trimmed. Line breaks are kept.
- **Deleting is reversible.** Delete moves an entry to the **trash** and offers an undo for ten
  seconds; the trash button on the page lists deleted entries with *Restore* and *Delete forever*.
  Trashed entries are never injected and never returned by search.
- **Injection is budgeted.** At most 4000 characters of active memory enter one model step;
  global entries are placed first. The budget counts each rendered line, including its `- `
  prefix and newline. A long entry that does not fit is skipped, while a later shorter entry
  may still fit; every skipped entry is reported by a short note telling the agent to use
  `memory_search`.
- **Paused entries stay stored, but are invisible to the model.** They are not injected and
  `memory_search` does not return them. Re-enable an entry in this panel to make it available
  again.
- **Orphaned session memory can be cleaned up.** The Session tab's *Clean orphaned* action removes
  session entries whose Session no longer exists. Archived sessions still exist, so their memory
  is kept and stays manageable.

## Seeing what enters the next model call

The companion **Memory strata** plugin (package `dsh-memory-strata-view`) reads the same injection
plan through `injectionPreview(sessionId)` and shows it as a read-only page: which entries enter
the next model-call preview, which active entries did not fit, which are paused, and why.
The prompt renderer and that page both use `planner.js`, so the preview cannot drift from the
actual budget rules.

`simulateInjection(sessionId, pausedIds)` is a read-only what-if built on the same planner; it
changes no records. The context row also reads the committed runtime-context snapshot's
`memory:entries` section from `session/event` and passes it to `recordAdmittedInjection`, which
lets Memory strata show the latest actual block beside the preview. If the process has no
snapshot yet, `injectionPreview` makes one best-effort backfill from the session's current
surface (when `sessionQuery` is available); failed reads are retried, concurrent polls share one
read, and a live admission arriving during the read wins. A replacement event that removes the
snapshot's message invalidates it, so the page does not present a compacted-away snapshot as
current actual. Legacy snapshots without structured `sections` are not treated as empty memory.
If Memory strata is installed, open it from the left sidebar; memory editing remains in this
panel.

## Provenance, timeline, and the change feed

Records written by the agent's `memory_save` tool now also carry `sourceSessionId`,
`sourceCallId`, and `sourceRootCallId`. Records written before these optional fields existed
parse with empty strings and are presented as an unknown legacy origin. These fields describe
where the memory was first saved. Timeline events store the current actor separately: agent
save/delete calls carry their session and call id; panel pause/resume/delete actions are
recorded as user actions.

The memory storage domain gains two additive tables at the same version: `events` stores the
lifecycle timeline (created, updated, paused, resumed, trashed, restored, purged) and observed
budget-plan changes, while `plans` stores the last baseline signature per session so the same
plan is not logged twice. The budget event compares the previous baseline's used/included/
omitted counts with the current preview. Global memory events are visible in every session's
timeline; session events stay scoped to that session. The events table is capped to a bounded
window (about the newest 1000 records).

`revision` is a process-local monotonic counter bumped after memory writes, actual-snapshot
admission/invalidation, and budget events. `waitForMemoryChange(afterRevision, timeoutMs)`
resolves on the next bump or timeout so Memory strata can long-poll without fetching the full
preview at a fixed cadence. The preview response also carries a content hash over the rendered
content and timeline, which lets the client skip re-rendering when another session's change did
not affect this session. A preview captures its revision and timeline in the same synchronous
turn as the plan before any plan-note write awaits, so a concurrent write is never hidden behind
a newer returned revision. Budget events use deterministic ids and are written before the new
baseline, keeping a failed append retryable.

## Maintenance

```sh
npm run check   # contract check: endpoint names, reserved names, strings, exports
npm test        # behaviour suite (needs the DSH runtime to read app.asar)
```

`check-contract.mjs` verifies the contracts that are otherwise only discovered in the browser:

- every Host `@Remote` export name matches a client descriptor method;
- no endpoint reuses a name the Remote namespace service owns (`remove`, `has`, `install*`) or a
  reserved field (`ctx`, `methods`, `name`, `namespace`) — a collision aborts `$mount` with
  "method … conflicts with its namespace service";
- every `t('key')` the panel uses exists in both bundled dictionaries;
- the manifest exposes `./client`, `./context` and the host entry.

`npm test` runs `test/*.test.mjs` against the installed DSH packages (dedupe, scoping, pause,
soft delete/restore/purge, orphan pruning, validation, context budget). It rewrites the two
import specifiers to `app.asar` URLs, so run it from a DSH shell where `DSH_NODE_EXECUTABLE` is
set; point `MEMORY_TEST_DSH_MODULES` at a different `@deepseek-ai` directory to test elsewhere.

## Limitations (first version)

- No automatic extraction: the agent saves memory only when it decides to call `memory_save`,
  or you add it in the panel.
- Search is a case-insensitive keyword match over entry text, not semantic search.
- Trash has no retention policy: permanent deletion is manual.
- Memory is per Harness profile, not per workspace.
