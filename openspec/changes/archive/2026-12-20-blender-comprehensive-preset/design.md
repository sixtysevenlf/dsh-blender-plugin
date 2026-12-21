# Design

## Context

- 参见 `proposal.md` 的 Why。当前桌面端运行 DSH 0.3.0-rc.3（`app.asar` 内 `dsh/package.json`）。
- DSH 0.3 的 web/desktop profile 在宿主层（`@deepseek-ai/dsh-web-app/cordis.patch.yml`）把 `tool-bash`、`tool-pwsh`、`tool-fs`、`tool-fs-search`、`tool-jobs`、`tool-web`、`tool-skill` 等内置工具行都设为 `disabled: true`，工具面改由 preset 自己挂载的 `@deepseek-ai/dsh-agent-preset` 行拥有；预设的 `config.plugins` 是完整列表。
- 预设作用域内的 `@deepseek-ai/dsh-tool-registry-ptc` 会把该 Agent 作用域能看到的全部工具渲染进 `run_code` 的 SDK，顶层只留 `run_code`。profile 级 bundle（如 `dsh-blender-plugin` 和其他第三方插件）注册的全局工具会被所有预设继承。
- Blender 的 6 个模型工具已由 `dsh-blender-plugin` 在 profile 级全局注册（`src/tools/index.ts`），本改动不修改插件 host 逻辑。

## Goals / Non-Goals

**Goals:**

- 让 dsh-blender-plugin 自带一个可直接选择的综合预设 `blender-all`，安装/更新插件后出现在 DSH 预设列表。
- 预设原生只挂 Blender 所需组件与用户确认的通用能力：PTC、平台 shell、文件读写与搜索、后台作业、联网搜索、压缩与工具结果裁剪。
- 不拦截、不禁用、不改写任何第三方插件注册的全局工具。
- 预设提示词覆盖建模 + 动画综合工作流；persona token 硬上限 16K tokens（约 8–10K 为设计目标，非验收阈值）；本预设新增的提示词优先 ≤16K tokens、硬上限 ≤20K tokens（tokens 口径，统计范围见 Decision 4）。

**Non-Goals:**

- 本次不实现 `blender-modeling` / `blender-animation` 两个专用预设，只保证同一 bundle patch 可以按相同结构新增行。
- 不修改 Blender 6 工具面、addon、协议、路由或工具计数，不改动插件 host 代码。
- 不处理或过滤用户 profile 里其他全局插件注入的工具和 system prompt section。
- 不新增或重写 bundled `blender-modeling` skill 技能文件（仅从其中蒸馏必要内容进预设提示词）。
- 不验证也不承诺 DSH 0.3.x 之外旧宿主上的预设兼容行为。

## Decisions

### 1. 预设放在插件自己的 bundle patch 里

- 在 `cordis.patch.yml` 现有 `- insert:` 列表中追加一条条目：`id: preset-blender-all`、`name: '@deepseek-ai/dsh-agent-preset'`，`config.id: blender-all`、`config.name: "Blender 综合（建模 + 动画）"`、`config.order: 40`（排在内置预设与 flash 预设之后）。
- 理由：`package.json#dsh.bundle.patch` 已指向 `cordis.patch.yml`，且 `files` 白名单已包含它，单包安装/升级即生效；后续两个专用预设只需继续新增条目。
- 备选：像 `dsh-flash-presets` 一样单独做一个 `dsh-blender-presets` 包。未采用，因为需要额外安装/发布/版本对齐，且当前插件已有随包 skill 的先例。

### 2. 使用原生 PTC 注册表，且不做任何工具过滤

