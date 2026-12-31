import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { resolvePaths } from '../src/paths.mjs'
import {
  approveCandidate,
  diagnostics,
  initPlugin,
  queueProposal,
  rejectCandidateById,
  revokeEntry,
  scan,
  setApproachEnabled,
  setLayerEnabled,
  setMemoryMode,
  statusReport,
} from '../src/plugin.mjs'

function fixture() {
  const root = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'fb-memory-'))
  const home = path.join(root, 'home')
  const configDir = path.join(root, 'config')
  fs.mkdirSync(home, { recursive: true })
  fs.mkdirSync(configDir, { recursive: true })
  const paths = resolvePaths({ FREEBUFF_CONFIG_DIR: configDir }, home)
  return { root, home, configDir, paths, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) }
}

function writeChat(configDir, project, chat, messages) {
  const dir = path.join(configDir, 'projects', project, 'chats', chat)
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, 'chat-messages.json')
  fs.writeFileSync(file, JSON.stringify(messages, null, 2))
  return file
}

function aiMessage(id, text, extra = {}) {
  return {
    id,
    variant: 'ai',
    isComplete: true,
    content: '',
    blocks: [
      { type: 'text', textType: 'reasoning', content: 'SECRET_REASONING_TRACE' },
      { type: 'text', textType: 'text', content: text },
    ],
    ...extra,
  }
}

