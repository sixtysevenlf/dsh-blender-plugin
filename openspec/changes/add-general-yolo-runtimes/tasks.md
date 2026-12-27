# Tasks

> 执行纪律：每个新行为的 `[RED]` 任务必须先提交并可复现地失败，失败原因必须是对应行为缺失，而非语法、环境或 fixture 损坏；随后相邻实现任务只做到测试 green。纯抽取/回归任务先锁 green 的 characterization/golden；纯文档/证据任务按各自 Verify。任一任务只有在自身 Verify 通过后才可勾选，不为通过而删测试、放宽断言、skip、retry 或提前改生产代码。

> **2026-12-25 修订（OpenCV 5.1.0.95 收口）：** 托管 ORT venv 必须自包含 `opencv-python-headless==5.1.0.95`、锁定 NumPy 与目标 ORT；默认基础 OpenCV venv/lock/证据仍是 `opencv-python-headless==5.0.0.93`，两条路径分开。受影响的已完成项已重新打开：**5.1、5.2、5.3、5.4、5.5、5.6、5.9、5.10、5.13**；5.7、5.8 本未完成、已同步改写；新增真实兼容性验收 **5.14**（总任务数 88→89，编号不复用）。5.11–5.12 的通用生命周期实现不需重写，但须随新 lock/plan/实际版本字段重跑定向回归；6.1–6.8 不重新打开，仅 6.9 文档最终接线随新描述调整。已勾选但引用旧假设的测试须按新 `Scope/Verify` 重做并实证后再勾选。

> **2026-12-25 修订（CUDA 实测缺陷，回退已完成任务）：** 7.4 在本机 Windows x64 + NVIDIA GeForce RTX 3070 Laptop GPU（驱动 621.40 / CUDA UMD 13.5）的现有自备 ORT GPU venv 上实测发现产品质量缺陷：① 生产 worker 只用 `import onnxruntime`，没有调用 ORT 公开的库预加载；pip 安装在 venv 内的 `cublasLt64_13.dll` 等不在进程搜索路径，ORT 实际回落到 `CPUExecutionProvider`，而安装 smoke 单独调用了 `preload_dlls()`，两条验证路径不一致；② ORT 1.30.0 Python 的 `SessionOptions` 不暴露 `disable_fallback`，未知 provider／错误 options 触发 ORT 原生 stdout 写出 `EP Error ... Falling back to CPU`，污染 worker 的 JSON-lines stdout，父进程报 `vision_protocol_error` 而拿不到带原始原因的结构化 `dnn_device_unavailable`。本修订只重开修复与重验所需的已完成项：**2.9、2.10、2.14、5.13、5.14、7.1**（总任务数仍为 89，编号不复用）；7.3–7.9 本未完成，保持未勾并更新阻塞关系。2.10 修复后先重跑 2.9 的真实 ORT 回归与 5.14 的 CPU 产品路径兼容性，再按 7.4/7.3 分别做真实自备 CUDA 与托管 CUDA 验收；只有新 Scope/Verify 在最终树实证通过后才可重新勾选，旧 smoke、fake、CPU 证据或本次失败原始输出均不得代签。

> **2026-12-25 再次复审（verify a3：Windows 宽字符原生 stderr）：** 已独立复现 2.9 的旧实现 12 failed / 1 passed、当前新测试 13 passed、pinned CPU 定向 96 passed，并核对 5.14/7.4 的原始产品回执；预加载顺序、provider 校验、显式失败无 CPU 前向及协议 stdout 隔离的基本修复成立。但真实自备 CUDA 成功回执的 `workerLogTail`/实际 `vision-worker.log` 中 ORT 警告成为 `[ 0 ; 9 3 m 2 0 2 6...` 的逐字符空格乱码；复审从本机 `yolo26-gpu` 只读捕获真实 ORT stderr 为 524 bytes、262 个 NUL，按 UTF-16LE 才还原为可读警告（`1b 00 5b 00...`）。`ort_native.py` 当前把原始字节按 UTF-8 解码，凭据正则在 NUL 清理前运行，无法识别宽字符中的 `TOKEN=...`、Bearer、URL userinfo，随后把 NUL/ESC 换成空格，既破坏诊断可读性也未按契约脱敏。故再次重开 **2.9、2.10、2.14、5.13、5.14、7.1**（总任务仍 89）；其余既有完成项不重开。7.4 本就未勾，本次保持未勾并追加证据校准备注：旧真实运行可保留为修复前证据，但其日志不可作为最终可读脱敏示例，且登记容差与实际独立验证产物不一致，修复后须重取。旧 `gate-a2-final.log` 只覆盖此次再次修复前的工作树；仓库根另有未跟踪测试产物 `tmpgb7etnc4/`，不能以该 gate 绿灯宣称最终卫生/验收完成。

> **2026-12-26 验收进展（dsh）：85/89→86/89。** 7.4 独立重跑真实宿主产品显式自备 CUDA 成功、失败分支结构化且日志可读（已勾）；7.7 公开真实 onnxruntime-ep-openvino==1.9.0 包与 ORT1.30/Windows 原生注册不兼容，经产品返回 vision_worker_crashed，按任务允许如实降级 fake-only/UNVERIFIED 并勾选降级记录；7.8 可得 cv2 仅报告 CPU target，显式 CUDA 被结构化拒绝且不回退，按容许的不可得降级记录并勾选，非 CPU forward 仍 fake-only/UNVERIFIED；7.3 获人类明确批准后已在隔离 scratch 根成功完成托管 CUDA 安装、自包含依赖核验、真实 strict runtime smoke 与宿主产品真实 CUDA mobilenet-v2 推理及独立参考容差，验收通过并勾。剩余 **7.5、7.6、7.9**：分别需真实 AMD/DX12 实机、其它 OS/架构实机、人工许可/残余风险/归档确认；均保持未勾、不归档、不合并 dev。验收证据仅本地 ignored temp/；本轮只更新证据记录/文档/tasks，未改产品代码。
> **2026-12-26 严格真实验收（dsh；替代上方旧 7.7／7.8 降级结论）：86/89。** 用户明确拒绝降级结项、要求重开 7.7/7.8 并批准在隔离范围准备验收依赖后：7.7 用官方 `onnxruntime-ep-openvino==1.9.0` 的 CPU 设备经真实宿主产品 `ort-plugin` 完成注册、设备选择、真实 forward、独立 CPU provider 参考及最终注销/健康退出；验收实际暴露并 RED→GREEN 修复了 ORT 插件多 session 共享注册、失败 load/提前 close、原生 session 释放顺序与 shutdown/EOF 缓存清理缺陷。7.8 在 ignored scratch 自建真实 OpenCV 5.1.0 CUDA 12.9/cuDNN 9.29.0 非 CPU 构建，经真实产品显式 `ENGINE_OPENCV/DNN_BACKEND_CUDA/DNN_TARGET_CUDA` 完成 CUDA forward，概率与独立 direct CUDA 参考逐项完全一致而与同构建 CPU control 不同，并以 GPU 遥测佐证；未改默认基础 venv、托管 runtime、用户活动配置或发行物。旧失败/降级记录只保留为历史。剩余 **7.5、7.6、7.9**：AMD/DX12 与其它 OS/架构实机和人工许可/归档确认未完成，最终工作树 `npm run gate` 实际 exit 0：`28 passed / 0 failed / 0 blocked`，含本次新增 plugin 生命周期回归与 Python 静态门；证据与修复已同步文档/模型证据。保持未勾、不归档、不合并 dev。
> **2026-12-26 最终 verify 与用户授权补充（dsh）：88/89；7.9 人工门仍未勾、未归档、未合并。** 在 HEAD `b9a67d3c` 重新 build 后独立复验：plugin/worker 定向 pytest 33 passed；runtime/冻结契约探针通过；保留的真实 scratch 环境重跑官方 OpenVINO CPU 插件与 scratch-built OpenCV 5.1.0 CUDA 产品推理均成功，数值与各自 raw 参考一致，7.7/7.8 真实验收证据仅限登记范围。用户明确要求在无其它平台设备时审阅验收所需代码、可用临时脚本测试，无问题可将其它平台验收勾选但须注明无法实机验收、不保证功能正常；因此 **7.5、7.6 仅按代码/配置/锁定清单/文档静态审阅及本机纯契约测试结项并勾选**，AMD/DX12、Windows ARM64、Linux x64/aarch64、macOS15+ arm64 等全部仍无真实硬件证据、未安装/未跑真实provider/session/forward/性能、不保证功能正常，不新增 verified model evidence、不由 x64/fake 外推。7.9 许可/残余风险/归档人工确认保留。同步更正文档对 DirectML candidate ready 的旧矛盾表述；最终稳定树门禁日志见 `temp/verify-final-gate.log`/`.meta.txt`。

> **2026-12-26 最终人工验收与交付签收（dsh）：89/89；7.9 已按用户 m01562 条件授权勾选，未归档、未合并。** 用户安装本机插件后明确要求 computer use 做最后人工验收，『确定它的功能都正常。没问题了，就把 7.9 勾了，然后提交，推送到远端。先不合并。』实际验收真实暴露并修复默认视觉安装三层缺陷：陈旧空锁永久阻塞恢复、hashed requirements 生成无效孤立 `--hash` 行、生成的许可通知把宿主机 Python 3.13.13 误写为下载的 python-build-standalone 3.13.18。修复后真实插件 Gateway/addon/Blender4.2.23 通道、只读检查、视口取图、默认 managed OpenCV worker 与临时内存网格往返均正常，实际 `vision_status` ready/`hashVerified=true`/Python3.13.13 detected，实际 `vision_analyze` 成功，`THIRD_PARTY_NOTICES.md` 与实际运行相符。`vision_selftest` 五项非 DNN 检查通过，唯一 DNN 项因用户共享目录未安装 `models.yml` 或 `model.json` 如实返回 `vision_model_unconfigured`；未改用户模型/DNN 配置，也不把可选 DNN 推理写成已通过。7.5/7.6 仍仅无目标硬件代码审阅结项，不保证那些平台/设备；7.7/7.8 仍仅各自 scratch 范围。归档、合并与 PR CI 不在本次授权内，保留待办。

> **2026-12-26 验收后 normative 补录（dsh，用户 m02108 明确授权）：** 复核发现首次提交 `c8e3234c` 只把三项真实缺陷记在本任务的验收记录并整理了既有长 requirement，未让归档后的主 specs 携带对应行为约束，属于规范遗漏。本次仅修订规划产物，不改已测代码行为、不改变 89 项计数：① `specs/blender/vision/spec.md` 的 `Shared vision asset updates are concurrency-safe` 新增 `Fresh malformed shared lock fails closed during the write grace period` 与 `Aged malformed shared lock is quarantined with its evidence`，规定 30 秒宽限、可重试忙错误、原子改名保留证据、恢复与不得回收有效活锁；② `specs/blender/vision-runtimes/spec.md` 新增 `Default managed vision installation enforces pinned hashes and recovers safely` 及两个场景，规定每包全部 SHA-256 实际约束自身 requirement、pip `--require-hashes --only-binary=:all:` 不接受孤立/缺失/被忽略摘要、失败不发布 ready，以及中断临时/备份 venv 仅在真实 import/OpenCV/NumPy 基本操作与返回实际版本后恢复；③ 同文件 `License and distribution metadata are explicit and reproducible` 增加 `Default interpreter version and provenance are truthful` 与 `Recovery refreshes notices from the actual interpreter`，规定实际探针、`pythonVersion`/`pythonOrigin`、状态/licenses/notices 同源和恢复重写。`openspec show --deltas-only` 已确认三项进入解析后的 delta（场景数分别 5→7、新增 2、3→5），`openspec validate --strict` 退出 0、`valid=true,issues=[]`；proposal/design 未发现与新约束矛盾，无需改写；代码不需要重新实现，回归证据沿用实装及 `npm run gate` 结果。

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
| B：运行时平台/配置/设置 | 1.3–1.11、2.7–2.8；2.13（1.9、1.11与2.4就绪后）；4.3–4.11；5.1–5.14；6.1–6.8 | `1.3→1.4→1.7→1.8→1.9→1.10→1.11→2.7→2.8`，之后可在 `4.3→4.4` 与 `5.1→5.2→…` 间选独立文件继续；4.5 以后等 A 的 runner 交付 |
| 共享/任一方空闲认领 | 2.14、3.21、4.11、5.13、6.9 文档；7.x 验收 | 文档只在对应接口/证据稳定后写，所有共享 docs 合并串行；验收见 7.x |

**当前双起点**：A 立即做 `1.1→1.2`；B 立即做 `1.3→1.4`。B 的 `2.7→2.8` 与 A 的 OpenCV `2.3→2.6` 可同时进行；A 在 `2.9` 前等待 B 的 `2.8` 已合入。B 在进入 2.13 前交付 `1.9` 与 `1.10→1.11`；A 仅在 B 的 1.9 已合入后开始第一个写该文档的 adapter 实现 3.4。B 完成 2.x 后先做可独立的 4.3/4.4 与 G5；A 在 G2 完成后进入 G3。不要让 A/B 同时改 `inference/onnxruntime.py`、`inference/opencv.py` 或同一 adapter 共享写锁。

### 阶段检查点

| 检查点 | 完成并合入的任务 | 解锁的并行工作 |
| --- | --- | --- |
| C0 起手 | 无 | A：1.1→1.2；B：1.3→1.4；纯 RED 新文件可独立写 |
| C1 基础接缝 | 1.2、1.4、1.8、1.9、2.2 | A OpenCV 2.3→2.6；B 2.7→2.8、1.5→1.6 及 1.10→1.11；之后 A/B 各自 runner 与独立配置/托管任务并行 |
| C2 runner 交付 | 1.9、1.11、2.6、2.8、2.10、2.12 | A 开始 3.1→3.2→adapter 串行合入→3.19→3.20→4.1→4.2；B 做 G5 与可独立配置任务 |
| C3 推理/平台接口稳定 | 3.20、4.4、5.12 及必要文档 | B 4.5→4.6→4.7→4.8→4.9→4.10，随后 6.1→…→6.8；A 收尾 adapter/缓存/真实测试；4.9 RED 可与 4.8 并行准备 |
| C4 代码/文档完成 | G1–G6 全部（含 5.14、6.9） | 7.1 全量门；通过后 7.2–7.8 按机器/环境并行采集，7.9 最后；Windows ARM64 托管 CPU 真实验收归入 7.6，未测不代签 |

### 共享写锁

| 独占资源 | 必须串行的任务/顺序 | 说明 |
| --- | --- | --- |
| 协议测试与宿主热路径 | 1.1→1.5；1.2→1.6→3.20→4.6→4.8→4.10 | vision-dispatch.test 的 1.1/1.5、vision-dispatch.test 与 3.19 也须先后；4.8/4.10 同改 manager/main/runtime_resolution |
| OpenCV/ORT runner 文件 | 2.4→2.6→4.2；2.8→2.10→2.12→4.2 | 2.4→2.6 与 2.7→2.12 可跨人并行，但合入 4.2 前两条都完成 |
| adapter 共享集成 | 3.4→3.6→3.8→3.10→3.12→3.14→3.16→3.18 | 每个实现都改 registry/__init__/common/证据/docs；纯 RED 新文件可提前写，但实现必须一项接一项，只有当前持有者可写这些共享文件 |
| package.json | 1.11→5.2→5.4 | 三处打包资产清单依次改，不能同时提交 |
| 证据 JSON 与相关文档 | 2.13、5.14、3.4/3.6/…/3.18、7.2–7.8 | 实机采集可并行，落盘到共享 model-evidence/矩阵只由单写者按条合入；不得互相覆盖 |
| runtime-installer.ts / runtime-state.ts | 5.8→5.10→5.12 | 5.7/5.9/5.11 是只写新测试的 RED，可提前；实现共用状态/安装器文件必须串行 |
| 设置页 JS | 6.4→6.6→6.8 | 6.3/6.5/6.7 新测试文件可提前独立写；实现共用 dnn-runtime.ts、dnn.ts 等，须串行 |
| docs/ 共享文档与 CHANGELOG | 1.9、2.14、3.21、4.11、5.13、5.14（仅 vision-runtimes 证据节）、6.9 | 可按章节分头起草但不要并行改同一文件；6.9 是最终单一合并者，须最后做 |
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
| 5.13 | 5.12、5.4、5.14 | 托管文档；须对齐 5.14 真实兼容性证据，共享 docs/CHANGELOG 写者串行，可先起草待最终对齐 |
| 5.14 | 5.2、5.6 | 隔离 pinned 环境真实兼容性验收；只写证据/范围文档，修复回 owning RED task；与 docs 单写者串行，不改用户/基础/自备 venv |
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
| 7.6 | 7.1 | 各平台验收者可并行采集；Windows ARM64 托管 CPU 真实验收单列取证（须自包含 cv2 5.1.0.95/NumPy/ORT），统一由单写者汇总证据，未测保持 unverified |
| 7.7 | 7.1 | 真实 plugin 条件验收可与 7.2–7.6、7.8 并行安排；证据合并串行 |
| 7.8 | 7.1 | 真实自建 cv2 条件验收可与其它实机任务并行；证据合并串行 |
| 7.9 | 7.1–7.8（全部） | 最终人工复核/归档，必须串在所有验收之后 |

## 1. 契约、通用模型清单、adapter 注册表与证据工具
- [x] 1.1 [RED] 为唯一新增公开 op `vision_infer` 写单一来源契约断言
  - **Scope:** `tests/contract/vision-protocol.test.ts`、`tests/unit/js/vision-plan-lease.test.ts`、`tests/unit/js/vision-dispatch.test.ts`
  - **Out:** 只改测试，不改生产协议、生成投影、catalog 或实现；不新增安装/卸载 op，不改变当前基线的工具/家族数量（隔离立项快照为六工具/36 家族，合流后以实际生成基线为准）。
  - **Verify:** `npm run test:contract -- tests/contract/vision-protocol.test.ts` 与 `npm run test:unit -- tests/unit/js/vision-plan-lease.test.ts tests/unit/js/vision-dispatch.test.ts` 均因缺少 `vision_infer`（当前隔离基线为 240 op；与其他 change 合流后以重生成的基线为准）的非零断言失败，测试文件本身无语法或环境错误。

- [x] 1.2 实现 `vision_infer` 的单一来源声明、生成投影与未实现占位分派
  - **Scope:** `contracts/source/op-policy.json`、`contracts/source/vision.json`、`shared/protocol/op-policy.generated.ts`、`shared/protocol/tool-surface.generated.ts`、`runtime/vision/protocol.generated.ts`、`runtime/vision/worker/protocol_generated.py`、`runtime/vision/dispatch.ts`、`runtime/vision/args.ts`、`scripts/check-parity.mjs`
  - **Out:** 不加入真正推理、安装或卸载入口；未接入前 `vision_infer` 只返回结构化未实现错误，不伪造任务结果；生成产物由脚本更新，不手改 `lib/`。只声明 `vision_infer` 与 DNN 必要字段，不借机重组无关 catalog 家族／工具／策略、不删除或改名任何既有 `vision_*`；与其他 change 共享这些文件时按并发总则串行合流，生成实际计数，不机械覆盖。
  - **Verify:** `npm run build` 后 `npm run test:parity` 退出 0；1.1 的 contract/unit 测试全绿并固定九 op、只读/host-local、6 工具/36 家族及当前基线 240 op（合流后以生成器为准）。

- [x] 1.3 [RED] 写纯数据 `model.json` v1、路径 containment 与 legacy 桥的解析契约
  - **Scope:** 新增 `tests/unit/python/test_vision_model_manifest.py`（只写测试）
  - **Out:** 不改生产 parser/models；不要求实现推理/adapter 解码/写用户 YAML。
  - **Verify:** `PYTHON=<固定 venv python> npm run test:python -- tests/unit/python/test_vision_model_manifest.py -q` 因新 parser/规范化行为缺失而预期失败；覆盖合法分类清单、未知 schema/字段/重复 id/脚本 URL/路径逃逸/symlink/缺文件/越界参数/legacy 旧字段；断言 v1 硬边界：manifest ≤262,144 字节、引用 ≤32 文件、单文件 ≤4,294,967,296 字节、合计 ≤8,589,934,592 字节，恰达上限合法、任一超 1 单位即 `vision_model_unconfigured`。

- [x] 1.4 实现 `model.json` v1 严格解析、`ModelDescriptor` 与 legacy `models.yml` 规范化桥
  - **Scope:** 新增 `runtime/vision/worker/model_manifest.py`；修改 `runtime/vision/worker/models.py`
  - **Out:** 不实现推理或具体 adapter；不写/迁移用户 YAML，不改变旧 YOLOv5 字段默认值，不执行清单内任何字符串。
  - **Verify:** `PYTHON=<固定 venv python> npm run test:python -- tests/unit/python/test_vision_model_manifest.py tests/unit/python/test_vision_worker_models.py -q` 全部退出 0；未知/畸形及超出 v1 manifest/引用/合计硬上限统一为 `vision_model_unconfigured` 并带实际值与上限，未知 adapter 留给注册表判 `vision_model_unsupported`。

