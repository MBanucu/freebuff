import { describe, expect, test } from 'bun:test'

import { lifecycleSocketPath, lifecycleTransportMode } from './transport-mode'

const socket = '/tmp/freebuff-lifecycle.sock'

describe('lifecycle transport mode', () => {
  test('no socket means no socket transport even when v2 is configured', () => {
    expect(lifecycleTransportMode({})).toBe('none')
    expect(lifecycleTransportMode({ FREEBUFF_LIFECYCLE_V2: '0' })).toBe('none')
    expect(lifecycleTransportMode({ FREEBUFF_LIFECYCLE_V2: '1' })).toBe('none')
    expect(lifecycleTransportMode({ FREEBUFF_LIFECYCLE_SOCKET: '' })).toBe(
      'none',
    )
    expect(lifecycleSocketPath({})).toBeUndefined()
    expect(
      lifecycleSocketPath({ FREEBUFF_LIFECYCLE_SOCKET: '' }),
    ).toBeUndefined()
  })

  test('socket with FREEBUFF_LIFECYCLE_V2 unset defaults to v2', () => {
    const env = { FREEBUFF_LIFECYCLE_SOCKET: socket }
    expect(lifecycleSocketPath(env)).toBe(socket)
    expect(lifecycleTransportMode(env)).toBe('v2')
  })

  test('socket with FREEBUFF_LIFECYCLE_V2=1 selects v2', () => {
    expect(
      lifecycleTransportMode({
        FREEBUFF_LIFECYCLE_SOCKET: socket,
        FREEBUFF_LIFECYCLE_V2: '1',
      }),
    ).toBe('v2')
  })

  test('socket with FREEBUFF_LIFECYCLE_V2=0 explicitly selects v1', () => {
    expect(
      lifecycleTransportMode({
        FREEBUFF_LIFECYCLE_SOCKET: socket,
        FREEBUFF_LIFECYCLE_V2: '0',
      }),
    ).toBe('v1')
  })
})
