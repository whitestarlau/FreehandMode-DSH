/**
 * The one line Freehand mode adds to a step: a pure formatter with no imports,
 * so it can be exercised by `node --test` without the Harness runtime.
 *
 * @module @whitestarlau/dsh-freehand-mode/render
 */

/** Grouping for every count on the line; en-US keeps `1,234` shape stable across hosts. */
const NUMBER_FORMAT = new Intl.NumberFormat('en-US')

/** Grouping a number the same way on every platform and locale. */
function formatCount(value) {
  return NUMBER_FORMAT.format(value)
}

/** Whether a value is a number this line may print. */
function isCount(value) {
  return typeof value === 'number' && Number.isFinite(value)
}

/**
 * Render the meter line for one step.
 *
 * Shape (exact):
 * `[harness] turn 4 | context 19,254 / 200,000 tokens | total in 19,254 (cached 6,789) out 987 | 1.5 min elapsed`
 *
 * The window is printed only beside a known pressure: without a provider
 * reported prompt size there is nothing to divide by, so the line says
 * `unknown` and does not invent a capacity. A clock that ran backwards clamps
 * to `0.0` instead of going negative.
 *
 * @param {object} input - the step's measurements.
 * @param {number} input.turn - the turn that owns the step.
 * @param {object} input.totals - accumulated token buckets for the session.
 * @param {number} input.totals.uncachedInputTokens - uncached input tokens.
 * @param {number} input.totals.cacheReadTokens - cache-read input tokens.
 * @param {number} input.totals.cacheWriteTokens - cache-write input tokens.
 * @param {number} input.totals.outputTokens - output tokens.
 * @param {number | undefined} input.pressure - provider-reported prompt size, when known.
 * @param {number | undefined} input.contextWindow - newest route capacity, when known.
 * @param {number} input.startedAt - session creation time, epoch milliseconds.
 * @param {number} input.now - the current time, epoch milliseconds.
 * @returns {string} the complete meter line, without a trailing newline.
 */
export function meterLine({ turn, totals, pressure, contextWindow, startedAt, now }) {
  const pressureKnown = isCount(pressure)
  const pressureText = pressureKnown ? formatCount(pressure) : 'unknown'
  const windowText = pressureKnown && isCount(contextWindow) ? ` / ${formatCount(contextWindow)}` : ''

  const uncached = isCount(totals?.uncachedInputTokens) ? totals.uncachedInputTokens : 0
  const cacheRead = isCount(totals?.cacheReadTokens) ? totals.cacheReadTokens : 0
  const cacheWrite = isCount(totals?.cacheWriteTokens) ? totals.cacheWriteTokens : 0
  const output = isCount(totals?.outputTokens) ? totals.outputTokens : 0

  const elapsedMs = isCount(startedAt) && isCount(now) ? Math.max(0, now - startedAt) : 0
  const minutes = (elapsedMs / 60000).toFixed(1)

  return `[harness] turn ${turn} | context ${pressureText}${windowText} tokens`
    + ` | total in ${formatCount(uncached + cacheRead + cacheWrite)} (cached ${formatCount(cacheRead)})`
    + ` out ${formatCount(output)} | ${minutes} min elapsed`
}
