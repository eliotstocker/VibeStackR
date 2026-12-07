'use strict'

// The remote counterpart to lib/engine.js, exposing just enough of the same
// shape lib/ui.js already reads (`status`, `included()`, `runShortcut()`,
// `restartService()`) for
// the TUI to render unmodified — except every value here is a snapshot
// polled off a daemon's control socket, not a live in-process object. The
// actual engine (and the services it manages) always lives in a separate,
// detached daemon process; every TUI — freshly started or reattached — is
// this attach client plus lib/ui.js, never the engine itself. See
// bin/vibestackr for how a daemon gets started/found.
//
// Callers MUST await init() before ever calling createUI() — see init()'s
// own comment below for why (in short: lib/ui.js builds its tab list once,
// at createUI() time, from included(); that must already reflect the
// daemon's real included set the very first time it's read).
//
// Deliberately polling, not push: the control socket's request/response
// protocol (lib/control-socket.js) is intentionally simple (one request, one
// response, connection closed) — same design already used by `vibestackr
// mcp`. Piggybacking a live push/subscribe channel onto it for this one
// extra consumer isn't worth the protocol complexity for a dev tool; a few
// hundred ms of latency on a new log line or status change is unnoticeable
// in practice.

const { requestSocket } = require('./control-socket')

const POLL_INTERVAL_MS = 300

