# DSH 本地直属 Agent 的联合授权实测

关联[独立变更](../../openspec/changes/bind-native-agent-delegation/tasks.md)、[原建模任务 1.4](../../openspec/changes/rebuild-agent-modeling-workflow/tasks.md)和[早期宿主报告](early-host-probes.md)。本轮在 Windows 上使用 DSH Web 与原生 Desktop Host 0.4.0-alpha.2、Blender 4.2.23 LTS `d0cbe84903e8`、正式桥 2.1.1 协议 13。两端的原生主子 Agent、Gateway、扩展与合法写入均在各自同一轮完成，未将多个运行的证据拼接为一个会话。

## 版本与独立证据

2026-12-26 循序检查基线、补丁和最终包。基线中两个真实会话被映射成 main。先在 `agent/created` 和 `subagent/start` 分别取样，确认前者早于正式驻留。在发布通知的所有监听完成后核对 `rootOf` 与注册表对象。最终试验在已准入的子项 `agent/pre-step` 内走正式 `tools.execute` 和 `run_code`，试验程序完成后返回 `reject`，两个目标都记录到零个模型步骤。没有外发对话、复用登录或修改宿主；这项实验不验证模型自主委派、建模预设内置 spawn 工具或 Desktop 前端面板。

- 正式实现起点 `82cb1af7f0b71d1f126162c557396016c8a9a94d`。重打包的 SHA-256 为 `b276925bd33218499187d08eb08b3fdbc2c456f75dec80bfc4036df1907ed0f9`。随仓库扩展 ZIP 为 `3a617abf491b57d0bb041a1e25613964b18c86282c124fcc79ef808e2ce6611c`。
- Web 试验 `w-joint3c` 的 `native-evidence.json` 摘要为 `e9c0ace75c159de18a44c46045136860b371dbccfb9304a2373cecf94b020d2d`。按已确认的测试子进程权限运行。
- Desktop 试验 `d-joint3c` 的同名摘要为 `5a13555809da18a6b3cbd9bd97ef86477346e71ca5b440c27ab0d66b14785fc2`。采用[上游同版集成入口](https://github.com/deepseek-ai/deepseek-harness/blob/22f5e5ba5fe4990824a6d5101e75d752763d9ac0/apps/desktop/scripts/smoke-runtime.ts#L51)，使用独立只读 profile。没有打开桌面聊天窗口。
- 首轮已见七步结果，但缺少逐次工具回调编号及完整恢复字段，严格校验拒绝。第二轮补齐后两端都通过，随后修复隐式实例匹配和失主心跳问题，又用以上新包重跑。启动时 `status` 核实仅一个就绪扩展且实例相符，`doctor` 返回 `ok=true`，未返回顶层 `kind`，不据此声称安装状态验收通过。

## 函数预算整理后复验

`f47e74b730ac9538493bd067fb76506f09f772c7` 将初始化和虚拟控制检查拆出，未新增预算豁免。打包 SHA-256 为 `0d20914b02a634fecaea4bd90be58724cbf5b8a80772395aed33e2a747796a89`。在该包上再次运行两套独立实景。Web 的 `w-joint4d` 报告 SHA-256 为 `fe7d584e64aa3a0b74d4f45021f7b734a638a6d3d0b8685b20f7f572f9f1da60`，Desktop Host 的 `d-joint4d` 为 `79450b173408a38cda20ab9d94f72d8573cbb6eb82f87337ec0f09d5fbed0f82`。两份均复现下表全部步骤，独立场景、实际身份、只读观测、拒绝码、恢复结果和关闭记录均重新核对。主变更的 1.4 勾选以此次复验为依据。

## 现场记录

两个试验各自仅使用专用工程副本、独立测试进程、不同回环端口与资料目录。官方 `spawn` 生成不同的会话与 Agent 标识。只有直接子项具备真实父级、深度 1、同一活跃根和原生对象，在同一 Host 的同一 Blender 实例内附着。每步 `callerSession` 记各自真实 DSH 会话的匿名摘要，`session` 单独记共享 GUI 会话摘要，不能互换。所有权记录不变。每个试验的七步如下。

| 顺序 | 主体和动作 | Web | Desktop Host |
| --- | --- | --- | --- |
| 1 | 主项在已附着实例读取布尔目标 | 体积 6，右界 0.5 | 体积 6，右界 0.5 |
| 2 | 主项指定已附着的子 Agent 及其独立会话，授予 30 秒 exclusive | 实际目标匹配 | 实际目标匹配 |
| 3 | 子项仅把 `ProbeCutter` 的 X 从 1.5 移至 0.5，并测量 `ProbeTarget` | 体积 2，右界 −0.5 | 体积 2，右界 −0.5 |
| 4 | 主项经 `blender_inspect` 的 `get_object_info` 独立复查 | 基础顶点 8，右界 −0.5 | 基础顶点 8，右界 −0.5 |
| 5 | 主项撤销该笔授权 | `revoked` 仅含该 ID | `revoked` 仅含该 ID |
| 6 | 子项在仍附着时尝试把同一切具恢复到 1.5 | `scope_required` | `scope_required` |
| 7 | 主项重新测量切具、目标和求值顶点 | 切具 0.5，体积 2，摘要未变 | 切具 0.5，体积 2，摘要未变 |

收尾由主项将切具恢复为 1.5。目标体积恢复为 6，排序顶点摘要从 `63b55d9a07f9…` 恢复为 `8446a0a7acb6…`，与两次独立对照相同。子项脱离、主项释放、扩展试验进程停止。两端均观察到 `subagent/end` 和注册表注销。工具执行回调的 `ok=true` 只表示投递成功，业务拒绝单独核验 `resultCode`。运行资料中不保留工具可用的授权、私有 IPC 引用、原文消息或密钥。

## 复查

在项目 `temp/modeling-probes/` 内按试验名放置同轮的几何副本、`preparation.json`、`control.json`、扩展启动元数据、`native-evidence.json` 和七份独立 `.evidence` 文件。示例使用完成隔离修正后的第三轮名称。检查最终构建时，分别将试验名替换为 `w-joint4d` 和 `d-joint4d`。

```sh
node scripts/modeling-probes/native-delegation-probe.mjs --check
node scripts/modeling-probes/native-delegation-probe.mjs --verify web w-joint3c
node scripts/modeling-probes/native-delegation-probe.mjs --verify desktop d-joint3c
```

成功退出 0，错端、缺文件或事件不一致退出 3。每次还在内存核查八类错误记录。校验器比较原始字节摘要、身份、工具回调、动作顺序、实例、独立观察和恢复。它不产生联合事件或签发身份，材料出处仍需独立复核。旧校验器使用同一 DSH 会话的原口径，未用同一字符串代替新的两份身份。

## 适用范围

只支持本次已验证的本地同 Host 直属关系。命名父字段、历史会话、其他根、孙级和未确认的 provider 不能建立委派。外接 Gateway 或未取得活跃证明时保持旧的跨会话拒绝。写入限于已显式授权、可核对实例的 Python 调用。未改 Blender 生产桥、DNN、身份来源或模型可见操作名。模型自主读取和视图交付仍需原任务 1.3 与 2.2 单独验收。