- [x] 1.5 [RED] 写宿主有界多格式发现与 advisory 状态投影测试
  - **Scope:** `tests/unit/js/vision-models.test.ts`、`tests/unit/js/vision-dispatch.test.ts`
  - **Out:** 只改测试；不改宿主扫描实现或 worker，不把状态扫描当执行授权。
  - **Verify:** `npm run test:unit -- tests/unit/js/vision-models.test.ts tests/unit/js/vision-dispatch.test.ts` 因尚无 `model.json`/多格式/新状态投影而非零失败；用例含旧 `models.yml`、未知/畸形项 unchecked/unconfigured、候选数和 manifest/引用大小硬上限（256 个候选；262,144／4,294,967,296／8,589,934,592 字节）、超限显式诊断而非截断、状态查询不启动 worker。

- [x] 1.6 实现宿主多格式模型发现与 `vision_status` 通用模型元数据快照
  - **Scope:** 新增 `runtime/vision/model-catalog.ts`；修改 `runtime/vision/models.ts`、`runtime/vision/dispatch.ts`、`runtime/vision/manager.ts`
  - **Out:** 宿主不解析/执行 decoder、不导入模型或 ORT，不把 advisory 快照显示为 verified；不无限递归或读模型根外路径。
  - **Verify:** `npm run test:unit -- tests/unit/js/vision-models.test.ts tests/unit/js/vision-dispatch.test.ts` 全绿；宿主发现与 worker 的 v1 候选/文件/字节上限一致，超过 256 个候选不静默取前 N 个；既有仅 YAML/仅 `.onnx` 建议快照测试无回归，空目录的 status 不启动 worker。

- [x] 1.7 [RED] 写版本化 adapter 注册表与非法/未知合同拒绝测试
  - **Scope:** 新增 `tests/unit/python/test_vision_adapter_registry.py`（只写测试）
  - **Out:** 不改生产注册表或 dispatch，不实现具体任务数学解码。
  - **Verify:** `PYTHON=<固定 venv python> npm run test:python -- tests/unit/python/test_vision_adapter_registry.py -q` 因注册表/接口缺失而失败；覆盖按 id/version、task/role/params schema 查找、重复注册冲突、未知 id/version 报 `vision_model_unsupported`、非法参数不落入具体任务。

- [x] 1.8 实现受控 adapter 注册表、schema/结果信封基础类型与查找
  - **Scope:** 新增 `runtime/vision/worker/model_adapters/__init__.py`、`runtime/vision/worker/model_adapters/registry.py`、`runtime/vision/worker/model_adapters/base.py`
  - **Out:** 不实现 classification/embedding/检测等具体解码；不允许 manifest 指定模块路径或动态 import；不修改安装器。
  - **Verify:** `PYTHON=<固定 venv python> npm run test:python -- tests/unit/python/test_vision_adapter_registry.py -q` 退出 0；结果信封/异常码与 `design.md` §3/§4 一致。

- [x] 1.9 编写 manifest 字段与受控 adapter 扩展双语指南及可校验示例
  - **Scope:** `docs/vision-custom-backend.md`、新增 `docs/vision-models.md`、新增 `tests/fixtures/vision-models/manifest-examples/` 下小型纯 JSON 示例、`tests/unit/python/test_vision_model_manifest.py`、`CHANGELOG.md`
  - **Out:** 不附带真实权重/二进制模型，不宣称尚未实现或未验收的 task/adapter 已可用，不写与 parser 不一致字段。
  - **Verify:** `PYTHON=<固定 venv python> npm run test:python -- tests/unit/python/test_vision_model_manifest.py -q` 中参数化示例全通过；人工逐节核对中英字段/错误码/版本与 1.4 实现一致，示例目录仅纯 JSON。

- [x] 1.10 [RED] 写模型证据清单 schema、容差/状态规则与校验脚本测试
  - **Scope:** 新增 `tests/unit/js/vision-model-evidence.test.ts`（只写测试）
  - **Out:** 不改生产脚本、证据 JSON 或文档；不提交任何权重/凭据。
  - **Verify:** `npm run test:unit -- tests/unit/js/vision-model-evidence.test.ts` 因校验器不存在而失败；断言合法/缺字段/重复/错误哈希/verified 缺环境或参考容差/伪证据均拒绝，初始未验记录合法且 `--require-verified` 能非零退出。

- [x] 1.11 实现模型证据清单 schema、检查脚本与初始未验证骨架
  - **Scope:** 新增 `scripts/check-vision-model-evidence.mjs`、`runtime/vision/model-evidence.json`；修改 `package.json` 的该资产打包清单
  - **Out:** 不运行或伪造模型证据、不自动下载权重、不把调研 benchmark 写入 verified、不加入权重市场。
  - **Verify:** `npm run test:unit -- tests/unit/js/vision-model-evidence.test.ts` 全绿；`node scripts/check-vision-model-evidence.mjs` 对初始骨架退出 0，带 `--require-verified` 在尚无真实证据时按设计退出非零。

## 2. 可替换 runner、OpenCV、动态 ORT provider 与 plugin EP

- [x] 2.1 [RED] 写 runner/loaded model 契约、fake runner 与执行 receipt 值对象测试
  - **Scope:** 新增 `tests/unit/python/test_vision_runner_contract.py`（只写测试）
  - **Out:** 不改生产 interface/runner，不引入 ORT 默认依赖或任务解码。
  - **Verify:** `PYTHON=<固定 venv python> npm run test:python -- tests/unit/python/test_vision_runner_contract.py -q` 因 `inference/base.py` 契约缺失而失败；覆盖命名多输入/指定输出、缺输入/未知输出、shape/dtype、有限值；断言单次 forward 选定原始输出合计 ≤16,777,216 元素且 ≤67,108,864 原始字节，恰达上限合法、任一超 1 即 `vision_output_too_large`（按超限前的原始 dtype 计算，不因转换变小放行）；receipt 严格为六键规则。

- [x] 2.2 实现 runner 基础 protocol、能力/加载/receipt 值对象与可注入 fake runner
  - **Scope:** 新增 `runtime/vision/worker/inference/base.py`
  - **Out:** 不实现 OpenCV/ORT 真实加载或任何任务解码，不 import ORT；只定义纯类型/值对象和测试接缝。
  - **Verify:** `PYTHON=<固定 venv python> npm run test:python -- tests/unit/python/test_vision_runner_contract.py -q` 全绿。

- [x] 2.3 [RED] 写默认 OpenCV loader 表、能力探测、命名多 I/O 与旧路径回归测试
  - **Scope:** 新增 `tests/unit/python/test_vision_opencv_runner.py`（只写测试）
  - **Out:** 不改生产 runner/模型；不要求真实 GPU 或下载非 ONNX 权重。
  - **Verify:** `PYTHON=<固定 venv python> npm run test:python -- tests/unit/python/test_vision_opencv_runner.py -q` 因新命名 I/O/loader API 缺失而失败；断言默认仅 CPU FP32、缺 loader/shape/dtype 显式失败、不猜转置/布局，并以真实 pinned cv2 检查基础 forward 能力。

- [x] 2.4 实现默认 OpenCV runner 的格式 loader 表、能力探测与命名多输入/多输出绑定
  - **Scope:** 新增 `runtime/vision/worker/inference/format_loaders.py`；修改 `runtime/vision/worker/inference/opencv.py`、`runtime/vision/worker/inference/base.py`
  - **Out:** 不在 engine 解码 boxes/top-k；不升级 OpenCV、不开启不存在的 GPU/loader 能力，不把未实测非 ONNX 标 verified。
  - **Verify:** `PYTHON=<固定 venv python> npm run test:python -- tests/unit/python/test_vision_opencv_runner.py tests/unit/python/test_vision_worker_inference.py -q` 全绿；固定 5.0.0.93 CPU FP32 与旧 YOLOv5 调用路径回归。

- [x] 2.5 [RED] 写自备 cv2 能力 fake 与显式 engine/backend/target 选择测试
  - **Scope:** 新增 `tests/unit/python/test_vision_opencv_profiles.py`（只写测试）
  - **Out:** 不改生产 OpenCV profile/runner，不要求真的自建 GPU cv2；不得把 fake 当实际硬件验收。
  - **Verify:** `PYTHON=<固定 venv python> npm run test:python -- tests/unit/python/test_vision_opencv_profiles.py -q` 因 profile 映射缺失而失败；覆盖默认 wheel 仅 CPU、自备报告非 CPU target 按名称映射、未报告名称/forward 失败为 `dnn_device_unavailable`/`vision_model_unsupported` 且不回退。

- [x] 2.6 实现自备 cv2 的 profile 解析、实际能力映射与显式 target forward 失败语义
  - **Scope:** 新增 `runtime/vision/worker/inference/opencv_profiles.py`；修改 `runtime/vision/worker/inference/opencv.py`
  - **Out:** 不为 pip wheel 开启不存在的 CUDA/OpenVINO，不自动编译/安装/选择 GPU，不标未实测组合 verified。
  - **Verify:** `PYTHON=<固定 venv python> npm run test:python -- tests/unit/python/test_vision_opencv_profiles.py tests/unit/python/test_vision_opencv_runner.py -q` 全绿；receipt 记录实际 cv2 版本/engine/backend/target，OpenCV provider 为 `null`。

- [x] 2.7 [RED] 写统一 ORT provider 动态发现、未知名称保留与 strict/auto 分流测试
  - **Scope:** 新增 `tests/unit/python/test_vision_provider_discovery.py`（只写测试）
  - **Out:** 不改生产 providers/runner/probe，不安装 ORT，不创建托管环境。
  - **Verify:** `PYTHON=<固定 venv python> npm run test:python -- tests/unit/python/test_vision_provider_discovery.py -q` 因共享发现模块缺失而失败；fake ORT 覆盖 CUDA/TensorRT/DML/旧 ROCm/MIGraphX/旧 OpenVINO/CoreML/未知名称原样保留、列表不等于真实执行、显式 GPU 失败不回落、仅 auto 可带 reason。

- [x] 2.8 实现唯一动态 ORT provider 能力发现并接入旧 backend/probe
  - **Scope:** 新增 `runtime/vision/worker/inference/providers.py`；修改 `runtime/vision/worker/inference/onnxruntime.py`、`runtime/vision/worker/inference/select.py`、`runtime/vision/worker/probe.py`
  - **Out:** 不保留第二套静态 GPU 白名单，不把 Azure/未知名称擅自分成 GPU，不在托管/自备环境外 import 或安装包；不在此实现托管安装。
  - **Verify:** `PYTHON=<固定 venv python> npm run test:python -- tests/unit/python/test_vision_provider_discovery.py tests/unit/python/test_vision_worker_inference.py -q` 全绿；记录真实 ORT 包版本且不把 advertised 写 verified。

- [x] 2.9 [RED] 写 ORT runner 命名 I/O、provider options、strict 失败、缓存释放测试
  - **Scope:** 新增 `tests/unit/python/test_vision_ort_runner.py`（只写测试）
  - **Out:** 不改生产 ORT runner，不要求真实 GPU session；fake 不替代后续真机验收。
  - **Verify:** `PYTHON=<固定 venv python> npm run test:python -- tests/unit/python/test_vision_ort_runner.py -q` 因 runner 缺失而失败；fake session 覆盖命名多输入/输出、float32 基线与未验证 dtype 拒绝、options 透传、显式 GPU 无法严格注册即失败、auto 仅明确允许时回落带 reason、关闭/缓存释放。
  - **重开 Scope（2026-12-25 CUDA 实测缺陷：原生库加载与错误通道）：** 保留既有 fake 用例，修改 `tests/unit/python/test_vision_ort_runner.py` 并新增 `tests/unit/python/test_vision_ort_runtime_failures.py`（只写测试，不改生产）。至少覆盖：① fake `ort` 提供可调用的 `preload_dlls` 并模拟 venv 内 pip CUDA/cuDNN 目录布局，Windows/Linux 显式 CUDA 路径必须在首次 `InferenceSession` 前调用公开预加载（spy 断言调用及先后次序，只允许加载当前解释器环境已有库）；当前生产未调用必须红。② fake `InferenceSession` 用 `os.write(1, ...)` 直接写 ORT 原生 `EP Error`/`Falling back to CPU` 文本，然后返回 CPU session 或抛错；经真实 worker JSON-lines 协议边界断言父进程只收到合法 JSON、不出现 `vision_protocol_error`，原生文本只允许进入有界日志/脱敏后的结构化错误，当前实现必须红。③ 显式请求名不在真实报告列表、或显式 CUDA options 非法时，返回结构化 `dnn_device_unavailable`，含请求/可用/实际 provider、脱敏原始原因（缺原生 DLL 或 provider option 解析失败）且不执行任何 CPU 前向；`auto` 的既有带 reason CPU 回退与 CPU/默认 OpenCV 不 import/不 preload ORT 不回归。
  - **重开 Verify：** 先在当前生产代码上记录新增用例的预期 RED（行为缺失或协议污染，不是语法/fixture 错误）；2.10 修复后 `tests/unit/python/test_vision_ort_runner.py`、`tests/unit/python/test_vision_ort_runtime_failures.py`、`tests/unit/python/test_vision_ort_plugin_profile.py`、`tests/unit/python/test_vision_provider_discovery.py` 与 `tests/unit/python/test_vision_worker_inference.py` 全绿。fake/unit 通过不替代 7.4 的真实 RTX 3070/CUDA forward 与失败分支；真实 ORT 回归可只读指向现有自备 venv 或 `temp/test-artifacts/` 隔离环境。

- **再次重开 Scope（verify a3：Windows 宽字符原生 stderr）：** 仅增补测试，不改生产代码。在 `tests/unit/python/test_vision_ort_runtime_failures.py` 增补真实 ORT 1.30 Windows 形状的 UTF-16LE 原生 stderr 回归：用 `os.write(2, ...)` 写带 ANSI CSI/SGR、警告正文及 `TOKEN=...`、Bearer、URL userinfo 的 UTF-16LE bytes（含真实 `1b 00 5b 00...`/NUL 交错形状），至少经 fd 捕获 helper 与 fake ORT session → 真实 worker JSON-lines 边界各验证。断言 stderr 日志及失败 `details.rawReason/nativeDiagnostics` 是规范、可读的文本，不残留交错 NUL/逐字符空格或 ANSI 噪音；凭据在最终日志/回执中不可还原，脱敏发生在此之前；有界截断含奇数 UTF-16 字节/截断多字节字符不崩。保留 ASCII/UTF-8 原生 stdout 的 EP Error 仍可读、stdout 只有合法 JSON 帧且正常 ASCII CPU 路径不回归。当前实现对本次宽字符用例必须行为性 RED（乱码且宽字符凭据未脱敏），不得用只断言连续密文不出现的弱测试掩盖可还原的带空格密文。
- **再次重开 Verify：** 在尚未修复 `ort_native.py` 的当前生产实现记录新增宽字符用例真实 RED（日志乱码/脱敏可还原，不是 syntax/fixture 错误）；2.10 修复后新增及既有 `test_vision_ort_runtime_failures.py`、`test_vision_ort_runner.py` 等原重开 Verify 所列回归全绿，.venv 与隔离 pinned venv 均复跑。真实 GPU 重验归 7.4，不由 fake 绿灯代签。

- [x] 2.10 实现独立 ORT runner：命名 I/O、dtype/shape/strict/options 与懒加载
  - **Scope:** 新增 `runtime/vision/worker/inference/ort_session.py`；修改 `runtime/vision/worker/inference/onnxruntime.py`、`runtime/vision/worker/inference/base.py`
  - **Out:** 不内嵌原生库、不创建安装环境、不宽泛宣称 FP16/所有 EP，不以 CPU 或 provider 列表冒充 GPU 执行成功。
  - **Verify:** `PYTHON=<固定 venv python> npm run test:python -- tests/unit/python/test_vision_ort_runner.py tests/unit/python/test_vision_provider_discovery.py tests/unit/python/test_vision_worker_inference.py -q` 全绿；默认 OpenCV 路径不 import ORT，ORT 成功 receipt 使用实际非空 provider、`engine=onnxruntime`、`target=null`。
  - **重开 Scope（修 2.9 的 CUDA 实测缺陷）：** 修改 `runtime/vision/worker/inference/onnxruntime.py`、`runtime/vision/worker/inference/ort_session.py`，必要时仅同步修改 `runtime/vision/worker/inference/providers.py` 与本缺陷直接相关的 runner 辅助代码；不改托管安装器、不把 ORT 加进默认 OpenCV 路径。要求：① 对显式 CUDA／实际选择加速 provider 的 ORT 路径，在创建首个 session 前仅对当前解释器环境已安装的原生库做只读可见性准备（有公开 `preload_dlls` 时按该 API 调用，兼容 Windows pip `nvidia/cu13/bin/x86_64`、`nvidia/cudnn/bin` 等布局；加载失败不安装、不改 venv/PATH/驱动）。② 显式请求的 built-in provider 不在真实报告列表时在调用 ORT 前确定性拒绝为 `dnn_device_unavailable`，保留原始可用列表；不得靠 ORT 内部重试 CPU 后再判。③ 无论 ORT Python 是否支持 `disable_fallback`，其调用期间写到原生 stdout/stderr 的警告、`EP Error`、回退或 options 解析文本都必须与协议 stdout 隔离：stdout 只有合法 worker 帧，原生日志有界收集、脱敏并可写入日志/结构化错误；这适用于 import 后的探测、预加载、session 构造、前向与关闭，不能仅靠 `contextlib.redirect_stdout` 捕获 Python 层文本。④ 创建后仍核对实际首选 provider；ORT 返回 CPU 回落 session 时在加载/前向之前拒绝，返回 `dnn_device_unavailable`，details 含请求/实际/可用 provider、实际包版本、严格能力限制、optionKeys 和可解释的原始原因摘要（缺 `cublasLt64_13.dll`、未知 provider、provider option 解析失败等）；不再只返回泛化的“silently used a different provider”而丢失原因，也绝不返回 `vision_protocol_error` 或 CPU 推理结果。`auto` 仍只按既有规则以 CPU 真正完成并记录 reason；显式 GPU 失败无任何 CPU 前向。
  - **重开 Verify：** 2.9 新增回归及既有 ORT/provider/worker 测试全绿；另跑 `tests/unit/python/test_vision_worker_inference.py`、`tests/unit/python/test_vision_worker_main.py`、`tests/unit/python/test_vision_worker_infer.py`、`tests/unit/python/test_vision_runtime_smoke.py`（用隔离 pinned venv 的真实 CPU smoke 回归可沿用 5.14 环境）并在最终树重跑 5.14 的产品 CPU ORT 路径。`disable_fallback` 等真实限制必须留在回执/错误证据中，不通过改 fake 放宽断言。真实 CUDA 成功与错误 options/不可用 provider 的端到端验收仍由 7.4 重做，托管 CUDA 由 7.3 重做。

- **再次重开 Scope（verify a3：原生日志编码与脱敏顺序）：** 修改 `runtime/vision/worker/inference/ort_native.py` 及直接相关辅助的最小范围。fd 捕获必须保留原始字节语义：在 Windows 真实 ORT stderr 可能是带 NUL 的 UTF-16LE（而非 UTF-8），对 stdout/stderr 原始 bytes 在解码/规范化时识别 BOM 或宽字符 NUL 模式并按 UTF-16LE 还原；普通 ASCII/UTF-8 stdout（如真实 `EP Error`）保持可读，截断于字节上限时不得产生未处理的半个编码单元或让解码异常使诊断丢失。先解码并把 ANSI CSI/SGR/ESC 等终端控制噪音转成干净可读文本，再在原始完整文本上做凭据脱敏，再统一有界化/折叠空白；不得把 NUL/ESC 直接换成空格后留下 `T O K E N = ...` 让凭据仍可还原，也不得把宽字符损坏文本当成正常脱敏。日志/结构化 details 继续只含规范可读、有界、脱敏文本，stdout 协议隔离、预加载顺序、provider/版本/options/strict 校验及显式失败无 CPU 前向均不得回归；不得改 venv/环境或安装依赖。
- **再次重开 Verify：** 2.9 新增 UTF-16LE 宽字符用例先红后绿；原定向 ORT/provider/worker 回归与 pinned CPU 回归全绿；用真实 `yolo26-gpu` ORT 成功 CUDA session 的 stderr 核对写入日志/结构化诊断可读且无逐字符空格、NUL 或 ANSI 噪音，脱敏由新增回归证明。完成 2.10 后由 5.14 重做最终树 CPU 产品证据、7.4 重取真实 CUDA 成功与失败证据、7.1 重跑全套门。

- [x] 2.11 [RED] 写 ORT plugin profile 的注册、设备筛选、会话与释放 fake 契约测试
  - **Scope:** 新增 `tests/unit/python/test_vision_ort_plugin_profile.py`（只写测试）
  - **Out:** 不改生产 plugin 接线，不自动扫描/安装真实插件，不把 fake 标准当实际包验证。
  - **Verify:** `PYTHON=<固定 venv python> npm run test:python -- tests/unit/python/test_vision_ort_plugin_profile.py -q` 因 plugin/profile API 缺失而失败；断言 `libraryPath` 必填且为原生库路径、传入 `registrationName`/`epName`、按实际设备过滤后稳定排序取 ordinal、options、strict session、失败与释放后注销及不尝试其它插件；缺库或夹带已移除的 `module` 字段在加载前拒绝，不 import 插件 Python 包。

