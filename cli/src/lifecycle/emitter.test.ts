import { describe, expect, test } from 'bun:test'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openSync, closeSync, readFileSync, unlinkSync } from 'node:fs'
import { createServer, type Server, type Socket } from 'node:net'

import { createEmitter } from './emitter'
import type {
  LifecycleEventType,
  TurnBlockKind,
  TurnOutcome,
  LifecycleState,
} from './events'

describe('lifecycle emitter', () => {
  const clearSinkEnv = () => {
    delete process.env.FREEBUFF_LIFECYCLE_FD
    delete process.env.FREEBUFF_LIFECYCLE_SOCKET
    delete process.env.FREEBUFF_LIFECYCLE_PANE_ID
    delete process.env.FREEBUFF_LIFECYCLE_V2
  }

  const tempPath = () =>
    join(
      tmpdir(),
      `lifecycle-${Date.now()}-${Math.random().toString(36).slice(2)}.ndjson`,
    )

  // ---------- no-op path ----------

  describe('no-op path', () => {
    test('emit is no-op when no subscriber and no sink', () => {
      clearSinkEnv()
      const emitter = createEmitter()
      emitter.emit({ type: 'session_started', sessionId: 's1', cwd: '/tmp' })

      const seen: Array<{ seq: number; type: string }> = []
      const unsub = emitter.subscribe((event) => seen.push(event))
      emitter.emit({ type: 'session_ready', sessionId: 's1' })
      unsub()

      expect(seen).toHaveLength(1)
      expect(seen[0]).toMatchObject({ seq: 1, type: 'session_ready' })
      expect(seen[0]).toHaveProperty('sessionId', 's1')
      expect(typeof seen[0].seq).toBe('number')
    })
  })

  // ---------- subscription ----------

  describe('subscription', () => {
    test('subscribe calls listener and unsubscribe stops it', () => {
      clearSinkEnv()
      const emitter = createEmitter()
      const seen: string[] = []
      const unsub = emitter.subscribe((event) => seen.push(event.type))

      emitter.emit({ type: 'session_started', sessionId: 's1', cwd: '/tmp' })
      emitter.emit({ type: 'session_ready', sessionId: 's1' })
      expect(seen).toEqual(['session_started', 'session_ready'])

      unsub()
      emitter.emit({ type: 'session_ended', sessionId: 's1' })
      expect(seen).toEqual(['session_started', 'session_ready'])
    })

    test('multiple subscribers are all called', () => {
      clearSinkEnv()
      const emitter = createEmitter()
      const a: number[] = []
      const b: number[] = []
      emitter.subscribe((event) => a.push(event.seq))
      emitter.subscribe((event) => b.push(event.seq))

      emitter.emit({ type: 'state_changed', state: 'working' })
      emitter.emit({ type: 'state_changed', state: 'idle' })

      expect(a).toEqual([1, 2])
      expect(b).toEqual([1, 2])
    })
  })

  // ---------- sequence ordering ----------

  describe('sequence ordering', () => {
    test('sequence numbers are monotonic starting at 1', () => {
      clearSinkEnv()
      const emitter = createEmitter()
      const seqs: number[] = []
      emitter.subscribe((event) => seqs.push(event.seq))

      emitter.emit({ type: 'session_started', sessionId: 's1', cwd: '/tmp' })
      emitter.emit({ type: 'session_ready', sessionId: 's1' })
      emitter.emit({ type: 'state_changed', state: 'working' })
      emitter.emit({ type: 'state_changed', state: 'idle' })

      expect(seqs).toEqual([1, 2, 3, 4])
    })

    test('ts is a number and non-decreasing across emissions', () => {
      clearSinkEnv()
      const emitter = createEmitter()
      const ts: number[] = []
      emitter.subscribe((event) => ts.push(event.ts))

      emitter.emit({ type: 'session_started', sessionId: 's1', cwd: '/tmp' })
      emitter.emit({ type: 'session_ready', sessionId: 's1' })

      expect(typeof ts[0]).toBe('number')
      expect(typeof ts[1]).toBe('number')
      expect(ts[0]).toBeLessThanOrEqual(ts[1])
    })
  })

  // ---------- NDJSON serialization ----------

  describe('NDJSON serialization', () => {
    test('FD sink writes one JSON line per emitted event', () => {
      clearSinkEnv()
      const path = tempPath()
      const fd = openSync(path, 'w')

      process.env.FREEBUFF_LIFECYCLE_FD = String(fd)
      const emitter = createEmitter()

      emitter.emit({ type: 'session_started', sessionId: 's1', cwd: '/tmp' })
      emitter.emit({ type: 'session_ready', sessionId: 's1' })
      emitter.emit({ type: 'state_changed', state: 'working' })

      closeSync(fd)
      delete process.env.FREEBUFF_LIFECYCLE_FD

      const content = readFileSync(path, 'utf-8')
      unlinkSync(path)

      const lines = content.trim().split('\n').filter(Boolean)
      expect(lines).toHaveLength(3)

      const parsed = lines.map((line) => JSON.parse(line))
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
      )

      for (const line of parsed) {
        expect(line).toHaveProperty('seq')
        expect(line).toHaveProperty('ts')
        expect(line).toHaveProperty('type')
      }
      expect(parsed.map((e) => e.seq)).toEqual([1, 2, 3])
    })

    test('NDJSON line carries the typed payload fields', () => {
      clearSinkEnv()
      const path = tempPath()
      const fd = openSync(path, 'w')

      process.env.FREEBUFF_LIFECYCLE_FD = String(fd)
      const emitter = createEmitter()

      emitter.emit({ type: 'turn_completed', turnId: 't1', outcome: 'done' })

      closeSync(fd)
      delete process.env.FREEBUFF_LIFECYCLE_FD

      const parsed = JSON.parse(readFileSync(path, 'utf-8').trim())
      unlinkSync(path)

      expect(parsed).toMatchObject({
        type: 'turn_completed',
        turnId: 't1',
        outcome: 'done',
      })
      expect(parsed).toHaveProperty('seq', 1)
      expect(parsed).toHaveProperty('ts')
    })

    test('socket path env var is accepted without throwing (no server)', () => {
      clearSinkEnv()
      process.env.FREEBUFF_LIFECYCLE_SOCKET =
        '/tmp/nonexistent-lifecycle-socket-' + Date.now()
      process.env.FREEBUFF_LIFECYCLE_V2 = '0'
      const emitter = createEmitter()
      const seen: string[] = []
      emitter.subscribe((event) => seen.push(event.type))
      emitter.emit({ type: 'session_started', sessionId: 's1', cwd: '/tmp' })
      expect(seen).toEqual(['session_started'])
      emitter.close()
      delete process.env.FREEBUFF_LIFECYCLE_SOCKET
      delete process.env.FREEBUFF_LIFECYCLE_PANE_ID
    })

    test('socket sink delivers NDJSON to a listening unix socket', async () => {
      clearSinkEnv()
      const socketPath = join(
        tmpdir(),
        `lifecycle-socket-${Date.now()}-${Math.random()
          .toString(36)
          .slice(2)}.sock`,
      )
      const received: string[] = []

      const server: Server = createServer((socket) => {
        socket.on('data', (data) => received.push(data.toString()))
      })

      try {
        await new Promise<void>((resolve) => {
          server.listen(socketPath, () => resolve())
        })

        process.env.FREEBUFF_LIFECYCLE_SOCKET = socketPath
        process.env.FREEBUFF_LIFECYCLE_V2 = '0'
        const emitter = createEmitter()

        emitter.emit({
          type: 'session_started',
          sessionId: 's1',
          cwd: '/tmp',
        })
        emitter.emit({ type: 'session_ready', sessionId: 's1' })

        // Give the async socket connect + buffered flush time to land.
        await new Promise((resolve) => setTimeout(resolve, 100))

        const lines = received.join('').split('\n').filter(Boolean)
        expect(lines.length).toBeGreaterThanOrEqual(3)
        const parsed = lines.map((line) => JSON.parse(line.trim()))
        expect(parsed[0].type).toBe('lifecycle_hello')
        expect(parsed.slice(1)).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              type: 'session_started',
              sessionId: 's1',
              cwd: '/tmp',
            }),
            expect.objectContaining({ type: 'session_ready', sessionId: 's1' }),
          ]),
        )
      } finally {
        server.close()
        try {
          unlinkSync(socketPath)
        } catch {}
        delete process.env.FREEBUFF_LIFECYCLE_SOCKET
        delete process.env.FREEBUFF_LIFECYCLE_PANE_ID
      }
    }, 5000)
  })

  // ---------- socket transport ----------

  describe('socket transport', () => {
    const serve = async () => {
      const socketPath = join(
        tmpdir(),
        `lifecycle-transport-${Date.now()}-${Math.random().toString(36).slice(2)}.sock`,
      )
      const chunks: string[] = []
      let ended: () => void = () => {}
      const endedPromise = new Promise<void>((resolve) => {
        ended = resolve
      })
      const server: Server = createServer((socket) => {
        socket.on('data', (data) => chunks.push(data.toString()))
        socket.on('end', () => ended())
      })
      await new Promise<void>((resolve) =>
        server.listen(socketPath, () => resolve()),
      )
      const lines = () =>
        chunks
          .join('')
          .split('\n')
          .filter(Boolean)
          .map((l) => JSON.parse(l))
      const cleanup = () => {
        server.close()
        try {
          unlinkSync(socketPath)
        } catch {}
        clearSinkEnv()
      }
      return { socketPath, lines, endedPromise, cleanup }
    }

    test('hello is the exact first line, events follow in seq order', async () => {
      clearSinkEnv()
      const { socketPath, lines, cleanup } = await serve()
      try {
        process.env.FREEBUFF_LIFECYCLE_SOCKET = socketPath
        process.env.FREEBUFF_LIFECYCLE_V2 = '0'
        process.env.FREEBUFF_LIFECYCLE_PANE_ID = 'pane-42'
        const emitter = createEmitter()
        // Emitted before connect completes: buffered, delivered in order.
        emitter.emit({ type: 'session_started', sessionId: 's1', cwd: '/tmp' })
        emitter.emit({ type: 'session_ready', sessionId: 's1' })
        emitter.emit({ type: 'state_changed', state: 'idle' })
        await new Promise((resolve) => setTimeout(resolve, 100))
        const parsed = lines()
        expect(parsed[0]).toEqual({
          type: 'lifecycle_hello',
          version: 1,
          context: { paneId: 'pane-42' },
          pid: process.pid,
          cwd: process.cwd(),
        })
        expect(parsed.slice(1).map((e) => e.seq)).toEqual([1, 2, 3])
        expect(parsed.slice(1).map((e) => e.type)).toEqual([
          'session_started',
          'session_ready',
          'state_changed',
        ])
        emitter.close()
      } finally {
        cleanup()
      }
    }, 5000)

    test('paneId is omitted from context when unset', async () => {
      clearSinkEnv()
      const { socketPath, lines, cleanup } = await serve()
      try {
        process.env.FREEBUFF_LIFECYCLE_SOCKET = socketPath
        process.env.FREEBUFF_LIFECYCLE_V2 = '0'
        const emitter = createEmitter()
        emitter.emit({ type: 'session_ready', sessionId: 's1' })
        await new Promise((resolve) => setTimeout(resolve, 100))
        const parsed = lines()
        expect(parsed[0].type).toBe('lifecycle_hello')
        expect(parsed[0].context).toEqual({})
        expect(parsed[0].context).not.toHaveProperty('paneId')
        emitter.close()
      } finally {
        cleanup()
      }
    }, 5000)

    test('session_ended is flushed before the socket ends', async () => {
      clearSinkEnv()
      const { socketPath, lines, endedPromise, cleanup } = await serve()
      try {
        process.env.FREEBUFF_LIFECYCLE_SOCKET = socketPath
        process.env.FREEBUFF_LIFECYCLE_V2 = '0'
        const emitter = createEmitter()
        emitter.emit({ type: 'session_started', sessionId: 's1', cwd: '/tmp' })
        await new Promise((resolve) => setTimeout(resolve, 50))
        emitter.emit({
          type: 'session_ended',
          sessionId: 's1',
          reason: 'user_exit',
        })
        await Promise.race([
          endedPromise,
          new Promise((_, reject) =>
            setTimeout(() => reject(new Error('socket did not end')), 2000),
          ),
        ])
        const parsed = lines()
        expect(parsed[parsed.length - 1]).toMatchObject({
          type: 'session_ended',
          sessionId: 's1',
          reason: 'user_exit',
        })
      } finally {
        cleanup()
      }
    }, 5000)

    test('reconnects for events after session_ended', async () => {
      clearSinkEnv()
      const socketPath = join(
        tmpdir(),
        `lifecycle-reconnect-${Date.now()}-${Math.random().toString(36).slice(2)}.sock`,
      )
      const connections: string[][] = []
      const sockets = new Set<Socket>()
      const server: Server = createServer((socket) => {
        const chunks: string[] = []
        connections.push(chunks)
        sockets.add(socket)
        socket.on('close', () => sockets.delete(socket))
        socket.on('data', (data) => chunks.push(data.toString()))
      })
      await new Promise<void>((resolve) =>
        server.listen(socketPath, () => resolve()),
      )
      let emitter: ReturnType<typeof createEmitter> | null = null
      const lines = (index: number) =>
        connections[index]
          .join('')
          .split('\n')
          .filter(Boolean)
          .map((line) => JSON.parse(line))
      try {
        process.env.FREEBUFF_LIFECYCLE_SOCKET = socketPath
        process.env.FREEBUFF_LIFECYCLE_V2 = '0'
        emitter = createEmitter()
        emitter.emit({ type: 'session_started', sessionId: 's1', cwd: '/tmp' })
        await new Promise((resolve) => setTimeout(resolve, 50))
        emitter.emit({
          type: 'session_ended',
          sessionId: 's1',
          reason: 'user_exit',
        })
        // A chat reset emits the next session immediately after session_ended.
        emitter.emit({ type: 'session_started', sessionId: 's2', cwd: '/tmp' })
        emitter.emit({ type: 'session_ready', sessionId: 's2' })
        await new Promise((resolve) => setTimeout(resolve, 250))
        expect(connections).toHaveLength(2)
        expect(lines(0)[0].type).toBe('lifecycle_hello')
        expect(
          lines(0)
            .slice(1)
            .map((e) => e.type),
        ).toEqual(['session_started', 'session_ended'])
        expect(lines(1)[0].type).toBe('lifecycle_hello')
        expect(lines(1).slice(1)).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              type: 'session_started',
              sessionId: 's2',
            }),
            expect.objectContaining({ type: 'session_ready', sessionId: 's2' }),
          ]),
        )
      } finally {
        emitter?.close()
        for (const socket of sockets) socket.destroy()
        await new Promise<void>((resolve) => server.close(() => resolve()))
        try {
          unlinkSync(socketPath)
        } catch {}
        clearSinkEnv()
      }
    }, 5000)

    test('reconnects after a failed connect once the consumer is listening', async () => {
      clearSinkEnv()
      const socketPath = join(
        tmpdir(),
        `lifecycle-retry-${Date.now()}-${Math.random().toString(36).slice(2)}.sock`,
      )
      let emitter: ReturnType<typeof createEmitter> | null = null
      let server: Server | null = null
      try {
        process.env.FREEBUFF_LIFECYCLE_SOCKET = socketPath
        process.env.FREEBUFF_LIFECYCLE_V2 = '0'
        emitter = createEmitter()
        emitter.emit({ type: 'session_started', sessionId: 's1', cwd: '/tmp' })
        await new Promise((resolve) => setTimeout(resolve, 50))

        const chunks: string[] = []
        const sockets = new Set<Socket>()
        server = createServer((socket) => {
          sockets.add(socket)
          socket.on('close', () => sockets.delete(socket))
          socket.on('data', (data) => chunks.push(data.toString()))
        })
        await new Promise<void>((resolve) =>
          server!.listen(socketPath, () => resolve()),
        )

        emitter.emit({ type: 'state_changed', state: 'working' })
        await new Promise((resolve) => setTimeout(resolve, 300))
        const parsed = chunks
          .join('')
          .split('\n')
          .filter(Boolean)
          .map((line) => JSON.parse(line))
        expect(parsed[0].type).toBe('lifecycle_hello')
        expect(parsed.slice(1)).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              type: 'state_changed',
              state: 'working',
            }),
          ]),
        )
        for (const socket of sockets) socket.destroy()
      } finally {
        emitter?.close()
        if (server) {
          await new Promise<void>((resolve) => server!.close(() => resolve()))
        }
        try {
          unlinkSync(socketPath)
        } catch {}
        clearSinkEnv()
      }
    }, 5000)

    test('dead socket never throws and later emits stay safe', async () => {
      clearSinkEnv()
      process.env.FREEBUFF_LIFECYCLE_SOCKET =
        '/tmp/nonexistent-lifecycle-socket-' + Date.now()
      process.env.FREEBUFF_LIFECYCLE_V2 = '0'
      const emitter = createEmitter()
      expect(() =>
        emitter.emit({ type: 'session_started', sessionId: 's1', cwd: '/tmp' }),
      ).not.toThrow()
      await new Promise((resolve) => setTimeout(resolve, 50))
      expect(() => {
        emitter.emit({ type: 'session_ready', sessionId: 's1' })
        emitter.emit({ type: 'session_ended', sessionId: 's1' })
        emitter.close()
      }).not.toThrow()
      clearSinkEnv()
    }, 5000)

    test('socket leaves the legacy v1 emitter sink off by default and with V2=1', async () => {
      for (const v2 of [undefined, '1'] as const) {
        clearSinkEnv()
        const { socketPath, lines, cleanup } = await serve()
        try {
          process.env.FREEBUFF_LIFECYCLE_SOCKET = socketPath
          if (v2 !== undefined) process.env.FREEBUFF_LIFECYCLE_V2 = v2
          const emitter = createEmitter()
          emitter.emit({
            type: 'session_started',
            sessionId: 's1',
            cwd: '/tmp',
          })
          await new Promise((resolve) => setTimeout(resolve, 100))
          expect(lines()).toEqual([])
          emitter.close()
        } finally {
          cleanup()
        }
      }
    }, 10000)

    test('no env means no socket and strict no-op', () => {
      clearSinkEnv()
      const emitter = createEmitter()
      emitter.emit({ type: 'session_started', sessionId: 's1', cwd: '/tmp' })
      const seen: number[] = []
      emitter.subscribe((event) => seen.push(event.seq))
      emitter.emit({ type: 'session_ready', sessionId: 's1' })
      // Seq starts at 1 for the first observed event: the earlier emit
      // allocated nothing.
      expect(seen).toEqual([1])
      emitter.close()
    })
  })

  // ---------- duplicate suppression ----------

  describe('duplicate suppression', () => {
    test('turn_completed is emitted at most once per turnId', () => {
      clearSinkEnv()
      const emitter = createEmitter()
      const seen: Array<{ turnId: string; outcome: string }> = []
      emitter.subscribe((event) => {
        if (event.type === 'turn_completed') seen.push(event)
      })

      emitter.emit({ type: 'turn_completed', turnId: 't1', outcome: 'done' })
      emitter.emit({ type: 'turn_completed', turnId: 't1', outcome: 'done' })
      emitter.emit({ type: 'turn_completed', turnId: 't1', outcome: 'error' })
      emitter.emit({ type: 'turn_completed', turnId: 't2', outcome: 'done' })

      expect(seen).toHaveLength(2)
      expect(seen).toEqual([
        expect.objectContaining({ turnId: 't1', outcome: 'done' }),
        expect.objectContaining({ turnId: 't2', outcome: 'done' }),
      ])
    })

    test('turn_completed dedup preserves the first outcome', () => {
      clearSinkEnv()
      const emitter = createEmitter()
      const outcomes: string[] = []
      emitter.subscribe((event) => {
        if (event.type === 'turn_completed') outcomes.push(event.outcome)
      })

      emitter.emit({ type: 'turn_completed', turnId: 't1', outcome: 'done' })
      emitter.emit({ type: 'turn_completed', turnId: 't1', outcome: 'error' })
      emitter.emit({
        type: 'turn_completed',
        turnId: 't1',
        outcome: 'cancelled',
      })

      expect(outcomes).toEqual(['done'])
    })

    test('turn_completed for different turnIds are both emitted', () => {
      clearSinkEnv()
      const emitter = createEmitter()
      const seen: string[] = []
      emitter.subscribe((event) => {
        if (event.type === 'turn_completed') seen.push(event.turnId)
      })

      emitter.emit({ type: 'turn_completed', turnId: 'a', outcome: 'done' })
      emitter.emit({ type: 'turn_completed', turnId: 'b', outcome: 'error' })
      emitter.emit({
        type: 'turn_completed',
        turnId: 'a',
        outcome: 'cancelled',
      })

      expect(seen).toEqual(['a', 'b'])
    })

    test('non-turn events are not deduplicated', () => {
      clearSinkEnv()
      const emitter = createEmitter()
      const seen: string[] = []
      emitter.subscribe((event) => {
        if (event.type === 'state_changed') seen.push(event.state)
      })

      emitter.emit({ type: 'state_changed', state: 'working' })
      emitter.emit({ type: 'state_changed', state: 'working' })
      emitter.emit({ type: 'state_changed', state: 'idle' })

      expect(seen).toEqual(['working', 'working', 'idle'])
    })
  })

  // ---------- event contract ----------

  describe('event contract', () => {
    test('all lifecycle event types are accepted', () => {
      clearSinkEnv()
      const emitter = createEmitter()
      const seen: string[] = []
      emitter.subscribe((event) => seen.push(event.type))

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
      ]
      const drafts = [
        { type: 'session_started', sessionId: 's1', cwd: '/tmp' },
        { type: 'session_ready', sessionId: 's1' },
        { type: 'session_ended', sessionId: 's1' },
        { type: 'prompt_accepted', turnId: 't1' },
        { type: 'turn_started', turnId: 't1' },
        { type: 'turn_blocked', turnId: 't1', kind: 'question' },
        { type: 'turn_resumed', turnId: 't1' },
        { type: 'turn_completed', turnId: 't1', outcome: 'done' },
        { type: 'state_changed', state: 'idle' },
      ] as const
      for (const draft of drafts) {
        emitter.emit(draft)
      }
      expect(seen).toEqual(types)
    })

    test('turn_blocked accepts kind question/permission/auth', () => {
      clearSinkEnv()
      const emitter = createEmitter()
      const kinds: TurnBlockKind[] = []
      emitter.subscribe((event) => {
        if (event.type === 'turn_blocked') kinds.push(event.kind)
      })

      emitter.emit({ type: 'turn_blocked', turnId: 't1', kind: 'question' })
      emitter.emit({ type: 'turn_blocked', turnId: 't2', kind: 'permission' })
      emitter.emit({ type: 'turn_blocked', turnId: 't3', kind: 'auth' })

      expect(kinds).toEqual(['question', 'permission', 'auth'])
    })

    test('turn_completed accepts outcome done/error/cancelled', () => {
      clearSinkEnv()
      const emitter = createEmitter()
      const outcomes: TurnOutcome[] = []
      emitter.subscribe((event) => {
        if (event.type === 'turn_completed') outcomes.push(event.outcome)
      })

      emitter.emit({ type: 'turn_completed', turnId: 't1', outcome: 'done' })
      emitter.emit({ type: 'turn_completed', turnId: 't2', outcome: 'error' })
      emitter.emit({
        type: 'turn_completed',
        turnId: 't3',
        outcome: 'cancelled',
      })

      expect(outcomes).toEqual(['done', 'error', 'cancelled'])
    })

    test('state_changed accepts idle/working/blocked', () => {
      clearSinkEnv()
      const emitter = createEmitter()
      const states: LifecycleState[] = []
      emitter.subscribe((event) => {
        if (event.type === 'state_changed') states.push(event.state)
      })

      emitter.emit({ type: 'state_changed', state: 'idle' })
      emitter.emit({ type: 'state_changed', state: 'working' })
      emitter.emit({ type: 'state_changed', state: 'blocked' })

      expect(states).toEqual(['idle', 'working', 'blocked'])
    })

    test('session_ended accepts optional reason', () => {
      clearSinkEnv()
      const emitter = createEmitter()
      const reasons: Array<string | undefined> = []
      emitter.subscribe((event) => {
        if (event.type === 'session_ended') reasons.push(event.reason)
      })

      emitter.emit({ type: 'session_ended', sessionId: 's1' })
      emitter.emit({
        type: 'session_ended',
        sessionId: 's1',
        reason: 'user-exit',
      })

      expect(reasons).toEqual([undefined, 'user-exit'])
    })

    test('session_started carries sessionId and cwd', () => {
      clearSinkEnv()
      const emitter = createEmitter()
      const seen: Array<{
        seq: number
        ts: number
        type: string
        sessionId: string
        cwd: string
      }> = []
      emitter.subscribe((event) => {
        if (event.type === 'session_started') seen.push(event)
      })

      emitter.emit({ type: 'session_started', sessionId: 'abc', cwd: '/tmp/x' })

      expect(seen).toEqual([
        {
          seq: 1,
          ts: expect.any(Number),
          type: 'session_started',
          sessionId: 'abc',
          cwd: '/tmp/x',
        },
      ])
    })
  })
})
