import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { startDashboard } from './dashboard.mjs'
import {
  approveCandidate,
  applyNow,
  initPlugin,
  queueProposal,
  rejectCandidateById,
  revokeEntry,
  scan,
  setApproachEnabled,
  setApproachMode,
  setLayerEnabled,
  setMemoryMode,
  statusReport,
} from './plugin.mjs'
import { LAYERS } from './registry.mjs'
import { resolvePaths } from './paths.mjs'

function usage() {
  return `freebuff-memory — installation-local Freebuff memory and self-improvement plugin

Usage:
  freebuff-memory init [--mode shadow|active|disabled]
  freebuff-memory apply [--dry-run]
  freebuff-memory status [--json]
  freebuff-memory scan [--all] [--since ISO]
  freebuff-memory review
  freebuff-memory diff <candidate-id>
  freebuff-memory approve <candidate-id> [--yes] [--by owner]
  freebuff-memory reject <candidate-id> [--reason text]
  freebuff-memory revoke <entry-id> [--yes]
  freebuff-memory propose --kind fact|preference|rule|lesson|observation --confidence 0-1 --text "..." [--source "..."]
  freebuff-memory layer <layer-id> on|off
  freebuff-memory approach <approach-id> on|off
  freebuff-memory mode <disabled|shadow|active>
  freebuff-memory dashboard [--port 18085] [--host 127.0.0.1]

Global options: --memory-dir DIR, --config-dir DIR, --home DIR, --json
Paths default to FREEBUFF_CONFIG_DIR/memory and $HOME/.AGENTS.md.
`
}

function parseArgs(argv) {
  const args = []
  const flags = {}
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]
    if (token.startsWith('--')) {
      const eq = token.indexOf('=')
      if (eq > 2) {
        flags[token.slice(2, eq)] = token.slice(eq + 1)
      } else {
        const key = token.slice(2)
        const next = argv[i + 1]
        if (next !== undefined && !next.startsWith('--')) {
          flags[key] = next
          i += 1
        } else {
          flags[key] = true
        }
      }
    } else {
      args.push(token)
    }
  }
  return { args, flags }
}

function pathsFromFlags(flags) {
  const env = { ...process.env }
  if (flags['config-dir']) env.FREEBUFF_CONFIG_DIR = path.resolve(String(flags['config-dir']))
  if (flags['memory-dir']) env.FREEBUFF_MEMORY_DIR = path.resolve(String(flags['memory-dir']))
  const homeDir = flags.home ? path.resolve(String(flags.home)) : os.homedir()
  return resolvePaths(env, homeDir)
}

