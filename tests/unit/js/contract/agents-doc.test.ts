import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import {
  brokenRelativeLinks,
  hasCjk,
  lineCount,
  proseOnly,
  readText,
  repoPath,
} from '../../../helpers/docs'

const AGENTS = readText('AGENTS.md')
const PR_TEMPLATE_DIR = '.github/PULL_REQUEST_TEMPLATE'
const PR_TEMPLATES = ['bug_fix.md', 'feature.md', 'docs_update.md', 'refactor.md'].map((name) => ({
  name,
  path: PR_TEMPLATE_DIR + '/' + name,
  text: readText(PR_TEMPLATE_DIR + '/' + name),
}))
const TESTS_README = readText('tests/README.md')
const pkg = JSON.parse(readText('package.json'))
const scripts: Record<string, string> = pkg.scripts ?? {}

const AI_DOCS = [
  'AGENTS.md',
  'docs/architecture.md',
  '.github/PULL_REQUEST_TEMPLATE/bug_fix.md',
  '.github/PULL_REQUEST_TEMPLATE/feature.md',
  '.github/PULL_REQUEST_TEMPLATE/docs_update.md',
  '.github/PULL_REQUEST_TEMPLATE/refactor.md',
  'tests/README.md',
]

describe('AGENTS.md contract', () => {
  it('stays within the 120-line prose budget', () => {
    // The three generated count/version blocks are owned by gen-docs; the
    // budget covers the hand-written prose around them.
    const prose = AGENTS.replace(
      /<!-- dsh:counts:model:start -->[\s\S]*?<!-- dsh:counts:version:end -->\n?/,
      '',
    )
    expect(lineCount(prose)).toBeLessThanOrEqual(120)
  })

  it('keeps the required sections', () => {
    for (const heading of [
      '## 1. Commands',
      '## 2. Architecture map',
      '## 3. Hard rules',
      '## 4. Task routing',
      '## 5. Definition of done',
      '## 6. Disclosure',
      '## 7. Facts',
    ]) {
      expect(AGENTS).toContain(heading)
    }
    expect(AGENTS).toContain('single source')
  })

  it('documents build, typecheck, test, gate, and pack', () => {
    for (const command of [
      'npm run build',
      'npm run typecheck',
      'npm run test',
      'npm run gate',
      'npm pack',
    ]) {
      expect(AGENTS).toContain(command)
    }
  })

  it('only names scripts that exist, except rows marked planned', () => {
    const referenced = new Set(
      [...AGENTS.matchAll(/npm run ([a-z0-9:_-]+)/gi)].map((match) => match[1]),
    )
    expect(referenced.size).toBeGreaterThan(4)
    for (const name of referenced) {
      const line =
        AGENTS.split('\n').find((candidate) => candidate.includes('npm run ' + name)) ?? ''
      if (/planned/i.test(line)) continue
      expect(scripts, 'npm run ' + name + ' must exist in package.json').toHaveProperty([name])
    }
  })

  it('names only files and scripts that exist on disk', () => {
    const nodeRefs = [...AGENTS.matchAll(/node ([^\s`]+\.(?:mjs|js|ts))/g)].map((match) => match[1])
    expect(nodeRefs.length).toBeGreaterThan(0)
    for (const relative of nodeRefs) {
      expect(fs.existsSync(repoPath(relative)), relative + ' must exist').toBe(true)
    }
  })

  it('describes the current architecture by layer', () => {
    expect(AGENTS).toMatch(/^\|\s*Layer\s*\|\s*Path/m)
    for (const marker of [
      'src/index.ts',
      'src/tools/*',
      'runtime/http/*',
      'blender/python/dsh_blender_runtime',
      'blender/addon/dsh_blender_bridge/',
      'lib/',
    ]) {
      expect(AGENTS).toContain(marker)
    }
  })

  it('has no broken relative link', () => {
    expect(brokenRelativeLinks('AGENTS.md')).toEqual([])
  })

  it('does not reference deleted files or retired tools', () => {
    for (const deleted of ['CLAUDE.md', 'docs/engineering-principles.md']) {
      expect(AGENTS).not.toContain(deleted)
      expect(fs.existsSync(repoPath(deleted))).toBe(false)
    }
    expect(AGENTS).not.toContain('docs/refactor')
    expect(fs.existsSync(repoPath('docs/refactor'))).toBe(false)
    expect(AGENTS).not.toContain('blender_rt_pick')
  })

  it('discloses agent work in two places', () => {
    expect(AGENTS).toContain('AI-Assisted:')
    expect(AGENTS).toMatch(/\*\*Commit\*\*/)
    expect(AGENTS).toMatch(/\*\*Pull request\*\*/)
    expect(AGENTS).toMatch(/disclos/i)
  })
})

describe('architecture guide', () => {
  const ARCH = 'docs/architecture.md'

  it('is the only architecture guide and links the ADR index', () => {
    expect(fs.existsSync(repoPath(ARCH))).toBe(true)
    expect(fs.existsSync(repoPath('docs/architecture'))).toBe(false)
    const adrIndex = repoPath('docs/adr/README.md')
    expect(fs.existsSync(adrIndex)).toBe(true)
    const adrSlugs = [
      '0001-ownership-directories',
      '0002-contracts-source-derived-generated',
      '0003-composition-root',
      '0004-request-context-gate-failure',
      '0005-jobs-single-owner',
      '0006-python-kernel-workflow-domains',
      '0007-addon-layers',
      '0008-host-supervisor-client',
      '0009-build-project-references',
      '0010-test-layers-single-gate',
      '0011-declarations-not-runtime',
      '0012-migration-one-boundary',
      '0013-version-and-compatibility',
      '0014-language-boundary-messages',
      '0015-blender-layout-package-name',
    ]
    const index = readText('docs/adr/README.md')
    for (const slug of adrSlugs) {
      expect(fs.existsSync(repoPath('docs/adr/' + slug + '.md')), slug).toBe(true)
      expect(index, 'docs/adr/README.md must link ' + slug).toContain(slug)
    }
    expect(readText(ARCH)).toContain('adr/README.md')
    expect(readText('README.md')).toContain('docs/architecture.md')
  })

  it('covers the system, boundaries, build, tests, and invariants', () => {
    const text = readText(ARCH)
    for (const heading of [
      '## 1. System shape',
      '## 2. Host plugin',
      '## 3. Backend runtime',
      '## 4. Python domain library',
      '## 5. Blender addon',
      '## 6. Build, package, and release',
      '## 7. Test layers',
      '## 8. Quality gates and invariants',
      '## 9. Key choices and consequences',
      '## 10. How to change safely',
    ]) {
      expect(text, ARCH + ' must contain ' + heading).toContain(heading)
    }
    for (const fact of [
      '6 tools',
      '37 planning families',
      '246 operations',
      '25 addon commands',
      '29 HTTP routes',
      'protocol 13',
    ]) {
      expect(text).toContain(fact)
    }
  })

  it('has no broken relative links', () => {
    expect(brokenRelativeLinks(ARCH)).toEqual([])
  })

  it('documents the asset family, root delivery and selection contract', () => {
    const contract = readText('docs/宿主集成-接口契约-v2.3增补.md')
    const config = readText('docs/配置参考.md')
    const guide = readText('docs/操作教程.md')
    const matrix = readText('tests/BEHAVIOR_MATRIX.md')
    const ai = readText('docs/AI-安装提示词.md')
    const zhSecurity = readText('docs/zh/SECURITY.md')
    for (const needle of [
      'asset_save',
      'asset_list',
      'asset_get',
      'asset_import',
      'asset_selftest',
      'asset_help',
      'AssetRef',
      'asset_not_local',
      'temp_cleanup_failed',
      'kind=asset',
      'assets.root',
      'assetLibraryDir',
      'DSH_ASSET_ROOT',
      '36',
    ]) {
      expect(readText(ARCH), 'architecture asset docs: ' + needle).toContain(needle)
    }
    for (const needle of [
      '37 family / 246 op',
      'assets.root',
      'assetLibraryDir',
      'SaveTarget',
      'current_file',
      'temp_cleanup_failed',
      'asset_not_local',
    ]) {
      expect(config, 'config asset docs: ' + needle).toContain(needle)
    }
    for (const needle of ['asset_save', 'asset_selftest', 'DSH Assets', 'dry_run']) {
      expect(guide, 'guide asset docs: ' + needle).toContain(needle)
    }
    for (const needle of [
      'OP-asset-save',
      'OP-asset-help',
      'kind=asset',
      'temp_cleanup_failed',
      'assets.root',
    ]) {
      expect(matrix, 'matrix asset docs: ' + needle).toContain(needle)
    }
    expect(ai).toContain('37 family / 246 op')
    expect(ai.toLowerCase()).not.toContain('addon v2.1.1')
    expect(zhSecurity).toContain('DSH Blender Bridge` v2.2.0 / protocol 13')
    expect(contract).toContain('## §S8')
    expect(contract).toContain('invalid_asset_selection')
  })
})

describe('pull request templates', () => {
  it('replaces the single template with a typed chooser set', () => {
    expect(fs.existsSync(repoPath('.github/pull_request_template.md'))).toBe(false)
    expect(fs.existsSync(repoPath(PR_TEMPLATE_DIR))).toBe(true)
    expect(PR_TEMPLATES.map((template) => template.name).sort()).toEqual([
      'bug_fix.md',
      'docs_update.md',
      'feature.md',
      'refactor.md',
    ])
  })

  it.each(PR_TEMPLATES)('$name carries the common review fields', ({ text }) => {
    for (const heading of [
      '## Summary',
      '## Task',
      '## Scope',
      '## Behavior matrix row',
      '## Test evidence',
      '## Build and packaging evidence',
      '## Risk',
      '## Rollback',
      '## Disclosure',
      '## Checklist',
    ]) {
      expect(text).toContain(heading)
    }
  })

  it.each(PR_TEMPLATES)('$name links to the shared rules instead of restating them', ({ text }) => {
    expect(text).toContain('AGENTS.md')
    expect(text).toContain('§1')
    expect(text).toContain('§6')
  })

  it('keeps the type-specific sections', () => {
    const byName = Object.fromEntries(PR_TEMPLATES.map(({ name, text }) => [name, text]))
    expect(byName['bug_fix.md']).toContain('## Reproduction')
    expect(byName['feature.md']).toContain('## Motivation')
    expect(byName['docs_update.md']).toContain('## Docs changed')
    expect(byName['refactor.md']).toContain('## No behavior change')
  })
})

describe('tests README', () => {
  it('stays within the 140-line budget and describes four layers', () => {
    // Install smoke and Gate rows added mandated sections after the original 120.
    expect(lineCount(TESTS_README)).toBeLessThanOrEqual(140)
    for (const layer of ['Unit', 'Contract', 'Integration', 'End-to-end']) {
      expect(TESTS_README).toContain(layer)
    }
  })

  it('has no broken relative link', () => {
    expect(brokenRelativeLinks('tests/README.md')).toEqual([])
  })
})

describe('current modeling documentation', () => {
  it('lists the conditional modeling directory and the correct action counts on both platforms', () => {
    const actions = JSON.parse(readText('contracts/source/modeling.json')).actions as Array<{
      owner: string
    }>
    const count = (owner: string) => actions.filter((action) => action.owner === owner).length
    const tiers = `${count('H')} H + ${count('P')} P + ${count('C')} C`
    for (const file of [
      'README.md',
      'docs/zh/README.md',
      'docs/操作教程.md',
      'docs/architecture.md',
      'tests/README.md',
      'CHANGELOG.md',
    ]) {
      const content = readText(file)
      expect(content.includes(tiers), file + ' / ' + tiers).toBe(true)
      expect(content.includes('modeling_box_create'), file).toBe(true)
      expect(content.includes(String(actions.length)), file).toBe(true)
      expect(content.includes('8.3'), file).toBe(true)
    }
    expect(AGENTS).not.toContain('declaration-only action (such as `modeling_box_create`)')
  })
})

describe('AI documentation language', () => {
  it('is English-only outside code and links', () => {
    for (const doc of AI_DOCS) {
      const prose = proseOnly(readText(doc))
      expect(hasCjk(prose), doc + ' must be English-only').toBe(false)
    }
  })
})
