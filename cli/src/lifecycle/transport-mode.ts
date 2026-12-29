/**
 * Selects the lifecycle socket transport mode from the launch environment.
 *
 * The socket transport exists only when `FREEBUFF_LIFECYCLE_SOCKET` is set.
 * With a socket, lifecycle v2 is the default and `FREEBUFF_LIFECYCLE_V2=0`
 * explicitly selects the legacy v1 NDJSON socket transport instead.
 */
export type LifecycleTransportMode = 'none' | 'v1' | 'v2'

type LifecycleEnv = Record<string, string | undefined>

export function lifecycleSocketPath(
  env: LifecycleEnv = process.env,
): string | undefined {
  const socketPath = env.FREEBUFF_LIFECYCLE_SOCKET
  return socketPath !== undefined && socketPath.length > 0
    ? socketPath
    : undefined
}

export function lifecycleTransportMode(
  env: LifecycleEnv = process.env,
): LifecycleTransportMode {
  if (!lifecycleSocketPath(env)) return 'none'
  return env.FREEBUFF_LIFECYCLE_V2 === '0' ? 'v1' : 'v2'
}
