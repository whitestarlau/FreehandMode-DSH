import assert from 'node:assert/strict'
import { test } from 'node:test'

import { meterLine } from '../render.js'

test('a settled step renders one complete meter line', () => {
  const line = meterLine({
    turn: 4,
    totals: {
      uncachedInputTokens: 12345,
      cacheReadTokens: 6789,
      cacheWriteTokens: 120,
      outputTokens: 987,
    },
    pressure: 19254,
    contextWindow: 200000,
    startedAt: 0,
    now: 90000,
  })
  assert.equal(
    line,
    '[harness] turn 4 | context 19,254 / 200,000 tokens'
    + ' | total in 19,254 (cached 6,789) out 987 | 1.5 min elapsed',
  )
})

test('a missing pressure says unknown and never guesses a window', () => {
  const totals = {
    uncachedInputTokens: 1000,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    outputTokens: 500,
  }
  const expected = '[harness] turn 2 | context unknown tokens'
    + ' | total in 1,000 (cached 0) out 500 | 1.0 min elapsed'
  const withoutWindow = meterLine({ turn: 2, totals, pressure: undefined, contextWindow: undefined, startedAt: 1000, now: 61000 })
  assert.equal(withoutWindow, expected)
  // A capacity on its own is not a context size: the line still prints unknown.
  const withWindow = meterLine({ turn: 2, totals, pressure: undefined, contextWindow: 200000, startedAt: 1000, now: 61000 })
  assert.equal(withWindow, expected)
})

test('an empty session renders zeros rather than an empty field', () => {
  const line = meterLine({
    turn: 1,
    totals: {
      uncachedInputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 0,
    },
    pressure: 0,
    contextWindow: 0,
    startedAt: 5000,
    now: 5000,
  })
  assert.equal(
    line,
    '[harness] turn 1 | context 0 / 0 tokens | total in 0 (cached 0) out 0 | 0.0 min elapsed',
  )
})

test('a clock that ran backwards clamps elapsed time to zero', () => {
  const line = meterLine({
    turn: 9,
    totals: {
      uncachedInputTokens: 7,
      cacheReadTokens: 8,
      cacheWriteTokens: 9,
      outputTokens: 10,
    },
    pressure: 1200,
    contextWindow: 64000,
    startedAt: 20000,
    now: 5000,
  })
  assert.equal(
    line,
    '[harness] turn 9 | context 1,200 / 64,000 tokens'
    + ' | total in 24 (cached 8) out 10 | 0.0 min elapsed',
  )
})
