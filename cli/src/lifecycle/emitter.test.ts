import { describe, expect, test } from 'bun:test';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openSync, closeSync, readFileSync, unlinkSync } from 'node:fs';
import { createServer, type Server } from 'node:net';

import {
  createEmitter,
  type LifecycleEventType,
  type LifecycleTurnKind,
  type LifecycleOutcome,
  type LifecycleState,
} from './emitter';

describe('lifecycle emitter', () => {
  const clearSinkEnv = () => {
    delete process.env.FREEBUFF_LIFECYCLE_FD;
    delete process.env.FREEBUFF_LIFECYCLE_SOCKET;
  };

  const tempPath = () =>
    join(
      tmpdir(),
      `lifecycle-${Date.now()}-${Math.random().toString(36).slice(2)}.ndjson`,
    );

  // ---------- no-op path ----------

  describe('no-op path', () => {
    test('emit is no-op when no subscriber and no sink', () => {
      clearSinkEnv();
      const emitter = createEmitter();
      emitter.emit({ type: 'session_started', sessionId: 's1', cwd: '/tmp' });

      const seen: Array<{ seq: number; type: string }> = [];
      const unsub = emitter.subscribe((event) => seen.push(event));
      emitter.emit({ type: 'session_ready', sessionId: 's1' });
      emitter.emit({ type: 'session_ready', sessionId: 's1' });
      unsub();

      expect(seen).toHaveLength(1);
      expect(seen[0]).toMatchObject({ seq: 1, type: 'session_ready' });
      expect(seen[0]).toHaveProperty('sessionId', 's1');
      expect(typeof seen[0].seq).toBe('number');
    });
  });

  // ---------- subscription ----------

  describe('subscription', () => {
    test('subscribe calls listener and unsubscribe stops it', () => {
      clearSinkEnv();
      const emitter = createEmitter();
      const seen: string[] = [];
      const unsub = emitter.subscribe((event) => seen.push(event.type));

      emitter.emit({ type: 'session_started', sessionId: 's1', cwd: '/tmp' });
      emitter.emit({ type: 'session_ready', sessionId: 's1' });
      expect(seen).toEqual(['session_started', 'session_ready']);

      unsub();
      emitter.emit({ type: 'session_ended', sessionId: 's1' });
      expect(seen).toEqual(['session_started', 'session_ready']);
    });

    test('multiple subscribers are all called', () => {
      clearSinkEnv();
      const emitter = createEmitter();
      const a: number[] = [];
      const b: number[] = [];
      emitter.subscribe((event) => a.push(event.seq));
      emitter.subscribe((event) => b.push(event.seq));

      emitter.emit({ type: 'state_changed', state: 'working' });
      emitter.emit({ type: 'state_changed', state: 'idle' });

      expect(a).toEqual([1, 2]);
      expect(b).toEqual([1, 2]);
    });
  });

  // ---------- sequence ordering ----------

  describe('sequence ordering', () => {
    test('sequence numbers are monotonic starting at 1', () => {
      clearSinkEnv();
      const emitter = createEmitter();
      const seqs: number[] = [];
      emitter.subscribe((event) => seqs.push(event.seq));

      emitter.emit({ type: 'session_started', sessionId: 's1', cwd: '/tmp' });
      emitter.emit({ type: 'session_ready', sessionId: 's1' });
      emitter.emit({ type: 'state_changed', state: 'working' });
      emitter.emit({ type: 'state_changed', state: 'idle' });

      expect(seqs).toEqual([1, 2, 3, 4]);
    });

    test('tsMs is a number and non-decreasing across emissions', () => {
      clearSinkEnv();
      const emitter = createEmitter();
      const ts: number[] = [];
      emitter.subscribe((event) => ts.push(event.tsMs));

      emitter.emit({ type: 'session_started', sessionId: 's1', cwd: '/tmp' });
      emitter.emit({ type: 'session_ready', sessionId: 's1' });

      expect(typeof ts[0]).toBe('number');
      expect(typeof ts[1]).toBe('number');
      expect(ts[0]).toBeLessThanOrEqual(ts[1]);
    });
  });

  // ---------- NDJSON serialization ----------

  describe('NDJSON serialization', () => {
    test('FD sink writes one JSON line per emitted event', () => {
      clearSinkEnv();
      const path = tempPath();
      const fd = openSync(path, 'w');

      process.env.FREEBUFF_LIFECYCLE_FD = String(fd);
      const emitter = createEmitter();

      emitter.emit({ type: 'session_started', sessionId: 's1', cwd: '/tmp' });
      emitter.emit({ type: 'session_ready', sessionId: 's1' });
      emitter.emit({ type: 'state_changed', state: 'working' });

      closeSync(fd);
      delete process.env.FREEBUFF_LIFECYCLE_FD;

      const content = readFileSync(path, 'utf-8');
      unlinkSync(path);

      const lines = content.trim().split('\n').filter(Boolean);
      expect(lines).toHaveLength(3);

      const parsed = lines.map((line) => JSON.parse(line));
      expect(parsed).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            type: 'session_started',
            sessionId: 's1',
            cwd: '/tmp',
          }),
          expect.objectContaining({ type: 'session_ready', sessionId: 's1' }),
          expect.objectContaining({ type: 'state_changed', state: 'working' }),
        ]),
      );

      for (const line of parsed) {
        expect(line).toHaveProperty('seq');
        expect(line).toHaveProperty('tsMs');
        expect(line).toHaveProperty('type');
      }
      expect(parsed.map((e) => e.seq)).toEqual([1, 2, 3]);
    });

    test('NDJSON line carries the typed payload fields', () => {
      clearSinkEnv();
      const path = tempPath();
      const fd = openSync(path, 'w');

      process.env.FREEBUFF_LIFECYCLE_FD = String(fd);
      const emitter = createEmitter();

      emitter.emit({ type: 'turn_completed', turnId: 't1', outcome: 'done' });

      closeSync(fd);
      delete process.env.FREEBUFF_LIFECYCLE_FD;

      const parsed = JSON.parse(readFileSync(path, 'utf-8').trim());
      unlinkSync(path);

      expect(parsed).toMatchObject({
        type: 'turn_completed',
        turnId: 't1',
        outcome: 'done',
      });
      expect(parsed).toHaveProperty('seq', 1);
      expect(parsed).toHaveProperty('tsMs');
    });

    test('socket path env var is accepted without throwing (no server)', () => {
      clearSinkEnv();
      process.env.FREEBUFF_LIFECYCLE_SOCKET =
        '/tmp/nonexistent-lifecycle-socket-' + Date.now();
      const emitter = createEmitter();
      const seen: string[] = [];
      emitter.subscribe((event) => seen.push(event.type));
      emitter.emit({ type: 'session_started', sessionId: 's1', cwd: '/tmp' });
      expect(seen).toEqual(['session_started']);
      delete process.env.FREEBUFF_LIFECYCLE_SOCKET;
    });

    test('socket sink delivers NDJSON to a listening unix socket', async () => {
      clearSinkEnv();
      const socketPath = join(
        tmpdir(),
        `lifecycle-socket-${Date.now()}-${Math.random()
          .toString(36)
          .slice(2)}.sock`,
      );
      const received: string[] = [];

      const server: Server = createServer((socket) => {
        socket.on('data', (data) => received.push(data.toString()));
      });

      try {
        await new Promise<void>((resolve) => {
          server.listen(socketPath, () => resolve());
        });

        process.env.FREEBUFF_LIFECYCLE_SOCKET = socketPath;
        const emitter = createEmitter();

        emitter.emit({
          type: 'session_started',
          sessionId: 's1',
          cwd: '/tmp',
        });
        emitter.emit({ type: 'session_ready', sessionId: 's1' });

        // Give the async socket connect + buffered flush time to land.
        await new Promise((resolve) => setTimeout(resolve, 100));

        expect(received.length).toBeGreaterThanOrEqual(2);
        const parsed = received.map((line) => JSON.parse(line.trim()));
        expect(parsed).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              type: 'session_started',
              sessionId: 's1',
              cwd: '/tmp',
            }),
            expect.objectContaining({ type: 'session_ready', sessionId: 's1' }),
          ]),
        );
      } finally {
        server.close();
        unlinkSync(socketPath);
        delete process.env.FREEBUFF_LIFECYCLE_SOCKET;
      }
    }, 5000);
  });

  // ---------- duplicate suppression ----------

  describe('duplicate suppression', () => {
    test('turn_completed is emitted at most once per turnId', () => {
      clearSinkEnv();
      const emitter = createEmitter();
      const seen: Array<{ turnId: string; outcome: string }> = [];
      emitter.subscribe((event) => seen.push(event));

      emitter.emit({ type: 'turn_completed', turnId: 't1', outcome: 'done' });
      emitter.emit({ type: 'turn_completed', turnId: 't1', outcome: 'done' });
      emitter.emit({ type: 'turn_completed', turnId: 't1', outcome: 'error' });
      emitter.emit({ type: 'turn_completed', turnId: 't2', outcome: 'done' });

      // The duplicate suppression targets only turn_completed. All other event
      // types remain emitted. The subscriber therefore sees the expected two
      // turn_completed events plus no other events.
      expect(seen).toHaveLength(2);
      expect(seen).toEqual([
        { turnId: 't1', outcome: 'done' },
        { turnId: 't2', outcome: 'done' },
      ]);
    });

    test('turn_completed dedup preserves the first outcome', () => {
      clearSinkEnv();
      const emitter = createEmitter();
      const outcomes: string[] = [];
      emitter.subscribe((event) => outcomes.push(event.outcome));

      emitter.emit({ type: 'turn_completed', turnId: 't1', outcome: 'done' });
      emitter.emit({ type: 'turn_completed', turnId: 't1', outcome: 'error' });
      emitter.emit({ type: 'turn_completed', turnId: 't1', outcome: 'cancelled' });

      expect(outcomes).toEqual(['done']);
    });

    test('turn_completed for different turnIds are both emitted', () => {
      clearSinkEnv();
      const emitter = createEmitter();
      const seen: string[] = [];
      emitter.subscribe((event) => seen.push(event.turnId));

      emitter.emit({ type: 'turn_completed', turnId: 'a', outcome: 'done' });
      emitter.emit({ type: 'turn_completed', turnId: 'b', outcome: 'error' });
      emitter.emit({ type: 'turn_completed', turnId: 'a', outcome: 'cancelled' });

      expect(seen).toEqual(['a', 'b']);
    });

    test('non-turn events are not deduplicated', () => {
      clearSinkEnv();
      const emitter = createEmitter();
      const seen: string[] = [];
      emitter.subscribe((event) => seen.push(event.state));

      emitter.emit({ type: 'state_changed', state: 'working' });
      emitter.emit({ type: 'state_changed', state: 'working' });
      emitter.emit({ type: 'state_changed', state: 'idle' });

      expect(seen).toEqual(['working', 'working', 'idle']);
    });
  });

  // ---------- event contract ----------

  describe('event contract', () => {
    test('all lifecycle event types are accepted', () => {
      clearSinkEnv();
      const emitter = createEmitter();
      const seen: string[] = [];
      emitter.subscribe((event) => seen.push(event.type));

      const types: LifecycleEventType[] = [
        'session_started',
        'session_ready',
        'session_ended',
        'prompt_accepted',
        'turn_started',
        'turn_blocked',
        'turn_resumed',
        'turn_completed',
        'state_changed',
      ];
      for (const type of types) {
        emitter.emit({ type });
      }
      expect(seen).toEqual(types);
    });

    test('turn_blocked accepts kind question/permission/auth', () => {
      clearSinkEnv();
      const emitter = createEmitter();
      const kinds: LifecycleTurnKind[] = [];
      emitter.subscribe((event) => kinds.push(event.kind!));

      emitter.emit({ type: 'turn_blocked', turnId: 't1', kind: 'question' });
      emitter.emit({ type: 'turn_blocked', turnId: 't2', kind: 'permission' });
      emitter.emit({ type: 'turn_blocked', turnId: 't3', kind: 'auth' });

      expect(kinds).toEqual(['question', 'permission', 'auth']);
    });

    test('turn_completed accepts outcome done/error/cancelled', () => {
      clearSinkEnv();
      const emitter = createEmitter();
      const outcomes: LifecycleOutcome[] = [];
      emitter.subscribe((event) => outcomes.push(event.outcome!));

      emitter.emit({ type: 'turn_completed', turnId: 't1', outcome: 'done' });
      emitter.emit({ type: 'turn_completed', turnId: 't2', outcome: 'error' });
      emitter.emit({ type: 'turn_completed', turnId: 't3', outcome: 'cancelled' });

      expect(outcomes).toEqual(['done', 'error', 'cancelled']);
    });

    test('state_changed accepts idle/working/blocked', () => {
      clearSinkEnv();
      const emitter = createEmitter();
      const states: LifecycleState[] = [];
      emitter.subscribe((event) => states.push(event.state!));

      emitter.emit({ type: 'state_changed', state: 'idle' });
      emitter.emit({ type: 'state_changed', state: 'working' });
      emitter.emit({ type: 'state_changed', state: 'blocked' });

      expect(states).toEqual(['idle', 'working', 'blocked']);
    });

    test('session_ended accepts optional reason', () => {
      clearSinkEnv();
      const emitter = createEmitter();
      const reasons: string | undefined[] = [];
      emitter.subscribe((event) => reasons.push(event.reason));

      emitter.emit({ type: 'session_ended', sessionId: 's1' });
      emitter.emit({ type: 'session_ended', sessionId: 's1', reason: 'user-exit' });

      expect(reasons).toEqual([undefined, 'user-exit']);
    });

    test('session_started carries sessionId and cwd', () => {
      clearSinkEnv();
      const emitter = createEmitter();
      const seen: Array<{
        seq: number;
        tsMs: number;
        type: string;
        sessionId: string;
        cwd: string;
      }> = [];
      emitter.subscribe((event) => seen.push(event));

      emitter.emit({ type: 'session_started', sessionId: 'abc', cwd: '/tmp/x' });

      expect(seen).toEqual([
        {
          seq: 1,
          tsMs: expect.any(Number),
          type: 'session_started',
          sessionId: 'abc',
          cwd: '/tmp/x',
        },
      ]);
    });
  });
});
