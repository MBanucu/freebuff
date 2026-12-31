import fs from 'node:fs'
import path from 'node:path'

import { scanChats } from './chats.mjs'
import {
  MAX_MEMORY_BLOCK_CHARS,
  renderAgentsFile,
  renderMemoryBlock,
  removeManagedBlocks,
  unifiedDiff,
} from './render.mjs'
import {
  LAYERS,
  approachState,
  findApproach,
  layerConfig,
  loadManifests,
  registryState,
} from './registry.mjs'
import {
  appendAudit,
  initStore,
  loadCandidates,
  loadConfig,
  loadMemory,
  loadState,
  queueCandidate,
  readJsonFile,
  rejectCandidate,
  saveCandidates,
  saveConfig,
  saveMemory,
  withLock,
  activeKeys,
  ensureMemoryDir,
  writeFileAtomic,
} from './store.mjs'
import {
  MAX_TEXT_CHARS,
  memoryKey,
  normalizeMemoryText,
  sensitiveCategory,
  validateProposalFields,
} from './proposals.mjs'
import { gateReport, policyReport } from './policy.mjs'

function registryIssues(paths, config) {
  const state = registryState(paths, config)
  return {
    conflicts: state.conflicts,
    permissionViolations: state.permissionViolations,
  }
}

function readAuditTail(paths, limit = 30) {
  let raw = ''
  try {
    raw = fs.readFileSync(paths.files.audit, 'utf8')
  } catch {
    return []
  }
  const lines = raw.trim().split('\n').filter(Boolean).slice(-limit)
  const events = []
  for (const line of lines) {
    try {
      const parsed = JSON.parse(line)
      events.push({
        ts: parsed.ts,
        actor: parsed.actor,
        action: parsed.action,
        id: parsed.id || null,
        details: parsed.details || {},
      })
    } catch {
      // Ignore a truncated audit line.
    }
  }
  return events
}

export function memoryApproach(paths, config = loadConfig(paths)) {
  const manifests = loadManifests(paths, config)
  return approachState(manifests.get('global-memory'), config)
}

function existingAgentsFile(paths) {
  try {
    return fs.readFileSync(paths.homeKnowledgePath, 'utf8')
  } catch (error) {
    if (error && error.code === 'ENOENT') return null
    throw error
  }
}

/**
 * Refresh ~/.AGENTS.md from the current mode/store. In disabled or shadow
 * mode memory.json is deliberately not read: the file only loses its managed
 * blocks, so an off switch touches no memory data.
 */
export function applyNow(paths, options = {}) {
  return withLock(paths, () => {
    const config = loadConfig(paths)
    const approach = memoryApproach(paths, config)
    const memory = approach.effectiveMode === 'active'
      ? loadMemory(paths)
      : { version: 1, entries: [] }
    return applyKnowledgeFile(paths, config, memory, {
      write: options.write !== false,
      maxChars: options.maxChars,
    })
  })
}

function writeAgentsFile(paths, content) {
  if (!content) {
    try {
      fs.unlinkSync(paths.homeKnowledgePath)
    } catch (error) {
      if (!error || error.code !== 'ENOENT') throw error
    }
    return
  }
  let mode = 0o600
  try {
    mode = fs.statSync(paths.homeKnowledgePath).mode & 0o777
  } catch {
    // A new file is owner-only.
  }
  writeFileAtomic(paths.homeKnowledgePath, content, mode || 0o600)
}

/**
 * Persist the managed blocks in ~/.AGENTS.md for the current effective mode:
 * active injects approved memory + proposal protocol; shadow and disabled
 * remove every managed line so the prompt matches plain Freebuff.
 */
