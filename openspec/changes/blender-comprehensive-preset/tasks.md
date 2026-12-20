# Tasks

## 1. 预设声明与组成

- [x] 1.1 新增预设结构契约测试 `tests/unit/js/preset-contract.test.ts`：读取 `cordis.patch.yml` 文本（不新增依赖），断言存在 `preset-blender-all` / `@deepseek-ai/dsh-agent-preset` 条目且 `id: blender-all`、`name: "Blender 综合（建模 + 动画）"`、`order: 40`；plugins 只含 persona、tool-registry-ptc、平台条件 tool-bash/tool-pwsh、tool-jobs、tool-fs（`applyPatch: false`）、tool-fs-search、tool-web（`fetch: true`）与 compaction 组；不含 skill-filesystem/tool-skill/agent-instructions/time-context/tool-subagent*/plan-mode/tool-todo/tool-goal/tool-ask-user/present/tool-document 等行；预设声明不包含作用于全局/第三方工具的 allow/deny/restrict 过滤配置。
  - Scope: `tests/unit/js/preset-contract.test.ts`
  - Out: 不修改 `cordis.patch.yml`、`src/`、`scripts/`、依赖与其它测试
  - Verify: 运行 `node node_modules/vitest/vitest.mjs run tests/unit/js/preset-contract.test.ts`，此时应以「未找到 blender-all 预设」类断言失败（exit 非 0），且失败来自契约断言而非测试加载/语法错误。
- [x] 1.2 在 `cordis.patch.yml` 现有 `- insert:` 列表中追加 `preset-blender-all`（`@deepseek-ai/dsh-agent-preset`，`config.id: blender-all`、`config.name: "Blender 综合（建模 + 动画）"`、`config.order: 40`）条目及约定的 `config.plugins` 完整列表：persona（先放简短 prefix 与占位 suffix）、tool-registry-ptc、按平台条件互斥的 tool-bash/tool-pwsh、tool-jobs、tool-fs（`applyPatch: false`）、tool-fs-search（`sampleOverCapGlobResults: false`）、tool-web（`fetch: true`）、compaction 组（compaction-basic + command-compact + tool-result-pruner，阈值 8192/4096/1024）；不加入任何被排除的 DSH 内置工具行，不添加工具过滤。
  - Scope: `cordis.patch.yml`
  - Out: 不修改 `src/`、`lib/`、`package.json`、工具面/协议/addon 相关文件、既有插件行
  - Verify: 运行 `node node_modules/vitest/vitest.mjs run tests/unit/js/preset-contract.test.ts`，结构、组成、平台条件与配置断言全部通过（exit 0）；并人工核对 `cordis.patch.yml` 中 `preset-blender-all` 的 `plugins` 列表与设计一致。

## 2. 综合提示词与文档

- [x] 2.1 追加/修订 `tests/unit/js/preset-contract.test.ts` 的提示词契约测试：从 `cordis.patch.yml` 提取 `persona.prefix` 与 `persona.suffix` 文本，按保守估算（非 ASCII 字符每字 1 token、ASCII 每 3 字符 1 token 向上取整）断言合计 ≤ 16,000 tokens；断言文本为英文（不含 CJK 字符），包含 `modeling` / `animation` / `delivery` 主题标记及 `blender_py` / `animation_report` 关键标识；断言不出现 `skill` 词（不区分大小写）与 `blender-modeling`；断言文本中出现的 `{{…}}` 模板变量均在已注册白名单内（例如 `provider` / `model`），出现其他变量即失败。
  - Scope: `tests/unit/js/preset-contract.test.ts`
  - Out: 不修改 `cordis.patch.yml`、`src/` 与文档
  - Verify: 运行 `node node_modules/vitest/vitest.mjs run tests/unit/js/preset-contract.test.ts`，在 2.2 重写完成前应对当前中文/冗余提示词以英文断言失败（exit 非 0），失败断言可定位到提示词契约。
