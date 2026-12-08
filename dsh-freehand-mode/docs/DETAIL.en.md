# Freehand mode

FreeHand's claim is simple: **give the model one running description, one shell, one meter line, and let it decide everything else**. This package turns that claim into one thing in DSH — an optional agent preset named `freehand-mode`, plus a small Host plugin that does three jobs, each gated per session on that preset:

1. **Narrowing the tools.** In a Freehand session every globally registered tool (MCP, computer-use, team, remote, `working_directory`, …) leaves the schema entirely; the tool list holds only the preset's own `bash` (`pwsh` on Windows).
2. **A first-step `<context>` block.** When the session first enters a step, one text block states the environment, the project instructions, and which skill files the model may read with that shell.
3. **A meter line per step.** Every later step carries one `[harness] turn …` line, which the model uses to manage its own context.

Installing the bundle changes no existing preset: all three are gated per session, so a session on any other preset keeps running exactly as before. It is not affiliated with Microsoft; "FreeHand" here names the harness whose model experience this bundle imitates.

## The four decisions

| Decision | Mainstream harness | Freehand mode |
| -------- | ------------------ | ------------- |
| Policy | Rules, workflows, and reminders in a long system prompt | About 200 words of pure description, no rules. The `persona` row uses `complete: true`, making that text the **only** system prompt, so no other plugin can add text; `includeRuntimeContext: false` keeps the optional runtime context out of the prompt too |
| Tools | A dozen preinstalled tools | Only `bash` (`pwsh` on Windows). No fs tool, no web tool, no todo, no plan mode, no subagent, no skill tool; globally registered tools are filtered out of the whole session |
| Timeouts | Fixed timeout plus polling | The model passes `timeoutMs` on each call. A long job is the model's own `nohup CMD > LOG 2>&1 &` followed by reading the log; the tool's `enableRunInBackground` and `promoteOnTimeout` are both off, so there is no second background-job mechanism to lean on |
| Memory | Automatic compaction at a threshold | No compaction row. One environment block at the start, then one meter line per step; the model decides when to wrap up and when to read a log instead of pulling all output into context |

## Only one tool

The mechanism is `ctx.tools.restrict()` on the agent's own scope:

```js
agent.ctx.tools.restrict({ allow: ['bash'] })   // ['pwsh'] on Windows
```

Details that are easy to get wrong:

- **It must run on a scoped ctx.** A Host row's own `ctx` has no scope, and `restrict()` throws `requires a scoped context (agent.ctx)`. Per-agent behaviour belongs on `agent.ctx`, which is also where `practices` puts it.
- **Read the service with `agent.ctx.get('tools')`, not `agent.ctx.tools`.** Cordis enforces a context's own `inject` list on property access, and the agent scope's inject list is not ours to declare, so property access throws `cannot get property "tools" without inject`. `get()` needs no inject and still binds the returned service to the calling context — which is exactly what keeps the restriction on that one agent.
- **`allow` is an allow-list, not a name snapshot.** The filter is intersected in every view, so a tool connected later (MCP, computer use, anything global) is filtered by the same restriction without listening to `tools/change` and rebuilding it.
- **`allow: []` cannot be used.** Only an empty *filter* (neither `allow` nor `deny`) throws; `allow: []` is a valid empty allow set, but its effect is to **remove the preset's own `bash` as well** — see the next bullet.
- **Preset-registered tools live in an ancestor scope and are filtered.** `ToolsService.view()` merges "global plus every layer of the scope chain except the viewing one" into `inherited`, and only the agent's **own** layer is exempt. The preset's `bash` sits in the preset layer, lands in `inherited`, and is therefore removed by `allow: []`; the session would end up with zero tools. Reproduced against real `cordis` + `dsh-scope` + `dsh-tools`:

  ```
  baseline agent view          : [ 'bash', 'glob', 'todo_write' ]
  restrict({ allow: [] })      : []
  restrict({ allow: ['bash'] }): [ 'bash' ]
  restrict({ allow: ['glob'] }): [ 'glob' ]        ← the preset's bash really is filtered
  ```

  Name validation still **accepts** `bash`: `restrictableNames` is built from `inherited`, so an ancestor-scope `bash` is known and `allow: ['bash']` does not throw `names unknown global tool`.
