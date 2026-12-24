import {
  DEFAULT_FREEBUFF_MODEL_ID,
  getFreebuffModelDefaultEffort,
  resolveAvailableFreebuffModel,
} from '@codebuff/common/constants/freebuff-models'
import { compiledFreebuffModelIdOfRow } from '@codebuff/common/util/freebuff-catalog-compiled-model'
import {
  getFreebucksInfo,
  getFreebuffServerAccessTier,
  getSubscriptionInfo,
} from '@codebuff/common/types/freebuff-session'
import { getFreebuffModelPresets } from '@codebuff/common/util/freebuff-model-presets'
import { getFreebuffModelMeter } from '@codebuff/common/util/freebuff-session-pools'
import { create } from 'zustand'

import { getFreebuffModelDirectory } from './freebuff-catalog-store'
import {
  loadFreebuffCatalogReasoningEfforts,
  loadFreebuffModelKeyPreference,
  loadFreebuffModelPreference,
  loadFreebuffReasoningEfforts,
  saveFreebuffCatalogReasoningEffort,
  saveFreebuffModelKeyPreference,
  saveFreebuffModelPreference,
  saveFreebuffReasoningEffort,
} from '../utils/settings'

import type { FreebuffSessionResponse } from '../types/freebuff-session'
import type { FreebuffModelDirectory } from '../utils/freebuff-model-directory'
import type { ReasoningEffort } from '@codebuff/common/constants/reasoning-effort'

/**
 * Holds the user's currently-selected freebuff model. Initialized from the
 * persisted settings file so freebuff defaults to whatever model the user
 * last picked.
 *
 * `setSelectedModel` is in-memory only — it does NOT persist. Persistence
 * happens on an explicit model pick (`selectFreebuffChatModel`, or the legacy
 * `startFreebuffSession` picker path), so
 * server-driven auto-flips (`model_locked`, `model_unavailable`, takeover)
 * can update the in-memory selection without overwriting the user's saved
 * preference. The latter previously caused users to get permanently flipped
 * to the fallback model after a single auto-fallback.
 *
 * Components on the landing screen read this to highlight the current row in
 * the model picker; the session hook reads it to decide which model to start.
 *
 * Reasoning effort is the opposite: `setReasoningEffort` DOES persist, because
 * every write to it is an explicit user act (the model picker). There is no
 * server-driven effort flip to protect against — the server clamps rather than
 * telling the client what it chose.
 *
 * In catalog mode (docs/freebuff-model-catalog.md) `selectedModel` holds a
 * catalog KEY rather than a model id, the same value the session response
 * carries there. Keys and ids never collide, so both kinds share this field
 * and the effort map; the directory decides what a value means.
 */
interface FreebuffModelStore {
  selectedModel: string
  setSelectedModel: (model: string) => void
  /** Until the user picks, the selection follows freebuffDefaultModelForSession. */
  hasExplicitPick: boolean
  /** Raw `--model` value for this launch, or null. Never persisted. */
  launchModelOverride: string | null
  /** Per-model effort overrides. A model absent from this map runs its catalog
   *  default; see saveFreebuffReasoningEffort for why absence is the "default"
   *  state rather than a stored null. */
  reasoningEffortByModel: Record<string, ReasoningEffort>
  setReasoningEffort: (
    model: string,
    effort: ReasoningEffort | undefined,
  ) => void
}

const savedFreebuffModelPick = loadFreebuffModelPreference()

export const useFreebuffModelStore = create<FreebuffModelStore>((set) => ({
  selectedModel: resolveAvailableFreebuffModel(
    savedFreebuffModelPick ?? DEFAULT_FREEBUFF_MODEL_ID,
  ),
  setSelectedModel: (model) =>
    set({ selectedModel: getFreebuffModelDirectory().resolveSelection(model) }),
  hasExplicitPick:
    savedFreebuffModelPick !== undefined ||
    loadFreebuffModelKeyPreference() !== undefined,
  launchModelOverride: null,
  reasoningEffortByModel: {
    ...loadFreebuffReasoningEfforts(),
    ...loadFreebuffCatalogReasoningEfforts(),
  },
  setReasoningEffort: (model, effort) => {
    if (getFreebuffModelDirectory().row(model)?.key === model) {
      saveFreebuffCatalogReasoningEffort(model, effort)
    } else {
      saveFreebuffReasoningEffort(model, effort)
    }
    set((state) => {
      const next = { ...state.reasoningEffortByModel }
      if (effort === undefined) {
        delete next[model]
      } else {
        next[model] = effort
      }
      return { reasoningEffortByModel: next }
    })
  },
}))

