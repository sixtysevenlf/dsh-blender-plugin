# 建模工作流的写入职责与合流顺序

参照[设计的并行约定](../../openspec/changes/rebuild-agent-modeling-workflow/design.md)及[起点](baseline.md)。以下是个人分支的角色约定，尚未给其他开发者指派任务。一个目录只有一个合入负责人，协助编写不产生第二个合入权。当前 `sixtysevenlf` 负责本分支第 1 组，临时兼任其集成角色。未来各线开始前再由协作者确认人选。DNN 由独立 change 维护，建模工作不写该实现或视觉清单。

| 唯一 owner | 路径（子目录随最近匹配的父路径） | 内容与合流条件 |
| --- | --- | --- |
| H · Host | `src/modeling/`、`guidance/`、`operators/`、`tasks/`、`web/`（后四者在前者下） | 2.0 首次登记边界并集中管理开关。之后接入预设、按需知识、调用器、账本与只读投影 |
| H · Host | `src/host/`、`src/surfaces/web/`、`src/tools/op/`、`src/tools/py/`、`src/tools/see/` | 现有宿主适配文件只修改本任务获准的部分。入口和共享配置由集成负责人串行合入 |
| H · Host | `skills/blender-modeling/` 及 `references/{foundation,methods,recipes,rules}/` | 内容送开发者审阅。结构检查不替代正文确认，不单独激活叶子 |
| H · Host | `scripts/modeling-probes/`、`temp/modeling-probes/`、`tests/unit/js/modeling/`、`tests/integration/js/modeling/` | 两端证据分开，临时 profile 与会话资料不入仓，不依赖另一端成功 |
| P · Blender Python | `blender/python/dsh_blender_runtime/modeling/` 及 `gn/`、`evaluation/`、`actions/`、`adapters/`、`effects/`、`immediate/`、`recipes/` | 领域代码、引用与修订、求值、几何节点、评估和迁移适配。只移交声明，不自行改注册表 |
| P · Blender Python | 同一运行时的 `geometry/`、`workflow/`，`tests/integration/blender/modeling/`、`tests/unit/python/` 中本 change 的文件，`scripts/modeling-bpy-fixture.mjs` | 先测旧语义；输出预期和实测分别保留。一个实际 Blender 实例上的写操作串行 |
| I · 集成 | `contracts/source/`、`scripts/gen/`、`scripts/gen*.mjs`、`contracts/derived/`、`shared/protocol/`、`runtime/catalog/`、`runtime/core/dispatcher/`、`runtime/http/`、Python `generated/` | 源契约、投影、路由、目录、枚举、计数及生成锁唯一写入者。1.5 只冻结，4.0 才接入生成器 |
| I · 集成 | `src/plugin.ts`、`cordis.patch.yml`、`package.json`、边界配置、`runtime/core/sessions/`、`blender/addon/`、`scripts/test.mjs` 及通用 `scripts/` 的共享入口 | H、P 分别提交需求和互不重叠的补丁；按任务范围经 I 单写。普通测试入口与 DNN 写面隔离 |
| I · 集成 | `tests/contract/modeling/`、`tests/fixtures/modeling/`、`tests/unit/js/` 下共享测试入口、`temp/test-artifacts/` | 夹具指定领域作者，集成方核对后单次合入。各任务只写独立临时子目录 |
| I · 集成 | `docs/modeling/`、`docs/modeling/replay-evidence/v1/{baseline,candidate,report}/`、`temp/modeling-replay/`、`docs/zh/`、总览与变更日志 | H、P 提供原始证据，I 复核版本和脱敏。仅提交允许的长期证据，不上传私有记录 |

## 可并行部分和交汇点

1. 锁定起点、任务号和边界。先保留可失败的测试，每次提交追溯一个任务。新发现需要共享声明时先交给 I，不能在各层补一份私有表。
2. 第 1 组的实测结果与缺口按目标端登记。1.5 冻结契约后 I 才做 4.0。2.0 合入之前不创建 Host 建模实现。第 3 组的账本基础和第 4 组 Python 内核可按前置并行，3.6、3.7 需等待 4.0 至 4.2。
3. I 先核对双方源声明及工作树，再运行生成器，检查派生文件、类型、契约和实际环境。发现冲突时停止合流，未测端保留阻塞。共享文件每轮仅合入一份补丁。当前不会合入共享分支或调整其他人的工作树。
4. 旧能力必须逐项确认等价、差异、调用者与测试证据后才可切换。知识验收、真实会话、共享合入与发布各自记录，不能相互替代。
