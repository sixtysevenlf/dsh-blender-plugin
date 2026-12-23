# Tasks

> 执行纪律：每个新行为的 `[RED]` 任务必须先提交并可复现地失败，失败原因必须是对应行为缺失，而非语法、环境或 fixture 损坏；随后相邻实现任务只做到测试 green。纯抽取/回归任务先锁 green 的 characterization/golden；纯文档/证据任务按各自 Verify。任一任务只有在自身 Verify 通过后才可勾选，不为通过而删测试、放宽断言、skip、retry 或提前改生产代码。

## 执行顺序、依赖门与并行分工（非复选框）

> 本节约束排程，不改变任何任务的 Scope/Out/Verify，也不减少每个行为的 [RED]→实现顺序。编号用于定位；下表才是可并行执行的依据。两个任务可同时开始须同时满足：所有前置已完成并合入主干；Scope 的文件互不相交；不读取对方尚未交付的输出；测试 fixture 不共享写状态。

### 并发总则

- 表中的前置是最低安全门槛，必须连同其前置递归满足；标“无/—”的 RED 测试任务可在该文件无其他写者时立即起手。并行开发可在独立 worktree/分支进行，但一项任务实现只能在对应 RED 失败记录之后开始。
- 每个共享文件的写锁是独占的；拿到锁的一方可连续完成自己的任务，另一方等合入后再改。只读查看、设计讨论和互不重叠的新文件测试不算抢锁。
- 推荐每人固定一条主泳道以减少切换，但泳道可以交换。A/B 是角色建议，不是新的 Scope 限制；临时支援时按任务表前置与写锁交接。
- 任务表中未列的新增并行机会必须先核对 Scope/接口并更新本节，不在实现时口头放宽 RED、证据门或共享文件锁。
- **与其他 change 的边界：** 本表只协调 DNN 内部及现有两条实现泳道。建模工作流／算子入口重构可有独立工作树与排程，不占本表 A/B 泳道名额，也不成为本 change 的前置。DNN 只拥有 vision/DNN 的模型、runner、adapter、runtime 与设置实现；不借机改建模 Kernel、建模预设／知识／任务账本、通用 OperatorRegistry／Invoker／Receipt。调用接缝恒为 host-local、session-free、read-only 的 vision dispatch／`blender_op`，内部 runner adapter 类型不外泄。
- **跨 change 共享面：** 下表单列的「跨 change 共享面」在与其他 change 合流时同样独占写入：DNN 只提交 vision 增量和必要接线，不整文件覆盖、不手改生成物、不回退对方增量。较独立的 RED 新文件可在隔离工作树先写，但共享文件合入必须串行并重生成；`240` 等计数是当前隔离基线预期，合流后以生成器输出为准。

### 建议两条泳道与当前起手

| 泳道 | 默认负责的任务域 | 可以从现在开始的串行链 |
| --- | --- | --- |
| A：推理核心 | 1.1–1.2；2.1–2.6、2.9–2.12；3.1–3.20；4.1–4.2 | `1.1→1.2→2.1→2.2→2.3→2.4→2.5→2.6→2.9→2.10→2.11→2.12`；其中 2.9 要等 B 的 2.8 |
| B：运行时平台/配置/设置 | 1.3–1.11、2.7–2.8；2.13（1.9、1.11与2.4就绪后）；4.3–4.11；5.1–5.13；6.1–6.8 | `1.3→1.4→1.7→1.8→1.9→1.10→1.11→2.7→2.8`，之后可在 `4.3→4.4` 与 `5.1→5.2→…` 间选独立文件继续；4.5 以后等 A 的 runner 交付 |
| 共享/任一方空闲认领 | 2.14、3.21、4.11、5.13、6.9 文档；7.x 验收 | 文档只在对应接口/证据稳定后写，所有共享 docs 合并串行；验收见 7.x |

**当前双起点**：A 立即做 `1.1→1.2`；B 立即做 `1.3→1.4`。B 的 `2.7→2.8` 与 A 的 OpenCV `2.3→2.6` 可同时进行；A 在 `2.9` 前等待 B 的 `2.8` 已合入。B 在进入 2.13 前交付 `1.9` 与 `1.10→1.11`；A 仅在 B 的 1.9 已合入后开始第一个写该文档的 adapter 实现 3.4。B 完成 2.x 后先做可独立的 4.3/4.4 与 G5；A 在 G2 完成后进入 G3。不要让 A/B 同时改 `inference/onnxruntime.py`、`inference/opencv.py` 或同一 adapter 共享写锁。

### 阶段检查点

| 检查点 | 完成并合入的任务 | 解锁的并行工作 |
| --- | --- | --- |
| C0 起手 | 无 | A：1.1→1.2；B：1.3→1.4；纯 RED 新文件可独立写 |
| C1 基础接缝 | 1.2、1.4、1.8、1.9、2.2 | A OpenCV 2.3→2.6；B 2.7→2.8、1.5→1.6 及 1.10→1.11；之后 A/B 各自 runner 与独立配置/托管任务并行 |
| C2 runner 交付 | 1.9、1.11、2.6、2.8、2.10、2.12 | A 开始 3.1→3.2→adapter 串行合入→3.19→3.20→4.1→4.2；B 做 G5 与可独立配置任务 |
| C3 推理/平台接口稳定 | 3.20、4.4、5.12 及必要文档 | B 4.5→4.6→4.7→4.8→4.9→4.10，随后 6.1→…→6.8；A 收尾 adapter/缓存/真实测试；4.9 RED 可与 4.8 并行准备 |
| C4 代码/文档完成 | G1–G6 全部（含 6.9） | 7.1 全量门；通过后 7.2–7.8 按机器/环境并行采集，7.9 最后 |

### 共享写锁

| 独占资源 | 必须串行的任务/顺序 | 说明 |
| --- | --- | --- |
| 协议测试与宿主热路径 | 1.1→1.5；1.2→1.6→3.20→4.6→4.8→4.10 | vision-dispatch.test 的 1.1/1.5、vision-dispatch.test 与 3.19 也须先后；4.8/4.10 同改 manager/main/runtime_resolution |
| OpenCV/ORT runner 文件 | 2.4→2.6→4.2；2.8→2.10→2.12→4.2 | 2.4→2.6 与 2.7→2.12 可跨人并行，但合入 4.2 前两条都完成 |
| adapter 共享集成 | 3.4→3.6→3.8→3.10→3.12→3.14→3.16→3.18 | 每个实现都改 registry/__init__/common/证据/docs；纯 RED 新文件可提前写，但实现必须一项接一项，只有当前持有者可写这些共享文件 |
| package.json | 1.11→5.2→5.4 | 三处打包资产清单依次改，不能同时提交 |
| 证据 JSON 与相关文档 | 2.13、3.4/3.6/…/3.18、7.2–7.8 | 实机采集可并行，落盘到共享 model-evidence/矩阵只由单写者按条合入；不得互相覆盖 |
| runtime-installer.ts / runtime-state.ts | 5.8→5.10→5.12 | 5.7/5.9/5.11 是只写新测试的 RED，可提前；实现共用状态/安装器文件必须串行 |
| 设置页 JS | 6.4→6.6→6.8 | 6.3/6.5/6.7 新测试文件可提前独立写；实现共用 dnn-runtime.ts、dnn.ts 等，须串行 |
| docs/ 共享文档与 CHANGELOG | 1.9、2.14、3.21、4.11、5.13、6.9 | 可按章节分头起草但不要并行改同一文件；6.9 是最终单一合并者，须最后做 |
| 跨 change 共享面（并行建模重构／算子入口改进） | 1.1→1.2 的契约/生成投影/计数断言，4.4→6.2 的 `src/plugin.ts`、`src/plugin-lifecycle.ts`，1.11／5.2／5.4 的 `package.json`，共享 docs/CHANGELOG | 不与外部 change 同时写同一工作树。DNN 只落 vision 增量：新增只读 `vision_infer`、DNN schema/RPC 必要接线，不重构通用工具／catalog、不删除或改名既有 `vision_*`。合流时先纳入对方已合入的基线，再从单一来源生成并只提交 DNN 增量；计数与锁断言按最新基线重算。`vision_detect` 保留为本 change 兼容入口，不受建模旧入口下线规则影响。 |

### 可直接并行的窗口

| 窗口 | 一方 | 另一方 | 合入门槛 |
| --- | --- | --- | --- |
| W1 当前起手 | A：1.1→1.2 | B：1.3→1.4 | 文件不相交；1.2 与1.4 各自 RED 后实现 |
| W2 基础铺开 | A：2.1→2.2→2.3→2.4→2.5→2.6 | B：1.7→1.8→2.7→2.8（以及先完成的1.5→1.6） | 两边不同文件；A 的2.9等B2.8 |
| W3 runner/平台 | A：2.9→2.10→2.11→2.12 | B：1.10→1.11→4.3→4.4→5.1→5.2→5.3→5.4等 | package.json 写者错开；B 不碰 A 的 Python runner 文件 |
| W4 adapter/托管 | A：3.1→3.2→逐个 adapter 串行合入→3.19→3.20→4.1→4.2 | B：5.5→5.6→5.7→5.8→5.9→5.10→5.11→5.12，并在进入 G5 前完成 2.13 | adapter 共享锁只由 A 持有；B 不碰 model_adapters/证据 JSON。1.9 已由 B 在 C1 交付；C2 后 B 在 1.9、1.11 与 A 的 2.4 就绪时完成 2.13，再进入 G5；A 的 3.4 同样必须等 1.9 已合入。若交换此任务，仍须保证证据文件只有一个写者 |
| W5 集成/界面 | A：完成剩余真实模型/缓存与证据采集 | B：4.5→4.6→4.7→4.8→4.9→4.10→6.1→6.2→6.3→6.4→6.5→6.6→6.7→6.8 | 等C3；A 可提供真实模型/runner 验证但不能同时改共享热路径或 settings |
| W6 实机验收 | 7.2 CPU/真实模型、7.3 受管CUDA、7.4自备 | 7.5 AMD、7.6其它平台、7.7 plugin、7.8自建cv2，可再分给指定验收者 | 先过7.1；不同机器可同时跑，evidence/docs 单写者按条合入，7.9最后 |

### 任务级依赖表

“直接前置”列出完成并合入的最低门槛；应连同其前置递归满足。7.x 的真实机器可提前排期，但正式勾选前必须满足对应 7.1 全门与各任务证据要求。