export function applyKnowledgeFile(paths, config, memory, options = {}) {
  const approach = approachState(loadManifests(paths, config).get('global-memory'), config)
  const existing = existingAgentsFile(paths)
  const before = existing ?? ''
  let content
  let memoryInfo
  if (approach.effectiveMode === 'active') {
    const rendered = renderAgentsFile(before, memory.entries, {
      includeProtocol: true,
      maxChars: options.maxChars || MAX_MEMORY_BLOCK_CHARS,
    })
    content = rendered.content
    memoryInfo = renderMemoryBlock(memory.entries, {
      maxChars: options.maxChars || MAX_MEMORY_BLOCK_CHARS,
    })
  } else {
    content = removeManagedBlocks(before)
    memoryInfo = { block: '', includedIds: [], omitted: 0, chars: 0 }
  }
  const changed = content !== before || (existing === null && content !== '')
  const diff = unifiedDiff(before, content)
  if (options.write !== false && changed) {
    writeAgentsFile(paths, content)
  }
  return {
    changed,
    written: options.write !== false && changed,
    diff,
    path: paths.homeKnowledgePath,
    existedBefore: existing !== null,
    mode: approach.effectiveMode,
    memoryInfo,
  }
}

function validateProposal(proposal) {
  if (!proposal) return { ok: false, reason: 'missing_proposal' }
  const sensitive =
    sensitiveCategory(proposal.text) || sensitiveCategory(proposal.source)
  if (sensitive) return { ok: false, reason: `sensitive:${sensitive}` }
  return { ok: true }
}

function hasRegistryConflicts(paths, config) {
  return registryState(paths, config).conflicts
}

export function initPlugin(paths, options = {}) {
  const now = options.now || new Date().toISOString()
  return withLock(paths, () => {
    const state = initStore(paths, {
      now,
      mode: options.mode,
      by: options.by || 'installer',
    })
    const applied = applyKnowledgeFile(paths, state.config, state.memory)
    appendAudit(paths, {
      actor: options.by || 'installer',
      action: 'plugin_initialized',
      details: { mode: memoryApproach(paths, state.config).effectiveMode },
    })
    return {
      initialized: true,
      config: loadConfig(paths),
      applied,
    }
  })
}

export function setMemoryMode(paths, mode, options = {}) {
  if (!['disabled', 'shadow', 'active'].includes(mode)) {
    return { ok: false, reason: 'invalid_mode' }
  }
  const now = options.now || new Date().toISOString()
  return withLock(paths, () => {
    initStore(paths, { now })
    const config = loadConfig(paths)
    config.approaches['global-memory'] = {
      enabled: mode !== 'disabled',
      mode: mode === 'active' ? 'active' : 'shadow',
    }
    const issues = registryIssues(paths, config)
    if (issues.conflicts.length) return { ok: false, reason: 'write_conflict', conflicts: issues.conflicts }
    if (issues.permissionViolations.length) return { ok: false, reason: 'permission_ceiling', violations: issues.permissionViolations }
    config.updatedAt = now
    config.updatedBy = options.by || 'owner'
    saveConfig(paths, config)
    const memory = loadMemory(paths)
    const applied = applyKnowledgeFile(paths, config, memory)
    appendAudit(paths, {
      actor: options.by || 'owner',
      action: 'memory_mode_changed',
      details: { requested: mode, effective: memoryApproach(paths, config).effectiveMode },
    })
    return { ok: true, mode, effectiveMode: memoryApproach(paths, config).effectiveMode, applied }
  })
}

export function setLayerEnabled(paths, layerId, enabled, options = {}) {
  const layer = LAYERS.find((item) => item.id === layerId)
  if (!layer) return { ok: false, reason: 'unknown_layer' }
  const now = options.now || new Date().toISOString()
  return withLock(paths, () => {
    initStore(paths, { now })
    const config = loadConfig(paths)
    config.layers[layerId] = { enabled: Boolean(enabled) }
    const issues = registryIssues(paths, config)
    if (issues.conflicts.length) return { ok: false, reason: 'write_conflict', conflicts: issues.conflicts }
    if (issues.permissionViolations.length) return { ok: false, reason: 'permission_ceiling', violations: issues.permissionViolations }
    config.updatedAt = now
    config.updatedBy = options.by || 'owner'
    saveConfig(paths, config)
    let applied = null
    if (layerId === 'context-memory') {
      applied = applyKnowledgeFile(paths, config, loadMemory(paths))
    }
    appendAudit(paths, {
      actor: options.by || 'owner',
      action: 'layer_toggled',
      details: { layer: layerId, enabled: Boolean(enabled) },
    })
    return { ok: true, layer: layerId, enabled: Boolean(enabled), applied }
  })
}

