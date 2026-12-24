import { createRequire } from 'module'

import { Argument, Command } from 'commander'

import { getCliEnv } from './utils/env'

const require = createRequire(import.meta.url)

export type ParsedArgs = {
  command?: string
  continue: boolean
  continueId?: string | null
  cwd?: string
  /** Load repository `.agents` content without the trust prompt (CI opt-in). */
  trustAgents: boolean
  /** Launch a Freebuff session on this model without opening the /model picker.
   *  Accepts the same identifiers the picker uses: a catalog row key
   *  (e.g. m-9a7e098cc1), a compiled model id (e.g. deepseek/deepseek-v4-flash-fast),
   *  or a display name (e.g. "Solar Pro 4", "DeepSeek V4.1 Flash Fast"). For display
   *  names and compiled ids the client matches an exact value first, then a
   *  case-insensitive match against the rows this viewer may list, and only once the
   *  directory is known. A value that matches no model this viewer can pick is an
   *  error, not a silent fallback.
   *
   *  This is a one-run override: it sets hasExplicitPick so the server-driven
   *  default (freebuffDefaultModelForSession) does not replace it, and it does NOT
   *  read or write settings.json (freebuffModelKey / freebuffModel). A later plain
   *  `freebuff` launch keeps the previously saved model.
   */
  model?: string
}

export function loadPackageVersion(): string {
  const env = getCliEnv()
  if (env.CODEBUFF_CLI_VERSION) {
    return env.CODEBUFF_CLI_VERSION
  }

  try {
    const pkg = require('../package.json') as { version?: string }
    if (pkg.version) {
      return pkg.version
    }
  } catch {
    // Continue to dev fallback
  }

  return 'dev'
}

export function parseArgs({
  argv = process.argv,
  version = loadPackageVersion(),
}: {
  argv?: string[]
  version?: string
} = {}): ParsedArgs {
  const program = new Command()

  program
    .name('freebuff')
    .description('Freebuff - Free AI coding assistant')
    .version(version, '-v, --version', 'Print the CLI version')
    .option(
      '--continue [conversation-id]',
      'Continue from a previous conversation (optionally specify a conversation id)',
    )
    .option(
      '--cwd <directory>',
      'Set the working directory (default: current directory)',
    )
    .option(
      '--trust-agents',
      "Load this repository's .agents files and mcp.json without asking (for CI)",
    )
    .option(
      '--model <value>',
      'Launch Freebuff on this model without the /model picker (catalog key, compiled id, or display name)',
    )
    .addArgument(
      new Argument('[command]', 'Command to run: login, doctor, or /import to review your local setup').choices(['login', 'doctor', '/import']),
    )
    .helpOption('-h, --help', 'Show this help message')

  program.parse(argv)

  const options = program.opts()
  const args = program.args

  const continueFlag = options.continue

  return {
    command: args[0],
    continue: Boolean(continueFlag),
    continueId:
      typeof continueFlag === 'string' && continueFlag.trim().length > 0
        ? continueFlag.trim()
        : null,
    cwd: options.cwd,
    trustAgents: Boolean(options.trustAgents),
    model: options.model ?? undefined,
  }
}