| Task | 直接前置 | 并行窗口/互斥说明 |
| --- | --- | --- |
| 1.1 | — | 可与 1.3、1.10、2.1、2.7、3.7、4.3、5.1、5.3 等无前置 RED 并行；与 1.5 共用 vision-dispatch.test，本项先行 |
| 1.2 | 1.1 | 与 1.3→1.4 等 Python 文件可并行；改 dispatch/生成协议，1.6 须等本项 |
| 1.3 | — | B 起手；与 A 的 1.1→1.2 文件不相交，可并行 |
| 1.4 | 1.3 | 与 A 的 1.1→1.2、2.1→2.2 可并行；1.9 等本项交付 |
| 1.5 | 1.1 | 只写测试；可在 1.2 实现期间并行写，但不能与 1.1 同时改同一测试文件 |
| 1.6 | 1.5、1.2 | dispatch.ts 与 1.2 串行；可与 Python runner/manifest 任务并行 |
| 1.7 | — | 独立 Python RED，可与 JS 任务或其它 Python 文件同时写 |
| 1.8 | 1.7 | 可与 A 的 2.1→2.2 并行；交付后解锁 3.1/3.3 |
| 1.9 | 1.4、1.8 | 文档/示例；可与 A runner 代码并行，但 docs/vision-models.md 与相关证据/文档写者串行合入 |
| 1.10 | — | 独立 JS 证据工具 RED，可与 A 1.1 或其它 Python 线并行；1.11 才写 package.json |
| 1.11 | 1.10 | package.json 独占写锁，与 5.2、5.4 串行；可与 A runner 线并行 |
| 2.1 | — | 纯 Python RED，可与 A 1.1 或 B manifest 测试并行 |
| 2.2 | 2.1 | 交付后解锁 2.3、2.9、3.1 |
| 2.3 | 2.2 | 可与 B 的 2.7 RED 并行；不同文件 |
| 2.4 | 2.3、2.2 | opencv.py 实现线第一项；后续 2.6、4.2 同文件须串行 |
| 2.5 | 2.4 | 可与 B 的 2.7→2.8 实现并行；不同文件 |
| 2.6 | 2.5、2.4 | 与 2.4 同 OpenCV 实现线；可与 B provider 线并行 |
| 2.7 | — | 纯 fake RED；可与 A 2.1→2.4 并行 |
| 2.8 | 2.7 | 可与 A OpenCV 线并行；交付必须先于 2.9/4.5 |
| 2.9 | 2.2、2.8 | 等 A runner base 与 B providers；可与 B 已开始的 4.3 RED 并行 |
| 2.10 | 2.9、2.8、2.2 | onnxruntime.py 实现线；先于 2.12/4.2 |
| 2.11 | 2.10 | 新测试文件，可与 B 的独立配置/托管任务并行 |
| 2.12 | 2.11、2.10、2.8 | 交付后解锁 4.5 真实验收；可与 B G5 任务并行 |
| 2.13 | 1.9、1.11、2.4 | 真实非 ONNX 证据；独占 model-evidence/docs 写锁，可与 B 其它文件任务并行 |
| 2.14 | 2.6、2.8、2.10、2.12、2.13 | G2 文档；与共享 docs/CHANGELOG 写者串行，可与 A/B 代码任务并行起草 |
| 3.1 | 1.4、1.8、2.2 | 等 manifest/registry/base；可与 B G5 并行 |
| 3.2 | 3.1 | 交付后解锁 adapter 实现、3.19 和 4.1 |
| 3.3 | 1.8、3.2 | 新测试文件，可与 B 平台任务并行 |
| 3.4 | 3.3、3.2、1.9、1.11、2.4 | adapter 共享写锁第一项；实现期独占 registry/common/evidence/docs 合并 |
| 3.5 | 3.2、1.8 | 独立新测试，可与 3.4 实现及 B 平台任务并行 |
| 3.6 | 3.5、3.4 | 共享写锁排在 3.4 后；可与 B 平台任务并行 |
| 3.7 | — | 只新增旧行为 test/golden，可在 A 主线较早先锁 green；不要求先完成 3.2 |
| 3.8 | 3.7、3.2、3.6 | 行为保持抽取；共享写锁排 3.6 后，可与 B 平台任务并行 |
| 3.9 | 3.2 | 新 RED 文件，可与前一个 adapter 实现或 B 平台任务并行编写 |
| 3.10 | 3.9、3.8 | 共享写锁排在 3.8 后；可与 B 平台任务并行 |
| 3.11 | 3.2 | 新 RED 文件，可提前写 |
| 3.12 | 3.11、3.10 | 共享写锁排在 3.10 后；可与 B 平台任务并行 |
| 3.13 | 3.2 | 新 RED 文件，可提前写 |
| 3.14 | 3.13、3.12 | 共享写锁排在 3.12 后；可与 B 平台任务并行 |
| 3.15 | 3.2 | 新 RED 文件，可提前写 |
| 3.16 | 3.15、3.14 | 共享写锁排在 3.14 后；可与 B 平台任务并行 |
| 3.17 | 3.2 | 新 RED 文件，可提前写 |
| 3.18 | 3.17、3.16 | 共享写锁排在 3.16 后；可与 B 平台任务并行 |
| 3.19 | 1.2、3.2、3.4、3.6、3.8 | 等通用管线与已有任务结果；vision-dispatch.test 前序 1.1/1.5 已完成 |
| 3.20 | 3.19 | 热路径首个宿主接线；完成后 4.6 才可改 manager/dispatch/service |
| 3.21 | 3.4、3.6、3.8、3.10、3.12、3.14、3.16、3.18、3.20 | 等所有首批 adapter/证据/宿主接线；共享 docs 写者串行 |
| 4.1 | 1.4、3.2、3.4、3.8 | 真实文件缓存 RED；可与 B 的 4.3 RED 并行 |
| 4.2 | 4.1、2.4、2.6、2.10、2.12 | 修改 runner 缓存/释放；须在对应 runner 与 4.1 后；可与 B G5 并行 |
| 4.3 | — | 独立 JS RED；甚至可与 A runner/adapter 线并行 |
| 4.4 | 4.3 | contract/config.ts/plugin.ts 线；src/plugin.ts 先于 6.2，可与 A runner 并行 |
| 4.5 | 4.4、2.6、2.8、2.10、2.12 | 等 B config 与 A 全部 runner/provider 交付；可与 G5 未完成的独立工作并行 |
| 4.6 | 4.5、3.20 | 热路径接线第二项；先于 4.8/4.10，独占 manager/dispatch/service/runtime_resolution 写入 |
| 4.7 | 4.6、1.4、1.6 | 新 selftest 测试，可与 4.9 的 RED 编写并行 |
| 4.8 | 4.7、4.6 | 写在 worker main/manager/runtime_resolution；先于 4.10 |
| 4.9 | 4.6、2.8、1.4 | RED 可与 4.8 实现同时准备；4.10 必须等 4.8 |
| 4.10 | 4.9、4.8 | 共享 runtime_resolution/manager/probe；串在 4.8 后 |
| 4.11 | 4.4、4.10 | 配置/高级 profile 文档；共享 docs/CHANGELOG 写者串行 |
| 5.1 | — | 纯 JS RED，可从起手做；与 A 1.1 完全文件不相交 |
| 5.2 | 5.1 | package.json 锁定，与 1.11、5.4 串行；实现主体与 A 推理线并行 |
| 5.3 | — | 独立 JS RED，可与 5.1 先后安排，也可与 A 推理线并行 |
| 5.4 | 5.3、5.2 | package.json 写锁排在 5.2 后；可与 A 推理线并行 |
| 5.5 | 5.2 | 新 JS/Python RED；真实 smoke 测试只读隔离 ORT 环境，可与 A 并行 |
| 5.6 | 5.5 | 纯 runtime verifier/smoke；可与 A 推理线并行 |
| 5.7 | 5.2 | 新 plan/state RED；可与 A 推理线并行 |
| 5.8 | 5.7、5.2 | installer/state 第一项实现；后续 5.10/5.12 同文件串行 |
| 5.9 | 5.6、5.8 | 事务测试需 verifier/state 接缝；新测试文件可与 A 并行 |
| 5.10 | 5.9、5.8、5.6 | installer 实现线，串在 5.8 后；可与 A 推理线并行 |
| 5.11 | 5.10 | 生命周期 RED 等事务 API；可与 A 文档/测试并行 |
| 5.12 | 5.11、5.10 | installer/state 最后实现；可与 A 推理线并行 |
| 5.13 | 5.12、5.4 | 托管文档；共享 docs/CHANGELOG 写者串行，可先起草待最终对齐 |
| 6.1 | 5.12 | RPC RED 等 installer API 稳定；可与 A 推理线并行 |
| 6.2 | 6.1、5.12、4.4 | runtime-rpc/client/plugin 接线；src/plugin.ts 必须在 4.4 后 |
| 6.3 | 4.6、6.2 | UI base RED 等真实 RPC/status 契约；可与 A 收尾并行 |
| 6.4 | 6.3、6.2、4.6 | 设置页基础实现首项；6.6/6.8 共用 settings 文件，串行后续 |
| 6.5 | 6.4 | 托管控件 RED；与 6.4 共用测试前置但新测试文件，可与 A 独立验收准备并行 |
| 6.6 | 6.5、6.4、6.2 | 与 6.4 共用 settings 文件，排其后；可与 A 真实模型采集并行 |
| 6.7 | 6.4、4.6 | 高级/模型 UI RED；新测试文件，可与 A 验收准备并行 |
| 6.8 | 6.7、6.6、4.6 | 与 6.6/6.4 共用 settings 文件，排 6.6 后 |
| 6.9 | 1.9、2.14、3.21、4.11、5.13、6.8 | 文档最终合并；等前序各文档段与 6.8，独占 README/CHANGELOG/指南最后写入 |
| 7.1 | 1.1–6.9（全部） | 全量门；未完成前不开始真实证据任务的正式勾选 |
| 7.2 | 7.1 | 实机运行可与 7.3–7.8 并行；model-evidence/docs 为单写者，合入依次进行 |
| 7.3 | 7.1 | 与 7.2、7.4–7.8 用不同机器/环境并行；安装前仍需人类确认，证据合并串行 |
| 7.4 | 7.1 | 可与其它实机验收并行；只读用户自备 venv，证据合并串行 |
| 7.5 | 7.1 | 指定 AMD 验收者可与其它实机任务并行；证据合并串行，无 AMD 不代签 |
| 7.6 | 7.1 | 各平台验收者可并行采集；统一由单写者汇总证据，未测保持 unverified |
| 7.7 | 7.1 | 真实 plugin 条件验收可与 7.2–7.6、7.8 并行安排；证据合并串行 |
| 7.8 | 7.1 | 真实自建 cv2 条件验收可与其它实机任务并行；证据合并串行 |
| 7.9 | 7.1–7.8（全部） | 最终人工复核/归档，必须串在所有验收之后 |

## 1. 契约、通用模型清单、adapter 注册表与证据工具
- [ ] 1.1 [RED] 为唯一新增公开 op `vision_infer` 写单一来源契约断言
  - **Scope:** `tests/contract/vision-protocol.test.ts`、`tests/unit/js/vision-plan-lease.test.ts`、`tests/unit/js/vision-dispatch.test.ts`
  - **Out:** 只改测试，不改生产协议、生成投影、catalog 或实现；不新增安装/卸载 op，不改变当前基线的工具/家族数量（隔离立项快照为六工具/36 家族，合流后以实际生成基线为准）。
  - **Verify:** `npm run test:contract -- tests/contract/vision-protocol.test.ts` 与 `npm run test:unit -- tests/unit/js/vision-plan-lease.test.ts tests/unit/js/vision-dispatch.test.ts` 均因缺少 `vision_infer`（当前隔离基线为 240 op；与其他 change 合流后以重生成的基线为准）的非零断言失败，测试文件本身无语法或环境错误。

- [ ] 1.2 实现 `vision_infer` 的单一来源声明、生成投影与未实现占位分派
  - **Scope:** `contracts/source/op-policy.json`、`contracts/source/vision.json`、`shared/protocol/op-policy.generated.ts`、`shared/protocol/tool-surface.generated.ts`、`runtime/vision/protocol.generated.ts`、`runtime/vision/worker/protocol_generated.py`、`runtime/vision/dispatch.ts`、`runtime/vision/args.ts`、`scripts/check-parity.mjs`
  - **Out:** 不加入真正推理、安装或卸载入口；未接入前 `vision_infer` 只返回结构化未实现错误，不伪造任务结果；生成产物由脚本更新，不手改 `lib/`。只声明 `vision_infer` 与 DNN 必要字段，不借机重组无关 catalog 家族／工具／策略、不删除或改名任何既有 `vision_*`；与其他 change 共享这些文件时按并发总则串行合流，生成实际计数，不机械覆盖。
  - **Verify:** `npm run build` 后 `npm run test:parity` 退出 0；1.1 的 contract/unit 测试全绿并固定九 op、只读/host-local、6 工具/36 家族及当前基线 240 op（合流后以生成器为准）。

- [ ] 1.3 [RED] 写纯数据 `model.json` v1、路径 containment 与 legacy 桥的解析契约
  - **Scope:** 新增 `tests/unit/python/test_vision_model_manifest.py`（只写测试）
  - **Out:** 不改生产 parser/models；不要求实现推理/adapter 解码/写用户 YAML。
  - **Verify:** `PYTHON=<固定 venv python> npm run test:python -- tests/unit/python/test_vision_model_manifest.py -q` 因新 parser/规范化行为缺失而预期失败；覆盖合法分类清单、未知 schema/字段/重复 id/脚本 URL/路径逃逸/symlink/缺文件/越界参数/legacy 旧字段；断言 v1 硬边界：manifest ≤262,144 字节、引用 ≤32 文件、单文件 ≤4,294,967,296 字节、合计 ≤8,589,934,592 字节，恰达上限合法、任一超 1 单位即 `vision_model_unconfigured`。

- [ ] 1.4 实现 `model.json` v1 严格解析、`ModelDescriptor` 与 legacy `models.yml` 规范化桥
  - **Scope:** 新增 `runtime/vision/worker/model_manifest.py`；修改 `runtime/vision/worker/models.py`
  - **Out:** 不实现推理或具体 adapter；不写/迁移用户 YAML，不改变旧 YOLOv5 字段默认值，不执行清单内任何字符串。
  - **Verify:** `PYTHON=<固定 venv python> npm run test:python -- tests/unit/python/test_vision_model_manifest.py tests/unit/python/test_vision_worker_models.py -q` 全部退出 0；未知/畸形及超出 v1 manifest/引用/合计硬上限统一为 `vision_model_unconfigured` 并带实际值与上限，未知 adapter 留给注册表判 `vision_model_unsupported`。