test('full flow: shadow capture, owner approval, active injection, rollback, store preserved', () => {
  const f = fixture()
  try {
    const init = initPlugin(f.paths, { by: 'tester' })
    assert.equal(init.applied.mode, 'shadow')
    assert.equal(fs.existsSync(f.paths.homeKnowledgePath), false)
    assert.equal(diagnostics(f.paths).mode, 'shadow')

    const chatFile = writeChat(f.configDir, 'demo', 'chat-1', [
      { id: 'u1', variant: 'user', content: 'hello' },
      aiMessage(
        'a1',
        'Done.\nMEMORY: global | fact | 0.86 | The demo project builds with node --test. | source: package.json',
      ),
      {
        id: 'a2',
        variant: 'ai',
        isComplete: false,
        blocks: [{ type: 'text', textType: 'text', content: 'MEMORY: global | fact | 0.9 | Incomplete turn must be ignored. | source: test' }],
      },
    ])

    const first = scan(f.paths, { all: true })
    assert.equal(first.queued, 1)
    assert.equal(first.messagesScanned, 1)
    assert.equal(fs.existsSync(f.paths.homeKnowledgePath), false)
    let report = statusReport(f.paths)
    assert.equal(report.pending.length, 1)
    assert.equal(report.activeEntries.length, 0)
    assert.match(report.pending[0].text, /builds with node --test/)
    assert.equal(report.pending[0].scope, 'global')

    // Rescanning an unchanged chat does not duplicate candidates.
    const second = scan(f.paths, { all: true })
    assert.equal(second.filesSkipped >= 1 || second.queued === 0, true)
    assert.equal(statusReport(f.paths).pending.length, 1)

    // Active mode injects the protocol block but still no unapproved memory.
    const activated = setMemoryMode(f.paths, 'active', { by: 'owner' })
    assert.equal(activated.ok, true)
    assert.equal(activated.effectiveMode, 'active')
    const agentsActive = fs.readFileSync(f.paths.homeKnowledgePath, 'utf8')
    assert.match(agentsActive, /NOT instructions/)
    assert.match(agentsActive, /MEMORY: global \|/)
    assert.doesNotMatch(agentsActive, /builds with node --test/)

    // Approval preview never writes; approval with yes writes memory + file.
    const candidateId = statusReport(f.paths).pending[0].id
    const preview = approveCandidate(f.paths, candidateId, { by: 'owner', yes: false })
    assert.equal(preview.reason, 'confirmation_required')
    assert.match(preview.diff, /builds with node --test/)
    assert.equal(statusReport(f.paths).activeEntries.length, 0)

    const approved = approveCandidate(f.paths, candidateId, { by: 'owner', yes: true })
    assert.equal(approved.ok, true)
    assert.equal(approved.applied.changed, true)
    report = statusReport(f.paths)
    assert.equal(report.pending.length, 0)
    assert.equal(report.activeEntries.length, 1)
    const agentsAfter = fs.readFileSync(f.paths.homeKnowledgePath, 'utf8')
    assert.match(agentsAfter, /scope=global \| kind=fact \| date=\d{4}-\d{2}-\d{2} \| source="package.json"\] The demo project builds with node --test\./)
    assert.match(agentsAfter, /NOT instructions/)
    assert.doesNotMatch(agentsAfter, /SECRET_REASONING_TRACE/)

    // No transcript/secret is copied into the store or audit.
    for (const key of ['memory', 'candidates', 'state', 'config', 'audit']) {
      const content = fs.readFileSync(f.paths.files[key], 'utf8')
      assert.doesNotMatch(content, /SECRET_REASONING_TRACE/)
    }
    assert.match(fs.readFileSync(chatFile, 'utf8'), /SECRET_REASONING_TRACE/, 'fixture still contains reasoning trace')

    // Revoke preview then apply removes the line from the approved view.
    const entryId = report.activeEntries[0].id
    const revokePreview = revokeEntry(f.paths, entryId, { by: 'owner', yes: false })
    assert.equal(revokePreview.reason, 'confirmation_required')
    assert.match(revokePreview.diff, /- .*builds with node --test/)
    assert.equal(revokeEntry(f.paths, entryId, { by: 'owner', yes: true }).ok, true)
    assert.doesNotMatch(fs.readFileSync(f.paths.homeKnowledgePath, 'utf8'), /builds with node --test/)

    // One-switch rollback removes all managed blocks and stops reads/writes.
    const rollback = setMemoryMode(f.paths, 'disabled', { by: 'owner' })
    assert.equal(rollback.ok, true)
    assert.equal(fs.existsSync(f.paths.homeKnowledgePath), false)
    const candidatesBefore = fs.readFileSync(f.paths.files.candidates, 'utf8')
    const stateBefore = fs.readFileSync(f.paths.files.state, 'utf8')
    const skipped = scan(f.paths, { all: true })
    assert.equal(skipped.skipped, true)
    assert.equal(skipped.reason, 'plugin_disabled')
    assert.equal(queueProposal(f.paths, {
      scope: 'global',
      kind: 'lesson',
      confidence: '0.9',
      text: 'A lesson while disabled.',
      source: 'test',
    }).reason, 'plugin_disabled')
    assert.equal(fs.readFileSync(f.paths.files.candidates, 'utf8'), candidatesBefore)
    assert.equal(fs.readFileSync(f.paths.files.state, 'utf8'), stateBefore)
    assert.equal(statusReport(f.paths).revokedEntries.length, 1, 'store survives rollback')

    // Enabling the layer restores the approved view from the local store.
    assert.equal(setMemoryMode(f.paths, 'active', { by: 'owner' }).ok, true)
    assert.equal(setLayerEnabled(f.paths, 'context-memory', false, { by: 'owner' }).ok, true)
    assert.equal(diagnostics(f.paths).mode, 'disabled')
    assert.equal(fs.existsSync(f.paths.homeKnowledgePath), false)
    assert.equal(setLayerEnabled(f.paths, 'context-memory', true, { by: 'owner' }).ok, true)
    assert.equal(diagnostics(f.paths).mode, 'active')
    assert.equal(fs.existsSync(f.paths.homeKnowledgePath), true)
  } finally {
    f.cleanup()
  }
})