- 预设挂载 `@deepseek-ai/dsh-tool-registry-ptc`（宿主 0.3 内置 ptc 预设同一做法）。顶层直接可调用工具只有 `run_code`；Blender 6 工具、预设内通用工具与第三方插件工具都在 `run_code` SDK 里。
- 理由：`tool-registry-native` 若使用 `allow` 白名单会过滤掉用户额外插件工具，违反「不干扰第三方插件」；若省略 `allow` 则所有可见工具（含第三方工具与预设内工具）直接暴露在顶层，使用原始 JSON schema，体积更大且缺少 `run_code` 单入口批处理。PTC 把工具压缩为 TypeScript 类型声明并允许一次程序内批处理多个工具调用。
- 早期用 0.2.2-rc.1 的 `renderToolsSdk` 对 6 个 Blender 工具 schema 测得 4,941 字符，仅作量级参考；0.3.0-rc.3 下的实际体积在 E2E 任务中实测并记录。
- 因此不写 `tools.restrict`、不在预设或插件里做 allow/deny，也不新增 host 模块。

### 3. 显式挂载被保留的 DSH 内置工具行

- 由于 web/desktop 宿主层禁用了内置工具行，预设必须显式列出要保留的工具：
  - `tool-bash`（`disabled: process.platform === 'win32'`）与 `tool-pwsh`（`disabled: process.platform !== 'win32'`）：终端/CLI，可执行 `blender -b` 等批处理命令。
  - `tool-jobs`：后台作业（`run_in_background`）的查询/收集/终止；批处理渲染用。
  - `tool-fs`：`read` / `read_image` / `write` / `edit`，配置 `applyPatch: false` 以少暴露一个工具。
  - `tool-fs-search`：`glob` / `grep`，`sampleOverCapGlobResults: false`。
  - `tool-web`：`config: { fetch: true }`，提供 `web_search` 与 `web_fetch`。
- 其余 DSH 内置工具行（`agent-instructions`、`time-context`、`tool-skill`、`skill-filesystem`、`tool-subagent*`、`plan-mode`、`tool-todo`、`command-goal`/`tool-goal`、`tool-ask-user`、`present`、`tool-document` 等）不挂载。
- `compaction` 组保留 `compaction-basic`、`command-compact`、`tool-result-pruner`（`thresholdChars: 8192` / `headChars: 4096` / `tailChars: 1024`，与内置 PTC 预设一致），限制长日志/长输出。

### 4. 提示词策略与 token 预算

- persona 使用英文 `prefix` + 精简英文 `suffix`，与 DSH 内置预设及 DSH Flash Preset 思路对齐：`prefix` 用一句英文声明 Blender 综合代理与当前模型（仅使用已注册的 `{{model}}`）；`suffix` 以行为政策 + 领域工作流为主，工具名、参数名、op 名保留英文标识符。
- 依据：DSH 内置 `ptc` 预设的 persona 只有短 prefix，不写工具目录；`dsh-flash-presets` 的 persona suffix 是约 13 条行为纪律（约 4K 字符），不复制工具参数手册。工具说明书由 DSH 自动生成（PTC 固定指令、工具插件 guidance、PTC SDK 工具声明）；因此预设 persona 不重复这些内容。
- 不挂载 `tool-skill`，因此也不会有 `<available_skills>` 目录；现有 `blender-modeling` 技能正文约 5.8 万字符，且包含需后续重写的常见坑/附录内容，无法直接作为预设提示词。本版只保留建模/动画的最小流程骨架、角色与硬约束、跨工具政策、插件工具优先规则与交付/输出纪律；不内联 skill 的 `Common pitfalls` / 常见坑列表、深水 API 异常清单、渲染/光流/取景等经验条目；动画预览与渲染只保留最小操作流程。待后续专门的建模/动画 skill 完成后，另开改动评估接入方式（例如挂 `tool-skill`）。
- 提示词结构精简为：角色与硬约束（含跨工具政策）/ 建模工作流 / 动画工作流 / 交付与输出纪律；不再单独保留“PTC 与通用工具调用契约”或“六个 Blender 工具”工具手册段。必须删除/压缩的内容：
  - PTC 程序语法与通用工具调用说明（`run_code` 程序写法、shell/fs/search/jobs/web 的用法细节）——由 DSH PTC 指令与工具 guidance 自动注入；
  - 六个 `blender_*` 工具的 action/参数/默认值/超时/队列/输出路径等速查——由 PTC SDK 工具声明提供；
  - 建模段的长 op 清单与 `animation_report` 参数表——分别由 `catalog` / 家族 help 与 `animation_help` 按需提供；保留告诉模型何时查这些入口的规则；
  - 从 `blender-modeling` skill 蒸馏的常见坑、深水经验与 Blender 5.2 API 异常清单（`Common pitfalls` 整段及动画段的 pitfalls/API quirks/光流/取景/爆炸/渲染耗时等经验条目）——skill 后续重写，当前不内联；动画预览与渲染只保留最小流程；
  - 同一限制/口径在多段重复的表述。
