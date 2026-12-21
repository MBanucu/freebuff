import { describe, expect, test } from 'bun:test'

import { ensureCliTestEnv } from '../../__tests__/test-utils'

ensureCliTestEnv()

const { startHerdrAdapter } = await import('../herdr-adapter')

const baseEnv = {
  HERDR_ENV: '1',
  HERDR_BIN_PATH: '/bin/herdr',
  HERDR_PANE_ID: 'pane-1',
}

function makeExec() {
  const calls: Array<{ file: string; args: string[]; opts: any }> = []
  const exec = (file: any, args?: any, opts?: any) => {
    calls.push({ file, args, opts })
    return Promise.resolve()
  }
  return { exec, calls }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

describe('herdr-adapter', () => {
  test('env-gated no-op outside herdr', async () => {
    const { exec, calls } = makeExec()
    const adapter = startHerdrAdapter({ env: {}, exec })
    adapter.handleEvent({
      seq: 1,
      ts: 1,
      type: 'state_changed',
      state: 'working',
    } as any)
    await sleep(30)
    expect(calls).toHaveLength(0)
    adapter.stop()
  })

  test('maps session_started to report-agent-session with resume when valid', async () => {
    const { exec, calls } = makeExec()
    const adapter = startHerdrAdapter({ env: baseEnv, exec })
    adapter.handleEvent({
      seq: 1,
      ts: 10,
      type: 'session_started',
      sessionId: 'abc123',
      cwd: '/tmp',
    } as any)
    await sleep(10)
    expect(calls).toHaveLength(1)
    expect(calls[0].file).toBe('/bin/herdr')
    expect(calls[0].args).toEqual([
      'pane',
      'report-agent-session',
      'pane-1',
      '--source',
      'freebuff',
      '--agent',
      'freebuff',
      '--seq',
      '1',
      '--agent-session-id',
      'abc123',
      '--',
      'freebuff',
      '--continue',
      'abc123',
    ])
    adapter.stop()
  })

  test('session_started omits resume for invalid sessionId', async () => {
    const { exec, calls } = makeExec()
    const adapter = startHerdrAdapter({ env: baseEnv, exec })
    adapter.handleEvent({
      seq: 2,
      ts: 10,
      type: 'session_started',
      sessionId: '../bad',
      cwd: '/tmp',
    } as any)
    await sleep(10)
    expect(calls).toHaveLength(1)
    expect(calls[0].args).not.toContain('--continue')
    adapter.stop()
  })

  test('maps session_ready', async () => {
    const { exec, calls } = makeExec()
    const adapter = startHerdrAdapter({ env: baseEnv, exec })
    adapter.handleEvent({
      seq: 3,
      ts: 10,
      type: 'session_ready',
      sessionId: 'abc123',
    } as any)
    await sleep(10)
    expect(calls[0].args).toEqual([
      'pane',
      'report-turn-event',
      'pane-1',
      '--source',
      'freebuff',
      '--agent',
      'freebuff',
      '--event',
      'session_ready',
      '--seq',
      '3',
    ])
    adapter.stop()
  })

  test('maps session_ended to release-agent', async () => {
    const { exec, calls } = makeExec()
    const adapter = startHerdrAdapter({ env: baseEnv, exec })
    adapter.handleEvent({
      seq: 4,
      ts: 10,
      type: 'session_ended',
      sessionId: 'abc123',
    } as any)
    await sleep(10)
    expect(calls[0].args).toEqual([
      'pane',
      'release-agent',
      'pane-1',
      '--source',
      'freebuff',
      '--agent',
      'freebuff',
      '--seq',
      '4',
    ])
    adapter.stop()
  })

  test('maps prompt_accepted', async () => {
    const { exec, calls } = makeExec()
    const adapter = startHerdrAdapter({ env: baseEnv, exec })
    adapter.handleEvent({
      seq: 5,
      ts: 10,
      type: 'prompt_accepted',
      turnId: 't1',
    } as any)
    await sleep(10)
    expect(calls[0].args).toContain('prompt_accepted')
    expect(calls[0].args).toContain('t1')
    adapter.stop()
  })

  test('maps turn_started', async () => {
    const { exec, calls } = makeExec()
    const adapter = startHerdrAdapter({ env: baseEnv, exec })
    adapter.handleEvent({
      seq: 6,
      ts: 10,
      type: 'turn_started',
      turnId: 't1',
    } as any)
    await sleep(10)
    expect(calls[0].args).toContain('turn_started')
    adapter.stop()
  })

  test('maps turn_blocked with kind', async () => {
    const { exec, calls } = makeExec()
    const adapter = startHerdrAdapter({ env: baseEnv, exec })
    adapter.handleEvent({
      seq: 7,
      ts: 10,
      type: 'turn_blocked',
      turnId: 't1',
      kind: 'permission',
    } as any)
    await sleep(10)
    expect(calls[0].args).toContain('turn_blocked')
    expect(calls[0].args).toContain('--kind')
    expect(calls[0].args).toContain('permission')
    adapter.stop()
  })

  test('maps turn_resumed', async () => {
    const { exec, calls } = makeExec()
    const adapter = startHerdrAdapter({ env: baseEnv, exec })
    adapter.handleEvent({
      seq: 8,
      ts: 10,
      type: 'turn_resumed',
      turnId: 't1',
    } as any)
    await sleep(10)
    expect(calls[0].args).toContain('turn_resumed')
    adapter.stop()
  })

  test('maps turn_completed with outcome', async () => {
    const { exec, calls } = makeExec()
    const adapter = startHerdrAdapter({ env: baseEnv, exec })
    adapter.handleEvent({
      seq: 9,
      ts: 10,
      type: 'turn_completed',
      turnId: 't1',
      outcome: 'error',
    } as any)
    await sleep(10)
    expect(calls[0].args).toContain('turn_completed')
    expect(calls[0].args).toContain('--outcome')
    expect(calls[0].args).toContain('error')
    adapter.stop()
  })

  test('duplicate turn_completed suppressed', async () => {
    const { exec, calls } = makeExec()
    const adapter = startHerdrAdapter({ env: baseEnv, exec })
    adapter.handleEvent({
      seq: 10,
      ts: 10,
      type: 'turn_completed',
      turnId: 't1',
      outcome: 'done',
    } as any)
    adapter.handleEvent({
      seq: 11,
      ts: 11,
      type: 'turn_completed',
      turnId: 't1',
      outcome: 'done',
    } as any)
    await sleep(20)
    const completed = calls.filter((c) => c.args.includes('turn_completed'))
    expect(completed).toHaveLength(1)
    adapter.stop()
  })

  test('coalesces rapid state_changed reports', async () => {
    const { exec, calls } = makeExec()
    const adapter = startHerdrAdapter({ env: baseEnv, exec })
    adapter.handleEvent({ seq: 1, ts: 1, type: 'state_changed', state: 'idle' } as any)
    adapter.handleEvent({ seq: 2, ts: 2, type: 'state_changed', state: 'working' } as any)
    adapter.handleEvent({ seq: 3, ts: 3, type: 'state_changed', state: 'blocked' } as any)
    await sleep(50)
    const stateCalls = calls.filter((c) => c.args.includes('report-agent'))
    expect(stateCalls).toHaveLength(1)
    expect(stateCalls[0].args).toContain('blocked')
    expect(stateCalls[0].args).toContain('3')
    adapter.stop()
  })

  test('scrubs LD_PRELOAD from child env', async () => {
    const { exec, calls } = makeExec()
    const env = { ...baseEnv, LD_PRELOAD: 'libfoo.so' }
    const adapter = startHerdrAdapter({ env, exec })
    adapter.handleEvent({ seq: 1, ts: 1, type: 'state_changed', state: 'idle' } as any)
    await sleep(30)
    expect(calls[0].opts.env.LD_PRELOAD).toBeUndefined()
    adapter.stop()
  })

  test('sequence monotonicity across calls', async () => {
    const { exec, calls } = makeExec()
    const adapter = startHerdrAdapter({ env: baseEnv, exec })
    adapter.handleEvent({ seq: 1, ts: 1, type: 'prompt_accepted', turnId: 't1' } as any)
    adapter.handleEvent({ seq: 2, ts: 2, type: 'turn_started', turnId: 't1' } as any)
    await sleep(20)
    const seqs = calls.map((c) => {
      const i = c.args.indexOf('--seq')
      return Number(c.args[i + 1])
    })
    expect(seqs).toEqual([1, 2])
    adapter.stop()
  })

  test('failure isolation on throw', async () => {
    const exec = () => {
      throw new Error('boom')
    }
    const adapter = startHerdrAdapter({ env: baseEnv, exec: exec as any })
    expect(() =>
      adapter.handleEvent({ seq: 1, ts: 1, type: 'prompt_accepted', turnId: 't1' } as any),
    ).not.toThrow()
    adapter.stop()
  })

  test('failure isolation on rejection', async () => {
    const exec = () => Promise.reject(new Error('boom'))
    const adapter = startHerdrAdapter({ env: baseEnv, exec: exec as any })
    expect(() =>
      adapter.handleEvent({ seq: 1, ts: 1, type: 'prompt_accepted', turnId: 't1' } as any),
    ).not.toThrow()
    await sleep(20)
    adapter.stop()
  })

  test('subscribe receives events', async () => {
    const { exec, calls } = makeExec()
    let handler: ((e: any) => void) | null = null
    const subscribe = (h: (e: any) => void) => {
      handler = h
      return () => {}
    }
    const adapter = startHerdrAdapter(subscribe as any, { env: baseEnv, exec })
    handler!({ seq: 1, ts: 1, type: 'prompt_accepted', turnId: 't1' } as any)
    await sleep(20)
    expect(calls).toHaveLength(1)
    adapter.stop()
  })
})