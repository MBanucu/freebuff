import { describe, expect, test } from 'bun:test'

import { mintTurnId, resolveTurnId } from './turn-id'

describe('lifecycle turn ids', () => {
  test('each accepted prompt gets a distinct non-empty turnId', () => {
    const first = mintTurnId()
    const second = mintTurnId()
    expect(first.length).toBeGreaterThan(0)
    expect(second.length).toBeGreaterThan(0)
    expect(first).not.toBe(second)
  })

  test('resolveTurnId keeps a provided id and mints one for direct sends', () => {
    expect(resolveTurnId('turn-accepted')).toBe('turn-accepted')
    expect(resolveTurnId('')).not.toBe('')
    expect(resolveTurnId(undefined)).not.toBe(resolveTurnId(undefined))
  })
})
