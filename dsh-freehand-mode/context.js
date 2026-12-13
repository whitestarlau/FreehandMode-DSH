/**
 * The `<context>` block Freehand puts in front of a session's first step: a
 * pure formatter with no imports, so `node --test` can pin its exact text.
 *
 * Everything that touches the disk — reading `AGENTS.md`, scanning skill
 * roots, resolving the git root — stays in `index.js`; this module only lays
 * out what it is handed.
 *
 * @module @whitestarlau/dsh-freehand-mode/context
 */

/** Per-file cap for one project instruction file. */
const PER_FILE_LIMIT = 40000

/** Whole-block cap, the same order of magnitude as Freehand's `max_chars`. */
const DEFAULT_MAX_CHARS = 40000

/** Routing description cap for one skill line. */
const SKILL_DESCRIPTION_LIMIT = 500

/** Freehand's own wording for the skills list, verbatim. */
const SKILLS_PREAMBLE = 'Instructions the person keeps for particular kinds of task, one file each. '
  + 'Read a file when your task matches its description.'

/** Product names for the platforms whose `os.release()` is not self-describing. */
const PRODUCT_NAMES = { darwin: 'macOS', win32: 'Windows', linux: 'Linux', freebsd: 'FreeBSD', openbsd: 'OpenBSD' }

/** Collapse a value to one line and bound it. */
function oneLine(value, limit) {
  const text = typeof value === 'string' ? value.replace(/\s+/gu, ' ').trim() : ''
  return text.length <= limit ? text : `${text.slice(0, limit)}…`
}

/** Present a value that may be absent. */
function present(value) {
  return typeof value === 'string' && value.length > 0
}

/**
 * Render the `<context>` block for one session's first step.
 *
 * Only what the caller could actually observe appears: a missing git root,
 * project instructions file, or skill list drops its section instead of
 * leaving an empty element behind. `''` means nothing at all was observable
 * and the caller should send no context message.
 *
 * @param {object} input - the facts the caller gathered.
 * @param {string | undefined} input.cwd - the session's working directory.
 * @param {string | undefined} input.platform - `process.platform` value.
 * @param {string | undefined} input.release - OS product/kernel version.
 * @param {string | undefined} input.arch - `process.arch` value.
 * @param {string | undefined} input.shell - shell name plus how commands run.
 * @param {string | undefined} input.date - local date, `YYYY-MM-DD`.
 * @param {string | undefined} input.gitRoot - repository root, when cwd is in one.
 * @param {readonly {path: string, text: string}[] | undefined} input.agentsFiles - project instruction files, in order.
 * @param {readonly {name: string, description?: string, path: string}[] | undefined} input.skills - readable skill files.
 * @param {number | undefined} input.maxChars - whole-block cap.
 * @returns {string} the complete block, or `''` when nothing was observable.
 */
export function contextBlock({
  cwd,
  platform,
  release,
  arch,
  shell,
  date,
  gitRoot,
  agentsFiles,
  skills,
  maxChars,
} = {}) {
  const environment = []
  if (present(cwd)) environment.push(`cwd: ${cwd}`)
  if (present(platform)) {
    const product = PRODUCT_NAMES[platform] ?? platform
    const version = present(release) ? ` ${release}` : ''
    const architecture = present(arch) ? ` (${arch})` : ''
    environment.push(`os: ${product}${version}${architecture}`)
  }
  if (present(shell)) environment.push(`shell: ${shell}`)
  if (present(date)) environment.push(`date: ${date}`)
  if (present(gitRoot)) environment.push(`git repository: ${gitRoot}`)

  const instructions = (agentsFiles ?? [])
    // A file that is missing, empty, or whitespace-only is no instruction at all.
    .filter(file => present(file?.path) && typeof file.text === 'string' && file.text.trim().length > 0)
    .map((file) => {
      const text = file.text.length > PER_FILE_LIMIT
        ? `${file.text.slice(0, PER_FILE_LIMIT)}\n…[truncated; full file: ${file.path}]`
        : file.text
      return `<project_instructions path="${file.path}">\n${text.trimEnd()}\n</project_instructions>`
    })

  const listed = (skills ?? [])
    .filter(skill => present(skill?.name) && present(skill.path))
    .map((skill) => {
      const description = oneLine(skill.description, SKILL_DESCRIPTION_LIMIT)
      const head = description.length > 0 ? `${skill.name}: ${description}` : skill.name
      return `- ${head} (${skill.path})`
    })

  const sections = []
  if (environment.length > 0) sections.push(`<environment>\n${environment.join('\n')}\n</environment>`)
  sections.push(...instructions)
  if (listed.length > 0) sections.push(`<skills>\n${SKILLS_PREAMBLE}\n${listed.join('\n')}\n</skills>`)

  if (sections.length === 0) return ''
  const block = `<context>\n${sections.join('\n')}\n</context>`

  const limit = typeof maxChars === 'number' && maxChars > 0 ? maxChars : DEFAULT_MAX_CHARS
  if (block.length <= limit) return block
  return `${block.slice(0, limit)}\n…[truncated; context block exceeded ${limit} characters]\n</context>`
}
