import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'

import { parseMemoryProposals, sanitizeSource } from './proposals.mjs'
import {
  queueCandidate,
  loadState,
  saveState,
  loadConfig,
} from './store.mjs'
import { approachState, loadManifests } from './registry.mjs'

export function discoverChatFiles(projectsDir) {
  const files = []
  let projects = []
  try {
    projects = fs.readdirSync(projectsDir, { withFileTypes: true })
  } catch {
    return files
  }
  for (const project of projects) {
    if (!project.isDirectory() || project.name.startsWith('.')) continue
    const chatsDir = path.join(projectsDir, project.name, 'chats')
    let chats = []
    try {
      chats = fs.readdirSync(chatsDir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const chat of chats) {
      if (!chat.isDirectory() || chat.name.startsWith('.')) continue
      const file = path.join(chatsDir, chat.name, 'chat-messages.json')
      try {
        if (fs.statSync(file).isFile()) {
          files.push({ file, project: project.name, chat: chat.name })
        }
      } catch {
        // Chat directory without messages yet.
      }
    }
  }
  return files
}

function messageId(message, index) {
  if (typeof message.id === 'string' && message.id) return message.id
  const hash = createHash('sha256')
    .update(JSON.stringify(message))
    .digest('hex')
    .slice(0, 16)
  return `msg_${index}_${hash}`
}

export function assistantText(message) {
  if (!message || message.variant !== 'ai' || message.isComplete !== true) {
    return null
  }
  if (Array.isArray(message.blocks)) {
    const parts = message.blocks
      .filter(
        (block) =>
          block &&
          block.type === 'text' &&
          block.textType === 'text' &&
          typeof block.content === 'string',
      )
      .map((block) => block.content)
    if (parts.length === 0) return ''
    return parts.join('\n')
  }
  if (typeof message.content === 'string' && message.content) {
    return message.content
  }
  return ''
}

/**
 * Scan Freebuff's own chat transcripts (under the config directory) for
 * explicit `MEMORY: global | ...` proposals from completed assistant turns.
 * It only enqueues candidates. It never edits memory.json or ~/.AGENTS.md.
 */
export function scanChats(paths, options = {}) {
  const config = loadConfig(paths)
  const memory = approachState(loadManifests(paths, config).get('global-memory'), config)
  if (memory.effectiveMode === 'disabled') {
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

  const now = options.now || new Date().toISOString()
  const state = loadState(paths)
  if (!state.startedAt) state.startedAt = now
  const sinceMs = options.all
    ? 0
    : options.since
      ? Date.parse(options.since)
      : Date.parse(state.startedAt)

  const summary = {
    skipped: false,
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
    startedAt: new Date().toISOString(),
  }

  const files = discoverChatFiles(paths.projectsDir)
  for (const item of files) {
    let stat
    try {
      stat = fs.statSync(item.file)
    } catch {
      continue
    }
    if (!options.all && Number.isFinite(sinceMs) && stat.mtimeMs < sinceMs) {
      summary.filesSkipped += 1
      continue
    }
    const key = path.relative(paths.projectsDir, item.file)
    const prior = state.chats[key]
    if (
      prior &&
      prior.size === stat.size &&
      prior.mtimeMs === stat.mtimeMs &&
      Array.isArray(prior.processedIds)
    ) {
      summary.filesSkipped += 1
      continue
    }

    let messages
    try {
      const parsed = JSON.parse(fs.readFileSync(item.file, 'utf8'))
      if (!Array.isArray(parsed)) {
        summary.errors += 1
        continue
      }
      messages = parsed
    } catch {
      summary.errors += 1
      continue
    }

    summary.filesScanned += 1
    const processed = new Set(prior?.processedIds || [])
    let changed = false

    for (let index = 0; index < messages.length; index += 1) {
      const message = messages[index]
      if (!message || message.variant !== 'ai' || message.isComplete !== true) {
        continue
      }
      const id = messageId(message, index)
      if (processed.has(id)) continue
      processed.add(id)
      changed = true
      summary.messagesScanned += 1

      const text = assistantText(message)
      if (!text) continue
      const { proposals, rejected } = parseMemoryProposals(text, {
        homeDir: paths.homeDir,
      })
      for (const item of rejected) {
        summary.rejected += 1
        summary.rejectedReasons[item.reason] =
          (summary.rejectedReasons[item.reason] || 0) + 1
      }
      for (const proposal of proposals) {
        summary.proposalsFound += 1
        const source = sanitizeSource(proposal.source, paths.homeDir)
        const result = queueCandidate(
          paths,
          { ...proposal, source },
          {
            now,
            origin: {
              type: 'freebuff-chat',
              project: item.project,
              chat: item.chat,
              messageId: id,
            },
          },
        )
        if (result.status === 'queued') summary.queued += 1
        else if (result.status === 'duplicate_pending') summary.duplicatePending += 1
        else if (result.status === 'duplicate_active') summary.duplicateActive += 1
        else if (result.status === 'previously_rejected') summary.previouslyRejected += 1
        else if (result.status === 'queue_full') summary.queueFull += 1
      }
    }

    state.chats[key] = {
      size: stat.size,
      mtimeMs: stat.mtimeMs,
      processedIds: Array.from(processed).slice(-1000),
      scannedAt: now,
    }
    if (changed) saveState(paths, state)
  }

  state.lastScan = {
    at: summary.startedAt,
    finishedAt: new Date().toISOString(),
    filesScanned: summary.filesScanned,
    filesSkipped: summary.filesSkipped,
    messagesScanned: summary.messagesScanned,
    proposalsFound: summary.proposalsFound,
    queued: summary.queued,
    rejected: summary.rejected,
    errors: summary.errors,
  }
  state.startedAt = state.startedAt || now
  saveState(paths, state)
  return summary
}