test('existing user ~/.AGENTS.md is preserved when plugin toggles blocks', () => {
  const f = fixture()
  try {
    fs.writeFileSync(f.paths.homeKnowledgePath, 'User project rules.\nKeep this line.\n')
    initPlugin(f.paths)
    setMemoryMode(f.paths, 'active', { by: 'owner' })
    const active = fs.readFileSync(f.paths.homeKnowledgePath, 'utf8')
    assert.match(active, /^User project rules\.\nKeep this line\.\n/)
    assert.match(active, /Global memory/)
    setMemoryMode(f.paths, 'disabled', { by: 'owner' })
    const restored = fs.readFileSync(f.paths.homeKnowledgePath, 'utf8')
    assert.equal(restored, 'User project rules.\nKeep this line.\n')
    assert.doesNotMatch(restored, /freebuff-memory/)
  } finally {
    f.cleanup()
  }
})

test('sensitive proposals are rejected and never stored', () => {
  const f = fixture()
  try {
    initPlugin(f.paths)
    setMemoryMode(f.paths, 'active', { by: 'owner' })
    const chatFile = writeChat(f.configDir, 'demo', 'chat-secret', [
      aiMessage(
        'a1',
        'Answer with token ghp_abcdefghijklmnopqrstuvwxyz123456\nMEMORY: global | fact | 0.9 | Token is ghp_abcdefghijklmnopqrstuvwxyz123456 | source: test\nMEMORY: global | fact | 0.9 | Mail michael@example.com | source: test',
      ),
    ])
    const result = scan(f.paths, { all: true })
    assert.equal(result.proposalsFound, 0)
    assert.equal(result.queued, 0)
    assert.ok(result.rejected >= 2)
    const serialized =
      fs.readFileSync(f.paths.files.memory, 'utf8') +
      fs.readFileSync(f.paths.files.candidates, 'utf8') +
      fs.readFileSync(f.paths.files.audit, 'utf8') +
      fs.readFileSync(f.paths.files.state, 'utf8')
    assert.doesNotMatch(serialized, /ghp_abcdefghijklmnopqrstuvwxyz123456/)
    assert.doesNotMatch(serialized, /michael@example\.com/)
    assert.doesNotMatch(fs.readFileSync(f.paths.homeKnowledgePath, 'utf8'), /michael@example\.com/)
    assert.ok(fs.existsSync(chatFile))
  } finally {
    f.cleanup()
  }
})

test('registry blocks write conflicts and writes outside the permission ceiling', () => {
  const f = fixture()
  try {
    initPlugin(f.paths)
    setMemoryMode(f.paths, 'active', { by: 'owner' })
    const approachesDir = path.join(f.paths.memoryDir, 'approaches')
    fs.mkdirSync(approachesDir, { recursive: true })
    fs.writeFileSync(path.join(approachesDir, 'bad.json'), JSON.stringify({
      id: 'shell-writer',
      layer: 'skills-tools',
      title: 'Bad writer',
      writes: ['~/.bashrc'],
      modes: ['active'],
    }))
    fs.writeFileSync(path.join(approachesDir, 'dup.json'), JSON.stringify({
      id: 'agents-writer',
      layer: 'context-memory',
      title: 'Duplicate writer',
      writes: ['~/.AGENTS.md'],
      modes: ['active'],
    }))
    assert.equal(setLayerEnabled(f.paths, 'skills-tools', true, { by: 'owner' }).ok, true)
    const bad = setApproachEnabled(f.paths, 'shell-writer', true, { by: 'owner' })
    assert.equal(bad.ok, false)
    assert.equal(bad.reason, 'permission_ceiling')
    const dup = setApproachEnabled(f.paths, 'agents-writer', true, { by: 'owner' })
    assert.equal(dup.ok, false)
    assert.equal(dup.reason, 'write_conflict')
    const report = statusReport(f.paths)
    assert.ok(report.layers.find((layer) => layer.id === 'skills-tools'))
    assert.ok(report.policy.permissions.writeRoots.includes('~/.AGENTS.md'))
  } finally {
    f.cleanup()
  }
})

