// Isolated herdr adapter for the Freebuff lifecycle events.
//
// This module is the only place vendor (herdr) logic is allowed to live. It
// subscribes to the vendor-neutral lifecycle event stream, translates each
// event into the corresponding `herdr` CLI invocation, and reports via the
// herdr binary using argument arrays (never a shell). All other code stays
// free of herdr names.

export type LifecycleCoarseState = 'idle' | 'working' | 'blocked'

export type LifecycleTurnBlockedKind = 'question' | 'permission' | 'auth'

export type LifecycleTurnOutcome = 'done' | 'error' | 'cancelled'

export interface LifecycleEventBase {
  seq: number
  ts: number
  type: string
}

export interface LifecycleSessionStartedEvent extends LifecycleEventBase {
  type: 'session_started'
  sessionId: string
  cwd: string
}

export interface LifecycleSessionReadyEvent extends LifecycleEventBase {
  type: 'session_ready'
  sessionId: string
}

export interface LifecycleSessionEndedEvent extends LifecycleEventBase {
  type: 'session_ended'
  sessionId: string
  reason?: string
}

export interface LifecyclePromptAcceptedEvent extends LifecycleEventBase {
  type: 'prompt_accepted'
  turnId: string
}

export interface LifecycleTurnStartedEvent extends LifecycleEventBase {
  type: 'turn_started'
  turnId: string
}

export interface LifecycleTurnBlockedEvent extends LifecycleEventBase {
  type: 'turn_blocked'
  turnId: string
  kind: LifecycleTurnBlockedKind
}

export interface LifecycleTurnResumedEvent extends LifecycleEventBase {
  type: 'turn_resumed'
  turnId: string
}

export interface LifecycleTurnCompletedEvent extends LifecycleEventBase {
  type: 'turn_completed'
  turnId: string
  outcome: LifecycleTurnOutcome
}

export interface LifecycleStateChangedEvent extends LifecycleEventBase {
  type: 'state_changed'
  state: LifecycleCoarseState
}

export type LifecycleEvent =
  | LifecycleSessionStartedEvent
  | LifecycleSessionReadyEvent
  | LifecycleSessionEndedEvent
  | LifecyclePromptAcceptedEvent
  | LifecycleTurnStartedEvent
  | LifecycleTurnBlockedEvent
  | LifecycleTurnResumedEvent
  | LifecycleTurnCompletedEvent
  | LifecycleStateChangedEvent

export type ExecFn = (...args: any[]) => any

export interface HerdrAdapterOptions {
  env?: NodeJS.ProcessEnv
  exec?: ExecFn
  subscribe?: (handler: (event: LifecycleEvent) => void) => (() => void) | void
  binPath?: string
  paneId?: string
  source?: string
  agent?: string
  coalesceMs?: number
}

export interface HerdrAdapterHandle {
  stop: () => void
  handleEvent: (event: LifecycleEvent) => void
  onEvent: (event: LifecycleEvent) => void
  emit: (event: LifecycleEvent) => void
  dispatch: (event: LifecycleEvent) => void
}

const DEFAULT_SOURCE = 'freebuff'
const DEFAULT_AGENT = 'freebuff'
const DEFAULT_COALESCE_MS = 10

function isEnabled(env: NodeJS.ProcessEnv | undefined): boolean {
  return (
    env?.HERDR_ENV === '1' &&
    typeof env?.HERDR_BIN_PATH === 'string' &&
    env.HERDR_BIN_PATH.length > 0 &&
    typeof env?.HERDR_PANE_ID === 'string' &&
    env.HERDR_PANE_ID.length > 0
  )
}

function isValidSessionId(sessionId: unknown): sessionId is string {
  if (typeof sessionId !== 'string' || sessionId.length === 0) return false
  if (sessionId === '.' || sessionId === '..' || sessionId.includes('..')) return false
  if (!/^[A-Za-z0-9._:-]+$/.test(sessionId)) return false
  try {
    if (Buffer.byteLength(sessionId, 'utf8') > 512) return false
  } catch {
    // ignore
  }
  return true
}

function scrubEnv(env: NodeJS.ProcessEnv | undefined): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = env ? { ...env } : {}
  delete out.LD_PRELOAD
  return out
}

function invokeExec(
  execFn: ExecFn | undefined,
  bin: string,
  args: string[],
  opts: { env: NodeJS.ProcessEnv },
): void {
  if (typeof execFn !== 'function') return
  try {
    let result: any
    if (execFn.length === 2) {
      result = execFn(args, opts)
    } else if (execFn.length === 1) {
      result = execFn({ file: bin, args, options: opts })
    } else {
      result = execFn(bin, args, opts)
    }
    if (result && typeof result.then === 'function') {
      result.then(() => {}, () => {})
    }
  } catch {
    // Failure isolation: never propagate herdr errors to caller.
  }
}

