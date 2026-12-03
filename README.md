# mcode-blender-plugin

把 **dsh-blender-plugin v3.0.6**（DSH × Blender 直连插件）适配到 **MiniMax Code** 的插件包源仓库。

上游：<https://github.com/sixtysevenlf/dsh-blender-plugin>（tag `v3.0.6`，commit `59f68b4`）· npm `dsh-blender-plugin@3.0.6`。

发布位置：本适配层以 `mcode-adapter` 分支发布在上游仓库，与上游 `main` 无共同历史（只含适配层，
不含上游运行时）；如需并回 `main` 请用 `git merge --allow-unrelated-histories`。

上游插件原本只能在 DeepSeek Harness（DSH）里跑：它的 15 个模型工具通过 Cordis 注册进 DSH 宿主，
工具执行时用 HTTP 打到本机后端进程（`lib/runtime/server.js`，默认 `127.0.0.1:9877`），
后端再去驱动 Blender。本仓库**不重写上游工具**，只补一层宿主适配：

```text
Blender addon ──► 上游后端 (127.0.0.1:9877) ──► 上游工具层 ──► 本仓库 MCP 适配层 ──► MiniMax Code
  (GPL, 未改)        (Node, 未改)              (15 个工具, 未改)      (mcp/server.mjs)
```

## 适配做了什么

| 上游组件 | 适配方式 |
|---|---|
| `lib/contracts/tool.js` 的 `defineTool`（来自 `@deepseek-ai/dsh-tools`） | 用 Node resolve hook 映射到 `mcp/shims/dsh-tools.mjs` |
| schemastery 形态探测 | 映射到 `mcp/shims/schemastery.mjs`（占位，避免上游打印误导性的"降级加载"日志） |
| 宿主 `ctx`（`effect` / `tools.register` / `get('attachments')`） | `mcp/server.mjs` 里的最小假 ctx |
| 工具入参表（`type: string/json/boolean/integer/number` + `required`） | 转成 MCP `inputSchema`（JSON Schema） |
| 工具回执（`{text, envelope?, image?, images?}` + 自带 `output.render`） | 复用 `output.render` 转成 MCP content；图片用假 attachments 服务捕获的 PNG 转 base64 |
| 后端拉起与 15s 看护 | 直接调用上游 `registerLifecycle(ctx, port, true)`，行为与 DSH 宿主下一致 |
| 随包建模 skill（MIT） | 作为 MiniMax Skill 放进 `skills/blender-modeling/`（frontmatter 收敛为 `name` + `description`） |
| `cordis.patch.yml` / `dsh.bundle` / DSH profile 软链 | 不需要，全部丢弃 |
| dsh-TUI 接缝（页脚状态、选中 chip、`@` 提及、`/blender` 命令） | MiniMax Code 侧暂无对应能力，本轮不移植 |

**没有改动**：Blender addon（`addon/dsh_blender_bridge.zip`，GPL-3.0-or-later）、Python 运行时
（`runtime/py/**`）、契约层（34 family / 228 op）、作业系统与后端。

## 目录

```text
.minimax-plugin/plugin.json   插件清单（MiniMax Plugin V1）
blender.mcp.json              stdio MCP 声明（command: node，args: ./mcp/server.mjs）
mcp/server.mjs                适配层：shim 注册 + 假 ctx + MCP JSON-RPC over stdio
mcp/resolve-hook.mjs          把 DSH 专用包名映射到本地 shim
mcp/shims/*.mjs               defineTool / schemastery 占位实现
scripts/build-package.mjs     拉取上游 npm 包 → 裁剪 → 组装可安装插件包
scripts/verify-package.mjs    按 MiniMax Plugin V1 校验包体、路径、清单、MCP、Skill
scripts/mcp-smoke.mjs         stdio 握手 + tools/list（可选 tools/call）冒烟
icon.png / icon-dark.png      插件图标
```

上游运行时（`lib/`、`runtime/`、`addon/`，约 700 个文件）**不进仓库**，由构建脚本从
`dsh-blender-plugin@3.0.6` 的 npm 包拉取并裁剪进 `vendor/`。

## 环境要求

