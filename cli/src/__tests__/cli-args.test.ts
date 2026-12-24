import { describe, expect, spyOn, test } from 'bun:test'

import { parseArgs } from '../cli-args'

describe('CLI Argument Parsing', () => {
  test('accepts login as a command, not an unexpected argument', () => {
    const result = parseArgs({
      argv: ['node', 'freebuff', 'login'],
      version: '1.0.0',
    })

    expect(result.command).toBe('login')
  })

  test('allows cwd before the login command', () => {
    const result = parseArgs({
      argv: ['node', 'freebuff', '--cwd', '/tmp', 'login'],
      version: '1.0.0',
    })

    expect(result.cwd).toBe('/tmp')
    expect(result.command).toBe('login')
  })

  test('allows cwd after the login command', () => {
    const result = parseArgs({
      argv: ['node', 'freebuff', 'login', '--cwd', '/tmp'],
      version: '1.0.0',
    })

    expect(result.cwd).toBe('/tmp')
    expect(result.command).toBe('login')
  })

  test('parses --trust-agents and defaults it to false', () => {
    expect(
      parseArgs({
        argv: ['node', 'freebuff', '--trust-agents'],
        version: '1.0.0',
      }).trustAgents,
    ).toBe(true)
    expect(
      parseArgs({
        argv: ['node', 'freebuff'],
        version: '1.0.0',
      }).trustAgents,
    ).toBe(false)
  })

  test('parses --continue with and without a conversation id', () => {
    const bare = parseArgs({
      argv: ['node', 'freebuff', '--continue'],
      version: '1.0.0',
    })
    expect(bare.continue).toBe(true)
    expect(bare.continueId).toBeNull()

    const withId = parseArgs({
      argv: ['node', 'freebuff', '--continue', 'abc123'],
      version: '1.0.0',
    })
    expect(withId.continue).toBe(true)
    expect(withId.continueId).toBe('abc123')
  })

  test('parses --model with a value', () => {
    const opts = { argv: ['node', 'freebuff', '--model', 'm-9a7e098cc1'], version: '1.0.0' }

    expect(parseArgs(opts).model).toBe('m-9a7e098cc1')
  })

  test('parses --model=value with a value', () => {
    const opts = { argv: ['node', 'freebuff', '--model=deepseek/deepseek-v4-flash-fast'], version: '1.0.0' }

    expect(parseArgs(opts).model).toBe('deepseek/deepseek-v4-flash-fast')
  })

  test('defaults --model to undefined', () => {
    const opts = { argv: ['node', 'freebuff'], version: '1.0.0' }

    expect(parseArgs(opts).model).toBeUndefined()
  })

  test('a missing value after --model is a Commander parse error', () => {
    let stderr = ''
    const exitSpy = spyOn(process, 'exit').mockImplementation(((
      code?: number,
    ): never => {
      throw new Error(`process.exit(${code})`)
    }) as typeof process.exit)
    const stderrSpy = spyOn(process.stderr, 'write').mockImplementation(((
      chunk: unknown,
    ) => {
      stderr += String(chunk)
      return true
    }) as typeof process.stderr.write)
    try {
      expect(() =>
        parseArgs({
          argv: ['node', 'freebuff', '--model'],
          version: '1.0.0',
        }),
      ).toThrow()
      expect(stderr).toContain("option '--model <value>' argument missing")
    } finally {
      exitSpy.mockRestore()
      stderrSpy.mockRestore()
    }
  })
})
