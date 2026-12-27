/**
 * Admission blocker mappings for lifecycle v2.
 *
 * One source per failure: the admission hook reports modal failures, and the
 * gate-error handler reports server session gates. The authority ignores a
 * second blocker while one is active, so a failure seen by both layers emits
 * only one blocker.
 */

import { publishLifecycleV2 } from './v2-session'
import type { LifecycleV2Draft } from './v2-authority'

export type AdmissionBlocker = Extract<
  LifecycleV2Draft,
  | { type: 'released_session' }
  | { type: 'hours_paywall' }
  | { type: 'admission_error' }
  | { type: 'session_expired_error' }
>

/** Admission UI failure status → blocker fact. */
export function admissionBlockerForStatus(
  status: string | undefined,
): AdmissionBlocker | null {
  if (!status) return null
  switch (status) {
    case 'rate_limited':
    case 'paywall':
      return { type: 'hours_paywall' }
    case 'superseded':
      return { type: 'released_session' }
    case 'session_expired':
    case 'expired':
      return { type: 'session_expired_error' }
    default:
      return { type: 'admission_error' }
  }
}

/**
 * Server session gate → blocker fact. Only the takeover reading of
 * session_superseded is the released-session modal; refunded start and
 * closed-session readings end the session and report expiry. A withdrawn
 * model keeps the session and is a request-only error banner, so it has no
 * admission blocker.
 */
export function admissionBlockerForGate(
  kind: string,
  supersededReason?: string,
): AdmissionBlocker | null {
  switch (kind) {
    case 'session_expired':
    case 'waiting_room_required':
    case 'session_model_mismatch':
      return { type: 'session_expired_error' }
    case 'session_superseded':
      return supersededReason === 'taken_over' || supersededReason === undefined
        ? { type: 'released_session' }
        : { type: 'session_expired_error' }
    case 'waiting_room_queued':
      return { type: 'admission_error' }
    case 'model_unavailable':
      return null
    default:
      return { type: 'admission_error' }
  }
}

/** Publishes a blocker to the active session; false when none/not active. */
export function publishAdmissionBlocker(
  blocker: AdmissionBlocker | null,
): boolean {
  if (!blocker) return false
  return publishLifecycleV2(blocker)
}
