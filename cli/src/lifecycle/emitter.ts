// Isolated, vendor-neutral lifecycle event emitter for Freebuff's CLI.
//
// This module is intentionally independent of use-message-queue.ts, the
// renderer's signal handlers, and any vendor or herdr naming. It is shaped by
// the shared lifecycle contract so that the sibling contract branch and the
// herdr adapter branch can compose later without renaming anything here.
//
// Contract (shapes kept identical to the sibling contract branch):
//   Every event: seq (monotonic, starts at 1), tsMs (milliseconds), type.
//   Types: session_started, session_ready, session_ended,
//          prompt_accepted, turn_started, turn_blocked, turn_resumed,
//          turn_completed, state_changed.
//
// API: emit(event), subscribe(callback) -> unsubscribe.
// NDJSON sink: enabled when FREEBUFF_LIFECYCLE_FD (numeric fd) or
//   FREEBUFF_LIFECYCLE_SOCKET (unix socket path) is set.
// No-op: when no subscriber and no sink are configured, emit does nothing at
//   all (no seq allocation, no allocation of the full event object).
// Dedup: turn_completed is emitted at most once per turnId.

import { writeSync } from 'node:fs';
import { createConnection, type Socket } from 'node:net';
import { performance } from 'node:perf_hooks';
import { setTimeout as nodeSetTimeout, clearTimeout } from 'node:timers';

// -------- Event contract --------

export type LifecycleEventType =
  | 'session_started'
  | 'session_ready'
  | 'session_ended'
  | 'prompt_accepted'
  | 'turn_started'
  | 'turn_blocked'
  | 'turn_resumed'
  | 'turn_completed'
  | 'state_changed';

export type LifecycleTurnKind = 'question' | 'permission' | 'auth';
export type LifecycleOutcome = 'done' | 'error' | 'cancelled';
export type LifecycleState = 'idle' | 'working' | 'blocked';

export interface LifecycleEvent {
  seq: number;
  tsMs: number;
  type: LifecycleEventType;
  sessionId?: string;
  cwd?: string;
  turnId?: string;
  kind?: LifecycleTurnKind;
  outcome?: LifecycleOutcome;
  reason?: string;
  state?: LifecycleState;
}

export type LifecycleEventDraft = Omit<LifecycleEvent, 'seq' | 'tsMs'>;
export type LifecycleSubscriber = (event: LifecycleEvent) => void;
export type LifecycleUnsubscribe = () => void;

// -------- NDJSON sink --------

interface NDJSONSink {
  writeLine(line: string): void;
}

function createFDSink(fd: number): NDJSONSink {
  return {
    writeLine(line: string) {
      try {
        const buf = Buffer.from(line, 'utf-8');
        writeSync(fd, buf, 0, buf.length, -1);
      } catch {
        // non-fatal: a broken sink behaves as no sink
      }
    },
  };
}

function createSocketSink(socketPath: string): NDJSONSink {
  let socket: Socket | null = null;
  let connected = false;
  let connecting = false;
  let flushTimer: ReturnType<typeof nodeSetTimeout> | null = null;
  const buffer: string[] = [];
  const bufferCap = 256;

  const flush = () => {
    flushTimer = null;
    if (socket && connected) {
      try {
        for (const line of buffer) {
          if (socket) socket.write(line);
        }
      } catch {
        // non-fatal
      }
    }
    buffer.length = 0;
  };

  const ensureConnected = () => {
    if (socket) return;
    if (connecting) return;
    connecting = true;
    try {
      socket = createConnection({ path: socketPath });
      socket.on('connect', () => {
        connected = true;
        connecting = false;
        if (flushTimer) {
          clearTimeout(flushTimer);
          flushTimer = null;
        }
        flush();
      });
      socket.on('error', () => {
        socket = null;
        connected = false;
        connecting = false;
      });
      socket.on('close', () => {
        socket = null;
        connected = false;
      });
    } catch {
      connecting = false;
    }
  };

  return {
    writeLine(line: string) {
      const full = line + '\n';
      ensureConnected();
      if (socket && connected) {
        try {
          socket.write(full);
          // Push buffered lines once the write completes so we do not
          // coalesce a successful write with stale buffered lines.
          if (flushTimer) {
            clearTimeout(flushTimer);
            flushTimer = null;
          }
          flushTimer = nodeSetTimeout(flush, 0);
        } catch {
          // non-fatal
        }
      } else if (buffer.length < bufferCap) {
        buffer.push(full);
      }
      // else: drop (best-effort optional sink)
    },
  };
}

// -------- Emitter factory --------

export interface Emitter {
  emit(event: LifecycleEventDraft): void;
  subscribe(sub: LifecycleSubscriber): LifecycleUnsubscribe;
  turnCompletedSeen: Set<string>;
}

interface SinkConfig {
  kind: 'fd' | 'socket';
  fd?: number;
  path?: string;
}

function readSinkConfig(): SinkConfig | null {
  const fdVar = process.env.FREEBUFF_LIFECYCLE_FD;
  if (fdVar !== undefined) {
    const n = Number(fdVar);
    if (Number.isInteger(n) && n >= 0) {
      return { kind: 'fd', fd: n };
    }
  }
  const socketVar = process.env.FREEBUFF_LIFECYCLE_SOCKET;
  if (socketVar !== undefined && socketVar.length > 0) {
    return { kind: 'socket', path: socketVar };
  }
  return null;
}

export function createEmitter(): Emitter {
  const sinkConfig = readSinkConfig();
  let sink: NDJSONSink | null = null;
  if (sinkConfig) {
    if (sinkConfig.kind === 'fd') {
      sink = createFDSink(sinkConfig.fd!);
    } else {
      sink = createSocketSink(sinkConfig.path!);
    }
  }

  const subscribers: LifecycleSubscriber[] = [];
  let seq = 0;
  const turnCompletedSeen = new Set<string>();

  const hasListeners = () => subscribers.length > 0 || sink !== null;

  return {
    turnCompletedSeen,

    emit(event) {
      if (!hasListeners()) return;

      // Dedup turn_completed per emitter instance so that two in-process
      // subscribers (or a subscriber plus a second immediate emit) do not
      // observe the same turn id twice. Production uses a single lazy
      // singleton, so this behaves like the single-set dedup the contract
      // wants.
      if (event.type === 'turn_completed') {
        const tid = event.turnId;
        if (tid !== undefined && turnCompletedSeen.has(tid)) {
          return;
        }
        turnCompletedSeen.add(tid);
      }

      seq += 1;
      const tsMs = performance.now();
      const full: LifecycleEvent = {
        seq,
        tsMs,
        ...event,
      };

      for (const sub of subscribers) {
        try {
          sub(full);
        } catch {
          // subscriber error is non-fatal
        }
      }

      if (sink) {
        try {
          sink.writeLine(JSON.stringify(full));
        } catch {
          // non-fatal
        }
      }
    },

    subscribe(sub) {
      subscribers.push(sub);
      return () => {
        const i = subscribers.indexOf(sub);
        if (i !== -1) subscribers.splice(i, 1);
      };
    },
  };
}

// -------- Singleton for wiring (lazy, to avoid import-time side effects) --------

let _emitter: Emitter | null = null;
export const emit = (event: LifecycleEventDraft) => {
  if (!_emitter) _emitter = createEmitter();
  _emitter.emit(event);
};
export const subscribe = (
  sub: LifecycleSubscriber,
): LifecycleUnsubscribe => {
  if (!_emitter) _emitter = createEmitter();
  return _emitter.subscribe(sub);
};
