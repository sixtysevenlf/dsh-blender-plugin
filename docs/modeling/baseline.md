# 建模工作流实施基线

记录于 2026-12-24（UTC+8），开始任务 1.1 前，从干净的 `dev-sixtysevenlf` 工作树执行。后续更改按[写入职责与合流规则](parallel-ownership.md)拆分。知识预览的来源单列在[历史索引](legacy-skill-archive.md)。

| 对象 | 实测版本或标识 | 核对方式与边界 |
| --- | --- | --- |
| 起点 HEAD | `2f08157b4f4e4748cd9fee3e6b01df456bf559a2` | 本地与同名远端一致。保留已有知识预览，不代表预设已上线 |
| 共享 dev | `843d1c7e8b69ccb48e21c5c46276067983db1092` | 与分叉点 `5288841` 的根树均为 `7825a4dffecdfd511c385d73d40e19d631ea9f18`。本 change 目录的树均为 `67a24f11c9e8bdd6bbb5ac6ed04c052fbd0bdb82` |
| 插件与桥 | `3.1.0-alpha.2` · 扩展 `2.1.1` · 协议 `13` | 读取仓库清单和派生计数。六工具、36 族、239 个目录条目仅为起点快照 |
| Node.js / npm | `24.22.3` / `11.16.0` | 将受支持版本置于此次进程的 PATH 首位，用同一 Node 运行 npm CLI |
| Python 测试环境 | CPython `3.13.12` · pytest `8.4.2` · NumPy `2.5.5` | `PYTHON` 指向带测试依赖的解释器，启用 UTF-8。独立于 Blender 内嵌解释器 |
| 真实 Blender | `4.2.23 LTS` · `d0cbe84903e8` · Python `3.11.7` | Windows x64 便携包 SHA-256 `82e791475779a7342424a480bdde9a20b43710da9264c60346125aa16cd910cb` 与项目 PR 工作流相同。工厂后台进程读取版本并断言后台及 4.2，退出 0。另有 5.2.6，不作语义基线 |
| DSH Web | `0.4.0-alpha.1` | `dsh --version`，在独立 DSH_HOME 读取 web 默认组件并检查 `dsh web --help`。版本口径为运行这个 profile 的发行版 |
| DSH Desktop | `0.4.0-alpha.1` | Windows 应用 FileVersion 与随附 desktop-host CLI 版本相符。此处不推断桌面视图或会话可用性 |
| OpenSpec | `2.4.1` | 本机 CLI 识别 `rebuild-agent-modeling-workflow`。不修改全局安装 |

## 后续独立证据

- [双端入口与协同实验](early-host-probes.md)分别记录宿主、只读界面、实际模型与离线几何结果。
- [接口冻结草案](interface-freeze-v1.md)只约定后续实现边界。
- [旧算子清单](legacy-operator-inventory.md)区分实际副作用、发布状态和待核记录。

## 改动前执行记录

| 命令 | 结果 | 范围 |
| --- | --- | --- |
| `npm run typecheck` | 退出 0 | build、tests、web 三个 TypeScript 项目 |
| `npm run test:contract` | 退出 0 | 函数预算通过，Vitest 53 个文件、435 项通过，构建成功。此命令在该提交没有启动 pytest |

复测从上面的 HEAD 或独立工作树开始。按 [AGENTS](../../AGENTS.md) 准备依赖，在当前进程指定 `PYTHON`、`PYTHONUTF8=1` 和 `PYTHONIOENCODING=utf-8`，确认 Node 版本后依次执行表中命令。Python 契约另外运行 `npm run test:python-contract`。真实几何测试将 `DSH_BLENDER_EXE` 指向通过校验的 4.2 可执行文件，禁止复用日常场景。Web 与 Desktop 须分别准备干净的 profile 和独立工作区。

这是改动前的回归基线。未据此宣布模型已读 Skill、真实授权已生效、旧算子可下线或内容已经验收。当前任务的范围和可复查条件见[任务清单](../../openspec/changes/rebuild-agent-modeling-workflow/tasks.md)。
