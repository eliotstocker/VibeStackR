# One Command. Local Stack For You and Your Agent

A Simple UI, Task Runner, and MCP server that brings up your local stack in dependency order, watches liveness, wires up keyboard shortcuts, and allows your agent to see exactly what you can see. All driven by a single config file in your monorepo or meta-repo, Built for your coding agent as much as for you. Your agent can write the config for you, drive and observe the stack via MCP, and reload it on the fly, no restart needed.

:::cta
- `npx vibestackr`
- [View on GitHub](https://github.com/eliotstocker/VibeStackR){.btn-primary}
:::

{{include:snippets/demo.html}}

## Get going with one command {#get-going}

Navigate to the root of your monorepo / meta-repo and run:

```bash
npx vibestackr init
```

This will call your CLI agent to generate your multi-service config.

Have more than one agent installed? Use `--agent` to specify which CLI agent to use for config generation.

## Features {#features}

Everything your local stack needs in one portable TUI.

:::features
### Dependency-ordered startup
Declare `dependsOn` between services, and on installed tools. Auto-installs dependencies on first run or lockfile change (`npm`, `pnpm`, `yarn`, `bun`, `go`, `rust`, `python`).

### Real liveness checks
Port, HTTP, or command checks flip a service to *ready*.

### One-shot steps
Migrations, builds, one-off docker runs — mark them `oneShot` and they run to completion instead of being treated as long-running.

### Keyboard shortcuts
Restart a service or run an arbitrary command with a shortcut key, or from your agent. Need a value at run time? Prompt for it with a text box, or a dropdown of fixed `options`.

### Background & reattach
Detach the UI and the stack keeps running as a daemon; run `npx vibestackr` again from anywhere in the project to reattach, or inspect and manage it straight from your shell with `status`, `logs [-f]`, `restart`, `stop [service]`, and `reload`.

### Per-service logs
Every service gets its own scrollback tab, with `/` filtering, `Shift+C` view clearing, `Shift+K` single-service stopping, and an optional `--persist-logs` if you want them on disk too. Progress bars and spinners redraw in place instead of repeating a line per frame, and a line still being written shows up live.
:::

## Built for you *and* your AI coding agent {#agents}

Not a human-facing Terminal UI with an API bolted on after the fact — the agent-facing surface is a first-class citizen.

- `vibestackr init` hands an agent the job of writing your config in the first place (or `vibestackr mcp --init` to just wire up project MCP configs).
- `vibestackr mcp` lets an agent read status/logs, restart a service, or trigger a shortcut mid-session, without leaving its own context.
- `vibestackr config "add a postgres docker instance and make the java service depend on it"` updates your config file using your installed agent CLI.

Your agent can now write code, restart the running service, check the status, read the logs (including a progress bar or prompt that hasn't printed a newline yet), debug the issue, and iterate.

## One YAML file, your whole stack {#config}

```yaml
name: MyApp
services:
  - name: postgres
    cwd: .
    command: sh
    args: ["-c", "docker start myapp-postgres 2>/dev/null || docker run -d --name myapp-postgres -e POSTGRES_PASSWORD=password -p 5432:5432 postgres:16"]
    oneShot: true
    liveness: { type: command, command: docker exec myapp-postgres pg_isready -U postgres }
  - name: api
    cwd: api
    command: npm
    args: ["run", "dev"]
    note: http://localhost:4000
    dependsOn: ["postgres"]
    liveness: { type: http, url: http://localhost:4000/health }
```

**Every field, every check type, and full examples are in the [complete configuration guide ->](config-details.html)**