/** Imperative read for non-React callers (the session hook's tick loop and
 *  the chat-completions metadata builder). */
export function getSelectedFreebuffModel(): string {
  return useFreebuffModelStore.getState().selectedModel
}

/** The Desktop and Web slider's Balanced stop, or the catalog's
 *  recommendation when the meter cannot start it, as on Desktop and Web. */
export function freebuffDefaultModelForSession(
  session: FreebuffSessionResponse,
): string {
  const directory = getFreebuffModelDirectory()
  const accessTier = getFreebuffServerAccessTier(session)
  const freebucks = getFreebucksInfo(session)
  const isSubscriber = Boolean(
    getSubscriptionInfo(session)?.tierId ?? freebucks?.planId,
  )
  const balanced = getFreebuffModelPresets({
    accessTier,
    isSubscriber,
    balance: freebucks?.balance,
    // The catalog's rows, so a catalog-only stop (MiMo v2.6 Flash Slow) is offered only
    // while it is listed and open, and the server's pick for this viewer (MiMo
    // Slow for a planless limited account). Without a catalog the compiled
    // ladder stands.
    ...(directory.catalog
      ? {
          models: directory
            .pickerModels(accessTier, isSubscriber)
            .map((model) => ({
              id: model.id,
              displayName: model.displayName,
              available: !directory.planRequired(
                model.id,
                isSubscriber,
                freebucks,
              ),
            })),
          recommendedModelId: directory.recommendedModelId(accessTier),
        }
      : {}),
  }).find((preset) => preset.id === 'balanced')!
  const model = directory.resolveSelection(balanced.modelId)
  return getFreebuffModelMeter({ model, freebucks }).canStart
    ? model
    : directory.recommendedModelId(accessTier)
}

/**
 * The user's effort override for a model, or null when they have none.
 *
 * Re-checked against the model's CURRENT ladder on every read rather than
 * trusted from the map. A rung can leave a catalog row between the save and
 * this read (a client update, a model re-tuned), and sending a rung the model
 * no longer offers is worse than sending nothing: the server would clamp it
 * down to something the user never picked, while sending nothing lands on the
 * model's own default — the same place a fresh user lands.
 */
export function getFreebuffReasoningEffortForModel(
  model: string,
): ReasoningEffort | null {
  const directory = getFreebuffModelDirectory()
  const efforts = useFreebuffModelStore.getState().reasoningEffortByModel
  const saved = efforts[model] ?? legacyEffortForCatalogKey(model, efforts)
  if (!saved) return null
  return directory.efforts(model)?.includes(saved) ? saved : null
}

/**
 * A catalog row with no effort of its own inherits the one saved for the
 * compiled model it replaces, so a user's pick survives the move to the
 * catalog. Read-only: the first explicit choice on the row is what persists.
 */
function legacyEffortForCatalogKey(
  key: string,
  efforts: Record<string, ReasoningEffort>,
): ReasoningEffort | undefined {
  const directory = getFreebuffModelDirectory()
  if (directory.row(key)?.key !== key) return undefined
  for (const [id, effort] of Object.entries(efforts)) {
    if (id !== key && directory.row(id)?.key === key) return effort
  }
  return undefined
}

/**
 * Persist an explicit pick so the next launch opens on it: the row key in
 * catalog mode, the model id in fallback mode (which also clears the saved
 * key; see `saveFreebuffModelPreference`).
 */
export function persistFreebuffModelPick(model: string): void {
  useFreebuffModelStore.setState({ hasExplicitPick: true })
  if (getFreebuffModelDirectory().row(model)?.key === model) {
    saveFreebuffModelKeyPreference(model)
  } else {
    saveFreebuffModelPreference(model)
  }
}