export function startHerdrAdapter(
  subscribeOrOptions?:
    | ((handler: (event: LifecycleEvent) => void) => (() => void) | void)
    | HerdrAdapterOptions,
  maybeOptions?: HerdrAdapterOptions,
): HerdrAdapterHandle {
  const options: HerdrAdapterOptions =
    typeof subscribeOrOptions === 'function'
      ? { ...(maybeOptions ?? {}), subscribe: subscribeOrOptions as any }
      : { ...(subscribeOrOptions ?? {}) }

  const env = options.env ?? process.env
  const source = options.source ?? DEFAULT_SOURCE
  const agent = options.agent ?? DEFAULT_AGENT
  const coalesceMs =
    typeof options.coalesceMs === 'number' && options.coalesceMs >= 0
      ? options.coalesceMs
      : DEFAULT_COALESCE_MS

  const noopHandle: HerdrAdapterHandle = {
    stop() {},
    handleEvent() {},
    onEvent() {},
    emit() {},
    dispatch() {},
  }

  if (!isEnabled(env)) {
    return noopHandle
  }

  const binPath = options.binPath ?? env.HERDR_BIN_PATH ?? 'herdr'
  const paneId = options.paneId ?? env.HERDR_PANE_ID ?? ''
  const execFn = options.exec
  const childEnv = scrubEnv(env)

  const completedTurns = new Set<string>()

  let pendingState: { state: LifecycleCoarseState; seq: number } | null = null
  let stateTimer: ReturnType<typeof setTimeout> | null = null

  const runExec = (args: string[]) => {
    invokeExec(execFn, binPath, args, { env: childEnv })
  }

  const flushState = () => {
    stateTimer = null
    const pending = pendingState
    pendingState = null
    if (!pending) return
    runExec([
      'pane',
      'report-agent',
      paneId,
      '--source',
      source,
      '--agent',
      agent,
      '--state',
      pending.state,
      '--seq',
      String(pending.seq),
    ])
  }

  const handleEvent = (event: LifecycleEvent) => {
    try {
      if (!event || typeof event !== 'object') return
      switch (event.type) {
        case 'session_started': {
          completedTurns.clear()
          const args = [
            'pane',
            'report-agent-session',
            paneId,
            '--source',
            source,
            '--agent',
            agent,
            '--seq',
            String(event.seq),
            '--agent-session-id',
            event.sessionId,
          ]
          if (isValidSessionId(event.sessionId)) {
            args.push('--', 'freebuff', '--continue', event.sessionId)
          }
          runExec(args)
          break
        }
        case 'session_ready': {
          runExec([
            'pane',
            'report-turn-event',
            paneId,
            '--source',
            source,
            '--agent',
            agent,
            '--event',
            'session_ready',
            '--seq',
            String(event.seq),
          ])
          break
        }
        case 'session_ended': {
          runExec([
            'pane',
            'release-agent',
            paneId,
            '--source',
            source,
            '--agent',
            agent,
            '--seq',
            String(event.seq),
          ])
          break
        }
        case 'prompt_accepted': {
          runExec([
            'pane',
            'report-turn-event',
            paneId,
            '--source',
            source,
            '--agent',
            agent,
            '--event',
            'prompt_accepted',
            '--turn-id',
            event.turnId,
            '--seq',
            String(event.seq),
          ])
          break
        }
        case 'turn_started': {
          runExec([
            'pane',
            'report-turn-event',
            paneId,
            '--source',
            source,
            '--agent',
            agent,
            '--event',
            'turn_started',
            '--turn-id',
            event.turnId,
            '--seq',
            String(event.seq),
          ])
          break
        }
        case 'turn_blocked': {
          runExec([
            'pane',
            'report-turn-event',
            paneId,
            '--source',
            source,
            '--agent',
            agent,
            '--event',
            'turn_blocked',
            '--turn-id',
            event.turnId,
            '--kind',
            event.kind,
            '--seq',
            String(event.seq),
          ])
          break
        }
        case 'turn_resumed': {
          runExec([
            'pane',
            'report-turn-event',
            paneId,
            '--source',
            source,
            '--agent',
            agent,
            '--event',
            'turn_resumed',
            '--turn-id',
            event.turnId,
            '--seq',
            String(event.seq),
          ])
          break
        }
        case 'turn_completed': {
          if (completedTurns.has(event.turnId)) return
          completedTurns.add(event.turnId)
          runExec([
            'pane',
            'report-turn-event',
            paneId,
            '--source',
            source,
            '--agent',
            agent,
            '--event',
            'turn_completed',
            '--turn-id',
            event.turnId,
            '--outcome',
            event.outcome,
            '--seq',
            String(event.seq),
          ])
          break
        }
        case 'state_changed': {
          pendingState = { state: event.state, seq: event.seq }
          if (stateTimer === null) {
            stateTimer = setTimeout(flushState, coalesceMs)
          }
          break
        }
        default:
          break
      }
    } catch {
      // Failure isolation.
    }
  }

  const stop = () => {
    try {
      if (stateTimer !== null) {
        clearTimeout(stateTimer)
        stateTimer = null
      }
      pendingState = null
      unsubscribe?.()
    } catch {
      // ignore
    }
  }

  let unsubscribe: (() => void) | null = null
  if (typeof options.subscribe === 'function') {
    try {
      const result = options.subscribe((event) => handleEvent(event))
      if (typeof result === 'function') unsubscribe = result
    } catch {
      // ignore subscription errors
    }
  }

  const handle = (event: LifecycleEvent) => handleEvent(event)

  return {
    stop,
    handleEvent: handle,
    onEvent: handle,
    emit: handle,
    dispatch: handle,
  }
}