- [x] 2.12 实现受控 ORT plugin EP profile 的校验消费、真实注册生命周期与诊断
  - **Scope:** 新增 `runtime/vision/worker/inference/ort_plugins.py`；修改 `runtime/vision/worker/inference/onnxruntime.py`、`runtime/vision/worker/inference/providers.py`
  - **Out:** 不接受调用请求指定插件库路径/注册名，不自动发现/安装插件，不导入插件 Python 模块或猜测私有入口，不把插件名混入 built-in 列表，不保证未用实际包验证的组合可用。
  - **Verify:** `PYTHON=<固定 venv python> npm run test:python -- tests/unit/python/test_vision_ort_plugin_profile.py tests/unit/python/test_vision_ort_runner.py -q` 全绿；错误带注册/设备阶段且脱敏，会话结束释放后注销库。
  - **2026-12-26 严格真实验收回归修复（dsh）：** RED `red-plugin-lifecycle.log` 4 failed 复现重复 register、失败新 session 误清共享注册、真实 ORT 无 `close()` 导致释放顺序错误及 worker 未持有自有 `ModelCache`；GREEN 新增 `test_plugin_sessions_share_one_registration_and_release_only_after_last_close`、`test_plugin_failed_new_session_keeps_existing_registration_and_can_retry`、`test_worker_closes_owned_cached_models_on_shutdown_and_eof[graceful_shutdown/stdin_eof]`。实现只在首个 live session 注册，失败 load 保留已有注册，close 清理 session/plugin 引用并 gc 后仅在最后一个使用者释放时注销，worker finally 清缓存；最终真实插件产品与 raw worker 证据见 7.7。

- [x] 2.13 在固定 OpenCV 5.0.0.93 上实测非 ONNX 候选 loader 的真实模型资格并登记证据
  - **Scope:** 新增 `tests/unit/python/test_vision_non_onnx_formats.py`；修改 `runtime/vision/model-evidence.json`、`docs/vision-models.md` 的格式证据小节
  - **Out:** 不升 5.1、不把 Caffe/Darknet/Torch7/未实测 IR 列可用，不以 `hasattr(readNetFrom*)` 代替真实模型/前向；真实资产只放 `temp/test-artifacts/` 或共享目录，不入仓库。
  - **Verify:** `PYTHON=<固定 venv python> npm run test:python -- tests/unit/python/test_vision_non_onnx_formats.py -q` 全绿；对公开可复现 TFLite、TensorFlow frozen graph、OpenCV IR 小模型逐个记录固定 wheel/loader/算子/真实前向与参考结果；合格者标 verified，不可得或失败者有结构化错误/记录并保持 candidate/unsupported。

- [x] 2.14 更新 runner、格式能力与动态 provider/plugin 开发文档
  - **Scope:** `docs/vision-custom-backend.md`、`docs/vision-models.md`、`CHANGELOG.md`
  - **Out:** 不写托管保证或所有格式/插件可用，不记录私有路径/凭据或未测性能数字。
  - **Verify:** 人工逐项对照实现常量、2.7/2.13 证据和错误码，文档中的 provider/plugin/loader 名称与配置示例准确；明确 v1 只接受原生插件库 `libraryPath`、不接受 `module`，并记录六键 execution 与 manifest/raw 输出硬上限；markdown 链接检查通过，中英关键边界一致。

  - **再次重开 Scope（verify a3：自备 ORT 原生诊断说明）：** 同步修订 `docs/vision-custom-backend.md`（中英相关小节）、Scope 内 `docs/vision-models.md` 及 `CHANGELOG.md` 中与本缺陷相关的表述：Windows ORT 1.30 原生 stderr 可以是 UTF-16LE，worker 的 fd 捕获会先按实际宽字符解码/去除 ANSI 控制噪音，再脱敏和有界化，因此 `vision-worker.log`/结构化 details 可读；不再只笼统写“有界脱敏”而忽略编码。更新因新增宽字符回归而变化的测试数量/最终树证据描述，删除未经新最终树复验的“全部阶段已验证”式结论；不记录真实凭据或私有 venv 清单。
  - **再次重开 Verify：** 中英文档、CHANGELOG 与 2.9/2.10 最终行为及新测试数一致；人工核对宽字符恢复、ANSI 清理、凭据脱敏/有界性示例准确、原有预加载/provider/回退边界准确且未把 self-provided CUDA 写成托管验收；Markdown 链接/格式检查通过。

## 3. 首批多任务 adapter、通用 `vision_infer` 与真实模型证据

- [x] 3.1 [RED] 写通用 worker infer 管线、信封、预算与错误边界测试
  - **Scope:** 新增 `tests/unit/python/test_vision_worker_infer.py`（只写测试）
  - **Out:** 不改生产 worker 或 adapter；不实现具体任务数学解码。
  - **Verify:** `PYTHON=<固定 venv python> npm run test:python -- tests/unit/python/test_vision_worker_infer.py -q` 因 infer handler/pipeline 缺失而失败；用 fake adapter/runner 断言成功信封含 task/model/adapter/execution/verification/receipt，未知 adapter/参数/缺输出/NaN/超预算/越权产物皆结构化失败；原输出聚合的 16,777,216 元素与 64 MiB 边界各测恰达通过、超 1 失败为 `vision_output_too_large`。

- [x] 3.2 实现 worker 通用 infer 管线：manifest→预处理→命名前向→解码→有界信封/产物
  - **Scope:** 新增 `runtime/vision/worker/infer.py`、`runtime/vision/worker/model_adapters/common.py`；修改 `runtime/vision/worker/main.py`
  - **Out:** 不在管线硬编码任何具体任务数学；不返回原始大张量，不让请求覆盖模型/runtime 文件，不绕过 adapter 参数 schema。
  - **Verify:** `PYTHON=<固定 venv python> npm run test:python -- tests/unit/python/test_vision_worker_infer.py tests/unit/python/test_vision_worker_ops.py -q` 全绿；产物 helper 只写允许目录，按原始输出 dtype 合计元素/字节判定超预算为 `vision_output_too_large`，旧 worker op 不回归。

- [x] 3.3 [RED] 写 classification.topk@1 数值稳定 softmax、标签、top-k 与错误边界测试
  - **Scope:** 新增 `tests/unit/python/test_vision_adapter_classification.py`（只写测试）
  - **Out:** 不改生产 adapter/registry/evidence；不下载权重入仓库，不用 fake 结果冒充真模。
  - **Verify:** `PYTHON=<固定 venv python> npm run test:python -- tests/unit/python/test_vision_adapter_classification.py -q` 因 adapter 缺失而失败；覆盖排序/稳定数值、未知类 labels、空输出、正确 task 与不返回检测框；断言 top-k 缺省 5、1 与 50 合法、0/51 及非整数等请求越界为 `vision_input_invalid`，请求超过 manifest 更紧的上限同样为 `vision_input_invalid`；manifest 声明上限/默认超出 1..50 或默认大于上限为 `vision_model_unconfigured`，不得静默 clamp。

- [x] 3.4 实现 classification.topk@1 并用官方图像分类模型在固定 CPU 实模验收
  - **Scope:** 新增 `runtime/vision/worker/model_adapters/classification.py`；修改 `runtime/vision/worker/model_adapters/__init__.py`、`runtime/vision/worker/model_adapters/registry.py`、`runtime/vision/worker/model_adapters/common.py`、`runtime/vision/model-evidence.json`、`docs/vision-models.md`
  - **Out:** 不把分类当 embedding/检测，不加未验证 labels/模型支持，不让默认 OpenCV 路径 import ORT，不在仓库存权重。
  - **Verify:** `PYTHON=<固定 venv python> npm run test:python -- tests/unit/python/test_vision_adapter_classification.py -q` 全绿；再按证据中记录的公开官方权重来源/哈希与真实 CPU 命令及参考容差执行，`check-vision-model-evidence` 校验该条 environment/adapter/版本/实际偏差齐全并标 `verified`。

- [x] 3.5 [RED] 写 embedding.pooled_vector@1 的完整内联/全量产物/失败边界测试
  - **Scope:** 新增 `tests/unit/python/test_vision_adapter_embedding.py`（只写测试）
  - **Out:** 不改生产 adapter/registry/evidence；不下载权重入仓库，不把部分向量当成功。
  - **Verify:** `PYTHON=<固定 venv python> npm run test:python -- tests/unit/python/test_vision_adapter_embedding.py -q` 因 adapter 缺失而失败；覆盖正确输出角色/维度、有限值、可选 L2 归一化、≤4096 `mode=inline` 完整 value/truncated=false、>4096 且原始预算内仅完整 `.f32` 产物且省略 values；以实际 dtype 断言原始元素/字节恰达 16,777,216／67,108,864 可输出、任一超 1 即 `vision_output_too_large` 且无残缺产物，NaN/维度不符拒绝。

- [x] 3.6 实现 embedding.pooled_vector@1（内联上限 4096，超限完整产物）并用官方特征模型实模验收
  - **Scope:** 新增 `runtime/vision/worker/model_adapters/embedding.py`；修改 `runtime/vision/worker/model_adapters/__init__.py`、`runtime/vision/worker/model_adapters/registry.py`、`runtime/vision/worker/model_adapters/common.py`、`runtime/vision/model-evidence.json`、`docs/vision-models.md`
  - **Out:** 不把分类 top-k 当 embedding，不承诺跨模型嵌入可比/相似度阈值，不截断或返回不完整向量，未测模型不标 verified。
  - **Verify:** `PYTHON=<固定 venv python> npm run test:python -- tests/unit/python/test_vision_adapter_embedding.py -q` 全绿；按证据记录的公开官方特征模型固定 CPU 命令与参考容差完成真实向量验收，产物模式 metadata/hash 可审计并写 verified 证据。

- [x] 3.7 [特性测试-green] 在重构前锁住旧 YOLOv5 输出的 golden/counters/排序
  - **Scope:** 新增 `tests/unit/python/test_vision_adapter_legacy_detection.py`、`tests/fixtures/vision-models/legacy-yolov5-golden.json`（测试/小 golden fixture）；不修改生产代码
  - **Out:** 不改 `detect.py`/models/输出形状；本任务不是新行为，不伪造 RED。
  - **Verify:** `PYTHON=<固定 venv python> npm run test:python -- tests/unit/python/test_vision_adapter_legacy_detection.py tests/unit/python/test_vision_worker_ops.py -q` 在旧实现上即退出 0；保存固定输入的 scores/classes/xyxy/count/排序数值 golden 为后续行为保持基准。

- [x] 3.8 抽出 detect.yolov5_raw@1 legacy adapter 并让旧 detection 走兼容薄包装
  - **Scope:** 新增 `runtime/vision/worker/model_adapters/detection.py`；修改 `runtime/vision/worker/model_adapters/__init__.py`、`runtime/vision/worker/model_adapters/registry.py`、`runtime/vision/worker/model_adapters/common.py`、`runtime/vision/worker/detect.py`
  - **Out:** 不改变旧 models.yml 字段或 vision_detect 输出，不新增 YOLO 版本支持，不把新旧任务信封混用，不动 ORT/安装器。
  - **Verify:** `PYTHON=<固定 venv python> npm run test:python -- tests/unit/python/test_vision_adapter_legacy_detection.py tests/unit/python/test_vision_worker_ops.py -q` 全绿，旧 golden scores/类别/xyxy/count/排序在浮点容差内完全保持，legacy config/model 无需迁移。

- [x] 3.9 [RED] 写 detect.yolo_anchor_free@1 输出布局、过滤与 NMS 数值边界测试
  - **Scope:** 新增 `tests/unit/python/test_vision_adapter_yolo_raw.py`（只写测试）
  - **Out:** 不改生产 adapter/registry/evidence；不预先宣称所有 YOLO 代/布局。
  - **Verify:** `PYTHON=<固定 venv python> npm run test:python -- tests/unit/python/test_vision_adapter_yolo_raw.py -q` 因 adapter 缺失而失败；覆盖合法/显式转置、无 objectness、非 640 反变换、属性数不匹配/歧义拒绝、阈值/class-aware NMS/maxDetections/counters、非 detect 元数据拒绝。

- [x] 3.10 实现 detect.yolo_anchor_free@1 并用官方 YOLO raw 导出实模验收
  - **Scope:** 修改 `runtime/vision/worker/model_adapters/detection.py`、`runtime/vision/worker/model_adapters/registry.py`、`runtime/vision/worker/model_adapters/common.py`、`runtime/vision/model-evidence.json`、`docs/vision-models.md`
  - **Out:** 不按文件名猜版本或转置，不宣告所有 YOLO/布局，不把 pose/seg/OBB 猜成框，不仓库存权重。
  - **Verify:** `PYTHON=<固定 venv python> npm run test:python -- tests/unit/python/test_vision_adapter_yolo_raw.py -q` 全绿；按记录来源/哈希对至少一个官方 YOLOv8/11/12/26 raw 导出在固定 CPU 实模，候选参考/容差与实际偏差写 verified 证据。

- [x] 3.11 [RED] 写 detect.yolo_end2end@1 已选框语义、不重复 NMS 与边界测试
  - **Scope:** 新增 `tests/unit/python/test_vision_adapter_yolo_e2e.py`（只写测试）
  - **Out:** 不改生产 adapter/registry/evidence；不把端到端输出当 raw 属性。
  - **Verify:** `PYTHON=<固定 venv python> npm run test:python -- tests/unit/python/test_vision_adapter_yolo_e2e.py -q` 因 adapter 缺失而失败；覆盖空行、阈值、非法类别、排序/限额、候选计数、`nmsApplied=false` 且不改变框的重复 NMS、畸形输出拒绝。

- [x] 3.12 实现 detect.yolo_end2end@1 并用官方端到端检测导出实模验收
  - **Scope:** 修改 `runtime/vision/worker/model_adapters/detection.py`、`runtime/vision/worker/model_adapters/registry.py`、`runtime/vision/worker/model_adapters/common.py`、`runtime/vision/model-evidence.json`、`docs/vision-models.md`
  - **Out:** 不重复运行会改变结果的 NMS，不把六列/已选框当 raw，不宣称未实测导出，不仓库存权重。
  - **Verify:** `PYTHON=<固定 venv python> npm run test:python -- tests/unit/python/test_vision_adapter_yolo_e2e.py -q` 全绿；对至少一个公开官方 NMS-free/等价 e2e ONNX 在固定 CPU 实模输出与参考容差匹配并记录 `nmsApplied=false` 证据。

- [x] 3.13 [RED] 写稳定非 YOLO 合同 detect.boxes_postprocessed@1 的合法/畸形框列表测试
  - **Scope:** 新增 `tests/unit/python/test_vision_adapter_non_yolo.py`（只写测试）
  - **Out:** 不改生产 adapter/registry/evidence；不用任意 detector 名字代替明确输出合同，不把 YuNet 专属头硬套。
  - **Verify:** `PYTHON=<固定 venv python> npm run test:python -- tests/unit/python/test_vision_adapter_non_yolo.py -q` 因 adapter id 未注册而失败；覆盖 official contract 的阈值、合法/越界坐标、分数边界、NMS 是否需执行由声明明确、零结果、畸形/非 detect 输出拒绝。

- [x] 3.14 实现 detect.boxes_postprocessed@1 并用至少一个官方非 YOLO 检测器实模验收
  - **Scope:** 新增 `runtime/vision/worker/model_adapters/non_yolo_detection.py`；修改 `runtime/vision/worker/model_adapters/__init__.py`、`runtime/vision/worker/model_adapters/registry.py`、`runtime/vision/worker/model_adapters/common.py`、`runtime/vision/model-evidence.json`、`docs/vision-models.md`
  - **Out:** 不把 YuNet face 专属解码冒充通用，不通过“任意 detector”宣称，不以假框/合成 tensor 代替真模，不仓库存权重。
  - **Verify:** `PYTHON=<固定 venv python> npm run test:python -- tests/unit/python/test_vision_adapter_non_yolo.py -q` 全绿；公开官方非 YOLO 权重固定 OpenCV CPU 实际框/分数与独立参考在声明容差内，证据明确模型/导出/输出合同并标 verified。

- [x] 3.15 [RED] 写 semantic_segmentation.argmax@1 的 logits→mask/摘要/产物测试
  - **Scope:** 新增 `tests/unit/python/test_vision_adapter_segmentation.py`（只写测试）
  - **Out:** 不改生产 adapter/registry/evidence；不把大 mask 塞 JSON，不提前声称实例分割支持。
  - **Verify:** `PYTHON=<固定 venv python> npm run test:python -- tests/unit/python/test_vision_adapter_segmentation.py -q` 因 adapter 缺失而失败；覆盖 shape/背景/类别/palette、上采样、类别面积/bbox、mask 产物仅允许目录/哈希一致、非法 shape/NaN、回执不内联整图。

- [x] 3.16 实现 semantic_segmentation.argmax@1 并用官方语义分割模型实模验收
  - **Scope:** 新增 `runtime/vision/worker/model_adapters/segmentation.py`；修改 `runtime/vision/worker/model_adapters/__init__.py`、`runtime/vision/worker/model_adapters/registry.py`、`runtime/vision/worker/model_adapters/common.py`、`runtime/vision/model-evidence.json`、`docs/vision-models.md`
  - **Out:** 不在 JSON 返回整张 mask，不把分割当检测，不宣称未验证实例分割/其它后处理，不降低 mask 契约或仓库存权重。
  - **Verify:** `PYTHON=<固定 venv python> npm run test:python -- tests/unit/python/test_vision_adapter_segmentation.py -q` 全绿；至少一个公开官方语义分割 ONNX 固定 CPU 的类别/mask 产物与独立参考在容差内，面积/bbox/palette/hash 与证据齐全并标 verified。

- [x] 3.17 [RED] 写 face.yunet_landmarks@1 多 stride 头、框/五点坐标与空结果测试
  - **Scope:** 新增 `tests/unit/python/test_vision_adapter_face_keypoints.py`（只写测试）
  - **Out:** 不改生产 adapter/registry/evidence；不把 5 点当完整姿态或声称人脸识别/对齐已验证。
  - **Verify:** `PYTHON=<固定 venv python> npm run test:python -- tests/unit/python/test_vision_adapter_face_keypoints.py -q` 因 adapter 缺失而失败；覆盖多 stride 解码、置信度阈值、框/5 landmarks 反变换与坐标系说明、阈值后空结果、非法 shape/NaN/畸形头拒绝。

- [x] 3.18 实现 face.yunet_landmarks@1 并用官方 YuNet 权重实模验收
  - **Scope:** 新增 `runtime/vision/worker/model_adapters/face.py`；修改 `runtime/vision/worker/model_adapters/__init__.py`、`runtime/vision/worker/model_adapters/registry.py`、`runtime/vision/worker/model_adapters/common.py`、`runtime/vision/model-evidence.json`、`docs/vision-models.md`
  - **Out:** 不虚称姿态/人脸识别/对齐，不把未验关键点模型列支持，不以脸检测框代替关键点，不仓库存权重。
  - **Verify:** `PYTHON=<固定 venv python> npm run test:python -- tests/unit/python/test_vision_adapter_face_keypoints.py -q` 全绿；按记录公开官方权重/哈希在固定 CPU 实模框与 landmarks 对独立参考在容差内，坐标系/置信度/阈值与 verified 证据齐全。

- [x] 3.19 [RED] 写宿主 `vision_infer` 参数/分发/只读、旧 detection 兼容与无建模前置的独立边界测试
  - **Scope:** 修改 `tests/unit/js/vision-dispatch.test.ts`；新增 `tests/integration/js/vision-infer.test.ts`（只写测试）
  - **Out:** 不改生产 args/dispatch/manager/service/protocol；不放宽旧 vision_detect 契约。
  - **Verify:** `npm run test:unit -- tests/unit/js/vision-dispatch.test.ts` 与新增集成测试因 `vision_infer` 仍为占位而失败；断言 host-local/read-only、无 Blender 可调用、仅声明任务结果、DNN off/switching 错误优先级、非法参数确定性码、旧 detection 原 schema 保留。同时显式覆盖 `vision` 的 `Vision inference stays independent of modeling orchestration`（design §9）：在尚无建模重构、预设、任务账本或新 Invoker 的当前工作树，经既有 Gateway vision dispatch／`blender_op` 调旧 detect 与 `vision_infer`；不取建模资源锁、不创建建模任务、不导入建模内核，调用 args 只含公开声明字段，成功/错误信封不要求或夹带 runner／adapter handle、RuntimeResolution 对象、loaded handle 或 Blender 引用；合流后若存在外部统一包装，这些断言仍须通过，`vision_detect` 未被删除、改名或禁用。

- [x] 3.20 实现宿主 `vision_infer` 接入：参数/路由/response 校验、真实 execution/verification 透传与独立边界
  - **Scope:** 修改 `runtime/vision/args.ts`、`runtime/vision/dispatch.ts`、`runtime/vision/manager.ts`、`runtime/vision/service.ts`、`runtime/vision/protocol.ts`；不改生成文件而由脚本生成
  - **Out:** 不让请求传模型/plugin 路径或任意 provider 库，不改变旧 detect 返回，不把失败包成空成功，不绕过统一 worker admission/timeout/权限；不把建模预设／任务账本／新 Invoker 设为调用前提，不让 runner、adapter registry、RuntimeResolution 或 loaded handle 成为公开参数/结果依赖，不退役或改名旧 `vision_detect`。
  - **Verify:** `npm run test:unit -- tests/unit/js/vision-dispatch.test.ts tests/contract/vision-protocol.test.ts` 与 `npm run test:integration -- tests/integration/js/vision-infer.test.ts`（按脚本实际参数）全绿；`npm run typecheck` 通过；host 只透传校验收窄字段，receipt/error 与 design §3/§4 一致；3.19 中无建模前置/不取建模锁或任务、公开 args 与成功/错误信封不泄漏内部 handle、旧 `vision_detect` 保留的边界断言全部转绿，建模重构不是实现或测试前置。