export function setApproachEnabled(paths, approachId, enabled, options = {}) {
  const now = options.now || new Date().toISOString()
  return withLock(paths, () => {
    initStore(paths, { now })
    const config = loadConfig(paths)
    const approach = findApproach(paths, config, approachId)
    if (!approach) return { ok: false, reason: 'unknown_approach' }
    config.approaches[approachId] = {
      ...(config.approaches[approachId] || {}),
      enabled: Boolean(enabled),
      mode: config.approaches[approachId]?.mode || approach.mode || 'shadow',
    }
    const issues = registryIssues(paths, config)
    if (issues.conflicts.length) return { ok: false, reason: 'write_conflict', conflicts: issues.conflicts }
    if (issues.permissionViolations.length) return { ok: false, reason: 'permission_ceiling', violations: issues.permissionViolations }
    config.updatedAt = now
    config.updatedBy = options.by || 'owner'
    saveConfig(paths, config)
    let applied = null
    if (approachId === 'global-memory') {
      applied = applyKnowledgeFile(paths, config, loadMemory(paths))
    }
    appendAudit(paths, {
      actor: options.by || 'owner',
      action: 'approach_toggled',
      details: { approach: approachId, enabled: Boolean(enabled) },
    })
    return { ok: true, approach: approachId, enabled: Boolean(enabled), applied }
  })
}

export function setApproachMode(paths, approachId, mode, options = {}) {
  const now = options.now || new Date().toISOString()
  return withLock(paths, () => {
    initStore(paths, { now })
    const config = loadConfig(paths)
    const approach = findApproach(paths, config, approachId)
    if (!approach) return { ok: false, reason: 'unknown_approach' }
    if (!(approach.modes || []).includes(mode)) {
      return { ok: false, reason: 'invalid_mode' }
    }
    if (approachId === 'global-memory') {
      config.approaches[approachId] = { enabled: true, mode }
    } else {
      config.approaches[approachId] = {
        ...(config.approaches[approachId] || {}),
        enabled: true,
        mode,
      }
    }
    const issues = registryIssues(paths, config)
    if (issues.conflicts.length) return { ok: false, reason: 'write_conflict', conflicts: issues.conflicts }
    if (issues.permissionViolations.length) return { ok: false, reason: 'permission_ceiling', violations: issues.permissionViolations }
    config.updatedAt = now
    config.updatedBy = options.by || 'owner'
    saveConfig(paths, config)
    let applied = null
    if (approachId === 'global-memory') {
      applied = applyKnowledgeFile(paths, config, loadMemory(paths))
    }
    appendAudit(paths, {
      actor: options.by || 'owner',
      action: 'approach_mode_changed',
      details: { approach: approachId, requested: mode },
    })
    return {
      ok: true,
      approach: approachId,
      requestedMode: mode,
      effective: findApproach(paths, config, approachId)?.effectiveMode,
      applied,
    }
  })
}

export function queueProposal(paths, fields, options = {}) {
  const now = options.now || new Date().toISOString()
  const config = loadConfig(paths)
  if (memoryApproach(paths, config).effectiveMode === 'disabled') {
    return { ok: false, reason: 'plugin_disabled' }
  }
  const validation = validateProposalFields(fields, { homeDir: paths.homeDir })
  if (!validation.ok) return { ok: false, reason: validation.reason }
  const safe = validateProposal(validation.proposal)
  if (!safe.ok) return { ok: false, reason: safe.reason }
  return withLock(paths, () => {
    const result = queueCandidate(
      paths,
      validation.proposal,
      {
        now,
        origin: options.origin || { type: 'proposal-cli', id: null },
      },
    )
    if (result.status === 'queued') {
      return { ok: true, ...result }
    }
    return { ok: false, reason: result.status, key: result.key }
  })
}

export function scan(paths, options = {}) {
  const config = loadConfig(paths)
  if (memoryApproach(paths, config).effectiveMode === 'disabled') {
    return {
      skipped: true,
      reason: 'plugin_disabled',
      filesScanned: 0,
      filesSkipped: 0,
      messagesScanned: 0,
      proposalsFound: 0,
      queued: 0,
      duplicatePending: 0,
      duplicateActive: 0,
      previouslyRejected: 0,
      queueFull: 0,
      rejected: 0,
      rejectedReasons: {},
      errors: 0,
    }
  }
  return withLock(paths, () => scanChats(paths, options))
}

