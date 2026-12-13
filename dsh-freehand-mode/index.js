/**
 * Freehand mode — the Host half of the bundle.
 *
 * The preset half (`preset-freehand-mode` in `cordis.patch.yml`) decides what the
 * model is: one running description and one `bash` tool. This half decides
 * what the model can reach and what it is told about itself:
 *
 * 1. every global tool is filtered out of a Freehand session, so the shell is
 *    the only tool in its schema (`ctx.tools.restrict()` on `agent.ctx`);
 * 2. the first step carries one `<context>` block — environment, project
 *    instructions, and the skill files it may read with that shell;
 * 3. every later step carries one meter line folded from the session's own
 *    committed events.
 *
 * All three are gated per session on the selecting preset, so a session on any
 * other preset runs exactly as it did before this bundle was installed.
 *
 * @module @whitestarlau/dsh-freehand-mode
 */

import { existsSync } from 'node:fs'
import { open, readdir } from 'node:fs/promises'
import { homedir, release as osRelease, userInfo } from 'node:os'
import path from 'node:path'

import { z } from 'zod'

import { contextBlock } from './context.js'
import { createUserMessage, lastStreamChunk } from './message.js'
import { meterLine } from './render.js'

/**
 * Loader entry id, and the producer name recorded on every meter message.
 * The client shows a non-`user` source kind as context, not as the user's own
 * input.
 */
export const name = 'freehand-mode'

/** The Session projection table this plugin folds into. */
export const inject = ['sessionProjections']

/** The one preset id whose sessions are measured and shortened to one tool. */
const PRESET_ID = 'freehand-mode'

/** Projection key of the accumulated token fold; host-only, so no wire view. */
const PROJECTION_KEY = 'freehandMeter'

/**
 * Producer kind of the first-step context block. Deliberately distinct from
 * the meter's kind: the fold recognises this one to decide that the block was
 * already sent, so a shared kind would make the two echo each other.
 */
const CONTEXT_KIND = 'freehand-context'

/**
 * Preset shell tool names to keep, most likely first. `allow` is an allow-list,
 * so these names are the only tools left visible and any MCP tool connected
 * later is filtered by the same restriction.
 */
const SHELL_TOOLS = process.platform === 'win32' ? ['pwsh', 'bash'] : ['bash', 'pwsh']

/** The token buckets this line prints, in fold order. */
const BUCKETS = ['uncachedInputTokens', 'cacheReadTokens', 'cacheWriteTokens', 'outputTokens']

/** Events that settle one model settlement and therefore carry usage. */
const SETTLED = new Set(['assistant/message', 'assistant/attempt'])

/** Whole-block cap for the first-step context, matching `context.js`. */
const CONTEXT_MAX_CHARS = 40000

/** Bounded read for one context input: never loads more than this many characters. */
const CONTEXT_INPUT_CHARS = 200000

/** Bounded read for one skill file: only its frontmatter is needed. */
const SKILL_INPUT_CHARS = 16000

/** One settlement's token buckets, all non-negative integers. */
const bucketSchema = z.object({
  uncachedInputTokens: z.number().int().nonnegative(),
  cacheReadTokens: z.number().int().nonnegative(),
  cacheWriteTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
}).strict()

/**
 * The fold's whole plain-JSON state: the session's running totals, the last
 * settlement (which a repeat settlement of the same step withdraws before the
 * new one is counted), and whether the first-step context block was sent.
 *
 * `contextSent` lives here rather than in memory so resume, fork, and replay
 * derive it from the log: a session that already logged the block never sends
 * it twice.
 */