- [x] 3.21 完成通用模型使用、首批任务结果示例、兼容矩阵与限制的中英双语文档
  - **Scope:** `docs/vision-models.md`、`docs/vision-custom-backend.md`、`CHANGELOG.md`
  - **Out:** 不列未实模任务/格式为支持，不写任意 ONNX/所有 YOLO/任意任务零适配，不把 embedding 超限写成截断向量，不泄露私有路径/权重。
  - **Verify:** 人工逐条对照 `runtime/vision/model-evidence.json`、3.3–3.18 tests 与 adapter schemas：每个已文档化“verified”有对应证据，示例 manifest/result/error code 过校验，embedding inline/artifact/error 三种规则及 v1 元素/字节硬上限准确，classification top-k 缺省 5、上限 50 与文献一致，manifest 资源上限示例可校验，中英语义与链接一致。

## 4. 模型缓存热失效、执行配置/解析、selftest 与 probe

- [x] 4.1 [RED] 写真实文件变更下 manifest/引用资产缓存失效、在途隔离与无 stale 回退测试
  - **Scope:** 新增 `tests/unit/python/test_vision_manifest_cache.py`（只写测试）
  - **Out:** 不改生产 cache/infer/detect/runner；不靠重启 worker 或只测试 fake cache 方法。
  - **Verify:** `PYTHON=<固定 venv python> npm run test:python -- tests/unit/python/test_vision_manifest_cache.py -q` 因下一请求未重读/仍用旧描述而失败；用临时合法 manifest/labels/模型小文件和实际 worker infer/legacy detect路径覆盖：只改 manifest 或 labels 后下一个 infer/detect 用新描述且无 worker 重启、同内容重写不误失效、manifest 删除/改坏下一次明确失败而非旧缓存成功、在途请求拿旧 handle 完成并归零后释放。

- [x] 4.2 实现按 runtime+manifest/资产指纹的共享模型缓存刷新、引用计数与热失效
  - **Scope:** 新增 `runtime/vision/worker/inference/cache.py`；修改 `runtime/vision/worker/inference/base.py`、`runtime/vision/worker/inference/opencv.py`、`runtime/vision/worker/inference/onnxruntime.py`、`runtime/vision/worker/infer.py`、`runtime/vision/worker/detect.py`
  - **Out:** 不重启 worker、不把缓存授权给未校验 manifest、不 catch 加载/校验失败回退旧 handle，不改变 legacy 数值语义，不缓存不可信文件内容到允许目录之外。
  - **Verify:** `PYTHON=<固定 venv python> npm run test:python -- tests/unit/python/test_vision_manifest_cache.py tests/unit/python/test_vision_worker_infer.py tests/unit/python/test_vision_worker_ops.py -q` 全绿；新请求指纹先刷新，旧 handle 引用归零关闭，后续同指纹仍命中新缓存。

- [x] 4.3 [RED] 写新 runtime/executionProfile/旧 snapshot 兼容的结构校验与序列化测试
  - **Scope:** `tests/unit/js/vision-runtime-config.test.ts`、`tests/unit/js/dnn-config.test.ts`
  - **Out:** 只改测试，不改 schema/runtime-config/plugin；不要求真实安装环境。
  - **Verify:** `npm run test:unit -- tests/unit/js/vision-runtime-config.test.ts tests/unit/js/dnn-config.test.ts` 因新字段被拒绝/缺失而失败；覆盖三 kind 正例，`ort-plugin` 必填已存在普通文件的绝对 `libraryPath`，缺库/相对路径/目录/设备/坏链或非普通 symlink 目标被拒，指向有效普通文件的 symlink 经 `realpath` 接受，旧 `module` 或其他未知字段按 `dnn_config_invalid` 拒绝且 active 不变；路径/长度/数值/嵌套/选项最多32键、空/默认旧 snapshot、runtime 枚举均覆盖。

- [x] 4.4 实现 DNN schema/runtime snapshot 的 `runtime` 与版本化 `executionProfile` 判别联合校验
  - **Scope:** `runtime/vision/runtime-config.ts`、`src/features/dnn/config.ts`、`src/plugin.ts`
  - **Out:** 不在本任务实现安装或 UI，不执行 profile 字符串，不导入插件 Python 模块或猜测私有库入口，不接受任意包/URL/相对库路径，不把未知 provider 名称按托管白名单拒绝，不改旧字段默认；`src/plugin.ts` 只做 DNN schema 接线的必要增量，不借机重组通用启动／注册逻辑，与建模重构重叠时按跨 change 写锁串行合流。
  - **Verify:** `npm run test:unit -- tests/unit/js/vision-runtime-config.test.ts tests/unit/js/dnn-config.test.ts` 全绿；旧 snapshot 缺键默认 null/空语义，非法 profile 为 `dnn_config_invalid` 且 active 不变；新增切换字段进入 snapshot/revision 集合。

- [x] 4.5 [RED] 写来源优先级、receipt provider 规则与状态投影测试
  - **Scope:** 新增 `tests/unit/python/test_vision_runtime_resolution.py`、`tests/unit/js/vision-runtime-status.test.ts`（只写测试）
  - **Out:** 不改生产 resolver/manager/status；不访问真实 GPU 或用户 venv。
  - **Verify:** `PYTHON=<固定 venv python> npm run test:python -- tests/unit/python/test_vision_runtime_resolution.py -q` 与 `npm run test:unit -- tests/unit/js/vision-runtime-status.test.ts` 因新投影/来源缺失而失败；覆盖 custom 优先、默认 OpenCV CPU、托管 runtime 仅 ready、ORT/plugin/OpenCV profile、未知 provider 原样、未执行不虚报；成功信封的 `execution` 恰有且仅有 `backend,engine,target,device,provider,dtype` 六键，OpenCV provider=null，ORT 为成功执行的非空实际 provider/engine/target/device。

- [x] 4.6 实现统一执行来源解析、真实 provider/device 状态与 manager/Agent 回执投影
  - **Scope:** 新增 `runtime/vision/worker/runtime_resolution.py`；修改 `runtime/vision/worker/inference/select.py`、`runtime/vision/worker/main.py`、`runtime/vision/manager.ts`、`runtime/vision/dispatch.ts`、`runtime/vision/service.ts`
  - **Out:** 不把配置目标/provider advertised 当实际使用，不自动 import/安装托管外环境，不自动回退显式 GPU，不改旧自备 venv/legacy 默认语义。
  - **Verify:** `PYTHON=<固定 venv python> npm run test:python -- tests/unit/python/test_vision_runtime_resolution.py -q` 与 `npm run test:unit -- tests/unit/js/vision-runtime-status.test.ts tests/unit/js/vision-dnn-hot-apply.test.ts` 全绿；解析优先级、真实 provider/device receipt 按固定六键投影（无第七键、成功字段不省略、不用空字符串冒充）与现有热切换/回滚用例通过。

- [x] 4.7 [RED] 写 `vision_selftest` 使用统一 catalog/runtime、实际 provider/范围与不加载模型测试
  - **Scope:** 新增 `tests/unit/python/test_vision_worker_selftest.py`（只写测试）
  - **Out:** 不改生产 selftest/dispatch/manager；不以真实权重、session 或 GPU 作为单测依赖。
  - **Verify:** `PYTHON=<固定 venv python> npm run test:python -- tests/unit/python/test_vision_worker_selftest.py -q` 因旧实现只认 `hasModels`/legacy catalog 或不报告通用 runtime 而失败；覆盖有效 manifest 与 legacy 均识别、无模型/off skipped、仅 OpenCV CPU provider=null target/device.used、ORT 解析的实际非空 provider、显式 GPU/runtime 不可用 fail 不回退、verification.scope=selftest、没有模型 forward/session/GPU 分配。

- [x] 4.8 实现 `vision_selftest` 统一接入：统一 catalog/校验与 RuntimeResolution 并保留非 DNN 检查
  - **Scope:** 修改 `runtime/vision/worker/selftest.py`、`runtime/vision/worker/main.py`、`runtime/vision/worker/runtime_resolution.py`、`runtime/vision/manager.ts`
  - **Out:** 不加载用户模型、不建推理 session/分配 GPU、不把 selfcheck 当模型精度 verified、不改变无 DNN/未启用时 synthetic/其它 checks；不静默回退错误 runtime。
  - **Verify:** `PYTHON=<固定 venv python> npm run test:python -- tests/unit/python/test_vision_worker_selftest.py tests/unit/python/test_vision_worker_ops.py -q` 全绿；`vision_selftest` 输出真实 backend/target/device provider 规则和 `verification.scope=selftest`。

- [x] 4.9 [RED] 写非变更式 `dnn.probe` 的通用 manifest/格式/adapter/profile 诊断与无副作用测试
  - **Scope:** 修改 `tests/unit/python/test_vision_worker_main.py`、`tests/unit/js/dnn-probe.test.ts`；新增 `tests/unit/python/test_vision_model_probe.py`（只写测试）
  - **Out:** 不改生产 probe/host projection；不在测试或后续 probe 中加载模型/创建 session/注册 EP/分配 GPU。
  - **Verify:** `PYTHON=<固定 venv python> npm run test:python -- tests/unit/python/test_vision_model_probe.py tests/unit/python/test_vision_worker_main.py -q` 与 `npm run test:unit -- tests/unit/js/dnn-probe.test.ts` 因诊断缺失而失败；覆盖缺 ORT/未 ready fail、空模型 warn、畸形 manifest/未知 adapter/缺文件/labels 精确 details、profile 字段校验但不注册/不实例化、前后 runtime.json/revision/worker pid/模型目录内容/设备状态不变。

- [x] 4.10 实现只读通用 probe 的模型/格式/adapter/runtime/profile 诊断与宿主投影
  - **Scope:** 新增 `runtime/vision/probe-model.ts`；修改 `runtime/vision/worker/probe.py`、`runtime/vision/worker/runtime_resolution.py`、`runtime/vision/manager.ts`、`src/features/dnn/probe.ts`
  - **Out:** 不写快照、不改变 revision/Gateway/worker pid、不联网/安装/下载、不加载模型/创建 session/注册 plugin/分配 GPU，不把 warn 当 fail 或候选当 verified。
  - **Verify:** `PYTHON=<固定 venv python> npm run test:python -- tests/unit/python/test_vision_model_probe.py tests/unit/python/test_vision_worker_main.py tests/unit/python/test_vision_worker_selftest.py -q` 与 `npm run test:unit -- tests/unit/js/dnn-probe.test.ts tests/unit/js/vision-dnn-hot-apply.test.ts` 全绿；无副作用断言通过。

- [x] 4.11 更新配置参考与高级自备 runtime/profile 使用文档
  - **Scope:** `docs/配置参考.md`、`docs/vision-custom-backend.md`、`docs/操作教程.md`、`CHANGELOG.md`
  - **Out:** 不把高级示例写成托管承诺，不包含真实凭据/用户私有路径，不写未经核实的 provider 保证或缺失字段。
  - **Verify:** 逐项对照 4.4 schema/4.10 错误码：字段名、默认 null、三 kind、16 KiB/32键/数值长度/selector/脱敏/错误码一致；合法/非法 profile 示例用配置测试或校验器检查；人工确认中英文说明与 CPU/ORT provider=null/non-null 规则不误导。
  - **重开 Scope（CUDA 实测缺陷后的文档）：** 更新 `docs/vision-custom-backend.md` 与 `CHANGELOG.md` 中自备 ORT GPU/runner 说明：明确 pip 安装的 CUDA/cuDNN 库必须由 worker 在产品路径内以只读方式准备/预加载，无需用户修改系统 PATH 或激活 venv；`availableProviders` 列出名字不代表 GPU 已验证；说明 `disable_fallback` 等 ORT Python 能力限制、结构化 `dnn_device_unavailable` 的原因诊断，以及显式 GPU 不执行 CPU 回退前向而 `device=auto` 才可报告 reason 后使用 CPU。不得把运行时安装/驱动安装说成插件行为，不夸大所有自备环境可用。
  - **重开 Verify：** 对照 2.10 最终实现/测试与 7.4 的脱敏实测证据逐项核对文档中的 provider 名称、预加载范围、错误码/原因字段与回退边界；确认没有把 `provider` 列表当真实执行或把托管 CUDA 写成已验收，Markdown 链接与中英关键边界一致。

## 5. 托管 runtime 目录、真实验证、事务安装与生命周期

- [x] 5.1 [RED] 写托管 runtime 目录、自包含 OpenCV 5.1.0.95/NumPy/ORT 的锁定 wheel/哈希/许可/平台与候选状态纯数据测试
  - **Scope:** `tests/unit/js/vision-runtime-catalog.test.ts`（只写测试；在同一测试文件补自包含依赖/平台交集断言）
  - **Out:** 不改生产 catalog/package，不下载 wheel/运行 pip，不把 DirectML 标已验证；不改默认基础 `runtime/vision/requirements.lock` 或 `runtime/vision/installer.ts` 的 OpenCV 5.0.0.93 pin，不把托管 5.1.0.95 当成默认 OpenCV DNN 后端。
  - **Verify:** `npm run test:unit -- tests/unit/js/vision-runtime-catalog.test.ts` 在旧目录/旧 lock 上因缺少托管 OpenCV 约束而非零失败；覆盖 target 集合与平台资格（CPU：Windows x64/ARM64、Linux x64/aarch64、macOS 15+ arm64，不列 macOS x64；CUDA 仅 Windows/Linux x64；DirectML 仅 Windows x64 AMD 候选）、版本/extras/provider/许可/大小字段、未知平台拒绝、哈希/摘要完整、非目标 ROCm/MIGraphX/OpenVINO/TensorRT/QNN/Apple GPU 不入托管。新增断言：四份 lock 均把 `opencv-python-headless==5.1.0.95` 与目标 ORT 包列为必需顶层/direct 锁定包（不再要求整个 lock 只有一个 direct），OpenCV wheel 的文件名/大小/SHA-256/官方 URL/Apache-2.0 许可来源匹配 PyPI 5.1.0.95；CPU lock 至少含 `opencv_python_headless-5.1.0.95-cp37-abi3-win_arm64.whl`（15,631,616 bytes，SHA-256 `a508c7c30815ccb5990d15427daf1397e33c850d8aab6efc3a5eaff035bebc80`），且 `win32-arm64` 的 ORT 1.30.0 `win_arm64` wheel 同时存在；所有必需包对 lock 声明的每个平台都有匹配 wheel，macOS arm64 的 OpenCV 仅接受 `macosx_15_0_arm64` 并断言 catalog prerequisites/资格说明 macOS 15+；lock 不含 `opencv-python-headless==5.0.0.93`，缺 OpenCV、旧 pin、错哈希/平台或额外未声明 direct 包被 validator/测试拒绝；`estimatedCompressedBytes` 等于加入 OpenCV 后重算的 wheel 大小合计；独立断言基础 `runtime/vision/requirements.lock` 仍是 5.0.0.93。

- [x] 5.2 实现自包含托管 runtime 目录与四类锁定清单：OpenCV 5.1.0.95 + 目标 ORT 栈 + NumPy 的官方 wheels/哈希/许可
  - **Scope:** `runtime/vision/runtime-catalog.ts`、`runtime/vision/runtime-locks/cpu.json`、`runtime/vision/runtime-locks/cuda-windows-x64.json`、`runtime/vision/runtime-locks/cuda-linux-x86_64.json`、`runtime/vision/runtime-locks/directml-windows-x64.json`；修改 `package.json`（仅资产/元数据必要同步）
  - **Out:** 不内嵌/缓存/下载 wheel、DLL、驱动、权重；不列非托管目标、不把 DirectML 候选写 verified、不放宽固定官方源/哈希；不修改 `runtime/vision/requirements.lock`、`runtime/vision/installer.ts` 的基础 OpenCV 5.0.0.93 pin，不改 ORT 版本/extras/目标范围；OpenCV 必须是真正锁定并安装的必需顶层包，不能只写说明或仅列为传递依赖。
  - **Verify:** `npm run test:unit -- tests/unit/js/vision-runtime-catalog.test.ts` 全绿；四份 lock 均固定 `opencv-python-headless==5.1.0.95` 与各自目标 ORT（`onnxruntime==1.30.0`／`onnxruntime-gpu[cuda,cudnn]==1.30.0`／`onnxruntime-directml==1.24.4`），有精确 NumPy（当前 2.4.6，同时满足 ORT 与 OpenCV `numpy>=2`）及全部传递依赖；OpenCV 的官方 PyPI 文件 URL/大小/SHA-256/Apache-2.0 许可链接真实且覆盖每个目标平台，CPU lock 含 `win_arm64`（以及 x64/Linux/macOS 15 arm64）wheel，CUDA/DirectML 各含 win_amd64 或 Linux wheel；`validateRuntimeLock` 从“恰好一个 direct”改为接受并强制校验目录声明的全部必需顶层包（目标 ORT + OpenCV），仍拒绝缺包/错版本/额外 direct/不匹配平台；`estimatedCompressedBytes` 按新包集重算，catalog prerequisites/support 范围写明自包含 `cv2/numpy/ORT` 与 macOS 15+ 下限；`npm pack --dry-run` 显示目录/lock 被列入且无 `.whl`/DLL/权重；`git diff -- runtime/vision/requirements.lock runtime/vision/installer.ts` 无本任务对基础 pin 的改动。

- [x] 5.3 [RED] 写运行时第三方通知、OpenCV Apache-2.0/ORT MIT/NVIDIA 许可区分与发布资产不含二进制/权重回归测试
  - **Scope:** `tests/unit/js/vision-runtime-notices.test.ts`（只写测试）
  - **Out:** 不改生产通知/打包校验，不安装 runtime，不输出法律结论；不把 OpenCV 5.1.0.95 并入 ORT MIT 或误列为 proprietary。
  - **Verify:** `npm run test:unit -- tests/unit/js/vision-runtime-notices.test.ts` 因旧通知缺托管 OpenCV 声明/版本而失败；断言四个 target 的生成通知逐项列出 `opencv-python-headless==5.1.0.95`、`Apache-2.0`、官方许可链接/来源/版本，且 OpenCV 不是 proprietary；CPU/CUDA/DirectML 的说明区分 ORT 本体 MIT、OpenCV Apache-2.0 与 NVIDIA/DirectML 等专有条款，不把整个托管 venv 写成 MIT；cuDNN 空 SPDX 不编造，通知审计含人工复核标记；删除/篡改 OpenCV 版本或许可链接时 audit 失败；npm/扩展资产出现 `.whl`/DLL/驱动/`.onnx`/`.tflite`/`.pb` 等时检查失败。

- [x] 5.4 实现可审计第三方运行时通知（含 OpenCV 5.1.0.95 Apache-2.0）与发布资产防回归检查
  - **Scope:** `runtime/vision/runtime-notices.ts`、`runtime/vision/assets/THIRD_PARTY_RUNTIME_NOTICES.md`；修改 `package.json`（仅必要同步）
  - **Out:** 不把整套 NVIDIA 栈写成 MIT，不把 OpenCV 写成 ORT MIT 的一部分或虚构许可/接受条款，不缓存或镜像 wheel、不做最终法律保证、不把驱动/权重入包；不修改 runtime installer/lock 版本语义。
  - **Verify:** `npm run test:unit -- tests/unit/js/vision-runtime-notices.test.ts` 与 `npm pack --dry-run` 退出 0；四个 target 的通知均单列 `opencv-python-headless==5.1.0.95`（顶层必需依赖）Apache-2.0/官方许可链接/来源，CPU 说明自包含 cv2/NumPy/ORT 且无 GPU 驱动/专有库，CUDA/DirectML 也同时列 OpenCV 与各自 ORT/专有组件；通知含各 target 精确 extras/解析版本/官方源/许可链接及专有组件单列，体积与更新后的 lock 一致；包内仅代码/JSON/文档/通知，无 runtime 二进制/权重，人工复核标记保留。

