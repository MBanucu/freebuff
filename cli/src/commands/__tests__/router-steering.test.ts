import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test'

import { useChatStore } from '../../state/chat-store'
import {
  freebuffChatModel,
  useFreebuffChatStore,
} from '../../state/freebuff-chat-store'
import { useFreebuffSessionStore } from '../../state/freebuff-session-store'
import { useByokSelectionStore } from '../../utils/byok'
import {
  __resetSteeringForTests,
  activateSteering,
  drainSteeringMessages,
} from '../../utils/steering-buffer'
import { routeUserPrompt } from '../router'

import type { RouterParams } from '../command-registry'

const createMockParams = (
  overrides: Partial<RouterParams> = {},
): RouterParams =>
  ({
    agentMode: 'LITE',
    inputRef: { current: null },
    inputValue: '',
    isChainInProgressRef: { current: false },
    isStreaming: false,
    logoutMutation: {} as RouterParams['logoutMutation'],
    streamMessageIdRef: { current: null },
    addToQueue: mock(() => {}),
    hasQueuedMessages: () => false,
    clearMessages: mock(() => {}),
    saveToHistory: mock(() => {}),
    scrollToLatest: mock(() => {}),
    sendMessage: mock(async () => {}),
    setCanProcessQueue: mock(() => {}),
    setInputFocused: mock(() => {}),
    setInputValue: mock(() => {}),
    setIsAuthenticated: mock(() => {}),
    setMessages: mock(() => {}),
    setUser: mock(() => {}),
    ...overrides,
  }) as RouterParams

beforeEach(() => {
  useChatStore.getState().clearPendingBashMessages()
  useChatStore.getState().clearPendingAttachments()
  // A live session on the chat's model: the run can be steered without a new
  // admission (freebuffChatNeedsAdmission).
  // Freebuff's own source, whatever BYOK selection the settings file holds.
  useByokSelectionStore.setState({ selected: undefined })
  useFreebuffChatStore.setState({
    admission: null,
    pickerOpen: false,
    nextModel: null,
  })
  useFreebuffSessionStore.setState({
    session: { status: 'active', model: freebuffChatModel() } as never,
  })
})

afterEach(() => {
  __resetSteeringForTests()
  useChatStore.getState().clearPendingBashMessages()
  useChatStore.getState().clearPendingAttachments()
  useFreebuffSessionStore.setState({ session: null })
  useFreebuffChatStore.setState({
    admission: null,
    pickerOpen: false,
    nextModel: null,
  })
})

