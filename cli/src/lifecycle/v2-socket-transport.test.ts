import { beforeEach, describe, expect, test } from 'bun:test'

import {
  createLifecycleV2SocketTransport,
  type TransportSocket,
} from './v2-socket-transport'
import {
  endLifecycleV2Session,
  publishLifecycleV2,
  resetLifecycleV2SessionForTests,
  startLifecycleV2Session,
} from './v2-session'
import { resetTurnEventTrackingForTests } from './turn-events'

const baseTs = 1_766_400_000_000

function clock(): () => number {
  let tick = 0
  return () => baseTs + tick++ * 100
}

class FakeSocket implements TransportSocket {
  listeners = new Map<string, Array<(...args: unknown[]) => void>>()
  written: string[] = []
  ended = false
  destroyed = false

  on(event: string, listener: (...args: unknown[]) => void) {
    const list = this.listeners.get(event) ?? []
    list.push(listener)
    this.listeners.set(event, list)
    return this
  }

  write(data: string) {
    this.written.push(data)
    return true
  }

  end() {
    this.ended = true
    return this
  }

  destroy() {
    this.destroyed = true
    return this
  }

  emit(event: string) {
    for (const listener of this.listeners.get(event) ?? []) listener()
  }

  parsed(): Array<Record<string, unknown>> {
    return this.written.map(
      (line) => JSON.parse(line) as Record<string, unknown>,
    )
  }
}

beforeEach(() => {
  resetTurnEventTrackingForTests()
  resetLifecycleV2SessionForTests()
})

