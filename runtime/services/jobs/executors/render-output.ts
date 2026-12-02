// issue #99: `output` used to be one string doing two jobs.
//
// Blender reads it as a render template (`//render/frame_####` — relative to the
// .blend file, `#` marks the frame number). The executor read the same string as
// a host path: it ran path.dirname() on it and mkdir'ed the result, so on win32
// `//render/frame_####` became "/" and the job died with EPERM on C:\ — reported
// as blender_exe_missing, which sent everyone to the wrong place.
//
// This module is the single resolution step: it returns the exact string Blender
// must receive and the host directory the collector walks, and it refuses
// combinations where those two cannot be the same directory.
import fs from 'node:fs'
import path from 'node:path'
import { IS_WIN } from '../../../config/platform.js'

const CONTRACT_FIX =
  'Pass output as an absolute host path (D:/out/frame_####) or as "//relative/to/the.blend" (//render/frame_####), and leave outdir unset or equal to that directory.'
const WRITE_FIX =
  'Make the output directory writable (or point output at a writable directory) and resubmit.'

export class RenderOutputError extends Error {
  readonly code = 'render_output_invalid'
  readonly fix: string
  constructor(message: string, fix: string = CONTRACT_FIX) {
    super(message)
    this.name = 'RenderOutputError'
    this.fix = fix
  }
}

export interface RenderOutputRequest {
  file?: unknown
  output?: unknown
  outdir?: unknown
  /** Where a job without an explicit output writes: a persistent, host-side directory. */
  fallbackDir: string
  /** Host path -> Blender-visible path (defaults to identity). */
  mapPath?: (p: string) => string
}

export interface RenderOutputPlan {
  /** Handed to Blender verbatim (mapped to the Blender-side form when absolute). */
  blenderOutput: string
  /** Host-form directory whose contents the job collects as artifacts. */
  hostOutdir: string
}

const str = (value: unknown): string => (value === undefined || value === null ? '' : String(value))
const stripSep = (p: string): string => p.replace(/[\\/]+$/, '')
const withSep = (p: string, mapPath: (p: string) => string): string => mapPath(p) + '/'
const isAbsoluteHost = (p: string): boolean =>
  path.isAbsolute(p) || /^[A-Za-z]:[\\/]/.test(p) || p.slice(0, 2) === '\\\\'

function ensureHostDir(dir: string): void {
  try {
    fs.mkdirSync(dir, { recursive: true })
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    throw new RenderOutputError(
      'cannot create the render output directory ' + dir + ': ' + msg,
      WRITE_FIX,
    )
  }
}

/**
 * `//render/frame_####` -> `<dir of the .blend>/render`; `//render/` -> `<dir of
 * the .blend>/render`. The template is handed to Blender untouched either way.
 * Only a trailing separator means "this is the directory itself" — anything
 * else ends in a file-name prefix that Blender pads with the frame number.
 */
function relativePlan(output: string, file: string): RenderOutputPlan {
  if (!file.trim())
    throw new RenderOutputError(
      'output="' +
        output +
        '" is relative to the .blend file, but params.file is empty. ' +
        'Pass file=<absolute path to the .blend>, or use an absolute output path.',
    )
  if (!isAbsoluteHost(file))
    throw new RenderOutputError(
      'output="' +
        output +
        '" is relative to the .blend file, but params.file is relative ("' +
        file +
        '"). Pass an absolute path to the .blend, or use an absolute output path.',
    )
  const blendDir = path.dirname(file)
  const dirOnly = /[\\/]$/.test(output)
  const parts = output
    .slice(2)
    .split(/[\\/]+/)
    .filter(Boolean)
  // "//render/" already names the directory; "//render/frame_####" ends in a
  // file-name prefix, so its last segment is not a directory level.
  if (!dirOnly) parts.pop()
  return {
    blenderOutput: output,
    hostOutdir: parts.length ? path.join(blendDir, ...parts) : blendDir,
  }
}

function absolutePlan(output: string, mapPath: (p: string) => string): RenderOutputPlan {
  if (!isAbsoluteHost(output))
    throw new RenderOutputError(
      'output="' +
        output +
        '" is neither an absolute path nor a "//path" relative to the ' +
        '.blend file. Use "D:/out/frame_####", "/abs/out/frame_####", or "//render/frame_####".',
    )
  // Only a trailing separator claims the string is a directory. Anything else
  // (frame_####, frame-, frame) is a file prefix: Blender appends the frame
  // number, so the collector walks its parent directory — never the prefix.
  if (!/[\\/]$/.test(output))
    return { blenderOutput: mapPath(output), hostOutdir: path.dirname(output) }
  const dir = stripSep(output)
  return { blenderOutput: withSep(dir, mapPath), hostOutdir: dir }
}

function sameDir(a: string, b: string): boolean {
  const norm = (p: string): string => (IS_WIN ? path.resolve(p).toLowerCase() : path.resolve(p))
  return norm(a) === norm(b)
}

/** `outdir` may only confirm where `output` already points: the collector walks one directory. */
function reconcile(plan: RenderOutputPlan, outdir: string): RenderOutputPlan {
  if (!outdir) return plan
  const wanted = stripSep(outdir)
  if (!sameDir(wanted, plan.hostOutdir))
    throw new RenderOutputError(
      'outdir="' +
        outdir +
        '" and output resolve to different directories ("' +
        wanted +
        '" vs "' +
        plan.hostOutdir +
        '"). The job collects artifacts from one directory, so they must agree: ' +
        'drop outdir and let output decide, or point both at the same directory.',
    )
  return { ...plan, hostOutdir: wanted }
}

export function resolveRenderOutput(req: RenderOutputRequest): RenderOutputPlan {
  const mapPath = req.mapPath || ((p: string): string => p)
  const output = str(req.output).trim()
  const outdir = str(req.outdir).trim()
  const plan = !output
    ? {
        blenderOutput: withSep(stripSep(outdir) || req.fallbackDir, mapPath),
        hostOutdir: stripSep(outdir) || req.fallbackDir,
      }
    : output.startsWith('//')
      ? relativePlan(output, str(req.file))
      : absolutePlan(output, mapPath)
  const resolved = reconcile(plan, outdir)
  ensureHostDir(resolved.hostOutdir)
  return resolved
}