- [ ] 1.5 [RED] 写宿主有界多格式发现与 advisory 状态投影测试
  - **Scope:** `tests/unit/js/vision-models.test.ts`、`tests/unit/js/vision-dispatch.test.ts`
  - **Out:** 只改测试；不改宿主扫描实现或 worker，不把状态扫描当执行授权。
  - **Verify:** `npm run test:unit -- tests/unit/js/vision-models.test.ts tests/unit/js/vision-dispatch.test.ts` 因尚无 `model.json`/多格式/新状态投影而非零失败；用例含旧 `models.yml`、未知/畸形项 unchecked/unconfigured、候选数和 manifest/引用大小硬上限（256 个候选；262,144／4,294,967,296／8,589,934,592 字节）、超限显式诊断而非截断、状态查询不启动 worker。

- [ ] 1.6 实现宿主多格式模型发现与 `vision_status` 通用模型元数据快照
  - **Scope:** 新增 `runtime/vision/model-catalog.ts`；修改 `runtime/vision/models.ts`、`runtime/vision/dispatch.ts`、`runtime/vision/manager.ts`
  - **Out:** 宿主不解析/执行 decoder、不导入模型或 ORT，不把 advisory 快照显示为 verified；不无限递归或读模型根外路径。
  - **Verify:** `npm run test:unit -- tests/unit/js/vision-models.test.ts tests/unit/js/vision-dispatch.test.ts` 全绿；宿主发现与 worker 的 v1 候选/文件/字节上限一致，超过 256 个候选不静默取前 N 个；既有仅 YAML/仅 `.onnx` 建议快照测试无回归，空目录的 status 不启动 worker。

- [ ] 1.7 [RED] 写版本化 adapter 注册表与非法/未知合同拒绝测试
  - **Scope:** 新增 `tests/unit/python/test_vision_adapter_registry.py`（只写测试）
  - **Out:** 不改生产注册表或 dispatch，不实现具体任务数学解码。
  - **Verify:** `PYTHON=<固定 venv python> npm run test:python -- tests/unit/python/test_vision_adapter_registry.py -q` 因注册表/接口缺失而失败；覆盖按 id/version、task/role/params schema 查找、重复注册冲突、未知 id/version 报 `vision_model_unsupported`、非法参数不落入具体任务。

- [ ] 1.8 实现受控 adapter 注册表、schema/结果信封基础类型与查找
  - **Scope:** 新增 `runtime/vision/worker/model_adapters/__init__.py`、`runtime/vision/worker/model_adapters/registry.py`、`runtime/vision/worker/model_adapters/base.py`
  - **Out:** 不实现 classification/embedding/检测等具体解码；不允许 manifest 指定模块路径或动态 import；不修改安装器。
  - **Verify:** `PYTHON=<固定 venv python> npm run test:python -- tests/unit/python/test_vision_adapter_registry.py -q` 退出 0；结果信封/异常码与 `design.md` §3/§4 一致。

- [ ] 1.9 编写 manifest 字段与受控 adapter 扩展双语指南及可校验示例
  - **Scope:** `docs/vision-custom-backend.md`、新增 `docs/vision-models.md`、新增 `tests/fixtures/vision-models/manifest-examples/` 下小型纯 JSON 示例、`tests/unit/python/test_vision_model_manifest.py`、`CHANGELOG.md`
  - **Out:** 不附带真实权重/二进制模型，不宣称尚未实现或未验收的 task/adapter 已可用，不写与 parser 不一致字段。
  - **Verify:** `PYTHON=<固定 venv python> npm run test:python -- tests/unit/python/test_vision_model_manifest.py -q` 中参数化示例全通过；人工逐节核对中英字段/错误码/版本与 1.4 实现一致，示例目录仅纯 JSON。

- [ ] 1.10 [RED] 写模型证据清单 schema、容差/状态规则与校验脚本测试
  - **Scope:** 新增 `tests/unit/js/vision-model-evidence.test.ts`（只写测试）
  - **Out:** 不改生产脚本、证据 JSON 或文档；不提交任何权重/凭据。
  - **Verify:** `npm run test:unit -- tests/unit/js/vision-model-evidence.test.ts` 因校验器不存在而失败；断言合法/缺字段/重复/错误哈希/verified 缺环境或参考容差/伪证据均拒绝，初始未验记录合法且 `--require-verified` 能非零退出。

- [ ] 1.11 实现模型证据清单 schema、检查脚本与初始未验证骨架
  - **Scope:** 新增 `scripts/check-vision-model-evidence.mjs`、`runtime/vision/model-evidence.json`；修改 `package.json` 的该资产打包清单
  - **Out:** 不运行或伪造模型证据、不自动下载权重、不把调研 benchmark 写入 verified、不加入权重市场。
  - **Verify:** `npm run test:unit -- tests/unit/js/vision-model-evidence.test.ts` 全绿；`node scripts/check-vision-model-evidence.mjs` 对初始骨架退出 0，带 `--require-verified` 在尚无真实证据时按设计退出非零。

## 2. 可替换 runner、OpenCV、动态 ORT provider 与 plugin EP

- [ ] 2.1 [RED] 写 runner/loaded model 契约、fake runner 与执行 receipt 值对象测试
  - **Scope:** 新增 `tests/unit/python/test_vision_runner_contract.py`（只写测试）
  - **Out:** 不改生产 interface/runner，不引入 ORT 默认依赖或任务解码。
  - **Verify:** `PYTHON=<固定 venv python> npm run test:python -- tests/unit/python/test_vision_runner_contract.py -q` 因 `inference/base.py` 契约缺失而失败；覆盖命名多输入/指定输出、缺输入/未知输出、shape/dtype、有限值；断言单次 forward 选定原始输出合计 ≤16,777,216 元素且 ≤67,108,864 原始字节，恰达上限合法、任一超 1 即 `vision_output_too_large`（按超限前的原始 dtype 计算，不因转换变小放行）；receipt 严格为六键规则。

- [ ] 2.2 实现 runner 基础 protocol、能力/加载/receipt 值对象与可注入 fake runner
  - **Scope:** 新增 `runtime/vision/worker/inference/base.py`
  - **Out:** 不实现 OpenCV/ORT 真实加载或任何任务解码，不 import ORT；只定义纯类型/值对象和测试接缝。
  - **Verify:** `PYTHON=<固定 venv python> npm run test:python -- tests/unit/python/test_vision_runner_contract.py -q` 全绿。

- [ ] 2.3 [RED] 写默认 OpenCV loader 表、能力探测、命名多 I/O 与旧路径回归测试
  - **Scope:** 新增 `tests/unit/python/test_vision_opencv_runner.py`（只写测试）
  - **Out:** 不改生产 runner/模型；不要求真实 GPU 或下载非 ONNX 权重。
  - **Verify:** `PYTHON=<固定 venv python> npm run test:python -- tests/unit/python/test_vision_opencv_runner.py -q` 因新命名 I/O/loader API 缺失而失败；断言默认仅 CPU FP32、缺 loader/shape/dtype 显式失败、不猜转置/布局，并以真实 pinned cv2 检查基础 forward 能力。

- [ ] 2.4 实现默认 OpenCV runner 的格式 loader 表、能力探测与命名多输入/多输出绑定
  - **Scope:** 新增 `runtime/vision/worker/inference/format_loaders.py`；修改 `runtime/vision/worker/inference/opencv.py`、`runtime/vision/worker/inference/base.py`
  - **Out:** 不在 engine 解码 boxes/top-k；不升级 OpenCV、不开启不存在的 GPU/loader 能力，不把未实测非 ONNX 标 verified。
  - **Verify:** `PYTHON=<固定 venv python> npm run test:python -- tests/unit/python/test_vision_opencv_runner.py tests/unit/python/test_vision_worker_inference.py -q` 全绿；固定 5.0.0.93 CPU FP32 与旧 YOLOv5 调用路径回归。

- [ ] 2.5 [RED] 写自备 cv2 能力 fake 与显式 engine/backend/target 选择测试
  - **Scope:** 新增 `tests/unit/python/test_vision_opencv_profiles.py`（只写测试）
  - **Out:** 不改生产 OpenCV profile/runner，不要求真的自建 GPU cv2；不得把 fake 当实际硬件验收。
  - **Verify:** `PYTHON=<固定 venv python> npm run test:python -- tests/unit/python/test_vision_opencv_profiles.py -q` 因 profile 映射缺失而失败；覆盖默认 wheel 仅 CPU、自备报告非 CPU target 按名称映射、未报告名称/forward 失败为 `dnn_device_unavailable`/`vision_model_unsupported` 且不回退。

- [ ] 2.6 实现自备 cv2 的 profile 解析、实际能力映射与显式 target forward 失败语义
  - **Scope:** 新增 `runtime/vision/worker/inference/opencv_profiles.py`；修改 `runtime/vision/worker/inference/opencv.py`
  - **Out:** 不为 pip wheel 开启不存在的 CUDA/OpenVINO，不自动编译/安装/选择 GPU，不标未实测组合 verified。
  - **Verify:** `PYTHON=<固定 venv python> npm run test:python -- tests/unit/python/test_vision_opencv_profiles.py tests/unit/python/test_vision_opencv_runner.py -q` 全绿；receipt 记录实际 cv2 版本/engine/backend/target，OpenCV provider 为 `null`。

- [ ] 2.7 [RED] 写统一 ORT provider 动态发现、未知名称保留与 strict/auto 分流测试
  - **Scope:** 新增 `tests/unit/python/test_vision_provider_discovery.py`（只写测试）
  - **Out:** 不改生产 providers/runner/probe，不安装 ORT，不创建托管环境。
  - **Verify:** `PYTHON=<固定 venv python> npm run test:python -- tests/unit/python/test_vision_provider_discovery.py -q` 因共享发现模块缺失而失败；fake ORT 覆盖 CUDA/TensorRT/DML/旧 ROCm/MIGraphX/旧 OpenVINO/CoreML/未知名称原样保留、列表不等于真实执行、显式 GPU 失败不回落、仅 auto 可带 reason。

- [ ] 2.8 实现唯一动态 ORT provider 能力发现并接入旧 backend/probe
  - **Scope:** 新增 `runtime/vision/worker/inference/providers.py`；修改 `runtime/vision/worker/inference/onnxruntime.py`、`runtime/vision/worker/inference/select.py`、`runtime/vision/worker/probe.py`
  - **Out:** 不保留第二套静态 GPU 白名单，不把 Azure/未知名称擅自分成 GPU，不在托管/自备环境外 import 或安装包；不在此实现托管安装。
  - **Verify:** `PYTHON=<固定 venv python> npm run test:python -- tests/unit/python/test_vision_provider_discovery.py tests/unit/python/test_vision_worker_inference.py -q` 全绿；记录真实 ORT 包版本且不把 advertised 写 verified。

- [ ] 2.9 [RED] 写 ORT runner 命名 I/O、provider options、strict 失败、缓存释放测试
  - **Scope:** 新增 `tests/unit/python/test_vision_ort_runner.py`（只写测试）
  - **Out:** 不改生产 ORT runner，不要求真实 GPU session；fake 不替代后续真机验收。
  - **Verify:** `PYTHON=<固定 venv python> npm run test:python -- tests/unit/python/test_vision_ort_runner.py -q` 因 runner 缺失而失败；fake session 覆盖命名多输入/输出、float32 基线与未验证 dtype 拒绝、options 透传、显式 GPU 无法严格注册即失败、auto 仅明确允许时回落带 reason、关闭/缓存释放。

- [ ] 2.10 实现独立 ORT runner：命名 I/O、dtype/shape/strict/options 与懒加载
  - **Scope:** 新增 `runtime/vision/worker/inference/ort_session.py`；修改 `runtime/vision/worker/inference/onnxruntime.py`、`runtime/vision/worker/inference/base.py`
  - **Out:** 不内嵌原生库、不创建安装环境、不宽泛宣称 FP16/所有 EP，不以 CPU 或 provider 列表冒充 GPU 执行成功。
  - **Verify:** `PYTHON=<固定 venv python> npm run test:python -- tests/unit/python/test_vision_ort_runner.py tests/unit/python/test_vision_provider_discovery.py tests/unit/python/test_vision_worker_inference.py -q` 全绿；默认 OpenCV 路径不 import ORT，ORT 成功 receipt 使用实际非空 provider、`engine=onnxruntime`、`target=null`。