- **Not `guard`.** A guard only blocks execution; the tool stays in the schema, the model sees it and tries to call it. That is "offer then refuse", not Freehand.
- **A failure never blocks the session.** If the name does not match (for example no `bash` on Windows) the other shell name is tried; if that fails too, one warning is logged and the session stays usable with its tools un-narrowed.

Placement: once from `agent/created`, and again at the top of `agent/pre-step` (before `next()`). The second call matters because a new session's preset selection may not have reached the projection yet, so `presetForSession()` returns `null`; the tool set is resolved after pre-step, so that second call still applies to the same step. The restriction is idempotent per agent, and its disposer is lifted on `agent/disposed` and on plugin unload.

One more fact: `restrict` only covers **global and ancestor** scopes. Tools registered in the agent's own scope (this preset registers none) stay visible by design.

## The first-step `<context>` block

Appended exactly once, the first time a session enters a step:

```
<context>
<environment>
cwd: /Users/me/project
os: macOS 15.3.0 (arm64)
shell: zsh (commands run in bash -c)
date: 2026-12-08
git repository: /Users/me
</environment>
<project_instructions path="/Users/me/AGENTS.md">
…file text…
</project_instructions>
<skills>
Instructions the person keeps for particular kinds of task, one file each. Read a file when your task matches its description.
- pdf: Fill and read PDF forms (/Users/me/project/.dsh/skills/pdf/SKILL.md)
</skills>
</context>
```

- **`<environment>`**: `cwd` comes from `workingDirectory.get(session)`; `os` prefers Electron's product version (`process.getSystemVersion()`) and falls back to `node:os` `release()`; `shell` is the login shell name plus how commands actually run; `date` is the local `YYYY-MM-DD`; `git repository` appears only when the cwd is inside a repository — the `.git` directory is found by walking up, and when there is none the line is omitted rather than guessed.
- **`<project_instructions>`**: `AGENTS.md` under the repository root and under the cwd (deduplicated), in that order; a file over 40000 characters is truncated with `…[truncated; full file: <path>]`; an unreadable or empty file drops the whole section. There is no user-level `AGENTS.md`, because DSH has no such concept.
- **`<skills>`**: `ctx.skills.list()` is preferred — it already merges providers and applies each skill's invocation policy, so only entries with an absolute path and `modelInvocable` are listed. Without it (no filesystem provider mounted) the directories are scanned directly, later roots overriding earlier ones: `~/.dsh/skills`, `~/.agents/skills`, `<repo>/.dsh/skills`, `<repo>/.agents/skills`, `<repo>/.freehand/skills`, `<cwd>/.dsh/skills`, `<cwd>/.agents/skills`, `<cwd>/.freehand/skills`. A directory bundle is `<name>/SKILL.md`, a flat file is `<name>.md`; front matter must carry `name`, `description` is collapsed to one line and cut at 500 characters, and `disable-model-invocation` excludes the entry. **The list is all there is** — no skill tool; the model opens the file with its shell.
- **No `<mcp_servers>`.** FreeHand writes that section because it has a CLI reachable from the shell; DSH has no equivalent command line, and the tools are already narrowed, so listing servers would only lure the model into trying an entry point that does not exist.
- **Size and failure**: the whole block is capped at about 40000 characters (truncated, with the closing tag restored); each section degrades on its own — an unreadable file, a missing git root, or a failing skill service drops only that section; in the worst case the block is empty and no message is sent at all. A context block is never the reason a step fails.

The block and the meter line use different producer kinds: `freehand-context` and `freehand-mode`. The first is folded into the projection's `contextSent` boolean, so "was it sent" comes from the session log itself — restart, resume, and fork never send it twice. The second is only one line per step and does not affect idempotence.

