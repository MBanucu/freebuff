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
    case 'paywall':
      return { type: 'hours_paywall' }
    case 'superseded':
    case 'purchase_claim_released':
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

/** Clears the active admission blocker when its modal is dismissed/resolved. */
export function publishAdmissionDismissed(): boolean {
  return publishLifecycleV2({ type: 'admission_dismissed' })
}

/**
 * Advances the blocker published by one source as its failed status changes.
 * Two statuses that map to the same blocker kind do not dismiss and republish,
 * so there is no transient idle and no duplicate block. `previous` is only the
 * blocker this source actually published, so clearing it never dismisses a
 * different active blocker.
 */
export function syncAdmissionBlocker(
  previous: AdmissionBlocker | null,
  failedStatus: string | undefined,
): AdmissionBlocker | null {
  const next = admissionBlockerForStatus(failedStatus)
  const previousKind = previous?.type ?? null
  const nextKind = next?.type ?? null
  if (previous && previousKind !== nextKind) publishAdmissionDismissed()
  if (!next) return null
  if (previousKind === nextKind) return previous
  return publishAdmissionBlocker(next) ? next : null
}