describe('opt-in v2 socket transport', () => {
  test('connect sends hello, snapshot, then events; reconnect snapshots again', async () => {
    startLifecycleV2Session('s-1', { now: clock() })
    publishLifecycleV2({ type: 'session_started', cwd: '/repo' })
    publishLifecycleV2({ type: 'session_ready' })

    const sockets: FakeSocket[] = []
    const transport = createLifecycleV2SocketTransport({
      socketPath: '/tmp/fake-v2.sock',
      retryDelayMs: 1,
      hello: () => ({
        type: 'lifecycle_hello',
        version: 1,
        supported_versions: [1, 2],
      }),
      createSocket: () => {
        const socket = new FakeSocket()
        sockets.push(socket)
        return socket
      },
    })
    transport.connect('s-1')
    expect(sockets.length).toBe(1)
    const first = sockets[0]!
    // Hello and snapshot are sent synchronously at connect(), before the
    // socket connect callback.
    const preConnect = first.parsed()
    expect(preConnect[0]?.type).toBe('lifecycle_hello')
    expect(preConnect[1]?.type).toBe('lifecycle_snapshot')
    first.emit('connect')
    const firstLines = first.parsed()
    expect(firstLines[0]).toEqual({
      type: 'lifecycle_hello',
      version: 1,
      supported_versions: [1, 2],
    })
    expect(firstLines[1]?.type).toBe('lifecycle_snapshot')
    const firstSnapshotSeq = firstLines[1]!.seq as number

    publishLifecycleV2({ type: 'prompt_accepted', turnId: 'turn-1' })
    const afterEvent = first.parsed()
    expect(afterEvent.length).toBe(4)
    expect(afterEvent[2]?.type).toBe('prompt_accepted')
    expect(afterEvent[2]?.seq).toBe(firstSnapshotSeq + 1)
    expect(afterEvent[3]?.type).toBe('state_changed')

    // Drop the connection: the old listener is detached and a reconnect is
    // scheduled. The new connection gets hello + a fresh snapshot.
    first.emit('close')
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(sockets.length).toBe(2)
    const second = sockets[1]!
    second.emit('connect')
    const secondLines = second.parsed()
    expect(secondLines[0]).toEqual({
      type: 'lifecycle_hello',
      version: 1,
      supported_versions: [1, 2],
    })
    expect(secondLines[1]?.type).toBe('lifecycle_snapshot')
    // prompt_accepted also emitted its state_changed (working) line.
    expect(secondLines[1]?.seq).toBe(firstSnapshotSeq + 2)
    expect(secondLines.some((line) => line.type === 'session_started')).toBe(
      false,
    )

    publishLifecycleV2({ type: 'turn_started', turnId: 'turn-1' })
    const afterReconnect = second.parsed()
    expect(afterReconnect.length).toBe(3)
    expect(afterReconnect[2]?.type).toBe('turn_started')
    expect(afterReconnect[2]?.seq).toBe((secondLines[1]!.seq as number) + 1)

    transport.close()
    expect(second.ended).toBe(true)
    const written = second.written.length
    publishLifecycleV2({
      type: 'turn_completed',
      turnId: 'turn-1',
      outcome: 'done',
    })
    expect(second.written.length).toBe(written)
  })

  test('events emitted right after connect follow the snapshot without a connect callback', () => {
    startLifecycleV2Session('s-1', { now: clock() })
    publishLifecycleV2({ type: 'session_started', cwd: '/repo' })
    const sockets: FakeSocket[] = []
    const transport = createLifecycleV2SocketTransport({
      socketPath: '/tmp/fake-v2.sock',
      retryDelayMs: 1,
      hello: () => ({
        type: 'lifecycle_hello',
        version: 1,
        supported_versions: [1, 2],
      }),
      createSocket: () => {
        const socket = new FakeSocket()
        sockets.push(socket)
        return socket
      },
    })
    transport.connect('s-1')
    // No socket emit('connect'): the transport must already be subscribed.
    publishLifecycleV2({ type: 'session_ready' })
    publishLifecycleV2({ type: 'released_session' })

    const socket = sockets[0]!
    const lines = socket.parsed()
    expect(lines.map((line) => line.type)).toEqual([
      'lifecycle_hello',
      'lifecycle_snapshot',
      'session_ready',
      'state_changed',
      'released_session',
      'state_changed',
    ])
    expect(lines[1]?.seq).toBe(1)
    expect(lines[1]?.state).toBeNull()
    expect(lines[2]?.seq).toBe(2)
    expect(lines[3]?.state).toBe('idle')
    expect(lines[4]?.seq).toBe(4)
    expect(lines[5]?.state).toBe('blocked')
  })

  test('a connect after the stream ended does not attach or retry', async () => {
    startLifecycleV2Session('s-1', { now: clock() })
    publishLifecycleV2({ type: 'session_started', cwd: '/repo' })
    publishLifecycleV2({ type: 'session_ready' })
    expect(endLifecycleV2Session('user_exit')).toBe(true)
    const sockets: FakeSocket[] = []
    const transport = createLifecycleV2SocketTransport({
      socketPath: '/tmp/fake-v2.sock',
      retryDelayMs: 1,
      createSocket: () => {
        const socket = new FakeSocket()
        sockets.push(socket)
        return socket
      },
    })
    transport.connect('s-1')
    expect(sockets.length).toBe(1)
    const socket = sockets[0]!
    expect(socket.written).toEqual([])
    expect(socket.destroyed).toBe(true)
    socket.emit('connect')
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(sockets.length).toBe(1)
  })

  test('close detaches the listener and stops retries', async () => {
    startLifecycleV2Session('s-1', { now: clock() })
    publishLifecycleV2({ type: 'session_started', cwd: '/repo' })
    publishLifecycleV2({ type: 'session_ready' })
    const sockets: FakeSocket[] = []
    const transport = createLifecycleV2SocketTransport({
      socketPath: '/tmp/fake-v2.sock',
      retryDelayMs: 1,
      createSocket: () => {
        const socket = new FakeSocket()
        sockets.push(socket)
        return socket
      },
    })
    transport.connect('s-1')
    const socket = sockets[0]!
    socket.emit('connect')
    expect(socket.parsed()[0]?.type).toBe('lifecycle_hello')
    expect(socket.parsed()[0]?.supported_versions).toEqual([1, 2])

    transport.close()
    expect(socket.ended).toBe(true)
    socket.emit('close')
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(sockets.length).toBe(1)

    const written = socket.written.length
    publishLifecycleV2({ type: 'prompt_accepted', turnId: 'turn-1' })
    expect(socket.written.length).toBe(written)
  })
})