- [x] 5.5 [RED] 写受控小 ONNX 生成器、strict session、预期 provider 与 cv2/numpy/ORT 自包含版本失败判定测试
  - **Scope:** `tests/unit/js/vision-runtime-verify.test.ts`、`tests/unit/python/test_vision_runtime_smoke.py`（只写测试）
  - **Out:** 不改生产 verifier/smoke，不把真实权重/模型提交到仓库，不以列表出现或 CPU session 冒充目标 GPU；不修改默认基础/自备 venv；真实执行只在已有或 `temp/test-artifacts/` 下一次性隔离验证环境只读进行。
  - **Verify:** `npm run test:unit -- tests/unit/js/vision-runtime-verify.test.ts` 与 `PYTHON=<隔离 ORT 1.30.0 + opencv-python-headless==5.1.0.95 + 锁定 NumPy 的验证 venv python> npm run test:python -- tests/unit/python/test_vision_runtime_smoke.py -q` 在当前实现上因 verifier/smoke 不校验自包含 OpenCV/NumPy 而失败；JS fake 覆盖缺原生库、仅 advertised、预期 CUDA/DML 得 CPU/失败、CUDA/DML 实际 provider、有限输出与范围判定，并覆盖 smoke 结果缺 `opencvVersion`/`numpyVersion`/`ortVersion`、OpenCV 不是 5.1.0.95、NumPy/ORT 版本不符、cv2 导入或基本预处理失败时返回 `vision_runtime_verify_failed` 且绝不 verified；Python 断言运行期在临时目录生成合法小 ONNX、有限输出、不读取仓库权重，并断言 `run_smoke` 实际 import cv2 与 numpy、报告/校验锁定版本、用真实 cv2/NumPy 完成一次基本图像操作；真实成功分支只在该隔离 pinned 环境跑，缺 cv2/旧版/非有限等用注入 fake 断言失败。隔离 venv 可建在 `temp/test-artifacts/`（不入库、不当作托管安装器验收）。
  - **重开 Scope（verify a7，P1 DirectML 版本判定）：** 仅补强上述两个测试文件，不改生产 verifier/smoke。新增 RED 必须走目标语义而非再注入假的期望：以真实固定 cv2 5.1.0.95/NumPy 加版本为 `1.24.4` 的 fake ORT，调用 `directml` 的版本校验及成功的 fake DML session，断言不被当作 ORT 1.30.0 误拒；同时断言 `cpu`/`cuda` 只接受 1.30.0、`directml` 只接受 1.24.4，两个方向的错版均拒绝。覆盖真实 `ort.__version__` 读取路径、可选 `versions` 注入路径、Python CLI 的 `--target`，以及 JS 期望版本→smoke 参数/诊断透传；不得通过把共享期望改成 1.24.4 或继续让 DirectML fake 报 1.30.0 取得绿色。
  - **重开 Verify：** 先在当前实现上证实新增用例失败，并保留可复核的失败原因（DirectML 实际 1.24.4 对全局期望 1.30.0 的 `ort_version_mismatch`）；5.6 修复后与 CPU 原 smoke/拒绝用例一起全绿。断言期望版本来源仍是目标 catalog/lock（JS）或与 catalog/lock 锁定的 Python 默认映射，且注入的 `versions` 必须匹配本次 target，不能绕过目标期望。CPU 隔离 pinned venv 的真实 smoke 回归仍须通过；DirectML 的 fake 成功只是 contract 测试，不等于 AMD 实机验收。

- [x] 5.6 实现托管目标真实验证器与运行时生成小 ONNX 的 strict + 自包含 OpenCV 5.1.0.95/NumPy smoke
  - **Scope:** `runtime/vision/runtime-verify.ts`、`runtime/vision/worker/runtime_smoke.py`
  - **Out:** 不随包带 `.onnx`/权重、不联网下载模型、不把 pip/import/provider 列表/目录存在/仅 ORT smoke 成功当 verified；不在失败时切 CPU/其它目标、不把 NVIDIA 上 DirectML 当 AMD 证据；不修改基础 OpenCV venv/自备 venv，不把托管 cv2 5.1.0.95 用作 OpenCV DNN 后端证据。
  - **Verify:** `npm run test:unit -- tests/unit/js/vision-runtime-verify.test.ts` 与 `PYTHON=<隔离 pinned 验证 venv> npm run test:python -- tests/unit/python/test_vision_runtime_smoke.py -q` 全绿；本机在 `temp/test-artifacts/` 的一次性隔离环境（`onnxruntime==1.30.0`、`opencv-python-headless==5.1.0.95`、lock 中精确 NumPy，当前 2.4.6）用真实 cv2/NumPy 完成基本图像预处理且用生成器完成真实小模型 CPU forward（有限输出）；结果记录实际发行版本 `opencvVersion`（5.1.0.95，另可记 `cv2.__version__`=5.1.0）、`numpyVersion`、`ortVersion`、实际 provider、模型 SHA/字节数、有限输出与 `verificationScope=runtime-smoke`；JS verifier 对三版本缺失或与 lock/预期不符、cv2 导入/基本预处理失败一律 `vision_runtime_verify_failed`，CUDA/DML fake 判定保留；`npm pack --dry-run` 无模型/二进制权重；成功范围仅证明该目标 venv 的依赖+smoke 就绪，不替代 5.14 真实模型兼容性或 7.x 实机验收。
  - **重开 Scope（verify a7，P1 修复）：** 修改 `runtime/vision/worker/runtime_smoke.py` 的目标版本判定及必要的 `runtime/vision/runtime-verify.ts` 期望版本透传；回归测试先由 5.5 的 RED 锁定。移除对 CPU/CUDA/DirectML 一律使用全局 `EXPECTED_ORT_VERSION='1.30.0'` 的假设；OpenCV 5.1.0.95 与 lock NumPy 的校验保持严格，不能放宽版本检查求绿。
  - **重开 Verify：** CPU/CUDA 期望 ORT 为 1.30.0，DirectML 期望为托管目录/lock 的 onnxruntime-directml 1.24.4；实际解释器为 1.24.4 时必须通过版本闸并继续要求 `DmlExecutionProvider` 与有限输出，实际 1.30.0 必须拒绝；CPU/CUDA 相反方向同理。JS verifier 的顶层/嵌入 verification 三版本仍与 catalog/lock/plan 一致，只有目标 provider、版本、有限输出全部通过才可成功，失败不发布 ready。复跑 5.5 新增用例、`vision-runtime-verify.test.ts`、`vision-runtime-installer-*` 与隔离 pinned CPU 真 smoke；DirectML 真实验收仍留 7.5 未勾，不能用 fake 代签。

- [x] 5.7 [RED] 写托管 runtime 状态模型、固定 target plan/确认令牌、自包含包集与 macOS 15+ 资格门测试
  - **Scope:** `tests/unit/js/vision-runtime-installer-plan.test.ts`（只写测试）
  - **Out:** 不改生产 state/installer，不实际 pip/联网；不要求本机 GPU；不改默认基础 OpenCV 安装计划/pin。
  - **Verify:** `npm run test:unit -- tests/unit/js/vision-runtime-installer-plan.test.ts` 因旧 plan/资格假定而非零失败；覆盖状态版本化、只接受 catalog target id、plan 从固定目录/lock/当前平台生成、确认令牌绑定 target/plan 摘要与有效期、未知 target/篡改 plan/任意包/URL/path/命令拒绝且无副作用、安装成功状态不自动写入活动配置；新增断言：每个成功 plan（cpu/cuda/directml 各受支持平台）包含目标 ORT 与 `opencv-python-headless==5.1.0.95` 两个必需顶层/direct 包及锁定 NumPy，所有 wheels 均官方 URL/哈希且匹配目标平台；`win32-arm64` CPU plan 同时含 ORT 与 OpenCV 的 `win_arm64` wheel，`win32-x64` 等同理；`darwin-arm64` 仅在注入/实际 macOS ≥15 时可得 plan，macOS 14 或更旧必须返回 `vision_runtime_unsupported`、不生成可安装 plan 或确认令牌；`estimatedCompressedBytes` 与 lock 重算一致；plan 不出现 5.0.0.93，缺 OpenCV/错版本的 lock 被拒。

- [x] 5.8 实现 runtime 状态/原子 verified 指针模型、固定 plan/确认令牌、自包含必需包集与 macOS 15+ 资格门校验
  - **Scope:** 新增/修改 `runtime/vision/runtime-state.ts`、`runtime/vision/runtime-installer.ts`（仅 plan/资格/必需包校验；事务安装沿用 5.10/5.12）
  - **Out:** 不执行包下载/安装或修改任何 venv，不提供 Agent RPC，不把候选/已装/验证中写 ready；不自动改 profile runtime；不接受任意包/旧 5.0.0.93 OpenCV 或缺少必需包的 lock；不把 macOS 14 及更旧当成可用托管目标，不改默认基础 OpenCV 5.0.0.93 installer pin。
  - **Verify:** `npm run test:unit -- tests/unit/js/vision-runtime-installer-plan.test.ts` 全绿；plan/确认/拒绝路径无文件系统或进程副作用，状态 schema/版本/锁设计供事务任务使用；每个可安装 plan 的 packages 含目标 ORT + `opencv-python-headless==5.1.0.95` 必需顶层包及锁定 NumPy、平台匹配的官方 wheels/hashes，`win32-arm64` 有 ORT 与 OpenCV 两者的 `win_arm64` wheel；`darwin-arm64` 资格可按测试注入的 macOS 版本判定并仅在 ≥15 通过，旧版明确 `vision_runtime_unsupported`；`estimatedCompressedBytes` 从所选包重算；缺 OpenCV/错 pin/哈希或额外未声明包的 lock 被 validator 拒绝。

- [x] 5.9 [RED] 写事务安装/取消/失败恢复/哈希/log 脱敏及持久化自包含实际版本的注入命令与文件系统测试
  - **Scope:** 修改 `tests/unit/js/vision-runtime-installer-transaction.test.ts`（只写测试）
  - **Out:** 不改生产 installer/state，不实际联网下载；fake verifier/命令不替代 5.6 真实 smoke；不把手工验证环境当托管安装器验收，不删除/放宽既有事务断言。
  - **Verify:** `npm run test:unit -- tests/unit/js/vision-runtime-installer-transaction.test.ts` 因新自包含版本持久化/校验行为缺失而失败；保留并覆盖现有 `install.lock` 共享锁并发复用/等待、版本化 staging、仅固定官方源按精确版本/哈希 `--only-binary=:all:`、失败/取消/中断杀子进程树且不发布 ready、哈希不符/缺 wheel 拒绝、旧 verified 不动、重试新 id、脱敏日志、成功仅原子发布 verified 指针且不自动改 active。新增断言：生成的 pip requirements/参数包含目标 ORT、`opencv-python-headless==5.1.0.95`、精确 NumPy（当前 2.4.6），各平台选用匹配 wheels（含 win_arm64 场景）；fake verifySuccess 携带实际 `opencvVersion='5.1.0.95'`、`numpyVersion`=lock 版本、`ortVersion`=目标版本，且顶层与 verification 一致；成功发布的 ready 指针/安装记录持久化实际三版本，指针 `packages` 含 ORT、opencv-python-headless、numpy 等固定包，lock digest 一致且 active 不变；fake success 缺 opencvVersion/numpyVersion、为空或版本与 plan/lock 不符时 fail closed（`vision_runtime_verify_failed`/invalid result），不写 verified/ready。

- [x] 5.10 实现托管 runtime 的事务安装、验证调用、取消/重试/失败恢复与原子发布，并持久化实际 OpenCV/NumPy/ORT 版本
  - **Scope:** 修改 `runtime/vision/runtime-installer.ts`、`runtime/vision/runtime-state.ts`（验证结果归一化、ready 指针/安装记录的新增实际版本字段；事务/取消/重试主体沿用已验证实现）
  - **Out:** 不接受任意包/URL/path，不源码构建/绕过 TLS，不写基础 OpenCV venv 或自备 `vision.venv`，不改系统/驱动/仓库，不清理被引用旧 verified；不在真实安装完成前标 ready；不只记录 ortVersion 而丢失实际 OpenCV/NumPy 版本，不把 plan 的固定版本冒充实际安装版本，不接受缺字段/版本不符的 verifier success。
  - **Verify:** `npm run test:unit -- tests/unit/js/vision-runtime-installer-transaction.test.ts tests/unit/js/vision-runtime-installer-plan.test.ts tests/unit/js/vision-runtime-installer-lifecycle.test.ts` 全绿（并跑 runtime-verify/status 相关测试确认新字段类型兼容）；注入 fake verifier 只有在预期 provider/有限输出且自包含版本成功后才发布 verified；normalized verification 与 `RuntimeVerifiedPointer`/安装记录包含并展示实际 `opencvVersion`、`numpyVersion`、`ortVersion`，与 plan.lock 固定版本核对一致，指针 `packages`/实际 freeze 含 `opencv-python-headless==5.1.0.95`、锁定 NumPy、目标 ORT；缺字段/版本不符 fail closed 为 `vision_runtime_verify_failed` 且不发布；失败/取消后旧指针/默认 CPU 仍可用、基础 5.0.0.93 OpenCV venv/自备目录未改，脱敏与旧事务断言通过。

- [x] 5.11 [RED] 写升级保留旧版、活动/在途拒绝卸载、非活动只删自身与自备永不受影响测试
  - **Scope:** 新增 `tests/unit/js/vision-runtime-installer-lifecycle.test.ts`（只写测试）
  - **Out:** 不改生产 lifecycle，不对真实用户 venv/驱动执行删除测试。
  - **Verify:** `npm run test:unit -- tests/unit/js/vision-runtime-installer-lifecycle.test.ts` 因卸载/保留路径缺失而失败；覆盖新版本失败/取消保留旧 verified、成功切换后旧 installationId 仍可审计/回退引用、活动或有引用在途 managed target 不可卸载、非活动 managed 卸载只删其版本目录与通知状态、默认 OpenCV/自备目录永不作为目标。

- [x] 5.12 实现托管 runtime 升级保留、引用安全卸载/清理与非破坏状态收尾
  - **Scope:** 修改 `runtime/vision/runtime-installer.ts`、`runtime/vision/runtime-state.ts`
  - **Out:** 不删除仍活动/有在途引用/已有 verified 的旧目录，不删除默认 OpenCV 或自备环境，不越共享根/目标目录，不静默回退或重装。
  - **Verify:** `npm run test:unit -- tests/unit/js/vision-runtime-installer-lifecycle.test.ts tests/unit/js/vision-runtime-installer-transaction.test.ts tests/unit/js/vision-runtime-installer-plan.test.ts` 全绿；失败/取消保留旧版、安全卸载仅作用指定非活动目录、状态与回执准确。

- [x] 5.13 编写托管运行时自包含 OpenCV 5.1.0.95/NumPy/ORT 的配置、许可、验证、恢复、卸载用户/维护文档及双语 GPU-DIY 模板
  - **Scope:** 新增 `docs/vision-runtimes.md`、`runtime/vision/assets/GPU-DIY.md`；修改 `docs/vision-custom-backend.md`、`docs/配置参考.md`、`CHANGELOG.md`；证据结论以 5.14 为准，最终共享文档合并归 6.9
  - **Out:** 不声称 DirectML AMD 已验收或任何平台绝对可用，不承诺所有模型/全图 GPU/性能，不把自备 EP 写成需托管审核，不包含令牌/私有路径；不保留旧边界“OpenCV 不在托管 lock／5.0.0.93 没有 win_arm64 所以不随附 cv2”；不把默认基础 OpenCV 5.0.0.93 的现有文档/证据改成 5.1，不把托管 5.1.0.95 写成默认 OpenCV DNN 后端、classic engine/TensorFlow importer 或 OpenCV 高级 profile，不把其他平台/硬件证据写成已验证。
  - **Verify:** 逐项对照修订后的 5.2 目录/5.6 验证/5.10–5.12 恢复/5.14 兼容性证据：每个 target 的包（有效 ORT、`opencv-python-headless==5.1.0.95`、锁定 NumPy）、版本/provider/平台/驱动/许可（ORT MIT、OpenCV Apache-2.0 单列）/体积（以重算 lock 为准）准确；明确托管 venv 自包含 cv2/NumPy/ORT，默认基础 OpenCV venv 仍为 5.0.0.93 且其证据不变；5.1 仅用于 ORT worker 读图/预处理，不提供 classic engine/TensorFlow importer/OpenCV profile；Windows ARM64 CPU 使用 ORT 与 OpenCV 的 `win_arm64` wheel，托管 macOS 仅 15+ arm64（macOS 14 可走默认/自备路径）；`docs/vision-runtimes.md` 不再保留旧“OpenCV 不在托管 lock”维护者边界注记，`runtime/vision/assets/GPU-DIY.md` 中英小节齐全且说明缺失才创建/不覆盖用户文件；通知/双语文档与 lock/验证一致，grep 无旧边界矛盾、链接检查通过、人工复核无法律或已验证过度承诺。
  - **重开 Scope（verify a7，文档与证据范围收口）：** 仍限 `docs/vision-runtimes.md`、`runtime/vision/assets/GPU-DIY.md` 及相关运行时/模型/配置文档；不修改生产代码或真实已测数值。同步把 §9 中 5.14/7.2 的“已完成”改为如实的状态（worker/adapter 级真实证据已登记，宿主产品 `vision_infer` 路径待对应重开任务补验）；7.1 的旧 gate 记录标明修复后待重跑。7.3/7.4 的阻塞文字必须区分本机已有 NVIDIA GeForce RTX 3070 Laptop GPU、驱动 621.40 与“尚无经人类确认的托管 CUDA 安装 / 尚无当前可用的真实 CUDA 自备 venv 或推理证据”，不得写成机器没有 NVIDIA/CUDA 硬件；7.5–7.9 仍如实未验证/待人工。
  - **重开 Verify：** 逐字对照重开后的 5.14/7.2 核验状态，§9 不再在只有直接 adapter/runner 或裸 worker 证据时宣称产品验收完成；原有 CPU/CUDA/DirectML 包、许可、自包含与真实验证范围仍准确，OpenCV 5.1.0.95/Apache-2.0、默认 5.0.0.93 边界与未验证范围不夸大。检查中英文 GPU-DIY 与文档引用一致；待 5.14/7.2 产品路径补验成功后由 owning 任务回填结果，本项不代勾 7.3–7.9。
  - **重开 Scope（CUDA 实测缺陷后的托管文档）：** 修改 `docs/vision-runtimes.md`（必要时同步 `runtime/vision/assets/GPU-DIY.md` 相关排障小节与 `CHANGELOG.md`）：说明托管 CUDA venv 自包含的 NVIDIA pip 库位于该 venv 内，生产 worker 在 session 前只读预加载这些已安装库；安装 smoke 与生产 worker 必须使用同等加载契约，smoke 通过不等于真实 GPU 推理已验收。补充 pip DLL 搜索路径/缺 `cublasLt64_13.dll`、ORT 原生 EP Error/options 解析失败的可能现象、结构化错误与日志查看方式，明确插件不自动安装驱动/系统库。§9 把 7.3/7.4 保持为未验证并指向重开任务，不把旧 smoke、CPU 5.14 或本次失败诊断写成 GPU 验收。
  - **重开 Verify：** 对照 2.10/5.6 的最终加载契约、7.3/7.4 脱敏真实证据及锁清单逐项核对文档；保留默认 OpenCV 5.0.0.93 与托管 cv2 5.1.0.95 分界、许可与未测平台边界；Markdown 链接检查通过，中英 GPU-DIY 与实际行为一致，无“列出 CUDA provider/安装 smoke 通过即真实 GPU 已验证”的承诺。

  - **再次重开 Scope（verify a3：托管排障日志必须真正可读/脱敏）：** 修订 `docs/vision-runtimes.md` 及 `runtime/vision/assets/GPU-DIY.md` 中英排障、`CHANGELOG.md` 相关段落。实际 CUDA 成功运行的日志把 ORT 宽字符 stderr 显示为逐字符空格乱码，当前不能把它宣称为可读脱敏诊断；2.10 修复后说明 Windows 原生宽字符日志的规范化及可安全查看的 `vision-worker.log`/`rawReason/nativeDiagnostics`，保留“原始宽字符凭据也不得落日志”的边界。撤回/更新旧的“最终树 100 passed、已完成重验”等时点陈述，待 5.14 新最终树复验后按实际数量/时间回填；§9 保持 7.3 未验、7.4 未勾，并在 7.4 证据校正前不把 `2e-3` 当作已实际应用的通过阈值。
  - **再次重开 Verify：** 对照 2.10 最终实现、新日志证据与 5.14 新回执逐项检查中英文档/排障/CHANGELOG；可读、ANSI 清理、宽字符凭据脱敏、有界、协议隔离及不自动装驱动的陈述与实际一致；无旧“已完成”或容差错配；链接/格式/双语检查通过。

