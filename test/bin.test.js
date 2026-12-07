'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { spawn } = require('child_process')
const fs = require('fs')
const os = require('os')
const path = require('path')

const BIN = path.join(__dirname, '..', 'bin', 'vibestackr')

function withTmpDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vibestackr-bin-test-'))
  return Promise.resolve()
    .then(() => fn(dir))
    .finally(() => fs.rmSync(dir, { recursive: true, force: true }))
}

// Runs vibestackr and waits for it to exit on its own (config errors, --help,
// arg validation — none of these start the interactive TUI).
function runToCompletion(args, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn('node', [BIN, ...args], { cwd, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (d) => { stdout += d })
    child.stderr.on('data', (d) => { stderr += d })
    child.on('error', reject)
    child.on('exit', (code) => resolve({ code, stdout, stderr }))
  })
}

// Same as runToCompletion, but with an overridden PATH — used by the
// `config` subcommand tests below to guarantee no agent CLI is "installed",
// so they exercise the printAndCopy fallback deterministically rather than
// depending on what's actually on this machine's real PATH.
function runToCompletionWithPath(args, cwd, pathValue) {
  return new Promise((resolve, reject) => {
    const child = spawn('node', [BIN, ...args], { cwd, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, PATH: pathValue } })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (d) => { stdout += d })
    child.stderr.on('data', (d) => { stderr += d })
    child.on('error', reject)
    child.on('exit', (code) => resolve({ code, stdout, stderr }))
  })
}

// A bare `dirname(process.execPath)` (e.g. an nvm bin dir) can have real
// agent CLIs sitting right next to node itself — not a "nothing installed"
// PATH at all. This isolates just a `node` symlink on its own, so
// detectCli() inside the spawned process is guaranteed to find none of the
// CLI_INVOCATIONS regardless of what's actually installed on this machine.
function nodeOnlyPath() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vibestackr-node-only-'))
  fs.symlinkSync(process.execPath, path.join(dir, 'node'))
  return `${dir}:/usr/bin:/bin`
}

test('vibestackr config with no existing config exits 1 with a clear error', async () => {
  await withTmpDir(async (dir) => {
    const { code, stderr } = await runToCompletionWithPath(['config', 'add a redis service'], dir, nodeOnlyPath())
    assert.equal(code, 1)
    assert.match(stderr, /run 'vibestackr init' first/)
  })
})

test('vibestackr config with no agent CLI on PATH prints the update prompt (fallback) and exits 0', async () => {
  await withTmpDir(async (dir) => {
    fs.writeFileSync(path.join(dir, '.vibestackr.json'), JSON.stringify({ services: [] }))
    const { code, stdout } = await runToCompletionWithPath(['config', 'add a redis service'], dir, nodeOnlyPath())
    assert.equal(code, 0)
    assert.match(stdout, /add a redis service/)
    assert.match(stdout, /EXISTING vibestackr config/)
  })
})

// Runs vibestackr as the long-lived TUI, waits until `until()` is true (or a
// timeout), then sends SIGTERM and waits for *this process* to exit. Note
// this is the client/TUI process, not the actual daemon it attached to (or
// started) — SIGTERM here only detaches (same as pressing 'b'), it does NOT
// stop the daemon or the services it manages. Tests that need everything
// actually stopped call stopDaemon() as well.
async function runInteractive(args, cwd, until, { timeout = 3000 } = {}) {
  const child = spawn('node', [BIN, ...args], { cwd, stdio: ['ignore', 'ignore', 'ignore'] })
  // Registered immediately, not inside `finally` — if the child already
  // exited (e.g. it crashed on startup) before we get there, a listener
  // attached late would miss the event entirely and hang forever awaiting
  // an 'exit' that already happened.
  const exited = new Promise((resolve) => child.on('exit', resolve))
  const start = Date.now()
  try {
    while (!(await until())) {
      if (Date.now() - start > timeout) throw new Error('runInteractive: condition never became true')
      await new Promise((r) => setTimeout(r, 20))
    }
  } finally {
    child.kill('SIGTERM')
    await exited
  }
}

// Actually stops the daemon (and every service it manages) for `cwd`'s
// project — the counterpart to `npx vibestackr stop`.
function stopDaemon(cwd) {
  return runToCompletion(['stop'], cwd)
}

