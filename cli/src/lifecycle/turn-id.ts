/**
 * Lifecycle turn ids are distinct from AI message ids and run owner ids.
 * They are minted once when a prompt is accepted and kept through queueing,
 * requeue and every attempt of the same user prompt.
 */
export function mintTurnId(): string {
  return crypto.randomUUID()
}

/** Uses the accepted id when present; mints a new one for direct sends. */
export function resolveTurnId(turnId?: string): string {
  return turnId && turnId.length > 0 ? turnId : mintTurnId()
}
