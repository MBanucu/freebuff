import fs from 'fs'
import os from 'os'
import path from 'path'

import {
  DEFAULT_FREEBUFF_MODEL_ID,
  FREEBUFF_DEEPSEEK_V4_FLASH_FAST_MODEL_ID,
  FREEBUFF_DEEPSEEK_V4_FLASH_MODEL_ID,
  FREEBUFF_MIMO_V25_MODEL_ID,
} from '@codebuff/common/constants/freebuff-models'
import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'

import {
  getFreebuffModelDirectory,
  setFreebuffCatalog,
} from '../../state/freebuff-catalog-store'
import { useFreebuffChatStore } from '../../state/freebuff-chat-store'
import {
  applyFreebuffLaunchModelOverride,
  FreebuffModelLaunchOverrideError,
  getSelectedFreebuffModel,
  useFreebuffModelStore,
} from '../../state/freebuff-model-store'
import * as auth from '../../utils/auth'
import { applyFreebuffCatalog } from '../../utils/freebuff-model-catalog'
import {
  loadFreebuffModelKeyPreference,
  loadFreebuffModelPreference,
  loadSettings,
  saveFreebuffModelKeyPreference,
} from '../../utils/settings'
import {
  catalogFixture,
  catalogRow,
} from '../../utils/__tests__/freebuff-catalog-fixtures'

const CATALOG = catalogFixture(
  [
    catalogRow('m-mimo', {
      displayName: 'MiMo',
      legacyIds: [FREEBUFF_MIMO_V25_MODEL_ID],
    }),
    catalogRow('m-flash', {
      displayName: 'Flash',
      legacyIds: [FREEBUFF_DEEPSEEK_V4_FLASH_MODEL_ID],
    }),
    catalogRow('m-only-here', { displayName: 'Catalog only' }),
  ],
  { recommendedKey: 'm-only-here', fallbackKey: 'm-mimo' },
)

let configDir: string
let configSpy: ReturnType<typeof spyOn>

beforeEach(() => {
  configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'freebuff-launch-model-test-'))
  configSpy = spyOn(auth, 'getConfigDir').mockReturnValue(configDir)
})

afterEach(() => {
  setFreebuffCatalog(null)
  useFreebuffChatStore.setState({ nextModel: null })
  useFreebuffModelStore.setState({
    selectedModel: DEFAULT_FREEBUFF_MODEL_ID,
    hasExplicitPick: false,
    launchModelOverride: null,
    reasoningEffortByModel: {},
  })
  configSpy.mockRestore()
  fs.rmSync(configDir, { recursive: true, force: true })
})

describe('freebuff --model launch override', () => {
  test('selects a catalog row key for this launch without writing settings', () => {
    applyFreebuffCatalog(CATALOG)
    useFreebuffModelStore.setState({ selectedModel: 'm-mimo', hasExplicitPick: false })

    applyFreebuffLaunchModelOverride('m-flash')

    expect(getSelectedFreebuffModel()).toBe('m-flash')
    expect(useFreebuffModelStore.getState().hasExplicitPick).toBe(true)
    expect(loadFreebuffModelKeyPreference()).toBeUndefined()
    expect(loadFreebuffModelPreference()).toBeUndefined()
  })

  test('resolves a compiled model id in fallback mode', () => {
    applyFreebuffLaunchModelOverride(FREEBUFF_DEEPSEEK_V4_FLASH_FAST_MODEL_ID)

    expect(getSelectedFreebuffModel()).toBe(
      FREEBUFF_DEEPSEEK_V4_FLASH_FAST_MODEL_ID,
    )
    expect(useFreebuffModelStore.getState().hasExplicitPick).toBe(true)
    expect(loadFreebuffModelKeyPreference()).toBeUndefined()
    expect(loadFreebuffModelPreference()).toBeUndefined()
  })

  test('matches display names exactly first, then case-insensitively', () => {
    applyFreebuffCatalog(CATALOG)

    applyFreebuffLaunchModelOverride('Flash')
    expect(getSelectedFreebuffModel()).toBe('m-flash')

    applyFreebuffLaunchModelOverride('flash')
    expect(getSelectedFreebuffModel()).toBe('m-flash')

    applyFreebuffLaunchModelOverride('CATALOG ONLY')
    expect(getSelectedFreebuffModel()).toBe('m-only-here')
  })

  test('matches a fallback-mode display name case-insensitively', () => {
    const id = FREEBUFF_DEEPSEEK_V4_FLASH_MODEL_ID
    const displayName = getFreebuffModelDirectory().get(id).displayName

    applyFreebuffLaunchModelOverride(displayName.toLowerCase())

    expect(getSelectedFreebuffModel()).toBe(id)
  })

  test('an unknown value fails with an error naming the value and changes nothing', () => {
    applyFreebuffCatalog(CATALOG)
    useFreebuffModelStore.setState({ selectedModel: 'm-mimo', hasExplicitPick: false })

    let caught: unknown
    try {
      applyFreebuffLaunchModelOverride('no-such-model')
    } catch (error) {
      caught = error
    }

    expect(caught).toBeInstanceOf(FreebuffModelLaunchOverrideError)
    expect(String(caught)).toContain('no-such-model')
    expect(getSelectedFreebuffModel()).toBe('m-mimo')
    expect(useFreebuffModelStore.getState().hasExplicitPick).toBe(false)
    expect(loadFreebuffModelKeyPreference()).toBeUndefined()
    expect(loadFreebuffModelPreference()).toBeUndefined()
  })

  test('the override survives catalog application over the saved key and recommendation', () => {
    saveFreebuffModelKeyPreference('m-mimo')
    applyFreebuffLaunchModelOverride(FREEBUFF_DEEPSEEK_V4_FLASH_MODEL_ID)
    expect(getSelectedFreebuffModel()).toBe(FREEBUFF_DEEPSEEK_V4_FLASH_MODEL_ID)

    applyFreebuffCatalog(CATALOG)

    expect(getSelectedFreebuffModel()).toBe('m-flash')
    expect(useFreebuffModelStore.getState().hasExplicitPick).toBe(true)
    expect(loadFreebuffModelKeyPreference()).toBe('m-mimo')
  })

  test('leaving catalog mode keeps the override', () => {
    applyFreebuffCatalog(CATALOG)
    applyFreebuffLaunchModelOverride('Flash')

    applyFreebuffCatalog(null)

    expect(getSelectedFreebuffModel()).toBe(FREEBUFF_DEEPSEEK_V4_FLASH_MODEL_ID)
    expect(useFreebuffModelStore.getState().hasExplicitPick).toBe(true)
  })

  test('saved settings are unchanged by a launch override', () => {
    applyFreebuffCatalog(CATALOG)
    saveFreebuffModelKeyPreference('m-mimo')
    const before = loadSettings()

    applyFreebuffLaunchModelOverride('m-flash')

    expect(loadSettings()).toEqual(before)
    expect(loadFreebuffModelKeyPreference()).toBe('m-mimo')
  })
})