test('--help prints usage and exits 0', async () => {
  await withTmpDir(async (dir) => {
    fs.writeFileSync(path.join(dir, '.vibestackr.json'), JSON.stringify({ services: [{ name: 'web', command: 'true' }] }))
    const { code, stdout } = await runToCompletion(['--help'], dir)
    assert.equal(code, 0)
    assert.match(stdout, /vibestackr/)
    assert.match(stdout, /--persist-logs/)
    assert.match(stdout, /--no-effects/)
  })
})

test('--help prints usage and exits 0 even with no config in directory', async () => {
  await withTmpDir(async (dir) => {
    const { code, stdout } = await runToCompletion(['--help'], dir)
    assert.equal(code, 0)
    assert.match(stdout, /vibestackr/)
    assert.match(stdout, /--persist-logs/)
  })
})

test('--version prints package version and exits 0 without a config', async () => {
  await withTmpDir(async (dir) => {
    const { version } = require('../package.json')
    const res1 = await runToCompletion(['--version'], dir)
    assert.equal(res1.code, 0)
    assert.equal(res1.stdout.trim(), version)
    const res2 = await runToCompletion(['-v'], dir)
    assert.equal(res2.code, 0)
    assert.equal(res2.stdout.trim(), version)
  })
})

test('exits 1 with a clear error when no config exists', async () => {
  await withTmpDir(async (dir) => {
    const { code, stderr } = await runToCompletion(['--background'], dir)
    assert.equal(code, 1)
    assert.match(stderr, /no config found/)
  })
})

test('exits 1 with a clear error when more than one config exists', async () => {
  await withTmpDir(async (dir) => {
    fs.writeFileSync(path.join(dir, '.vibestackr.json'), '{"services":[]}')
    fs.writeFileSync(path.join(dir, '.vibestackr.yaml'), 'services: []\n')
    const { code, stderr } = await runToCompletion(['--background'], dir)
    assert.equal(code, 1)
    assert.match(stderr, /multiple configs found/)
  })
})

test('--config points at an arbitrarily-named file, skipping auto-discovery', async () => {
  await withTmpDir(async (dir) => {
    fs.writeFileSync(path.join(dir, 'custom.config.json'), JSON.stringify({ services: [{ name: 'web', command: 'true' }] }))
    const { code, stdout } = await runToCompletion(['--config', 'custom.config.json', '--help'], dir)
    assert.equal(code, 0)
    assert.match(stdout, /web/) // --exclude's help text lists service names, proving the custom file was actually loaded
  })
})

test('--config with a missing file exits 1 with a clear error', async () => {
  await withTmpDir(async (dir) => {
    const { code, stderr } = await runToCompletion(['--config', 'missing.json', '--help'], dir)
    assert.equal(code, 1)
    assert.match(stderr, /config file not found/)
  })
})

test('--exclude and --only together exit 1', async () => {
  await withTmpDir(async (dir) => {
    fs.writeFileSync(path.join(dir, '.vibestackr.json'), JSON.stringify({ services: [{ name: 'web', command: 'true' }] }))
    const { code, stderr } = await runToCompletion(['--exclude', 'web', '--only', 'web'], dir)
    assert.equal(code, 1)
    assert.match(stderr, /mutually exclusive/)
  })
})

test('--only starts just that service (and not one that only the excluded service needed)', async () => {
  await withTmpDir(async (dir) => {
    const config = {
      services: [
        { name: 'web', type: 'shell', cwd: '.', command: 'sh', args: ['-c', 'echo $$ > web.pid; sleep 30'] },
        { name: 'worker', type: 'shell', cwd: '.', command: 'sh', args: ['-c', 'echo $$ > worker.pid; sleep 30'], dependsOn: ['web'] },
        { name: 'unrelated', type: 'shell', cwd: '.', command: 'sh', args: ['-c', 'echo $$ > unrelated.pid; sleep 30'] },
      ],
    }
    fs.writeFileSync(path.join(dir, '.vibestackr.json'), JSON.stringify(config))
    const webPid = path.join(dir, 'web.pid')
    const unrelatedPid = path.join(dir, 'unrelated.pid')
    await runInteractive(['--only', 'web'], dir, () => fs.existsSync(webPid))
    assert.ok(fs.existsSync(webPid), 'web should have started')
    assert.equal(fs.existsSync(unrelatedPid), false, 'unrelated should not have started')
    assert.equal(fs.existsSync(path.join(dir, 'worker.pid')), false, 'worker should not have started (only web was requested)')
    // SIGTERM to the client only detaches — the daemon (and web) should
    // still be running until we explicitly stop it.
    const pid = Number(fs.readFileSync(webPid, 'utf8').trim())
    assert.equal(process.kill(pid, 0), true, 'web should still be running after the client detached')
    await stopDaemon(dir)
    assert.throws(() => process.kill(pid, 0), 'web should be gone once the daemon is actually stopped')
  })
})