In Chat the block renders as a context row (user role, non-`user` source), and it is written to the session log, so a replay shows exactly the same thing.

## The meter line

There is no meter line before the first model settlement (there is nothing to report but zeros). From the second settlement on, each step begins with one:

```
[harness] turn 3 | context 41,882 / 200,000 tokens | total in 128,460 (cached 96,000) out 4,210 | 6.4 min elapsed
```

- `turn` is the current turn; every admitted step gets one line.
- `context` is the provider-reported prompt size of the most recent request (uncached input + cache read + cache write), with the newest route's context window after the slash. With no report it says `unknown`, and it **never** invents a window.
- `total in` is the session's cumulative input (the sum of the three); `cached` is the cache-read part alone; `out` is cumulative output.
- `min elapsed` counts from session creation, one decimal; a clock that ran backwards clamps to `0.0`.

## Usage

1. Create a session and pick **Freehand mode** in the preset list (`id` is `freehand-mode`, order 20).
2. The tool list holds only `bash`. Working directory, sandbox, and approval policy come from the session settings.
3. Ask it to "list the tools you can call right now" — the answer should be `bash` alone. Ask it to call `todo_write` or an MCP tool; it should not see them at all.
4. The first context row contains the `<context>` block; after that each step carries one `[harness]` line, and the block never repeats.

## Known differences

- **No editable transcript.** DSH's session log is the only source of truth and offers no supported way for a plugin to rewrite history; a plugin can only append messages that carry a producer source.
- **AGENTS.md is not injected as a prompt.** It is one section of `<project_instructions>`; whether the model follows it is the model's decision. The preset also mounts no `agent-instructions` row — `persona.complete` keeps other prompt text out.
- **Skills are not tools.** `<skills>` is a list of readable files; loading one is the model's choice.
- **No MCP section.** See above.
- **Sandbox and approval stay with the Harness.** This package does not disable the sandbox, change approval policy, or bypass permissions. Getting closer to "one bare shell" by raising the session to Full access is the user's decision, not something the plugin does.
- **No automatic compaction and no `compact` command.** When context pressure rises, the model must choose how to wrap up.
- **On a non-Electron host the `os:` line shows the Darwin kernel version** (such as `macOS 24.6.0`), because Node cannot read the macOS product version; inside the Desktop app it shows the real product version (such as `15.3.0`).

## Why a preset may only mount packages from the installation

A preset declaration's `plugins[].name` resolves from the **dsh installation only**, never from the current profile's `node_modules`. Writing a local or profile-installed name there fails the mount with `ERR_MODULE_NOT_FOUND` and breaks the whole preset — and a broken preset never appears in the new-session list; it only shows as a broken row under Settings → Agent presets.

So this bundle separates the two roles cleanly:

- The preset (`preset-freehand-mode`) names only `@deepseek-ai/*` packages shipped with the installation: `dsh-persona`, `dsh-tool-bash`, `dsh-tool-pwsh`.
- This package's own Host row (`freehand-mode`) runs in the profile and narrows tools, writes the context block, and writes the meter line. It imports no `@deepseek-ai/*`; its only external dependency is `zod`. The two data operations it needs (building an identified user message, finding the last chunk of a stream) are a few lines of data manipulation and are inlined.

That constraint also explains the install path: installing from a directory becomes a `link:` entry, and a linked package resolves neither `@deepseek-ai/*` nor `zod`. The supported path is to install the published package by name, or to `npm pack` and install the tarball, so the package is really copied into the profile's `node_modules`.

## Turning it off and removing it

Turn off the `freehand-mode` row: the preset remains, but tools are no longer narrowed, no context block is written, and no meter line appears. The model still works from the Freehand description, which keeps promising a context block and a per-step meter that are no longer there.

Turn off the `preset-freehand-mode` row: the preset disappears from the list, and other presets are unaffected.

Removing the whole bundle removes both rows; the profile's `package.json` and `cordis.patch.yml` are rolled back by the plugin manager — do not edit them by hand.
