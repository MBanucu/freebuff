import { afterEach, describe, expect, test } from 'bun:test'

import {
  shouldOpenSteeringMailbox,
  shouldSteerRun,
  sponsoredSteeringEnabled,
} from '../sponsored-steering'

const ENV_KEY = 'FREEBBUFF_ALLOW_SPONSORED_STEERING'
const original = process.env[ENV_KEY]

afterEach(() => {
  if (original === undefined) delete process.env[ENV_KEY]
  else process.env[ENV_KEY] = original
})

describe('sponsored steering policy', () => {
  test('is enabled by default', () => {
    delete process.env[ENV_KEY]
    expect(sponsoredSteeringEnabled()).toBe(true)
    expect(sponsoredSteeringEnabled({})).toBe(true)
  })

  test.each(['0', 'false', 'off', 'no', ' FALSE '])(
    'is disabled by %p',
    (value) => {
      expect(sponsoredSteeringEnabled({ [ENV_KEY]: value })).toBe(false)
    },
  )

  test.each(['1', 'true', 'on', ''])('stays enabled for %p', (value) => {
    expect(sponsoredSteeringEnabled({ [ENV_KEY]: value })).toBe(true)
  })

  test('a sponsored run opens the mailbox by default and can be closed', () => {
    delete process.env[ENV_KEY]
    expect(shouldOpenSteeringMailbox(true)).toBe(true)
    expect(shouldOpenSteeringMailbox(false)).toBe(true)

    process.env[ENV_KEY] = '0'
    expect(shouldOpenSteeringMailbox(true)).toBe(false)
    expect(shouldOpenSteeringMailbox(false)).toBe(true)
  })

  test('the sponsored queue snapshot no longer blocks the steer hint', () => {
    delete process.env[ENV_KEY]
    expect(
      shouldSteerRun({
        isStreaming: true,
        isChainInProgress: false,
        steeringActive: false,
        sponsoredHoldsQueue: true,
      }),
    ).toBe(true)

    process.env[ENV_KEY] = '0'
    expect(
      shouldSteerRun({
        isStreaming: true,
        isChainInProgress: false,
        steeringActive: false,
        sponsoredHoldsQueue: true,
      }),
    ).toBe(false)
  })

  test('a non-sponsored run steers independently of the sponsored snapshot', () => {
    process.env[ENV_KEY] = '0'
    expect(
      shouldSteerRun({
        isStreaming: false,
        isChainInProgress: true,
        steeringActive: false,
        sponsoredHoldsQueue: false,
      }),
    ).toBe(true)
  })
})
