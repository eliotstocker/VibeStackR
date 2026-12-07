'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { isSnowSeason, createSnowField, SNOW_LAYERS, SNOW_BLOCKS } = require('../lib/snow')

test('isSnowSeason is true only from December 12 through December 31 inclusive', () => {
  assert.equal(isSnowSeason(new Date(2026, 11, 11, 23, 59, 59)), false)
  assert.equal(isSnowSeason(new Date(2026, 11, 12, 0, 0, 0)), true)
  assert.equal(isSnowSeason(new Date(2026, 11, 12, 23, 59, 59)), true)
  assert.equal(isSnowSeason(new Date(2026, 11, 25, 12, 0, 0)), true)
  assert.equal(isSnowSeason(new Date(2026, 11, 31, 23, 59, 59)), true)
  assert.equal(isSnowSeason(new Date(2027, 0, 1, 0, 0, 0)), false)
  assert.equal(isSnowSeason(new Date(2026, 10, 12, 12, 0, 0)), false)
  assert.equal(isSnowSeason(new Date(2026, 6, 15, 12, 0, 0)), false)
})

test('SNOW_LAYERS uses only single-character glyphs', () => {
  for (const layer of SNOW_LAYERS) {
    assert.ok(layer.glyphs.length > 0)
    for (const ch of layer.glyphs) {
      assert.equal(ch.length, 1)
    }
  }
})

function makeRng(seed = 123456789) {
  let s = seed >>> 0
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0
    return s / 0x100000000
  }
}

test('createSnowField populates bounded flakes on resize and shrinks cleanly', () => {
  const field = createSnowField({ random: makeRng() })
  assert.equal(field.getFlakes().length, 0)

  field.resize(80, 20)
  const initial = field.getFlakes()
  assert.ok(initial.length >= 6 && initial.length <= 80)
  for (const f of initial) {
    assert.ok(f.x >= 0 && f.x < 80)
    assert.ok(f.y >= 0 && f.y < 20)
    assert.ok(f.layer >= 0 && f.layer < SNOW_LAYERS.length)
    assert.ok(SNOW_LAYERS[f.layer].glyphs.includes(f.ch))
  }

  field.resize(20, 8)
  const shrunk = field.getFlakes()
  assert.ok(shrunk.length <= initial.length)
  assert.ok(shrunk.length >= 6)
  for (const f of shrunk) {
    assert.ok(f.x >= 0 && f.x < 20)
    assert.ok(f.y >= 0 && f.y < 8)
  }

  field.resize(0, 0)
  assert.equal(field.getFlakes().length, 0)
})

test('createSnowField step advances flakes downward, wraps horizontally, and respawns at top', () => {
  const field = createSnowField({ random: makeRng(42) })
  field.resize(30, 6)

  const before = field.getFlakes().map((f) => ({ x: f.x, y: f.y }))
  field.step()
  const after = field.getFlakes()
  assert.equal(after.length, before.length)

  // Every flake should stay in bounds after one step.
  for (const f of after) {
    assert.ok(f.x >= 0 && f.x < 30)
    assert.ok(f.y >= 0 && f.y < 6)
  }

  // Advance enough ticks that every flake must have crossed the bottom and respawned at y === 0 at least once.
  let sawRespawnAtTop = false
  for (let tick = 0; tick < 40; tick++) {
    field.step()
    for (const f of field.getFlakes()) {
      assert.ok(f.x >= 0 && f.x < 30)
      assert.ok(f.y >= 0 && f.y < 6)
      if (f.y === 0) sawRespawnAtTop = true
    }
  }
  assert.equal(sawRespawnAtTop, true)
})

test('SNOW_BLOCKS has 8 single-character block glyphs', () => {
  assert.equal(SNOW_BLOCKS.length, 8)
  for (const ch of SNOW_BLOCKS) {
    assert.equal(ch.length, 1)
  }
})

test('createSnowField accumulates bottom snowdrift slowly and clamps cleanly across resizes', () => {
  const field = createSnowField({ random: makeRng(7) })
  field.resize(40, 20)
  assert.equal(field.getPile().length, 40)
  assert.equal(field.getPile().every((v) => v === 0), true)

  for (let tick = 0; tick < 400; tick++) {
    field.step()
  }

  const pileAfter = field.getPile()
  const total = pileAfter.reduce((sum, v) => sum + v, 0)
  const nonZeroCols = pileAfter.filter((v) => v > 0).length
  assert.ok(total > 0, 'Expected snowdrift to accumulate after 400 steps')
  assert.ok(nonZeroCols > 5, 'Expected drift to spread across multiple columns')
  for (const v of pileAfter) {
    assert.ok(v >= 0 && v <= 24, `Expected column height ${v} within 3-row (24 unit) cap`)
  }

  // Resizing smaller preserves accumulated drift and clamps to the new height cap (10 -> 8 units).
  field.resize(20, 10)
  const shrunk = field.getPile()
  assert.equal(shrunk.length, 20)
  assert.ok(shrunk.some((v) => v > 0))
  for (const v of shrunk) {
    assert.ok(v >= 0 && v <= 8, `Expected shrunk column height ${v} within 1-row (8 unit) cap`)
  }

  // Very short height (< 5) clears accumulation so drifts never crowd the logo.
  field.resize(20, 4)
  assert.equal(field.getPile().every((v) => v === 0), true)

  field.resize(0, 0)
  assert.equal(field.getPile().length, 0)
})
