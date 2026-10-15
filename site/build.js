'use strict'

const path = require('path')
const { execFileSync } = require('child_process')

const SITE_DIR = __dirname
const cli = path.resolve(SITE_DIR, '..', 'node_modules', '.bin', 'stackr-site')

execFileSync(process.execPath, [cli, 'build', SITE_DIR, '-o', SITE_DIR], { stdio: 'inherit' })
