/**
 * The two data operations this bundle needs from the Harness, inlined.
 *
 * A bundle must not import `@deepseek-ai/*`: those packages resolve only from
 * the dsh installation, while this package is installed into a profile, where
 * the same specifiers are absent. Both helpers below are a handful of lines of
 * plain data manipulation, so copying the behaviour is cheaper and safer than
 * depending on the installation's internals.
 *
 * @module @whitestarlau/dsh-freehand-mode/message
 */

import { randomUUID } from 'node:crypto'

/** Fallback identity prefix for a runtime whose `crypto.randomUUID` is unavailable. */
const ID_PREFIX = `freehand-${process.pid}-${Date.now().toString(36)}`

/** Monotone counter that keeps fallback identities unique within this process. */
let fallbackCounter = 0

/** One fresh message identity. */
function nextId() {
  if (typeof randomUUID === 'function') return randomUUID()
  fallbackCounter += 1
  return `${ID_PREFIX}-${fallbackCounter}`
}

/**
 * Deep-freeze one value in place, as the Harness does before publishing a
 * message.
 *
 * @param {unknown} value - the value to freeze.
 * @returns {unknown} the same value, frozen.
 */
export function deepFreeze(value) {
  if (value === null || typeof value !== 'object' || Object.isFrozen(value)) return value
  Object.freeze(value)
  for (const entry of Object.values(value)) deepFreeze(entry)
  return value
}

/**
 * Create one identified, deep-frozen user-role message.
 *
 * Mirrors the Harness helper: detach the caller's input, attach a fresh stable
 * identity, tag the role, then freeze. The `source` the caller passes is kept
 * verbatim, including the producer `kind` and its declared `form`.
 *
 * @param {object} input - message content and the producer source.
 * @returns {object} an immutable user message with an identity.
 */
export function createUserMessage(input) {
  return deepFreeze(structuredClone({
    ...input,
    id: nextId(),
    role: 'user',
  }))
}

/**
 * Find the last raw `chunk` record of one type in a durable assistant stream.
 *
 * The stream holds packed delta runs plus raw chunks; only a raw chunk carries
 * a provider report such as `usage`. Scanning backwards finds the settlement
 * that ends the stream without copying or decoding the packed runs.
 *
 * @param {readonly object[] | undefined} stream - the event's `stream` field.
 * @param {string} type - the chunk type to match, such as `usage`.
 * @returns {object | undefined} the matching chunk, or `undefined`.
 */
export function lastStreamChunk(stream, type) {
  if (!Array.isArray(stream)) return undefined
  for (let index = stream.length - 1; index >= 0; index -= 1) {
    const record = stream[index]
    if (record?.type === 'chunk' && record.chunk?.type === type) return record.chunk
  }
  return undefined
}
