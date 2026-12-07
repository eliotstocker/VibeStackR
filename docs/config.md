# Config reference

`.vibestackr.yaml` (or `.vibestackr.yml`, `.vibestackr.json`, or `.vibestackr`
with no extension — same shape either way) lives in your project root. Pass
`--config <path>` instead to point at a differently-named or -located file.
The full format is described by
[`schema/config.schema.json`](../schema/config.schema.json)
— point your editor at it for autocomplete:

```json
{ "$schema": "node_modules/vibestackr/schema/config.schema.json" }
```

Top-level fields:

| Field | Description |
| --- | --- |
| `name` | Shown in the TUI's corner and terminal title. Defaults to `run-local`. |
| `services[]` | One entry per process vibestackr manages. |
| `dependencies[]` | Checks run before startup; abort with a clear message if `when` conditions are all true. |
| `warnings[]` | Non-fatal messages printed at startup, same `when` conditions. |
| `shortcuts[]` | Single-key actions available while the TUI is running. |

## `services[]`

| Field | Description |
| --- | --- |
| `name` (required) | Unique identifier — tab name, and used in `--exclude`/`--only`/`dependsOn`/`restart`. |
| `command` (required) | Executable to spawn, e.g. `npm`, `sh`, `./gradlew`. |
| `type` | Free-form label. Some values additionally trigger an automatic dependency-install step before the service first starts (and again if its manifest changes) — see below. |
| `cwd` | Working directory, relative to the project root. |
| `args` | Array of command-line arguments. |
| `env` | Extra environment variables merged over `process.env` and `envFile`, for this service only. |
| `envFile` | Path to a `.env` file (relative to project root) loaded into this service's env (`env{}` wins on conflict). |
| `note` | One-line description pinned atop the service's tab (e.g. its URL) and in its startup log line. |
| `oneShot` | `true` for a job that's expected to exit (a build, a migration, a `docker run`) rather than run forever. |
| `watcher` | `true` if this service auto-restarts/reloads itself on file changes (nodemon, vite/webpack HMR, spring-boot devtools, etc). Purely informational — vibestackr doesn't implement the watching itself, just surfaces the fact (e.g. via the `get_services` MCP tool). |
| `autoRestart` | If `true`, automatically respawns a non-`oneShot` service with exponential backoff (`1s` -> `30s`) if it exits unexpectedly. |
| `install` | Extra options for automatic dependency install: `omit` (`node`), `features` (`rust`), `extra` (`python`). |
| `dependsOn[]` | Other service names that must be ready before this one starts. |
| `liveness` | How vibestackr decides the service is ready — see below. |
| `onSuccess` | Shell command run once a `oneShot` service's process exits with code 0. Fires on exit, not on liveness. |
| `onReady` | Shell command run once the service is actually ready (liveness passed, or exited if `oneShot` with no liveness). Skipped on a liveness timeout/failure. |
| `stopCommand` | Shell command run in `cwd` when this service is stopped (restart, `vibestackr stop`, or shutdown) — for cleanup of anything that outlives the spawned process itself, e.g. `docker stop my-postgres` for a `oneShot: docker run -d ...` service whose own process already exited long ago. Also runs when a config reload restarts the service. |
| `jsonLog` | Reformats structured (NDJSON) output for display — see below. |

