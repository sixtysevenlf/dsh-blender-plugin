# blender/agent-preset Specification

## Purpose
定义 DSH Blender 综合预设 `blender-all` 的声明方式、原生工具组成、PTC 工具面、第三方插件工具可见性、提示词 token 预算、宿主支持范围与文档行为，并作为后续建模 / 动画专用预设的基准机制。

## Requirements

### Requirement: 综合预设通过插件 bundle patch 声明

插件包 MUST 通过 `cordis.patch.yml` 的 bundle patch 声明一条 `@deepseek-ai/dsh-agent-preset` 行，预设 id MUST 为 `blender-all`，显示名 MUST 为「Blender 综合（建模 + 动画）」，且 `config.plugins` MUST 是完整列表。预设行 MUST 与插件已有行共存，不改变既有安装方式。

#### Scenario: 安装插件后预设出现在预设列表

- **WHEN** 安装包含该改动的 dsh-blender-plugin 并以 desktop/web profile 启动 DSH
- **THEN** DSH 预设列表中可见 id 为 `blender-all`、显示名为「Blender 综合（建模 + 动画）」的预设卡片

#### Scenario: 预设随插件包分发

- **WHEN** 检查 npm 包的 `package.json#files` 与 `cordis.patch.yml`
- **THEN** `cordis.patch.yml` 在发布包 allowlist 内，且其中包含 `blender-all` 预设声明行

### Requirement: 预设只原生挂载约定的工具与组件

预设 `config.plugins` SHALL 只包含：persona、tool-registry-ptc、平台条件二选一的 tool-bash / tool-pwsh、tool-jobs、tool-fs（`applyPatch: false`）、tool-fs-search、tool-web（`fetch: true`）、compaction 组。MUST NOT 挂载 agent-instructions、time-context、tool-skill、skill-filesystem、subagent、plan-mode、goal、todo、ask-user、present、document 等其余 DSH 内置工具行。

#### Scenario: Windows 只挂 PowerShell，非 Windows 只挂 Bash

- **WHEN** 在 Windows 上解析预设组成
- **THEN** `tool-pwsh` 启用、`tool-bash` 被禁用
- **WHEN** 在 Linux 或 macOS 上解析预设组成
- **THEN** `tool-bash` 启用、`tool-pwsh` 被禁用

#### Scenario: 不引入未约定的内置工具

- **WHEN** 读取 `blender-all` 预设的 `config.plugins`
- **THEN** 不存在 `tool-skill`、`skill-filesystem`、`agent-instructions`、`time-context`、`plan-mode`、`tool-todo`、`tool-goal`、`delegation`、`tool-ask-user`、`present`、`tool-document` 等行

#### Scenario: 文件与联网工具配置符合约定

- **WHEN** 读取预设中 `tool-fs` 与 `tool-web` 的配置
- **THEN** `tool-fs` 的 `applyPatch` 为 `false`，`tool-web` 的 `fetch` 为 `true`

### Requirement: 终端、文件、后台作业与联网搜索可用

在该预设会话中，模型 SHALL 能通过 PTC SDK 调用平台对应的 `pwsh` 或 `bash`，文件工具 `read` / `read_image` / `write` / `edit`，搜索工具 `glob` / `grep`，后台作业工具 `job_output` / `job_list` / `job_kill`，以及联网工具 `web_search` / `web_fetch`。

#### Scenario: 通用工具出现在 SDK 声明中

- **WHEN** 使用 `blender-all` 预设新建会话并检查 PTC SDK 声明
- **THEN** SDK 包含当前平台 shell 工具、`read` / `read_image` / `write` / `edit` / `glob` / `grep` / `job_output` / `job_list` / `job_kill` / `web_search` / `web_fetch`，且不包含 `apply_patch`

#### Scenario: 可通过终端执行批处理命令

- **WHEN** 在 `run_code` 程序内调用当前平台的 shell 工具执行一条产生输出并返回退出码的命令
- **THEN** 调用成功返回文本输出与退出码信息，命令可在会话工作目录下运行

### Requirement: PTC 顶层仅直接暴露 run_code

预设 MUST 挂载 `@deepseek-ai/dsh-tool-registry-ptc`。在该预设会话中模型可直接调用的工具 MUST 只有 `run_code`；对任何其他工具的直接调用 MUST 失败。Blender 六个工具、预设内通用工具与第三方全局工具 MUST 通过 `run_code` 生成的 SDK 调用。