- 必须保留：DSH 自动注入内容未覆盖的跨工具规则（GUI 优先/何时转后台、写作用域声明、`blender_run` jobId 与 `job_*` 注册表区分、verdict 三态与证据纪律、未支持功能清单、交付门要求）、建模/动画最小流程骨架与交付/输出纪律；并明确**插件工具优先**规则：凡涉及 Blender / 3D 的工作（建模、动画、检查、渲染、装配、导出、`bpy` / Blender Python、3D 数据处理）优先使用 DSH Blender 插件工具（`blender_op` 的 plan ops/catalog、`blender_py`、`blender_see`、`blender_run`、`blender_session`、`blender_inspect`）；Python/bpy 操作优先通过 `blender_py` 或 `blender_run(kind="headless")` 执行；shell/独立 Blender/Python 脚本/外部 3D 工具仅作为插件工具未覆盖时的 fallback，且不能绕过插件 gates 与证据；未来建模/动画专用预设可复用或裁剪这些领域内容。
- Markdown 只在提升结构清晰度时使用：允许标题、短列表、工具/标识符反引号；不强制纯文本，也不使用大表格或大量装饰符号。
- **模板插值约束**：DSH 的 persona `prefix` / `suffix` 是严格模板，`{{…}}` 按已注册 prompt 变量解析（例如 `provider` / `model`）。提示词只允许出现已注册变量；其他 `{{` 必须避免或转义。单元测试断言 persona 文本中出现的 `{{…}}` 变量均在白名单内，未注册变量直接使测试失败。
- **预算口径（本预设新增的提示词 tokens，不是整个系统提示词、不是字符数）**：
  - 计入范围：persona prefix+suffix；预设显式挂载工具插件（tool-bash/tool-pwsh、tool-fs、tool-fs-search、tool-jobs、tool-web）注入的 guidance；`tool-registry-ptc` 的 PTC-only 指令与 SDK 固定说明；`run_code` 工具 schema；这些预设挂载的 DSH 工具的 PTC SDK 声明。
  - 不计入范围：DSH base/web 固定 system sections（如 harness:identity、team:policy、context:file-reference、ui:deliverable-file-references、harness:source、app:web-surface 等，以及运行期动态 context）、Computer Use（`computer-use:dsh-cua` 与 `cua_run_code`）、Blender 6 工具声明、其他全局/第三方插件注册的工具与提示词。整个系统提示词总量受宿主与所用插件影响，不作为本预设的验收预算。
  - persona prefix + suffix：硬上限 ≤16,000 tokens；8,000–10,000 tokens 仅为设计目标，不作为验收阈值。离线单元测试使用保守上界估算（非 ASCII 字符每字 1 token、ASCII 每 3 字符 1 token）作为护栏；在真实 DSH 会话或宿主 tokenizer 下记录 persona 实际 tokens（必须 ≤16,000）。
  - 本预设新增提示词总量：优先 SHOULD ≤16,000 tokens；无法达到时 MUST 仍 ≤20,000 tokens。若实测在 16,000–20,000 之间，记录实际值与原因；超过 20,000 判失败。
  - **测量接缝**：捕获首轮 system prompt 与 tools 全文（宿主 prompt assembly / 请求日志），按 section 名与工具归属筛出上述计入范围，用实际 tokenizer 或 `count_tokens` 接口统计 tokens；把筛选规则、统计范围、实际 token 数与 profile 条件记录到测试报告并写入文档。已记录的英文版 persona 保守估算约 6,685 tokens、预设新增提示词实测约 9,799 tokens（见 `docs/操作教程.md`）。本次移除坑段并加入插件工具优先规则后，必须在契约测试中记录新的 persona 保守估算（≤16,000），并用实际 tokenizer / count_tokens 重测预设新增提示词总数。最终结论以真实 tokenizer / count_tokens 实测为准，字符估算不能替代最终结论。
