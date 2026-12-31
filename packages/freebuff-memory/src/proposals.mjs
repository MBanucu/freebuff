import { createHash } from 'node:crypto'

export const MEMORY_SCOPE = 'global'
export const MEMORY_KINDS = [
  'fact',
  'preference',
  'rule',
  'lesson',
  'observation',
]
export const MAX_PROPOSALS_PER_MESSAGE = 3
export const MAX_TEXT_CHARS = 500
export const MAX_SOURCE_CHARS = 160
export const MAX_CONFIDENCE = 1

/**
 * Conservative privacy filter. A global memory entry must never contain
 * credentials, cookies, contact data, accommodation/social-case data, or
 * opaque platform ids. These patterns are intentionally reject-only; we do
 * not try to redact and keep a partially secret sentence.
 */
const SENSITIVE_PATTERNS = [
  ['private_key', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['token', /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{16,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{10,})\b/],
  ['secret', /\b(?:api[_-]?key|access[_-]?token|refresh[_-]?token|auth(?:orization)?|password|passwd|secret|cookie|session[_-]?id|bearer)\s*[:=]/i],
  ['secret', /\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/],
  ['private_chat', /\b(?:room|chat|user|agent|message)_[0-9a-f]{8}-[0-9a-f-]{20,}\b/i],
  ['private_chat', /\bp_[0-9a-f]{8}-[0-9a-f-]{20,}\b/i],
  ['contact', /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/],
  ['phone', /(?:\+?\d[\d\s().-]{8,}\d)/],
  ['housing_social', /\b(?:Hardeckstr(?:a(?:ss|ß)e)?|Erfrierungsschutz|Kriegsstr(?:a(?:ss|ß)e)?|Notunterkunft|Obdachlosenunterkunft|Obdachlosigkeit|B[uü]rgergeld|Grundsicherung|Jobcenter|Wohnungslos(?:igkeit|e)?|Tafel)\b/i],
  ['iban', /\b[A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]{4}){2,7}(?:[ ]?[A-Z0-9]{1,3})?\b/],
  ['address', /\b[A-ZÄÖÜ][A-Za-zÄÖÜäöüß.-]+(?:str(?:a(?:ss|ß)e)?|straße|strasse|weg|allee|platz|gasse|ring|damm)\.?\s+\d+[A-Za-z]?\b/i],
  ['address', /\b\d{1,4}\s+[A-Z][A-Za-z]+(?:\s+[A-Z][A-Za-z]+)?\s+(?:Street|St\.?|Avenue|Ave\.?|Road|Rd\.?|Lane|Ln\.?|Drive|Dr\.?|Boulevard|Blvd\.?|Way|Court|Ct\.?)\b/],
  ['personal_identity', /\b(?:date\s+of\s+birth|date-of-birth|\bdob\b|born\s+on|born\s+in\s+\d{4}|geboren\s+am|geburtsdatum)\b/i],
  ['health', /\b(?:diagnos(?:is|ed)|medical\s+record|patient|prescription|medication|disability|depression|anxiety|adhd|hiv|cancer|psychiatr(?:ic|y|ist)|therapy|diagnose|medikament(?:e|en)?|behinderung|psychische\s+erkrankung)\b/i],
]

export function sensitiveCategory(value) {
  const text = String(value ?? '')
  const digits = (text.match(/\d/g) || []).length
  for (const [category, pattern] of SENSITIVE_PATTERNS) {
    if (category === 'phone' && digits < 9) continue
    if (pattern.test(text)) return category
  }
  return null
}

export function normalizeMemoryText(text) {
  return String(text ?? '')
    .replace(/\s+/g, ' ')
    .trim()
}

export function memoryKey(kind, text) {
  return createHash('sha256')
    .update(`${kind}\n${normalizeMemoryText(text).toLowerCase()}`)
    .digest('hex')
}

export function sanitizeSource(source, homeDir) {
  let value = String(source ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^source\s*:\s*/i, '')
  if (homeDir) {
    const home = String(homeDir).replace(/\/+$/, '')
    if (home && value.startsWith(home)) {
      value = `~${value.slice(home.length)}`
    }
  }
  value = value.replace(/[\r\n\t]/g, ' ').trim()
  if (!value) value = 'session-proposal'
  if (value.length > MAX_SOURCE_CHARS) {
    value = `${value.slice(0, MAX_SOURCE_CHARS - 1)}…`
  }
  return value
}

