import fs from 'node:fs'
import path from 'node:path'

import { PERMISSION_CEILING } from './policy.mjs'

/**
 * Independent self-improvement layers. Every layer has its own switch, and
 * its own approval and rollback rule. An approach belongs to exactly one
 * layer and declares every path it may write; the host refuses to enable two
 * approaches that write the same path.
 */
export const LAYERS = [
  {
    id: 'context-memory',
    title: 'Context and memory',
    description: 'Global knowledge injected into every Freebuff session from ~/.AGENTS.md.',
    approval: 'Owner approves each proposed memory candidate; sessions can only propose.',
    rollback: 'Switch the layer or the global-memory approach off (removes ~/.AGENTS.md blocks, stops scan); revoke individual entries. Store stays on disk.',
    defaultEnabled: true,
  },
  {
    id: 'skills-tools',
    title: 'Skills and tools',
    description: 'Installation-wide skills (~/.agents/skills) and tools (scripts, MCP).',
    approval: 'Owner installs or approves each skill/tool; no session writes the global skill directory.',
    rollback: 'Disable the layer and remove the installed skill/tool files; no core change.',
    defaultEnabled: false,
  },
  {
    id: 'workflow-session-supervision',
    title: 'Workflow and session supervision',
    description: 'Prompt/guard wrappers, session lifecycle and supervisor plugins.',
    approval: 'Owner enables the wrapper or supervisor explicitly; tracked installer only.',
    rollback: 'One guard switch removes the wrapper hook; sessions fall back to plain Freebuff.',
    defaultEnabled: false,
  },
  {
    id: 'evaluation-feedback',
    title: 'Evaluation and feedback',
    description: 'WP10 replay results and the local self-improvement dashboard.',
    approval: 'Owner records evaluation runs; the dashboard is read-only for results.',
    rollback: 'Disable the layer to hide evaluation feedback; results files stay local.',
    defaultEnabled: true,
  },
  {
    id: 'code-changes',
    title: 'Code changes',
    description: 'Self-proposed changes to repositories and Freebuff itself.',
    approval: 'GitHub PR reviewed and merged by a person; never auto-applied from memory.',
    rollback: 'Revert the merged PR; git history is the rollback point.',
    defaultEnabled: false,
  },
]

export const BUILTIN_APPROACHES = [
  {
    id: 'global-memory',
    layer: 'context-memory',
    title: 'Global memory via ~/.AGENTS.md',
    version: '0.1.0',
    description: 'Approval-gated installation-wide facts injected through the knowledge file Freebuff actually loads.',
    writes: ['~/.AGENTS.md', '$MEMORY/memory.json', '$MEMORY/candidates.json', '$MEMORY/state.json', '$MEMORY/config.json', '$MEMORY/audit.jsonl'],
    reads: ['$CONFIG/projects/*/chats/*/chat-messages.json'],
    modes: ['shadow', 'active'],
    defaultEnabled: true,
    defaultMode: 'shadow',
    approval: 'Every candidate needs an owner approval before it enters memory.json or ~/.AGENTS.md.',
    rollback: 'Switch Off removes managed blocks from ~/.AGENTS.md and stops scans; store and candidates stay local.',
  },
  {
    id: 'eval-reports',
    layer: 'evaluation-feedback',
    title: 'Local evaluation reports',
    version: '0.1.0',
    description: 'Shows WP10 baseline/shadow/learn numbers from evaluations.json without contacting any server.',
    writes: [],
    reads: ['$MEMORY/evaluations.json'],
    modes: ['active'],
    defaultEnabled: true,
    defaultMode: 'active',
    approval: 'Owner places or replaces evaluations.json; the dashboard never edits it.',
    rollback: 'Switch the layer or approach off; the report file is untouched.',
  },
]

const ID_RE = /^[a-z0-9][a-z0-9._-]{1,63}$/

function expandTarget(target, paths) {
  return String(target)
    .replace(/^~(?=$|\/)/, paths.homeDir)
    .replace(/^\$MEMORY(?=$|\/)/, paths.memoryDir)
    .replace(/^\$CONFIG(?=$|\/)/, paths.configDir)
}