describe('mid-turn routing', () => {
  test.each(['/todo', '/todos'])(
    '%s opens locally during a run without queuing or steering',
    async (command) => {
      activateSteering('run-1')
      const params = createMockParams({
        inputValue: command,
        isStreaming: true,
        isChainInProgressRef: { current: true },
        streamMessageIdRef: { current: 'running-message' },
      })
      const result = await routeUserPrompt(params)
      expect(result).toEqual({ openTodoPanel: true })
      expect(params.addToQueue).not.toHaveBeenCalled()
      expect(params.sendMessage).not.toHaveBeenCalled()
      expect(params.setMessages).not.toHaveBeenCalled()
      expect(params.scrollToLatest).not.toHaveBeenCalled()
      expect(drainSteeringMessages('run-1')).toEqual([])
      expect(params.setInputValue).toHaveBeenCalledWith({
        text: '',
        cursorPosition: 0,
        lastEditDueToNav: false,
      })
    },
  )

  test('plain text steers the active run and echoes a bubble immediately', async () => {
    activateSteering('run-1')
    const params = createMockParams({
      inputValue: 'actually use zod for validation',
      isStreaming: true,
    })
    await routeUserPrompt(params)

    expect(params.addToQueue).not.toHaveBeenCalled()
    expect(params.sendMessage).not.toHaveBeenCalled()
    // Bubble echoed at push time so the submit is visible right away.
    expect(params.setMessages).toHaveBeenCalledTimes(1)
    const drained = drainSteeringMessages('run-1')
    expect(drained.map((entry) => entry.text)).toEqual([
      'actually use zod for validation',
    ])
    expect(drained[0]!.messageId).toStartWith('user-')
  })

  test('falls back to the queue when no run is accepting steering', async () => {
    const params = createMockParams({
      inputValue: 'between chained runs',
      isStreaming: true,
    })
    await routeUserPrompt(params)

    expect(params.addToQueue).toHaveBeenCalledTimes(1)
    const [queued] = (params.addToQueue as ReturnType<typeof mock>).mock
      .calls[0] as [string]
    expect(queued).toBe('between chained runs')
  })

  test('queues instead of steering when earlier messages are already queued', async () => {
    activateSteering('run-1')
    const params = createMockParams({
      inputValue: 'this must not overtake the queue',
      isStreaming: true,
      hasQueuedMessages: () => true,
    })
    await routeUserPrompt(params)

    expect(drainSteeringMessages('run-1')).toEqual([])
    expect(params.addToQueue).toHaveBeenCalledTimes(1)
  })

  test('queues instead of steering while bash output is pending', async () => {
    activateSteering('run-1')
    useChatStore.getState().addPendingBashMessage({
      command: 'bun test',
      output: '3 fail',
    } as never)
    const params = createMockParams({
      inputValue: 'fix those failures',
      isStreaming: true,
    })
    await routeUserPrompt(params)

    expect(drainSteeringMessages('run-1')).toEqual([])
    expect(params.addToQueue).toHaveBeenCalledTimes(1)
  })

  test('slash commands never steer', async () => {
    activateSteering('run-1')
    const params = createMockParams({
      inputValue: '/definitely-not-a-command',
      isStreaming: true,
    })
    await routeUserPrompt(params)

    expect(drainSteeringMessages('run-1')).toEqual([])
    expect(params.addToQueue).toHaveBeenCalledTimes(1)
  })

  test('a non-active session still steers the running turn', async () => {
    useFreebuffSessionStore.setState({ session: { status: 'none' } as never })
    activateSteering('run-1')
    const params = createMockParams({
      inputValue: 'keep going on the running turn',
      isStreaming: true,
    })
    await routeUserPrompt(params)

    expect(params.addToQueue).not.toHaveBeenCalled()
    expect(params.sendMessage).not.toHaveBeenCalled()
    const drained = drainSteeringMessages('run-1')
    expect(drained.map((entry) => entry.text)).toEqual([
      'keep going on the running turn',
    ])
  })

  test('a pending model change queues instead of steering', async () => {
    useFreebuffChatStore.setState({ nextModel: 'other-model' })
    activateSteering('run-1')
    const params = createMockParams({
      inputValue: 'wait for the model switch',
      isStreaming: true,
    })
    await routeUserPrompt(params)

    expect(drainSteeringMessages('run-1')).toEqual([])
    expect(params.addToQueue).toHaveBeenCalledTimes(1)
  })

  test('idle submits are unaffected and send normally', async () => {
    activateSteering('run-1')
    const params = createMockParams({ inputValue: 'a fresh task' })
    await routeUserPrompt(params)

    expect(params.sendMessage).toHaveBeenCalledTimes(1)
    expect(drainSteeringMessages('run-1')).toEqual([])
  })

  test('steers while a mailbox is active even if the streaming flags are stale', async () => {
    activateSteering('run-1')
    const params = createMockParams({
      inputValue: 'deliver this to the active run',
      isStreaming: false,
    })
    await routeUserPrompt(params)

    expect(params.addToQueue).not.toHaveBeenCalled()
    expect(params.setMessages).toHaveBeenCalledTimes(1)
    expect(
      drainSteeringMessages('run-1').map((entry) => entry.text),
    ).toEqual(['deliver this to the active run'])
  })

  test('steers long pasted text and folds its text attachment into the prompt', async () => {
    const longText = 'follow these instructions carefully: ' + 'x'.repeat(2500)
    useChatStore.getState().addPendingTextAttachment({
      id: 'text-1',
      content: longText,
      preview: longText.slice(0, 100),
      charCount: longText.length,
    })
    activateSteering('run-1')
    const params = createMockParams({
      inputValue: '#69 / @michael',
      isStreaming: true,
    })
    await routeUserPrompt(params)

    expect(params.addToQueue).not.toHaveBeenCalled()
    expect(useChatStore.getState().pendingAttachments).toEqual([])
    const drained = drainSteeringMessages('run-1')
    expect(drained.map((entry) => entry.text)).toEqual([
      `#69 / @michael\n\n[Pasted Text]\n${longText}`,
    ])
    const echoed = (params.setMessages as ReturnType<typeof mock>).mock
      .calls[0]?.[0] as (messages: unknown[]) => unknown[]
    const next = echoed([]) as Array<{ textAttachments?: unknown[] }>
    expect(next[0]?.textAttachments).toEqual([
      expect.objectContaining({ content: longText }),
    ])
  })
})
