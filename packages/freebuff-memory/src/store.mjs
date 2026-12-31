import fs from 'node:fs'
import path from 'node:path'

import { memoryKey, normalizeMemoryText } from './proposals.mjs'
import { BUILTIN_APPROACHES, LAYERS } from './registry.mjs'

export const MODES = ['disabled', 'shadow', 'active']
export const DEFAULT_MODE = 'shadow'
export const MAX_PENDING_CANDIDATES = 200
export const MAX_REJECTED_KEYS = 500

const EMPTY_MEMORY = { version: 1, entries: [] }
const EMPTY_CANDIDATES = { version: 1, pending: [], rejectedKeys: [] }
const EMPTY_STATE = { version: 1, startedAt: null, chats: {} }

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

export function ensureMemoryDir(memoryDir) {
  fs.mkdirSync(memoryDir, { recursive: true, mode: 0o700 })
  try {
    fs.chmodSync(memoryDir, 0o700)
  } catch {
    // Best effort on filesystems without POSIX modes.
  }
}

export function readJsonFile(file, fallback) {
  try {
    const raw = fs.readFileSync(file, 'utf8')
    return JSON.parse(raw)
  } catch (error) {
    if (error && error.code === 'ENOENT') return structuredClone(fallback)
    throw error
  }
}

export function writeFileAtomic(file, content, mode = 0o600) {
  const dir = path.dirname(file)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const tmp = path.join(
    dir,
    `.${path.basename(file)}.${process.pid}.${Date.now()}.tmp`,
  )
  fs.writeFileSync(tmp, content, { encoding: 'utf8', mode })
  try {
    fs.chmodSync(tmp, mode)
  } catch {
    // Best effort.
  }
  fs.renameSync(tmp, file)
}

export function writeJsonAtomic(file, value, mode = 0o600) {
  writeFileAtomic(file, `${JSON.stringify(value, null, 2)}\n`, mode)
}

const LOCK_STALE_MS = 10 * 60 * 1000

function lockIsStale(lockPath) {
  let stat
  try {
    stat = fs.statSync(lockPath)
  } catch (error) {
    if (error && error.code === 'ENOENT') return true
    return false
  }
  let pid = NaN
  try {
    pid = Number.parseInt(fs.readFileSync(lockPath, 'utf8').trim(), 10)
  } catch {
    // An empty or unreadable lock falls back to the age check below.
  }
  if (Number.isInteger(pid) && pid > 0) {
    try {
      process.kill(pid, 0)
      return false
    } catch (error) {
      if (error && error.code === 'ESRCH') return true
      // EPERM means the process exists but belongs to someone else.
      if (error && error.code === 'EPERM') return false
    }
  }
  return Date.now() - stat.mtimeMs > LOCK_STALE_MS
}

export function withLock(paths, fn) {
  ensureMemoryDir(paths.memoryDir)
  const lockPath = paths.files.lock
  let fd = null
  for (let attempt = 0; attempt < 150; attempt += 1) {
    try {
      fd = fs.openSync(lockPath, 'wx', 0o600)
      break
    } catch (error) {
      if (!error || error.code !== 'EEXIST') throw error
      if (lockIsStale(lockPath)) {
        try {
          fs.unlinkSync(lockPath)
        } catch {
          // Another process may have taken it over first.
        }
        continue
      }
      sleep(20)
    }
  }
  if (fd === null) {
    throw new Error(`freebuff-memory store is locked (remove stale lock if no process is running): ${lockPath}`)
  }
  try {
    fs.writeSync(fd, `${process.pid}\n`)
    return fn()
  } finally {
    try {
      fs.closeSync(fd)
    } catch {
      // ignore
    }
    try {
      fs.unlinkSync(lockPath)
    } catch {
      // ignore
    }
  }
}

export function defaultConfig(now = null, options = {}) {
  const layers = {}
  for (const layer of LAYERS) layers[layer.id] = { enabled: Boolean(layer.defaultEnabled) }
  const approaches = {}
  for (const approach of BUILTIN_APPROACHES) {
    approaches[approach.id] = {
      enabled: approach.defaultEnabled !== false,
      mode: approach.defaultMode || 'shadow',
    }
  }
  const requestedMode = MODES.includes(options.mode) ? options.mode : DEFAULT_MODE
  approaches['global-memory'].enabled = requestedMode !== 'disabled'
  approaches['global-memory'].mode = requestedMode === 'active' ? 'active' : 'shadow'
  return {
    version: 2,
    installedAt: now,
    updatedAt: now,
    updatedBy: options.by || 'installer',
    layers,
    approaches,
  }
}

export function loadConfig(paths) {
  let raw
  try {
    raw = readJsonFile(paths.files.config, null)
  } catch {
    raw = null
  }
  if (!raw || typeof raw !== 'object') return defaultConfig()
  const base = defaultConfig(raw.installedAt || null, {
    by: raw.updatedBy || 'installer',
  })
  // Compatibility with the first prototype shape: {mode: 'shadow'}.
  if (typeof raw.mode === 'string' && MODES.includes(raw.mode)) {
    base.approaches['global-memory'].enabled = raw.mode !== 'disabled'
    base.approaches['global-memory'].mode = raw.mode === 'active' ? 'active' : 'shadow'
  }
  if (raw.layers && typeof raw.layers === 'object') {
    for (const layer of LAYERS) {
      if (typeof raw.layers[layer.id]?.enabled === 'boolean') {
        base.layers[layer.id] = { enabled: raw.layers[layer.id].enabled }
      }
    }
  }
  if (raw.approaches && typeof raw.approaches === 'object') {
    for (const [id, saved] of Object.entries(raw.approaches)) {
      if (!saved || typeof saved !== 'object') continue
      base.approaches[id] = {
        enabled: saved.enabled !== false,
        mode: saved.mode || base.approaches[id]?.mode || 'shadow',
      }
    }
  }
  base.installedAt = raw.installedAt ?? base.installedAt
  base.updatedAt = raw.updatedAt ?? base.updatedAt
  base.updatedBy = raw.updatedBy ?? base.updatedBy
  return base
}