/** What a turn on this model will ACTUALLY run at, override or not — the value
 *  the pickers display. Null when the model exposes no ladder. */
export function getEffectiveFreebuffReasoningEffort(
  model: string,
): ReasoningEffort | null {
  return (
    getFreebuffReasoningEffortForModel(model) ??
    getFreebuffModelDirectory().defaultEffort(model)
  )
}

/** The override for whichever model is selected right now. Sent verbatim as
 *  `freebuff_reasoning_effort`; null means "send nothing". */
export function getSelectedFreebuffReasoningEffort(): ReasoningEffort | null {
  return getFreebuffReasoningEffortForModel(getSelectedFreebuffModel())
}

/** Raised when a launch-time `--model` value matches no pickable model. */
export class FreebuffModelLaunchOverrideError extends Error {
  readonly value: string
  constructor(value: string) {
    super(
      `Unknown model "${value}". Use a model key, a compiled model id, or a display name from /model.`,
    )
    this.name = 'FreebuffModelLaunchOverrideError'
    this.value = value
  }
}

/**
 * Resolve a launch-time `--model` value to a value the directory understands:
 * a catalog row key, a compiled model id, or a display name (exact first,
 * then case-insensitive against the rows this viewer may list).
 */
export function resolveFreebuffModelIdentifier(
  value: string,
  directory: FreebuffModelDirectory = getFreebuffModelDirectory(),
): string | null {
  const trimmed = value.trim()
  if (!trimmed) return null
  const row = directory.row(trimmed)
  if (row) return row.key
  if (!directory.catalog && directory.isKnown(trimmed)) {
    return directory.resolveSelection(trimmed)
  }
  const models = directory.pickerModels(undefined, true)
  const exact = models.find((model) => model.displayName === trimmed)
  if (exact) return exact.id
  const lower = trimmed.toLowerCase()
  const caseInsensitive = models.find(
    (model) => model.displayName.toLowerCase() === lower,
  )
  return caseInsensitive?.id ?? null
}

/**
 * Apply `--model` for this launch only: select the resolved row key (or
 * compiled id in fallback mode), mark an explicit pick so the server default
 * does not replace it, and never touch settings.json.
 */
export function applyFreebuffLaunchModelOverride(value: string): void {
  const directory = getFreebuffModelDirectory()
  const resolved = resolveFreebuffModelIdentifier(value, directory)
  if (resolved === null) throw new FreebuffModelLaunchOverrideError(value)
  useFreebuffModelStore.setState({
    launchModelOverride: value,
    selectedModel: directory.resolveSelection(resolved),
    hasExplicitPick: true,
  })
}

/**
 * Re-resolve the remembered launch override against the current directory
 * after the server catalog arrives or leaves. Throws when the value matches
 * no pickable model in the new directory.
 */
export function reapplyFreebuffLaunchModelOverride(): void {
  const override = useFreebuffModelStore.getState().launchModelOverride
  if (override === null) return
  const directory = getFreebuffModelDirectory()
  const resolved = resolveFreebuffModelIdentifier(override, directory)
  if (resolved === null) throw new FreebuffModelLaunchOverrideError(override)
  useFreebuffModelStore.setState({
    selectedModel: directory.resolveSelection(resolved),
    hasExplicitPick: true,
  })
}

/**
 * What to send as `freebuff_reasoning_effort` for the selected model: the user's
 * saved override, or — when the held catalog row omits all reasoning metadata
 * while the compiled row it replaces declares a default — that compiled
 * default (Solar Pro 4's medium today). Other models send nothing without an
 * override so the server keeps an agent's own declared reasoning.
 */
export function getSelectedFreebuffRequestedReasoningEffort(): ReasoningEffort | null {
  const model = getSelectedFreebuffModel()
  const override = getFreebuffReasoningEffortForModel(model)
  if (override) return override
  const row = getFreebuffModelDirectory().row(model)
  if (!row) return null
  if (row.efforts?.length || row.defaultEffort || row.reasoningEffort) {
    return null
  }
  const compiledId = compiledFreebuffModelIdOfRow(row)
  return compiledId ? getFreebuffModelDefaultEffort(compiledId) : null
}