#### Scenario: 直接工具面只有 run_code

- **WHEN** 检查 `blender-all` 会话的直接可调用工具集合
- **THEN** 该集合仅包含 `run_code`，直接调用 `blender_py` 或 `pwsh`/`bash` 等工具名失败

#### Scenario: 工具在 SDK 内声明并可调用

- **WHEN** 读取 `run_code` 的 `tools:sdk` 声明并在程序内调用 `tools.blender_session` 或 `tools.blender_py`
- **THEN** SDK 声明包含 Blender 工具绑定，程序内调用按工具契约返回结果或结构化错误

### Requirement: 不做全局工具过滤且不干扰第三方插件

该预设 MUST NOT 通过 allow/deny/restrict 等机制过滤或禁用 profile 级全局工具，也 MUST NOT 关闭、重配或改写其他插件注册的工具与提示词归属。用户额外安装插件注册的工具 SHALL 保持可见且可在 `run_code` 内调用。

#### Scenario: 额外插件工具仍可用

- **WHEN** 用户额外安装一个注册新模型工具（例如 `demo_probe`）的 DSH 插件并使用 `blender-all` 预设新建会话
- **THEN** `demo_probe` 出现在 PTC SDK 声明中且可在 `run_code` 程序内调用，无需修改预设

#### Scenario: 预设声明不含全局工具过滤

- **WHEN** 检查 `blender-all` 预设声明与 profile 中其他插件行
- **THEN** 预设不包含作用于全局工具或第三方工具的 allow / deny / restrict 过滤配置，也没有禁用任何第三方插件行

### Requirement: Blender 六个模型工具在该预设下保持可用

`blender_session`、`blender_op`、`blender_py`、`blender_see`、`blender_run`、`blender_inspect` SHALL 在该预设会话的 PTC SDK 中可见并保持原有产品边界；预设 MUST NOT 增删、重命名或改写这六个工具，`dsh-blender-plugin` 注册的 Blender 模型工具总数 MUST 保持 6 个（不含 DSH 内置工具与第三方插件工具）。

#### Scenario: 六个 Blender 工具在 SDK 中可见

- **WHEN** 使用 `blender-all` 预设新建会话并检查 SDK 声明
- **THEN** 声明中出现上述六个 `blender_*` 工具且名称与既有工具面一致

#### Scenario: 既有工具面契约不变

- **WHEN** 执行仓库现有的工具面契约检查
- **THEN** Blender 插件注册的模型工具集合与计数仍为 6 个、`blender_` 前缀与各工具产品边界不变

### Requirement: 预设提示词内容覆盖建模与动画综合工作流

persona 的 prefix + suffix 提示词 SHALL 包含角色与硬约束、跨工具使用政策、建模工作流、动画工作流以及交付与输出纪律；MUST NOT 依赖 `skill` 工具或加载 `blender-modeling` 技能正文才能工作。

#### Scenario: 提示词覆盖两个领域

- **WHEN** 检查 persona 提示词文本
- **THEN** 文本包含建模流程、动画流程与交付/验收纪律三个主题

#### Scenario: 不依赖 skill 工具

- **WHEN** 解析预设组成与提示词文本
- **THEN** 不包含 `tool-skill` 与 `skill-filesystem`，提示词不要求调用 `skill` 加载 `blender-modeling`

### Requirement: 预设提示词语言与精简结构对齐 DSH 预设

persona 的 prefix 与 suffix MUST 以英文书写（工具名、op 名、参数名等标识符保持原样），并 MUST 采用与 DSH 内置预设及 DSH Flash Preset 一致的精简思路：短角色声明 + 跨工具行为政策 + Blender 建模/动画领域工作流。提示词 MUST NOT 重复 DSH 自动注入的内容（PTC 固定指令、预设挂载工具的 guidance、PTC SDK 工具声明），也 MUST NOT 重复可从 `blender_op(op="catalog")` / 家族 help / `animation_help` 按需获取的完整 op 清单或 `animation_report` 参数表。Markdown（标题、列表、行内代码）SHALL 只在提升结构清晰度时按需使用，不作为强制格式。

#### Scenario: persona 为英文且模板变量合法

