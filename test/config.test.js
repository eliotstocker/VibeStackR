'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { loadConfig, findProjectRoot } = require('../lib/config')

function withTmpDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vibestackr-config-test-'))
  try {
    return fn(dir)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

test('loads .vibestackr.json', () => {
  withTmpDir((dir) => {
    fs.writeFileSync(path.join(dir, '.vibestackr.json'), JSON.stringify({ services: [{ name: 'web', command: 'true' }] }))
    const { config, file } = loadConfig(dir)
    assert.equal(config.services[0].name, 'web')
    assert.match(file, /\.vibestackr\.json$/)
  })
})

test('loads .vibestackr (no extension, still JSON)', () => {
  withTmpDir((dir) => {
    fs.writeFileSync(path.join(dir, '.vibestackr'), JSON.stringify({ services: [{ name: 'web', command: 'true' }] }))
    const { config, file } = loadConfig(dir)
    assert.equal(config.services[0].name, 'web')
    assert.match(file, /\.vibestackr$/)
  })
})

test('loads .vibestackr.yaml', () => {
  withTmpDir((dir) => {
    fs.writeFileSync(path.join(dir, '.vibestackr.yaml'), 'services:\n  - name: web\n    command: "true"\n')
    const { config, file } = loadConfig(dir)
    assert.equal(config.services[0].name, 'web')
    assert.match(file, /\.vibestackr\.yaml$/)
  })
})

test('loads .vibestackr.yml', () => {
  withTmpDir((dir) => {
    fs.writeFileSync(path.join(dir, '.vibestackr.yml'), 'services:\n  - name: web\n    command: "true"\n')
    const { config } = loadConfig(dir)
    assert.equal(config.services[0].name, 'web')
  })
})

test('throws a clear error when no config exists', () => {
  withTmpDir((dir) => {
    assert.throws(() => loadConfig(dir), /no config found/)
  })
})

test('throws a clear error when more than one config exists', () => {
  withTmpDir((dir) => {
    fs.writeFileSync(path.join(dir, '.vibestackr.json'), '{"services":[]}')
    fs.writeFileSync(path.join(dir, '.vibestackr.yaml'), 'services: []\n')
    assert.throws(() => loadConfig(dir), /multiple configs found/)
  })
})

test('an explicit path (--config) skips auto-discovery entirely, even with an unconventional name', () => {
  withTmpDir((dir) => {
    fs.writeFileSync(path.join(dir, 'custom.config.json'), JSON.stringify({ services: [{ name: 'web', command: 'true' }] }))
    const { config, file } = loadConfig(dir, 'custom.config.json')
    assert.equal(config.services[0].name, 'web')
    assert.match(file, /custom\.config\.json$/)
  })
})

test('an explicit path is resolved relative to root when not absolute', () => {
  withTmpDir((dir) => {
    fs.mkdirSync(path.join(dir, 'nested'))
    fs.writeFileSync(path.join(dir, 'nested', 'app.yaml'), 'services:\n  - name: web\n    command: "true"\n')
    const { config } = loadConfig(dir, 'nested/app.yaml')
    assert.equal(config.services[0].name, 'web')
  })
})

test('an explicit path that does not exist throws a clear error', () => {
  withTmpDir((dir) => {
    assert.throws(() => loadConfig(dir, 'missing.json'), /config file not found/)
  })
})

test('rejects a config missing a required field, naming the field', () => {
  withTmpDir((dir) => {
    fs.writeFileSync(path.join(dir, '.vibestackr.json'), JSON.stringify({ services: [{ name: 'web' }] }))
    assert.throws(() => loadConfig(dir), (err) => {
      assert.match(err.message, /doesn't match the expected schema/)
      assert.match(err.message, /\/services\/0/)
      assert.match(err.message, /'command'/)
      return true
    })
  })
})

test('accepts shortcut inputs[].options in both string and {value,label} form, rejects an empty list', () => {
  withTmpDir((dir) => {
    const withOptions = (options) => JSON.stringify({
      services: [],
      shortcuts: [{ key: 'd', label: 'deploy', command: 'deploy ${env}', inputs: [{ name: 'env', options }] }],
    })
    fs.writeFileSync(path.join(dir, '.vibestackr.json'), withOptions(['dev', { value: 'stg', label: 'Staging' }]))
    assert.equal(loadConfig(dir).config.shortcuts[0].inputs[0].options.length, 2)
    fs.writeFileSync(path.join(dir, '.vibestackr.json'), withOptions([]))
    assert.throws(() => loadConfig(dir), /options/)
  })
})

test('rejects an unrecognized top-level property, naming it', () => {
  withTmpDir((dir) => {
    fs.writeFileSync(path.join(dir, '.vibestackr.json'), JSON.stringify({ services: [], notARealField: true }))
    assert.throws(() => loadConfig(dir), (err) => {
      assert.match(err.message, /'notARealField'/)
      return true
    })
  })
})

test('rejects an invalid liveness type, and reports every problem at once (not just the first)', () => {
  withTmpDir((dir) => {
    const config = {
      services: [
        { name: 'web' }, // missing `command`
        { name: 'db', command: 'true', liveness: { type: 'smoke-signal' } }, // not a real liveness type
      ],
    }
    fs.writeFileSync(path.join(dir, '.vibestackr.json'), JSON.stringify(config))
    assert.throws(() => loadConfig(dir), (err) => {
      assert.match(err.message, /'command'/)
      assert.match(err.message, /\/services\/1\/liveness/)
      return true
    })
  })
})

test('accepts a valid config using every top-level and service field', () => {
  withTmpDir((dir) => {
    const config = {
      name: 'MyApp',
      services: [
        {
          name: 'web',
          type: 'node',
          cwd: '.',
          command: 'npm',
          args: ['run', 'dev'],
          env: { FOO: 'bar' },
          note: 'http://localhost:3000',
          oneShot: false,
          watcher: true,
          dependsOn: [],
          liveness: { type: 'port', host: 'localhost', port: 3000, timeout: 60 },
          onSuccess: 'echo done',
          onReady: 'echo ready',
          jsonLog: { format: '${message}', levelField: 'level', colors: { notice: 'cyan' } },
        },
      ],
      dependencies: [{ message: 'need docker', when: [{ commandMissing: 'docker' }] }],
      warnings: [{ service: 'web', message: 'heads up', when: [{ envUnset: 'FOO' }] }],
      shortcuts: [{ key: 'r', label: 'restart web', restart: 'web' }],
    }
    fs.writeFileSync(path.join(dir, '.vibestackr.json'), JSON.stringify(config))
    assert.doesNotThrow(() => loadConfig(dir))
  })
})

test('findProjectRoot returns startDir itself when the config lives there', () => {
  withTmpDir((dir) => {
    fs.writeFileSync(path.join(dir, '.vibestackr.json'), '{"services":[]}')
    assert.equal(fs.realpathSync(findProjectRoot(dir)), fs.realpathSync(dir))
  })
})

test('findProjectRoot walks upward to find a config from a nested subdirectory', () => {
  withTmpDir((dir) => {
    fs.writeFileSync(path.join(dir, '.vibestackr.yaml'), 'services: []\n')
    const nested = path.join(dir, 'packages', 'api', 'src')
    fs.mkdirSync(nested, { recursive: true })
    assert.equal(fs.realpathSync(findProjectRoot(nested)), fs.realpathSync(dir))
  })
})

test('findProjectRoot prefers the closest ancestor config over a further one', () => {
  withTmpDir((dir) => {
    fs.writeFileSync(path.join(dir, '.vibestackr.json'), '{"services":[]}')
    const nested = path.join(dir, 'packages', 'api')
    fs.mkdirSync(nested, { recursive: true })
    fs.writeFileSync(path.join(nested, '.vibestackr.json'), '{"services":[]}')
    assert.equal(fs.realpathSync(findProjectRoot(nested)), fs.realpathSync(nested))
  })
})

test('findProjectRoot falls back to startDir when no config exists anywhere above it', () => {
  withTmpDir((dir) => {
    const nested = path.join(dir, 'a', 'b')
    fs.mkdirSync(nested, { recursive: true })
    assert.equal(fs.realpathSync(findProjectRoot(nested)), fs.realpathSync(nested))
  })
})

test('findProjectRoot and findConfigFile ignore directories with candidate names', () => {
  withTmpDir((dir) => {
    fs.mkdirSync(path.join(dir, '.vibestackr'))
    assert.throws(() => loadConfig(dir), /no config found/)
    const nested = path.join(dir, 'nested')
    fs.mkdirSync(nested)
    assert.equal(fs.realpathSync(findProjectRoot(nested)), fs.realpathSync(nested))
  })
})

test('findProjectRoot and findConfigFile ignore directories with candidate names and find real config files', () => {
  withTmpDir((dir) => {
    fs.mkdirSync(path.join(dir, '.vibestackr'))
    fs.writeFileSync(path.join(dir, '.vibestackr.json'), JSON.stringify({ services: [{ name: 'web', command: 'true' }] }))
    const { config, file } = loadConfig(dir)
    assert.equal(config.services[0].name, 'web')
    assert.match(file, /\.vibestackr\.json$/)
  })
})

test('loadConfig with explicit path that is a directory throws a clear error', () => {
  withTmpDir((dir) => {
    const dirPath = path.join(dir, 'config-dir')
    fs.mkdirSync(dirPath)
    assert.throws(() => loadConfig(dir, 'config-dir'), /config path is not a file/)
  })
})

test('rejects an options-backed input whose default is not one of its options', () => {
  withTmpDir((dir) => {
    fs.writeFileSync(path.join(dir, '.vibestackr.json'), JSON.stringify({
      services: [],
      shortcuts: [{ key: 'd', label: 'deploy', command: 'deploy ${env}', inputs: [{ name: 'env', options: ['dev', { value: 'stg' }], default: 'prod' }] }],
    }))
    assert.throws(() => loadConfig(dir), (err) => {
      assert.match(err.message, /\/shortcuts\/0\/inputs\/0\/default: 'prod' isn't one of its options \(dev, stg\)/)
      return true
    })
  })
})

test('rejects duplicate service names', () => {
  withTmpDir((dir) => {
    fs.writeFileSync(path.join(dir, '.vibestackr.json'), JSON.stringify({
      services: [{ name: 'api', command: 'true' }, { name: 'api', command: 'true' }],
    }))
    assert.throws(() => loadConfig(dir), /duplicate service name 'api'/)
  })
})

test('rejects circular dependsOn dependencies', () => {
  withTmpDir((dir) => {
    fs.writeFileSync(path.join(dir, '.vibestackr.json'), JSON.stringify({
      services: [
        { name: 'a', command: 'true', dependsOn: ['b'] },
        { name: 'b', command: 'true', dependsOn: ['a'] },
      ],
    }))
    assert.throws(() => loadConfig(dir), /circular dependsOn.*a -> b -> a/)
  })
})

test('rejects duplicate shortcut keys and built-in TUI key collisions', () => {
  withTmpDir((dir) => {
    fs.writeFileSync(path.join(dir, '.vibestackr.json'), JSON.stringify({
      services: [],
      shortcuts: [
        { key: 'q', label: 'bad builtin', command: 'true' },
        { key: '/', label: 'bad filter builtin', command: 'true' },
        { key: 'C', label: 'bad clear builtin', command: 'true' },
        { key: 'c', label: 'lowercase c is allowed', command: 'true' },
        { key: 'x', label: 'first', command: 'true' },
        { key: 'x', label: 'dup', command: 'true' },
      ],
    }))
    assert.throws(() => loadConfig(dir), (err) => {
      assert.match(err.message, /'q' conflicts with a built-in TUI key/)
      assert.match(err.message, /'\/' conflicts with a built-in TUI key/)
      assert.match(err.message, /'C' conflicts with a built-in TUI key/)
      assert.doesNotMatch(err.message, /'c' conflicts/)
      assert.match(err.message, /duplicate shortcut key 'x'/)
      return true
    })
  })
})

test('rejects shortcuts with missing, partial, or conflicting action fields', () => {
  withTmpDir((dir) => {
    fs.writeFileSync(path.join(dir, '.vibestackr.json'), JSON.stringify({
      services: [{ name: 'api', command: 'true' }],
      shortcuts: [
        { key: 'a', label: 'no action' },
        { key: 'c', label: 'partial job', service: 'api' },
        { key: 'd', label: 'both', restart: 'api', command: 'echo hi' },
      ],
    }))
    assert.throws(() => loadConfig(dir), (err) => {
      assert.match(err.message, /must specify one action/)
      assert.match(err.message, /'service' and 'job' must be specified together/)
      assert.match(err.message, /mutually exclusive/)
      return true
    })
  })
})