export function approveCandidate(paths, id, options = {}) {
  const now = options.now || new Date().toISOString()
  const config = loadConfig(paths)
  if (memoryApproach(paths, config).effectiveMode === 'disabled') {
    return { ok: false, reason: 'plugin_disabled' }
  }
  return withLock(paths, () => {
    initStore(paths, { now })
    const config = loadConfig(paths)
    const memory = loadMemory(paths)
    const candidates = loadCandidates(paths)
    const index = candidates.pending.findIndex((item) => item.id === id)
    if (index < 0) return { ok: false, reason: 'not_found' }
    const candidate = candidates.pending[index]
    const validated = validateProposalFields(candidate, { homeDir: paths.homeDir })
    if (!validated.ok) return { ok: false, reason: validated.reason }
    const safe = validateProposal(validated.proposal)
    if (!safe.ok) return { ok: false, reason: safe.reason }
    const proposal = validated.proposal

    const key = memoryKey(proposal.kind, proposal.text)
    if (activeKeys(memory).has(key)) return { ok: false, reason: 'already_active' }
    const entry = {
      id: `mem_${key.slice(0, 16)}`,
      key,
      scope: 'global',
      kind: proposal.kind,
      text: proposal.text,
      confidence: proposal.confidence,
      source: proposal.source,
      proposedAt: candidate.proposedAt,
      approvedAt: now,
      approvedBy: options.by || 'owner',
      status: 'active',
    }
    const nextMemory = {
      ...memory,
      entries: [...memory.entries, entry],
    }
    const existing = existingAgentsFile(paths) ?? ''
    const approach = memoryApproach(paths, config)
    const prospective = approach.effectiveMode === 'active'
      ? renderAgentsFile(existing, nextMemory.entries, { includeProtocol: true }).content
      : removeManagedBlocks(existing)
    const diff = unifiedDiff(existing, prospective, 'a/.AGENTS.md', 'b/.AGENTS.md')
    if (!options.yes) {
      return {
        ok: false,
        reason: 'confirmation_required',
        diff,
        candidate,
        entry,
        wouldActivate: approach.effectiveMode === 'active',
      }
    }
    saveMemory(paths, nextMemory)
    candidates.pending.splice(index, 1)
    saveCandidates(paths, candidates)
    let applied = null
    if (approach.effectiveMode === 'active') {
      applied = applyKnowledgeFile(paths, config, nextMemory)
    }
    appendAudit(paths, {
      actor: options.by || 'owner',
      action: 'candidate_approved',
      id: entry.id,
      details: { candidateId: candidate.id, kind: entry.kind },
    })
    return {
      ok: true,
      entry,
      diff,
      applied,
      fileChanged: Boolean(applied?.changed),
    }
  })
}

export function rejectCandidateById(paths, id, options = {}) {
  const now = options.now || new Date().toISOString()
  const config = loadConfig(paths)
  if (memoryApproach(paths, config).effectiveMode === 'disabled') {
    return { ok: false, reason: 'plugin_disabled' }
  }
  return withLock(paths, () => {
    initStore(paths, { now })
    const result = rejectCandidate(paths, id, {
      now,
      by: options.by || 'owner',
      reason: options.reason,
    })
    if (!result.ok) return { ok: false, reason: result.reason }
    return { ok: true, candidate: result.candidate }
  })
}

