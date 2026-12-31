import os from 'node:os'
import path from 'node:path'

/**
 * Resolve all paths used by the standalone Freebuff memory plugin.
 *
 * The plugin is installation-local:
 * - Freebuff's config directory is FREEBUFF_CONFIG_DIR (absolute) or
 *   ~/.config/manicode-<env> on non-prod builds and ~/.config/manicode on prod
 *   (matching cli/src/utils/config-dir.ts). The store lives in its own
 *   `memory/` subdirectory so credentials and transcripts are never mixed in.
 * - Freebuff loads a single user knowledge file from $HOME: ~/.AGENTS.md
 *   (fallback ~/.CLAUDE.md). We only manage ~/.AGENTS.md.
 */
export function resolvePaths(env = process.env, homeDir = os.homedir()) {
  const configured = env.FREEBUFF_CONFIG_DIR
  if (configured && !path.isAbsolute(configured)) {
    throw new Error(
      'FREEBUFF_CONFIG_DIR must be an absolute path so memory files are not written relative to the current project.',
    )
  }
  const cbEnv = env.NEXT_PUBLIC_CB_ENVIRONMENT
  const defaultConfigDirName =
    'manicode' + (cbEnv && cbEnv !== 'prod' ? `-${cbEnv}` : '')
  const configDir =
    configured || path.join(homeDir, '.config', defaultConfigDirName)
  const memoryDir = env.FREEBUFF_MEMORY_DIR || path.join(configDir, 'memory')
  const homeKnowledgePath =
    env.FREEBUFF_MEMORY_HOME_AGENTS || path.join(homeDir, '.AGENTS.md')
  const projectsDir = path.join(configDir, 'projects')
  const pluginInstallDir = path.join(configDir, 'plugins', 'freebuff-memory')

  return {
    homeDir,
    configDir,
    memoryDir,
    projectsDir,
    pluginInstallDir,
    homeKnowledgePath,
    files: {
      memory: path.join(memoryDir, 'memory.json'),
      candidates: path.join(memoryDir, 'candidates.json'),
      state: path.join(memoryDir, 'state.json'),
      config: path.join(memoryDir, 'config.json'),
      audit: path.join(memoryDir, 'audit.jsonl'),
      evaluations: path.join(memoryDir, 'evaluations.json'),
      diagnostics: path.join(memoryDir, 'diagnostics.json'),
      lock: path.join(memoryDir, '.lock'),
    },
  }
}