- [ ] 2.11 [RED] 写 ORT plugin profile 的注册、设备筛选、会话与释放 fake 契约测试
  - **Scope:** 新增 `tests/unit/python/test_vision_ort_plugin_profile.py`（只写测试）
  - **Out:** 不改生产 plugin 接线，不自动扫描/安装真实插件，不把 fake 标准当实际包验证。
  - **Verify:** `PYTHON=<固定 venv python> npm run test:python -- tests/unit/python/test_vision_ort_plugin_profile.py -q` 因 plugin/profile API 缺失而失败；断言 `libraryPath` 必填且为原生库路径、传入 `registrationName`/`epName`、按实际设备过滤后稳定排序取 ordinal、options、strict session、失败与释放后注销及不尝试其它插件；缺库或夹带已移除的 `module` 字段在加载前拒绝，不 import 插件 Python 包。

- [ ] 2.12 实现受控 ORT plugin EP profile 的校验消费、真实注册生命周期与诊断
  - **Scope:** 新增 `runtime/vision/worker/inference/ort_plugins.py`；修改 `runtime/vision/worker/inference/onnxruntime.py`、`runtime/vision/worker/inference/providers.py`
  - **Out:** 不接受调用请求指定插件库路径/注册名，不自动发现/安装插件，不导入插件 Python 模块或猜测私有入口，不把插件名混入 built-in 列表，不保证未用实际包验证的组合可用。
  - **Verify:** `PYTHON=<固定 venv python> npm run test:python -- tests/unit/python/test_vision_ort_plugin_profile.py tests/unit/python/test_vision_ort_runner.py -q` 全绿；错误带注册/设备阶段且脱敏，会话结束释放后注销库。

- [ ] 2.13 在固定 OpenCV 5.0.0.93 上实测非 ONNX 候选 loader 的真实模型资格并登记证据
  - **Scope:** 新增 `tests/unit/python/test_vision_non_onnx_formats.py`；修改 `runtime/vision/model-evidence.json`、`docs/vision-models.md` 的格式证据小节
  - **Out:** 不升 5.1、不把 Caffe/Darknet/Torch7/未实测 IR 列可用，不以 `hasattr(readNetFrom*)` 代替真实模型/前向；真实资产只放 `temp/test-artifacts/` 或共享目录，不入仓库。
  - **Verify:** `PYTHON=<固定 venv python> npm run test:python -- tests/unit/python/test_vision_non_onnx_formats.py -q` 全绿；对公开可复现 TFLite、TensorFlow frozen graph、OpenCV IR 小模型逐个记录固定 wheel/loader/算子/真实前向与参考结果；合格者标 verified，不可得或失败者有结构化错误/记录并保持 candidate/unsupported。

- [ ] 2.14 更新 runner、格式能力与动态 provider/plugin 开发文档
  - **Scope:** `docs/vision-custom-backend.md`、`docs/vision-models.md`、`CHANGELOG.md`
  - **Out:** 不写托管保证或所有格式/插件可用，不记录私有路径/凭据或未测性能数字。
  - **Verify:** 人工逐项对照实现常量、2.7/2.13 证据和错误码，文档中的 provider/plugin/loader 名称与配置示例准确；明确 v1 只接受原生插件库 `libraryPath`、不接受 `module`，并记录六键 execution 与 manifest/raw 输出硬上限；markdown 链接检查通过，中英关键边界一致。

## 3. 首批多任务 adapter、通用 `vision_infer` 与真实模型证据

- [ ] 3.1 [RED] 写通用 worker infer 管线、信封、预算与错误边界测试
  - **Scope:** 新增 `tests/unit/python/test_vision_worker_infer.py`（只写测试）
  - **Out:** 不改生产 worker 或 adapter；不实现具体任务数学解码。
  - **Verify:** `PYTHON=<固定 venv python> npm run test:python -- tests/unit/python/test_vision_worker_infer.py -q` 因 infer handler/pipeline 缺失而失败；用 fake adapter/runner 断言成功信封含 task/model/adapter/execution/verification/receipt，未知 adapter/参数/缺输出/NaN/超预算/越权产物皆结构化失败；原输出聚合的 16,777,216 元素与 64 MiB 边界各测恰达通过、超 1 失败为 `vision_output_too_large`。

- [ ] 3.2 实现 worker 通用 infer 管线：manifest→预处理→命名前向→解码→有界信封/产物
  - **Scope:** 新增 `runtime/vision/worker/infer.py`、`runtime/vision/worker/model_adapters/common.py`；修改 `runtime/vision/worker/main.py`
  - **Out:** 不在管线硬编码任何具体任务数学；不返回原始大张量，不让请求覆盖模型/runtime 文件，不绕过 adapter 参数 schema。
  - **Verify:** `PYTHON=<固定 venv python> npm run test:python -- tests/unit/python/test_vision_worker_infer.py tests/unit/python/test_vision_worker_ops.py -q` 全绿；产物 helper 只写允许目录，按原始输出 dtype 合计元素/字节判定超预算为 `vision_output_too_large`，旧 worker op 不回归。

- [ ] 3.3 [RED] 写 classification.topk@1 数值稳定 softmax、标签、top-k 与错误边界测试
  - **Scope:** 新增 `tests/unit/python/test_vision_adapter_classification.py`（只写测试）
  - **Out:** 不改生产 adapter/registry/evidence；不下载权重入仓库，不用 fake 结果冒充真模。
  - **Verify:** `PYTHON=<固定 venv python> npm run test:python -- tests/unit/python/test_vision_adapter_classification.py -q` 因 adapter 缺失而失败；覆盖排序/稳定数值、未知类 labels、空输出、正确 task 与不返回检测框；断言 top-k 缺省 5、1 与 50 合法、0/51 及非整数等请求越界为 `vision_input_invalid`，请求超过 manifest 更紧的上限同样为 `vision_input_invalid`；manifest 声明上限/默认超出 1..50 或默认大于上限为 `vision_model_unconfigured`，不得静默 clamp。

- [ ] 3.4 实现 classification.topk@1 并用官方图像分类模型在固定 CPU 实模验收
  - **Scope:** 新增 `runtime/vision/worker/model_adapters/classification.py`；修改 `runtime/vision/worker/model_adapters/__init__.py`、`runtime/vision/worker/model_adapters/registry.py`、`runtime/vision/worker/model_adapters/common.py`、`runtime/vision/model-evidence.json`、`docs/vision-models.md`
  - **Out:** 不把分类当 embedding/检测，不加未验证 labels/模型支持，不让默认 OpenCV 路径 import ORT，不在仓库存权重。
  - **Verify:** `PYTHON=<固定 venv python> npm run test:python -- tests/unit/python/test_vision_adapter_classification.py -q` 全绿；再按证据中记录的公开官方权重来源/哈希与真实 CPU 命令及参考容差执行，`check-vision-model-evidence` 校验该条 environment/adapter/版本/实际偏差齐全并标 `verified`。

- [ ] 3.5 [RED] 写 embedding.pooled_vector@1 的完整内联/全量产物/失败边界测试
  - **Scope:** 新增 `tests/unit/python/test_vision_adapter_embedding.py`（只写测试）
  - **Out:** 不改生产 adapter/registry/evidence；不下载权重入仓库，不把部分向量当成功。
  - **Verify:** `PYTHON=<固定 venv python> npm run test:python -- tests/unit/python/test_vision_adapter_embedding.py -q` 因 adapter 缺失而失败；覆盖正确输出角色/维度、有限值、可选 L2 归一化、≤4096 `mode=inline` 完整 value/truncated=false、>4096 且原始预算内仅完整 `.f32` 产物且省略 values；以实际 dtype 断言原始元素/字节恰达 16,777,216／67,108,864 可输出、任一超 1 即 `vision_output_too_large` 且无残缺产物，NaN/维度不符拒绝。

- [ ] 3.6 实现 embedding.pooled_vector@1（内联上限 4096，超限完整产物）并用官方特征模型实模验收
  - **Scope:** 新增 `runtime/vision/worker/model_adapters/embedding.py`；修改 `runtime/vision/worker/model_adapters/__init__.py`、`runtime/vision/worker/model_adapters/registry.py`、`runtime/vision/worker/model_adapters/common.py`、`runtime/vision/model-evidence.json`、`docs/vision-models.md`
  - **Out:** 不把分类 top-k 当 embedding，不承诺跨模型嵌入可比/相似度阈值，不截断或返回不完整向量，未测模型不标 verified。
  - **Verify:** `PYTHON=<固定 venv python> npm run test:python -- tests/unit/python/test_vision_adapter_embedding.py -q` 全绿；按证据记录的公开官方特征模型固定 CPU 命令与参考容差完成真实向量验收，产物模式 metadata/hash 可审计并写 verified 证据。

- [ ] 3.7 [特性测试-green] 在重构前锁住旧 YOLOv5 输出的 golden/counters/排序
  - **Scope:** 新增 `tests/unit/python/test_vision_adapter_legacy_detection.py`、`tests/fixtures/vision-models/legacy-yolov5-golden.json`（测试/小 golden fixture）；不修改生产代码
  - **Out:** 不改 `detect.py`/models/输出形状；本任务不是新行为，不伪造 RED。
  - **Verify:** `PYTHON=<固定 venv python> npm run test:python -- tests/unit/python/test_vision_adapter_legacy_detection.py tests/unit/python/test_vision_worker_ops.py -q` 在旧实现上即退出 0；保存固定输入的 scores/classes/xyxy/count/排序数值 golden 为后续行为保持基准。

- [ ] 3.8 抽出 detect.yolov5_raw@1 legacy adapter 并让旧 detection 走兼容薄包装
  - **Scope:** 新增 `runtime/vision/worker/model_adapters/detection.py`；修改 `runtime/vision/worker/model_adapters/__init__.py`、`runtime/vision/worker/model_adapters/registry.py`、`runtime/vision/worker/model_adapters/common.py`、`runtime/vision/worker/detect.py`
  - **Out:** 不改变旧 models.yml 字段或 vision_detect 输出，不新增 YOLO 版本支持，不把新旧任务信封混用，不动 ORT/安装器。
  - **Verify:** `PYTHON=<固定 venv python> npm run test:python -- tests/unit/python/test_vision_adapter_legacy_detection.py tests/unit/python/test_vision_worker_ops.py -q` 全绿，旧 golden scores/类别/xyxy/count/排序在浮点容差内完全保持，legacy config/model 无需迁移。

- [ ] 3.9 [RED] 写 detect.yolo_anchor_free@1 输出布局、过滤与 NMS 数值边界测试
  - **Scope:** 新增 `tests/unit/python/test_vision_adapter_yolo_raw.py`（只写测试）
  - **Out:** 不改生产 adapter/registry/evidence；不预先宣称所有 YOLO 代/布局。
  - **Verify:** `PYTHON=<固定 venv python> npm run test:python -- tests/unit/python/test_vision_adapter_yolo_raw.py -q` 因 adapter 缺失而失败；覆盖合法/显式转置、无 objectness、非 640 反变换、属性数不匹配/歧义拒绝、阈值/class-aware NMS/maxDetections/counters、非 detect 元数据拒绝。

- [ ] 3.10 实现 detect.yolo_anchor_free@1 并用官方 YOLO raw 导出实模验收
  - **Scope:** 修改 `runtime/vision/worker/model_adapters/detection.py`、`runtime/vision/worker/model_adapters/registry.py`、`runtime/vision/worker/model_adapters/common.py`、`runtime/vision/model-evidence.json`、`docs/vision-models.md`
  - **Out:** 不按文件名猜版本或转置，不宣告所有 YOLO/布局，不把 pose/seg/OBB 猜成框，不仓库存权重。
  - **Verify:** `PYTHON=<固定 venv python> npm run test:python -- tests/unit/python/test_vision_adapter_yolo_raw.py -q` 全绿；按记录来源/哈希对至少一个官方 YOLOv8/11/12/26 raw 导出在固定 CPU 实模，候选参考/容差与实际偏差写 verified 证据。

- [ ] 3.11 [RED] 写 detect.yolo_end2end@1 已选框语义、不重复 NMS 与边界测试
  - **Scope:** 新增 `tests/unit/python/test_vision_adapter_yolo_e2e.py`（只写测试）
  - **Out:** 不改生产 adapter/registry/evidence；不把端到端输出当 raw 属性。
  - **Verify:** `PYTHON=<固定 venv python> npm run test:python -- tests/unit/python/test_vision_adapter_yolo_e2e.py -q` 因 adapter 缺失而失败；覆盖空行、阈值、非法类别、排序/限额、候选计数、`nmsApplied=false` 且不改变框的重复 NMS、畸形输出拒绝。

