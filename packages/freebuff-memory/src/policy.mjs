/**
 * Hard limits for the plugin host. Strategies may declare less, never more:
 * this plugin writes only its own store and the marked blocks in ~/.AGENTS.md.
 * It never runs evaluation code, never edits evaluations.json, and has no
 * network or subprocess capability of its own.
 */
export const PERMISSION_CEILING = {
  network: false,
  subprocess: false,
  writeRoots: ['$MEMORY', '~/.AGENTS.md', '~/.agents/skills/freebuff-memory'],
  readRoots: ['$CONFIG/projects/*/chats/*/chat-messages.json', '$MEMORY'],
}

export const DEFAULT_POLICY = {
  version: 1,
  gates: {
    requireHeldIn: true,
    requireHeldOut: true,
    zeroRegression: true,
    minRepeatedFailures: 2,
  },
  budgets: {
    maxMemoryEntries: 100,
    maxInjectedChars: 6000,
    maxCandidateTextChars: 500,
    requireCostPerSolvedTask: true,
  },
  evaluator: {
    isolated: true,
    readOnlyReport: true,
    pluginExecutesEvaluator: false,
  },
}

function number(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function splitCount(value) {
  if (Array.isArray(value)) return value.length
  return number(value)
}

function metric(section, names) {
  if (!section || typeof section !== 'object') return null
  for (const name of names) {
    const value = number(section[name])
    if (value !== null) return value
  }
  return null
}

export function gateReport(evaluations) {
  const latest =
    evaluations && typeof evaluations === 'object'
      ? evaluations.latest || evaluations
      : null
  if (!latest || typeof latest !== 'object') {
    return {
      ready: false,
      passed: false,
      reason: 'No evaluation results recorded yet.',
      heldInTasks: 0,
      heldOutTasks: 0,
      holdoutReady: false,
      zeroRegressions: false,
      costTracked: false,
      minRepeatedFailures: DEFAULT_POLICY.gates.minRepeatedFailures,
      evaluatorIsolation: DEFAULT_POLICY.evaluator,
      weaknessClusters: [],
      metrics: null,
    }
  }

  const heldInTasks =
    splitCount(latest.splits?.heldIn ?? latest.heldInTasks ?? latest.heldIn) ?? 0
  const heldOutTasks =
    splitCount(latest.splits?.heldOut ?? latest.heldOutTasks ?? latest.heldOut) ?? 0
  const regressions = number(latest.regressions)
  const zeroRegressions = regressions === 0
  const baseline = latest.baseline || {}
  const shadow = latest.shadow || {}
  const learn = latest.learn || latest.active || {}
  const metrics = {
    baseline: {
      taskSuccess: metric(baseline, ['taskSuccess', 'successRate', 'success']),
      costPerSolvedTask: metric(baseline, ['costPerSolvedTask', 'cost']),
      tokensPerSolvedTask: metric(baseline, ['tokensPerSolvedTask', 'tokens']),
      avgLatencyMs: metric(baseline, ['avgLatencyMs', 'latencyMs']),
      retries: metric(baseline, ['retries', 'duplicateRetries']),
    },
    shadow: {
      taskSuccess: metric(shadow, ['taskSuccess', 'successRate', 'success']),
      costPerSolvedTask: metric(shadow, ['costPerSolvedTask', 'cost']),
      tokensPerSolvedTask: metric(shadow, ['tokensPerSolvedTask', 'tokens']),
      avgLatencyMs: metric(shadow, ['avgLatencyMs', 'latencyMs']),
      retries: metric(shadow, ['retries', 'duplicateRetries']),
    },
    learn: {
      taskSuccess: metric(learn, ['taskSuccess', 'successRate', 'success']),
      costPerSolvedTask: metric(learn, ['costPerSolvedTask', 'cost']),
      tokensPerSolvedTask: metric(learn, ['tokensPerSolvedTask', 'tokens']),
      avgLatencyMs: metric(learn, ['avgLatencyMs', 'latencyMs']),
      retries: metric(learn, ['retries', 'duplicateRetries']),
    },
  }
  const costTracked =
    metrics.baseline.costPerSolvedTask !== null &&
    metrics.learn.costPerSolvedTask !== null &&
    metrics.baseline.tokensPerSolvedTask !== null &&
    metrics.learn.tokensPerSolvedTask !== null
  const holdoutReady = heldOutTasks > 0
  const warnings = []
  if (!holdoutReady) warnings.push('held-out split is empty; regression gate cannot certify a change')
  if (!costTracked) warnings.push('cost/token per solved task is not recorded for baseline and learn')
  if (!zeroRegressions) warnings.push('no zero-regression result recorded')
  const passed =
    holdoutReady &&
    zeroRegressions &&
    latest.decision === 'go' &&
    costTracked
  return {
    ready: true,
    passed,
    reason: passed
      ? 'Evaluation gates passed.'
      : latest.decision
        ? `Recorded decision: ${latest.decision}; ${warnings.join('; ') || 'gates incomplete'}`
        : warnings.join('; ') || 'Evaluation recorded but gates are incomplete.',
    runId: latest.runId || null,
    commit: latest.commit || null,
    ranAt: latest.ranAt || null,
    decision: latest.decision || null,
    heldInTasks,
    heldOutTasks,
    holdoutReady,
    zeroRegressions,
    costTracked,
    minRepeatedFailures: DEFAULT_POLICY.gates.minRepeatedFailures,
    evaluatorIsolation: DEFAULT_POLICY.evaluator,
    weaknessClusters: Array.isArray(latest.weaknessClusters)
      ? latest.weaknessClusters
      : Array.isArray(latest.clusters)
        ? latest.clusters
        : [],
    metrics,
  }
}

export function policyReport() {
  return {
    permissions: PERMISSION_CEILING,
    ...DEFAULT_POLICY,
  }
}
