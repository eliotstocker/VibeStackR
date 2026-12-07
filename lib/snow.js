'use strict'

const SNOW_TICK_MS = 180
const SNOW_BLOCKS = ['▁', '▂', '▃', '▄', '▅', '▆', '▇', '█']
const SUB_LEVELS = SNOW_BLOCKS.length
const ACCUMULATE_CHANCE = 0.5

// Stick to width-1 ASCII/Latin-1 glyphs since emoji-prone snowflakes (e.g. U+2744)
// can render double-width on macOS terminals and misalign blessed's cell grid.
const SNOW_LAYERS = [
  { glyphs: ['.', '·'], minVy: 0.25, maxVy: 0.4, fg: 'grey' },
  { glyphs: ['·', '°'], minVy: 0.45, maxVy: 0.65, fg: '#c8dce8' },
  { glyphs: ['*', '°'], minVy: 0.7, maxVy: 0.95, fg: 'white' },
]

function isSnowSeason(date = new Date()) {
  return date.getMonth() === 11 && date.getDate() >= 12 && date.getDate() <= 31
}

function createSnowField({ random = Math.random } = {}) {
  let width = 0
  let height = 0
  let flakes = []
  let pile = []

  function targetCount(w, h) {
    if (w < 1 || h < 1) return 0
    return Math.max(6, Math.min(80, Math.round((w * h) / 60)))
  }

  function maxUnits(h) {
    // Skip accumulation on very short terminals so drifts never crowd the 3-row logo.
    if (h < 5) return 0
    return Math.min(24, Math.max(SUB_LEVELS, Math.floor(h * 0.15) * SUB_LEVELS))
  }

  function deposit(col) {
    const cap = maxUnits(height)
    if (cap < 1 || col < 0 || col >= width) return
    const left = col > 0 ? col - 1 : -1
    const right = col + 1 < width ? col + 1 : -1
    let target = col
    const cur = pile[col]
    const leftLow = left > -1 && pile[left] < cap && (cur >= cap || cur - pile[left] >= 2)
    const rightLow = right > -1 && pile[right] < cap && (cur >= cap || cur - pile[right] >= 2)
    if (leftLow && rightLow) {
      if (pile[left] < pile[right]) target = left
      else if (pile[right] < pile[left]) target = right
      else target = random() < 0.5 ? left : right
    } else if (leftLow) {
      target = left
    } else if (rightLow) {
      target = right
    }
    if (pile[target] < cap) pile[target] += 1
  }

  function spawnFlake(y) {
    const r = random()
    // Weight toward dimmer background layers so bright flakes stay subtle accents.
    const layer = r < 0.45 ? 0 : r < 0.8 ? 1 : 2
    const spec = SNOW_LAYERS[layer]
    const ch = spec.glyphs[Math.floor(random() * spec.glyphs.length)]
    return {
      x: random() * width,
      y,
      vy: spec.minVy + random() * (spec.maxVy - spec.minVy),
      phase: random() * Math.PI * 2,
      swaySpeed: 0.12 + random() * 0.16,
      swayStep: 0.08 + random() * 0.14,
      drift: (random() - 0.5) * 0.08,
      layer,
      ch,
    }
  }

  function resize(w, h) {
    w = Math.max(0, w | 0)
    h = Math.max(0, h | 0)
    if (w === width && h === height) return
    const prevWidth = width
    const prevPile = pile
    width = w
    height = h
    if (width < 1 || height < 1) {
      flakes = []
      pile = []
      return
    }
    const cap = maxUnits(height)
    const nextPile = new Array(width)
    for (let x = 0; x < width; x++) {
      if (prevWidth > 0 && prevPile.length > 0) {
        nextPile[x] = Math.min(cap, prevPile[Math.floor((x * prevWidth) / width)] || 0)
      } else {
        nextPile[x] = 0
      }
    }
    pile = nextPile
    flakes = flakes.filter((f) => f.y < height)
    for (const f of flakes) f.x = ((f.x % width) + width) % width
    const target = targetCount(width, height)
    if (flakes.length > target) flakes.length = target
    while (flakes.length < target) flakes.push(spawnFlake(random() * height))
  }

  function step() {
    if (width < 1 || height < 1) return
    for (let i = 0; i < flakes.length; i++) {
      const f = flakes[i]
      const col = Math.min(width - 1, Math.max(0, Math.floor(f.x)))
      const surfaceY = height - (pile[col] || 0) / SUB_LEVELS
      f.y += f.vy
      if (f.y >= surfaceY) {
        if (random() < ACCUMULATE_CHANCE) deposit(col)
        flakes[i] = spawnFlake(0)
        continue
      }
      f.phase += f.swaySpeed
      f.x = (((f.x + Math.sin(f.phase) * f.swayStep + f.drift) % width) + width) % width
    }
  }

  return {
    resize,
    step,
    getFlakes: () => flakes,
    getPile: () => pile,
  }
}

module.exports = {
  SNOW_TICK_MS,
  SNOW_LAYERS,
  SNOW_BLOCKS,
  isSnowSeason,
  createSnowField,
}