- [ ] 3.12 实现 detect.yolo_end2end@1 并用官方端到端检测导出实模验收
  - **Scope:** 修改 `runtime/vision/worker/model_adapters/detection.py`、`runtime/vision/worker/model_adapters/registry.py`、`runtime/vision/worker/model_adapters/common.py`、`runtime/vision/model-evidence.json`、`docs/vision-models.md`
  - **Out:** 不重复运行会改变结果的 NMS，不把六列/已选框当 raw，不宣称未实测导出，不仓库存权重。
  - **Verify:** `PYTHON=<固定 venv python> npm run test:python -- tests/unit/python/test_vision_adapter_yolo_e2e.py -q` 全绿；对至少一个公开官方 NMS-free/等价 e2e ONNX 在固定 CPU 实模输出与参考容差匹配并记录 `nmsApplied=false` 证据。

- [ ] 3.13 [RED] 写稳定非 YOLO 合同 detect.boxes_postprocessed@1 的合法/畸形框列表测试
  - **Scope:** 新增 `tests/unit/python/test_vision_adapter_non_yolo.py`（只写测试）
  - **Out:** 不改生产 adapter/registry/evidence；不用任意 detector 名字代替明确输出合同，不把 YuNet 专属头硬套。
  - **Verify:** `PYTHON=<固定 venv python> npm run test:python -- tests/unit/python/test_vision_adapter_non_yolo.py -q` 因 adapter id 未注册而失败；覆盖 official contract 的阈值、合法/越界坐标、分数边界、NMS 是否需执行由声明明确、零结果、畸形/非 detect 输出拒绝。

- [ ] 3.14 实现 detect.boxes_postprocessed@1 并用至少一个官方非 YOLO 检测器实模验收
  - **Scope:** 新增 `runtime/vision/worker/model_adapters/non_yolo_detection.py`；修改 `runtime/vision/worker/model_adapters/__init__.py`、`runtime/vision/worker/model_adapters/registry.py`、`runtime/vision/worker/model_adapters/common.py`、`runtime/vision/model-evidence.json`、`docs/vision-models.md`
  - **Out:** 不把 YuNet face 专属解码冒充通用，不通过“任意 detector”宣称，不以假框/合成 tensor 代替真模，不仓库存权重。
  - **Verify:** `PYTHON=<固定 venv python> npm run test:python -- tests/unit/python/test_vision_adapter_non_yolo.py -q` 全绿；公开官方非 YOLO 权重固定 OpenCV CPU 实际框/分数与独立参考在声明容差内，证据明确模型/导出/输出合同并标 verified。

- [ ] 3.15 [RED] 写 semantic_segmentation.argmax@1 的 logits→mask/摘要/产物测试
  - **Scope:** 新增 `tests/unit/python/test_vision_adapter_segmentation.py`（只写测试）
  - **Out:** 不改生产 adapter/registry/evidence；不把大 mask 塞 JSON，不提前声称实例分割支持。
  - **Verify:** `PYTHON=<固定 venv python> npm run test:python -- tests/unit/python/test_vision_adapter_segmentation.py -q` 因 adapter 缺失而失败；覆盖 shape/背景/类别/palette、上采样、类别面积/bbox、mask 产物仅允许目录/哈希一致、非法 shape/NaN、回执不内联整图。

- [ ] 3.16 实现 semantic_segmentation.argmax@1 并用官方语义分割模型实模验收
  - **Scope:** 新增 `runtime/vision/worker/model_adapters/segmentation.py`；修改 `runtime/vision/worker/model_adapters/__init__.py`、`runtime/vision/worker/model_adapters/registry.py`、`runtime/vision/worker/model_adapters/common.py`、`runtime/vision/model-evidence.json`、`docs/vision-models.md`
  - **Out:** 不在 JSON 返回整张 mask，不把分割当检测，不宣称未验证实例分割/其它后处理，不降低 mask 契约或仓库存权重。
  - **Verify:** `PYTHON=<固定 venv python> npm run test:python -- tests/unit/python/test_vision_adapter_segmentation.py -q` 全绿；至少一个公开官方语义分割 ONNX 固定 CPU 的类别/mask 产物与独立参考在容差内，面积/bbox/palette/hash 与证据齐全并标 verified。

- [ ] 3.17 [RED] 写 face.yunet_landmarks@1 多 stride 头、框/五点坐标与空结果测试
  - **Scope:** 新增 `tests/unit/python/test_vision_adapter_face_keypoints.py`（只写测试）
  - **Out:** 不改生产 adapter/registry/evidence；不把 5 点当完整姿态或声称人脸识别/对齐已验证。
  - **Verify:** `PYTHON=<固定 venv python> npm run test:python -- tests/unit/python/test_vision_adapter_face_keypoints.py -q` 因 adapter 缺失而失败；覆盖多 stride 解码、置信度阈值、框/5 landmarks 反变换与坐标系说明、阈值后空结果、非法 shape/NaN/畸形头拒绝。

- [ ] 3.18 实现 face.yunet_landmarks@1 并用官方 YuNet 权重实模验收
  - **Scope:** 新增 `runtime/vision/worker/model_adapters/face.py`；修改 `runtime/vision/worker/model_adapters/__init__.py`、`runtime/vision/worker/model_adapters/registry.py`、`runtime/vision/worker/model_adapters/common.py`、`runtime/vision/model-evidence.json`、`docs/vision-models.md`
  - **Out:** 不虚称姿态/人脸识别/对齐，不把未验关键点模型列支持，不以脸检测框代替关键点，不仓库存权重。
  - **Verify:** `PYTHON=<固定 venv python> npm run test:python -- tests/unit/python/test_vision_adapter_face_keypoints.py -q` 全绿；按记录公开官方权重/哈希在固定 CPU 实模框与 landmarks 对独立参考在容差内，坐标系/置信度/阈值与 verified 证据齐全。

- [ ] 3.19 [RED] 写宿主 `vision_infer` 参数/分发/只读、旧 detection 兼容与无建模前置的独立边界测试
  - **Scope:** 修改 `tests/unit/js/vision-dispatch.test.ts`；新增 `tests/integration/js/vision-infer.test.ts`（只写测试）
  - **Out:** 不改生产 args/dispatch/manager/service/protocol；不放宽旧 vision_detect 契约。
  - **Verify:** `npm run test:unit -- tests/unit/js/vision-dispatch.test.ts` 与新增集成测试因 `vision_infer` 仍为占位而失败；断言 host-local/read-only、无 Blender 可调用、仅声明任务结果、DNN off/switching 错误优先级、非法参数确定性码、旧 detection 原 schema 保留。同时显式覆盖 `vision` 的 `Vision inference stays independent of modeling orchestration`（design §9）：在尚无建模重构、预设、任务账本或新 Invoker 的当前工作树，经既有 Gateway vision dispatch／`blender_op` 调旧 detect 与 `vision_infer`；不取建模资源锁、不创建建模任务、不导入建模内核，调用 args 只含公开声明字段，成功/错误信封不要求或夹带 runner／adapter handle、RuntimeResolution 对象、loaded handle 或 Blender 引用；合流后若存在外部统一包装，这些断言仍须通过，`vision_detect` 未被删除、改名或禁用。

- [ ] 3.20 实现宿主 `vision_infer` 接入：参数/路由/response 校验、真实 execution/verification 透传与独立边界
  - **Scope:** 修改 `runtime/vision/args.ts`、`runtime/vision/dispatch.ts`、`runtime/vision/manager.ts`、`runtime/vision/service.ts`、`runtime/vision/protocol.ts`；不改生成文件而由脚本生成
  - **Out:** 不让请求传模型/plugin 路径或任意 provider 库，不改变旧 detect 返回，不把失败包成空成功，不绕过统一 worker admission/timeout/权限；不把建模预设／任务账本／新 Invoker 设为调用前提，不让 runner、adapter registry、RuntimeResolution 或 loaded handle 成为公开参数/结果依赖，不退役或改名旧 `vision_detect`。
  - **Verify:** `npm run test:unit -- tests/unit/js/vision-dispatch.test.ts tests/contract/vision-protocol.test.ts` 与 `npm run test:integration -- tests/integration/js/vision-infer.test.ts`（按脚本实际参数）全绿；`npm run typecheck` 通过；host 只透传校验收窄字段，receipt/error 与 design §3/§4 一致；3.19 中无建模前置/不取建模锁或任务、公开 args 与成功/错误信封不泄漏内部 handle、旧 `vision_detect` 保留的边界断言全部转绿，建模重构不是实现或测试前置。

- [ ] 3.21 完成通用模型使用、首批任务结果示例、兼容矩阵与限制的中英双语文档
  - **Scope:** `docs/vision-models.md`、`docs/vision-custom-backend.md`、`CHANGELOG.md`
  - **Out:** 不列未实模任务/格式为支持，不写任意 ONNX/所有 YOLO/任意任务零适配，不把 embedding 超限写成截断向量，不泄露私有路径/权重。
  - **Verify:** 人工逐条对照 `runtime/vision/model-evidence.json`、3.3–3.18 tests 与 adapter schemas：每个已文档化“verified”有对应证据，示例 manifest/result/error code 过校验，embedding inline/artifact/error 三种规则及 v1 元素/字节硬上限准确，classification top-k 缺省 5、上限 50 与文献一致，manifest 资源上限示例可校验，中英语义与链接一致。

## 4. 模型缓存热失效、执行配置/解析、selftest 与 probe

- [ ] 4.1 [RED] 写真实文件变更下 manifest/引用资产缓存失效、在途隔离与无 stale 回退测试
  - **Scope:** 新增 `tests/unit/python/test_vision_manifest_cache.py`（只写测试）
  - **Out:** 不改生产 cache/infer/detect/runner；不靠重启 worker 或只测试 fake cache 方法。
  - **Verify:** `PYTHON=<固定 venv python> npm run test:python -- tests/unit/python/test_vision_manifest_cache.py -q` 因下一请求未重读/仍用旧描述而失败；用临时合法 manifest/labels/模型小文件和实际 worker infer/legacy detect路径覆盖：只改 manifest 或 labels 后下一个 infer/detect 用新描述且无 worker 重启、同内容重写不误失效、manifest 删除/改坏下一次明确失败而非旧缓存成功、在途请求拿旧 handle 完成并归零后释放。

- [ ] 4.2 实现按 runtime+manifest/资产指纹的共享模型缓存刷新、引用计数与热失效
  - **Scope:** 新增 `runtime/vision/worker/inference/cache.py`；修改 `runtime/vision/worker/inference/base.py`、`runtime/vision/worker/inference/opencv.py`、`runtime/vision/worker/inference/onnxruntime.py`、`runtime/vision/worker/infer.py`、`runtime/vision/worker/detect.py`
  - **Out:** 不重启 worker、不把缓存授权给未校验 manifest、不 catch 加载/校验失败回退旧 handle，不改变 legacy 数值语义，不缓存不可信文件内容到允许目录之外。
  - **Verify:** `PYTHON=<固定 venv python> npm run test:python -- tests/unit/python/test_vision_manifest_cache.py tests/unit/python/test_vision_worker_infer.py tests/unit/python/test_vision_worker_ops.py -q` 全绿；新请求指纹先刷新，旧 handle 引用归零关闭，后续同指纹仍命中新缓存。

- [ ] 4.3 [RED] 写新 runtime/executionProfile/旧 snapshot 兼容的结构校验与序列化测试
  - **Scope:** `tests/unit/js/vision-runtime-config.test.ts`、`tests/unit/js/dnn-config.test.ts`
  - **Out:** 只改测试，不改 schema/runtime-config/plugin；不要求真实安装环境。
  - **Verify:** `npm run test:unit -- tests/unit/js/vision-runtime-config.test.ts tests/unit/js/dnn-config.test.ts` 因新字段被拒绝/缺失而失败；覆盖三 kind 正例，`ort-plugin` 必填已存在普通文件的绝对 `libraryPath`，缺库/相对路径/目录/设备/坏链或非普通 symlink 目标被拒，指向有效普通文件的 symlink 经 `realpath` 接受，旧 `module` 或其他未知字段按 `dnn_config_invalid` 拒绝且 active 不变；路径/长度/数值/嵌套/选项最多32键、空/默认旧 snapshot、runtime 枚举均覆盖。

