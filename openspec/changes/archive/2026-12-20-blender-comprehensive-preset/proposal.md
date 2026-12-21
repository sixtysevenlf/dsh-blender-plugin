# Proposal

## Why

DSH Blender 插件已经提供 6 个模型工具与 bundled 的 `blender-modeling` 技能，但 DSH 现有的标准 / PTC / 精简混合预设面向通用编码任务：本会话中仅 PTC 的 `tools:sdk` 工具声明段就约占 20K tokens，且没有覆盖“建模 + 动画”的 Blender 专用工作流。需要一个综合预设，原生只挂载 Blender 工具及必要的通用能力（终端 / 文件 / 后台作业 / 联网搜索），不干扰用户额外安装插件，并把**本预设新增的提示词**控制在 20K tokens 以内、最好 16K tokens 以内（tokens 口径，不是整个系统提示词）。

## What Changes

- 在 `cordis.patch.yml` 的 bundle patch 中新增一条 `@deepseek-ai/dsh-agent-preset` 预设行（预设 id 建议 `blender-all`，显示名为“Blender 综合（建模 + 动画）”，order 在实现时确定）。
- 该预设的 `config.plugins` 只挂载：`persona`（prefix + 建模/动画综合提示词 suffix）、`tool-registry-ptc`、平台条件二选一的 `tool-bash` / `tool-pwsh`、`tool-jobs`、`tool-fs`（`applyPatch: false`）、`tool-fs-search`、`tool-web`（`fetch: true`）、`compaction`（`compaction-basic` / `command-compact` / `tool-result-pruner`）。
- 不挂载 `agent-instructions`、`time-context`、`tool-skill` / `skill-filesystem`、subagent、plan-mode、goal、todo、ask-user、present、document 等其余 DSH 内置工具行。
- 不编写任何全局工具 allow/deny 过滤逻辑，也不修改插件 host 代码：Blender 6 个工具沿用插件在 profile 级注册的全局工具，用户额外安装插件注册的工具照常可见、可用。
- 预设提示词覆盖建模与动画的综合工作流：persona 提示词硬上限 16K tokens（约 8–10K tokens 为设计目标，非验收阈值）；**本预设新增的提示词**（persona prefix/suffix、预设显式挂载工具的 guidance、PTC-only 指令与 SDK 固定说明、`run_code` schema、预设挂载的 DSH 工具 SDK 声明）优先 ≤16K tokens、硬上限 ≤20K tokens；均以 tokens 而非字符数计，不含 DSH base/web 固定 sections、Computer Use、Blender 6 工具声明与其他全局/第三方插件工具；不引入 `tool-skill`；本版只保留建模/动画最小工作流骨架与跨工具政策，不内联 skill 的常见坑/深水经验（后续专门的建模/动画 skill 写好后再另开改动评估接入）。
- persona 提示词本身使用英文并按 DSH 内置预设与 DSH Flash Preset 的思路精简：短角色声明 + 跨工具政策 + 建模/动画领域工作流；删除与 DSH 自动注入内容（PTC 固定指令、工具 guidance、PTC SDK 工具声明）及 `blender_op(op="catalog")` / `animation_help` 重复的工具手册、op 清单与参数表；Markdown 仅在提升结构清晰度时按需保留。
- persona 提示词 MUST 要求凡涉及 Blender / 3D 的工作（建模、动画、检查、渲染、装配、导出、`bpy` / Blender Python、3D 数据处理等）优先使用 DSH Blender 插件提供的工具（`blender_op` / `blender_py` / `blender_see` / `blender_run` 等）；shell/CLI 仅作插件工具未覆盖时的 fallback，不能用裸脚本绕过插件。
- 移除 persona 中从 `blender-modeling` skill 蒸馏的 `Common pitfalls` / 常见坑整段与动画段的深水经验/API 异常条项；动画预览与渲染段压缩为最小操作流程，保留最小建模/动画流程骨架、硬约束、跨工具政策与交付纪律。
- 新增预设结构 / 提示词预算的自动化测试（含英文提示词、无坑段与插件工具优先标记断言），并在文档（README、操作教程、CHANGELOG）说明预设用法、英文精简提示词与 DSH 0.3.x 兼容范围。
- 非目标：本次不实现单独的“纯建模”与“纯动画”预设，只为其预留同一机制下的扩展方式；不改变 Blender 插件的 6 个模型工具、addon、协议与路由。

## Capabilities

### New Capabilities

- `blender/agent-preset`: DSH Blender 综合预设的声明组成、原生工具面、提示词预算、对第三方插件工具的可见性以及宿主兼容范围。

### Modified Capabilities

无。

## Impact

- 受影响文件：`cordis.patch.yml`、新增的 `openspec/specs/blender/agent-preset/spec.md`、新增的预设测试、README / docs / CHANGELOG；不改动现有 6 个模型工具或协议计数（6 tools / 36 families / 239 ops / 25 addon commands / protocol 13 / 29 routes 均不变）。
- 依赖与兼容性：预设行使用 DSH 0.3.x 的 `@deepseek-ai/dsh-agent-preset`、`@deepseek-ai/dsh-tool-registry-ptc` 等宿主包；支持范围为 DSH 0.3.x（验证于桌面端 0.3.0-rc.3），旧宿主不在支持范围、行为未验证，文档如实写明。
- 提示词体积：本 preset 新增提示词由 persona、预设挂载的通用工具 guidance 与 SDK 声明、PTC 固定说明和 `run_code` schema 组成（tokens 口径与统计范围见 design）；不含 DSH base/web 固定 sections、Computer Use（`computer-use:dsh-cua` 与 `cua_run_code`）、Blender 6 工具声明以及其他全局/第三方插件工具。当前已提交英文版 persona 保守估算约 6,685 tokens、预设新增提示词实测约 9,799 tokens；本次移除坑段并加入插件工具优先规则后需重新记录 persona 保守估算值，并用实际 tokenizer / `count_tokens` 重测预设新增提示词总数后写入文档；整个系统提示词总量受宿主与所用插件影响，不作为本预设的验收预算。
- 部署生效方式：preset 行随插件 bundle patch 生效，desktop profile 需完全退出重启，web profile 刷新页面；已有会话保留各自记录的预设。