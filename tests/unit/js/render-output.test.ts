import { afterAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  RenderOutputError,
  resolveRenderOutput,
} from '../../../runtime/services/jobs/executors/render-output.js'
import { blenderPath } from '../../../runtime/config/platform.js'

// issue #99: one parameter served two file systems. `//render/frame_####` is a
// Blender-relative template, but the executor ran path.dirname() on it and then
// mkdir'ed the result ("//render/frame_####" -> "/" on win32 -> EPERM C:\). The
// contract below keeps both halves explicit: the string Blender sees, and the
// host directory the collector walks.

const roots: string[] = []
function scratch(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-render-out-'))
  roots.push(dir)
  return dir
}
afterAll(() => {
  for (const dir of roots) fs.rmSync(dir, { recursive: true, force: true })
})

const blend = (dir: string): string => path.join(dir, 'scene.blend')

describe('resolveRenderOutput', () => {
  it('treats //render/ as the directory itself, not as a file prefix', () => {
    const dir = scratch()
    const plan = resolveRenderOutput({
      file: blend(dir),
      output: '//render/',
      fallbackDir: path.join(dir, 'fallback'),
    })
    expect(plan.blenderOutput).toBe('//render/')
    expect(plan.hostOutdir).toBe(path.join(path.dirname(blend(dir)), 'render'))
    expect(fs.existsSync(plan.hostOutdir)).toBe(true)
  })

  it('resolves a // template against the .blend directory and keeps it verbatim', () => {
    const dir = scratch()
    const plan = resolveRenderOutput({
      file: blend(dir),
      output: '//render/frame_####',
      fallbackDir: path.join(dir, 'fallback'),
    })
    expect(plan.blenderOutput).toBe('//render/frame_####')
    expect(plan.hostOutdir).toBe(path.join(dir, 'render'))
    expect(fs.statSync(plan.hostOutdir).isDirectory()).toBe(true)
  })

  it('treats a bare // name as living next to the .blend file', () => {
    const dir = scratch()
    const plan = resolveRenderOutput({
      file: blend(dir),
      output: '//frame_####',
      fallbackDir: path.join(dir, 'fallback'),
    })
    expect(plan.hostOutdir).toBe(dir)
  })

  it('rejects a // template without a scene file', () => {
    const dir = scratch()
    expect(() =>
      resolveRenderOutput({ file: '', output: '//render/frame_####', fallbackDir: dir }),
    ).toThrow(RenderOutputError)
    expect(() =>
      resolveRenderOutput({ file: '', output: '//render/frame_####', fallbackDir: dir }),
    ).toThrow(/file/)
  })

  it('rejects a // template with a relative scene file', () => {
    const dir = scratch()
    expect(() =>
      resolveRenderOutput({ file: 'scene.blend', output: '//render/frame_####', fallbackDir: dir }),
    ).toThrow(/absolute/)
  })

  it('rejects a plain relative output instead of guessing a directory', () => {
    const dir = scratch()
    const err = (() => {
      try {
        resolveRenderOutput({
          file: blend(dir),
          output: 'render/frame_####',
          fallbackDir: dir,
        })
        return null
      } catch (e) {
        return e as RenderOutputError
      }
    })()
    expect(err).toBeInstanceOf(RenderOutputError)
    expect(err && err.code).toBe('render_output_invalid')
    expect(String(err && err.message)).toContain('render/frame_####')
    expect(String(err && err.message)).toContain('//')
  })

  it('gives an absolute directory output exactly one separator', () => {
    const dir = scratch()
    const out = path.join(dir, 'out')
    const plan = resolveRenderOutput({ file: blend(dir), output: out + '/', fallbackDir: dir })
    expect(plan.hostOutdir).toBe(out)
    expect(plan.blenderOutput).toBe(blenderPath(out, null, false) + '/')
    expect(fs.statSync(out).isDirectory()).toBe(true)
  })

  it('leaves an absolute frame template without a trailing separator', () => {
    const dir = scratch()
    const template = path.join(dir, 'out', 'frame_####')
    const plan = resolveRenderOutput({ file: blend(dir), output: template, fallbackDir: dir })
    expect(plan.hostOutdir).toBe(path.join(dir, 'out'))
    expect(plan.blenderOutput).toBe(blenderPath(template, null, false))
  })

  it('rejects an outdir that contradicts the output directory, naming both', () => {
    const dir = scratch()
    const other = path.join(dir, 'other')
    fs.mkdirSync(other, { recursive: true })
    const err = (() => {
      try {
        resolveRenderOutput({
          file: blend(dir),
          output: '//render/frame_####',
          outdir: other,
          fallbackDir: dir,
        })
        return null
      } catch (e) {
        return e as RenderOutputError
      }
    })()
    expect(err).toBeInstanceOf(RenderOutputError)
    expect(String(err && err.message)).toContain(other)
    expect(String(err && err.message)).toContain(path.join(dir, 'render'))
  })

  it('accepts an outdir that agrees with the output directory', () => {
    const dir = scratch()
    const plan = resolveRenderOutput({
      file: blend(dir),
      output: '//render/frame_####',
      outdir: path.join(dir, 'render'),
      fallbackDir: dir,
    })
    expect(plan.hostOutdir).toBe(path.join(dir, 'render'))
  })

  it('falls back to the job directory when no output is given', () => {
    const dir = scratch()
    const fallback = path.join(dir, 'renders', 'job1')
    const plan = resolveRenderOutput({ file: blend(dir), fallbackDir: fallback })
    expect(plan.hostOutdir).toBe(fallback)
    expect(plan.blenderOutput).toBe(blenderPath(fallback, null, false) + '/')
    expect(fs.statSync(fallback).isDirectory()).toBe(true)
  })

  it('reports the directory and the OS error when it cannot be created', () => {
    const dir = scratch()
    const blocker = path.join(dir, 'blocker')
    fs.writeFileSync(blocker, 'not a directory', 'utf8')
    const target = path.join(blocker, 'sub', 'frame_####')
    const err = (() => {
      try {
        resolveRenderOutput({ file: blend(dir), output: target, fallbackDir: dir })
        return null
      } catch (e) {
        return e as RenderOutputError
      }
    })()
    expect(err).toBeInstanceOf(RenderOutputError)
    expect(err && err.code).toBe('render_output_invalid')
    expect(String(err && err.message)).toContain(path.join(blocker, 'sub'))
    expect(String(err && err.message)).toMatch(/ENOTDIR|EEXIST|EPERM|EACCES|ENOENT/)
    expect(String(err && err.fix)).toMatch(/writ/)
  })
})