- [x] 2.2 将 `cordis.patch.yml` 中 `persona.prefix` 与 `persona.suffix` 重写为英文精简版（替换已有中文版）：对齐 DSH 内置预设（ptc：短 prefix，工具说明由插件/SDK 自动注入）与 DSH Flash Preset（行为纪律，不写工具目录）的思路。prefix 用一句英文声明 Blender 综合代理（可含 `{{model}}`）；suffix 保留角色与硬约束/跨工具政策、建模工作流（从 `skills/blender-modeling/SKILL.md` 蒸馏决策树、标准流程、关键门与常见坑）、动画工作流（fps/帧范围、rig/约束/关键帧/action/NLA/drivers、`animation_report` 验收、预览与渲染、常见坑）、交付与输出纪律（gate 三态、`require_gate`、真实产物与证据、控制图片/日志体积）。必须删除/压缩：PTC 与通用工具调用手册（`run_code` 语法、shell/fs/search/jobs/web 用法）、六个 `blender_*` 工具 action/参数/默认值速查、建模段长 op 清单、`animation_report` 参数表及重复表述；保留 SDK/guidance 未覆盖的跨工具规则（GUI 优先/何时转后台、写作用域声明、`blender_run` jobId 与 `job_*` 注册表区分、verdict 三态/证据、未支持功能、交付门要求）以及领域工作流与常见坑。Markdown 仅在提升结构时保留（标题、短列表、工具名/标识符反引号），不用大表格或大量装饰符号。正文为英文，仅允许已注册模板变量 `provider` / `model`，不出现 `skill` 词或 `blender-modeling`；硬上限 16,000 tokens，记录新的保守估算值。
  - Scope: `cordis.patch.yml`
  - Out: 不修改技能文件、`src/`、测试文件与文档
  - Verify: 运行 `node node_modules/vitest/vitest.mjs run tests/unit/js/preset-contract.test.ts` 全部通过（exit 0）；测试输出中打印的 persona 保守估算值 ≤ 16,000；记录该估算值供 2.3、2.4 与 3.3 使用。
- [x] 2.3 更新/修订文档：`README.md`（英文）与 `docs/zh/README.md`（中文）说明 `blender-all` 预设的 id/显示名、原生工具组成、不拦截/不过滤第三方插件工具、DSH 0.3.x 支持范围（验证于 0.3.0-rc.3，旧版本不支持/未验证）、desktop 需完全退出重启 / web 刷新页面、已有会话保持原预设；`docs/操作教程.md` 增加/修订预设使用章节，写明 persona 保守估算值与 token 预算口径（persona ≤16,000 tokens；本预设新增的提示词——persona prefix/suffix、预设显式挂载工具的 guidance、PTC-only 指令与 SDK 固定说明、`run_code` schema、预设挂载的 DSH 工具 SDK 声明——优先 ≤16,000 tokens、硬上限 ≤20,000 tokens；tokens 而非字符数；不计入 DSH base/web 固定 sections、Computer Use（`computer-use:dsh-cua` 与 `cua_run_code`）、Blender 6 工具声明、其他全局/第三方插件工具与提示词；整个系统提示词总量受宿主与额外插件影响，不作为本预算对象）；`CHANGELOG.md` 增加/修订本次条目。已提交文档若仍按旧的“干净 profile 初始系统提示词总量”口径书写，在本任务中修订；按 2.2 的新估算值更新 persona 保守估算值；若文档描述提示词语言/风格，写明英文精简版、对齐 DSH 内置/Flash 预设思路、不复述自动注入的工具手册。
  - Scope: `README.md`、`docs/zh/README.md`、`docs/操作教程.md`、`CHANGELOG.md`
  - Out: 不修改 `cordis.patch.yml`、`src/`、测试、版本号与其它文档；不改变既有版本引用（除版本同步需要外）
  - Verify: 在这 4 个文件中检索到 `blender-all`；`README.md` 与 `docs/zh/README.md` 的预设说明中英文对应一致；`docs/操作教程.md` 含与契约测试一致的 persona 新估算值（≤16,000）、预设新增提示词的 `16,000` 目标 / `20,000` 硬上限 tokens 表述、计入范围与排除范围；描述提示词时写明英文精简版与 DSH 预设风格对齐；`CHANGELOG.md` 新条目列出预设组成与兼容版本。