- **维护策略**：v1 将提示词内联在 `cordis.patch.yml` 的 block scalar 中，以保持单包分发与 allowlist 简单；后续新增建模 / 动画预设时，共用工作流文本优先抽取为共享 source 并由构建/脚本合成，或明确接受重复并在测试中做差异检查，避免多份漂移。

### 5. 测试与校验落点

- 新增单元测试（`tests/unit/js/preset-contract.test.ts`）：读取 `cordis.patch.yml` 文本（仓库无 YAML 解析依赖，沿用仓库“不新增 YAML 依赖”约定，在测试内做缩进/块标量解析），断言：
  - 存在 `preset-blender-all` 预设条目且 id/name/order 正确；
  - `plugins` 列表只含约定行，平台条件正确，`tool-fs.config.applyPatch === false`、`tool-web.config.fetch === true`；
  - 不含被排除的内置工具行（skill、agent-instructions、subagent、plan、todo、goal、ask-user、present、document、time-context）；
  - persona 文本通过保守估算 ≤16,000 tokens，为英文（不含中文字符），包含 `modeling` / `animation` / `delivery` 主题标记及 `blender_py` / `animation_report` 关键标识，包含 `DSH Blender plugin`（大小写不敏感）等插件工具优先标记，不包含 `Common pitfalls` / `pitfall` 段落，不出现 `skill` 词或 `blender-modeling`，且 `{{…}}` 变量在白名单内；
  - 预设声明不含全局工具过滤配置，不写针对本预设的源码文本扫描断言。
- E2E 验证（干净 profile，临时 profile 与脚本放 `temp/preset-e2e/`）：
  - 预设卡出现；顶层直接可调用工具只有 `run_code`；SDK 含 6 个 `blender_*`、平台 shell、文件/搜索/后台作业/联网工具且无 `apply_patch`；
  - 实际执行 shell 命令并核对输出与退出码；在 `run_code` 内调用 Blender 工具返回可观察结果/结构化错误；直接调用非 `run_code` 工具失败；
  - 按上节测量接缝捕获首轮 system prompt 与 tools（英文精简版提示词为最终数据），只筛出本预设新增的提示词并统计真实 tokens（优先 ≤16K / 硬上限 ≤20K）；整个系统提示词总量只作诊断记录、不作为验收；
  - 对照已捕获的 DSH 自动注入 sections（`tools:ptc-only`、工具 guidance、`tools:sdk` 工具声明）与 `catalog` / `animation_help`，确认 persona 未重复工具手册、op 长清单或 `animation_report` 参数表；确认 persona 不包含 `Common pitfalls` / 常见坑、skill 深水经验/API 异常清单，且包含优先使用 DSH Blender 插件工具处理 Blender/3D 工作的规则（含 shell fallback 边界）；
  - 安装注册 `demo_probe` 的测试插件，确认其出现在 SDK 且可通过 `run_code` 调用；
  - `npm pack --dry-run` 断言 `cordis.patch.yml` 在包内；
  - 不测试旧宿主（不在支持范围，文档说明）。
- 既有的 `npm run test:unit` / `npm run gate` 等检查覆盖新测试；不改变工具/协议计数，因此相关契约测试不需要改期望值。

### 6. 文档同步