const stateSchema = z.object({
  totals: bucketSchema,
  last: z.object({
    turn: z.number().int().nonnegative(),
    step: z.number().int().nonnegative(),
    buckets: bucketSchema,
  }).strict().nullable(),
  contextSent: z.boolean(),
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
  if (event.type === 'user/message') {
    // The first-step context block is durable, so its presence in the log is
    // the only record of "already sent" that survives resume and fork.
    if (event.data?.source?.kind !== CONTEXT_KIND || state.contextSent) return state
    return { ...state, contextSent: true }
  }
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

  return { ...state, totals, last: { turn, step, buckets } }
}

/** The unit this plugin registers for every session in the profile. */
const meterProjection = {
  key: PROJECTION_KEY,
  stateSchema,
  // 2 added `contextSent`; older checkpoints are discarded and refolded.
  stateVersion: 2,
  init: () => ({ totals: emptyBuckets(), last: null, contextSent: false }),
  apply: applyMeter,
}

/** The OS version a person would quote, preferring Electron's product version over the kernel. */
function osVersion() {
  const product = process.getSystemVersion?.()
  return typeof product === 'string' && product.length > 0 ? product : osRelease()
}

/** The user's login shell name, without a path. */
function shellName() {
  const fromEnv = process.env.SHELL
  if (typeof fromEnv === 'string' && fromEnv.length > 0) return path.basename(fromEnv)
  try {
    const shell = userInfo().shell
    if (typeof shell === 'string' && shell.length > 0) return path.basename(shell)
  } catch {
    // Falls through to the platform default: `userInfo()` fails on some hosts.
  }
  return process.platform === 'win32' ? 'powershell' : 'sh'
}

/** Today's local date, `YYYY-MM-DD`. */
function localDate() {
  const now = new Date()
  const month = String(now.getMonth() + 1).padStart(2, '0')
  const day = String(now.getDate()).padStart(2, '0')
  return `${now.getFullYear()}-${month}-${day}`
}

/**
 * The nearest ancestor of `start` that holds `.git`, when there is one.
 *
 * @param {string} start - the session's working directory.
 * @returns {string | undefined} the repository root, never a guess.
 */
function gitRootOf(start) {
  let directory = path.resolve(start)
  for (;;) {
    if (existsSync(path.join(directory, '.git'))) return directory
    const parent = path.dirname(directory)
    if (parent === directory) return undefined
    directory = parent
  }
}

/**
 * Read at most `maxChars` characters of a file, whatever its size.
 *
 * @param {string} file - absolute path to read.
 * @param {number} maxChars - character cap.
 * @returns {Promise<string | undefined>} the leading text, or `undefined` when unreadable.
 */
async function readCapped(file, maxChars) {
  const handle = await open(file, 'r')
  try {
    const stats = await handle.stat()
    if (!stats.isFile()) return undefined
    // UTF-8 needs at most four bytes per character; the buffer is bounded by
    // the cap, not by the file, so a huge file cannot be pulled into memory.
    const buffer = Buffer.alloc(Math.min(stats.size, maxChars * 4) + 4)
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
    const text = buffer.toString('utf8', 0, bytesRead)
    return text.length > maxChars ? text.slice(0, maxChars) : text
  } finally {
    await handle.close()
  }
}

/** Strip one matching pair of quotes from a frontmatter scalar. */
function stripQuotes(value) {
  const text = value.trim()
  if (text.length >= 2 && (text.startsWith('"') && text.endsWith('"') || text.startsWith("'") && text.endsWith("'"))) {
    return text.slice(1, -1)
  }
  return text
}

/** Whether a frontmatter scalar spells a YAML boolean true. */
function isTrue(value) {
  return value !== undefined && ['true', 'yes', 'on', '1'].includes(String(value).toLowerCase())
}

/**
 * Read the routing metadata out of one skill file's frontmatter.
 *
 * Only `name`, `description`, and `disable-model-invocation` matter here: this
 * bundle lists skill files, it never loads one.
 *
 * @param {string} text - the skill file's leading text.
 * @returns {{name: string, description: string} | undefined} the listing entry.
 */
function parseSkill(text) {
  const normalized = text.startsWith('\ufeff') ? text.slice(1) : text
  if (!normalized.startsWith('---')) return undefined
  const closing = normalized.indexOf('\n---', 3)
  if (closing < 0) return undefined
  const lines = normalized.slice(3, closing).split('\n')
  const fields = {}
  for (let index = 0; index < lines.length; index += 1) {
    const match = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/u.exec(lines[index])
    if (match === null) continue
    const [, key, rest] = match
    let value = rest
    if (/^[|>][+-]?$/u.test(value.trim())) {
      const parts = []
      let next = index + 1
      for (; next < lines.length; next += 1) {
        const line = lines[next]
        if (line.trim().length === 0) {
          parts.push('')
          continue
        }
        if (!/^\s/u.test(line)) break
        parts.push(line.trim())
      }
      index = next - 1
      value = parts.join(' ').trim()
    }
    fields[key] = stripQuotes(value)
  }
  if (isTrue(fields['disable-model-invocation'])) return undefined
  const name = typeof fields.name === 'string' ? fields.name.trim() : ''
  if (name.length === 0) return undefined
  return { name, description: typeof fields.description === 'string' ? fields.description : '' }
}

/**
 * The directories a Freehand session lists skills from, least specific first.
 *
 * @param {string | undefined} cwd - the session's working directory.
 * @param {string | undefined} gitRoot - the repository root, when there is one.
 * @returns {string[]} absolute directories, user roots before project roots.
 */
function skillRoots(cwd, gitRoot) {
  const home = homedir()
  const dshHome = typeof process.env.DSH_HOME === 'string' && process.env.DSH_HOME.length > 0
    ? process.env.DSH_HOME
    : path.join(home, '.dsh')
  const roots = [
    path.join(dshHome, 'skills'),
    path.join(home, '.agents', 'skills'),
  ]
  for (const base of [gitRoot, cwd]) {
    if (base === undefined) continue
    roots.push(path.join(base, '.dsh', 'skills'), path.join(base, '.agents', 'skills'), path.join(base, '.freehand', 'skills'))
  }
  const seen = new Set()
  return roots.filter((root) => {
    const resolved = path.resolve(root)
    if (seen.has(resolved)) return false
    seen.add(resolved)
    return true
  })
}

/**
 * Scan the skill roots for readable skill files.
 *
 * A project root listed later overrides a user root of the same name, which is
 * the priority order `dsh-skill-filesystem` uses for its own catalog.
 *
 * @param {string | undefined} cwd - the session's working directory.
 * @param {string | undefined} gitRoot - the repository root, when there is one.
 * @returns {Promise<{name: string, description: string, path: string}[]>} skill files, sorted by name.
 */
async function scanSkills(cwd, gitRoot) {
  const found = new Map()
  for (const root of skillRoots(cwd, gitRoot)) {
    let entries
    try {
      entries = await readdir(root, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      const file = entry.isDirectory()
        ? path.join(root, entry.name, 'SKILL.md')
        : entry.isFile() && entry.name.endsWith('.md')
          ? path.join(root, entry.name)
          : undefined
      if (file === undefined) continue
      try {
        const text = await readCapped(file, SKILL_INPUT_CHARS)
        if (text === undefined) continue
        const skill = parseSkill(text)
        if (skill !== undefined) found.set(skill.name, { ...skill, path: file })
      } catch {
        // An unreadable skill file drops its line, not the block.
      }
    }
  }
  return [...found.values()].sort((left, right) => left.name.localeCompare(right.name))
}

/**
 * Register the meter fold, shorten every Freehand session to one tool, and
 * prepend the listener that appends the first-step context block and the
 * per-step meter line.
 *
 * @param {import('@deepseek-ai/cordis').Context} ctx - plugin context with `sessionProjections`.
 * @returns {Promise<void>} resolves once the fold and the listeners are in place.
 */
export async function apply(ctx) {
  const projectionReady = ctx.sessionProjections.register(meterProjection)
  // The listeners await the same promise; resolving it here keeps a registration
  // failure owned by activation (a broken row) instead of the first step.
  await projectionReady

  /** Agents whose tool restriction already landed, so a retried step is a no-op. */
  const restricted = new WeakSet()
  /** Each restricted agent's exact disposers, so either teardown lifts the restriction. */
  const restrictions = new Map()
  /** Agents whose context block could not be built, so it is not retried every step. */
  const contextSkipped = new WeakSet()

  /**
   * The preset this agent actually runs.
   *
   * The recorded selection is the primary fact; a fresh Agent published from an
   * API create may not have logged it yet, and then the composition binding is
   * the authoritative answer for the same question.
   *
   * @param {object} agent - the agent to classify.
   * @returns {string | undefined} the preset id, or `undefined` when unknown.
   */
  const presetOf = (agent) => {
    const presets = ctx.get('agentPresets')
    if (presets === undefined) return undefined
    const recorded = presets.presetForSession?.(agent.session)
    if (typeof recorded === 'string') return recorded
    try {
      return presets.composedPreset?.(agent.ctx)
    } catch {
      return undefined
    }
  }

  /**
   * The tool registry as this agent's own scope sees it.
   *
   * `ctx.get()` is used rather than `agent.ctx.tools` because property access
   * enforces the context's `inject` list, and the agent scope is not ours to
   * declare. `get()` needs no inject and still binds the returned service to
   * this context, which is what makes `restrict()` apply to this agent alone.
   *
   * @param {object} agent - the agent whose scope should be narrowed.
   * @returns {object | undefined} the calling scope's tool service.
   */
  const toolsOf = (agent) => {
    const scoped = agent?.ctx
    if (scoped === undefined) return undefined
    if (typeof scoped.get === 'function') {
      const service = scoped.get('tools')
      if (service !== undefined) return service
    }
    try {
      return scoped.tools
    } catch {
      return undefined
    }
  }

  /**
   * Leave exactly the preset's shell tool visible in one Freehand session.
   *
   * `ctx.tools.restrict()` is the weakest mechanism that does this: it removes
   * the tool from the schema itself, unlike a guard, which would leave a call
   * the model can see and then fail. The filter is an allow-list, so a tool
   * connected after this call (MCP, computer use, anything global) is filtered
   * by the same restriction without rebuilding it.
   *
   * @param {object} agent - the agent whose scope should be narrowed.
   */
  const restrictToOneTool = (agent) => {
    if (restricted.has(agent)) return
    if (presetOf(agent) !== PRESET_ID) return
    restricted.add(agent)
    const tools = toolsOf(agent)
    if (tools === undefined || typeof tools.restrict !== 'function') {
      ctx.logger?.warn(`freehand-mode: no tool service on the agent scope; session ${String(agent.id)} keeps its global tools`)
      return
    }
    for (const shell of SHELL_TOOLS) {
      try {
        restrictions.set(agent, tools.restrict({ allow: [shell] }))
        return
      } catch (error) {
        // A name this scope does not register (the other platform's shell, or a
        // preset that failed to mount) is the only expected failure; try the
        // next candidate, then leave the session usable and say so once.
        if (shell === SHELL_TOOLS[SHELL_TOOLS.length - 1]) {
          ctx.logger?.warn(`freehand-mode: could not restrict tools for session ${String(agent.id)}: ${error instanceof Error ? error.message : String(error)}`)
        }
      }
    }
  }

  ctx.on('agent/created', ({ agent }) => {
    restrictToOneTool(agent)
  })

  ctx.on('agent/disposed', ({ agent }) => {
    restricted.delete(agent)
    contextSkipped.delete(agent)
    const dispose = restrictions.get(agent)
    restrictions.delete(agent)
    if (dispose !== undefined) {
      try {
        dispose()
      } catch {
        // The agent scope is already unwinding; nothing left to lift.
      }
    }
  })

  // A registration on another context has two owners: the agent scope removes
  // this on disposal, and unloading this plugin removes it too.
  ctx.effect(() => () => {
    for (const dispose of restrictions.values()) {
      try {
        dispose()
      } catch {
        // Same as above: a disposed agent scope has nothing left to lift.
      }
    }
    restrictions.clear()
  }, 'freehand-mode: lift tool restrictions')

  /**
   * The skill files a session may read with its shell.
   *
   * The skill registry is preferred when it can name instruction files, because
   * it already merges providers and applies each skill's own invocation policy.
   * Without it (a profile that mounts no filesystem provider), the roots are
   * scanned directly: the block only lists files, and the model opens them.
   *
   * @param {string | undefined} cwd - the session's working directory.
   * @returns {Promise<{name: string, description: string, path: string}[]>} skill files.
   */
  const skillsFor = async (cwd) => {
    const skills = ctx.get('skills')
    if (skills !== undefined && typeof skills.list === 'function') {
      try {
        const listed = await skills.list(cwd === undefined ? {} : { cwd })
        const fromRegistry = listed
          .filter(entry => entry?.invocation?.modelInvocable !== false)
          .filter(entry => typeof entry?.name === 'string' && entry.name.length > 0)
          .filter(entry => typeof entry?.path === 'string' && entry.path.length > 0)
          .map(entry => ({ name: entry.name, description: entry.description, path: entry.path }))
        if (fromRegistry.length > 0) return fromRegistry
      } catch {
        // Every section degrades on its own: a failing registry falls back to
        // the directory scan rather than dropping the block.
      }
    }
    return scanSkills(cwd, cwd === undefined ? undefined : gitRootOf(cwd))
  }

  /**
   * Build the first-step `<context>` block for one agent.
   *
   * Each input is gathered independently so one unreadable file, missing git
   * root, or failing registry drops its own section instead of the block.
   *
   * @param {object} agent - the agent whose session is described.
   * @returns {Promise<string>} the block, or `''` when nothing was observable.
   */
  const contextFor = async (agent) => {
    const session = agent.session
    let cwd
    try {
      cwd = ctx.get('workingDirectory')?.get(session)
    } catch {
      cwd = undefined
    }

    const gitRoot = typeof cwd === 'string' && cwd.length > 0 ? gitRootOf(cwd) : undefined

    const agentsFiles = []
    const seen = new Set()
    for (const directory of [gitRoot, cwd]) {
      if (typeof directory !== 'string' || directory.length === 0) continue
      const file = path.join(directory, 'AGENTS.md')
      if (seen.has(file)) continue
      seen.add(file)
      try {
        const text = await readCapped(file, CONTEXT_INPUT_CHARS)
        if (text !== undefined) agentsFiles.push({ path: file, text })
      } catch {
        // No project instructions file here; the section is simply absent.
      }
    }

    return contextBlock({
      cwd,
      platform: process.platform,
      release: osVersion(),
      arch: process.arch,
      shell: `${shellName()} (commands run in ${process.platform === 'win32' ? 'pwsh' : 'bash -c'})`,
      date: localDate(),
      gitRoot,
      agentsFiles,
      skills: await skillsFor(cwd),
      maxChars: CONTEXT_MAX_CHARS,
    })
  }

  ctx.on('agent/pre-step', async ({ agent, turn, signal }, next) => {
    // Before `next()`: the step's tool set is resolved after this waterfall, so a
    // session whose selection landed after `agent/created` is still narrowed for
    // this very step. Idempotent through `restricted`.
    restrictToOneTool(agent)

    const decision = await next()
    if (decision.kind === 'reject' || signal.aborted) return decision
    try {
      // Self-gate per session: only the Freehand preset is measured, so every
      // other preset keeps the prompt it was designed around.
      if (presetOf(agent) !== PRESET_ID) return decision

      const handle = await projectionReady
      ctx.fiber.assertActive()

      const state = handle.stateOf(agent.session)
      const additions = []

      if (!state.contextSent && !contextSkipped.has(agent)) {
        try {
          const text = await contextFor(agent)
          if (text === '') contextSkipped.add(agent)
          else additions.push(createUserMessage({ content: [{ type: 'text', text }], source: { kind: CONTEXT_KIND } }))
        } catch (error) {
          // A context block must never be the reason a step fails.
          contextSkipped.add(agent)
          ctx.logger?.warn(`freehand-mode: context block skipped: ${error instanceof Error ? error.message : String(error)}`)
        }
      }

      if (state.last !== null) {
        const pressure = ctx.get('tokenMeter')?.contextPressure(agent.session)
        const text = meterLine({
          turn,
          totals: state.totals,
          pressure: pressure?.pressureTokens,
          contextWindow: pressure?.contextWindow,
          startedAt: agent.session.header.createdAt,
          now: Date.now(),
        })
        additions.push(createUserMessage({
          content: [{ type: 'text', text }],
          source: { kind: name, form: 'snapshot', sections: [{ name, text }] },
        }))
      }

      if (additions.length === 0) return decision
      return { ...decision, messages: [...decision.messages, ...additions] }
    } catch (error) {
      // A measurement must never be the reason a request fails: report once and
      // let the step run exactly as it would have without this plugin.
      ctx.logger?.warn(`freehand-mode: step context skipped: ${error instanceof Error ? error.message : String(error)}`)
      return decision
    }
  }, { prepend: true })
}