- [x] 5.14 [兼容性验收] 在隔离 pinned 环境实测 OpenCV 5.1.0.95 与 worker/ORT 产品路径，并与默认 5.0.0.93 基线分开登记
  - **Scope:** `runtime/vision/model-evidence.json`、`docs/vision-runtimes.md`（仅登记托管 ORT 兼容性证据/范围；若发现共享 worker/adapter/runner 在 cv2 5.1.0.95 下的真实缺陷，先回 owning RED task 增补失败测试再修，不在本验收项里无测试改生产代码）；验证用临时 venv、真实权重与大产物仅放 `temp/test-artifacts/` 或已有共享测试目录，不入库。
  - **Out:** 不修改用户/默认/自备 venv，不提交权重/venv/wheel，不把临时隔离环境当托管安装器/Windows ARM64 实机验收，不把 Windows x64 结果当 win32-arm64 通过，不把 5.1 结果写成默认 OpenCV 5.0.0.93 DNN 证据或宣称 5.1 支持已移除的 classic engine/TensorFlow importer；不改写既有 5.0.0.93 模型/格式记录；不自动安装系统驱动；无真实证据不勾选。
  - **Verify:** 在 `temp/test-artifacts/` 建一次性隔离 venv（Python 3.11–3.13），只从 PyPI 官方源安装 `onnxruntime==1.30.0`、`opencv-python-headless==5.1.0.95` 与 lock 精确 NumPy（当前 2.4.6），记录 `pip freeze`/发行版本与命令；以 `PYTHON=<该隔离 venv python>` 跑相关 Python 测试（至少 `tests/unit/python/test_vision_worker_infer.py`、`tests/unit/python/test_vision_ort_runner.py` 与真实验收模型对应的 adapter 测试）退出 0，确认 worker/ORT 管线可导入 cv2 5.1.0.95/NumPy/ORT，且不依赖已移除的 classic engine、TensorFlow importer 或旧版数字枚举。再通过真实产品路径（临时 test root/共享根的隔离配置，用后清理，不改用户 active 配置/基础 venv）以 `backend=onnxruntime`、实际 `CPUExecutionProvider` 对已登记的真实 ONNX 模型（如 `mobilenet-v2` 分类或等价已验证模型）执行 `vision_infer`，核对预处理/任务结果、实际 provider 与参考容差；把环境组合（`environment.backend=onnxruntime`、`engine=onnxruntime`、`target=null`、`provider=CPUExecutionProvider`、`opencv=5.1.0.95`、`onnxruntime=1.30.0`、OS/架构、dtype、模型/adapter/参考偏差）按现有证据 schema 追加到 `runtime/vision/model-evidence.json`，并在 `docs/vision-runtimes.md` 限定证据范围（仅 Windows x64 当前机 + 该模型/任务/ORT CPU，不等于 win32-arm64 或其他 GPU/模型已验证）。真实成功才可勾选；任一步失败记录结构化错误、影响与未验证范围，保持未勾、不宣称兼容；修复回 owning RED task。
  - **重开 Scope（verify a7，真实证据入口缺口）：** 保留已获得的隔离 pinned venv 真实 CPU smoke、53 项相关 Python 测试与 worker 级模型前向结果；不修改生产代码，除非宿主路径暴露共享 worker/adapter/runner 在 cv2 5.1.0.95 下的真实缺陷，则按原 Out 回 owning RED task。核对发现 `temp/run_compat51.py` 直接 `Popen(worker/main.py)` 并手写裸 `hello`/`infer`/`shutdown` 帧，读回的是 worker 响应，并未调用宿主 `vision_infer`；模型证据记录也自述为 worker main.py 路径。该证据只能登记为 worker 级，不能勾选明示产品 `vision_infer` 的验收项。
  - **重开 Verify：** 在保留上述真实数值/版本/哈希证据并明确其入口范围后，补做一次实际宿主产品路径：用临时隔离的配置/共享根把 `backend=onnxruntime`、`device=cpu` 的调用指向这个隔离 pinned venv（实际 cv2 5.1.0.95、NumPy 2.4.6、ORT 1.30.0 CPU，不改用户 active 配置/基础 venv），经宿主真实 `vision_infer` 入口（Gateway vision dispatch 或等价 host-local 调用）执行已登记的真实模型。保存统一成功信封与关键回执（op、task、model/adapter、六键 execution 的 CPUExecutionProvider、verification、有限有界 prediction、实际模型/输入版本与偏差）；把证据补登记并更新文档状态，不能再把直接 worker 子进程调用称为宿主 `vision_infer` 验收。若宿主路径失败或尚不能运行，保留已完成的 worker/组件证据但本项继续未勾并记录具体 blocker；不要求伪改 7.3–7.9 的实机状态。
  - **重开 Scope（2026-12-25 CUDA 实测缺陷后重验 CPU 兼容性）：** 2.9/2.10 修改共享 ORT runner/worker 后，旧 5.14 证据只保留为修复前历史，不得直接作为最终树通过。本轮不要求重写 5.14 的数值结论或改生产代码；在 `temp/test-artifacts/` 的隔离 pinned venv（`onnxruntime==1.30.0`、`opencv-python-headless==5.1.0.95`、`numpy==2.4.6`、cv2 5.1.0）只读复跑相关 Python 回归和经真实宿主产品 `vision_infer` 的 CPU `mobilenet-v2` 前向，确认 native stdout 防护/库预加载没有破坏 ORT CPU 路径、默认 OpenCV 5.0.0.93 路径或独立性。若数值/版本/入口证据仍一致，更新 `docs/vision-runtimes.md`/`runtime/vision/model-evidence.json` 的最终树重验说明与时间戳；若变了则如实更新数值/证据，不沿用旧值。
  - **重开 Verify：** 按原 Verify 在新最终树重跑隔离 pinned CPU 的测试与真实产品 `vision_infer`，核对统一成功信封、六键 execution `provider=CPUExecutionProvider`、task-correct 有界预测、有限值与参考偏差在容差内，实际解释器/发行版本为 cv2 5.1.0/OpenCV 5.1.0.95、NumPy 2.4.6、ORT 1.30.0；`npm run test:python` 的 targeted ORT runner/native failures/runtime smoke 回归通过。失败则保持未勾并回 owning 任务；本项不验证也不代勾 CUDA/DirectML/其它平台。

  - **再次重开 Scope（verify a3：第二次 2.10 修复后的 CPU 兼容性）：** b406 第一轮修复后的 2026-12-25T14:54:19Z CPU 回执及原 100 passed 仅保留为修复前历史；2.9 新增宽字符测试、2.10 再改共享 `ort_native` 后，旧日志/时间戳不能称最终树。按本项原隔离 pinned 条件重跑相关 Python 回归（包含新宽字符用例）与真实宿主产品 `vision_infer` 的 mobilenet-v2 CPU，确认恢复/日志规范化没有破坏 CPU ORT、默认 OpenCV 5.0.0.93、库版本/预测/偏差；数值或时间戳变化须如实更新 `runtime/vision/model-evidence.json` 的 CPU 记录及文档，不修改旧 GPU 记录代签。
  - **再次重开 Verify：** 记录新测试实际 passed 数、最终代码/文档稳定时点与新的 pinned CPU 产品回执；统一成功信封、六键 execution（target=null、CPUExecutionProvider）、top-5 类一致及 maxAbs 在 1e-5 内、实际 cv2 5.1.0/OpenCV发行版5.1.0.95、NumPy2.4.6、ORT1.30.0 均复核；若仍为 5.198990581101182e-7 也须新时间戳/新运行证据，不能用旧回执改字代替。失败保持未勾并回 owning 任务。

## 6. Owner-only RPC、设置页三路径/托管控制/高级自备与文档接线

- [x] 6.1 [RED] 写 owner-only runtime 管理 RPC 权限、窄参数、确认/幂等/卸载边界测试
  - **Scope:** 新增 `tests/unit/js/dnn-runtime-rpc.test.ts`、`tests/integration/js/vision-runtime-rpc.test.ts`（只写测试）
  - **Out:** 不改生产 RPC/client/plugin，不实际安装 runtime；不向 Agent 暴露安装/删除入口。
  - **Verify:** `npm run test:unit -- tests/unit/js/dnn-runtime-rpc.test.ts` 与 `npm run test:integration -- tests/integration/js/vision-runtime-rpc.test.ts` 因 RPC 缺失而失败；覆盖非 owner 拒绝、固定方法 catalog/status/plan/install/cancel/retry/remove、只接受 target id/绑定确认上下文、非法动作不触达 installer、catalog/status/plan 无副作用、install 需确认、cancel 幂等、remove 仅非活动 managed、Agent catalog/RPC 无安装入口。

- [x] 6.2 实现 owner-only runtime 管理 RPC、窄客户端与后台句柄进度接线
  - **Scope:** 新增 `runtime/vision/runtime-rpc.ts`；修改 `src/features/dnn/client.ts`、`src/plugin.ts`、`src/plugin-lifecycle.ts`
  - **Out:** 不接受任意命令/URL/包/path、不跳过认证/确认、不让状态/apply 隐式安装、不新增 Agent 工具或删除旧 RPC/apply/probe；`src/plugin.ts`／`src/plugin-lifecycle.ts` 只做 DNN runtime RPC 的必要接线，不顺手重构其他宿主模块；与其他 change 重叠时串行合流并重跑边界回归。
  - **Verify:** `npm run test:unit -- tests/unit/js/dnn-runtime-rpc.test.ts tests/unit/js/client-dnn.test.ts` 与 `npm run test:integration -- tests/integration/js/vision-runtime-rpc.test.ts` 全绿；按当前合入树单一来源生成的实际工具集与 op catalog 查询（隔离立项快照为六工具/36 家族/240 op；合流后以生成器输出为准），DNN 没有新增 Agent 可调的安装/删除入口，DNN 的公开增量只有已声明的只读 `vision_infer`，不把立项快照的工具总数当作合流后固定值。

- [x] 6.3 [RED] 写 DNN 设置卡三路径初态、默认 CPU/硬件只建议、非 ready 不绿与旧 apply/probe/回滚 UI 测试
  - **Scope:** 新增 `tests/unit/js/dnn-runtime-ui.test.ts`（只写测试）
  - **Out:** 不改生产设置卡/组件，不实际启动 Desktop 或安装；不把旧 UI 测试删弱。
  - **Verify:** `npm run test:unit -- tests/unit/js/dnn-runtime-ui.test.ts` 因三路径/新状态未渲染而失败；覆盖首次开启说明默认 OpenCV CPU 可直接用且不安装、托管 CPU/CUDA/DirectML 卡片与硬件只建议、无 GPU/AMD 默认提示、未验证/候选不显示 ready 绿、三路径入口可见、既有保存并应用/检测可用性/取消等待/回滚仍可用。

- [x] 6.4 实现 DNN 设置卡主路径与模型展示重做为默认 OpenCV CPU、可选托管 ORT、自备 runtime 三路径
  - **Scope:** 新增 `src/surfaces/web/settings/dnn-runtime.ts`；修改 `src/surfaces/web/settings/dnn.ts`、`src/surfaces/web/settings/dnn-core.ts`、`src/surfaces/web/settings/dnn-fields.ts`、`src/surfaces/web/settings/dnn-modals.ts`
  - **Out:** 不自动安装/启用 EP/承诺性能，不把 pending/候选显示 ready，不隐藏自备入口，不改变默认 OpenCV CPU 或旧 apply/probe/回滚行为，不在浏览器端 import ORT。
  - **Verify:** `npm run test:unit -- tests/unit/js/dnn-runtime-ui.test.ts tests/unit/js/dnn-config.test.ts tests/unit/js/dnn-home.test.ts` 全绿；三路径初态/来源/状态/回退行为与 4.6 projection 相符。

- [x] 6.5 [RED] 写托管控制许可确认、进度/取消/重试/错误/卸载与显式应用测试
  - **Scope:** 新增 `tests/unit/js/dnn-runtime-controls.test.ts`（只写测试）
  - **Out:** 不改生产控件/客户端，不实际下载或安装 runtime。
  - **Verify:** `npm run test:unit -- tests/unit/js/dnn-runtime-controls.test.ts` 因控件缺失而失败；覆盖点击 CUDA/其它目标先显示固定目录的精确包/版本/哈希/源/许可链接/体积/驱动前提/专有组件再确认、确认前取消零副作用、各阶段保持非 ready 只显示脱敏进度、失败/取消可清理重试并保留旧 runtime/默认 CPU、ready 后人工显式保存应用、活动/在途目标卸载禁用、Gateway 不可达未生效。

- [x] 6.6 实现托管运行时许可清单确认、进度/取消/重试/错误/卸载与显式保存应用交互
  - **Scope:** 新增 `src/surfaces/web/settings/dnn-runtime-controls.ts`；修改 `src/surfaces/web/settings/dnn-runtime.ts`、`src/surfaces/web/settings/dnn.ts`、`src/surfaces/web/settings/dnn-modals.ts`
  - **Out:** 不自动安装或自动改 active、不把候选/pending/失败画成 ready、不绕过 owner RPC/确认令牌、不直接持有/输出凭据或完整 pip 日志、不删除旧 verified。
  - **Verify:** `npm run test:unit -- tests/unit/js/dnn-runtime-controls.test.ts tests/unit/js/dnn-runtime-ui.test.ts` 全绿；许可/确认/各阶段/取消/错误/重试/卸载/显式 apply/pending 状态断言通过，脱敏字段不含原始 options/日志令牌。

- [x] 6.7 [RED] 写高级自备 runtime/EP 编辑诊断与通用模型元数据/legacy 预设 UI 测试
  - **Scope:** 新增 `tests/unit/js/dnn-advanced-ui.test.ts`、`tests/unit/js/dnn-models-ui.test.ts`（只写测试）
  - **Out:** 不改生产 advanced/model UI，不实际访问外部包/下载权重。
  - **Verify:** `npm run test:unit -- tests/unit/js/dnn-advanced-ui.test.ts tests/unit/js/dnn-models-ui.test.ts` 因 UI 缺失而失败；覆盖真实版本/provider/设备/验证阶段、三 kind executionProfile 编辑与结构错误、Linux AMD/未知 provider 不隐藏、自备 plugin/cv2 入口可编辑可选且不声称托管验证、分类/embedding/分割/face 显示真实 task/adapter/格式/三态、legacy YOLOv5 预设许可/来源仍在且下载需确认。

- [x] 6.8 实现高级自备 runtime/EP 的只读诊断与编辑表单及通用模型元数据/旧预设展示
  - **Scope:** 新增 `src/surfaces/web/settings/dnn-advanced.ts`、`src/surfaces/web/settings/dnn-models.ts`；修改 `src/surfaces/web/settings/dnn-runtime.ts`、`src/surfaces/web/settings/dnn.ts`、`src/surfaces/web/settings/dnn-fields.ts`
  - **Out:** 不执行用户输入脚本、不自动 import/注册外部库、不隐藏未知实际 provider/误标 GPU、不自动下载 manifest 模型/权重、不把模型快照未验当可用、不改变旧预设许可和确认。
  - **Verify:** `npm run test:unit -- tests/unit/js/dnn-advanced-ui.test.ts tests/unit/js/dnn-models-ui.test.ts tests/unit/js/dnn-config.test.ts` 全绿；状态/错误只显示 option 键名类型，所有已编辑 profile 先经4.4校验再交给 owner RPC，未知 provider/模型 task 展示符合后端实际。

- [x] 6.9 完成用户/维护文档与 README/count 最终接线并核对旧配置迁移与回退
  - **Scope:** `docs/配置参考.md`、`docs/操作教程.md`、`docs/vision-custom-backend.md`、`docs/vision-models.md`、`docs/vision-runtimes.md`、`runtime/vision/assets/GPU-DIY.md`、`docs/zh/README.md`、`README.md`、`CHANGELOG.md`
  - **Out:** 不保留互相冲突的 only YOLOv5/only CPU/只支持 `.onnx`/239 op 的现行承诺，也不保留“OpenCV 不在托管 lock”“5.0.0.93 缺 win_arm64 所以托管 venv 不自包含”的旧边界；不把托管 ORT venv 的 `cv2 5.1.0.95` 写成默认 OpenCV DNN 后端/基础 venv pin（默认仍是 5.0.0.93），不改 license 法律事实，不宣传未实测硬件/任务/模型，不提交生成 lib/权重/runtime。
  - **Verify:** 文档 grep/契约测试核对当前合入树由单一来源生成的实际工具/家族/op 计数（隔离立项基线和普通未合流分支为 6 工具/36 家族/240 op；与其他 change 合流后以当时生成器输出为准，不把旧基线写成现行固定值）与全部字段/错误码（含 `vision_output_too_large`）；五份运行时/模型/配置文档示例可被相应校验测试或命令验证；核对两条 OpenCV pin 在所有中英文文档一致：默认基础 OpenCV venv/模型/格式证据为 `opencv-python-headless==5.0.0.93`，托管 ORT venv 自包含 `opencv-python-headless==5.1.0.95`/锁定 NumPy/目标 ORT，Windows ARM64 使用 `win_arm64` wheel、macOS 托管下限 15+、5.1 仅服务 ORT worker 读图/预处理且不声称已移除 loader；5.14 的兼容性证据范围与 5.13 文档对齐，三路径/许可/自备 EP 与双语 GPU-DIY 说明一致，人工复核旧配置默认值/迁移/回退无过时承诺。


## 7. 综合回归、真实模型/硬件/第三方包验收与人工归档

- [x] 7.1 运行全套相关静态、单测、集成、契约、类型与格式门并修复本 change 回归
  - **Scope:** `runtime/vision/`、`src/`、`shared/`、`contracts/source/`、`scripts/`、`tests/`、`docs/` 中本 change 实际回归修复；不改 unrelated tripo/其它 active change，不提交 `lib/` 或第三方 runtime/权重
  - **Out:** 不跳过/放宽断言、不更新计数掩盖非声明 op、不修改其它活跃 change，不把测试产物留在仓库根；发现的新行为缺陷先回 owning RED task 或补失败回归测试再修，不用测试后补掩盖；不把默认基础 OpenCV 5.0.0.93 pin/证据替换成 5.1 来让测试通过。
  - **Verify:** `npm run gate`、`npm run typecheck`、`npm run check:python-static`、`npm run check:python-imports`、`npm pack --dry-run` 均退出 0；契约以当前合入树由单一来源生成的实际工具/家族/op 计数为准（隔离立项基线及未合流分支为 6 工具/36 家族/240 op；与其他 change 合流后以重生成基线为准），同时核对本 change 的 diff 只有已声明的 vision/DNN 增量，没有改动、回退或整文件覆盖基线中其他工具/家族/op；测试无 skip/retry 掩盖，包清单无第三方 runtime/权重，默认 OpenCV 不 import ORT。另核对本轮 OpenCV 修订：托管 catalog/notices/plan 测试全绿且四份 lock 自包含 5.1.0.95（含 win_arm64）与精确 NumPy/ORT，runtime-verify/smoke 测试覆盖版本缺失/不符失败，默认 `runtime/vision/requirements.lock` 仍是 5.0.0.93 且基础安装路径无回归，5.14 的隔离环境真实数值证据已登记，但该项因产品路径证据缺口由 verify a7 重开，最终完成状态以 5.14/7.2 为准。
  - **重开 Scope（verify a7，修复后的最终回归门）：** 原 gate 的 28 项通过记录只作为旧实现的证据保留，不能覆盖随后修改的 smoke/测试。待 5.5/5.6 的 P1 修复及 5.13 文档/7.2 证据变更落地后重跑最终门；不通过跳过、放宽或只跑子集来宣称最终门通过。
  - **重开 Verify：** 在最终工作树重新执行 `npm run gate`（并保留其真实退出码/摘要）、`npm run typecheck`、`npm run check:python-static`、`npm run check:python-imports`、`npm pack --dry-run`。确认 5.5 新增 DirectML 1.24.4 用例在修复前红、修复后绿，`vision-runtime-smoke`/verify/installer/lifecycle 回归通过；CPU 隔离 pinned venv 的真实 smoke 仍成功，基础 OpenCV 5.0.0.93 pin/证据未被替换，包内无权重/runtime。若后续仍有其他变更，重新跑受影响的最终门后再勾选；7.3–7.9 的实机/人工缺口不因 gate 通过而消失。
  - **再次重开 Scope（本轮复审，最终门证据时点不符）：** 不要求重写已完成的修复或文档内容；保留当前 smoke/protocol/测试/证据与 `temp/gate-a8-final.log`。该日志最后写入时间为 `2026-12-25T02:34:38.699Z`，而 `docs/vision-runtimes.md` 最后修改为 `2026-12-25T02:35:04.817Z`，晚约 26 秒；因此这次 28 项通过的 gate 只覆盖最终文档修订之前的工作树，不能作为最终工作树的全套门证据。复审重开本项也会改动 `tasks.md`，须将该计划修订纳入最终树后重跑。
  - **再次重开 Verify：** 先把本轮 `tasks.md` 重开改动加入暂存并确认最终 tracked 工作树与 index 一致、无遗漏的后续修改；从最终稳定工作树重新运行 `npm run gate`，记录新的真实退出码和完整摘要，证明仍为 28 passed / 0 failed / 0 blocked（或按实际修复回归后再过门），旧日志保留为历史记录。重点确认最终 docs/evidence 已纳入 format/最终检查，P1 DirectML 用例红→绿、CPU 真 smoke、5.14/7.2 产品证据登记及未验证范围均未被回归。通过前本项保持未勾；若再有 tracked 改动，重跑受影响门并更新证据时点。
  - **再次重开 Scope（2026-12-25 CUDA 实测缺陷修复后的最终门）：** 前次 gate 记录只覆盖缺陷修复前的 worker/ort_session 与旧文档，不能作为修复后的最终证据。待重开的 2.9/2.10 实现与测试、2.14/5.13 文档、5.14 CPU 隔离重验、7.4/7.3 真实 CUDA 证据依次落地并稳定最终 tracked 工作树后重跑全套门；不得只跑新增子集、skip/retry、删断言或把 GPU 实机失败改成 fake 绿灯后宣称最终门通过。
  - **再次重开 Verify：** 从最终稳定树（含本 tasks.md 修订与最终 docs/evidence）重新执行 `npm run gate`、`npm run typecheck`、`npm run check:python-static`、`npm run check:python-imports`、`npm pack --dry-run` 并保存真实退出码/完整摘要/时点；确认 gate 实际通过数较旧记录不降、2.9 新增真实 ORT 行为回归先红后绿、5.14 CPU 真实验证仍通过、7.4/7.3 真实 CUDA 成功与失败分支证据已登记且未验证平台保持未勾。若之后再改 tracked 文件须重跑受影响门；本项与 7.3/7.4 的实机签收互不替代，gate 通过不会让未实测验的 CUDA 自动变绿。

  - **再次重开 Scope（verify a3：宽字符修复后的最终门与根目录卫生）：** b406 首轮修复的 `temp/gate-a2-final.log`（23:08:32–23:17:05 +08，28 passed/0 failed/0 blocked，exit=0）保留为修复前历史；再次修改共享 ORT 捕获、测试、文档、证据后必须重跑最终全套门。另有本轮 gate 未发现的工作树卫生问题：仓库根存在未跟踪目录 `tmpgb7etnc4/`（birth/mtime 2026-12-25T14:31:10Z，9 个 fake worker/DLL/model 测试产物文件，非本轮复审创建，新增测试使用 pytest tmp_path 不会生成它）；这违反本项 Out“不把测试产物留在仓库根”和仓库 Workspace hygiene，先确认并移除该残留及同类产物，再保证最终工作树仅包含应交付变更。不得把它加入 .gitignore 或用跳过 gate 掩盖。
  - **再次重开 Verify：** 确认 2.9/2.10 宽字符 RED→绿、2.14/5.13 文档、5.14 新 CPU 真证据、7.4 新真实 CUDA 成功/失败证据与容差校正均已落盘并稳定；从包含本修订的最终 staged/tracked 树重跑 `npm run gate`、typecheck、check:python-static、check:python-imports、npm pack --dry-run 并保存真实退出码/完整摘要/起止时点，通过数较旧28不降，不skip/放宽/删断言。复查 `git status --short` 无仓库根临时残留、无未解释的 tracked 后续修改；7.3–7.9 仍未验证/未勾，gate 不代签。

  - **最终交付树全门实测（2026-12-26，人工验收三项修复后）：** 在包含共享锁隔离、pip hashed requirements 同行、真实 Python 版本/来源 notices 三处修复、对应 RED→GREEN 回归与本次 7.9 签收/OpenSpec 文案整理后的工作树执行 `NO_COLOR=1 npm run gate`，实际退出码0，`gate: 28 passed, 0 failed, 0 blocked`，日志结束时点 `2026-12-26T14:31:41.028Z`，完整日志保存于 ignored `local-workspace/final-acceptance-20261226/evidence/final-gate.log`（含格式/类型/文档/hygiene/单测/集成/契约/Python/扩展/打包/install smoke）。定向真实回归 `vision-installer.test.ts` + `vision-shared-assets.test.ts` 37 passed；三层缺陷修复前 RED 日志与真实产品恢复证据同目录。记录本签收结论后再次对最终 tracked 树复跑 gate 并以最终结果为准。