- 更新 `README.md`（英文）与 `docs/zh/README.md`（中文）、`docs/操作教程.md`（中文操作说明）、`CHANGELOG.md`（本次条目）。
- 文档写明：预设 id/名称、原生工具组成、不做第三方工具过滤、DSH 0.3.x 支持范围（验证于 0.3.0-rc.3，旧版本不支持/未验证）、desktop 需完全退出重启 / web 刷新页面、已有会话保持原预设、persona 为英文精简版（对齐 DSH 内置 / Flash 预设思路，不复述自动注入工具手册，不内联 skill 常见坑/深水经验，保留最小建模/动画流程骨架，并优先使用 DSH Blender 插件工具处理 Blender/3D 工作）及新的保守估算值，以及“预设新增提示词”的 token 预算口径与成立条件（persona ≤16,000 tokens；本预设新增提示词总量优先 ≤16,000 tokens、硬上限 ≤20,000 tokens；计入/排除范围与实测值；整个系统提示词总量受宿主与额外插件影响且不作为本预算对象）。

## Risks / Trade-offs

- [整个系统提示词总量受宿主与全局插件影响（Computer Use、Blender 6 工具声明、billion-context / memos / anysearch / LSP 等额外插件）] → 本预设预算只统计预设新增的提示词（优先 ≤16K、硬上限 ≤20K tokens）；预设按需求不过滤第三方插件工具；文档写清统计范围与排除项。
- [DSH 0.3 宿主包名/预设结构可能随版本变化] → 单元测试锁定结构；文档标注已验证版本 0.3.0-rc.3；升级 DSH 时需重新手测预设卡加载、工具列表与 token 数。
- [不挂 tool-skill 且不内联 skill 坑/深水经验，导致模型缺少经验提示] → 本版保留最小流程骨架、硬约束、跨工具政策、插件工具优先规则与交付纪律，由插件工具回执、catalog/help、gates 兜底；后续专门的建模/动画 skill 写好后再另开改动评估接入方式。
- [用户额外插件可能与预设内 shell/web/fs 工具功能重叠（例如本 profile 的 fl_bash）] → 这是不过滤的预期结果；文档说明均由用户自行决定是否禁用其他插件。
- [旧版 DSH 不支持] → 预设仅声明面向 DSH 0.3.x；旧版本不在支持范围、不做兼容承诺；文档写支持范围，不做旧宿主测试。
- [估算值与真实 tokenizer 有偏差] → 预算以真实 token 统计为准；离线保守估算仅作上界护栏；E2E 记录实际 token 数。
- [长提示词内联与后续多预设的维护成本] → v1 接受内联；新增预设时按 Decision 4 的维护策略抽取共享 source 或加差异检查。
- [persona 模板中出现未注册 `{{…}}` 导致组装失败] → 提示词约束 + 单元测试白名单断言在实现阶段拦截。
- [改英文并删减提示词导致领域知识或非自动注入的跨工具规则丢失] → 保留建模/动画最小流程骨架与跨工具政策清单；对照已捕获的 DSH 自动注入内容只删除重复部分；任务 4.3 逐节自查并在 E2E 验证行为不变。
- [插件工具优先规则可能被 shell 便利绕过] → persona 明确插件工具优先及 fallback 边界（仅插件未覆盖场景，且仍走插件 gates/证据）；契约测试检查关键标记，任务 4.3 逐节自查。

## Migration Plan

- 无数据迁移。合入后随插件升级分发，仅支持 DSH 0.3.x（验证于 0.3.0-rc.3）；desktop profile 需完全退出重启，web profile 刷新页面后生效；已有会话保留记录的预设，新建会话才可选择 `blender-all`。
- 回滚：移除 `cordis.patch.yml` 中该预设条目及对应测试/文档；不影响插件 6 工具与其他预设。

## Open Questions

无。旧宿主支持已明确为不支持/未验证；token 测量接缝与统计范围已在 Decision 4 确定，实际 token 数值由 E2E 任务记录。