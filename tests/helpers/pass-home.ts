import os from 'node:os'

// The render-pass test needs DSH_BLENDER_HOME set before any runtime module is
// evaluated, because those modules resolve the home once at import time.
//
// This runs as an ordinary module import (the test file imports it first)
// rather than vi.hoisted(): vi.hoisted executes before the test file's imports
// are initialized, so touching an imported `os` binding there throws
// "Cannot access '__vi_import_1__' before initialization" on Linux, where
// neither TEMP nor TMPDIR is set and the `||` chain reaches os.tmpdir().
const base = process.env.TEMP || process.env.TMPDIR || os.tmpdir()
export const PASS_HOME = String(base).replace(/[\\/]+$/, '') + '/dsh-pass-home-test'
process.env.DSH_BLENDER_HOME = PASS_HOME