test('logs/<name>.log is not created by default, but is with --persist-logs', async () => {
  await withTmpDir(async (dir) => {
    const config = { services: [{ name: 'web', type: 'shell', cwd: '.', command: 'sh', args: ['-c', 'echo hi; echo $$ > web.pid; sleep 30'] }] }
    fs.writeFileSync(path.join(dir, '.vibestackr.json'), JSON.stringify(config))

    await runInteractive([], dir, () => fs.existsSync(path.join(dir, 'web.pid')))
    assert.equal(fs.existsSync(path.join(dir, 'logs')), false)
    // --persist-logs only takes effect when starting a *new* daemon — stop
    // this one first, or the next invocation would just attach to it as-is.
    await stopDaemon(dir)

    fs.unlinkSync(path.join(dir, 'web.pid'))
    const logFile = path.join(dir, 'logs', 'web.log')
    // Check content, not just existence — the file is created (by
    // createWriteStream) slightly before the "hi" line is actually flushed
    // to it, so existsSync alone can race and read an empty file.
    await runInteractive(['--persist-logs'], dir, () => fs.existsSync(logFile) && fs.readFileSync(logFile, 'utf8').includes('hi'))
    assert.ok(fs.readFileSync(logFile, 'utf8').includes('hi'))
    await stopDaemon(dir)
  })
})

test('--background starts the daemon and returns immediately, without opening a TUI', async () => {
  await withTmpDir(async (dir) => {
    const config = { services: [{ name: 'web', type: 'shell', cwd: '.', command: 'sh', args: ['-c', 'echo $$ > web.pid; sleep 30'] }] }
    fs.writeFileSync(path.join(dir, '.vibestackr.json'), JSON.stringify(config))

    const { code, stdout } = await runToCompletion(['--background'], dir)
    assert.equal(code, 0)
    assert.match(stdout, /background/)

    const webPid = path.join(dir, 'web.pid')
    const start = Date.now()
    while (!fs.existsSync(webPid)) {
      if (Date.now() - start > 3000) throw new Error('web never started under --background')
      await new Promise((r) => setTimeout(r, 20))
    }
    const pid = Number(fs.readFileSync(webPid, 'utf8').trim())
    assert.equal(process.kill(pid, 0), true)

    await stopDaemon(dir)
    assert.throws(() => process.kill(pid, 0))
  })
})

test('running vibestackr again in the same project attaches to the existing daemon instead of starting a new one', async () => {
  await withTmpDir(async (dir) => {
    const config = { services: [{ name: 'web', type: 'shell', cwd: '.', command: 'sh', args: ['-c', 'echo $$ > web.pid; sleep 30'] }] }
    fs.writeFileSync(path.join(dir, '.vibestackr.json'), JSON.stringify(config))
    const webPid = path.join(dir, 'web.pid')

    await runInteractive([], dir, () => fs.existsSync(webPid))
    const firstPid = fs.readFileSync(webPid, 'utf8').trim()

    // A second invocation, still with web's process from the first one
    // alive — if this started a fresh daemon instead of attaching, web would
    // get killed and respawned with a new pid.
    await runInteractive([], dir, () => fs.existsSync(webPid))
    assert.equal(fs.readFileSync(webPid, 'utf8').trim(), firstPid, 'web should never have been restarted')

    await stopDaemon(dir)
  })
})

