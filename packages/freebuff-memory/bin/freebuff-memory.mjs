#!/usr/bin/env node
import { runCli } from '../src/cli.mjs'

runCli().then((code) => {
  process.exitCode = code
}).catch((error) => {
  process.stderr.write(`Error: ${error?.stack || error}\n`)
  process.exitCode = 1
})