export function saveConfig(paths, config) {
  config.version = 2
  delete config.mode
  writeJsonAtomic(paths.files.config, config)
}

export function loadMemory(paths) {
  const memory = readJsonFile(paths.files.memory, EMPTY_MEMORY)
  if (!Array.isArray(memory.entries)) memory.entries = []
  return memory
}

export function saveMemory(paths, memory) {
  writeJsonAtomic(paths.files.memory, memory)
}

export function loadCandidates(paths) {
  const candidates = readJsonFile(paths.files.candidates, EMPTY_CANDIDATES)
  if (!Array.isArray(candidates.pending)) candidates.pending = []
  if (!Array.isArray(candidates.rejectedKeys)) candidates.rejectedKeys = []
  return candidates
}

export function saveCandidates(paths, candidates) {
  writeJsonAtomic(paths.files.candidates, candidates)
}

export function loadState(paths) {
  const state = readJsonFile(paths.files.state, EMPTY_STATE)
  if (!state.chats || typeof state.chats !== 'object') state.chats = {}
  return state
}

export function saveState(paths, state) {
  writeJsonAtomic(paths.files.state, state)
}

export function appendAudit(paths, event) {
  ensureMemoryDir(paths.memoryDir)
  const line = `${JSON.stringify({ ts: new Date().toISOString(), ...event })}\n`
  fs.appendFileSync(paths.files.audit, line, { encoding: 'utf8', mode: 0o600 })
  try {
    fs.chmodSync(paths.files.audit, 0o600)
  } catch {
    // Best effort.
  }
}

export function initStore(paths, options = {}) {
  const now = options.now || new Date().toISOString()
  const mode = MODES.includes(options.mode) ? options.mode : DEFAULT_MODE
  ensureMemoryDir(paths.memoryDir)
  if (!fs.existsSync(paths.files.memory)) saveMemory(paths, structuredClone(EMPTY_MEMORY))
  if (!fs.existsSync(paths.files.candidates)) {
    saveCandidates(paths, structuredClone(EMPTY_CANDIDATES))
  }
  if (!fs.existsSync(paths.files.state)) {
    saveState(paths, { ...structuredClone(EMPTY_STATE), startedAt: now })
  }
  if (!fs.existsSync(paths.files.config)) {
    saveConfig(paths, defaultConfig(now, { mode, by: options.by || 'installer' }))
  }
  return {
    config: loadConfig(paths),
    memory: loadMemory(paths),
    candidates: loadCandidates(paths),
    state: loadState(paths),
  }
}

export function activeKeys(memory) {
  return new Set(
    (memory.entries || [])
      .filter((entry) => entry.status !== 'revoked')
      .map((entry) => entry.key || memoryKey(entry.kind, entry.text)),
  )
}

export function pendingKeys(candidates) {
  return new Set(candidates.pending.map((candidate) => candidate.key))
}

/**
 * Add a validated proposal to the review queue. This never writes the active
 * memory or ~/.AGENTS.md. Duplicate active entries, pending candidates and
 * previously rejected items are ignored.
 */
export function queueCandidate(paths, proposal, options = {}) {
  const now = options.now || new Date().toISOString()
  const origin = options.origin || { type: 'manual', id: null }
  const memory = loadMemory(paths)
  const candidates = loadCandidates(paths)
  const key = memoryKey(proposal.kind, proposal.text)

  if (activeKeys(memory).has(key)) {
    return { status: 'duplicate_active', key }
  }
  if (candidates.pending.some((candidate) => candidate.key === key)) {
    return { status: 'duplicate_pending', key }
  }
  if (candidates.rejectedKeys.some((item) => item.key === key)) {
    return { status: 'previously_rejected', key }
  }
  if (candidates.pending.length >= MAX_PENDING_CANDIDATES) {
    return { status: 'queue_full', key }
  }

  const candidate = {
    id: `cand_${key.slice(0, 16)}`,
    key,
    scope: 'global',
    kind: proposal.kind,
    text: normalizeMemoryText(proposal.text),
    confidence: proposal.confidence,
    source: proposal.source,
    origin,
    proposedAt: now,
  }
  candidates.pending.push(candidate)
  saveCandidates(paths, candidates)
  appendAudit(paths, {
    actor: 'system',
    action: 'candidate_queued',
    id: candidate.id,
    details: { kind: candidate.kind, confidence: candidate.confidence },
  })
  return { status: 'queued', candidate }
}

export function rejectCandidate(paths, id, options = {}) {
  const now = options.now || new Date().toISOString()
  const candidates = loadCandidates(paths)
  const index = candidates.pending.findIndex((candidate) => candidate.id === id)
  if (index < 0) return { ok: false, reason: 'not_found' }
  const [candidate] = candidates.pending.splice(index, 1)
  candidates.rejectedKeys.push({ key: candidate.key, reason: options.reason || 'rejected', at: now })
  if (candidates.rejectedKeys.length > MAX_REJECTED_KEYS) {
    candidates.rejectedKeys = candidates.rejectedKeys.slice(-MAX_REJECTED_KEYS)
  }
  saveCandidates(paths, candidates)
  appendAudit(paths, {
    actor: options.by || 'owner',
    action: 'candidate_rejected',
    id: id,
    details: { reason: options.reason || 'rejected' },
  })
  return { ok: true, candidate }
}