function printJson(value) {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`)
}

function formatCandidate(candidate) {
  const lines = [
    `id: ${candidate.id}`,
    `kind: ${candidate.kind} | confidence: ${candidate.confidence}`,
    `source: ${candidate.source}`,
    `proposed: ${candidate.proposedAt || 'unknown'}`,
    `text: ${candidate.text}`,
  ]
  if (candidate.origin?.type === 'freebuff-chat') {
    lines.push(`origin: Freebuff chat ${candidate.origin.project || '?'} / ${candidate.origin.chat || '?'} / ${candidate.origin.messageId || 'assistant message'}`)
  } else if (candidate.origin?.type) {
    lines.push(`origin: ${candidate.origin.type}`)
  }
  return lines.join('\n')
}

function printDiffResult(result, action) {
  if (result.ok) {
    process.stdout.write(`${action} OK\n`)
    if (result.diff) process.stdout.write(`${result.diff}\n`)
    if (result.applied && result.applied.written === false && result.fileChanged === false) {
      process.stdout.write('No ~/.AGENTS.md change (shadow mode or injection off).\n')
    }
    return 0
  }
  if (result.reason === 'confirmation_required') {
    process.stdout.write(`${result.diff || '(no ~/.AGENTS.md change)'}\n`)
    process.stdout.write(`Preview only. Re-run with --yes to ${action.toLowerCase()}.\n`)
    return 2
  }
  process.stderr.write(`Error: ${result.reason || 'unknown'}\n`)
  return 1
}

export async function runCli(argv = process.argv.slice(2)) {
  const { args, flags } = parseArgs(argv)
  const command = args[0]
  if (!command || command === 'help' || flags.help) {
    process.stdout.write(usage())
    return 0
  }

  let paths
  try {
    paths = pathsFromFlags(flags)
  } catch (error) {
    process.stderr.write(`Error: ${error.message}\n`)
    return 1
  }
  const asJson = Boolean(flags.json)

  switch (command) {
    case 'init': {
      const result = initPlugin(paths, {
        mode: flags.mode || 'shadow',
        by: flags.by || 'owner',
      })
      if (asJson) printJson(result)
      else {
        process.stdout.write(`Initialized Freebuff memory plugin in ${paths.memoryDir}\n`)
        process.stdout.write(`Mode: ${result.applied.mode}\n`)
        process.stdout.write(`Knowledge file: ${paths.homeKnowledgePath}\n`)
        if (result.applied.diff) process.stdout.write(`${result.applied.diff}\n`)
      }
      return 0
    }
    case 'apply': {
      const write = !flags['dry-run']
      const applied = applyNow(paths, { write })
      if (asJson) printJson(applied)
      else {
        process.stdout.write(`Applied mode ${applied.mode}; changed=${applied.changed} written=${applied.written}\n`)
        if (applied.diff) process.stdout.write(`${applied.diff}\n`)
      }
      return 0
    }
    case 'status': {
      const report = statusReport(paths)
      if (asJson) {
        printJson(report)
      } else {
        const d = report.diagnostics
        process.stdout.write(`Store: ${report.paths.memoryDir}\n`)
        process.stdout.write(`Memory mode: ${d.mode} (configured ${d.configuredMode})\n`)
        process.stdout.write(`Knowledge file: ${report.paths.homeKnowledgePath} (${d.agentsFile.present ? 'present' : 'absent'})\n`)
        process.stdout.write(`Pending candidates: ${report.pending.length}\n`)
        process.stdout.write(`Active entries: ${report.activeEntries.length}\n`)
        process.stdout.write(`Last scan: ${d.scan ? `${d.scan.at} queued=${d.scan.queued} errors=${d.scan.errors}` : 'never'}\n`)
        for (const layer of report.layers) {
          process.stdout.write(`Layer ${layer.id}: ${layer.enabled ? 'on' : 'off'}\n`)
          for (const approach of layer.approaches) {
            process.stdout.write(`  Approach ${approach.id}: ${approach.enabled ? approach.effectiveMode : 'off'} (writes ${approach.writes.join(', ') || 'none'})\n`)
          }
        }
        if (report.conflicts.length) process.stdout.write(`Conflicts: ${report.conflicts.length}\n`)
        if (report.permissionViolations.length) process.stdout.write(`Permission violations: ${report.permissionViolations.length}\n`)
      }
      return 0
    }
    case 'scan': {
      const result = scan(paths, {
        all: Boolean(flags.all),
        since: flags.since ? String(flags.since) : undefined,
      })
      if (asJson) printJson(result)
      else if (result.skipped) process.stdout.write(`Scan skipped: ${result.reason}\n`)
      else {
        process.stdout.write(`Scanned ${result.filesScanned} chat files, ${result.messagesScanned} assistant messages\n`)
        process.stdout.write(`Proposals: ${result.proposalsFound} | queued: ${result.queued} | duplicates: ${result.duplicatePending + result.duplicateActive} | rejected: ${result.rejected} | errors: ${result.errors}\n`)
      }
      return 0
    }
    case 'review':
    case 'queue': {
      const report = statusReport(paths)
      if (asJson) {
        printJson({ pending: report.pending, activeEntries: report.activeEntries })
        return 0
      }
      if (report.pending.length === 0) {
        process.stdout.write('No pending candidates.\n')
        return 0
      }
      for (const candidate of report.pending) {
        process.stdout.write(`---\n${formatCandidate(candidate)}\n`)
      }
      return 0
    }
    case 'diff': {
      if (!args[1]) {
        process.stderr.write('Usage: freebuff-memory diff <candidate-id>\n')
        return 1
      }
      const result = approveCandidate(paths, args[1], { yes: false, by: flags.by || 'owner' })
      if (asJson) {
        printJson(result)
        return result.reason === 'confirmation_required' ? 0 : 1
      }
      if (result.reason === 'confirmation_required') {
        if (result.candidate) process.stdout.write(`${formatCandidate(result.candidate)}\n`)
        if (result.diff) process.stdout.write(`${result.diff}\n`)
        else process.stdout.write('(no ~/.AGENTS.md change in the current mode)\n')
        return 0
      }
      process.stderr.write(`Error: ${result.reason}\n`)
      return 1
    }
    case 'approve': {
      if (!args[1]) {
        process.stderr.write('Usage: freebuff-memory approve <candidate-id> [--yes]\n')
        return 1
      }
      const result = approveCandidate(paths, args[1], {
        yes: Boolean(flags.yes),
        by: flags.by || 'owner',
      })
      if (asJson) {
        printJson(result)
        return result.ok ? 0 : result.reason === 'confirmation_required' ? 2 : 1
      }
      return printDiffResult(result, 'Approve')
    }
    case 'reject': {
      if (!args[1]) {
        process.stderr.write('Usage: freebuff-memory reject <candidate-id>\n')
        return 1
      }
      const result = rejectCandidateById(paths, args[1], {
        by: flags.by || 'owner',
        reason: flags.reason ? String(flags.reason) : undefined,
      })
      if (asJson) printJson(result)
      else if (result.ok) process.stdout.write('Rejected.\n')
      else process.stderr.write(`Error: ${result.reason}\n`)
      return result.ok ? 0 : 1
    }
    case 'revoke': {
      if (!args[1]) {
        process.stderr.write('Usage: freebuff-memory revoke <entry-id> [--yes]\n')
        return 1
      }
      const result = revokeEntry(paths, args[1], {
        yes: Boolean(flags.yes),
        by: flags.by || 'owner',
      })
      if (asJson) {
        printJson(result)
        return result.ok ? 0 : result.reason === 'confirmation_required' ? 2 : 1
      }
      return printDiffResult(result, 'Revoke')
    }
    case 'propose': {
      const result = queueProposal(
        paths,
        {
          scope: 'global',
          kind: flags.kind,
          confidence: flags.confidence,
          text: flags.text,
          source: flags.source,
        },
        { origin: { type: 'proposal-cli', id: null } },
      )
      if (asJson) printJson(result)
      else if (result.ok) process.stdout.write(`Queued candidate ${result.candidate.id}\n`)
      else process.stderr.write(`Not queued: ${result.reason}\n`)
      return result.ok ? 0 : 1
    }
    case 'layer': {
      const id = args[1]
      const action = args[2]
      if (!id || !['on', 'off'].includes(action)) {
        process.stderr.write(`Usage: freebuff-memory layer <${LAYERS.map((l) => l.id).join('|')}> on|off\n`)
        return 1
      }
      const result = setLayerEnabled(paths, id, action === 'on', { by: flags.by || 'owner' })
      if (asJson) printJson(result)
      else if (result.ok) {
        process.stdout.write(`Layer ${id}: ${action}\n`)
        if (result.applied?.diff) process.stdout.write(`${result.applied.diff}\n`)
      } else process.stderr.write(`Error: ${result.reason}\n`)
      return result.ok ? 0 : 1
    }
    case 'approach': {
      const id = args[1]
      const action = args[2]
      if (!id || !['on', 'off'].includes(action)) {
        process.stderr.write('Usage: freebuff-memory approach <approach-id> on|off\n')
        return 1
      }
      const result = setApproachEnabled(paths, id, action === 'on', { by: flags.by || 'owner' })
      if (asJson) printJson(result)
      else if (result.ok) {
        process.stdout.write(`Approach ${id}: ${action}\n`)
        if (result.applied?.diff) process.stdout.write(`${result.applied.diff}\n`)
      } else process.stderr.write(`Error: ${result.reason}\n`)
      return result.ok ? 0 : 1
    }
    case 'mode': {
      const mode = args[1]
      if (!mode) {
        process.stderr.write('Usage: freebuff-memory mode <disabled|shadow|active>\n')
        return 1
      }
      const result = setMemoryMode(paths, mode, { by: flags.by || 'owner' })
      if (asJson) printJson(result)
      else if (result.ok) {
        process.stdout.write(`Memory mode requested: ${mode} (effective ${result.effectiveMode})\n`)
        if (result.applied?.diff) process.stdout.write(`${result.applied.diff}\n`)
      } else process.stderr.write(`Error: ${result.reason}\n`)
      return result.ok ? 0 : 1
    }
    case 'dashboard': {
      const port = flags.port ? Number(flags.port) : 18085
      const host = flags.host ? String(flags.host) : '127.0.0.1'
      const server = await startDashboard(paths, { port, host })
      const address = server.address()
      const actualPort = typeof address === 'object' && address ? address.port : port
      process.stdout.write(`Freebuff self-improvement dashboard: http://${host}:${actualPort}/\n`)
      process.stdout.write('Local only. Press Ctrl+C to stop.\n')
      await new Promise((resolve) => {
        const stop = () => server.close(() => resolve())
        process.once('SIGINT', stop)
        process.once('SIGTERM', stop)
      })
      return 0
    }
    default:
      process.stderr.write(`Unknown command: ${command}\n\n${usage()}`)
      return 1
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runCli().then((code) => {
    process.exitCode = code
  }).catch((error) => {
    process.stderr.write(`Error: ${error?.stack || error}\n`)
    process.exitCode = 1
  })
}