/**
 * Validate one already-split MEMORY line. Used by both transcript parsing and
 * the `propose` CLI so every path gets the same scope/privacy checks.
 */
export function validateProposalFields(input, options = {}) {
  const scope = String(input.scope ?? '')
    .trim()
    .toLowerCase()
  if (scope !== MEMORY_SCOPE) {
    return {
      ok: false,
      reason: scope ? 'scope_not_global' : 'missing_global_scope',
    }
  }
  const kind = String(input.kind ?? '')
    .trim()
    .toLowerCase()
  if (!MEMORY_KINDS.includes(kind)) {
    return { ok: false, reason: 'invalid_kind' }
  }
  const confidenceRaw = String(input.confidence ?? '').trim()
  if (
    !confidenceRaw ||
    !/^(?:0(?:\.\d+)?|1(?:\.0+)?)$/.test(confidenceRaw)
  ) {
    return { ok: false, reason: 'invalid_confidence' }
  }
  const confidence = Number(confidenceRaw)
  if (!Number.isFinite(confidence) || confidence < 0 || confidence > MAX_CONFIDENCE) {
    return { ok: false, reason: 'invalid_confidence' }
  }
  const text = normalizeMemoryText(input.text)
  if (!text) return { ok: false, reason: 'empty_text' }
  if (text.length > MAX_TEXT_CHARS) return { ok: false, reason: 'text_too_long' }
  const source = sanitizeSource(input.source, options.homeDir)
  const sensitive = sensitiveCategory(text) || sensitiveCategory(source)
  if (sensitive) return { ok: false, reason: `sensitive:${sensitive}` }

  return {
    ok: true,
    proposal: {
      scope: MEMORY_SCOPE,
      kind,
      confidence,
      text,
      source,
    },
  }
}

function parseMemoryLine(line, options) {
  const body = line.slice('MEMORY:'.length).trim()
  const parts = body.split('|').map((part) => part.trim())
  if (parts.length < 4) return { ok: false, reason: 'malformed_line' }
  let source = ''
  if (parts.length >= 5 && /^source\s*:/i.test(parts[parts.length - 1])) {
    source = parts.pop()
  }
  // Legacy chat-bridge form: MEMORY: <kind> | <confidence> | <text> [| source: ...]
  if (
    parts.length >= 3 &&
    !['global', 'project'].includes(parts[0].toLowerCase()) &&
    MEMORY_KINDS.includes(parts[0].toLowerCase()) &&
    /^(?:0(?:\.\d+)?|1(?:\.0+)?)$/.test(parts[1] || '')
  ) {
    return { ok: false, reason: 'missing_global_scope' }
  }
  const [scope, kind, confidence, ...rest] = parts
  const text = rest.join(' | ').trim()
  return validateProposalFields(
    { scope, kind, confidence, text, source },
    options,
  )
}

/**
 * Extract explicit global-memory proposals from one assistant answer.
 *
 * Only a line starting with `MEMORY:` at column 0 (after trimming) is
 * considered. Lines inside fenced code blocks or markdown quotes are ignored
 * because they are examples, not proposals. The legacy chat-bridge form
 * (`MEMORY: fact | 0.8 | ...`, without the `global` scope) is deliberately
 * rejected: chat-specific memories must never leak into the shared store.
 */
export function parseMemoryProposals(text, options = {}) {
  const proposals = []
  const rejected = []
  const seen = new Set()
  let fence = null

  const lines = String(text ?? '').split(/\r?\n/)
  for (const rawLine of lines) {
    const fenceMatch = rawLine.trim().match(/^(```+|~~~+)/)
    if (fenceMatch) {
      const marker = fenceMatch[1][0]
      if (!fence) fence = marker
      else if (fence === marker) fence = null
      continue
    }
    if (fence) continue
    const line = rawLine.trim()
    if (!line.startsWith('MEMORY:')) continue
    if (rawLine.trimStart().startsWith('>')) continue

    const result = parseMemoryLine(line, options)
    if (!result.ok) {
      rejected.push({ reason: result.reason })
      continue
    }
    if (proposals.length >= MAX_PROPOSALS_PER_MESSAGE) {
      rejected.push({ reason: 'per_turn_cap' })
      continue
    }
    const key = memoryKey(result.proposal.kind, result.proposal.text)
    if (seen.has(key)) {
      rejected.push({ reason: 'duplicate_in_message' })
      continue
    }
    seen.add(key)
    proposals.push(result.proposal)
  }

  return { proposals, rejected }
}