- [x] 2.4 自查提示词去重与风格：逐节对照已捕获的系统提示词（`tools:ptc-only`、`tool:pwsh`/`read`/`write`/`edit`/`glob`/`grep`/`jobs`/`web_search`/`web_fetch` guidance、`tools:sdk` 工具声明）与 `blender_op(op="catalog")` / 家族 help / `animation_help`，确认 `cordis.patch.yml` 的 persona 不再包含独立通用工具调用手册、六工具参数/action 速查、完整 op 长清单或 `animation_report` 参数表；确认英文、轻量 Markdown、跨工具政策与建模/动画工作流仍在。
  - Scope: `cordis.patch.yml`
  - Out: 不修改技能文件、`src/`、测试与文档；不改写已捕获的宿主内容
  - Verify: 逐节自查结论记录在 `temp/preset-e2e/report.md`（或任务备注）中；`node node_modules/vitest/vitest.mjs run tests/unit/js/preset-contract.test.ts` 仍通过（exit 0）；抽查提示词符合 OpenSpec 的英文/精简结构要求。

## 3. 干净 profile 实测与集成验收

- [x] 3.1 在 `temp/preset-e2e/` 下建立只安装 dsh-blender-plugin 的临时 DSH_HOME/profile（不装 flash-presets/billion-context 等全局插件）并启动 desktop/web profile：断言预设卡可见；新会话顶层直接可调用工具只有 `run_code`；PTC SDK 包含 6 个 `blender_*`、当前平台 shell、`read`/`read_image`/`write`/`edit`/`glob`/`grep`/`job_output`/`job_list`/`job_kill`/`web_search`/`web_fetch` 且无 `apply_patch`。
  - Scope: `temp/preset-e2e/`（实测脚本、临时 DSH_HOME/profile 与报告，gitignored）
  - Out: 不修改产品代码、`cordis.patch.yml`、已提交测试与文档；不写入 `temp/preset-e2e/` 之外的路径
  - Verify: `temp/preset-e2e/report.md` 记录逐项可观察结果与命令输出：预设卡存在、顶层工具仅 `run_code`、SDK 工具清单符合预期；任一断言不成立即任务未完成。
- [x] 3.2 在同一干净 profile 中做实际调用验证：在 `run_code` 程序内用当前平台 shell 执行一条输出固定文本并返回退出码的命令，断言输出文本与退出码；在 `run_code` 程序内调用一个 Blender 工具（如 `tools.blender_op` 的只读 catalog/help 或 `tools.blender_session` 的 list/help）得到可观察回执或结构化错误；断言直接调用 `blender_py`、`pwsh`/`bash` 等非 `run_code` 工具失败。
  - Scope: `temp/preset-e2e/`
  - Out: 不修改产品代码、`cordis.patch.yml`、已提交测试与文档；不写入 `temp/preset-e2e/` 之外的路径
  - Verify: `temp/preset-e2e/report.md` 记录三条结果及原始输出：shell 输出与退出码符合预期、Blender 工具调用返回可观察回执/结构化错误、直接调用非 `run_code` 工具返回失败；任一不成立即任务未完成。
