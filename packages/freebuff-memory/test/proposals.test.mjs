import test from 'node:test'
import assert from 'node:assert/strict'

import {
  parseMemoryProposals,
  sensitiveCategory,
  validateProposalFields,
} from '../src/proposals.mjs'

test('parses explicit global memory proposals', () => {
  const text = [
    'Answer body.',
    'MEMORY: global | fact | 0.85 | The build uses Node 20 on both installations. | source: package.json',
    'MEMORY: global | lesson | 0.9 | Run the focused test before the full suite. | source: npm test',
  ].join('\n')
  const { proposals, rejected } = parseMemoryProposals(text)
  assert.equal(proposals.length, 2)
  assert.deepEqual(rejected, [])
  assert.deepEqual(proposals[0], {
    scope: 'global',
    kind: 'fact',
    confidence: 0.85,
    text: 'The build uses Node 20 on both installations.',
    source: 'package.json',
  })
})

test('rejects legacy chat-bridge MEMORY lines without global scope', () => {
  const { proposals, rejected } = parseMemoryProposals(
    'MEMORY: preference | 0.9 | Use herdr for coding agents. | source: chat message #1',
  )
  assert.equal(proposals.length, 0)
  assert.equal(rejected[0].reason, 'missing_global_scope')
})

test('ignores fenced and quoted examples', () => {
  const text = [
    'Example:',
    '```',
    'MEMORY: global | fact | 0.9 | Inside a fence must not count. | source: example',
    '```',
    '> MEMORY: global | fact | 0.9 | Quoted example must not count. | source: example',
  ].join('\n')
  const { proposals, rejected } = parseMemoryProposals(text)
  assert.equal(proposals.length, 0)
  assert.deepEqual(rejected, [])
})

test('caps accepted proposals per answer at three', () => {
  const lines = Array.from({ length: 5 }, (_, index) =>
    `MEMORY: global | fact | 0.8 | Fact number ${index + 1}. | source: test`,
  )
  const { proposals, rejected } = parseMemoryProposals(lines.join('\n'))
  assert.equal(proposals.length, 3)
  assert.equal(rejected.filter((item) => item.reason === 'per_turn_cap').length, 2)
})

test('rejects malformed confidence, bad kind and oversized text', () => {
  const cases = [
    'MEMORY: global | fact | | blank confidence | source: test',
    'MEMORY: global | rumor | 0.8 | bad kind | source: test',
    `MEMORY: global | fact | 0.8 | ${'x'.repeat(501)} | source: test`,
    'MEMORY: global | fact | 1.2 | too confident | source: test',
  ]
  for (const line of cases) {
    const { proposals } = parseMemoryProposals(line)
    assert.equal(proposals.length, 0, line)
  }
})

test('privacy filter rejects credentials, contacts, phones, housing and opaque chat ids', () => {
  const bad = [
    'The GitHub token is ghp_abcdefghijklmnopqrstuvwxyz123456',
    'password = hunter2',
    'Contact michael.banucu@example.com for access',
    'Call +49 176 41269132 for details',
    'The Hardeckstrasse accommodation is in Karlsruhe',
    'Chat room_4acb4db0-5b8b-4ecb-bbfb-d8fa9ab3b305 leaked',
    '-----BEGIN PRIVATE KEY-----',
    'IBAN DE89 3704 0044 0532 0130 00 belongs to me',
    'Meet at Musterstraße 12 on Monday',
    '123 Main Street is the address',
    'My date of birth is 01.02.1990',
    'She was diagnosed with something private',
  ]
  for (const text of bad) {
    assert.ok(sensitiveCategory(text), text)
    const result = validateProposalFields({
      scope: 'global',
      kind: 'fact',
      confidence: '0.9',
      text,
      source: 'test',
    })
    assert.equal(result.ok, false)
    assert.match(result.reason, /^sensitive:/)
  }
})

test('sanitizes source paths and strips source prefix', () => {
  const { proposals } = parseMemoryProposals(
    'MEMORY: global | fact | 0.8 | Build uses Node 20. | source: /data/data/com.termux/files/home/projects/x/file.js',
    { homeDir: '/data/data/com.termux/files/home' },
  )
  assert.equal(proposals[0].source, '~/projects/x/file.js')
})