- [ ] 4.4 实现 DNN schema/runtime snapshot 的 `runtime` 与版本化 `executionProfile` 判别联合校验
  - **Scope:** `runtime/vision/runtime-config.ts`、`src/features/dnn/config.ts`、`src/plugin.ts`
  - **Out:** 不在本任务实现安装或 UI，不执行 profile 字符串，不导入插件 Python 模块或猜测私有库入口，不接受任意包/URL/相对库路径，不把未知 provider 名称按托管白名单拒绝，不改旧字段默认；`src/plugin.ts` 只做 DNN schema 接线的必要增量，不借机重组通用启动／注册逻辑，与建模重构重叠时按跨 change 写锁串行合流。
  - **Verify:** `npm run test:unit -- tests/unit/js/vision-runtime-config.test.ts tests/unit/js/dnn-config.test.ts` 全绿；旧 snapshot 缺键默认 null/空语义，非法 profile 为 `dnn_config_invalid` 且 active 不变；新增切换字段进入 snapshot/revision 集合。

- [ ] 4.5 [RED] 写来源优先级、receipt provider 规则与状态投影测试
  - **Scope:** 新增 `tests/unit/python/test_vision_runtime_resolution.py`、`tests/unit/js/vision-runtime-status.test.ts`（只写测试）
  - **Out:** 不改生产 resolver/manager/status；不访问真实 GPU 或用户 venv。
  - **Verify:** `PYTHON=<固定 venv python> npm run test:python -- tests/unit/python/test_vision_runtime_resolution.py -q` 与 `npm run test:unit -- tests/unit/js/vision-runtime-status.test.ts` 因新投影/来源缺失而失败；覆盖 custom 优先、默认 OpenCV CPU、托管 runtime 仅 ready、ORT/plugin/OpenCV profile、未知 provider 原样、未执行不虚报；成功信封的 `execution` 恰有且仅有 `backend,engine,target,device,provider,dtype` 六键，OpenCV provider=null，ORT 为成功执行的非空实际 provider/engine/target/device。

- [ ] 4.6 实现统一执行来源解析、真实 provider/device 状态与 manager/Agent 回执投影
  - **Scope:** 新增 `runtime/vision/worker/runtime_resolution.py`；修改 `runtime/vision/worker/inference/select.py`、`runtime/vision/worker/main.py`、`runtime/vision/manager.ts`、`runtime/vision/dispatch.ts`、`runtime/vision/service.ts`
  - **Out:** 不把配置目标/provider advertised 当实际使用，不自动 import/安装托管外环境，不自动回退显式 GPU，不改旧自备 venv/legacy 默认语义。
  - **Verify:** `PYTHON=<固定 venv python> npm run test:python -- tests/unit/python/test_vision_runtime_resolution.py -q` 与 `npm run test:unit -- tests/unit/js/vision-runtime-status.test.ts tests/unit/js/vision-dnn-hot-apply.test.ts` 全绿；解析优先级、真实 provider/device receipt 按固定六键投影（无第七键、成功字段不省略、不用空字符串冒充）与现有热切换/回滚用例通过。

- [ ] 4.7 [RED] 写 `vision_selftest` 使用统一 catalog/runtime、实际 provider/范围与不加载模型测试
  - **Scope:** 新增 `tests/unit/python/test_vision_worker_selftest.py`（只写测试）
  - **Out:** 不改生产 selftest/dispatch/manager；不以真实权重、session 或 GPU 作为单测依赖。
  - **Verify:** `PYTHON=<固定 venv python> npm run test:python -- tests/unit/python/test_vision_worker_selftest.py -q` 因旧实现只认 `hasModels`/legacy catalog 或不报告通用 runtime 而失败；覆盖有效 manifest 与 legacy 均识别、无模型/off skipped、仅 OpenCV CPU provider=null target/device.used、ORT 解析的实际非空 provider、显式 GPU/runtime 不可用 fail 不回退、verification.scope=selftest、没有模型 forward/session/GPU 分配。

- [ ] 4.8 实现 `vision_selftest` 统一接入：统一 catalog/校验与 RuntimeResolution 并保留非 DNN 检查
  - **Scope:** 修改 `runtime/vision/worker/selftest.py`、`runtime/vision/worker/main.py`、`runtime/vision/worker/runtime_resolution.py`、`runtime/vision/manager.ts`
  - **Out:** 不加载用户模型、不建推理 session/分配 GPU、不把 selfcheck 当模型精度 verified、不改变无 DNN/未启用时 synthetic/其它 checks；不静默回退错误 runtime。
  - **Verify:** `PYTHON=<固定 venv python> npm run test:python -- tests/unit/python/test_vision_worker_selftest.py tests/unit/python/test_vision_worker_ops.py -q` 全绿；`vision_selftest` 输出真实 backend/target/device provider 规则和 `verification.scope=selftest`。

- [ ] 4.9 [RED] 写非变更式 `dnn.probe` 的通用 manifest/格式/adapter/profile 诊断与无副作用测试
  - **Scope:** 修改 `tests/unit/python/test_vision_worker_main.py`、`tests/unit/js/dnn-probe.test.ts`；新增 `tests/unit/python/test_vision_model_probe.py`（只写测试）
  - **Out:** 不改生产 probe/host projection；不在测试或后续 probe 中加载模型/创建 session/注册 EP/分配 GPU。
  - **Verify:** `PYTHON=<固定 venv python> npm run test:python -- tests/unit/python/test_vision_model_probe.py tests/unit/python/test_vision_worker_main.py -q` 与 `npm run test:unit -- tests/unit/js/dnn-probe.test.ts` 因诊断缺失而失败；覆盖缺 ORT/未 ready fail、空模型 warn、畸形 manifest/未知 adapter/缺文件/labels 精确 details、profile 字段校验但不注册/不实例化、前后 runtime.json/revision/worker pid/模型目录内容/设备状态不变。

- [ ] 4.10 实现只读通用 probe 的模型/格式/adapter/runtime/profile 诊断与宿主投影
  - **Scope:** 新增 `runtime/vision/probe-model.ts`；修改 `runtime/vision/worker/probe.py`、`runtime/vision/worker/runtime_resolution.py`、`runtime/vision/manager.ts`、`src/features/dnn/probe.ts`
  - **Out:** 不写快照、不改变 revision/Gateway/worker pid、不联网/安装/下载、不加载模型/创建 session/注册 plugin/分配 GPU，不把 warn 当 fail 或候选当 verified。
  - **Verify:** `PYTHON=<固定 venv python> npm run test:python -- tests/unit/python/test_vision_model_probe.py tests/unit/python/test_vision_worker_main.py tests/unit/python/test_vision_worker_selftest.py -q` 与 `npm run test:unit -- tests/unit/js/dnn-probe.test.ts tests/unit/js/vision-dnn-hot-apply.test.ts` 全绿；无副作用断言通过。

- [ ] 4.11 更新配置参考与高级自备 runtime/profile 使用文档
  - **Scope:** `docs/配置参考.md`、`docs/vision-custom-backend.md`、`docs/操作教程.md`、`CHANGELOG.md`
  - **Out:** 不把高级示例写成托管承诺，不包含真实凭据/用户私有路径，不写未经核实的 provider 保证或缺失字段。
  - **Verify:** 逐项对照 4.4 schema/4.10 错误码：字段名、默认 null、三 kind、16 KiB/32键/数值长度/selector/脱敏/错误码一致；合法/非法 profile 示例用配置测试或校验器检查；人工确认中英文说明与 CPU/ORT provider=null/non-null 规则不误导。

## 5. 托管 runtime 目录、真实验证、事务安装与生命周期

- [ ] 5.1 [RED] 写托管 runtime 目录、锁定 wheel/哈希/许可/平台与候选状态纯数据测试
  - **Scope:** 新增 `tests/unit/js/vision-runtime-catalog.test.ts`（只写测试）
  - **Out:** 不改生产 catalog/package，不下载 wheel/运行 pip，不把 DirectML 标已验证。
  - **Verify:** `npm run test:unit -- tests/unit/js/vision-runtime-catalog.test.ts` 因目录/lock 模块与资产缺失而失败；覆盖 target 集合与平台资格（CPU 官方 1.30.0：Windows x64/ARM64、Linux x64/aarch64、macOS arm64，不列 macOS x64；CUDA 仅 Windows/Linux x64；DirectML 仅 Windows x64 AMD 候选）、版本/extras/provider/许可/大小字段、未知平台拒绝、哈希/摘要完整、非目标 ROCm/MIGraphX/OpenVINO/TensorRT/QNN/Apple GPU 不入托管。

- [ ] 5.2 实现纯数据托管 runtime 目录、四类锁定清单与固定官方 asset 打包清单
  - **Scope:** 新增 `runtime/vision/runtime-catalog.ts`、`runtime/vision/runtime-locks/cpu.json`、`runtime/vision/runtime-locks/cuda-windows-x64.json`、`runtime/vision/runtime-locks/cuda-linux-x86_64.json`、`runtime/vision/runtime-locks/directml-windows-x64.json`；修改 `package.json`
  - **Out:** 不内嵌/缓存/下载 wheel、DLL、驱动、权重；不列非托管目标、不把 DirectML 候选写 verified、不放宽固定官方源/哈希。
  - **Verify:** `npm run test:unit -- tests/unit/js/vision-runtime-catalog.test.ts` 全绿；`npm pack --dry-run` 显示目录/lock 资产被列入且无 `.whl`/DLL/权重，lock 中各 Python/平台 artifact 的哈希/版本/来源在构建期可校验。

- [ ] 5.3 [RED] 写运行时第三方通知、许可区分与发布资产不含二进制/权重回归测试
  - **Scope:** 新增 `tests/unit/js/vision-runtime-notices.test.ts`（只写测试）
  - **Out:** 不改生产通知/打包校验，不安装 runtime，不输出法律结论。
  - **Verify:** `npm run test:unit -- tests/unit/js/vision-runtime-notices.test.ts` 因通知生成/资产检查缺失而失败；断言 ORT MIT 与 NVIDIA/CUDA/cuDNN 等独立条款/链接/版本分列、cuDNN 空 SPDX 不编造、通知审计含人工复核标记、npm/扩展资产出现 `.whl`/DLL/驱动/`.onnx`/`.tflite`/`.pb` 等时检查失败。

- [ ] 5.4 实现可审计第三方运行时通知与发布资产防回归检查
  - **Scope:** 新增 `runtime/vision/runtime-notices.ts`、`runtime/vision/assets/THIRD_PARTY_RUNTIME_NOTICES.md`；修改 `package.json`
  - **Out:** 不把整套 NVIDIA 栈写成 MIT、不虚构许可/接受条款、不缓存或镜像 wheel、不做最终法律保证、不把驱动/权重入包。
  - **Verify:** `npm run test:unit -- tests/unit/js/vision-runtime-notices.test.ts` 与 `npm pack --dry-run` 退出 0；通知含各 target 精确 extras/解析版本/官方源/许可链接及专有组件单列，包内仅代码/JSON/文档/通知，无 runtime 二进制/权重。

- [ ] 5.5 [RED] 写受控小 ONNX 生成器、strict session、预期 provider 与失败判定测试
  - **Scope:** 新增 `tests/unit/js/vision-runtime-verify.test.ts`、`tests/unit/python/test_vision_runtime_smoke.py`（只写测试）
  - **Out:** 不改生产 verifier/smoke，不把真实权重/模型提交到仓库，不以列表出现或 CPU session 冒充目标 GPU；真实执行依赖已有隔离验证环境时只读使用。
  - **Verify:** `npm run test:unit -- tests/unit/js/vision-runtime-verify.test.ts` 与 `PYTHON=<隔离 ORT 1.30 venv> npm run test:python -- tests/unit/python/test_vision_runtime_smoke.py -q` 因 verifier/生成器缺失而失败；JS fake 覆盖缺原生库、仅 advertised、预期 CUDA/DML 得 CPU/失败、CUDA/DML 实际 provider、有限输出与范围判定；Python 断言运行期在临时目录生成合法小 ONNX、得到有限输出且不读取仓库权重。

- [ ] 5.6 实现托管目标真实验证器与运行时生成小 ONNX 的 strict smoke
  - **Scope:** 新增 `runtime/vision/runtime-verify.ts`、`runtime/vision/worker/runtime_smoke.py`
  - **Out:** 不随包带 `.onnx`/权重、不联网下载模型、不把 pip/import/provider 列表/目录存在当 verified、不在失败时切 CPU/其它目标、不把 NVIDIA 上 DirectML 当 AMD 证据。
  - **Verify:** `npm run test:unit -- tests/unit/js/vision-runtime-verify.test.ts` 与 `PYTHON=<隔离 ORT 1.30 venv> npm run test:python -- tests/unit/python/test_vision_runtime_smoke.py -q` 全绿；本机已验证环境用生成器完成真实小模型 CPU forward（有限输出），JS fake 覆盖 CUDA/DML 判定；`npm pack --dry-run` 无模型/二进制权重。

