import { afterEach, describe, expect, test } from 'bun:test'

import {
  getCurrentChatId,
  peekCurrentChatId,
  setCurrentChatId,
  startNewChat,
  subscribeCurrentChatId,
} from '../../project-files'

const cleanups: Array<() => void> = []

afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!()
})

describe('conversation id tracking', () => {
  test('listeners observe switches and /new but not no-op sets', () => {
    const seen: string[] = []
    cleanups.push(subscribeCurrentChatId((chatId) => seen.push(chatId)))

    setCurrentChatId('chat-a')
    expect(peekCurrentChatId()).toBe('chat-a')
    expect(getCurrentChatId()).toBe('chat-a')

    // Setting the same id is not a conversation switch.
    setCurrentChatId('chat-a')
    expect(seen).toEqual(['chat-a'])

    setCurrentChatId('chat-b')
    const started = startNewChat()
    expect(getCurrentChatId()).toBe(started)
    expect(started).not.toBe('chat-b')
    expect(seen).toEqual(['chat-a', 'chat-b', started])
  })

  test('unsubscribe stops notifications', () => {
    const seen: string[] = []
    const unsubscribe = subscribeCurrentChatId((chatId) => seen.push(chatId))
    unsubscribe()
    setCurrentChatId('chat-c')
    expect(seen).toEqual([])
    expect(peekCurrentChatId()).toBe('chat-c')
  })
})