export function approachWriteTargets(approach, paths) {
  return (approach.writes || []).map((target) => path.resolve(expandTarget(target, paths)))
}

export function loadManifests(paths, config) {
  const manifests = new Map(BUILTIN_APPROACHES.map((item) => [item.id, item]))
  const dir = path.join(paths.memoryDir, 'approaches')
  let entries = []
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    entries = []
  }
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) continue
    try {
      const item = JSON.parse(fs.readFileSync(path.join(dir, entry.name), 'utf8'))
      if (!ID_RE.test(item.id || '')) continue
      if (!LAYERS.some((layer) => layer.id === item.layer)) continue
      if (!Array.isArray(item.writes)) item.writes = []
      if (!Array.isArray(item.modes)) item.modes = ['shadow', 'active']
      manifests.set(item.id, { ...item, external: true })
    } catch {
      // Ignore malformed external manifests; they cannot enable anything.
    }
  }
  return manifests
}

export function layerConfig(config, layerId) {
  const layer = LAYERS.find((item) => item.id === layerId)
  const saved = config.layers?.[layerId]
  const enabled =
    typeof saved?.enabled === 'boolean' ? saved.enabled : Boolean(layer?.defaultEnabled)
  return { enabled }
}

export function approachState(approach, config) {
  const saved = config.approaches?.[approach.id] || {}
  const layerEnabled = layerConfig(config, approach.layer).enabled
  // External manifests are untrusted input until the owner explicitly enables
  // them; built-ins keep their manifest default.
  const defaultEnabled = approach.external
    ? approach.defaultEnabled === true && false
    : approach.defaultEnabled !== false
  const configuredEnabled =
    typeof saved.enabled === 'boolean' ? saved.enabled : defaultEnabled
  const enabled = configuredEnabled && layerEnabled
  let mode = saved.mode || approach.defaultMode || 'shadow'
  if (!approach.modes.includes(mode)) mode = approach.modes[0]
  return {
    ...approach,
    layerEnabled,
    enabled,
    configuredEnabled,
    mode,
    effectiveMode: approach.id === 'global-memory'
      ? enabled
        ? mode
        : 'disabled'
      : enabled
        ? 'active'
        : 'disabled',
  }
}

export function registryState(paths, config) {
  const manifests = loadManifests(paths, config)
  const approaches = Array.from(manifests.values()).map((approach) =>
    approachState(approach, config),
  )
  const conflicts = []
  const permissionViolations = []
  const writeOwners = new Map()
  const allowedRoots = [
    path.resolve(paths.memoryDir),
    path.resolve(paths.homeKnowledgePath),
    path.resolve(paths.homeDir, '.agents', 'skills', 'freebuff-memory'),
  ]
  for (const approach of approaches) {
    if (!approach.enabled) continue
    for (const target of approachWriteTargets(approach, paths)) {
      const inCeiling = allowedRoots.some(
        (root) => target === root || target.startsWith(`${root}${path.sep}`),
      )
      if (!inCeiling) {
        permissionViolations.push({
          approach: approach.id,
          target,
          reason: `outside permission ceiling (${PERMISSION_CEILING.writeRoots.join(', ')})`,
        })
      }
    }
    for (const target of approachWriteTargets(approach, paths)) {
      const other = writeOwners.get(target)
      if (other && other !== approach.id) {
        conflicts.push({ target, a: other, b: approach.id })
      } else {
        writeOwners.set(target, approach.id)
      }
    }
  }
  return {
    layers: LAYERS.map((layer) => ({
      ...layer,
      enabled: layerConfig(config, layer.id).enabled,
      approaches: approaches.filter((approach) => approach.layer === layer.id),
    })),
    approaches,
    conflicts,
    permissionViolations,
  }
}

export function findApproach(paths, config, id) {
  return registryState(paths, config).approaches.find((approach) => approach.id === id)
}