- [ ] 5.7 [RED] 写托管 runtime 状态模型、固定 target plan/确认令牌与拒绝任意输入测试
  - **Scope:** 新增 `tests/unit/js/vision-runtime-installer-plan.test.ts`（只写测试）
  - **Out:** 不改生产 state/installer，不实际 pip/联网；不要求本机 GPU。
  - **Verify:** `npm run test:unit -- tests/unit/js/vision-runtime-installer-plan.test.ts` 因模块/API 缺失而失败；覆盖状态版本化、只接受 catalog target id、plan 从固定目录/lock/当前平台生成、确认令牌绑定 target/plan 摘要与有效期、未知 target/篡改 plan/任意包/URL/path/命令拒绝且无副作用、安装成功状态不自动写入活动配置。

- [ ] 5.8 实现 runtime 状态/原子 verified 指针模型、固定 plan 与确认令牌校验
  - **Scope:** 新增 `runtime/vision/runtime-state.ts`、`runtime/vision/runtime-installer.ts`
  - **Out:** 不执行包下载/安装或修改任何 venv，不提供 Agent RPC，不把候选/已装/验证中写 ready；不自动改 profile runtime。
  - **Verify:** `npm run test:unit -- tests/unit/js/vision-runtime-installer-plan.test.ts` 全绿；plan/确认/拒绝路径无文件系统或进程副作用，状态 schema/版本/锁设计供事务任务使用。

- [ ] 5.9 [RED] 写事务安装/取消/失败恢复/哈希/log 脱敏的注入命令与文件系统测试
  - **Scope:** 新增 `tests/unit/js/vision-runtime-installer-transaction.test.ts`（只写测试）
  - **Out:** 不改生产 installer/state，不实际联网下载；fake verifier/命令不替代 5.6 真实 smoke。
  - **Verify:** `npm run test:unit -- tests/unit/js/vision-runtime-installer-transaction.test.ts` 因执行路径缺失而失败；覆盖现有 `install.lock` 共享锁并发复用/等待、版本化 staging、仅固定官方源按精确版本/哈希 `--only-binary=:all:`、失败/取消/中断杀子进程树且不发布 ready、哈希不符/缺 wheel 拒绝、旧 verified 不动、重试新 id、脱敏日志、成功仅原子发布 verified 指针且不自动改 active。

- [ ] 5.10 实现托管 runtime 的事务安装、验证调用、取消/重试/失败恢复与原子发布
  - **Scope:** 修改 `runtime/vision/runtime-installer.ts`、`runtime/vision/runtime-state.ts`
  - **Out:** 不接受任意包/URL/path，不源码构建/绕过 TLS，不写基础 OpenCV venv 或自备 `vision.venv`，不改系统/驱动/仓库，不清理被引用旧 verified；不在真实安装完成前标 ready。
  - **Verify:** `npm run test:unit -- tests/unit/js/vision-runtime-installer-transaction.test.ts tests/unit/js/vision-runtime-installer-plan.test.ts` 全绿；注入 fake verifier 只有在预期 provider/有限输出成功后才发布 verified，失败/取消后旧指针/默认 CPU 仍可用，脱敏断言通过。

- [ ] 5.11 [RED] 写升级保留旧版、活动/在途拒绝卸载、非活动只删自身与自备永不受影响测试
  - **Scope:** 新增 `tests/unit/js/vision-runtime-installer-lifecycle.test.ts`（只写测试）
  - **Out:** 不改生产 lifecycle，不对真实用户 venv/驱动执行删除测试。
  - **Verify:** `npm run test:unit -- tests/unit/js/vision-runtime-installer-lifecycle.test.ts` 因卸载/保留路径缺失而失败；覆盖新版本失败/取消保留旧 verified、成功切换后旧 installationId 仍可审计/回退引用、活动或有引用在途 managed target 不可卸载、非活动 managed 卸载只删其版本目录与通知状态、默认 OpenCV/自备目录永不作为目标。

- [ ] 5.12 实现托管 runtime 升级保留、引用安全卸载/清理与非破坏状态收尾
  - **Scope:** 修改 `runtime/vision/runtime-installer.ts`、`runtime/vision/runtime-state.ts`
  - **Out:** 不删除仍活动/有在途引用/已有 verified 的旧目录，不删除默认 OpenCV 或自备环境，不越共享根/目标目录，不静默回退或重装。
  - **Verify:** `npm run test:unit -- tests/unit/js/vision-runtime-installer-lifecycle.test.ts tests/unit/js/vision-runtime-installer-transaction.test.ts tests/unit/js/vision-runtime-installer-plan.test.ts` 全绿；失败/取消保留旧版、安全卸载仅作用指定非活动目录、状态与回执准确。

- [ ] 5.13 编写托管运行时配置/许可/验证/恢复/卸载的用户与维护文档及双语 GPU-DIY 模板
  - **Scope:** 新增 `docs/vision-runtimes.md`、`runtime/vision/assets/GPU-DIY.md`；修改 `docs/vision-custom-backend.md`、`docs/配置参考.md`、`CHANGELOG.md`
  - **Out:** 不声称 DirectML AMD 已验收或任何平台绝对可用，不承诺所有模型/全图 GPU/性能，不把自备 EP 写成需托管审核，不包含令牌/私有路径。
  - **Verify:** 逐项对照5.2目录/5.6验证阶段/5.10–5.12失败恢复：各托管 target 的包/版本/provider/平台/驱动/许可/体积备注准确；GPU-DIY 中英小节齐全且说明缺失才创建/不覆盖用户文件；链接检查通过、人工复核无法律或已验证过度承诺。

## 6. Owner-only RPC、设置页三路径/托管控制/高级自备与文档接线

- [ ] 6.1 [RED] 写 owner-only runtime 管理 RPC 权限、窄参数、确认/幂等/卸载边界测试
  - **Scope:** 新增 `tests/unit/js/dnn-runtime-rpc.test.ts`、`tests/integration/js/vision-runtime-rpc.test.ts`（只写测试）
  - **Out:** 不改生产 RPC/client/plugin，不实际安装 runtime；不向 Agent 暴露安装/删除入口。
  - **Verify:** `npm run test:unit -- tests/unit/js/dnn-runtime-rpc.test.ts` 与 `npm run test:integration -- tests/integration/js/vision-runtime-rpc.test.ts` 因 RPC 缺失而失败；覆盖非 owner 拒绝、固定方法 catalog/status/plan/install/cancel/retry/remove、只接受 target id/绑定确认上下文、非法动作不触达 installer、catalog/status/plan 无副作用、install 需确认、cancel 幂等、remove 仅非活动 managed、Agent catalog/RPC 无安装入口。

- [ ] 6.2 实现 owner-only runtime 管理 RPC、窄客户端与后台句柄进度接线
  - **Scope:** 新增 `runtime/vision/runtime-rpc.ts`；修改 `src/features/dnn/client.ts`、`src/plugin.ts`、`src/plugin-lifecycle.ts`
  - **Out:** 不接受任意命令/URL/包/path、不跳过认证/确认、不让状态/apply 隐式安装、不新增 Agent 工具或删除旧 RPC/apply/probe；`src/plugin.ts`／`src/plugin-lifecycle.ts` 只做 DNN runtime RPC 的必要接线，不顺手重构其他宿主模块；与其他 change 重叠时串行合流并重跑边界回归。
  - **Verify:** `npm run test:unit -- tests/unit/js/dnn-runtime-rpc.test.ts tests/unit/js/client-dnn.test.ts` 与 `npm run test:integration -- tests/integration/js/vision-runtime-rpc.test.ts` 全绿；按当前合入树单一来源生成的实际工具集与 op catalog 查询（隔离立项快照为六工具/36 家族/240 op；合流后以生成器输出为准），DNN 没有新增 Agent 可调的安装/删除入口，DNN 的公开增量只有已声明的只读 `vision_infer`，不把立项快照的工具总数当作合流后固定值。

- [ ] 6.3 [RED] 写 DNN 设置卡三路径初态、默认 CPU/硬件只建议、非 ready 不绿与旧 apply/probe/回滚 UI 测试
  - **Scope:** 新增 `tests/unit/js/dnn-runtime-ui.test.ts`（只写测试）
  - **Out:** 不改生产设置卡/组件，不实际启动 Desktop 或安装；不把旧 UI 测试删弱。
  - **Verify:** `npm run test:unit -- tests/unit/js/dnn-runtime-ui.test.ts` 因三路径/新状态未渲染而失败；覆盖首次开启说明默认 OpenCV CPU 可直接用且不安装、托管 CPU/CUDA/DirectML 卡片与硬件只建议、无 GPU/AMD 默认提示、未验证/候选不显示 ready 绿、三路径入口可见、既有保存并应用/检测可用性/取消等待/回滚仍可用。

- [ ] 6.4 实现 DNN 设置卡主路径与模型展示重做为默认 OpenCV CPU、可选托管 ORT、自备 runtime 三路径
  - **Scope:** 新增 `src/surfaces/web/settings/dnn-runtime.ts`；修改 `src/surfaces/web/settings/dnn.ts`、`src/surfaces/web/settings/dnn-core.ts`、`src/surfaces/web/settings/dnn-fields.ts`、`src/surfaces/web/settings/dnn-modals.ts`
  - **Out:** 不自动安装/启用 EP/承诺性能，不把 pending/候选显示 ready，不隐藏自备入口，不改变默认 OpenCV CPU 或旧 apply/probe/回滚行为，不在浏览器端 import ORT。
  - **Verify:** `npm run test:unit -- tests/unit/js/dnn-runtime-ui.test.ts tests/unit/js/dnn-config.test.ts tests/unit/js/dnn-home.test.ts` 全绿；三路径初态/来源/状态/回退行为与 4.6 projection 相符。

- [ ] 6.5 [RED] 写托管控制许可确认、进度/取消/重试/错误/卸载与显式应用测试
  - **Scope:** 新增 `tests/unit/js/dnn-runtime-controls.test.ts`（只写测试）
  - **Out:** 不改生产控件/客户端，不实际下载或安装 runtime。
  - **Verify:** `npm run test:unit -- tests/unit/js/dnn-runtime-controls.test.ts` 因控件缺失而失败；覆盖点击 CUDA/其它目标先显示固定目录的精确包/版本/哈希/源/许可链接/体积/驱动前提/专有组件再确认、确认前取消零副作用、各阶段保持非 ready 只显示脱敏进度、失败/取消可清理重试并保留旧 runtime/默认 CPU、ready 后人工显式保存应用、活动/在途目标卸载禁用、Gateway 不可达未生效。

- [ ] 6.6 实现托管运行时许可清单确认、进度/取消/重试/错误/卸载与显式保存应用交互
  - **Scope:** 新增 `src/surfaces/web/settings/dnn-runtime-controls.ts`；修改 `src/surfaces/web/settings/dnn-runtime.ts`、`src/surfaces/web/settings/dnn.ts`、`src/surfaces/web/settings/dnn-modals.ts`
  - **Out:** 不自动安装或自动改 active、不把候选/pending/失败画成 ready、不绕过 owner RPC/确认令牌、不直接持有/输出凭据或完整 pip 日志、不删除旧 verified。
  - **Verify:** `npm run test:unit -- tests/unit/js/dnn-runtime-controls.test.ts tests/unit/js/dnn-runtime-ui.test.ts` 全绿；许可/确认/各阶段/取消/错误/重试/卸载/显式 apply/pending 状态断言通过，脱敏字段不含原始 options/日志令牌。

- [ ] 6.7 [RED] 写高级自备 runtime/EP 编辑诊断与通用模型元数据/legacy 预设 UI 测试
  - **Scope:** 新增 `tests/unit/js/dnn-advanced-ui.test.ts`、`tests/unit/js/dnn-models-ui.test.ts`（只写测试）
  - **Out:** 不改生产 advanced/model UI，不实际访问外部包/下载权重。
  - **Verify:** `npm run test:unit -- tests/unit/js/dnn-advanced-ui.test.ts tests/unit/js/dnn-models-ui.test.ts` 因 UI 缺失而失败；覆盖真实版本/provider/设备/验证阶段、三 kind executionProfile 编辑与结构错误、Linux AMD/未知 provider 不隐藏、自备 plugin/cv2 入口可编辑可选且不声称托管验证、分类/embedding/分割/face 显示真实 task/adapter/格式/三态、legacy YOLOv5 预设许可/来源仍在且下载需确认。