function createAttachClient({ config, root, onServicesChanged, onDisconnect, onReconnect }) {
  const status = new Map()
  const includedSet = new Set()
  const tailCursors = new Map() // tab name -> last-seen `total` from the 'tail' method
  const lastPartials = new Map() // tab name -> JSON of the last `partial` handed to UI.setPartial
  const tabNames = ['run-local', ...config.services.map((s) => s.name)]
  // Job tabs are ephemeral and not known at construction time (unlike
  // tabNames above) — the UI opts a tab in/out of polling as its split pane
  // opens/closes, rather than every job run staying polled forever.
  const watchedJobTabs = new Set()
  const jobStatus = new Map() // tab -> 'running' | 'succeeded' | 'failed:<code>'

  let UI = { write: () => {}, refreshStatus() {}, destroy() {} }
  const setUI = (ui) => { UI = ui }

  const included = (name) => includedSet.has(name)

  // Fetched once (not polled) — a daemon's version can't change mid-run
  // (reload_config re-reads the project's config file, not the vibestackr
  // package itself, and there's no live-upgrade path). Populated by init(),
  // read via getDaemonVersion() — deliberately not written to a tab from in
  // here, since UI is still the no-op stub at init() time (see
  // bin/vibestackr's ordering comment above createAttachClient's call site);
  // the caller writes the mismatch warning itself, after setUI().
  let daemonVersion = null
  async function fetchDaemonVersion() {
    try {
      const { version } = await requestSocket(root, 'version', {})
      daemonVersion = version
    } catch {
      // Older daemon predating this method, or a hiccup — not worth failing
      // init() over; the version just stays unknown.
    }
  }

  // Populates includedSet once, from the daemon's authoritative,
  // config+args-derived included set (the 'services' method's `included`
  // field, ultimately `engine.included()`) — deliberately NOT from `status`,
  // which only gains an entry once a service's spawnService() actually runs.
  // The socket comes alive well before that (mise/checkDeps/startAll haven't
  // run yet, and a service deep in a dependsOn chain can take much longer
  // still) — using `status` here raced lib/ui.js's tab list (fixed at
  // createUI() time) against services that hadn't started yet, permanently
  // locking them out of the tab bar. `engine.included()` is available the
  // moment the engine object exists, before the control socket even binds.
  let initialized = false
  let configVersion = null

  async function init() {
    const { services, configVersion: cv = null } = await requestSocket(root, 'services', {})
    for (const s of services) if (s.included) includedSet.add(s.name)
    includedKey = [...includedSet].sort().join(',') // baseline for checkServicesChanged() below — must reflect init()'s own result, not the empty set from before this ran
    configVersion = cv
    initialized = true
    await fetchDaemonVersion()
  }

  // lib/ui.js's tab list is fixed at createUI() time from included() — a
  // service added/removed via reload_config (see engine.reloadConfig()) has
  // no way to make an already-open TUI's tab bar rebuild on its own. Also
  // rebuild when configVersion bumps (shortcuts, jsonLog, note, or name edits)
  // so the open TUI picks up every reloaded change cleanly.
  let includedKey = '' // reset for real by init() above once it has actually run
  async function checkServicesChanged() {
    if (!onServicesChanged) return
    try {
      const { services, configVersion: cv = null } = await requestSocket(root, 'services', {})
      const key = services.filter((s) => s.included).map((s) => s.name).sort().join(',')
      const versionChanged = configVersion !== null && cv !== null && cv !== configVersion
      if (key !== includedKey || versionChanged) {
        includedKey = key
        configVersion = cv
        onServicesChanged()
      }
    } catch {
      // Same as pollOnce below — a daemon hiccup here just means we check
      // again next tick, not a reason to do anything drastic.
    }
  }

  // Tracks whether the last 'status' poll actually reached the daemon —
  // onDisconnect/onReconnect fire only on the EDGE (not every failed/
  // succeeded tick), so bin/vibestackr's countdown-to-quit UI can start once
  // and cancel once, rather than restarting a fresh 30s timer on every single
  // poll interval while the daemon stays down.
  let connected = true
  // Single-flight: setInterval keeps firing while a poll is still in flight,
  // so without this a backlog of polls could resume together and write the
  // same lines into the UI N times over.
  let polling = false
  let useLegacyPoll = false
  async function pollOnce() {
    if (polling) return
    polling = true
    try { await pollOnceUnguarded() } finally { polling = false }
  }
  function applyTail(name, { lines, total, partial = [] }) {
    tailCursors.set(name, total)
    for (const line of lines) UI.write(name, line)
    // Only on change — redrawing a blessed log costs a full setContent
    // (O(buffer)), not worth paying every tick for an unchanged bar.
    // `= []` above covers an older daemon that predates `partial`.
    const partialKey = JSON.stringify(partial)
    if (partialKey !== (lastPartials.get(name) ?? '[]')) {
      lastPartials.set(name, partialKey)
      UI.setPartial?.(name, partial)
    }
  }
  async function pollLegacy() {
    try {
      const snapshot = await requestSocket(root, 'status', {})
      status.clear()
      for (const [name, state] of Object.entries(snapshot)) status.set(name, state)
      UI.refreshStatus()
      if (!connected) { connected = true; onReconnect?.() }
    } catch {
      if (connected) { connected = false; onDisconnect?.() }
      return
    }
    await checkServicesChanged()
    const tabsToTail = initialized ? ['run-local', ...includedSet, ...watchedJobTabs] : [...tabNames, ...watchedJobTabs]
    for (const name of tabsToTail) {
      try {
        const since = tailCursors.get(name) ?? 0
        applyTail(name, await requestSocket(root, 'tail', { name, since }))
      } catch {
        // Same as above.
      }
    }
    for (const tab of watchedJobTabs) {
      try {
        const { status: st } = await requestSocket(root, 'job_status', { tab })
        jobStatus.set(tab, st)
      } catch {
        // Same as above.
      }
    }
  }
  async function pollOnceUnguarded() {
    if (useLegacyPoll) return pollLegacy()
    const tabsToTail = initialized ? ['run-local', ...includedSet, ...watchedJobTabs] : [...tabNames, ...watchedJobTabs]
    const cursors = Object.fromEntries(tabsToTail.map((name) => [name, tailCursors.get(name) ?? 0]))
    const jobTabs = [...watchedJobTabs]
    let data
    try {
      data = await requestSocket(root, 'poll', { cursors, jobTabs })
    } catch (err) {
      if (/unknown method 'poll'/.test(err.message)) {
        useLegacyPoll = true
        return pollLegacy()
      }
      if (connected) { connected = false; onDisconnect?.() }
      return
    }
    status.clear()
    for (const [name, state] of Object.entries(data.status || {})) status.set(name, state)
    UI.refreshStatus()
    if (!connected) { connected = true; onReconnect?.() }

    for (const [name, tail] of Object.entries(data.tails || {})) applyTail(name, tail)
    for (const [tab, st] of Object.entries(data.jobStatuses || {})) jobStatus.set(tab, st)

    if (onServicesChanged) {
      const key = [...(data.included || [])].sort().join(',')
      const cv = data.configVersion ?? null
      const versionChanged = configVersion !== null && cv !== null && cv !== configVersion
      if (key !== includedKey || versionChanged) {
        includedKey = key
        configVersion = cv
        onServicesChanged()
      }
    }
  }

  let timer = null
  function startPolling() {
    if (timer) return
    timer = setInterval(pollOnce, POLL_INTERVAL_MS)
  }
  function stopPolling() {
    clearInterval(timer)
    timer = null
  }

  return {
    status,
    jobStatus,
    included,
    setUI,
    init,
    getDaemonVersion: () => daemonVersion,
    pollOnce,
    startPolling,
    stopPolling,
    runShortcut: (shortcut, values) => requestSocket(root, 'run_shortcut', { key: shortcut.key, inputs: values }),
    restartService: (name) => requestSocket(root, 'restart', { name }),
    stopService: (name) => requestSocket(root, 'stop', { name }),
    discoverJobs: (service) => requestSocket(root, 'list_jobs', { service }).then((r) => r.jobs),
    discoverAllJobs: () => requestSocket(root, 'list_jobs', {}).then((r) => r.services),
    runJob: (service, job) => requestSocket(root, 'run_job', { service, job }).then((r) => r.tab),
    // Only stops polling that tab — the job itself keeps running/finishing
    // server-side regardless, same "detach doesn't kill" philosophy as the
    // daemon itself.
    watchJobTab: (tab) => watchedJobTabs.add(tab),
    unwatchJobTab: (tab) => { watchedJobTabs.delete(tab); tailCursors.delete(tab); lastPartials.delete(tab); jobStatus.delete(tab) },
    // Success shows up on its own — the daemon's engine.reloadConfig() logs
    // "config reloaded" (or a removed-but-still-running warning) into the
    // 'run-local' tab itself, which the next pollOnce()/tail picks up same
    // as any other log line. A REJECTED promise here (bad edit — schema
    // validation failed before reloadConfig() ever ran) is the one case with
    // nothing to poll for, so the caller (bin/vibestackr) needs to surface
    // that itself.
    reloadConfig: () => requestSocket(root, 'reload_config', {}),
    // Fully stops the daemon (and every service it manages) — distinct from
    // detach() below, which only tears down this client process.
    async quit() {
      stopPolling()
      await requestSocket(root, 'quit', {}).catch(() => {})
      UI.destroy()
    },
    // Just stops polling — the daemon (already a separate, detached process)
    // is completely unaffected and keeps running.
    detach() {
      stopPolling()
      UI.destroy()
    },
  }
}

module.exports = { createAttachClient }