test('vibestackr stop terminates the daemon and every service it manages', async () => {
  await withTmpDir(async (dir) => {
    const config = { services: [{ name: 'web', type: 'shell', cwd: '.', command: 'sh', args: ['-c', 'echo $$ > web.pid; sleep 30'] }] }
    fs.writeFileSync(path.join(dir, '.vibestackr.json'), JSON.stringify(config))
    const webPid = path.join(dir, 'web.pid')

    await runInteractive(['--background'], dir, () => fs.existsSync(webPid))
    const pid = Number(fs.readFileSync(webPid, 'utf8').trim())

    const { code, stdout } = await stopDaemon(dir)
    assert.equal(code, 0)
    assert.match(stdout, /stopped/)
    assert.throws(() => process.kill(pid, 0))
  })
})

test('vibestackr stop with nothing running exits 1 with a clear error', async () => {
  await withTmpDir(async (dir) => {
    fs.writeFileSync(path.join(dir, '.vibestackr.json'), JSON.stringify({ services: [] }))
    const { code, stderr } = await stopDaemon(dir)
    assert.equal(code, 1)
    assert.match(stderr, /isn't running/)
  })
})

test('vibestackr mcp --init configures project MCP files as alias for init --mcp', async () => {
  await withTmpDir(async (dir) => {
    const { code } = await runToCompletion(['mcp', '--init'], dir)
    assert.equal(code, 0)
    assert.equal(fs.existsSync(path.join(dir, '.mcp.json')), true)
    assert.equal(fs.existsSync(path.join(dir, '.agents', 'mcp_config.json')), true)
  })
})

test('vibestackr status and logs subcommands query a running daemon', async () => {
  await withTmpDir(async (dir) => {
    const config = {
      services: [
        { name: 'web', type: 'shell', cwd: '.', command: 'sh', args: ['-c', 'echo "INFO booted"; echo "ERROR oops"; echo $$ > web.pid; sleep 30'], note: 'http://localhost:3000' },
      ],
    }
    fs.writeFileSync(path.join(dir, '.vibestackr.json'), JSON.stringify(config))
    const webPid = path.join(dir, 'web.pid')

    await runInteractive(['--background'], dir, () => fs.existsSync(webPid))

    const statusText = await runToCompletion(['status'], dir)
    assert.equal(statusText.code, 0)
    assert.match(statusText.stdout, /web: ready \(http:\/\/localhost:3000\)/)

    const statusJson = await runToCompletion(['status', '--json'], dir)
    assert.equal(statusJson.code, 0)
    const parsed = JSON.parse(statusJson.stdout)
    assert.equal(parsed[0].name, 'web')
    assert.equal(parsed[0].status, 'ready')

    const logsRes = await runToCompletion(['logs', 'web', '--filter', 'error', '-n', '1'], dir)
    assert.equal(logsRes.code, 0)
    assert.equal(logsRes.stdout.trim(), 'ERROR oops')

    await stopDaemon(dir)
  })
})

test('vibestackr status/logs accept -c/--config, and restart/stop <service> act on a single service', async () => {
  await withTmpDir(async (dir) => {
    const config = {
      services: [
        { name: 'web', type: 'shell', cwd: '.', command: 'sh', args: ['-c', 'echo $$ > web.pid; sleep 30'] },
        { name: 'worker', type: 'shell', cwd: '.', command: 'sh', args: ['-c', 'echo $$ > worker.pid; sleep 30'] },
      ],
    }
    fs.writeFileSync(path.join(dir, 'custom.json'), JSON.stringify(config))
    const webPid = path.join(dir, 'web.pid')
    const workerPid = path.join(dir, 'worker.pid')

    await runInteractive(['-c', 'custom.json', '--background'], dir, () => fs.existsSync(webPid) && fs.existsSync(workerPid))
    const firstWebPid = fs.readFileSync(webPid, 'utf8').trim()
    const workerPidVal = Number(fs.readFileSync(workerPid, 'utf8').trim())

    const statusRes = await runToCompletion(['status', '-c', 'custom.json'], dir)
    assert.equal(statusRes.code, 0)
    assert.match(statusRes.stdout, /web: ready/)

    const restartRes = await runToCompletion(['restart', 'web', '-c', 'custom.json'], dir)
    assert.equal(restartRes.code, 0)
    assert.match(restartRes.stdout, /restarted web/)
    const start = Date.now()
    while (fs.readFileSync(webPid, 'utf8').trim() === firstWebPid) {
      if (Date.now() - start > 3000) throw new Error('web pid did not change on restart')
      await new Promise((r) => setTimeout(r, 20))
    }
    assert.equal(process.kill(workerPidVal, 0), true)

    const stopOne = await runToCompletion(['stop', 'web', '-c', 'custom.json'], dir)
    assert.equal(stopOne.code, 0)
    assert.match(stopOne.stdout, /stopped web/)
    assert.equal(process.kill(workerPidVal, 0), true) // worker still up

    const logsRes = await runToCompletion(['logs', 'run-local', '-c', 'custom.json'], dir)
    assert.equal(logsRes.code, 0)

    await runToCompletion(['stop', '-c', 'custom.json'], dir)
    assert.throws(() => process.kill(workerPidVal, 0))
  })
})

test('vibestackr logs -f follows live output and exits cleanly on SIGINT', async () => {
  await withTmpDir(async (dir) => {
    const trigger = path.join(dir, 'emit-second')
    const config = {
      services: [
        { name: 'web', type: 'shell', cwd: '.', command: 'sh', args: ['-c', `echo first-line; while [ ! -f ${trigger} ]; do sleep 0.05; done; echo second-line; sleep 30`] },
      ],
    }
    fs.writeFileSync(path.join(dir, '.vibestackr.json'), JSON.stringify(config))
    await runToCompletion(['--background'], dir)

    const followProc = spawn('node', [BIN, 'logs', 'web', '-f'], { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    followProc.stdout.on('data', (d) => { out += d })
    const exited = new Promise((resolve) => followProc.on('exit', resolve))

    const start = Date.now()
    while (!out.includes('first-line')) {
      if (Date.now() - start > 4000) throw new Error('logs -f never printed first-line')
      await new Promise((r) => setTimeout(r, 20))
    }
    fs.writeFileSync(trigger, '')
    while (!out.includes('second-line')) {
      if (Date.now() - start > 4000) throw new Error('logs -f never streamed second-line')
      await new Promise((r) => setTimeout(r, 20))
    }
    followProc.kill('SIGINT')
    const code = await exited
    assert.equal(code, 0)

    await stopDaemon(dir)
  })
})

test('vibestackr mcp --init from a subdirectory targets the project root', async () => {
  await withTmpDir(async (dir) => {
    fs.writeFileSync(path.join(dir, '.vibestackr.json'), JSON.stringify({ services: [] }))
    const sub = path.join(dir, 'packages', 'api')
    fs.mkdirSync(sub, { recursive: true })
    const { code } = await runToCompletion(['mcp', '--init'], sub)
    assert.equal(code, 0)
    assert.equal(fs.existsSync(path.join(dir, '.mcp.json')), true)
    assert.equal(fs.existsSync(path.join(sub, '.mcp.json')), false)
  })
})

test('--no-effects attaches cleanly without triggering the daemon-only flags warning', async () => {
  await withTmpDir(async (dir) => {
    const config = { services: [{ name: 'web', type: 'shell', cwd: '.', command: 'sh', args: ['-c', 'echo $$ > web.pid; sleep 30'] }] }
    fs.writeFileSync(path.join(dir, '.vibestackr.json'), JSON.stringify(config))
    const webPid = path.join(dir, 'web.pid')

    await runInteractive(['--background'], dir, () => fs.existsSync(webPid))
    const firstPid = fs.readFileSync(webPid, 'utf8').trim()

    let stderr = ''
    const child = spawn('node', [BIN, '--no-effects'], { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] })
    child.stderr.on('data', (d) => { stderr += d })
    const exited = new Promise((resolve) => child.on('exit', resolve))
    await new Promise((r) => setTimeout(r, 300))
    child.kill('SIGTERM')
    await exited

    assert.equal(stderr.includes('only take effect when starting a new daemon'), false)
    assert.equal(fs.readFileSync(webPid, 'utf8').trim(), firstPid)
    await stopDaemon(dir)
  })
})