- [x] 7.2 在 Windows x64 固定默认 OpenCV 5.0.0.93 CPU 基线完成首批多任务真实模型产品验收并回填矩阵
  - **Scope:** `runtime/vision/model-evidence.json`、`docs/vision-models.md`、`tests/fixtures/vision-models/` 小型 golden/参考摘要；真实权重/大输出仅在 `temp/test-artifacts/` 或共享测试目录
  - **Out:** 不用合成张量/单测冒真实模型，不把未跑任务族、未合格候选填 verified，不将许可不明资产/权重入库，不把 fake cv2 当自建构建验收；本项只验默认 OpenCV 路径，不把其 5.0.0.93 结果改写成托管 ORT/cv2 5.1.0.95 证据或反之。
  - **Verify:** 运行证据脚本 `node scripts/check-vision-model-evidence.mjs --require-verified` 退出 0；分类、embedding、legacy/raw/e2e/非YOLO检测、语义分割、YuNet人脸/关键点在官方资产固定默认 `opencv-python-headless==5.0.0.93` CPU 基线的真实参考容差内，哈希/来源/许可/adapter/版本/CPU/实际偏差齐全，经产品 `vision_infer` 返回 task-correct 有界结果且 `vision_detect` legacy 回归、由 7.1 gate 证实；矩阵明确这些是默认 OpenCV 基线证据，托管 ORT（cv2 5.1.0.95）的证据由 5.14/7.3–7.6 按其实际环境登记，不互相代签。
  - **重开 Scope（verify a7，真实产品路径证据缺口）：** 仍限模型证据与验收文档，不修改默认 OpenCV 5.0.0.93 pin。新增登记的真实数值记录是直接运行 `infer.run` / `build_inference(backend=opencv, device=cpu)` 等 Python adapter/runner 路径得到；它们证明这些组件的真实前向、独立参考和容差结果，应保留并明确标为组件级。它们没有证明宿主产品入口 `vision_infer`；`docs/vision-runtimes.md` §9 的“7.2 已完成”缺少所要求的产品路径证据，现重开补验。
  - **重开 Verify：** 在真实固定默认 `opencv-python-headless==5.0.0.93` + 锁定 NumPy 的 Windows x64 CPU 隔离运行环境，经宿主真实 `vision_infer` 入口（Gateway vision dispatch 或等价 host-local 调用，不是直接 `infer.run`、`build_inference` 或裸 worker 帧）对矩阵中任务模型逐一取得统一成功信封：classification `mobilenet-v2`、embedding `youtu-reid`、anchor-free `yolov8n`、end2end `yolo26n`、postprocessed `ssd-resnet34`、semantic segmentation `fcn-resnet50`、face/keypoints `yunet`。核对每次实际 task/model/adapter、六键 execution（OpenCV DNN CPU、provider=null）、verification、有界 task-correct 结果/有界产物及对应参考容差，记录产品响应摘要/统一信封与真实解释器 cv2 发行版本、模型/输入哈希；`.venv` 的旧 cv2 4.10 交叉检查或子进程未实际加载 5.0.0.93 的运行不能代签。tflite/tensorflow 的小模型 loader 资格仍仅属格式证据，不冒充任务产品验收。保留原有真实组件证据，成功后在 `model-evidence.json`/`docs/vision-models.md`/`docs/vision-runtimes.md` 如实登记产品路径证据与范围；若宿主路径失败或不可执行，记录结构化 blocker、本项保持未勾，不以组件级结果勾选；legacy `vision_detect` 回归由重跑后的 7.1 gate 核对。

- [x] 7.3 在 Windows x64 兼容 NVIDIA 环境完成托管 CUDA 从确认安装到真实推理的端到端验收
  - **Scope:** `runtime/vision/model-evidence.json`、`docs/vision-runtimes.md`、`docs/vision-models.md`；受管环境只在用户明确确认的临时/共享测试根安装，不在仓库提交依赖/权重
  - **Out:** 不把手工准备 venv/其它 ORT 版本当托管安装器验收，不以 provider 列表/import 代真实推理，不声称全图 offload/所有模型性能，AMD 证据不能由本任务代签，不在未获确认时安装；不把未带 cv2 5.1.0.95/NumPy 或仅 ORT smoke 成功的环境记为托管就绪，不改默认基础 OpenCV 5.0.0.93 venv。
  - **Verify:** 由人类在设置/确认流程批准后实际执行：`runtime-install-state.json` 的 cuda 目标 ready/verified，实际包 freeze/脱敏日志明确包含 `onnxruntime-gpu[cuda,cudnn]==1.30.0` 实际解析栈、`opencv-python-headless==5.1.0.95` 与锁定 NumPy，默认基础 OpenCV venv（5.0.0.93）未改，隔离环境 strict session 实际首选 `CUDAExecutionProvider` 并得到有限真实输出；runtime smoke 记录实际 opencv/numpy/ort 发行版本与 cv2 基本预处理成功；经产品 `vision_infer` 至少运行一个已验证 ONNX 任务（cv2 5.1.0.95 负责读图/预处理、ORT CUDA 执行），比较参考/容差并记录实际 provider/device/版本与状态；证据登记为 cv2 5.1.0.95 + 实际 ORT/CUDA 环境，不沿用 5.0.0.93 默认路径记录，记录命令/哈希/证据。
  - **2026-12-26 实机验收通过（dsh）：** 人类在看到固定 planDigest `27428a74e661c35ce95668330055d9deb69fe825d69471a4f42e0558701d3352`、13 个锁定包约 1.58 GiB（含 NVIDIA 专有运行库）后明确回复“可以安装”，批准只在该工作区隔离 scratch 范围安装。安装先在 transient `temp/test-artifacts/accept73-managed-cuda/shared` 真实成功；最终 `npm run gate` 按仓库约定清理整个 `temp/test-artifacts` 后，以同一真实产品确认/安装事务和固定计划在工作区另一个 ignored 隔离根 `temp/accept73-evidence/managed-cuda/shared` 重放并保留最终证据，以下 ID／时间／状态均属保留运行：`rt-my3vhvq3-84a96f4b9a04` 为唯一且已 verified 的 cuda 安装，`runtime-install-state.json` 的 `targets.cuda.ready` 指向它，`supportLevel=verified`、`verifiedAt=2026-12-26T03:43:22.621Z`、provider `CUDAExecutionProvider`；安装日志无 NUL/ESC/替换乱码，未改默认 requirements.lock 的 OpenCV 5.0.0.93 pin 或用户活动 runtime。实际 pip freeze SHA-256 前后均为 `b805c0f397eb9f4f290f8d1c042a5c33201bf1aa1395ab0afdde325a588af4d8`，含 onnxruntime-gpu==1.30.0（Python3.13.13 托管 venv）、opencv-python-headless==5.1.0.95（cv2 5.1.0）、numpy==2.4.6、flatbuffers==26.12.11、packaging==26.4、protobuf==7.37.1、NVIDIA CUDA runtime13.5.76/nvrtc13.5.79/cuFFT12.5.0.65/cuRAND10.4.5.76/cuBLAS13.11.0.59/cuDNN9.29.0.40/nvjitlink13.5.79；cv2、NumPy、ORT 模块路径均位于该托管 venv。安装器自身 runtime smoke verified；独立重跑同一托管 Python `runtime_smoke.py --target cuda` 退出0，stdout591B/stderr0B，JSON `ok=true`、`provider=CUDAExecutionProvider`、`actualProviders=[CUDAExecutionProvider,CPUExecutionProvider]`、`finite=true`、输出 `[1.5,1.0]`、opencvVersion5.1.0.95、cv2Version5.1.0、numpyVersion2.4.6、ortVersion1.30.0，cv2 基本预处理成功；如实记录 `strictFallbackDisabled=false, limitations=[disable_fallback]`（ORT1.30 无该选项，实际首选仍 CUDA）。真实宿主产品 `createVisionDispatch → createVisionManager → ready 托管 worker` 配置 python=""/venv=""、backend=onnxruntime、device=gpu、runtime=cuda、executionProfile=null，经 `vision_infer`（不是裸 worker/smoke）在 `2026-12-26T03:43:37.660Z–2026-12-26T03:43:40.069Z` 得 `ok=true,op=vision_infer,task=classification`、六键 `execution={backend:onnxruntime,engine:onnxruntime,target:null,device:gpu,provider:CUDAExecutionProvider,dtype:float32}`、warnings=[]、有界 rawOutput1000 float32/4000B、worker ready/restarts0、无警告日志；真实 mobilenet-v2 权重 SHA-256 `c0c3f76d93fa3fd6580652a45618618a220fced18babf65774ed169de0432ad5`、图 `f9f5173e165918db972a36b61f73d9548f43a9859ebbcc4b5603c887f5bb6e44`，托管 cv2 5.1.0 读图/预处理，ORT CUDA 输出有限 top-5 类834/457/652/667/451（分数0.2207023676067421/0.20663723812178203/0.1598492028608579/0.07487788464783446/0.03647332603904616），与同一托管 venv 内独立 CPUExecutionProvider raw logits+NumPy softmax参考类/标签全匹配，`maxAbs=0.0009876938843072225 ≤ 1e-3`。回执 verification.level=unverified 为 execution-only；证据已登记 `runtime/vision/model-evidence.json` 中 mobilenet-v2 第四条真实环境记录（opencv5.1.0.95/NumPy2.4.6/ORT GPU1.30.0/CUDAExecutionProvider），不沿用默认5.0.0.93或自备7.4记录。`docs/vision-runtimes.md`、`docs/vision-models.md` 中英文已同步；证据为 ignored `temp/accept73-evidence/plan.json`、`temp/accept73-evidence/managed-cuda/{approval.json,progress.ndjson,result.json,shared/vision/runtime-install-state.json,shared/vision/runtime-install.log}`、`temp/accept73-evidence/strict-smoke.json/.err`、`temp/accept73-evidence/runtime-facts.json`、`temp/accept73-evidence/host-result.json`、`temp/accept73-evidence/freeze-{before,after}.txt`、`temp/accept73-evidence/verified.json`。仅签本机Windows x64/RTX3070/该模型adapter/该托管venv；7.5/7.6/7.9仍未验证或待人工，7.7/7.8仍仅如实降级。
  - **阻塞关系（2026-12-25 修订）：** 尚未开始安装验收。必须先完成重开的 2.9/2.10 修复与 7.1 最终门：生产 worker 要能以该托管 venv 自包含的 pip CUDA/cuDNN 库只读预加载并真实首选 CUDA；不能只凭 `runtime_smoke.py` 单独调用 `preload_dlls()` 后的 verified 指针或 provider 列表勾选。安装 smoke 通过后仍须以产品 `vision_infer` 实际运行成功且无 CPU 回退，失败则记录结构化原因保持未勾，修复回 owning 任务。

- [x] 7.4 在自备环境验收 Windows NVIDIA 真实 CUDA、显式 options/失败分支与用户所有权边界
  - **Scope:** `runtime/vision/model-evidence.json`、`docs/vision-runtimes.md`、`docs/vision-custom-backend.md`；真实自备 venv 只读使用，不修改其包/驱动
  - **Out:** 不把 fake provider 单测当真实 ROCm/AMD 实机，不要求自备版本等于托管 pin，不自动安装系统库/驱动，不改写自备环境或把自备版本纳入托管 lock，不静默回退 CPU。
  - **Verify:** 以现有隔离自备 venv 经产品设置/worker 路径验证：状态显示真实 ORT 版本/available provider，显式 CUDA/options strict session 与推理成功且回执 provider 非空、默认 OpenCV 仍 provider=null；构造不可用 provider/错误 options 得 `dnn_device_unavailable` 实际原因且无 CPU/其它 provider 回退，自备目录包清单前后不变；记录成功/失败证据。
  - **实测失败与重验要求（2026-12-25 修订）：** 现有 `yolo26-gpu` 自备 venv 曾真实复现：显式 CUDA 因缺 `cublasLt64_13.dll` 的加载路径被 ORT 回落到 CPU，产品 post-check 得 `dnn_device_unavailable` 但原因是泛化 provider mismatch；未知 provider／错误 CUDA options 触发原生 `EP Error ... Falling back to CPU` 写 stdout，使 manager 得 `vision_protocol_error`；仅包清单未变，不能勾选。2.9/2.10 修复后必须重跑：预加载只读使用 venv 内已安装库且不修改包清单；显式 `CUDAExecutionProvider` + 合法 options 实际首 provider 为 CUDA、真实 `mobilenet-v2` 前向有限输出与参考在容差内、回执 `provider=CUDAExecutionProvider`；不可用 provider/错误 options 分别返回结构化 `dnn_device_unavailable` 且 details 保留脱敏真实原因（未知请求名/options 解析失败）、无 CPU 前向；`device=auto` 才允许报告 reason 后 CPU 执行；默认 OpenCV 路径仍 `provider=null`。修复前失败记录只作为缺陷证据保留，不得代签通过。

  - **复审记录（verify a3：保持未勾；证据须校正后再复验）：** 已核对 `temp/cuda74-host-result.json`/`cuda74-host-verified.json`：成功信封经真实宿主产品路径且首选 CUDA，top-5 有限预测与六键回执成立，但成功日志的宽字符 stderr 乱码证明最终代码仍需 2.10 修复；因此该回执只保留为本轮修复前实测，不授权勾选。另 `cuda74-host-verified.json` 的独立验证实际用 `tolerance.maxAbs=1e-3` 并断言 maxAbs=0.0009876938843072225≤1e-3，而登记到 `runtime/vision/model-evidence.json`、`docs/vision-runtimes.md` 的容差写成 0.002/2e-3，口径不一致；实际值虽同时满足两者，不改变通过结论，但必须把登记容差改成真实应用的阈值或重新运行并记录统一的真实阈值/证据，不选择性放宽。2.10 再修后须重取真实显式 CUDA 成功、不可用 provider、非法 options 三路回执，确认日志可读脱敏、无 CPU 前向/协议错误、venv清单不变，再按人工约定决定是否勾选。托管 CUDA 的 7.3 仍阻塞，不用自备证据代签。

- **验收结论（dsh a7 实机复核，2026-12-25T18:07:55Z–18:07:59Z）：** 在已提交 HEAD `10921f28` 的干净树上由验收员工以新的隔离 home/sharedRoot 重跑宿主产品 `createVisionDispatch → createVisionManager → 真实自备 yolo26-gpu worker`；成功信封 `ok=true,op=vision_infer`、六键 execution 首选 `CUDAExecutionProvider,target=null,device=gpu`，top-5 有限结果与独立 CPU 参考 `maxAbs=0.0009876938843072225≤1e-3`；不可用 provider/非法 options 均结构化 `dnn_device_unavailable`、无 CPU 前向、无 `vision_protocol_error`，成功日志可读脱敏。冻结包清单 SHA-256 与 27,737 文件/45 dist-info 清单前后一致。满足原 Verify 与复审要求，本项勾选；只签本机自备环境/模型/adapter，不签 7.3 或其它硬件。

- [x] 7.5 [用户授权代码审阅结项；缺 AMD/DX12 实机未验收，不保证功能正常] 由指定验收者在 Windows x64 AMD/DX12 实机验证 DirectML 实验候选与范围证据
  - **Scope:** `runtime/vision/model-evidence.json`、`docs/vision-runtimes.md`、`docs/vision-models.md`；依赖只在该验收机器共享 runtime 目录经确认安装，不入仓库
  - **Out（2026-12-26 用户授权后的验收口径修订）:** 仍不把勾选、代码审阅或本机契约测试写成 AMD 实机通过，不显示 AMD 已验证，不把 NVIDIA/Intel 上的 DirectML 结果代签 AMD，不把缺 cv2 5.1.0.95/NumPy 自包含验证或仅 ORT smoke 成功写成 AMD verified，不改默认基础 OpenCV 5.0.0.93 venv。原 Verify 的真实 AMD/DX12 设备门槛保留为目标，但目前未执行；用户明确授权在无该设备时以代码/配置/文档审阅及可在本机运行的临时契约测试完成验收结项，必须显著标注缺硬件无法实机验收、不保证功能正常，并保持 `supportLevel=candidate` 与真实硬件证据缺口。
  - **Verify:** 指定验收者在真实 AMD DX12 机器记录确认安装阶段、实际 `onnxruntime-directml==1.24.4`、`opencv-python-headless==5.1.0.95` 与锁定 NumPy 已装版本/freeze、strict session 实际 `DmlExecutionProvider`、有限真实模型输出与版本/驱动；runtime smoke 的自包含 cv2/NumPy/ORT 版本校验通过，并用产品路径至少一个真实 ONNX 任务验证 cv2 5.1.0.95 读图/预处理与 DML 执行；通过后证据/状态仅对该 OS/架构/设备范围标 verified，失败/未执行清楚记阻塞和仍未验证范围。
  - **2026-12-26 用户授权的无设备代码验收（dsh）：** 用户要求审阅其它平台验收所需代码、可创建临时脚本和文件测试，没问题可勾选并标注缺少设备无法实机验收不保证功能正常。静态审阅 `runtime/vision/runtime-catalog.ts`、`runtime-installer.ts`、`runtime-verify.ts`、worker `runtime_resolution.py`/inference providers 与设置卡：DirectML 是仅 `win32-x64` 的 `candidate`，固定 `onnxruntime-directml==1.24.4`、provider `DmlExecutionProvider`、独立必需 `opencv-python-headless==5.1.0.95` 与 `numpy==2.4.6`；纯产品探针 `temp/verify-final-other-platform.mjs` 实际调用已构建 `planRuntimeInstall`/`validateRuntimeInstallPlan`/token验证，计划 `c9aed369fa894bbe583d20e13ccc150c260b1d1faf4f190c4b29483b8448978b`、8包/167,556,356 B、每包有win_amd64 wheel，`supportLevel=candidate/DmlExecutionProvider/includesProprietary=true`；token篡改、过期、跨plan均拒绝。Python纯配置探针 `temp/verify-final-other-platform.py` 退出0：DML处于 `configured`、`verified=false`，未ready→`vision_runtime_not_ready`，未选runtime→`dnn_backend_unavailable`，不声明实际设备使用。相关既有 Vitest runtime/UI/RPC 10文件72通过，UI `readyGreen` 对DirectML/candidate恒false且标签为琥珀候选，不把安装smoke写成AMD verified。审阅更正文档第67行的旧表述，准确区分可显式实验的 candidate ready 指针与 AMD 绿色verified；未改产品代码。**未在真实 AMD/DX12 上执行确认安装、真实 DmlExecutionProvider strict session、真实模型 forward、数值/性能验证；无新增 model-evidence 环境记录，DirectML仍candidate/AMD真实证据全缺，功能是否正常不保证。临时探针与结果在 ignored `temp/verify-final-other-platform.{mjs,json,out,err}`、`temp/verify-final-other-platform-python.{py,json,out,err}`。本项完成仅指用户授权的代码审阅。**