- **Node.js ≥ 24.9**（上游 `engines` 要求），且 `node` 必须在 PATH 里 —— MiniMax 插件的
  `stdio.command` 只能写 PATH 中的可执行名，包内不能自带二进制、也不能跑安装脚本。
- **Blender**：上游只验证过 4.2 LTS，5.x 未验证（上游 issue #110 记录了 5.x 上 EEVEE 引擎名变化）。
  GUI 路线需要先在 Blender 里安装 `vendor/dsh-blender-plugin/addon/dsh_blender_bridge.zip`
  并点 Connect；纯无头路线（`blender_rt_worker` / `blender_rt_headless`）不需要 addon。

## 构建、安装与验证

```bash
# 1) 组装插件包到 dist/（需要联网拉 npm 包；已有 _stage/pkg/package 时直接复用）
node scripts/build-package.mjs

# 2) 可选：把本机 blender.exe 写进包内配置（不写则走上游自动探测，支持 Steam 安装）
node scripts/build-package.mjs --blender-exe "D:\\SteamLibrary\\steamapps\\common\\Blender\\blender.exe"

# 3) 校验包体与清单
node scripts/verify-package.mjs

# 4) stdio 冒烟：initialize + tools/list（不碰 Blender）
node scripts/mcp-smoke.mjs

# 5) 装到本地插件目录（默认 ~/.minimax/plugins/mcode-blender-plugin，可用 MINIMAX_DATA_DIR 覆盖）
node scripts/build-package.mjs --install
```

装好后 MiniMax Code 会自动扫描到本地插件；MCP 服务器随会话启动，首次调用工具时上游后端会被自动拉起。

## 工具面（15 个，与上游 v3.0.6 一致）

`blender_rt_see` · `blender_rt_do` · `blender_rt_watch` · `blender_rt_worker` · `blender_rt_plan` ·
`blender_rt_headless` · `blender_rt_job` · `blender_rt_loop` · `blender_rt_txn` · `blender_rt_preset` ·
`blender_rt_perf` · `blender_rt_opt` · `blender_rt_cmd` · `blender_rt_commands` · `blender_viewport`

不确定用哪个 op 时先 `blender_rt_plan(op="catalog")`。

## 与 DSH 版的差异

- **没有 TUI/Web 接缝**：页脚通道状态、选中物体自动进草稿、`@` 提及场景对象、`/blender` 命令、
  DSH Web 的 Presence 侧栏都不存在。后续可用 MiniMax 插件扩展（状态条 + 侧边面板）补一部分，
  但扩展目前还不能通过第三方表单上架。
- **图片以 MCP image content 返回**（base64 PNG），不再走 DSH 的 attachments 服务。
- **租约 holder** 默认 `mcode-<pid>`（可用 `DSH_BLENDER_HOLDER` 覆盖）。
- **后端进程常驻**：上游后端是 detached 子进程，MCP 服务器退出后仍然存活，下次启动按端口探活复用。
  需要停掉时用 `blender_viewport(op="stop")` 或结束 `lib/runtime/server.js` 进程。

## 已知风险（沿用上游，未在本仓库修复）

- 上游以 alpha 状态迭代：`blender_see` 在 Win11 + Blender 4.2 + OpenGL 上曾返回条纹噪点（#98）、
  自定义视角曾必然失败（#97）、渲染作业可能静默报 completed 并丢参数（#110）。
- 插件通道本质是任意代码执行（`blender_rt_do` / `blender_rt_headless` 等同 shell），
  上游 issue #104 指出执行范围未收窄。MiniMax Code 的工具确认只能提示、不能约束范围。
- 本适配层只做过静态校验与 stdio 握手验证；**真实 Blender 联调需要在本机验证**。

## 许可

- 本仓库的适配层代码由仓库所有者决定许可（如需开源请自行添加 LICENSE）。
- 上游组件保留各自许可：宿主插件 BSD-3-Clause、Blender addon GPL-3.0-or-later（含源自
  `ahujasid/blender-mcp` 的 MIT 代码）、随包建模 skill MIT。详见 `THIRD-PARTY-NOTICES.md`。
- 上游版本固定在 **3.0.6**（tag `v3.0.6`）；升级上游版本需要重新跑构建与冒烟。
