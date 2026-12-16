import { describe, expect, it } from 'vitest'
import { readText } from '../../../helpers/docs'

/**
 * Durable checks for the v3.2 profile/port/reconnect documentation.
 * Each assertion names a concrete paragraph or section so removing or
 * softening a key documented guarantee makes this test fail.
 */
function section(text: string, heading: string): string {
  const lines = text.split(/\r?\n/)
  const start = lines.findIndex((line) => line.trim() === heading.trim())
  expect(start, `missing heading: ${heading}`).toBeGreaterThanOrEqual(0)
  const level = (lines[start].match(/^#+/) || [''])[0].length
  let end = lines.length
  for (let index = start + 1; index < lines.length; index += 1) {
    const match = lines[index].match(/^(#+)\s+/)
    if (match && match[1].length <= level) {
      end = index
      break
    }
  }
  return lines.slice(start, end).join('\n')
}

function expectAll(haystack: string, needles: readonly string[], label: string) {
  for (const needle of needles) {
    expect(haystack.includes(needle), `${label} must document: ${needle}`).toBe(true)
  }
}

const CONFIG = readText('docs/配置参考.md')
const GUIDE = readText('docs/操作教程.md')
const ARCH = readText('docs/architecture.md')
const VISION = readText('docs/vision-custom-backend.md')
const CONTRACT = readText('docs/宿主集成-接口契约-v2.3增补.md')
const README = readText('README.md')
const ZH_README = readText('docs/zh/README.md')
const SECURITY = readText('SECURITY.md')
const ZH_SECURITY = readText('docs/zh/SECURITY.md')
const LLMS = readText('llms.txt')
const ADDON = readText('blender/addon/README.md')
const ADDON_ZH = readText('blender/addon/README.zh.md')
const MATRIX = readText('tests/BEHAVIOR_MATRIX.md')
const MIGRATIONS = readText('MIGRATIONS.md')
const CHANGELOG = readText('CHANGELOG.md')

describe('configuration reference (profile home, shared root, port, vision, migration)', () => {
  it('documents profile-private home and shared root precedence without moving profile home', () => {
    const body = section(CONFIG, '### 2.2 profile home、共享 root 与目录布局（3.2）')
    expectAll(
      body,
      [
        'DSH_BLENDER_HOME',
        'DSH_BLENDER_PROFILE_HOME',
        'DSH_BLENDER_SHARED_HOME',
        'DSH_HOME/dsh-blender/profiles/<encoded>-<hash8>',
        '不移动 profile home',
        '旧共享 home',
        '保留',
        '只读',
      ],
      'config §2.2',
    )
  })

  it('documents single-writer lock, hostId, registry and addon discovery', () => {
    const body = section(CONFIG, '### 2.2.2 单写者锁、hostId 与共享端点登记')
    expectAll(
      body,
      [
        '.dsh-blender-profile.lock',
        'profile_in_use',
        'DSH_HOST_ID',
        'processStartedAt',
        'host-<sha256(hostId)[:16]>.json',
        '127.0.0.1',
        '20 秒',
        '4096',
      ],
      'config §2.2.2',
    )
    const addon = section(CONFIG, '### 2.2.3 addon 发现、绑定与端口变化提示')
    expectAll(
      addon,
      [
        'DSHBB_GATEWAY_PORT',
        'gateway_port=0',
        'bound_host_id',
        'bound_port',
        'auto_follow',
        '默认关闭',
        '主线程',
        '不可变快照',
        '确认',
        '拒绝',
        '旧的非零 `gateway_port`',
      ],
      'config §2.2.3',
    )
  })

  it('documents one-time legacy config migration, doctor state and limits', () => {
    const body = section(CONFIG, '### 2.2.4 旧配置一次性迁移与 doctor')
    expectAll(
      body,
      [
        '.dsh-blender-config-migration.json',
        '端口/监听键',
        '不迁移',
        '旧文件不被改写',
        '修改或删除旧',
        'doctor',
        '重试',
      ],
      'config §2.2.4',
    )
    const limits = section(CONFIG, '### 2.2.5 显式 home 与 WSL 共享目录限制')
    expectAll(limits, ['DSH_BLENDER_HOME', '不执行迁移', 'WSL', '共享目录'], 'config §2.2.5')
  })

  it('documents the configuration-page port switch, hot restart, and switch errors', () => {
    const body = section(CONFIG, '### 6.1 配置页端口切换与热重启')
    expectAll(
      body,
      [
        '29877',
        'gateway-port-get',
        'gateway-port-set',
        '确认切换并停止会话',
        '不会自动恢复',
        'switch_in_progress',
        'switch_failed',
        '旧 Gateway',
        '新 Gateway',
        'boot guard',
        'host 崩溃',
        'Gateway 退出',
        'guard',
        '孤儿',
      ],
      'config §6.1',
    )
    expectAll(
      section(CONFIG, '### 6.2 Gateway 端口优先级与显式覆盖'),
      [
        'DSH_BLENDER_GATEWAY_PORT',
        'DSH_BLENDER_HTTP_PORT',
        'DSH_BLENDER_CONFIG',
        'profile home',
        '29877',
        '显式覆盖',
      ],
      'config §6.2',
    )
  })

  it('documents shared vision assets, profile runtime, YOLOv5 only and no auto download', () => {
    const body = section(CONFIG, '## 12. 视觉检测（DNN，实验性）')
    expectAll(
      body,
      [
        '<shared root>/vision/models/',
        '<profile home>/vision/runtime.json',
        '<shared root>/vision/install.lock',
        'yolov5n',
        'YOLOv5 only',
        '不自动下载',
        '显式确认',
        '复用',
        'profile',
        '旧共享视觉资产',
        '保留',
      ],
      'config §12',
    )
  })
})

describe('operation guide (first-run flow, hot port switch, migration, addon discovery)', () => {
  it('documents addon preferences, host binding and port-change prompt', () => {
    const body = section(GUIDE, '### 1.1 Blender 侧：装 addon 并 Connect')
    expectAll(
      body,
      [
        'Manual Gateway Port',
        '0 = unset',
        'bound_host_id',
        'bound_port',
        'auto_follow',
        '默认关闭',
        '发现的 hosts',
        '确认',
        '拒绝',
        '主线程',
      ],
      'guide §1.1',
    )
  })

  it('documents the profile port-switch UI flow and host crash behavior', () => {
    const body = section(GUIDE, '### 1.8 Gateway 端口切换（配置页，无需重载插件）')
    expectAll(
      body,
      [
        'DSH 设置 → Blender',
        'Plugins → 已安装 → dsh-blender-plugin → 配置',
        '确认切换并停止会话',
        '不会自动恢复',
        'switch_in_progress',
        'HTTP 409',
        '旧 Gateway',
        '新 Gateway',
        'boot guard',
        'host 崩溃',
        'Gateway 退出',
        'guard',
        '孤儿',
        '已停止会话',
      ],
      'guide §1.8',
    )
  })

  it('documents profile/shared roots, single-writer lock, migration and doctor', () => {
    const body = section(GUIDE, '### 5.6 profile home、共享 root、锁与旧配置迁移')
    expectAll(
      body,
      [
        'DSH_BLENDER_PROFILE_HOME',
        'DSH_BLENDER_SHARED_HOME',
        '不移动 profile home',
        '.dsh-blender-profile.lock',
        'profile_in_use',
        '.dsh-blender-config-migration.json',
        '端口/监听键',
        '旧文件',
        '修改或删除旧',
        'doctor',
        'WSL',
      ],
      'guide §5.6',
    )
  })

  it('updates selection troubleshooting and vision paths, removing old backend URL guidance', () => {
    const troubleshooting = section(GUIDE, '### 10.4 排错')
    expect(troubleshooting).not.toContain('DSH_BLENDER_BACKEND_URL')
    expect(troubleshooting).not.toContain('dshbb_backend_url')
    expectAll(troubleshooting, ['解析端口', '绑定', 'DSH_BLENDER_SHARED_HOME'], 'guide §10.4')
    const vision = section(GUIDE, '## 11. 视觉检测 DNN（实验性，3.1）')
    expectAll(
      vision,
      [
        '<shared root>/vision/models/',
        '<profile home>/vision/runtime.json',
        '<shared root>/vision/install.lock',
        'YOLOv5 only',
        '不自动下载',
        '复用',
        '旧共享视觉资产',
      ],
      'guide §11',
    )
    expect(GUIDE).not.toContain('DSH_BLENDER_BACKEND_URL')
    expect(GUIDE).not.toContain('dshbb_backend_url')
  })
})

describe('architecture, vision guide and integration contract', () => {
  it('architectures the profile/shared roots, lock, registry, port switch and host crash', () => {
    const home = section(ARCH, '### Persistent home and layered configuration')
    expectAll(
      home,
      [
        'DSH_BLENDER_PROFILE_HOME',
        'DSH_BLENDER_SHARED_HOME',
        'single-writer',
        '.dsh-blender-profile.lock',
        'profile_in_use',
        'DSH_HOST_ID',
        'host-<sha256',
        '.dsh-blender-config-migration.json',
        'port/listener',
      ],
      'architecture home',
    )
    const port = section(ARCH, '### Gateway binding, port switching, and add-on reconnect')
    expectAll(
      port,
      [
        'switch_occupancy',
        'switch_begin',
        'switch_end',
        'switch_release',
        'switch_stop',
        'switch_in_progress',
        'boot guard',
        'host exit',
        'immutable',
        'auto_follow',
      ],
      'architecture port switch',
    )
    const vision = section(ARCH, '### Vision worker and DNN runtime snapshot')
    expectAll(
      vision,
      ['shared visual assets', 'profile', 'install.lock', 'YOLOv5', 'no automatic download'],
      'architecture vision',
    )
    const addon = section(ARCH, '## 5. Blender addon (blender/addon/dsh_blender_bridge/)')
    expectAll(
      addon,
      ['DSH_BLENDER_SHARED_HOME', 'host-<sha256', 'snapshot', 'confirm', 'reject'],
      'architecture addon',
    )
  })

  it('keeps Chinese and English vision docs paired on shared paths and model guarantees', () => {
    const zh = section(VISION, '### 2. 模型目录与 `models.yml`')
    expectAll(
      zh,
      [
        '<shared root>/vision/models/',
        'YOLOv5 only',
        '不自动下载',
        '复用',
        '旧共享视觉资产',
        '<profile home>/vision/runtime.json',
      ],
      'vision zh',
    )
    const en = section(VISION, '### 2. Model directory and `models.yml`')
    expectAll(
      en,
      [
        '<shared root>/vision/models/',
        'YOLOv5 only',
        'no automatic download',
        'reused',
        'legacy shared vision assets',
        '<profile home>/vision/runtime.json',
      ],
      'vision en',
    )
  })

  it('documents the port RPC, lease actions, registry and addon reconnect contract', () => {
    const body = section(CONTRACT, '## §S' + '7 Gateway 端口切换、共享端点与 addon 重连（3.2）')
    expectAll(
      body,
      [
        'gateway-port-get',
        'gateway-port-set',
        '/lease',
        'switch_occupancy',
        'switch_begin',
        'switch_end',
        'switch_release',
        'switch_stop',
        'switch_in_progress',
        'host-<sha256(hostId)[:16]>.json',
        'hostId',
        'bound_host_id',
        'auto_follow',
      ],
      'contract §S' + '7',
    )
    expect(CONTRACT).not.toContain('DSH_BLENDER_BACKEND_URL')
    expect(CONTRACT).not.toContain('dshbb_backend_url')
  })
})

describe('human entries, security, addon READMEs and project records', () => {
  it('updates both READMEs with profile home, port switch and migration', () => {
    for (const [label, text] of [
      ['README.md', README],
      ['docs/zh/README.md', ZH_README],
    ] as const) {
      expectAll(
        text,
        [
          '29877',
          'DSH_BLENDER_PROFILE_HOME',
          'DSH_BLENDER_SHARED_HOME',
          'switch_in_progress',
          '.dsh-blender-config-migration.json',
          'YOLOv5',
        ],
        label,
      )
      expect(text).not.toContain('DSH_BLENDER_BACKEND_URL')
      expect(text).not.toContain('dshbb_backend_url')
    }
  })

  it('updates both security policies with profile isolation, lock and registry surfaces', () => {
    for (const [label, text] of [
      ['SECURITY.md', SECURITY],
      ['docs/zh/SECURITY.md', ZH_SECURITY],
    ] as const) {
      expectAll(
        text,
        [
          'DSH_BLENDER_PROFILE_HOME',
          'DSH_BLENDER_SHARED_HOME',
          '.dsh-blender-profile.lock',
          'profile_in_use',
          'host-<sha256',
          'switch_in_progress',
        ],
        label,
      )
      expect(text).not.toContain('Default work directory is `~/.dsh-blender-rt`')
    }
  })

  it('documents addon discovery, binding, manual port and reconnect defaults', () => {
    for (const [label, text] of [
      ['blender/addon/README.md', ADDON],
      ['blender/addon/README.zh.md', ADDON_ZH],
    ] as const) {
      expectAll(
        text,
        [
          'bound_host_id',
          'bound_port',
          'auto_follow',
          'gateway_port',
          'DSH_BLENDER_SHARED_HOME',
          'host-<sha256',
          '29877',
        ],
        label,
      )
    }
  })

  it('updates llms.txt, behavior matrix, migrations and changelog', () => {
    expectAll(
      LLMS,
      [
        'DSH_BLENDER_PROFILE_HOME',
        'DSH_BLENDER_SHARED_HOME',
        'switch_in_progress',
        'gateway-port-set',
        'bound_host_id',
        'YOLOv5',
      ],
      'llms.txt',
    )
    expect(LLMS).not.toContain('DSH_BLENDER_BACKEND_URL')
    expect(LLMS).not.toContain('dshbb_backend_url')

    for (const [id, needles] of [
      ['LIFECYCLE-PORT-CONFLICT', ['switch_in_progress', 'guard', '孤儿']],
      ['LIFECYCLE-STOP', ['Gateway 子进程', 'guard', '孤儿']],
      ['CONFIG-FILE', ['profile home', '端口/监听键', '不迁移', '一次性迁移']],
      ['INSTALL-ADDON-ZIP', ['bound_host_id', 'auto_follow', 'Confirm/Reject']],
      ['SEC-LEASE-BYPASS', ['switch_in_progress']],
    ] as const) {
      const row = MATRIX.split(/\r?\n/).find((line) => line.startsWith(`| ${id} `))
      expect(row, `missing matrix row ${id}`).toBeTruthy()
      expectAll(row || '', needles, `BEHAVIOR_MATRIX ${id}`)
    }
    expectAll(
      section(MATRIX, '## v3.2 profile / port / reconnect coverage notes'),
      [
        'profile_in_use',
        'switch_in_progress',
        'YOLOv5 only',
        'bound_host_id',
        '.dsh-blender-profile.lock',
        '.dsh-blender-config-migration.json',
        'host-<sha256',
      ],
      'BEHAVIOR_MATRIX v3.2',
    )

    const migration = section(MIGRATIONS, '### 0.0b 旧配置一次性迁移到 profile home（3.2）')
    expectAll(
      migration,
      [
        '.dsh-blender-config-migration.json',
        'profile home',
        '端口/监听键',
        '不迁移',
        '旧文件不被改写',
        'doctor',
        '29877',
      ],
      'MIGRATIONS current upgrade',
    )
    const unreleased = section(CHANGELOG, '## Unreleased')
    expectAll(
      unreleased,
      [
        'DSH_BLENDER_PROFILE_HOME',
        'DSH_BLENDER_SHARED_HOME',
        '.dsh-blender-profile.lock',
        'gateway-port-get',
        'gateway-port-set',
        'switch_in_progress',
        'bound_host_id',
        '.dsh-blender-config-migration.json',
        'YOLOv5',
      ],
      'CHANGELOG Unreleased',
    )
  })
})