- [x] 7.6 [用户授权代码审阅结项；缺目标平台/架构设备未实机验收，不保证功能正常] 汇总指定验收者的 Linux/macOS/Windows ARM64 等平台真实证据并保持未测范围明确未验证
  - **Scope:** `runtime/vision/model-evidence.json`、`docs/vision-models.md`、`docs/vision-runtimes.md`；真实资产仅在测试机允许目录；平台证据含 Windows ARM64（`win32-arm64`）托管 CPU target 的自包含安装/推理验收，以及 Linux x64/aarch64、macOS 15+ arm64 等实际可得平台
  - **Out（2026-12-26 用户授权后的验收口径修订）:** 原禁止外推规则继续有效：不由Windows x64单机/纯单测/fake推断其它OS/架构真实通过，不把非官方wheel/系统自备库列入托管，不把未实测硬件显示verified或把fake-only写成实际包已验；Windows ARM64只有lock中`win_arm64` wheel或x64测试通过不算实机验收，不把macOS14写成托管支持，不改默认基础OpenCV5.0.0.93 venv。原真实证据要求仍是目标且目前全部缺失；用户明确授权在无目标设备时以验收代码/配置/锁定清单/文档审阅及本机纯契约测试结项，必须醒目标注缺设备未实机验收、功能正常不保证，未测平台继续unverified而非真实通过。
  - **Verify:** 逐平台提交真实 OS/架构/驱动/包版本（含 OpenCV 与 NumPy）/实际 provider/运行任务/结果摘要与失败记录。**Windows ARM64 CPU 托管（本决定重点）：** 在真实 `win32-arm64` 机器经人类确认的测试根执行托管 CPU 安装/验证流程，证明 venv 自包含实际 `onnxruntime==1.30.0` 的 `win_arm64` wheel、`opencv-python-headless==5.1.0.95`、锁定 NumPy；runtime smoke 成功且实际 `CPUExecutionProvider`、cv2 基本预处理与有限输出通过；经产品路径以 `backend=onnxruntime`、`runtime=cpu`、`device=cpu` 至少执行一个已验证真实 ONNX 任务，记录 `vision_infer` 结果/实际版本/provider，并与 x64/参考输出在证据容差内；基础默认 OpenCV venv 的 5.0.0.93 未改。**其它平台：** Linux x86_64/aarch64 默认 OpenCV CPU/可得托管 CPU 或 NVIDIA CUDA、macOS 15+ arm64 默认 OpenCV CPU/受管 ORT CPU（须实际至少 macOS 15）、Linux AMD 自备 ROCm/MIGraphX（若实测）各按实际结果标 verified/unverified/unsupported；缺证据项（含无 win32-arm64 实机时）在最终矩阵列明 blocker，不由本机/其它平台外推。
  - **2026-12-26 用户授权的无设备代码验收（dsh）：** 仅作静态审阅与 Windows x64 上纯契约测试。`temp/verify-final-other-platform.mjs` 调用已构建产品退出0：CPU target 可规划 `win32-x64`、`win32-arm64`、`linux-x64`、`linux-arm64`、`darwin-arm64`（OS版本纯输入15+），拒绝 `darwin-x64`/未知/空平台；CUDA只规划`win32-x64`/`linux-x64`，拒绝Windows ARM64、Linux ARM64、macOS；DirectML只规划`win32-x64`。所有成功计划经`validateRuntimeInstallPlan`、required packages/direct/官方files.pythonhosted URL/SHA256形状检查，全部包均有对应平台wheel；必需CPU/托管包均固定ORT（CPU1.30.0；CUDA1.30.0；DirectML1.24.4候选）+OpenCV headless5.1.0.95+NumPy2.4.6。实际检查到win32-arm64的ORT cp311/312/313 `win_arm64` wheel及OpenCV `cp37-abi3-win_arm64`；Linux x64/aarch64为`manylinux_2_28`相应x86_64/aarch64；macOS arm64 ORT最低`macosx_14_0_arm64`而OpenCV为`macosx_15_0_arm64`。纯计划macOS gate接受`15`/`15.0`/`15.1.2`/`26.0`，拒`undefined`/空/`14`/`14.6.1`/`13`/`unknown`/`-1`；确认token篡改/过期/跨plan拒绝。相关既有Vitest runtime/UI/RPC 10文件72通过、Python runtime/config烟雾套件退出0（2条件跳过）；`temp/verify-final-other-platform-python.json`只声明配置解析非实际执行。**没有在Windows ARM64、Linux x64/aarch64、macOS15+ arm64或ROCm/MIGraphX机器上运行安装器、下载安装目标轮子到真实平台、执行runtime smoke、启动worker、创建真实session或forward、读取驱动或GUI；无新增model-evidence环境记录，不保证这些平台功能正常，不能把本项勾选写成硬件verified。**本项完成仅指用户授权的代码审阅结项。

- [x] 7.7 [条件验收] 在可得自备隔离环境验证真实兼容 ORT plugin EP 的注册、设备选择、真实 forward 与注销
  - **Scope:** `runtime/vision/model-evidence.json`、`docs/vision-runtimes.md`、`docs/vision-custom-backend.md`（仅证据/限制文档；发现生产缺陷回2.11/2.12的 RED 阶段修复）
  - **Out:** 不分发/自动安装插件或改用户 venv；不把 fake API mock 或只列 provider 当真实包验收；无合适公开包/设备时不得伪造 verified或勾成真实通过。
  - **Verify:** 若用户自备隔离环境有真实采用 ORT plugin API 的兼容包（候选如 `onnxruntime-ep-openvino`，以实际可装公开版本为准），经 owner-only显式 profile 注册并从实际 device 列表选定 epName/vendor/type，以 strict session 跑产品路径真实模型输出、确认回执实际 ep_name/device/provider，结束后注销且无残留；记录包名/版本/OS/设备/命令/输出摘要并标相应范围 verified。若不可得或失败，记录可复现 blocker/错误并将证据标 `fake-only/UNVERIFIED`，更新文档/UI限制为前提；完成真实成功或如实降级记录后才可勾选，不扩大承诺。
  - **严格真实验收通过（dsh，2026-12-26）：** Windows x64 Intel i7-12700H CPU，scratch venv `temp/strict-accept-20261226/plugin/venvs/ovep190`（Python 3.13.13、ORT 1.30.0、`onnxruntime-ep-openvino==1.9.0` 官方 win_amd64 wheel SHA-256 `b972a7f4f8fe1221b51aab8b4caf05b64a88e281e78455357b116eae0d44ddd2`、NumPy 2.4.6、headless OpenCV 5.1.0.95）。原 wheel 注册先触发本机 OpenCL native crash；仅在自建 scratch venv 移开可选 GPU 子插件后验证包的 CPU 设备，不改用户环境。产品 `createVisionDispatch → createVisionManager → 真实 worker` 的 owner-only `ort-plugin`（绝对库 `onnxruntime_providers_openvino_plugin.dll`、`registrationName=openvino_ep`、`epName=OpenVINOExecutionProvider`、`deviceSelector={epVendor:Intel,ordinal:0}`、`options={}`）成功 `ok=true`，实际 `provider=OpenVINOExecutionProvider,device=CPU:7`，top-5 分数 `0.22063841307754356/0.2056485929400026/0.16023781271985657/0.07477748670835306/0.03644773779937522`，与独立 ORT 1.30.0 CPU provider raw logits 的 NumPy 参考 `maxAbs=9.092834584445431e-7 ≤ 1e-5`。修复后 raw worker 热 retire 三次（均实际 plugin provider）再 shutdown，明确注销缓存自有注册且 `exit code=0`、stderr 空；最终产品 dispose `stopped/alive=false/inFlight=0/restarts=0`。原始回执/命令/日志在 ignored `temp/strict-accept-20261226/evidence` 并登记 `runtime/vision/model-evidence.json`；只签该 CPU plugin 设备/模型/adapter，不签 GPU、其它 EP/平台或分发安装。

- **重开记录（2026-12-26，用户要求严格真实验收）：** 用户明确不接受降级结项并要求重开本项。完成条件改为真实兼容 plugin EP 的注册、实际设备选择、真实 forward 与成功后注销；原 a7 降级检查只保留为历史 blocker，不再作为本项通过依据。实现若被证明有缺陷回 2.11/2.12；第三方包自身不兼容保持 blocker，不改规格或用 fake/mock 代签。本项在真实证据齐全前保持未勾，证据标 `fake-only/UNVERIFIED`。
- **历史降级记录（dsh a7，2026-12-25T18:09:08Z–18:09:10Z；已撤销完成状态）：** 条件验收已执行真实可得包尝试。公开 PyPI `onnxruntime-ep-openvino==1.9.0` 的 `win_amd64` wheel（SHA-256 `b972a7f4f8fe1221b51aab8b4caf05b64a88e281e78455357b116eae0d44ddd2`）被下载到 `temp/test-artifacts/accept-ep-wheel/`，在一次性隔离 `temp/test-artifacts/accept7x-ep-venv` 安装 `onnxruntime==1.30.0` CPU、NumPy2.4.6、OpenCV headless5.1.0.95 与该 wheel；实际包 README 的 `register_execution_provider_library('openvino_ep', get_library_path())` 调用即原生 access violation `0xC0000005`，退出 `-1073741819`，在现有只读 yolo venv 解包复验同样复现。宿主产品显式 `ort-plugin`（`registrationName=openvino_ep,epName=OpenVINOExecutionProvider`，隔离配置）请求返回 `vision_worker_crashed`，`evidence.exitCode=3221225477`，worker stopped/restarts=1，无实际设备/provider/forward/注销成功证据；未改用户 venv。按本项“失败记录+降级标 fake-only/UNVERIFIED+文档限制”路径曾勾选，但不得展示为真实 plugin verified/supported；真实 forward/注销仍 UNVERIFIED，上游兼容性 blocker 保留。

- [x] 7.8 [条件验收] 在可得真实自备 cv2 构建上验证非默认 DNN target/profile 探测、显式 forward 或限制
  - **Scope:** `runtime/vision/model-evidence.json`、`docs/vision-custom-backend.md`、`docs/vision-runtimes.md`（仅证据/限制文档；发现生产缺陷回2.5/2.6的 RED 阶段修复）
  - **Out:** 不为验收自动构建/安装/改用户 OpenCV，不把 pinned CPU wheel/fake capabilities 当非 CPU target 证据，没有真实自备构建时不得标 verified；不要求维护/分发该构建。
  - **Verify:** 若可得用户拥有的真实自备 cv2 构建且实际报告非 CPU DNN target/engine/backend，使用 owner-only显式 OpenCV executionProfile 经产品 worker 加载并真实 forward，回执实际 cv2 版本/engine/backend/target、provider=null、设备/输出与范围证据，证明未回退默认 CPU/ORT；记录命令与环境摘要并按范围标 verified。若没有可用构建，记录尝试/不可得并标 `fake-only/UNVERIFIED`、文档只承诺探测入口并要求显式选择失败不回退；完成真实成功或如实降级记录后才可勾选。
  - **严格真实验收通过（dsh，2026-12-26）：** 用户批准隔离 scratch 准备依赖后，官方 OpenCV 5.1.0 源码+配套 contrib `cudev` 仅在 ignored `temp/strict-accept-20261226/opencv` 用 MSVC/Ninja、`WITH_CUDA=ON/WITH_CUDNN=ON/OPENCV_DNN_CUDA=ON/CUDA_ARCH_BIN=8.6` 自编（官方 NVIDIA nvcc 12.9.41 + PyPI CUDA12.9/cuDNN9.29 runtime；`cv2.cp313-win_amd64.pyd` 69,830,656 B）；真实构建装于自建 `installs/cuda5-venv`，未改系统、默认基础 venv、托管 runtime、yolo venv、活动配置或发行物。独立探针 cv2 5.1.0：CUDA devices=1、`ENGINE_OPENCV=1`、`DNN_BACKEND_CUDA=5`、`DNN_TARGET_CUDA=6`，CUDA targets `[6,7]`，build info `NVIDIA CUDA YES (12.9, CUFFT CUBLAS)`、`cuDNN YES 9.29.0`、`ONNX Runtime NO`。较早自编 4.12.0 没有 `ENGINE_*`，显式 profile 被如实拒绝，不算通过。最终真实产品 worker 用显式 `{schemaVersion:1,kind:opencv,engine:opencv,backend:cuda,target:cuda}` 返回 `ok=true,warnings=[]`，`execution={backend:opencv,engine:opencv.dnn,target:cuda,device:cuda,provider:null,dtype:float32}`，cv2 5.1.0/NumPy 2.4.6、`onnxruntime:null/onnxruntimeInstalled:false`，raw output 1000 float32/4000 B，top-5 类 834/457/652/667/451 分数 `0.2207023676067421/0.20663723812178203/0.1598492028608579/0.07487788464783446/0.03647332603904616`。独立 direct cv2 CUDA forward 同构建 raw logits 经 NumPy float64 softmax/top-k 与产品概率逐项完全一致（`maxAbs=0.0 ≤ 1e-6`）；同构建 CPU control 的 raw logits 全部 1000 个不同（maxAbs=0.013308525085449219），softmax 对产品 maxAbs=0.0009868790158406582，排除 CPU 回退；`nvidia-smi` 采样显存基线600→峰值810 MiB（+210），窗口内GPU利用率1–2%，运行后回落666 MiB，仅佐证硬件活动非性能宣称。原始回执、独立 raw `.npy`、对比、构建及遥测在 ignored `temp/strict-accept-20261226/evidence` 并登记 `runtime/vision/model-evidence.json`；只签该 scratch 构建/RTX3070 Laptop/CUDA FP32 target/模型/adapter，不签 CUDA FP16、其它硬件/模型/平台或分发/托管该构建。

- **重开记录（2026-12-26，用户要求严格真实验收）：** 用户明确不接受降级结项并要求重开本项，且授权在隔离范围准备验收所需真实依赖。完成条件改为真实非 CPU OpenCV DNN target 的显式产品 forward 与回执证据；原 a7 降级检查只保留为历史 blocker，不再作为本项通过依据。只使用 owner 提供或明确授权的隔离自备构建，不改默认基础 OpenCV 5.0.0.93 venv/用户活动环境；失败或不支持留在外部 blocker，发现产品缺陷回 2.5/2.6，不用 CPU/fake/mock 代签。本项在真实证据齐全前保持未勾，非 CPU forward 仍 `fake-only/UNVERIFIED`。
- **历史降级记录（dsh a7，2026-12-26 本机盘点及产品实测；已撤销完成状态）：** 真实查询可得 cv2：默认 `.venv` `opencv-python-headless==4.10.0.84`/cv2 4.10.0、隔离 pinned headless5.1.0.95/cv2 5.1.0、自备 yolo `opencv-python==5.1.0.95`/cv2 5.1.0。三者真实 `cv2.dnn.getAvailableTargets` 对 `DNN_BACKEND_OPENCV(3)` 均仅 `[0]`（CPU），对 CUDA(5)/InferenceEngine(2) 均 `[]`；yolo OpenCL 编译标志存在但上下文初始化失败且 DNN targets 仍只 CPU。未自动构建/安装/修改 OpenCV，确认真实非 CPU 自备 cv2 构建不可得。又经宿主产品对 yolo cv2 发出真实显式 `{kind:opencv,engine:opencv,backend:cuda,target:cuda}` 请求，返回结构化 `dnn_device_unavailable`（`field=executionProfile.target,availableTargets=[]`）且 worker 保持 ready、无 CPU 回退结果。按本项“不可得记录+标 fake-only/UNVERIFIED+仅承诺探测入口/显式拒绝不回退”路径曾降级勾选；非 CPU cv2 verified/forward 仍 UNVERIFIED，条件 blocker 保留。

- [x] 7.9 完成交付前人工复核、未验证范围、许可通知与归档材料确认 — 已验收签收（用户授权，2026-12-26）
  - **Scope:** `openspec/changes/add-general-yolo-runtimes/tasks.md` 的按证据勾选、`runtime/vision/model-evidence.json`、`docs/vision-models.md`、`docs/vision-runtimes.md`；实现证据/日志/权重摘要仅放共享或本地忽略目录
  - **Out:** 不在用户 review/verify 前自行归档或勾选无真实证据任务，不把文档完稿当代码/硬件验收通过，不把条件验收 fake-only 写成 verified，不提交权重/runtime/lib/凭据。
  - **Verify:** 最终报告逐条引用测试命令/退出码、5.14 与 7.2–7.8 实际证据或未验 blocker（含 Windows ARM64 托管 CPU 是否实机验证、macOS 15+ 范围）、每项 WARNING 修订落地状态、许可证/第三方通知人工复核结论（ORT MIT、OpenCV 5.1.0.95 Apache-2.0、NVIDIA/DirectML 条款分列）和残余风险；另结合合流后的集成回归确认跨 change 边界：既有 `vision_*` 经原 host-local 入口可独立调用且未引入建模预设／任务账本／Invoker 依赖，`vision_detect` 未被撤销，DNN 只提交了 vision 增量和必要接线，共享生成物已按最新基线重生成且没有覆盖并行建模重构的改动；该人工门不替代 3.19/3.20 的先行自动化边界断言；用户/审查者确认后 `openspec validate --strict` 通过且归档后主 specs 无冲突；未过门项不勾选、不归档。
  - **最终人工验收签收记录（dsh，2026-12-26，用户 m01562 条件授权）：** 在本机 Windows 11 x64 已安装的 DSH 桌面插件中经 computer use 打开已启用插件详情、启动 Blender 4.2.23 LTS（默认未保存场景）并确认真实链路。最终 `blender_session doctor` 为 `ok=true`、Gateway/addon connected、protocol13、bpy 真实往返；attach、inspect/help、catalog、视口 `blender_see` 768x768 PNG（SHA-256 `bc656553c270f61e056e7b8c3059c961d8410e5e654374c4b8c00a3d3abf67bf`）通过。`blender_py` 实际在内存创建4顶点4面可见网格并清理，`before/after=[Camera,Cube,Light], restored=true`，未保存或修改用户项目。默认视觉安装先在真实产品暴露空/损坏 `install.lock` 永久 `lock_malformed`（旧中断 venv.tmp 无法恢复）；修复获锁后又实测发现产品生成的 `--hash` 被缩进为孤立选项，pip `--require-hashes` 三次拒绝。两处按失败回归→修复验证：陈旧空/截断锁超过30秒写入宽限期才原子隔离为 `install.lock.malformed-*` 并保留原始字节，新锁宽限期仍 fail closed；requirements 每包所有 SHA-256 同 requirement 行。真实产品安装器随后隔离原0B锁、清旧tmp、一次安装成功：`ready, hashVerified=true, attempts=1, error=null, cv2=5.0.0, numpy=2.4.6`，实际 worker Python3.13.13。许可复核再次发现真实 `THIRD_PARTY_NOTICES.md` 与 licenses 把宿主 Python 错记为 PBS3.13.18；按RED→GREEN修为探针读取实际 `sys.version_info`，状态/许可/notices 三处一致，`pythonOrigin=detected`，下载 fallback 才标 `python-build-standalone`，恢复时重新探测并保留来源；最终实装文件与真实live status均 Python3.13.13 PSF-2.0 detected，`pythonVersion` 不再为 null。修复后实际 `vision_analyze` 对本地227x227真实测试图成功返回颜色/清晰度/前景/轮廓/直线；实际 `vision_selftest` 的 import、synthetic_ops、contours、ecc、flow 五项通过，唯一 dnn 项如实 fail `vision_model_unconfigured`（共享 models 只有原始 yolo26 权重，无 `models.yml` 或 `model.json`；保留为未配置/未验证，不伪称 GPU/DNN 推理通过）。受影响安装器/共享锁回归两文件37 passed，三层新行为均有先红证据；OpenSpec 严格校验原5条超长 requirement WARNING 只做叙述搬到已有/新增场景的等价整理，`openspec validate add-general-yolo-runtimes --strict --json` 实际退出0、`valid=true,issues=[]`。忽略目录 `local-workspace/final-acceptance-20261226/evidence/` 保留原始状态、失败/修复证据、许可通知、截图等；最终 `npm run gate` 实测摘要见 7.1 与交付记录。人工复核结论：真实修复后本机已安装默认路径与核心插件交互正常，许可通知与实际安装一致；实验性 DNN 模型推理未配置不签通过，7.5/7.6 无实机仍不保证功能正常，7.7/7.8 仅登记范围；不归档、不合并，推送待最终门。
  - **验收员工记录（dsh a7，2026-12-26）：** 本项保持未勾、不归档。已提供可交付素材：最终实现提交 `10921f28` 与 PR #142；7.4 独立自备 CUDA 复核通过；7.7／7.8 已执行真实尝试并降级为 `fake-only/UNVERIFIED`；7.3 管理 CUDA 安装尚未获人类确认，7.5 AMD/DX12 与 7.6 其它平台/Windows ARM64 无相应实机。仍需人类/审查者逐条复核最终报告、第三方许可通知 `runtime/vision/assets/THIRD_PARTY_RUNTIME_NOTICES.md`（ORT MIT、OpenCV5.1.0.95 Apache-2.0、NVIDIA/DirectML条款分列）及残余风险，确认是否接受 fake-only 条件项、是否归档、是否合并；员工不自行确认这些人工门。