- [x] 3.3 使用最终英文精简版提示词，按 design 的测量接缝捕获会话首轮 system prompt 与 tools 全文，再按 section / tool 归属只筛出本预设新增的提示词（persona prefix/suffix、预设挂载工具 guidance、PTC-only 指令与 SDK 固定说明、`run_code` schema、预设挂载的 DSH 工具 SDK 声明），用实际 tokenizer 或 `count_tokens` 接口统计 tokens：断言 MUST ≤ 20,000 tokens；优先 ≤ 16,000 tokens；若 16,000 < 总数 ≤ 20,000，记录实际数值与原因；若 > 20,000 判失败。MUST NOT 计入 DSH base/web 固定 sections、Computer Use（`computer-use:dsh-cua` 与 `cua_run_code`）、Blender 6 工具声明、其他全局/第三方插件工具与提示词；不得用整个干净 profile 系统提示词总 token 数替代本预算。
  - Scope: `temp/preset-e2e/`
  - Out: 不修改产品代码、`cordis.patch.yml`、已提交测试与文档；不写入 `temp/preset-e2e/` 之外的路径
  - Verify: `temp/preset-e2e/report.md` 记录捕获方式、英文精简版 persona 的保守估算与实测 tokens、section/tool 筛选规则、token 统计口径（tokenizer 或 `count_tokens`）、实际预设新增提示词 token 总数与 profile 条件，且总数 ≤ 20,000（若 >16,000 附原因），并明确列出被排除的非预设内容（Computer Use、DSH base/web、Blender 6 工具、第三方工具）；若用整个系统提示词总数、字符数或未标注的近似值冒充 token 预算，任务未完成。
- [x] 3.4 在干净 profile 中安装一个注册新工具 `demo_probe` 的测试插件（插件代码放在 `temp/preset-e2e/`），使用 `blender-all` 预设新建会话：断言 `demo_probe` 出现在 PTC SDK 声明中且可在 `run_code` 程序内调用，预设无需修改。
  - Scope: `temp/preset-e2e/`
  - Out: 不修改产品代码、`cordis.patch.yml`、已提交测试与文档；不写入 `temp/preset-e2e/` 之外的路径
  - Verify: `temp/preset-e2e/report.md` 记录 `demo_probe` 出现在 SDK 且 `run_code` 内调用成功/返回预期结果的输出；任一不成立即任务未完成。
- [x] 3.5 将 3.3 实测的预设新增提示词 token 总数、统计口径（tokenizer 或 `count_tokens`）、筛出规则与排除项以及测试条件写入 `docs/操作教程.md` 的预设预算章节，并与 2.3 的表述一致。
  - Scope: `docs/操作教程.md`
  - Out: 不修改测试、`cordis.patch.yml`、`src/` 或其它文档
  - Verify: `docs/操作教程.md` 中出现的 token 数与 `temp/preset-e2e/report.md` 的 3.3 实测值一致（≤ 20,000；若 >16,000 注明原因），并写明 tokens 口径、计入范围、排除项与「本预设新增的提示词」预算定义。
- [x] 3.6 运行打包与完整校验：`npm pack --dry-run` 输出包含 `cordis.patch.yml`；运行预设契约测试、类型检查、格式检查与完整 gate；确认模型工具仍为 6、family 36、op 239、addon command 25、protocol 13、route 29，既有 skill 与插件入口行为不受影响。
  - Scope: 仅允许修复本次失败时改动 `cordis.patch.yml`、`tests/unit/js/preset-contract.test.ts`、`README.md`、`docs/zh/README.md`、`docs/操作教程.md`、`CHANGELOG.md`
  - Out: 不修改与预设无关的代码、生成物或契约基线来让检查通过
  - Verify: `npm pack --dry-run` exit 0 且输出含 `cordis.patch.yml`；`node node_modules/vitest/vitest.mjs run tests/unit/js/preset-contract.test.ts` exit 0；`npm run typecheck` exit 0；`npm run format:check` exit 0；`npm run gate` exit 0（gate 内含计数与契约校验）；并确认契约测试输出/现有计数断言仍为 6 tools / 36 families / 239 ops / 25 addon commands / protocol 13 / 29 routes。

## Workflow follow-up

- 按项目审查要求完成 plan review 与实现 review 后再 apply / archive。
- 实现并验证通过后归档 change 并同步 `openspec/specs/blender/agent-preset/spec.md`。