/**
 * Freehand mode — the Host half of the bundle.
 *
 * The preset half (`preset-freehand` in `cordis.patch.yml`) decides what the
 * model is: one running description and one `bash` tool. This half decides what
 * the model is told about itself: one meter line per step, folded from the
 * session's own committed events.
 *
 * Everything here is gated per session on the selecting preset, so a session on
 * any other preset runs exactly as it did before this bundle was installed.
 *
 * @module @local/dsh-freehand-mode
 */

import { z } from 'zod'

import { createUserMessage, lastStreamChunk } from './message.js'
import { meterLine } from './render.js'

/**
 * Loader entry id, and the producer name recorded on every meter message.
 * The client shows a non-`user` source kind as context, not as the user's own
 * input, and a `snapshot` form records the named section it assembled.
 */
export const name = 'freehand-mode'

/** The Session projection table this plugin folds into. */
export const inject = ['sessionProjections']

/** The one preset id whose sessions receive a meter line. */
const PRESET_ID = 'freehand'

/** Projection key of the accumulated token fold; host-only, so no wire view. */
const PROJECTION_KEY = 'freehandMeter'

/** The token buckets this line prints, in fold order. */
const BUCKETS = ['uncachedInputTokens', 'cacheReadTokens', 'cacheWriteTokens', 'outputTokens']

/** Events that settle one model settlement and therefore carry usage. */
const SETTLED = new Set(['assistant/message', 'assistant/attempt'])

/** One settlement's token buckets, all non-negative integers. */
const bucketSchema = z.object({
  uncachedInputTokens: z.number().int().nonnegative(),
  cacheReadTokens: z.number().int().nonnegative(),
  cacheWriteTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
}).strict()

/**
 * The fold's whole plain-JSON state: the session's running totals plus the last
 * settlement, which a repeat settlement of the same step withdraws before the
 * new one is counted.
 */
const stateSchema = z.object({
  totals: bucketSchema,
  last: z.object({
    turn: z.number().int().nonnegative(),
    step: z.number().int().nonnegative(),
    buckets: bucketSchema,
  }).strict().nullable(),
}).strict()

/** A fresh zero bucket set. */
function emptyBuckets() {
  return { uncachedInputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0 }
}

/** One usage count as the schema requires it: a non-negative integer. */
function count(value) {
  const numeric = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(numeric) && numeric > 0 ? Math.round(numeric) : 0
}

/** The four buckets of one provider usage report, with absent cache fields as zero. */
function bucketsOf(usage) {
  return {
    uncachedInputTokens: count(usage.inputTokens ?? usage.uncachedInputTokens),
    cacheReadTokens: count(usage.cacheReadTokens),
    cacheWriteTokens: count(usage.cacheWriteTokens),
    outputTokens: count(usage.outputTokens),
  }
}

/**
 * The usage an event settles with: the event's own report, otherwise the last
 * raw `usage` chunk its embedded stream recorded. An attempt that reached
 * settlement without a message usually reports only through its stream.
 *
 * @param {object | undefined} data - the settled event's `data`.
 * @returns {object | undefined} the provider usage report, when there is one.
 */
function usageOf(data) {
  const explicit = data?.usage
  if (explicit !== null && typeof explicit === 'object') return explicit
  const usage = lastStreamChunk(data?.stream, 'usage')?.usage
  return usage !== null && typeof usage === 'object' ? usage : undefined
}

/**
 * Pure fold over committed session events.
 *
 * Ignored events return the identical state reference; the projection drive
 * then performs no downstream work for them.
 *
 * @param {object} state - the state covering all prior events.
 * @param {object} event - the next committed session event.
 * @returns {object} the same reference, or the next state.
 */
function applyMeter(state, event) {
  if (event.type === 'llm/retry-started') {
    const data = event.data
    const last = state.last
    if (last === null || data?.turn !== last.turn || data?.step !== last.step) return state
    // The step is about to run again, so its previous settlement no longer
    // describes the step the model is about to be measured in.
    return { ...state, last: null }
  }
  if (!SETTLED.has(event.type)) return state

  const data = event.data
  const turn = data?.turn
  const step = data?.step
  if (!Number.isInteger(turn) || !Number.isInteger(step)) return state

  const usage = usageOf(data)
  if (usage === undefined) return state

  const buckets = bucketsOf(usage)
  const totals = { ...state.totals }
  const previous = state.last
  // A retried or re-settled step reports the whole step again, not a delta:
  // withdraw what it contributed before, then count the new report.
  if (previous !== null && previous.turn === turn && previous.step === step) {
    for (const bucket of BUCKETS) totals[bucket] = Math.max(0, totals[bucket] - previous.buckets[bucket])
  }
  for (const bucket of BUCKETS) totals[bucket] += buckets[bucket]

  return { totals, last: { turn, step, buckets } }
}

/** The unit this plugin registers for every session in the profile. */
const meterProjection = {
  key: PROJECTION_KEY,
  stateSchema,
  stateVersion: 1,
  init: () => ({ totals: emptyBuckets(), last: null }),
  apply: applyMeter,
}

/**
 * Register the meter fold and prepend the listener that appends one meter line
 * to each admitted step of a Freehand session.
 *
 * @param {import('@deepseek-ai/cordis').Context} ctx - plugin context with `sessionProjections`.
 * @returns {Promise<void>} resolves once the fold is registered and the listener answers.
 */
export async function apply(ctx) {
  const projectionReady = ctx.sessionProjections.register(meterProjection)
  // The listener awaits the same promise; resolving it here keeps a registration
  // failure owned by activation (a broken row) instead of the first step.
  await projectionReady

  ctx.on('agent/pre-step', async ({ agent, turn, signal }, next) => {
    const decision = await next()
    if (decision.kind === 'reject' || signal.aborted) return decision
    try {
      // Self-gate per session: only the Freehand preset is measured, so every
      // other preset keeps the prompt it was designed around.
      if (ctx.get('agentPresets')?.presetForSession?.(agent.session) !== PRESET_ID) return decision

      const handle = await projectionReady
      ctx.fiber.assertActive()

      const state = handle.stateOf(agent.session)
      // Nothing has settled yet in this session: there is no measurement to
      // report, and the first step would only report zeros.
      if (state.last === null) return decision

      const pressure = ctx.get('tokenMeter')?.contextPressure(agent.session)
      const text = meterLine({
        turn,
        totals: state.totals,
        pressure: pressure?.pressureTokens,
        contextWindow: pressure?.contextWindow,
        startedAt: agent.session.header.createdAt,
        now: Date.now(),
      })

      const message = createUserMessage({
        content: [{ type: 'text', text }],
        source: { kind: name, form: 'snapshot', sections: [{ name, text }] },
      })
      return { ...decision, messages: [...decision.messages, message] }
    } catch (error) {
      // A measurement must never be the reason a request fails: report once and
      // let the step run exactly as it would have without this plugin.
      ctx.logger?.warn(`freehand-mode: meter line skipped: ${error instanceof Error ? error.message : String(error)}`)
      return decision
    }
  }, { prepend: true })
}
