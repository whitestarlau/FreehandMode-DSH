import assert from 'node:assert/strict'
import { test } from 'node:test'

import { contextBlock } from '../context.js'

const SKILLS_PREAMBLE = 'Instructions the person keeps for particular kinds of task, one file each. '
  + 'Read a file when your task matches its description.'

test('a complete session context carries environment, instructions, and skills', () => {
  const block = contextBlock({
    cwd: '/Users/x/proj',
    platform: 'darwin',
    release: '15.3',
    arch: 'arm64',
    shell: 'zsh (commands run in bash -c)',
    date: '2026-12-08',
    gitRoot: '/Users/x',
    agentsFiles: [{ path: '/Users/x/AGENTS.md', text: 'Use tabs.\n' }],
    skills: [
      { name: 'pdf', description: 'Fill\nPDF forms.', path: '/Users/x/.dsh/skills/pdf/SKILL.md' },
      { name: 'xlsx', description: '', path: '/Users/x/.dsh/skills/xlsx/SKILL.md' },
    ],
  })
  assert.equal(block, [
    '<context>',
    '<environment>',
    'cwd: /Users/x/proj',
    'os: macOS 15.3 (arm64)',
    'shell: zsh (commands run in bash -c)',
    'date: 2026-12-08',
    'git repository: /Users/x',
    '</environment>',
    '<project_instructions path="/Users/x/AGENTS.md">',
    'Use tabs.',
    '</project_instructions>',
    '<skills>',
    SKILLS_PREAMBLE,
    '- pdf: Fill PDF forms. (/Users/x/.dsh/skills/pdf/SKILL.md)',
    '- xlsx (/Users/x/.dsh/skills/xlsx/SKILL.md)',
    '</skills>',
    '</context>',
  ].join('\n'))
})

test('a bare session carries environment only', () => {
  const block = contextBlock({
    cwd: '/tmp',
    platform: 'linux',
    release: '6.9.0',
    shell: 'bash (commands run in bash -c)',
    date: '2026-12-08',
  })
  assert.equal(block, [
    '<context>',
    '<environment>',
    'cwd: /tmp',
    'os: Linux 6.9.0',
    'shell: bash (commands run in bash -c)',
    'date: 2026-12-08',
    '</environment>',
    '</context>',
  ].join('\n'))
})

test('an oversized AGENTS.md is cut at the per-file limit and names the full file', () => {
  const body = 'a'.repeat(45000)
  const block = contextBlock({
    cwd: '/x',
    platform: 'darwin',
    release: '15.3',
    arch: 'arm64',
    shell: 'zsh',
    date: '2026-12-08',
    agentsFiles: [{ path: '/x/AGENTS.md', text: body }],
    // The whole-block cap would otherwise clip the marker this test is about.
    maxChars: 100000,
  })
  assert.ok(block.includes(
    `<project_instructions path="/x/AGENTS.md">\n${'a'.repeat(40000)}\n`
    + '…[truncated; full file: /x/AGENTS.md]\n</project_instructions>',
  ))
})

test('no skills and no instructions leave both sections out', () => {
  const base = {
    cwd: '/tmp',
    platform: 'linux',
    release: '6.9.0',
    shell: 'bash',
    date: '2026-12-08',
  }
  const block = contextBlock({ ...base, agentsFiles: [], skills: [] })
  assert.ok(!block.includes('<skills>'))
  assert.ok(!block.includes('<project_instructions'))
  assert.equal(block, contextBlock(base))

  // An unreadable or empty instruction file is the same as no file.
  const empty = contextBlock({ ...base, agentsFiles: [{ path: '/tmp/AGENTS.md', text: '  \n' }] })
  assert.ok(!empty.includes('<project_instructions'))
})

test('an oversized block is capped and stays closed', () => {
  const block = contextBlock({
    cwd: '/x',
    platform: 'darwin',
    release: '15.3',
    arch: 'arm64',
    shell: 'zsh',
    date: '2026-12-08',
    agentsFiles: [
      { path: '/x/AGENTS.md', text: 'b'.repeat(30000) },
      { path: '/x/sub/AGENTS.md', text: 'c'.repeat(30000) },
    ],
  })
  assert.ok(block.startsWith('<context>\n<environment>'))
  assert.ok(block.endsWith('</context>'))
  assert.ok(block.includes('context block exceeded 40000 characters'))
  assert.ok(block.length <= 40000 + 120, `block length ${block.length}`)
})

test('nothing observable produces no block at all', () => {
  assert.equal(contextBlock({}), '')
  assert.equal(contextBlock({ agentsFiles: [], skills: [] }), '')
})
