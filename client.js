/**
 * dsh-context-memory-manager — browser half.
 *
 * Mounts the `memory` Remote namespace from hand-written strict descriptors
 * (the Host methods are plain `@Remote` markers served in SRC mode), then
 * contributes a sidebar row (`sidebar.panellist`) and its center page
 * (`main`): Global memory + Session memory tabs with add / edit / pause /
 * delete, a keyword filter, and a session picker for the session tab.
 *
 * Styling uses only `--dsw-alias-*` theme tokens; all visible text goes
 * through `ctx.locale` (the `t` prop injected by `locale: NS`).
 */
window.__ModuleLoader__.load({
  id: 'dsh-context-memory-manager',
  factory(require) {
    'use strict'
    var React = require('react')
    var h = React.createElement
    var useState = React.useState
    var useEffect = React.useEffect
    var useMemo = React.useMemo
    var useCallback = React.useCallback
    var useRef = React.useRef

    var NS = 'memory'
    var PANEL_ID = 'memory'
    var PKG = 'dsh-context-memory-manager'

    // ---------------------------------------------------------------------
    // Hand-written strict descriptors for the Host's SRC-mode `@Remote`
    // methods. The client never executes these schemas (the Host validates);
    // $mount only requires `mode: 'strict'` plus a `create()` factory.
    // ---------------------------------------------------------------------
    function codec(typeSymbol) {
      // The client mount requires `mode: 'strict'` plus a `create()` factory;
      // the Host validates every argument, so a pass-through parser suffices.
      return {
        mode: 'strict',
        typeSymbol: typeSymbol,
        create: function () { return { parse: function (v) { return v } } },
      }
    }
    function param(name, typeSymbol) {
      return { name: name, wire: name, source: 'json', codec: codec(typeSymbol) }
    }
    // Endpoint names mirror the Host's `@Remote(...)` export names. They are
    // deliberately prefixed: the client Remote namespace service already owns
    // `remove`, `has`, `install*` and the reserved fields `ctx`/`methods`/
    // `name`/`namespace`, and a method sharing any of those is refused at mount.
    var TYPERT_REMOTE = {
      package: PKG,
      descriptors: [
        {
          id: PKG + '#memory/entriesGlobal', service: 'memory', namespace: 'memory', method: 'entriesGlobal',
          invocation: { kind: 'direct' }, parameters: [],
          result: codec(PKG + '/types#MemoryRecord[]'),
        },
        {
          id: PKG + '#memory/entriesSession', service: 'memory', namespace: 'memory', method: 'entriesSession',
          invocation: { kind: 'direct' }, parameters: [param('sessionId', PKG + '/types#SessionId')],
          result: codec(PKG + '/types#MemoryRecord[]'),
        },
        {
          id: PKG + '#memory/entrySave', service: 'memory', namespace: 'memory', method: 'entrySave',
          invocation: { kind: 'direct' }, parameters: [param('entry', PKG + '/types#MemoryEntry')],
          result: codec(PKG + '/types#MemoryRecord'),
        },
        {
          id: PKG + '#memory/entrySetActive', service: 'memory', namespace: 'memory', method: 'entrySetActive',
          invocation: { kind: 'direct' },
          parameters: [param('id', PKG + '/types#MemoryId'), param('active', PKG + '/types#boolean')],
          result: codec(PKG + '/types#MemoryRecord'),
        },
        {
          id: PKG + '#memory/entriesTrash', service: 'memory', namespace: 'memory', method: 'entriesTrash',
          invocation: { kind: 'direct' }, parameters: [],
          result: codec(PKG + '/types#MemoryRecord[]'),
        },
        {
          id: PKG + '#memory/entryDelete', service: 'memory', namespace: 'memory', method: 'entryDelete',
          invocation: { kind: 'direct' }, parameters: [param('id', PKG + '/types#MemoryId')],
          result: codec(PKG + '/types#RemoveResult'),
        },
        {
          id: PKG + '#memory/entryRestore', service: 'memory', namespace: 'memory', method: 'entryRestore',
          invocation: { kind: 'direct' }, parameters: [param('id', PKG + '/types#MemoryId')],
          result: codec(PKG + '/types#MemoryRecord'),
        },
        {
          id: PKG + '#memory/entryPurge', service: 'memory', namespace: 'memory', method: 'entryPurge',
          invocation: { kind: 'direct' }, parameters: [param('id', PKG + '/types#MemoryId')],
          result: codec(PKG + '/types#PurgeResult'),
        },
        {
          id: PKG + '#memory/pruneOrphans', service: 'memory', namespace: 'memory', method: 'pruneOrphans',
          invocation: { kind: 'direct' }, parameters: [],
          result: codec(PKG + '/types#PruneResult'),
        },
      ],
    }

    // ---------------------------------------------------------------------
    // Styles (theme tokens only)
    // ---------------------------------------------------------------------
    var CSS = [
      '.mm-page{display:flex;flex-direction:column;height:100%;min-height:0;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-base)}',
      '.mm-header{padding:20px 24px 12px;border-bottom:1px solid var(--dsw-alias-border-l2)}',
      '.mm-title{font-size:18px;font-weight:600;margin:0;color:var(--dsw-alias-label-primary)}',
      '.mm-subtitle{margin:4px 0 0;font-size:13px;color:var(--dsw-alias-label-secondary)}',
      '.mm-tabs{display:flex;gap:4px;padding:12px 24px 0}',
      '.mm-tab{padding:8px 12px;border:1px solid transparent;border-radius:8px;background:transparent;color:var(--dsw-alias-label-secondary);font-size:13px;cursor:pointer}',
      '.mm-tab:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}',
      '.mm-tab[data-active="true"]{background:var(--dsw-alias-interactive-bg-active);color:var(--dsw-alias-label-primary);border-color:var(--dsw-alias-border-selected)}',
      '.mm-toolbar{display:flex;align-items:center;gap:8px;padding:12px 24px 0;flex-wrap:wrap}',
      '.mm-search{flex:1 1 200px;min-width:160px;padding:6px 10px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font-size:13px}',
      '.mm-search:focus{outline:none;border-color:var(--dsw-alias-border-l4)}',
      '.mm-select{padding:6px 10px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font-size:13px;max-width:280px}',
      '.mm-stats{font-size:12px;color:var(--dsw-alias-label-tertiary);margin-left:auto}',
      '.mm-composer{display:flex;gap:8px;padding:12px 24px 0;align-items:flex-start}',
      '.mm-textarea{flex:1;min-height:64px;resize:vertical;padding:8px 10px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font-size:13px;font-family:inherit}',
      '.mm-textarea:focus{outline:none;border-color:var(--dsw-alias-border-l4)}',
      '.mm-list{flex:1;min-height:0;overflow:auto;padding:12px 24px 24px;display:flex;flex-direction:column;gap:8px}',
      '.mm-card{display:flex;gap:12px;align-items:flex-start;padding:12px 14px;border-radius:10px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2)}',
      '.mm-card[data-inactive="true"]{opacity:.7}',
      '.mm-card-body{flex:1;min-width:0;display:flex;flex-direction:column;gap:6px}',
      '.mm-text{margin:0;font-size:14px;line-height:1.5;white-space:pre-wrap;word-break:break-word;color:var(--dsw-alias-label-primary)}',
      '.mm-meta{display:flex;gap:8px;font-size:12px;color:var(--dsw-alias-label-tertiary);flex-wrap:wrap;align-items:center}',
      '.mm-badge{padding:1px 7px;border-radius:999px;border:1px solid var(--dsw-alias-border-l2);font-size:11px;color:var(--dsw-alias-label-secondary)}',
      '.mm-badge[data-state="on"]{border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-brand-primary)}',
      '.mm-actions{display:flex;gap:6px;align-items:center;margin-left:auto}',
      '.mm-btn{padding:5px 10px;border-radius:6px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font-size:12px;cursor:pointer}',
      '.mm-btn:hover{background:var(--dsw-alias-interactive-bg-hover)}',
      '.mm-btn:focus-visible{outline:2px solid var(--dsw-alias-border-l4);outline-offset:1px}',
      '.mm-btn:disabled{opacity:.5;cursor:default}',
      '.mm-btn[data-variant="primary"]{background:var(--dsw-alias-interactive-bg-active);border-color:var(--dsw-alias-border-l3)}',
      '.mm-btn[data-variant="danger"]{color:var(--dsw-alias-state-error-primary);border-color:var(--dsw-alias-border-l2)}',
      '.mm-btn[data-variant="danger"][data-confirm="true"]{background:var(--dsw-alias-state-error-primary);border-color:var(--dsw-alias-state-error-primary);color:var(--dsw-alias-bg-base)}',
      '.mm-switch{position:relative;width:32px;height:18px;border-radius:999px;border:1px solid var(--dsw-alias-border-l3);background:var(--dsw-alias-bg-layer-1);cursor:pointer;padding:0;flex:none}',
      '.mm-switch[aria-checked="true"]{background:var(--dsw-alias-brand-primary);border-color:var(--dsw-alias-brand-primary)}',
      '.mm-switch::after{content:"";position:absolute;top:2px;left:2px;width:12px;height:12px;border-radius:50%;background:var(--dsw-alias-switch-thumb);transition:transform 120ms ease}',
      '.mm-switch[aria-checked="true"]::after{transform:translateX(14px)}',
      '.mm-switch:focus-visible{outline:2px solid var(--dsw-alias-border-l4);outline-offset:2px}',
      '.mm-empty{padding:32px 24px;text-align:center;color:var(--dsw-alias-label-tertiary);font-size:13px}',
      '.mm-notice{margin:0 24px 12px;padding:8px 12px;border-radius:8px;font-size:12px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-secondary)}',
      '.mm-notice[data-tone="error"]{color:var(--dsw-alias-state-error-primary);border-color:var(--dsw-alias-state-error-primary)}',
      '.mm-hint{font-size:11px;color:var(--dsw-alias-label-tertiary);margin:6px 0 0;padding:0 24px}',
    ].join('\n')

    // ---------------------------------------------------------------------
    // Helpers
    // ---------------------------------------------------------------------
    function fmtDate(iso) {
      if (typeof iso !== 'string') return ''
      try {
        var d = new Date(iso)
        if (Number.isNaN(d.getTime())) return iso
        return d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
      } catch (e) { return iso }
    }

    function unwrap(result) {
      if (!result.ok) throw new Error(result.error.code + ': ' + result.error.message)
      return result.value
    }

    function Styles() {
      return h('style', null, CSS)
    }

    // Sidebar icon: a flat closed book with a bookmark ribbon. Drawn in
    // `currentColor` with no gradient id, so the row can mount it twice (row and
    // More menu) without a duplicate-id clash, and it inherits the row's color
    // and selected state the way the host's own glyphs do.
    function MemoryIcon(props) {
      var size = typeof props.size === 'number' ? props.size : 20
      var dim = props.active === false ? 0.75 : 1
      return h('svg', { width: size, height: size, viewBox: '0 0 36 36', 'aria-hidden': true, style: { display: 'block', opacity: dim } },
        h('path', { d: 'M7 9.5A2.5 2.5 0 0 1 9.5 7H26v22H9.5A2.5 2.5 0 0 1 7 26.5z', fill: 'currentColor' }),
        h('path', { d: 'M26 7h1.5A1.5 1.5 0 0 1 29 8.5v19a1.5 1.5 0 0 1-1.5 1.5H26z', fill: 'currentColor', fillOpacity: 0.55 }),
        h('rect', { x: 10, y: 10, width: 13, height: 16, rx: 1, fill: 'var(--dsw-alias-bg-base)' }),
        h('path', { d: 'M12.5 14h8M12.5 17h8M12.5 20h5', stroke: 'currentColor', strokeOpacity: 0.55, strokeWidth: 1.2, strokeLinecap: 'round', fill: 'none' }),
        h('path', { d: 'M19 10v8l-2.5-2-2.5 2v-8z', fill: 'currentColor', fillOpacity: 0.85 }),
      )
    }

    // ---------------------------------------------------------------------
    // One memory row
    // ---------------------------------------------------------------------
    function MemoryCard(props) {
      var record = props.record
      var t = props.t
      var st = useState(false)
      var editing = st[0], setEditing = st[1]
      var sd = useState(record.text)
      var draft = sd[0], setDraft = sd[1]
      var sb = useState(false)
      var busy = sb[0], setBusy = sb[1]
      var sc = useState(false)
      var confirming = sc[0], setConfirming = sc[1]
      var editBtn = useRef(null)
      useEffect(function () { setDraft(record.text) }, [record.text])

      function commit() {
        var text = draft.trim()
        if (text === '' || text === record.text) { setEditing(false); if (editBtn.current) editBtn.current.focus(); return }
        setBusy(true)
        Promise.resolve(props.onSave({ id: record.id, scope: record.scope, sessionId: record.sessionId, text }))
          .then(function (ok) {
            // Keep the editor open on failure so the text is not lost.
            if (ok === false) return
            setEditing(false)
            if (editBtn.current) editBtn.current.focus()
          })
          .finally(function () { setBusy(false) })
      }

      function cancelEdit() {
        setDraft(record.text)
        setEditing(false)
        if (editBtn.current) editBtn.current.focus()
      }

      function onEditorKey(e) {
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); commit() }
        if (e.key === 'Escape') { e.preventDefault(); cancelEdit() }
      }

      var body
      if (editing) {
        body = [
          h('textarea', { key: 'ta', className: 'mm-textarea', value: draft, autoFocus: true, maxLength: 2000,
            onChange: function (e) { setDraft(e.target.value) }, onKeyDown: onEditorKey }),
          h('div', { key: 'a', className: 'mm-actions', style: { marginLeft: 0 } },
            h('button', { className: 'mm-btn', 'data-variant': 'primary', disabled: busy, onClick: commit }, t('saveButton')),
            h('button', { className: 'mm-btn', disabled: busy, onClick: cancelEdit }, t('cancelButton')),
          ),
        ]
      } else {
        body = [
          h('p', { key: 'tx', className: 'mm-text' }, record.text),
          h('div', { key: 'm', className: 'mm-meta' },
            h('span', { className: 'mm-badge', 'data-state': record.active ? 'on' : 'off' }, t(record.active ? 'enabled' : 'disabled')),
            h('span', { className: 'mm-badge' }, record.source === 'agent' ? t('sourceAgent') : t('sourceUser')),
            h('span', null, t('updatedAt', { date: fmtDate(record.updatedAt) })),
          ),
        ]
      }

      return h('div', { className: 'mm-card', 'data-inactive': record.active ? 'false' : 'true' },
        h('div', { className: 'mm-card-body' }, body),
        h('div', { className: 'mm-actions' },
          h('button', {
            type: 'button', className: 'mm-switch', role: 'switch',
            'aria-checked': record.active,
            'aria-label': t('enableLabel'),
            title: record.active ? t('enabled') : t('disabled'),
            onClick: function () { props.onToggle(record) },
          }),
          editing ? null : h('button', {
            ref: editBtn, className: 'mm-btn',
            onClick: function () { setEditing(true) },
          }, t('editButton')),
          h('button', {
            className: 'mm-btn', 'data-variant': 'danger', 'data-confirm': confirming ? 'true' : 'false',
            disabled: busy || editing,
            onClick: function () {
              if (!confirming) { setConfirming(true); return }
              setConfirming(false)
              props.onDelete(record)
            },
          }, confirming ? t('deleteConfirm') : t('deleteButton')),
          confirming
            ? h('button', { className: 'mm-btn', onClick: function () { setConfirming(false) } }, t('cancelButton'))
            : null,
        ),
      )
    }

    // ---------------------------------------------------------------------
    // The page
    // ---------------------------------------------------------------------
    function MemoryPage(props) {
      // Mount state is a tiny observable owned by `apply`: the page renders as
      // soon as the UI is registered and fills in once (or if) the Remote
      // namespace finishes mounting. `props.ns` still wins when supplied.
      var mount = props.mount
      var snap = mount ? mount.get() : { ns: props.ns || null, error: props.mountError || null }
      var ns = props.ns || snap.ns
      var st = useState(0)
      var bump = st[1]
      useEffect(function () {
        if (!mount) return undefined
        return mount.subscribe(function () { bump(function (n) { return n + 1 }) })
      }, [])
      // The renderer injects `t` only when the locale namespace resolved; fall
      // back to the built-in dictionaries so the page never renders bare keys.
      var t = typeof props.t === 'function'
        ? props.t
        : function (key, params) {
          var table = zh[key] !== undefined ? zh : en
          var template = table[key] !== undefined ? table[key] : key
          if (!params) return template
          return template.replace(/\{(\w+)\}/g, function (m, name) {
            return Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : m
          })
        }
      var useSessions = typeof props.useSessions === 'function'
        ? props.useSessions
        : function (select) { return select ? select({ ids: [], byId: {} }) : { ids: [], byId: {} } }
      var st = useState('global'), tab = st[0], setTab = st[1]
      var sg = useState([]), globalEntries = sg[0], setGlobalEntries = sg[1]
      var ss = useState([]), sessionEntries = ss[0], setSessionEntries = ss[1]
      var si = useState(undefined), sessionId = si[0], setSessionId = si[1]
      var sq = useState(''), query = sq[0], setQuery = sq[1]
      var sd = useState(''), draft = sd[0], setDraft = sd[1]
      var sn = useState(undefined), notice = sn[0], setNotice = sn[1]
      var sl = useState(true), loading = sl[0], setLoading = sl[1]
      var sr = useState(0), retry = sr[0], setRetry = sr[1]
      var sa = useState(false), adding = sa[0], setAdding = sa[1]
      var sty = useState(false), trashOpen = sty[0], setTrashOpen = sty[1]
      var str2 = useState([]), trash = str2[0], setTrash = str2[1]
      var su = useState(undefined), undo = su[0], setUndo = su[1]
      var undoTimer = useRef(null)
      useEffect(function () {
        return function () { if (undoTimer.current) clearTimeout(undoTimer.current) }
      }, [])

      // The translator identity is not guaranteed stable across renders, so the
      // loader reads it through a ref instead of depending on it (a new `t`
      // would otherwise refetch the whole list on every render).
      var tRef = useRef(t)
      useEffect(function () { tRef.current = t }, [t])
      var genRef = useRef(0)

      var sessionsSnapshot = useSessions(function (s) { return s })
      var sessionRows = useMemo(function () {
        var s = sessionsSnapshot
        var ids = (s && Array.isArray(s.ids)) ? s.ids : []
        var byId = (s && s.byId) ? s.byId : {}
        return ids.map(function (id) { return byId[id] })
          .filter(Boolean)
          .filter(function (r) { return r.parentId === undefined && r.origin !== 'subagent' })
          .sort(function (a, b) { return (b.updatedAt || 0) - (a.updatedAt || 0) })
      }, [sessionsSnapshot])

      useEffect(function () {
        if (sessionId !== undefined && sessionRows.some(function (r) { return r.id === sessionId })) return
        var pick = null
        for (var i = 0; i < sessionRows.length; i++) { if (!sessionRows[i].blank) { pick = sessionRows[i]; break } }
        if (pick === null && sessionRows.length > 0) pick = sessionRows[0]
        setSessionId(pick ? pick.id : undefined)
      }, [sessionRows, sessionId])

      var load = useCallback(function () {
        if (!ns) return Promise.resolve()
        // A generation token keeps a slower earlier read from overwriting rows
        // that belong to a newer selection.
        var gen = ++genRef.current
        setLoading(true)
        var sess = sessionId === undefined
          ? Promise.resolve({ ok: true, value: [] })
          : ns.entriesSession(sessionId)
        return Promise.all([ns.entriesGlobal(), sess, ns.entriesTrash()]).then(function (r) {
          if (gen !== genRef.current) return
          setGlobalEntries(unwrap(r[0]))
          setSessionEntries(unwrap(r[1]))
          setTrash(unwrap(r[2]))
          setNotice(undefined)
        }).catch(function (e) {
          if (gen !== genRef.current) return
          setNotice({ tone: 'error', text: tRef.current('loadError'), retryLoad: true })
        }).finally(function () {
          if (gen === genRef.current) setLoading(false)
        })
      }, [ns, sessionId])

      useEffect(function () { void load() }, [load, retry])

      var rows = tab === 'global' ? globalEntries : sessionEntries
      var filtered = useMemo(function () {
        var q = query.trim().toLowerCase()
        return q === '' ? rows : rows.filter(function (r) { return r.text.toLowerCase().indexOf(q) >= 0 })
      }, [rows, query])
      var activeCount = rows.filter(function (r) { return r.active }).length

      // All hooks above run unconditionally; only now may the page branch.
      if (!ns) {
        return h('div', { className: 'mm-page' },
          h(Styles, { key: 'css' }),
          h('header', { key: 'hd', className: 'mm-header' },
            h('h1', { className: 'mm-title' }, t('title')),
            h('p', { className: 'mm-subtitle' }, t('subtitle'))),
          snap.error
            ? h('div', { key: 'err', className: 'mm-notice', 'data-tone': 'error', role: 'alert', style: { margin: '16px 24px' } },
              h('strong', null, t('mountErrorTitle')),
              h('pre', { style: { whiteSpace: 'pre-wrap', margin: '8px 0 0', fontSize: 12, fontFamily: 'inherit' } },
                String(snap.error)))
            : h('div', { key: 'wait', className: 'mm-empty', role: 'status' }, t('connecting')),
        )
      }

      // Strip the internal `memory:` prefix so users read a plain sentence.
      function clean(e) {
        var message = e instanceof Error ? e.message : String(e)
        return message.replace(/^memory:\s*/, '')
      }
      function run(op, errorKey) {
        return op().then(function () { return load() }).then(function () { return true })
          .catch(function (e) {
            setNotice({ tone: 'error', text: t(errorKey) + ': ' + clean(e) })
            return false
          })
      }
      function add() {
        var text = draft.trim()
        if (text === '') return
        if (tab === 'session' && sessionId === undefined) return
        if (adding) return
        setAdding(true)
        run(function () { return ns.entrySave({ scope: tab, sessionId: tab === 'session' ? sessionId : undefined, text: text }).then(unwrap) }, 'saveError')
          .then(function (ok) { if (ok) setDraft('') })
          .finally(function () { setAdding(false) })
      }
      function toggle(record) {
        return run(function () { return ns.entrySetActive(record.id, !record.active).then(unwrap) }, 'saveError')
      }
      /** Soft delete, then offer an undo for a few seconds. */
      function remove(record) {
        return run(function () { return ns.entryDelete(record.id).then(unwrap) }, 'deleteError')
          .then(function (ok) {
            if (!ok) return ok
            setUndo({ id: record.id, text: record.text })
            if (undoTimer.current) clearTimeout(undoTimer.current)
            undoTimer.current = setTimeout(function () { setUndo(undefined) }, 10000)
            return ok
          })
      }
      function undoDelete() {
        if (undo === undefined) return undefined
        var id = undo.id
        setUndo(undefined)
        if (undoTimer.current) clearTimeout(undoTimer.current)
        return run(function () { return ns.entryRestore(id).then(unwrap) }, 'restoreError')
      }
      function purge(record) {
        return run(function () { return ns.entryPurge(record.id).then(unwrap) }, 'purgeError')
      }
      /** Drop session memory whose Session no longer exists on disk. */
      function prune() {
        return ns.pruneOrphans().then(function (result) {
          var value = unwrap(result)
          return load().then(function () {
            setNotice({
              tone: 'info',
              text: value.unavailable === true
                ? t('pruneUnavailable')
                : value.removed > 0 ? t('pruneResult', { count: value.removed }) : t('pruneNone'),
            })
          })
        }).catch(function (e) {
          setNotice({ tone: 'error', text: t('pruneError') + ': ' + clean(e) })
        })
      }
      function saveEdit(entry) {
        return run(function () { return ns.entrySave(entry).then(unwrap) }, 'saveError')
      }

      var children = [
        h(Styles, { key: 'css' }),
        h('header', { key: 'hd', className: 'mm-header' },
          h('h1', { className: 'mm-title' }, t('title')),
          h('p', { className: 'mm-subtitle' }, t('subtitle'))),
        h('div', { key: 'tabs', className: 'mm-tabs', role: 'tablist' },
          h('button', { role: 'tab', 'aria-selected': tab === 'global', className: 'mm-tab', 'data-active': tab === 'global', onClick: function () { setTab('global') } }, t('globalTab')),
          h('button', { role: 'tab', 'aria-selected': tab === 'session', className: 'mm-tab', 'data-active': tab === 'session', onClick: function () { setTab('session') } }, t('sessionTab'))),
      ]

      if (notice !== undefined) {
        children.push(h('div', { key: 'n', className: 'mm-notice', 'data-tone': notice.tone, role: 'status', 'aria-live': 'polite' },
          notice.text,
          // Retry only re-reads; a failed save or delete is retried at the row
          // that owns it, never by refetching the list.
          notice.retryLoad
            ? h('button', { className: 'mm-btn', style: { marginLeft: 8 }, onClick: function () { setRetry(retry + 1) } }, t('retryButton'))
            : null))
      }

      if (undo !== undefined) {
        children.push(h('div', { key: 'undo', className: 'mm-notice', role: 'status', 'aria-live': 'polite' },
          t('deletedNotice'),
          h('button', { className: 'mm-btn', style: { marginLeft: 8 }, onClick: function () { void undoDelete() } }, t('undoButton'))))
      }

      if (tab === 'session' && sessionRows.length > 0) {
        var options = sessionRows.map(function (r) {
          var label = r.displayTitle || r.id
          return h('option', { key: r.id, value: r.id }, label + ' · ' + fmtDate(new Date(r.updatedAt || 0).toISOString()))
        })
        children.push(h('div', { key: 'picker', className: 'mm-toolbar' },
          h('label', { className: 'mm-meta', htmlFor: 'mm-session' }, t('scopeLabel')),
          h('select', { id: 'mm-session', className: 'mm-select', value: sessionId === undefined ? '' : sessionId,
            onChange: function (e) { setSessionId(e.target.value === '' ? undefined : e.target.value) } }, options),
          h('button', { className: 'mm-btn', onClick: function () { void prune() }, title: t('pruneHint') }, t('pruneButton'))))
      }

      if (tab === 'session' && sessionId === undefined) {
        children.push(h('div', { key: 'na', className: 'mm-empty' }, t('sessionUnavailable')))
      } else {
        children.push(
          h('div', { key: 'composer', className: 'mm-composer' },
            h('textarea', { className: 'mm-textarea', value: draft, maxLength: 2000, disabled: adding,
              placeholder: tab === 'global' ? t('addPlaceholderGlobal') : t('addPlaceholderSession'),
              onChange: function (e) { setDraft(e.target.value) },
              onKeyDown: function (e) { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); add() } } }),
            h('button', { className: 'mm-btn', 'data-variant': 'primary', disabled: draft.trim() === '' || adding, onClick: add }, t('addButton'))),
          h('p', { key: 'hint', className: 'mm-hint' }, t('toggleHint')),
          h('div', { key: 'bar', className: 'mm-toolbar' },
            h('input', { className: 'mm-search', value: query, placeholder: t('searchPlaceholder'), 'aria-label': t('searchPlaceholder'),
              onChange: function (e) { setQuery(e.target.value) } }),
            h('button', {
              className: 'mm-btn', 'data-variant': trashOpen ? 'primary' : undefined,
              onClick: function () { setTrashOpen(!trashOpen) },
            }, t('trashButton', { count: trash.length })),
            h('span', { className: 'mm-stats' }, t(tab === 'global' ? 'statsGlobal' : 'statsSession', { count: rows.length, active: activeCount }))),
          trashOpen
            ? h('div', { key: 'list', className: 'mm-list' },
              trash.length === 0
                ? h('div', { className: 'mm-empty' }, t('trashEmpty'))
                : null,
              trash.map(function (record) {
                return h('div', { key: record.id, className: 'mm-card', 'data-inactive': 'true' },
                  h('div', { className: 'mm-card-body' },
                    h('p', { className: 'mm-text' }, record.text),
                    h('div', { className: 'mm-meta' },
                      h('span', { className: 'mm-badge' }, record.scope === 'global' ? t('globalTab') : t('sessionTab')),
                      h('span', null, t('deletedAt', { date: fmtDate(record.deletedAt) })))),
                  h('div', { className: 'mm-actions' },
                    h('button', {
                      className: 'mm-btn',
                      onClick: function () { void run(function () { return ns.entryRestore(record.id).then(unwrap) }, 'restoreError') },
                    }, t('restoreButton')),
                    h('button', {
                      className: 'mm-btn', 'data-variant': 'danger',
                      onClick: function () { void purge(record) },
                    }, t('purgeButton'))))
              }))
            : h('div', { key: 'list', className: 'mm-list' },
              (!loading && filtered.length === 0)
                ? h('div', { className: 'mm-empty' }, rows.length === 0 ? t(tab === 'global' ? 'globalEmpty' : 'sessionEmpty') : t('noMatches'))
                : null,
              filtered.map(function (record) {
                return h(MemoryCard, { key: record.id, record: record, t: t, onToggle: toggle, onDelete: remove, onSave: saveEdit })
              })),
        )
      }

      return h('div', { className: 'mm-page' }, children)
    }

    // ---------------------------------------------------------------------
    // Dictionaries
    // ---------------------------------------------------------------------
    var en = {
      title: 'Memory', subtitle: 'What the agent remembers about you and this session',
      globalTab: 'Global memory', sessionTab: 'Session memory',
      globalEmpty: 'No global memory yet. Add a fact about yourself, your preferences, or your project, and every session will carry it.',
      sessionEmpty: 'No session memory yet. Notes saved here travel with this session only.',
      sessionUnavailable: 'Open a session to manage its memory.',
      addPlaceholderGlobal: 'e.g. I prefer answers in Chinese; my project uses pnpm',
      addPlaceholderSession: 'e.g. The user is debugging the login flow; auth lives in src/auth',
      addButton: 'Add', saveButton: 'Save', cancelButton: 'Cancel', editButton: 'Edit',
      deleteButton: 'Delete', deleteConfirm: 'Confirm delete',
      enableLabel: 'Injected into context', searchPlaceholder: 'Search memory…', noMatches: 'No memory matches this search.',
      loadError: 'Memory could not be loaded', saveError: 'Memory could not be saved', deleteError: 'Memory could not be deleted',
      retryButton: 'Retry', scopeLabel: 'Session',
      statsGlobal: '{count} in global memory · {active} active', statsSession: '{count} in session memory · {active} active',
      updatedAt: 'Updated {date}', sourceUser: 'you', sourceAgent: 'agent',
      enabled: 'Active', disabled: 'Paused',
      mountErrorTitle: 'Memory could not connect to the Host.',
      mountErrorUnknown: 'The Remote namespace did not mount; see the browser console for details.',
      connecting: 'Connecting to the Host…',
      trashButton: 'Trash ({count})', trashEmpty: 'The trash is empty.',
      restoreButton: 'Restore', purgeButton: 'Delete forever',
      deletedNotice: 'Moved to the trash.', undoButton: 'Undo',
      deletedAt: 'Deleted {date}',
      pruneButton: 'Clean orphaned',
      pruneHint: 'Delete session memory whose session no longer exists',
      pruneResult: 'Removed {count} orphaned entries.',
      pruneNone: 'No orphaned session memory found.',
      pruneUnavailable: 'Session storage is unavailable here, so nothing was pruned.',
      pruneError: 'Cleanup failed', restoreError: 'Restore failed', purgeError: 'Permanent delete failed',
      toggleHint: 'Paused entries stay stored but are not injected into the model context. Ctrl+Enter adds or saves; Esc cancels an edit.',
    }
    var zh = {
      title: '记忆', subtitle: 'agent 记住的关于你和当前会话的内容',
      globalTab: '全局记忆', sessionTab: '会话记忆',
      globalEmpty: '还没有全局记忆。添加一条关于你自己、你的偏好或项目的事实，之后每个会话都会带上它。',
      sessionEmpty: '还没有会话记忆。这里保存的笔记只随当前会话生效。',
      sessionUnavailable: '打开一个会话以管理它的记忆。',
      addPlaceholderGlobal: '例如：我偏好中文回答；我的项目使用 pnpm',
      addPlaceholderSession: '例如：用户正在调试登录流程，认证代码在 src/auth',
      addButton: '添加', saveButton: '保存', cancelButton: '取消', editButton: '编辑',
      deleteButton: '删除', deleteConfirm: '确认删除',
      enableLabel: '注入到上下文', searchPlaceholder: '搜索记忆…', noMatches: '没有匹配的记忆。',
      loadError: '记忆加载失败', saveError: '记忆保存失败', deleteError: '记忆删除失败',
      retryButton: '重试', scopeLabel: '会话',
      statsGlobal: '{count} 条全局记忆 · {active} 条启用', statsSession: '{count} 条会话记忆 · {active} 条启用',
      updatedAt: '更新于 {date}', sourceUser: '你', sourceAgent: 'agent',
      enabled: '启用', disabled: '已暂停',
      mountErrorTitle: '记忆面板无法连接 Host 服务。',
      mountErrorUnknown: 'Remote 命名空间未挂载，详情见浏览器控制台。',
      connecting: '正在连接 Host…',
      trashButton: '回收站（{count}）', trashEmpty: '回收站是空的。',
      restoreButton: '恢复', purgeButton: '永久删除',
      deletedNotice: '已移入回收站。', undoButton: '撤销',
      deletedAt: '删除于 {date}',
      pruneButton: '清理失效',
      pruneHint: '删除会话已不存在的会话记忆',
      pruneResult: '已清理 {count} 条失效记忆。',
      pruneNone: '没有发现失效的会话记忆。',
      pruneUnavailable: '当前环境读不到会话存储，未执行清理。',
      pruneError: '清理失败', restoreError: '恢复失败', purgeError: '永久删除失败',
      toggleHint: '暂停的条目仍会保留，但不会注入模型上下文。Ctrl+Enter 添加或保存，Esc 取消编辑。',
    }

    // ---------------------------------------------------------------------
    // Plugin
    // ---------------------------------------------------------------------

    /** Minimal observable for the Remote mount, so the page can appear first. */
    function createMountState() {
      var snapshot = { ns: null, error: null }
      var listeners = new Set()
      return {
        get: function () { return snapshot },
        set: function (patch) {
          snapshot = { ns: snapshot.ns, error: snapshot.error }
          if (Object.prototype.hasOwnProperty.call(patch, 'ns')) snapshot.ns = patch.ns
          if (Object.prototype.hasOwnProperty.call(patch, 'error')) snapshot.error = patch.error
          listeners.forEach(function (fn) { try { fn() } catch (e) { /* listener must not break mount */ } })
        },
        subscribe: function (fn) {
          listeners.add(fn)
          return function () { listeners.delete(fn) }
        },
      }
    }

    async function apply(ctx) {
      // Dictionaries first, but a locale failure must not take the panel down:
      // the page falls back to the built-in tables below.
      try {
        ctx.effect(function () { return ctx.locale.register(NS, { en: en, zh: zh }) }, 'memory-manager: dictionaries')
      } catch (e) {
        try { console.error('[memory-manager] locale registration failed:', e && e.message ? e.message : e) } catch (_e) { /* guarded console */ }
      }

      var mount = createMountState()

      // Contribute the UI BEFORE anything asynchronous, so a slow or failing
      // Remote mount can never hide the sidebar row and its page: the row shows
      // up immediately and the page reports "connecting" or the mount error.
      ctx.slots.inject('sidebar.panellist', function () {
        return ctx.slots.register({
          name: 'sidebar.panellist', id: PANEL_ID, order: 15, locale: NS,
          // A throwing label would break the sidebar list itself, so fall back
          // to plain text when the locale namespace is unavailable.
          label: function () {
            try {
              var text = ctx.locale.bind(NS)('title')
              return text || 'Memory'
            } catch (e) {
              return 'Memory'
            }
          },
        }, MemoryIcon)
      })
      ctx.slots.inject('main', function () {
        return ctx.slots.register({
          name: 'main', key: PANEL_ID, locale: NS,
          inject: function () { return { mount: mount } },
        }, MemoryPage)
      })

      // Mount asynchronously; failure is reported in the page, not thrown.
      try {
        // This package both mounts and consumes its namespace, so the namespace
        // is read through ctx.get instead of being declared in `inject`.
        var dispose = await ctx.remote.$mount(TYPERT_REMOTE)
        ctx.effect(function () { return function () { return dispose() } }, 'memory-manager: remote mount')
        var ns = ctx.get('remote.memory')
        if (ns === undefined) throw new Error('ctx.get("remote.memory") returned undefined after $mount')
        mount.set({ ns: ns })
      } catch (e) {
        var message = (e && e.message) ? e.message : String(e)
        try { console.error('[memory-manager] remote mount failed:', message) } catch (_e) { /* guarded console */ }
        mount.set({ error: message })
      }
    }

    return { inject: ['remote', 'slots', 'locale'], apply: apply }
  },
})
