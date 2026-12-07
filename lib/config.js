'use strict'

const fs = require('fs')
const path = require('path')
const YAML = require('yaml')
const Ajv = require('ajv')

const CANDIDATES = ['.vibestackr.yaml', '.vibestackr.yml', '.vibestackr.json', '.vibestackr']

// Compiled once at module load, not per-call — loadConfig() only runs once
// per process, but there's no reason to redo the (fairly expensive) schema
// compile step if that ever changes.
const schema = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'schema', 'config.schema.json'), 'utf8'))
const validate = new Ajv({ allErrors: true }).compile(schema)

// ajv's own messages are fine for most keywords (`required` already names
// the missing property) but say nothing useful for `additionalProperties`
// beyond "must NOT have additional properties" — append which one.
function formatValidationErrors(errors) {
  return errors
    .map((e) => {
      const extra = e.keyword === 'additionalProperties' ? ` ('${e.params.additionalProperty}')` : ''
      return `  - ${e.instancePath || '(root)'}: ${e.message}${extra}`
    })
    .join('\n')
}

// ROOT is the directory the user invoked `npx vibestackr` from, NOT where the
// vibestackr package itself is installed (__dirname would point into
// node_modules) — the config, services' cwds, and logs all live relative to
// the consuming project, not this package.
function findConfigFile(root) {
  const found = CANDIDATES.filter((f) => {
    const p = path.join(root, f)
    try {
      return fs.statSync(p).isFile()
    } catch (err) {
      return false
    }
  })
  if (found.length === 0) {
    throw new Error(`no config found — expected one of ${CANDIDATES.join(', ')} in ${root} (or pass --config <path>)`)
  }
  if (found.length > 1) {
    throw new Error(`multiple configs found (${found.join(', ')}) — keep only one, or pass --config <path> to pick one explicitly`)
  }
  return path.join(root, found[0])
}

// Walks upward from startDir looking for a directory containing one of
// CANDIDATES, the same way git/eslint/etc find their own project root — lets
// `vibestackr` (and its subcommands) be run from any subdirectory of a
// project, not just wherever the config actually lives. Falls back to
// startDir itself if nothing is found anywhere above it, so callers get
// today's cwd-relative "no config found" error unchanged rather than a
// different failure mode for the not-in-a-project case.
function findProjectRoot(startDir) {
  let dir = path.resolve(startDir)
  for (;;) {
    const hasConfig = CANDIDATES.some((f) => {
      const p = path.join(dir, f)
      try {
        return fs.statSync(p).isFile()
      } catch (err) {
        return false
      }
    })
    if (hasConfig) return dir
    const parent = path.dirname(dir)
    if (parent === dir) return startDir
    dir = parent
  }
}

// Only an explicit .yaml/.yml extension is treated as YAML — everything else
// (.json, or no extension at all, e.g. a plain `.vibestackr`) parses as JSON.
function parseConfigFile(file, raw) {
  const ext = path.extname(file)
  return ext === '.yaml' || ext === '.yml' ? YAML.parse(raw) : JSON.parse(raw)
}

const BUILTIN_SHORTCUT_KEYS = new Set(['q', 'b', 'R', 'S', 'K', 'J', 'O', 'C', '/', '1', '2', '3', '4', '5', '6', '7', '8', '9'])