- **WHEN** 检查 persona prefix + suffix 文本
- **THEN** 正文为英文且不含中文字符，工具/op 标识符保持原样，出现的 `{{…}}` 模板变量仅限已注册白名单（`provider`、`model`）

#### Scenario: 不复述自动注入的工具手册

- **WHEN** 将 persona 文本与 DSH 自动注入的 PTC 说明、各工具 guidance、PTC SDK 工具声明及 `catalog` / `animation_help` 对照
- **THEN** persona 不包含独立的通用工具调用手册、六个 Blender 工具的参数/action 速查表、完整 op 清单或 `animation_report` 参数表；保留 SDK/guidance 未覆盖的跨工具政策与建模/动画领域工作流

#### Scenario: 轻量 Markdown 按需使用

- **WHEN** 检查 persona 文本的排版
- **THEN** 允许使用标题、列表与工具名/标识符行内代码等轻量 Markdown，但不得以 Markdown 作为验收要求或引入大表格/大量装饰性标记

### Requirement: 预设提示词优先使用 DSH Blender 插件工具处理 Blender / 3D 工作

persona MUST 指示模型：凡涉及 Blender 或 3D 相关的工作（建模、动画、检查、渲染、装配、导出、bpy / Blender Python、3D 数据处理等），优先使用 DSH Blender 插件提供的工具（`blender_session`、`blender_op`、`blender_py`、`blender_see`、`blender_run`、`blender_inspect`）；Python/bpy 操作优先通过 `blender_py` 或 `blender_run(kind="headless")` 执行。MUST NOT 在插件工具可以完成时改用裸 shell、独立 Blender/Python 脚本或外部 3D 工具绕过插件；shell/CLI 仅作为插件工具未覆盖场景的 fallback，并仍遵循插件 gates 与证据要求。

#### Scenario: 提示词包含插件工具优先规则

- **WHEN** 检查 persona 文本
- **THEN** 文本明确要求涉及 Blender / 3D 的工作优先使用 DSH Blender plugin 工具（含 `blender_op` / `blender_py` / `blender_see` / `blender_run` 等），并说明 shell/独立脚本仅作为插件未覆盖时的 fallback

#### Scenario: bpy/3D 操作不绕过插件

- **WHEN** 需要执行 bpy 或其他 Blender 3D 处理
- **THEN** 提示词要求优先通过插件工具（如 `blender_op`、`blender_py`、`blender_run`）执行，而不是直接通过 shell 调用独立 Blender/Python 绕过插件

### Requirement: 提示词不内联 skill 的常见坑与深水经验

persona MUST NOT 包含从 bundled `blender-modeling` skill 或后续技能蒸馏的 `Common pitfalls` / 常见坑列表、深水 API 异常清单（如 Blender 5.2 API quirks）、渲染/光流/取景等经验条目；动画的预览与渲染段 SHALL 只保留最小操作流程（预览 → 量化验收 → 渲染/收集），MUST NOT 展开为坑列表。建模/动画的最小流程骨架、角色与硬约束、跨工具政策、插件工具优先规则与交付/输出纪律 SHALL 保留；待后续专门的建模/动画 skill 完成后另开改动评估接入方式。

#### Scenario: persona 不含 skill 坑列表

- **WHEN** 检查 persona 文本
- **THEN** 不包含 `Common pitfalls` / 常见坑段落或 skill 深水经验/API 异常清单；动画预览/渲染段仅为最小流程

#### Scenario: 保留最小流程骨架与政策

- **WHEN** 移除坑内容后检查 persona 文本
- **THEN** 仍包含建模与动画最小工作流骨架、角色与硬约束、跨工具政策、插件工具优先规则及交付/输出纪律

### Requirement: 预设提示词 token 预算硬上限

persona prefix + suffix 的 token 数 MUST ≤ 16,000 tokens（按实际 tokenizer 或宿主/模型 usage 统计；离线单元测试可用保守估算作为上界护栏）。8,000–10,000 tokens 仅为设计目标，不作为验收阈值。

#### Scenario: 提示词预算硬上限

- **WHEN** 运行预设预算测试并按约定保守估算统计 persona 提示词
- **THEN** 估算 tokens 不超过 16,000；若任一修改使估算超过 16,000，测试失败

#### Scenario: 记录 persona 实际 token 数

- **WHEN** 在真实 DSH 会话或宿主 tokenizer 下统计 persona 提示词的实际 tokens
- **THEN** 实际 tokens 不超过 16,000，且数值被记录到文档或测试证据中