- [ ] 6.8 实现高级自备 runtime/EP 的只读诊断与编辑表单及通用模型元数据/旧预设展示
  - **Scope:** 新增 `src/surfaces/web/settings/dnn-advanced.ts`、`src/surfaces/web/settings/dnn-models.ts`；修改 `src/surfaces/web/settings/dnn-runtime.ts`、`src/surfaces/web/settings/dnn.ts`、`src/surfaces/web/settings/dnn-fields.ts`
  - **Out:** 不执行用户输入脚本、不自动 import/注册外部库、不隐藏未知实际 provider/误标 GPU、不自动下载 manifest 模型/权重、不把模型快照未验当可用、不改变旧预设许可和确认。
  - **Verify:** `npm run test:unit -- tests/unit/js/dnn-advanced-ui.test.ts tests/unit/js/dnn-models-ui.test.ts tests/unit/js/dnn-config.test.ts` 全绿；状态/错误只显示 option 键名类型，所有已编辑 profile 先经4.4校验再交给 owner RPC，未知 provider/模型 task 展示符合后端实际。

- [ ] 6.9 完成用户/维护文档与 README/count 最终接线并核对旧配置迁移与回退
  - **Scope:** `docs/配置参考.md`、`docs/操作教程.md`、`docs/vision-custom-backend.md`、`docs/vision-models.md`、`docs/vision-runtimes.md`、`runtime/vision/assets/GPU-DIY.md`、`docs/zh/README.md`、`README.md`、`CHANGELOG.md`
  - **Out:** 不保留互相冲突的 only YOLOv5/only CPU/只支持 `.onnx`/239 op 的现行承诺，不修改 license 法律事实、不宣传未实测硬件/任务/模型、不提交生成 lib/权重/runtime。
  - **Verify:** 文档 grep/契约测试核对当前合入树由单一来源生成的实际工具/家族/op 计数（隔离立项基线和普通未合流分支为 6 工具/36 家族/240 op；与其他 change 合流后以当时生成器输出为准，不把旧基线写成现行固定值）与全部字段/错误码（含 `vision_output_too_large`）；五份运行时/模型/配置文档示例可被相应校验测试或命令验证；中英双语 GPU-DIY 与三路径/许可/自备 EP 说明一致，人工复核旧配置默认值/迁移/回退无过时承诺。


## 7. 综合回归、真实模型/硬件/第三方包验收与人工归档

- [ ] 7.1 运行全套相关静态、单测、集成、契约、类型与格式门并修复本 change 回归
  - **Scope:** `runtime/vision/`、`src/`、`shared/`、`contracts/source/`、`scripts/`、`tests/`、`docs/` 中本 change 实际回归修复；不改 unrelated tripo/其它 active change，不提交 `lib/` 或第三方 runtime/权重
  - **Out:** 不跳过/放宽断言、不更新计数掩盖非声明 op、不修改其它活跃 change，不把测试产物留在仓库根；发现的新行为缺陷先回 owning RED task 或补失败回归测试再修，不用测试后补掩盖。
  - **Verify:** `npm run gate`、`npm run typecheck`、`npm run check:python-static`、`npm run check:python-imports`、`npm pack --dry-run` 均退出 0；契约以当前合入树由单一来源生成的实际工具/家族/op 计数为准（隔离立项基线及未合流分支为 6 工具/36 家族/240 op；与其他 change 合流后以重生成基线为准），同时核对本 change 的 diff 只有已声明的 vision/DNN 增量，没有改动、回退或整文件覆盖基线中其他工具/家族/op；测试无 skip/retry 掩盖，包清单无第三方 runtime/权重，默认 OpenCV 不 import ORT。

- [ ] 7.2 在 Windows x64 固定 OpenCV CPU 基线完成首批多任务真实模型产品验收并回填矩阵
  - **Scope:** `runtime/vision/model-evidence.json`、`docs/vision-models.md`、`tests/fixtures/vision-models/` 小型 golden/参考摘要；真实权重/大输出仅在 `temp/test-artifacts/` 或共享测试目录
  - **Out:** 不用合成张量/单测冒真实模型，不把未跑任务族、未合格候选填 verified，不将许可不明资产/权重入库，不把 fake cv2 当自建构建验收。
  - **Verify:** 运行证据脚本 `node scripts/check-vision-model-evidence.mjs --require-verified` 退出 0；分类、embedding、legacy/raw/e2e/非YOLO检测、语义分割、YuNet人脸/关键点在官方资产固定 pin 的真实参考容差内，哈希/来源/许可/adapter/版本/CPU/实际偏差齐全，经产品 `vision_infer` 返回 task-correct 有界结果且 `vision_detect` legacy 回归、由7.1 gate 证实。

- [ ] 7.3 在 Windows x64 兼容 NVIDIA 环境完成托管 CUDA 从确认安装到真实推理的端到端验收
  - **Scope:** `runtime/vision/model-evidence.json`、`docs/vision-runtimes.md`、`docs/vision-models.md`；受管环境只在用户明确确认的临时/共享测试根安装，不在仓库提交依赖/权重
  - **Out:** 不把手工准备 venv/其它 ORT 版本当托管安装器验收，不以 provider 列表/import 代真实推理，不声称全图 offload/所有模型性能，AMD 证据不能由本任务代签，不在未获确认时安装。
  - **Verify:** 由人类在设置/确认流程批准后实际执行：`runtime-install-state.json` 的 cuda 目标 ready/verified、实际包 freeze/脱敏日志、默认 OpenCV venv 未改、隔离环境 strict session 实际首选 `CUDAExecutionProvider` 并得到有限真实输出；经产品 `vision_infer` 至少运行一个已验证 ONNX 任务，比较 CPU/参考结果在容差内，回执实际 provider/device/版本与状态正确；记录命令/哈希/证据。

- [ ] 7.4 在自备环境验收 Windows NVIDIA 真实 CUDA、显式 options/失败分支与用户所有权边界
  - **Scope:** `runtime/vision/model-evidence.json`、`docs/vision-runtimes.md`、`docs/vision-custom-backend.md`；真实自备 venv 只读使用，不修改其包/驱动
  - **Out:** 不把 fake provider 单测当真实 ROCm/AMD 实机，不要求自备版本等于托管 pin，不自动安装系统库/驱动，不改写自备环境或把自备版本纳入托管 lock，不静默回退 CPU。
  - **Verify:** 以现有隔离自备 venv 经产品设置/worker 路径验证：状态显示真实 ORT 版本/available provider，显式 CUDA/options strict session 与推理成功且回执 provider 非空、默认 OpenCV 仍 provider=null；构造不可用 provider/错误 options 得 `dnn_device_unavailable` 实际原因且无 CPU/其它 provider 回退，自备目录包清单前后不变；记录成功/失败证据。

- [ ] 7.5 由指定验收者在 Windows x64 AMD/DX12 实机验证 DirectML 实验候选与范围证据
  - **Scope:** `runtime/vision/model-evidence.json`、`docs/vision-runtimes.md`、`docs/vision-models.md`；依赖只在该验收机器共享 runtime 目录经确认安装，不入仓库
  - **Out:** NVIDIA/Intel 上的 DirectML 成功不能代签 AMD；无 AMD 实机时本项保持未勾并标候选/待验证，不显示 AMD 已验证，不把 NVIDIA provider 误标 DML。
  - **Verify:** 指定验收者在真实 AMD DX12 机器记录确认安装阶段、实际 `onnxruntime-directml==1.24.4`、strict session 实际 `DmlExecutionProvider`、有限真实模型输出与版本/驱动；通过后证据/状态仅对该 OS/架构/设备范围标 verified，失败/未执行清楚记阻塞和仍未验证范围。

- [ ] 7.6 汇总指定验收者的 Linux/macOS/其它平台真实证据并保持未测范围明确未验证
  - **Scope:** `runtime/vision/model-evidence.json`、`docs/vision-models.md`、`docs/vision-runtimes.md`；真实资产仅在测试机允许目录
  - **Out:** 不由 Windows 单机/单测推断其它 OS/架构通过，不把非官方 wheel/系统自备库列入托管，未实测硬件不显示 verified，不允许代签或把 fake-only 写成实际包已验。
  - **Verify:** 逐平台提交真实 OS/架构/驱动/包版本/实际 provider/运行任务/结果摘要与失败记录：Linux x86_64 OpenCV CPU 与可得 NVIDIA CUDA 托管、macOS arm64 OpenCV CPU/受管 ORT CPU、Linux AMD 自备 ROCm/MIGraphX（若实测）各按实际结果标 verified/unverified/unsupported；缺证据项在最终矩阵列明，不由本机外推。

- [ ] 7.7 [条件验收] 在可得自备隔离环境验证真实兼容 ORT plugin EP 的注册、设备选择、真实 forward 与注销
  - **Scope:** `runtime/vision/model-evidence.json`、`docs/vision-runtimes.md`、`docs/vision-custom-backend.md`（仅证据/限制文档；发现生产缺陷回2.11/2.12的 RED 阶段修复）
  - **Out:** 不分发/自动安装插件或改用户 venv；不把 fake API mock 或只列 provider 当真实包验收；无合适公开包/设备时不得伪造 verified或勾成真实通过。
  - **Verify:** 若用户自备隔离环境有真实采用 ORT plugin API 的兼容包（候选如 `onnxruntime-ep-openvino`，以实际可装公开版本为准），经 owner-only显式 profile 注册并从实际 device 列表选定 epName/vendor/type，以 strict session 跑产品路径真实模型输出、确认回执实际 ep_name/device/provider，结束后注销且无残留；记录包名/版本/OS/设备/命令/输出摘要并标相应范围 verified。若不可得或失败，记录可复现 blocker/错误并将证据标 `fake-only/UNVERIFIED`，更新文档/UI限制为前提；完成真实成功或如实降级记录后才可勾选，不扩大承诺。

- [ ] 7.8 [条件验收] 在可得真实自备 cv2 构建上验证非默认 DNN target/profile 探测、显式 forward 或限制
  - **Scope:** `runtime/vision/model-evidence.json`、`docs/vision-custom-backend.md`、`docs/vision-runtimes.md`（仅证据/限制文档；发现生产缺陷回2.5/2.6的 RED 阶段修复）
  - **Out:** 不为验收自动构建/安装/改用户 OpenCV，不把 pinned CPU wheel/fake capabilities 当非 CPU target 证据，没有真实自备构建时不得标 verified；不要求维护/分发该构建。
  - **Verify:** 若可得用户拥有的真实自备 cv2 构建且实际报告非 CPU DNN target/engine/backend，使用 owner-only显式 OpenCV executionProfile 经产品 worker 加载并真实 forward，回执实际 cv2 版本/engine/backend/target、provider=null、设备/输出与范围证据，证明未回退默认 CPU/ORT；记录命令与环境摘要并按范围标 verified。若没有可用构建，记录尝试/不可得并标 `fake-only/UNVERIFIED`、文档只承诺探测入口并要求显式选择失败不回退；完成真实成功或如实降级记录后才可勾选。

- [ ] 7.9 完成交付前人工复核、未验证范围、许可通知与归档材料确认
  - **Scope:** `openspec/changes/add-general-yolo-runtimes/tasks.md` 的按证据勾选、`runtime/vision/model-evidence.json`、`docs/vision-models.md`、`docs/vision-runtimes.md`；实现证据/日志/权重摘要仅放共享或本地忽略目录
  - **Out:** 不在用户 review/verify 前自行归档或勾选无真实证据任务，不把文档完稿当代码/硬件验收通过，不把条件验收 fake-only 写成 verified，不提交权重/runtime/lib/凭据。
  - **Verify:** 最终报告逐条引用测试命令/退出码、7.2–7.8 实际证据或未验 blocker、每项 WARNING 修订落地状态、许可证/第三方通知人工复核结论和残余风险；另结合合流后的集成回归确认跨 change 边界：既有 `vision_*` 经原 host-local 入口可独立调用且未引入建模预设／任务账本／Invoker 依赖，`vision_detect` 未被撤销，DNN 只提交了 vision 增量和必要接线，共享生成物已按最新基线重生成且没有覆盖并行建模重构的改动；该人工门不替代 3.19/3.20 的先行自动化边界断言；用户/审查者确认后 `openspec validate --strict` 通过且归档后主 specs 无冲突；未过门项不勾选、不归档。