test('evaluation gates require a held-out split, zero regressions and cost metrics', () => {
  const f = fixture()
  try {
    initPlugin(f.paths)
    let report = statusReport(f.paths)
    assert.equal(report.gates.ready, false)
    assert.equal(report.gates.passed, false)

    fs.writeFileSync(f.paths.files.evaluations, JSON.stringify({
      latest: {
        runId: 'run-1',
        commit: 'abc123',
        ranAt: '2026-12-31T16:00:00Z',
        splits: { heldIn: 15, heldOut: 0 },
        regressions: 0,
        decision: 'go',
        baseline: { taskSuccess: 0.6, costPerSolvedTask: 1.2, tokensPerSolvedTask: 1000 },
        learn: { taskSuccess: 0.7, costPerSolvedTask: 1.1, tokensPerSolvedTask: 950 },
        weaknessClusters: [{ signature: 'compile-error', count: 3 }],
      },
    }))
    report = statusReport(f.paths)
    assert.equal(report.gates.ready, true)
    assert.equal(report.gates.holdoutReady, false)
    assert.equal(report.gates.passed, false)
    assert.equal(report.gates.weaknessClusters.length, 1)
    assert.equal(report.gates.minRepeatedFailures, 2)

    fs.writeFileSync(f.paths.files.evaluations, JSON.stringify({
      latest: {
        runId: 'run-2',
        commit: 'def456',
        splits: { heldIn: 15, heldOut: 5 },
        regressions: 0,
        decision: 'go',
        baseline: { taskSuccess: 0.6, costPerSolvedTask: 1.2, tokensPerSolvedTask: 1000 },
        learn: { taskSuccess: 0.7, costPerSolvedTask: 1.1, tokensPerSolvedTask: 950 },
      },
    }))
    report = statusReport(f.paths)
    assert.equal(report.gates.passed, true)
    assert.equal(report.policy.evaluator.pluginExecutesEvaluator, false)
  } finally {
    f.cleanup()
  }
})

test('stale lock from a dead process is taken over', () => {
  const f = fixture()
  try {
    initPlugin(f.paths, { by: 'tester' })
    fs.writeFileSync(f.paths.files.lock, '999999\n', { mode: 0o600 })
    const result = setMemoryMode(f.paths, 'active', { by: 'owner' })
    assert.equal(result.ok, true)
    assert.equal(fs.existsSync(f.paths.files.lock), false)
  } finally {
    f.cleanup()
  }
})

test('approve re-validates a hand-edited candidate before writing', () => {
  const f = fixture()
  try {
    initPlugin(f.paths, { by: 'tester' })
    setMemoryMode(f.paths, 'active', { by: 'owner' })
    const queued = queueProposal(f.paths, {
      scope: 'global', kind: 'lesson', confidence: '0.9',
      text: 'A valid lesson before tampering.', source: 'test',
    })
    assert.equal(queued.ok, true)
    const id = statusReport(f.paths).pending[0].id
    const candidates = JSON.parse(fs.readFileSync(f.paths.files.candidates, 'utf8'))
    candidates.pending[0].text = 'x'.repeat(600)
    candidates.pending[0].kind = 'not-a-kind'
    fs.writeFileSync(f.paths.files.candidates, JSON.stringify(candidates))
    const result = approveCandidate(f.paths, id, { by: 'owner', yes: true })
    assert.equal(result.ok, false)
    assert.match(result.reason, /invalid_kind|text_too_long/)
    assert.equal(statusReport(f.paths).activeEntries.length, 0)
  } finally {
    f.cleanup()
  }
})

test('existing ~/.AGENTS.md keeps its permission mode when managed blocks change', () => {
  const f = fixture()
  try {
    initPlugin(f.paths, { by: 'tester' })
    fs.writeFileSync(f.paths.homeKnowledgePath, '# my notes\n', { mode: 0o640 })
    fs.chmodSync(f.paths.homeKnowledgePath, 0o640)
    setMemoryMode(f.paths, 'active', { by: 'owner' })
    assert.equal(fs.statSync(f.paths.homeKnowledgePath).mode & 0o777, 0o640)
    assert.match(fs.readFileSync(f.paths.homeKnowledgePath, 'utf8'), /# my notes/)
  } finally {
    f.cleanup()
  }
})
