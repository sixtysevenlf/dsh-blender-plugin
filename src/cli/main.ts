#!/usr/bin/env node
import { runCli } from '#cli-command'

const result = await runCli(process.argv.slice(2))
if (result.stdout) process.stdout.write(result.stdout)
if (result.stderr) process.stderr.write(result.stderr)
process.exitCode = result.exitCode
// Session shutdown already flushed stdout. Some tools can still be settling after abort.
if (result.sessionEnded) process.exit(result.exitCode)