**Auto-install by `type`** — a handful of `type` values trigger a
dependency-install step in `cwd`, run once on first start and again whenever
the relevant manifest changes since the last install (detected via a marker
vibestackr drops next to it — `.vibestackr-<type>-installed` for go/rust/python,
`node_modules/.package-lock.json`'s own mtime for node):

| `type` | Manifest checked | Install command |
| --- | --- | --- |
| `node` | `pnpm-lock.yaml`, `yarn.lock`, `bun.lock`/`bun.lockb`, `package-lock.json`/`npm-shrinkwrap.json` (or `node_modules` missing) | `pnpm install` / `yarn install` / `bun install` / `npm install` |
| `go` | `go.sum` (or `go.mod`) | `go mod download` |
| `rust` | `Cargo.lock` (or `Cargo.toml`) | `cargo fetch` |
| `python` | `uv.lock`, `poetry.lock`, `Pipfile.lock`, or `requirements.txt`, in that priority order | `uv sync`, `poetry install`, `pipenv install`, or `pip install -r requirements.txt` respectively |

Any other `type` value is just a free-form label with no install behavior.

**Liveness** (`services[].liveness`) — one of:

```json
{ "type": "port", "host": "localhost", "port": 5173, "timeout": 300 }
{ "type": "http", "url": "http://localhost:4000/health", "timeout": 300 }
{ "type": "command", "command": "docker exec my-db pg_isready -U postgres", "timeout": 30 }
```

`timeout` is in seconds (default 300); a service that never becomes ready is
marked `timeout`, not stuck forever.

## `dependencies[]` / `warnings[]`

Both share the same `when[]` condition list — a check fires (dependency:
aborts startup; warning: prints a message) when **every** condition in
`when` evaluates true (omitted/empty `when` always fires):

```json
{
  "message": "docker (install: brew install --cask docker)",
  "when": [{ "commandMissing": "docker" }]
}
```

Condition types: `envSet`/`envUnset` (a var), `envNotIn` (`{var, values}`),
`commandExists`/`commandMissing`, `commandFails` (`{command, args}`, exit
code ≠ 0), `included`/`excluded` (a service name), `anyIncluded` (array of
service names). `message` (and `commandFails.command`/`args`) support
`${VAR}` / `${VAR:-default}` interpolation from `process.env`.

`warnings[]` entries can also set `service`, which prefixes the message with
`<service>: ` and skips it entirely if that service is excluded from the run.

## `shortcuts[]`

```json
{ "key": "r", "label": "restart api", "restart": "api" }
{ "key": "b", "label": "restart backend", "restart": ["api", "worker"] }
{ "key": "t", "label": "run api tests", "service": "api", "job": "npm:test" }
{ "key": "g", "label": "regenerate clients", "command": "npm run generate:api", "cwd": "api" }
```

Each shortcut picks one mutually exclusive action: `restart` (service name or array of names), `service`+`job` (a single auto-discovered job), `jobs` (array of `{ service, job }` to launch in parallel), or `command` (a literal shell command, run with `cwd` relative to the project root).

### Interactive shortcuts (`inputs[]`)

A `command`-type shortcut can collect one or more values before running,
substituting `${name}` in `command` for each:

```json
{
  "key": "m",
  "label": "run a migration",
  "command": "npm run migrate -- --env ${env}",
  "cwd": "api",
  "inputs": [
    { "name": "env", "label": "Environment", "placeholder": "staging", "default": "staging" }
  ]
}
```

- In the TUI, pressing the shortcut's key opens a popover with one text box
  per input (Enter moves to the next box, or runs the command on the last
  one; Esc cancels).
- Over MCP, `list_shortcuts` reports each shortcut's `inputs[]` so an agent
  knows what to pass, and `run_shortcut` takes a matching `inputs: {name:
  value}` argument.
- Each substituted value is shell-quoted before being spliced into
  `command`, so it can't inject additional shell syntax.
- `default` is used if an empty value is submitted. Ignored for
  `restart`-type shortcuts.
- Add `options` to restrict an input to a fixed set of values — the TUI
  shows a dropdown instead of a text box (←/→ cycles, Enter/Space/↓ or a
  click opens the list), and any other value (e.g. over MCP) is rejected.
  Entries are plain strings or `{ "value": ..., "label": ... }`; `default`
  picks the initial selection, otherwise the first option:

  ```json
  { "name": "env", "label": "Environment", "options": ["dev", { "value": "stg", "label": "Staging" }, "prod"], "default": "stg" }
  ```
- Running a `command`-type shortcut switches the TUI to the vibestackr tab,
  where its output is written.

## `jsonLog` — pretty-printing structured logs

If a service outputs one JSON object per line (Spring Boot's logback JSON
encoder, pino, winston, etc.), reformat it for display:

```json
{
  "jsonLog": {
    "format": "${@timestamp} [${level}] ${message}",
    "levelField": "level",
    "colors": { "notice": "cyan" }
  }
}
```

- `format` (required) — template built from the parsed JSON fields.
  `${field}` matches both nested objects (`${context.requestId}`) and literal
  dotted keys (e.g. ECS `${log.level}`), `@`-prefixed fields (`${@timestamp}`),
  and `${field:-default}`.
- `levelField` — which field holds the log level (supports both nested paths
  and literal dotted keys, e.g. ECS `"log.level"`), used to color the whole
  line (case-insensitive: `error`/`fatal`/`severe` → red, `warn`/`warning` →
  yellow, `debug`/`trace` → grey, anything else uncolored). Defaults to
  `"level"`.
- `colors` — overrides/extends the default level→color mapping.

Only lines that actually parse as a single JSON object are reformatted —
everything else (build tool banners, stack traces) is shown unchanged. This
is purely a display transform: the ring buffer, `--persist-logs` file, and
`vibestackr mcp`'s `get_logs` tool all still see the original raw line.