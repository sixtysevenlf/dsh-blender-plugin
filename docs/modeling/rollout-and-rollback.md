# 建模工作流的启用和回退

[第 2 组](../../openspec/changes/rebuild-agent-modeling-workflow/tasks.md)从策略开始。[版本 1 的矩阵](../../src/modeling/rollout.ts)逐项记录任务号、旧路径、候选行为、Web 与 Desktop 的目标版本。两个目标均按 `0.4.0-alpha.1` 规划，依据见[早期探针](early-host-probes.md)。矩阵行表示预留的选择位置。是否已接入、是否被真实宿主验证由各片测试和实测记录说明。登记本身不会安装预设、执行新动作或改变推荐顺序。

## 如何在隔离测试进程中选择

启动前给 **本次进程** 的 `DSH_BLENDER_MODELING_ROLLOUT` 传 JSON。下例只让 Web 选择预设、目录与短入口，Desktop 维持原路径。`version` 是操作者核实后填写的目标版本，不是自动识别或对宿主版本的证明。目标取自宿主的 profile，不能用环境声明替换实际 profile。未识别的目标保留原路径。

```json
{"web":{"version":"0.4.0-alpha.1","enable":["2.1","2.2","2.3"]},"desktop":{"version":"0.4.0-alpha.1","enable":[]}}
```

- `2.1` 增加可选的 `blender-modeling`，旧 `blender-all` 保留。`2.2` 选择原生知识目录。`2.3` 只在该目录内选择短路由。`2.4` 至 `2.7` 的正文由目录和入口控制，无独立开关。
- `2.8` 只允许在有可靠宿主能力时按明确标签预载基础文档，`2.9` 向已选择的新 persona 和短入口加入软指引。测试整套组合时在同一端同时指定前置切片。选择下游不会隐式开启上游。
- 第 3 至 9 组的实现片各自绑定回调。验收、回放、文档、编译期生成和 9.11 清理没有独立运行开关。切片不会授予权限、绕过检查或恢复已删除的算子。跨写入边界仍需正式授权。

## 接入和回退

1. 在对应切片的范围内先提交失败回归。让实际入口只依赖 `modelingSelectors(profile)` 返回的命名选择器，传入两个惰性回调。旧路径不得提前创建候选资源。工具层、Web 层和插件入口不能保存、读取或判断开关。ESLint 对这些位置执行同一规则。
2. 在 Web 与 Desktop 的各自测试中覆盖缺省、显式开启、清空和错误版本。`inspect` 供策略诊断使用，未知目标、未知切片、版本不符或错误格式返回带 `code` 的拒绝。候选已执行后发生异常时不能重放旧写入。每次选择都重新读取环境。注册在启动时完成的预设和 provider 需要重载对应插件或启用全新隔离进程，不对既有会话强行换装。
3. 删除该端的 `enable` 中对应条目或移除本次环境设置。保留账本、工程、证据和未知的后续 schema 字段。若需回到包含旧实现的构建，连同匹配版本的声明与生成物回退。运行时不重新发布已退役的旧名。
4. 只有 9.3 的批准门版本和哈希可核实、9.6 两端分别通过、7.3 联合探针、9.7 校准和迁移审计均通过后，才在 9.11 清除开关并验证常开路径。任一端失败或证据不足时保持显式选择。保留综合预设与合法 Python 通道。

The two targets opt in independently. An entry in the matrix is not an installation or acceptance record. Removing a selection preserves project data and never replays a failed write.
