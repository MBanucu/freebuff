/**
 * Admission blocker mappings for lifecycle v2.
 *
 * One source per failure: the admission hook reports modal failures, and the
 * gate-error handler reports server session gates. The authority ignores a
 * second blocker while one is active, so a failure seen by both layers emits
 * only one blocker. Each distinct cause has its own blocker event (and its
 * own `blocked_<cause>` state); only an uncatalogued status or gate code uses
 * the `admission_error` fallback, which carries the raw code.
 */

import { publishLifecycleV2 } from './v2-session'
import type { V2PaywallReason, V2SupersededReason } from './v2'
import type { LifecycleV2Draft } from './v2-authority'

export type AdmissionBlocker =
  | { type: 'released_session' }
  | { type: 'session_taken_over' }
  | { type: 'hours_paywall'; reason: V2PaywallReason }
  | { type: 'session_expired' }
  | { type: 'waiting_room_required' }
  | { type: 'session_model_mismatch' }
  | { type: 'session_superseded'; reason: V2SupersededReason }
  | { type: 'waiting_room_queued' }
  | { type: 'admission_timeout' }
  | { type: 'admission_server_error' }
  | { type: 'admission_refused' }
  | { type: 'admission_failed' }
  | { type: 'admission_error'; code: string }
  | { type: 'purchase_in_use' }

/** A session request failure as its admission status string. */
export function admissionFailureStatus(failure: {
  type: string
  statusCode?: number
}): string {
  if (failure.type === 'purchase_claim_released') {
    return 'purchase_claim_released'
  }
  if (failure.type === 'timeout') return 'request_timeout'
  if (failure.type === 'http') {
    return (failure.statusCode ?? 0) >= 500 ? 'server_error' : 'request_refused'
  }
  return 'request_failed'
}

/** Admission UI failure status → blocker fact. */
export function admissionBlockerForStatus(
  status: string | undefined,
): AdmissionBlocker | null {
  if (!status) return null
  switch (status) {
    case 'rate_limited':
      return { type: 'hours_paywall', reason: 'rate_limited' }
    case 'paywall':
      return { type: 'hours_paywall', reason: 'paywall' }
    case 'superseded':
      // Another CLI rotated our instance id: a known takeover, not a modal
      // release. Keep it distinct from the released-claim blocker.
      return { type: 'session_taken_over' }
    case 'purchase_claim_released':
      return { type: 'released_session' }
    case 'session_expired':
    case 'expired':
      return { type: 'session_expired' }
    case 'takeover_prompt':
      // The "Your paid session is in use elsewhere" prompt is on screen;
      // emit purchase_in_use so consumers can see the takeover prompt.
      return { type: 'purchase_in_use' }
    case 'request_timeout':
      return { type: 'admission_timeout' }
    case 'server_error':
      return { type: 'admission_server_error' }
    case 'request_refused':
      return { type: 'admission_refused' }
    case 'request_failed':
      return { type: 'admission_failed' }
    default:
      return { type: 'admission_error', code: status }
  }
}

/**
 * Server session gate → blocker fact. The takeover reading of
 * session_superseded is its own session_taken_over blocker; refunded start
 * and closed-session readings get session_superseded with the reason. A
 * withdrawn model keeps the session and is a request-only error banner, so it
 * has no admission blocker.
 */
export function admissionBlockerForGate(
  kind: string,
  supersededReason?: string,
): AdmissionBlocker | null {
  switch (kind) {
    case 'session_expired':
      return { type: 'session_expired' }
    case 'waiting_room_required':
      return { type: 'waiting_room_required' }
    case 'session_model_mismatch':
      return { type: 'session_model_mismatch' }
    case 'session_superseded':
      if (supersededReason === undefined || supersededReason === 'taken_over') {
        return { type: 'session_taken_over' }
      }
      return {
        type: 'session_superseded',
        reason:
          supersededReason === 'refunded_start'
            ? 'refunded_start'
            : 'session_closed',
      }
    case 'waiting_room_queued':
      return { type: 'waiting_room_queued' }
    case 'model_unavailable':
      return null
    default:
      return { type: 'admission_error', code: kind }
  }
}

/** Publishes a blocker to the active session; false when none/not active. */
export function publishAdmissionBlocker(
  blocker: AdmissionBlocker | null,
): boolean {
  if (!blocker) return false
  return publishLifecycleV2(blocker as LifecycleV2Draft)
}

/** Clears the active admission blocker when its modal is dismissed/resolved. */
export function publishAdmissionDismissed(): boolean {
  return publishLifecycleV2({ type: 'admission_dismissed' })
}

/** Full payload key: type plus `reason` or `code` when the blocker has one. */
function blockerKey(blocker: AdmissionBlocker | null): string | null {
  if (!blocker) return null
  if ('reason' in blocker) return `${blocker.type}:${blocker.reason}`
  if ('code' in blocker) return `${blocker.type}:${blocker.code}`
  return blocker.type
}

/**
 * Advances the blocker published by one source as its failed status changes.
 * Only a genuinely identical blocker payload (type plus `reason` or `code`)
 * is suppressed. When the payload differs, the old blocker is dismissed and
 * the new one published, so the stream never keeps a stale `reason`/`code`.
 * `previous` is only the blocker this source actually published, so clearing
 * it never dismisses a different active blocker.
 */
export function syncAdmissionBlocker(
  previous: AdmissionBlocker | null,
  failedStatus: string | undefined,
): AdmissionBlocker | null {
  const next = admissionBlockerForStatus(failedStatus)
  const previousKey = blockerKey(previous)
  const nextKey = blockerKey(next)
  if (previous && previousKey !== nextKey) publishAdmissionDismissed()
  if (!next) return null
  if (previousKey === nextKey) return previous
  return publishAdmissionBlocker(next) ? next : null
}