### Requirement: 预设新增提示词 token 总量受控

本预设新增的提示词——persona prefix/suffix、预设显式挂载工具插件注入的 guidance、`tool-registry-ptc` 的 PTC-only 指令与 SDK 固定说明、`run_code` 工具 schema、预设挂载的 DSH 工具 SDK 声明——tokens 优先 SHOULD ≤ 16,000 tokens；无法达到时 MUST 仍 ≤ 20,000 tokens。tokens 以实际 tokenizer 或 `count_tokens` 接口为准，不以字符数替代。MUST NOT 计入 DSH base/web 固定 sections、Computer Use（`computer-use:dsh-cua` 与 `cua_run_code`）、Blender 6 工具声明、其他全局/第三方插件工具与提示词。

#### Scenario: 预设新增提示词总量可验证

- **WHEN** 在 DSH 0.3.x 会话中捕获首轮 system prompt 与 tools，并按 section / tool 归属筛出本预设新增的提示词后用实际 tokenizer 或 `count_tokens` 接口统计 tokens
- **THEN** 总数 MUST ≤ 20,000 tokens；优先 ≤ 16,000 tokens；若大于 16,000 但 ≤ 20,000，记录实际 token 数与原因；若超过 20,000 则失败

#### Scenario: 统计范围排除非预设内容

- **WHEN** 核对预算统计范围
- **THEN** 只计入本预设新增的 persona、挂载工具 guidance、PTC 固定说明、预设挂载的 DSH 工具 SDK 声明与 `run_code` schema；MUST NOT 计入 Computer Use、DSH base/web 固定 sections、Blender 6 工具声明、其他全局/第三方插件工具与提示词；不得用整个干净 profile 系统提示词的 token 总数替代本预算

### Requirement: 宿主支持范围

预设 MUST 仅面向 DSH 0.3.x 宿主包声明（验证于桌面端 0.3.0-rc.3）；DSH 0.3.x 之外的旧版本不在支持范围、行为未验证，文档 MUST 如实标明，不得对旧版本作兼容承诺。

#### Scenario: 声明使用 0.3.x 宿主包

- **WHEN** 检查 `blender-all` 预设声明引用的宿主包与验证记录
- **THEN** 预设仅引用 DSH 0.3.x 可用的宿主包，文档标注验证版本 0.3.0-rc.3 与旧版本不支持 / 未验证

### Requirement: 文档说明预设使用方式与预算条件

README、操作教程与 CHANGELOG SHALL 说明预设 id `blender-all` 与显示名、原生工具组成、不拦截第三方插件工具、DSH 0.3.x 支持范围（验证于 0.3.0-rc.3，旧版本不支持 / 未验证）、desktop 完全退出重启与 web 刷新生效、已有会话保持原预设，以及“预设新增提示词”的 token 预算口径与成立条件（优先 ≤16K、硬上限 ≤20K tokens；persona ≤16K；统计范围与排除项；实测 token 数）；如文档描述 persona 提示词，SHALL 说明其为英文精简版、对齐 DSH 预设风格且不复述自动注入的工具手册、优先使用 DSH Blender 插件工具处理 Blender/3D 工作、不内联 skill 常见坑/深水经验。

#### Scenario: 文档覆盖预设使用方式

- **WHEN** 检查 README、操作教程与 CHANGELOG
- **THEN** 文档包含 `blender-all` 预设说明、原生工具组成、不拦截第三方插件工具、DSH 0.3.x 支持范围与验证版本，以及 desktop 需完全退出重启 / web 刷新页面生效、已有会话保持原预设的说明

#### Scenario: 文档说明 token 预算与统计范围

- **WHEN** 检查 README 与操作教程中的预算说明
- **THEN** 写明 tokens 口径、预设新增提示词的组成（persona、挂载工具 guidance、PTC 固定说明与 SDK 固定说明、`run_code` schema、挂载的 DSH 工具 SDK 声明）、16K 目标 / 20K 硬上限、排除项（DSH base/web 固定 sections、Computer Use、Blender 6 工具声明、其他全局/第三方插件），以及整个系统提示词总量受宿主与其他插件影响、不作为本预算对象；如描述 persona，写明英文精简提示词、新的保守估算值、插件工具优先规则与不内联 skill 常见坑/深水经验