// Rules JSON Schema can't express (or can't express readably) — run after
// the schema passes, same multi-error message shape. An options-backed
// input's `default` must be one of its options: otherwise the TUI silently
// preselects the first option while an MCP run_shortcut with no value throws
// on the very same config.
function semanticErrors(config) {
  const errors = []

  const seenServices = new Set()
  const byName = new Map()
  ;(config.services || []).forEach((service, si) => {
    if (seenServices.has(service.name)) {
      errors.push(`  - /services/${si}/name: duplicate service name '${service.name}'`)
    } else {
      seenServices.add(service.name)
      byName.set(service.name, service)
    }
  })

  // Detect circular dependsOn edges that would deadlock startAll() in pending.
  const visitState = new Map() // name -> 1 (visiting) | 2 (done)
  const stack = []
  const reportedCycles = new Set()
  function dfs(name) {
    visitState.set(name, 1)
    stack.push(name)
    for (const dep of byName.get(name)?.dependsOn || []) {
      if (!byName.has(dep)) continue
      const st = visitState.get(dep)
      if (st === 1) {
        const cycle = [...stack.slice(stack.indexOf(dep)), dep]
        const key = [...cycle].sort().join(',')
        if (!reportedCycles.has(key)) {
          reportedCycles.add(key)
          errors.push(`  - /services: circular dependsOn detected (${cycle.join(' -> ')})`)
        }
      } else if (!st) {
        dfs(dep)
      }
    }
    stack.pop()
    visitState.set(name, 2)
  }
  for (const name of byName.keys()) {
    if (!visitState.get(name)) dfs(name)
  }

  const seenKeys = new Set()
  ;(config.shortcuts || []).forEach((shortcut, si) => {
    if (BUILTIN_SHORTCUT_KEYS.has(shortcut.key)) {
      errors.push(`  - /shortcuts/${si}/key: '${shortcut.key}' conflicts with a built-in TUI key`)
    } else if (seenKeys.has(shortcut.key)) {
      errors.push(`  - /shortcuts/${si}/key: duplicate shortcut key '${shortcut.key}'`)
    } else {
      seenKeys.add(shortcut.key)
    }

    const hasService = shortcut.service !== undefined
    const hasJob = shortcut.job !== undefined
    if (hasService !== hasJob) {
      errors.push(`  - /shortcuts/${si}: 'service' and 'job' must be specified together`)
    }
    const actionCount = [
      shortcut.restart !== undefined,
      shortcut.command !== undefined,
      hasService && hasJob,
      shortcut.jobs !== undefined,
    ].filter(Boolean).length
    if (actionCount === 0 && hasService === hasJob) {
      errors.push(`  - /shortcuts/${si}: must specify one action ('restart', 'command', 'service'+'job', or 'jobs')`)
    } else if (actionCount > 1) {
      errors.push(`  - /shortcuts/${si}: 'restart', 'command', 'service'+'job', and 'jobs' are mutually exclusive`)
    }

    ;(shortcut.inputs || []).forEach((input, ii) => {
      if (!input.options || input.default === undefined) return
      const values = input.options.map((o) => (typeof o === 'string' ? o : o.value))
      if (!values.includes(input.default)) {
        errors.push(`  - /shortcuts/${si}/inputs/${ii}/default: '${input.default}' isn't one of its options (${values.join(', ')})`)
      }
    })
  })
  return errors
}

// `explicitPath` (from --config) skips auto-discovery entirely and is
// resolved relative to `root` if not already absolute.
function loadConfig(root, explicitPath) {
  const file = explicitPath ? path.resolve(root, explicitPath) : findConfigFile(root)
  if (explicitPath && !fs.existsSync(file)) {
    throw new Error(`config file not found: ${file}`)
  }
  let stat
  try {
    stat = fs.statSync(file)
  } catch (err) {
    throw new Error(`failed to read config file: ${file}`)
  }
  if (!stat.isFile()) {
    throw new Error(`config path is not a file: ${file}`)
  }
  const raw = fs.readFileSync(file, 'utf8')
  const config = parseConfigFile(file, raw)
  if (!validate(config)) {
    throw new Error(`${path.basename(file)} doesn't match the expected schema:\n${formatValidationErrors(validate.errors)}`)
  }
  const semantic = semanticErrors(config)
  if (semantic.length) throw new Error(`${path.basename(file)} doesn't match the expected schema:\n${semantic.join('\n')}`)
  return { config, file }
}

module.exports = { loadConfig, findConfigFile, findProjectRoot, CANDIDATES }