export function revokeEntry(paths, id, options = {}) {
  const now = options.now || new Date().toISOString()
  const initialConfig = loadConfig(paths)
  if (memoryApproach(paths, initialConfig).effectiveMode === 'disabled') {
    return { ok: false, reason: 'plugin_disabled' }
  }
  return withLock(paths, () => {
    initStore(paths, { now })
    const config = loadConfig(paths)
    const memory = loadMemory(paths)
    const index = memory.entries.findIndex((entry) => entry.id === id)
    if (index < 0) return { ok: false, reason: 'not_found' }
    const entry = memory.entries[index]
    const nextMemory = {
      ...memory,
      entries: memory.entries.map((item, itemIndex) =>
        itemIndex === index
          ? { ...item, status: 'revoked', revokedAt: now, revokedBy: options.by || 'owner' }
          : item,
      ),
    }
    const existing = existingAgentsFile(paths) ?? ''
    const approach = memoryApproach(paths, config)
    const prospective = approach.effectiveMode === 'active'
      ? renderAgentsFile(existing, nextMemory.entries, { includeProtocol: true }).content
      : removeManagedBlocks(existing)
    const diff = unifiedDiff(existing, prospective, 'a/.AGENTS.md', 'b/.AGENTS.md')
    if (!options.yes) {
      return { ok: false, reason: 'confirmation_required', diff, entry }
    }
    saveMemory(paths, nextMemory)
    let applied = null
    if (approach.effectiveMode === 'active') {
      applied = applyKnowledgeFile(paths, config, nextMemory)
    }
    appendAudit(paths, {
      actor: options.by || 'owner',
      action: 'entry_revoked',
      id: entry.id,
      details: { kind: entry.kind },
    })
    return { ok: true, entry: { ...entry, status: 'revoked' }, diff, applied }
  })
}

export function readEvaluations(paths, config = loadConfig(paths)) {
  const approach = findApproach(paths, config, 'eval-reports')
  if (!approach?.enabled) return null
  try {
    const parsed = readJsonFile(paths.files.evaluations, null)
    if (!parsed || typeof parsed !== 'object') return null
    return parsed
  } catch {
    return null
  }
}

export function diagnostics(paths) {
  const config = loadConfig(paths)
  const state = loadState(paths)
  const memory = loadMemory(paths)
  const approach = memoryApproach(paths, config)
  const existing = existingAgentsFile(paths) ?? ''
  const block = renderMemoryBlock(memory.entries)
  const activeEntries = memory.entries.filter((entry) => entry.status !== 'revoked')
  const injected = block.includedIds
  return {
    mode: approach.effectiveMode,
    configuredMode: approach.mode,
    enabled: approach.enabled,
    layerEnabled: approach.layerEnabled,
    agentsFile: {
      path: paths.homeKnowledgePath,
      present: existing !== '',
      memoryBlockPresent: existing.includes('<!-- freebuff-memory:memory:begin -->'),
      protocolBlockPresent: existing.includes('<!-- freebuff-memory:protocol:begin -->'),
      memoryBlockChars: block.chars,
      memoryBlockCap: MAX_MEMORY_BLOCK_CHARS,
      injectedEntries: injected.length,
      omittedEntries: block.omitted,
      injectedIds: injected,
      activeEntries: activeEntries.length,
      fileChars: existing.length,
    },
    scan: state.lastScan || null,
    updatedAt: new Date().toISOString(),
  }
}

export function statusReport(paths) {
  const config = loadConfig(paths)
  const registry = registryState(paths, config)
  const memory = loadMemory(paths)
  const candidates = loadCandidates(paths)
  const evalEnabled = findApproach(paths, config, 'eval-reports')?.enabled
  const evaluations = evalEnabled ? readEvaluations(paths, config) : null
  const diag = diagnostics(paths)
  const generatedBlock = renderMemoryBlock(memory.entries).block
  return {
    paths: {
      configDir: paths.configDir,
      memoryDir: paths.memoryDir,
      homeKnowledgePath: paths.homeKnowledgePath,
    },
    config,
    layers: registry.layers,
    approaches: registry.approaches,
    conflicts: registry.conflicts,
    permissionViolations: registry.permissionViolations,
    pending: candidates.pending,
    activeEntries: memory.entries.filter((entry) => entry.status !== 'revoked'),
    revokedEntries: memory.entries.filter((entry) => entry.status === 'revoked'),
    diagnostics: diag,
    generatedMemoryBlock: generatedBlock,
    evaluations: evalEnabled ? evaluations : null,
    evaluationLayerEnabled: Boolean(evalEnabled),
    gates: gateReport(evaluations),
    policy: policyReport(),
    auditTail: readAuditTail(paths, 30),
  }
}

export function proposeFromFields(paths, fields, options = {}) {
  return queueProposal(paths, fields, options)
}

export { MAX_TEXT_CHARS }
