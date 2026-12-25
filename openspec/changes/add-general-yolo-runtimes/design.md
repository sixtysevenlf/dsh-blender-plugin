# Design

## Context

- 需求与取舍见 [proposal.md](proposal.md)，可观察契约见 `specs/blender/vision-models/spec.md`、`specs/blender/vision/spec.md`、`specs/blender/vision-runtimes/spec.md` 与 `specs/blender/plugin-home/spec.md`。本文只决定如何实现，不重述范围。
- 当前 worker 由 `cv2.FileStorage` 读取 `models.yml`，`ModelEntry` 只有一个 `model` 路径、图像宽高/mean/scale/rgb 与 `postprocessing: yolov5`；`detect.py` 固定 letterbox/blob/单输出解码。`inference/opencv.py` 只做 CPU FP32 单输入无名 forward，`onnxruntime.py` 只取一个首选名称、强转 float32，且两份 provider 列表不一致。
- 宿主 `runtime/vision/installer.ts` 管基础 OpenCV venv，`runtime-config.ts`/`manager.ts` 管 profile 私有 `runtime.json` 与两阶段 worker 切换；`models.ts` 只是会重新扫描目录的建议性快照。DSH 设置卡与 owner-only `/dsh-blender` RPC 已有 probe/apply 模式。
- 默认基础 OpenCV venv 固定 `opencv-python-headless==5.0.0.93`（`cv2 5.0.0`）：隔离探测只见 OpenCV DNN CPU target、ONNX/TFLite/TensorFlow/OpenCV IR loader 入口且无 `registerLayer`；官方 PyPI 包 CPU-only，5.1 又移除 classic engine/TensorFlow importer，所以默认 OpenCV DNN 路径与既有模型/格式证据不随本修订升级。另一方面，5.0.0.93 没有 Windows ARM64 wheel，不能满足托管 ORT venv 自包含 `cv2/numpy/ORT` 与 `win32-arm64` CPU 目标；用户已决定把每个托管 runtime 的 OpenCV pin 改为 `opencv-python-headless==5.1.0.95`（PyPI 官方提供 `cp37-abi3-win_arm64` 等 wheel）。ORT 是可选独立包，查询日主线 1.32.0，本计划托管锁定的是经调研的 1.30.0 或独立 DirectML 1.24.4；托管 ORT pin 不变。
- 既有本机 RTX 3070/ORT 1.30/YOLO26x 证据只覆盖一个 NVIDIA ONNX 路径；AMD、Linux、macOS、真实多任务与其它格式都需要各自验收。调研记录在工作区 `local-workspace/dnn-generality-and-runtimes-recon-2026-12-23.md`，不是运行时输入或随插件分发。

## Goals / Non-Goals

**Goals:**

- 用一套可版本化的描述/适配/执行边界同时承接多任务与多格式；旧 YOLOv5 只是 legacy 描述和检测 adapter，不再是系统中心。
- 让 OpenCV CPU 默认路径无新增安装负担；把 ONNX Runtime 做成可控、可审计、可测试的托管加速层，同时让用户自备 runtime/EP 真正可用。
- 将支持声明、可执行能力和实测证据分开；任何新增任务/格式/后端都可独立测试与替换。

**Non-Goals:**

- 不建设通用 Python 插件执行器或让 YAML/JSON 带代码；adapter 扩展是仓库受审代码，runtime plugin profile 只加载用户显式配置的运行库。
- 不在本期实现 OCR/语音/VLM/生成/深度/图像复原等全部语义；先交付可复用核心和有代表性的多任务 adapter，未实现任务不伪造规范化结果。
- 不让托管安装器管理全部 EP，也不把托管 pin、许可审核或性能承诺施加给用户自备环境。
- 不做模型导出/训练/权重市场，不把默认 OpenCV pin 从 5.0.0.93 升到 5.1，不改托管 ORT pin，不重分发第三方库/权重；只把托管 ORT venv 的随附 OpenCV 固定为 PyPI 官方 5.1.0.95。

## Decisions

### 1. 新模型用版本化纯 JSON manifest，旧 `models.yml` 只走 legacy 桥

在共享 `vision/models/` 下，新模型采用自包含目录：目录内放 `model.json`（精确文件名）及 manifest 引用的模型/标签/配置普通文件。发现器只递归查找 `model.json`，不靠模型扩展名决定是否注册；未声明的常见模型文件最多列为候选提示。manifest 与引用路径相对 manifest 目录解析且必须仍在共享 models 根内，拒绝绝对路径、`..`、URL、symlink 与非普通文件。v1 硬上限：每个 `model.json` ≤262,144 字节且最多引用 32 个普通文件，每个引用文件 ≤4,294,967,296 字节，单模型引用文件合计 ≤8,589,934,592 字节，共享根最多发现 256 个 `model.json` 候选；宿主与 worker 一致执行这些边界，任一超限（含候选数）显式返回 `vision_model_unconfigured` 并带实际规模与上限，不静默截断、不跳过候选。

`schemaVersion: 1` 的声明分为以下组，未知版本或未知字段错误：

| 组 | 语义 |
| --- | --- |
| `id` / `version` | 模型稳定 id（沿用现有 id 正则）、用户可读版本；全局重复 id 报冲突，避免隐式覆盖 |
| `format` / `files` | 格式与按角色命名的相对文件，如 `model`、`weights`、`config`；格式 loader 校验必需角色 |
| `task` / `adapter` | 任务名与 `{id, version}`；必须同时匹配已注册 adapter 及其声明支持的任务 |
| `io` | 命名 `inputs`/`outputs`，每项含 `name`、`dtype`、`layout`、`shape` 或有限动态范围、语义 `role`；输出角色供 adapter 校验 |
| `preprocess` | adapter 定义的结构化图像/张量准备，例如 resize/letterbox、颜色顺序、宽高、mean/std、输出 layout/dtype；不是任意公式 |
| `params` | adapter schema 定义的有界数值/枚举默认值，如阈值、top-k、NMS、归一化、labels 解释；请求只可覆盖声明的运行选项 |
| `assets` | 可选标签/调色板/参考文件角色，如 `labels`；按 adapter 校验格式/数量 |
| `requires` | 声明所需 OpenCV/ORT 能力、engine/backend/target、平台或 dtype；只用于选中环境前检查，不等于已验证证据 |

执行时规范化成内部 `ModelDescriptor`。`models.yml` 仍是旧格式，由 legacy 解析器用 `cv.FileStorage` 读取并构造同一内部描述（`task=object_detection`、adapter `detect.yolov5_raw@1`）；新 manifest 只由 Python 标准库 `json` 严格解析，不混写两套语法，不自动把旧 YAML 改写/迁移成新文件。

**职责边界：** worker 的纯数据 manifest 校验是语义权威；宿主只做有界的 `model.json` 路径/顶层摘要发现供状态/诊断，不在 TypeScript 重写 adapter 校验或执行模型。`vision_status` 可展示宿主扫描的候选与最近一次校验/worker 返回的模型元数据；未经校验只能显示 `unchecked/unverified`，实际调用由 worker 再验证。这样不新增宿主 YAML/代码依赖，也不让陈旧状态被当执行授权。

备选：把新模式继续塞进 OpenCV FileStorage YAML。嵌套命名字段、版本/未知字段拒绝和动态范围在 FileStorage 上别扭且绑定 cv2；通用 JSON 更简单。备选二：把所有字段放中央索引。它需要额外并发合并与冲突恢复；自包含目录天然由用户复制/版本管理，只需唯一 id 规则。

### 2. 格式 loader、执行 runner、任务 adapter 是三个独立扩展点

| 层 | 输入/职责 | 不负责 | 扩展方式 |
| --- | --- | --- | --- |
| 格式 loader | 把 descriptor 的声明文件读取为 OpenCV `Net` 或 ORT session 前的文件绑定；报告当前构建支持哪些 loader | 输入缩放/颜色、输出语义、device 选择 | OpenCV loader 表按固定版本注册；ORT 仅 ONNX；新格式需能力证据 |
| 执行 runner | 探测实际能力、加载、命名输入前向、选择输出、返回原始输出数组与 execution receipt | 阈值/top-k/NMS/坐标还原/labels | `OpenCVRunner` 默认；`OnnxRuntimeRunner` 可选，仅换引擎 |
| 任务 adapter | 校验 manifest 参数/roles，准备命名输入，解码/后处理、多步编排、规范化结果与产物 | import/安装 runtime、修改模型文件 | `AdapterSpec` 注册项+纯 NumPy 代码+fixtures |

**runner 内部接口（设计契约）：** `probe() -> RuntimeCapabilities`、`load(descriptor, resolvedRuntime) -> LoadedModel`、`infer(handle, namedInputs, requestedOutputs) -> NamedOutputs+ExecutionReceipt`、缓存失效/关闭。`RuntimeCapabilities` 至少含实际包版本、可加载格式、实际构建报告的后端/target/engine 与可用 provider；`LoadedModel` 保存实际输入/输出元数据；不把 provider 广告当验证结果。实现可用 Python `Protocol`/dataclass，测试注入 fake runner，不要求跨语言共享类。

**OpenCV runner：** 默认 pinned CPU wheel 用现有受信任基础解释器，不 import ORT；按 `format` 调对应 `readNet*`，加载失败保留格式/后端上下文。默认 engine/backend/target 明确为 pin 下 CPU FP32；高级自备 cv2 时先把用户给定 engine/backend/target 名称映射到该版本实际枚举，再探测是否可用，不跨 5.0/5.1 复制数字枚举。命名多输入用 `setInputsNames`/带 names 输入与选中输出 API，只有在目标版本/fixture 实测过的路径才宣称支持；当前不支持的自定义 layer/未声明 dtype/超范围 shape 显式失败，不 `try` 多种猜测布局。上述 OpenCV runner 与能力枚举只在默认基础 venv 的固定 5.0.0.93（或自备 cv2 高级 profile）上使用；托管 ORT venv 随附的 cv2 5.1.0.95 不注册为 OpenCV DNN runner/profile，只用于读图、预处理等 worker 依赖，避免把 5.1 已移除的 classic engine/TensorFlow importer 或枚举差异带入 ORT 路径。

**ORT runner：** 仅接受 `format=onnx`。只有用户显式选择 `backend=onnxruntime` 且解析到已验证/自备环境时懒加载；默认 OpenCV 路径的进程模块表不得出现 ORT。标准 built-in EP 由实际 provider 列表和显式 profile 决定；显式 GPU/plugin 不以 CPU session 冒成功，使用该版本可用的 strict 设置避免构造时静默回退，若旧自备包不支持该设置则记录能力限制并仍以实际首选 provider+真实推理证据判断，不能只信构造成功。托管或自备 ORT 使用 CUDA 等 pip 安装的原生运行库时，worker 必须在当前隔离解释器内、创建 session 前通过 ORT 公开的 `preload_dlls`／loader 接口或等价只读 DLL 目录登记让已安装库可见（覆盖 Windows NVIDIA wheels 放在 `site-packages/nvidia/...`、默认不在 PATH 的布局），只加载该环境已有库，不修改 venv/PATH/系统配置、不安装驱动或运行库。DLL 预加载成功不是 GPU 成功证据；显式 GPU 仍以实际 session 首选 provider 与真实前向为准，加载/注册失败返回结构化 `dnn_device_unavailable` 并带脱敏原因，绝不在回落 CPU 的 session 上执行推理。`disable_fallback` 只能防 EP 初始化失败后的自动重试，不能保证每个节点都在 GPU；回执声明实际首选 provider 与验证范围，不声称全图 offload。ORT 1.30.0 的 Python `SessionOptions` 若不暴露 `disable_fallback`，须如实记录该能力限制，并采用调用前验证请求 provider 是否在真实可用列表、隔离捕获原生诊断及创建后核对实际首选 provider 等防护：显式 GPU 不能通过错误 provider/options 得到 CPU 成功，仍须得到含请求/实际/可用 provider 与 ORT 原始失败原因摘要的 `dnn_device_unavailable`。worker 的 JSON-lines stdout 只属于协议帧；ORT/CUDA/cuDNN 在 import、DLL 预加载、session 构造或前向期间写到原生 stdout/stderr 的警告、`EP Error` 与回退提示不得进入协议通道，只能有界收集、脱敏并写入 worker 日志或结构化错误 details，不能因此变成 `vision_protocol_error`。安装验证/运行 smoke 与生产 worker 对同一托管目标必须采用同等原生库加载契约，smoke 单独预加载不能掩盖实际 worker 无法加载。

**dtype/形状：** runner 读取实际 session 输入元数据并与 manifest 的 dtype/shape 核对，名称与动态范围不符在执行前失败。基线支持以实际 Pin/fixtures 验证的 FP32 为主；其他浮点类型只有 manifest 声明、runner 与真实模型证据同时满足时启用，转换只发生在输入边界并记录，不无条件 `np.float32` 也不凭模型名猜 FP16。v1 单次 runner forward 选定的全部原始输出张量合计必须 ≤16,777,216 个元素，且按实际 dtype 计算的原始字节数合计 ≤67,108,864（64 MiB）；先按元数据/形状检查规模再复制为可解码 NumPy 标量/数组，恰达上限合法，任一超限返回 `vision_output_too_large`（带 task、输出角色、实际规模与预算），不截断内部结果冒充完整，也不因后续转换、降采样或产物编码变小而放宽。NaN/Inf 非有限值或输出缺失仍按任务错误显式失败。

**模型缓存与热失效：** worker 的共享缓存键由已解析 runtime 身份、manifest 内容摘要及引用资产的 `(size,mtime_ns,fileId)` 组成；manifest/labels/调色板等小文件每次校验内容 SHA-256，权重文件在首次加载与元数据变化时计算 SHA-256 并核对证据身份。`vision_infer`、legacy `vision_detect` 与新自检共用已解析配置，但各自语义不变；宿主 `models.ts` 的目录快照仍只是建议信息。每个新请求进入执行前必须先刷新当前 manifest/引用文件指纹，不能只依赖 `vision.model` 或 snapshot revision：指纹未变复用已验证缓存；文件内容变化得到新键、重新严格校验并按新描述加载；manifest 被删除或损坏时新请求返回确定的模型错误，绝不回退旧缓存。已开始的请求持有旧 loaded handle 的引用，归零后才关闭并回收旧缓存，下一个请求无需重启 worker。测试用真实临时 manifest/label 文件内容与 mtime 变化、同内容重写不误失效以及旧请求并发持有旧 handle 两类路径，不只测 fake cache 方法。

### 3. adapter 以稳定任务契约注册，首批实模落地多任务

每个 adapter 注册项声明 id/version、task、接受的输入/输出角色、预处理 schema、params schema、结果 schema 与实现入口；实现分为 `preprocess(descriptor, request) -> named inputs + inverse transform context` 和 `decode(descriptor, outputs, context, options) -> task result`，需要多步的专用 adapter 可在内部多次调用同一 runner。decode 为纯函数或可注入纯计算，便于 golden 单测；文件产物写入由 worker 的受限 helper 负责。注册表是代码常量，manifest 只能引用，不加载动态入口。托管 ORT 路径与默认 OpenCV 路径共享 adapter 代码，但分别运行在 cv2 5.1.0.95 与 5.0.0.93：预处理/解码不得依赖仅在某一版本存在的 removed API 或私有符号，两个环境的真实兼容性分别验证。

首批内置 adapter（id 名称稳定，version 从 1 起；具体已验收模型记录在兼容矩阵，不以 adapter 名字本身宣称某 checkpoint 可用）：

| adapter id / task | 输出角色与处理 | 首批模型/证据方向 |
| --- | --- | --- |
| `classification.topk@1` / `classification` | 单个 logits 向量（按声明 layout 处理 batch=1）→数值稳定 softmax→按 score/id 排序的 top-k；v1 请求缺省 5、允许整数 1..50，manifest 可声明更紧的默认值/上限但不得超过 50；labels 可选 | 固定默认 5.0.0.93 CPU 上跑通至少一个 OpenCV Zoo/官方公开 ONNX 图像分类权重与参考 softmax/top-k |
| `embedding.pooled_vector@1` / `embedding` | 取声明的最终特征/embedding 输出（或明确池化角色）→校验维度/有限值→可选按参数 L2 归一化；回执含 dimension/normalized/mode/truncated。维度 ≤4096 时 `mode="inline"` 返回完整 `values`；>4096 且在原始张量预算内只写完整小端 float32 `.f32` 产物，`mode="artifact"`，省略 `values`，回执含实际完整维度、归一化、路径/字节数/SHA-256，绝不截断或给部分向量；超过原始输出预算统一 `vision_output_too_large` | 官方公开图像 embedding/特征模型；同任务 OpenCV CPU，若额外 ORT 验证则独立记证据 |
| `detect.yolov5_raw@1`（legacy alias `yolov5`） / `object_detection` | 保留现有 objectness×class、letterbox 反变换、class-aware NMS、maxDetections 与 counters 数值；旧 `vision_detect` 薄包装走它 | 旧 `models.yml` YOLOv5 回归 golden；YOLOv5 仅作此输出契约，不再定义系统范围 |
| `detect.yolo_anchor_free@1` / `object_detection` | 无 objectness raw，如 (1,4+C,N) 或显式转置；验证 C/输出元数据，不自猜转置；cxcywh→xyxy、conf、class-aware NMS、counters | 至少一个官方 YOLOv8/11/12/26 系列实际导出；具体版本/布局只按实测写入矩阵，不预先承诺九代全支持 |
| `detect.yolo_end2end@1` / `object_detection` | 端到端已选框 x1y1x2y2/score/class，仅阈值/类别合法/排序/限额，不再重复 NMS，明确 `nmsApplied=false` 与候选计数 | 至少一个官方 YOLOv10/YOLO26 NMS-free 或等价端到端 ONNX 导出 |
| `detect.boxes_postprocessed@1` / `object_detection` | 面向官方模型已经输出/后处理为框列表的明确合同：校验输入预处理/颜色/尺寸与输出角色、阈值/合法类别/坐标映射；若声明已做 NMS 则只排序/限额不重复处理，否则显式按参数 NMS，并记录 `nmsApplied` 与候选计数。不是任意 detector 的兜底，也不复用 YuNet 专属解码 | 至少一个公开官方非 YOLO 检测器实模通过；具体模型/导出由真实证据选择并入矩阵，adapter id/version 固定 |
| `semantic_segmentation.argmax@1` / `semantic_segmentation` | logits→类别 argmax/上采样/调色板，返回类别面积/bbox 等摘要与有界 mask 产物引用；小固定测试可返回小数组但不得回传整图大数组 | 至少一个 OpenCV Zoo/官方公开语义分割 ONNX（例如 PP-HumanSeg/U2Net 类候选）在固定 CPU 上通过参考 mask 容差 |
| `face.yunet_landmarks@1` / `face_detection` | 固定对官方 YuNet 多 stride 人脸/landmark 头解码为框/分数/5 landmarks，NMS/坐标还原；明确关键点坐标系与置信度阈值；不推断人脸识别/对齐或其它关键点架构。它是 YuNet 专用的人脸/关键点非 YOLO 检测路径，不复用通用 `detect.boxes_postprocessed@1` 解码；两者合同、输出角色与测试记录分别显式 | 官方 YuNet ONNX 与独立参考输出/容差；人脸识别/对齐若以后纳入必须是单独多阶段 adapter 与验收，不由检测框推断 |

首批验收选择顺序：先锁定公开权重/来源/许可/哈希与 CPU 环境，跑参考实现保存输入摘要、输出角色与容差，再实现 adapter/fixture。某条候选若无法在固定 pin 上真实运行或参考不一致，必须换合格官方候选或明确不在首批宣称；不能删规格/放宽到假数据来勾选。姿态/深度/OCR 等没在本表的任务是后续独立 adapter，不是 `vision_infer` 自动承诺。

**结果信封。** `vision_infer` 统一返回（具体字段由 `contracts/source/vision.json`/协议生成投影约束）：`ok`、`op=vision_infer`、`task`、`model {id, version, format, adapter}`、`result`（task-specific）、`execution`、`verification {level, scope}`、`warnings`、`receipt`（revision、耗时、限额信息）。`execution` 的六个键 `backend,engine,target,device,provider,dtype` 始终存在，禁止省略、添加未声明键或用空字符串冒充实际值：

| 执行器（查找名） | backend | engine | target | device | provider | dtype |
| --- | --- | --- | --- | --- | --- | --- |
| OpenCV DNN | `opencv` | `opencv.dnn` | 实际构建报告的 target 规范小写名（默认 CPU 为 `cpu`） | 实际设备标识（默认 `cpu`） | 必须为 `null` | 实际执行 dtype（基线 `float32`） |
| ONNX Runtime | `onnxruntime` | `onnxruntime` | `null`（ORT 用 provider/device 描述，不伪造 DNN target） | 选定 EP 的实际设备标识 | 实际选中且真实执行的非空 provider/ep_name | 实际执行 dtype（基线 `float32`） |

失败时回执按错误契约给出请求/实际 provider 与可用列表，不把未执行字段写成成功值。分类 items、embedding 完整内联向量≤4096 维，更高维只给产物引用；分割/生成图等大 payload 只写 profile home 允许的预览/产物目录，回执尺寸/哈希/palette/摘要。旧 `vision_detect` 返回 shapes/字段保持，不以新信封破坏客户端。

**`vision_infer` 是唯一新增公开 op。** `contracts/source/op-policy.json` 加入 host-local/read-only，`contracts/source/vision.json` 的 worker/vision op 表加入 `infer`，经生成器更新 TS/Python 协议投影与 tool-surface 计数（预期 6 工具、36 家族不变，op 239→240；以单一来源脚本输出为准）；`vision_help`、用户文档同步。旧 `vision_detect` 复用 legacy adapter/runner 内部管线但保留独立参数/结果校验。安装/卸载只在 owner-only RPC，不出现在 Agent 工具目录。

### 4. 验证是环境和模型的证据记录，不由加载成功推断

代码中只保留有意的 capability registry（格式 loader 名、adapter 注册、runtime 目标）与“已知可验证样例”的数据；不给任意用户模型写死白名单。支持矩阵是版本化元数据+验收记录：模型来源 URL/许可/权重 SHA-256、导出选项、输入摘要、adapter id/version、OpenCV/ORT 精确版本、OS/架构、engine/backend/target、实际 provider/设备、dtype/shape、参考运行库与逐任务容差、实际偏差/结果摘要。二进制大权重留在测试机共享目录，不入 git/npm；仓库保存可复现下载/校验脚本与小型 golden/evidence JSON，真实模型验收任务需要实际执行才能勾选。默认 OpenCV CPU 证据绑定 `opencv-python-headless==5.0.0.93`；托管 ORT venv 证据绑定实际安装的 `opencv-python-headless==5.1.0.95`、NumPy 与目标 ORT 版本，两类证据互不沿用。证据必须如实标明产生它的产品层次：直接调用 adapter/runner（例如 Python `infer.run`）只证明该组件在该模型/环境下的数值与结果；直接向 `worker/main.py` 发送裸 `hello`/`infer` 帧只证明该 worker 子协议。此类下层证据可保留并用于 3.x/5.x 组件验收或 5.14 的部分证据，但不能写成宿主 `vision_infer` 的产品路径验收，也不能据此勾选明确要求产品 `vision_infer` 的 5.14/7.2。产品验收须经宿主真实入口返回统一成功信封（含 `task`、`model`、`execution`、`verification`、`receipt`），并记录实际子进程/发行版本、provider、模型哈希与参考偏差；同一实现在两个入口下复用代码不替代产品路径执行。

运行时对模型显示三态：`verified` 必须匹配一条该环境组合证据（且本地真实推理成功）；`unverified` 是可加载/可尝试但无该组合证据或用户自定义；`unsupported` 是结构/加载/算子/adapter/平台硬不兼容。ORT `get_available_providers`/`session.get_providers` 只是诊断字段；托管 ready 还要目标硬件 smoke，用户模型回执的验证范围不等于保证性能或全图 GPU。

**错误码归因（新 manifest/infer 路径的权威映射）：** 同一触发只对应一个 code，细节放 `details`；旧 `models.yml`/`vision_detect` 的错误码继续遵守主规格既有语义。

| code | 唯一触发范围 | 不归入 |
| --- | --- | --- |
| `dnn_no_model` | DNN 已启用且共享目录完全没有 manifest、legacy 条目或候选模型文件 | manifest 存在但非法/缺文件属于 `vision_model_unconfigured` |
| `vision_model_missing` | 调用方给出的 id 语法合法，但不存在同 id 的已声明条目或同名候选模型文件 | 路径/URL/畸形 id 属于 `vision_model_unsupported`；id 已知但配置不合法属于 `vision_model_unconfigured` |
| `vision_model_unconfigured` | 共享根发现超过 §1 的 256 个 manifest 候选（全局触发）；或 id 可对应 manifest/legacy/候选文件，但 schemaVersion 不认识、字段缺失/未知/类型或范围错、重复 id、路径逃逸/symlink、引用文件/labels 缺失或不匹配、manifest 夹带 script/module/URL、manifest params 未知或越界，或 manifest/引用文件/合计规模超过 §1 的 v1 硬上限 | adapter id/version 不存在、格式/backend 不支持、真实 shape/dtype 不符属于 `vision_model_unsupported`；仅无 verified 证据不会报此码 |
| `vision_model_unsupported` | model 参数为路径/URL/畸形 id；manifest 合法但 format/loader 不为此构建或所选 ORT 的支持范围、adapter id/version 未注册或 task/role 不匹配、输入/输出实际 dtype/shape/算子不兼容、加载器确认模型本身不可执行 | 请求选项错误属于 `vision_input_invalid`；临时资源耗尽可重试，不能伪装成永久的模型不支持 |
| `vision_input_invalid` | 调用请求的图片路径/类型非法、含 script/provider 库路径/未知任务参数，或请求值超出 adapter schema 的请求上限 | manifest 自身参数错误属于 `vision_model_unconfigured`；图片解码后的尺寸超限仍为 `vision_image_too_large` |
| `vision_output_too_large` | 单次 forward 选定原始输出合计超过 16,777,216 个元素或 67,108,864 个原始字节（按实际 dtype 计算） | 恰达上限合法；超过内联 4096 维但仍能完整写成有界 embedding 产物不是错误 |


### 5. 托管 runtime 是纯数据目录+隔离事务安装器

新增独立宿主模块：`runtime/vision/runtime-catalog.ts`（纯数据目录）、`runtime/vision/runtime-locks/` 下按平台划分的 `cpu.json`、`cuda-windows-x64.json`、`cuda-linux-x86_64.json`、`directml-windows-x64.json`（已审 wheel 版本/哈希/官方源，可按 Python 版本列出多个 artifact）、`runtime/vision/runtime-installer.ts`（事务）、`runtime/vision/runtime-state.ts`（状态/verified 指针）、`runtime/vision/runtime-verify.ts` 与 `runtime/vision/worker/runtime_smoke.py`（真实验证）；这些宿主模块不放 worker，不让 Agent 调用。目录项字段：稳定 target id、OS/架构/设备前提、固定 ORT 包/extras 与版本、每个托管 venv 自包含的必需顶层依赖（`opencv-python-headless==5.1.0.95` 与目标 ORT）、直接/传递包精确版本、官方 wheel 文件/哈希/来源 URL、许可字段/链接、压缩大小估计、预期 provider、支持级别与证据范围。

| target id | 托管范围（只有官方 wheel、许可证与验证证据齐备才对外承诺） | 固定方案/预期 provider |
| --- | --- | --- |
| `cpu` | Windows x64/ARM64、Linux x64/aarch64、macOS 15+ arm64 中对全部锁定包都有官方 wheel 且托管 Python 3.11–3.13 可创建的架构；macOS 14 arm64 因 OpenCV 5.1.0.95 wheel 仅 `macosx_15_0_arm64` 不列托管（ORT 单独从 14 起可用），macOS x64 无 ORT wheel 不列；Windows ARM64 同时有 ORT 与 OpenCV 的 `win_arm64` wheel | `onnxruntime==1.30.0` + `opencv-python-headless==5.1.0.95` + 锁定 NumPy/依赖；`CPUExecutionProvider`；ORT MIT、OpenCV Apache-2.0 分列 |
| `cuda` | 仅 Windows x64、Linux x86_64 的兼容 NVIDIA；CUDA 13.0+、cuDNN 9.x、适配驱动门槛（调研日 R580+ 分支，以 NVIDIA 表为准）；Linux ARM64 GPU/Windows ARM64 GPU 不进首期托管 | `onnxruntime-gpu[cuda,cudnn]==1.30.0` + `opencv-python-headless==5.1.0.95` + 锁定 NumPy 及解析后的 NVIDIA CUDA runtime/nvrtc/cufft/curand/cuDNN/cuBLAS/nvjitlink lock；预期 `CUDAExecutionProvider`；ORT MIT、OpenCV Apache-2.0、NVIDIA 库各自许可单列；大小以目标 lock 合计为准（旧 ORT/NVIDIA 部分约 1.2 GiB 量级，加入 OpenCV 后重算），不含驱动/TensorRT SDK |
| `directml` | Windows x64 AMD/DX12 **待验证候选**；不把包在其它 GPU 可用当 AMD 证据。第三方 AMD 实机结果回填前不得 verified | `onnxruntime-directml==1.24.4` + `opencv-python-headless==5.1.0.95` + 锁定 NumPy；`DmlExecutionProvider`；含 DirectML.dll、sustained engineering、独立版本线；ORT MIT、OpenCV Apache-2.0、Microsoft 专有组件分列 |

不列 ROCm/MIGraphX/OpenVINO/插件 QNN/TensorRT/Apple GPU 等托管项；这仅是目录范围，自备发现与 profile 不受影响。

**两条 OpenCV 路径与 pin（本修订的核心决定）。** 默认基础 `vision/venv`（由现有 `runtime/vision/installer.ts` 与 `runtime/vision/requirements.lock` 安装）继续只固定 `opencv-python-headless==5.0.0.93` + NumPy，服务默认 `backend=opencv` CPU/FP32、legacy 路径与高级自备 cv2；其 lock、模型/格式证据（2.13、3.x、7.2）保持 5.0.0.93，不因本修订改写。每个托管 ORT runtime（`cpu`、两个 `cuda`、`directml`）是独立的 `vision/runtimes/<target>/<installationId>/` 自包含 venv，固定目标 ORT 栈 + `opencv-python-headless==5.1.0.95` + 满足两者的精确 NumPy（当前锁定 2.4.6；最终以 pip 解析与安装后 freeze 为准）。四份 lock 都必须把 `opencv-python-headless==5.1.0.95` 与目标 ORT 包列为必需的顶层安装包，numpy 继续精确锁为其依赖；每份 lock 列出相应平台的官方 wheel、SHA-256、大小、URL、Apache-2.0 许可与官方源。`validateRuntimeLock`/安装 plan 不再假设“只有一个 direct 包”，但仍只接受目录声明的固定必需包，拒绝缺 OpenCV、旧 5.0.0.93 或额外任意包。`runtime/vision/requirements.lock` 的基础 venv pin 不变。

**5.1.0.95 的 wheel 与平台交集。** PyPI 5.1.0.95 的官方 wheel 包括 Windows `win32`/`win_amd64`/`win_arm64`（均为 `cp37-abi3`；`win_arm64` 文件名 `opencv_python_headless-5.1.0.95-cp37-abi3-win_arm64.whl`，15,631,616 bytes，SHA-256 `a508c7c30815ccb5990d15427daf1397e33c850d8aab6efc3a5eaff035bebc80`），Linux x64/aarch64 的 manylinux2014 与 manylinux_2_28 变体，以及 macOS 15 的 arm64 与 x86_64 wheel。故 `cpu` 的 Windows ARM64 目标同时有 ORT 1.30.0 与 OpenCV 5.1.0.95 的 `win_arm64` wheel，满足自包含要求。平台资格必须取所有必需 wheel 的交集：ORT 1.30.0 的 macOS arm64 wheel 标签是 `macosx_14_0_arm64`，但 OpenCV 5.1.0.95 只有 `macosx_15_0_arm64`，所以托管 CPU 的 macOS 下限由 14 提高到 15（`darwin-arm64` 平台标识保留，但 plan 必须按实际 OS 版本拒绝 macOS 14 及更旧；macOS x64 仍因无 ORT wheel 不列）。Linux 继续受 ORT 的 manylinux_2_28 门槛约束；OpenCV 同时提供 manylinux_2_28 变体。OpenCV 5.1.0.95 声明 Python ≥3.9 需 `numpy>=2`，当前锁定 2.4.6 同时满足 ORT 与 OpenCV；锁定文件与确认清单应重新解析/重算，不得沿用旧 lock 大小或依赖假设。

**5.1.0.95 在托管 venv 中的职责边界。** 它只随托管 ORT venv 安装，供 worker 的读图、颜色/尺寸预处理、标签/legacy FileStorage 等共享代码使用；`backend=onnxruntime` 的执行仍只经目标 ORT，回执的 engine/provider 仍按 §3 六键规则。托管 venv 中的 cv2 不是第二个默认 OpenCV DNN 后端，也不得作为 `executionProfile.kind=opencv` 的 target：OpenCV profile 仍仅在 `vision.venv` 非空且 `backend=opencv` 时有效。5.1 已移除 classic engine 与 TensorFlow importer，因此 ORT 托管路径不得依赖这些 API，也不能把该 venv 宣传成支持 TFLite/TensorFlow/OpenCV IR 的 OpenCV DNN 环境；上述格式仍只在默认 5.0.0.93 OpenCV 后端按既有证据提供。共享 runner/adapter 代码须同时在 cv2 5.0.0.93（默认 OpenCV 路径）与 5.1.0.95（托管 ORT 路径）下通过各自的真实兼容性验证，不能用 5.0 的证据代替 5.1，也不能把 5.1 的结果回写到 5.0 基线证据。

**隔离布局。** 基础 `vision/venv` 仍只放 `opencv-python-headless==5.0.0.93`+NumPy（不含 ORT）。托管 ORT 放共享 `vision/runtimes/<target>/<installationId>/`，每个为自包含 venv：`opencv-python-headless==5.1.0.95`/精确锁定 NumPy/目标 ORT 栈与其锁定的全部传递依赖。两者互不借用、互不覆盖包。状态在共享 `vision/runtime-install-state.json` 独立 schema/版本；每目标可保留旧 verified id，原子指针只指向完成验证的目录。日志 `vision/runtime-install.log` 脱敏。成功安装不自动改 profile `runtime.json`。本修订前缺少随附 cv2/NumPy 版本验证的旧记录不得充当 5.1.0.95 新 lock 的已验证证据；重新按新 lock 安装并验证成功后才发布新指针。

**事务：** 用户选择目标→宿主生成确认 plan（从固定目录/lock 与当前硬件/OS 得出，不接受包名/URL/路径）→用户确认→后台取现有 `install.lock`→创建 staging、按锁定精确版本/哈希和官方源 `pip install --only-binary=:all:`（requirements 由全部锁定包生成，包含 `opencv-python-headless==5.1.0.95` 的官方 wheel 及其 hash；不源码构建、不绕过 TLS）→新解释器运行独立 smoke→成功原子发布 verified 指针/状态→保留旧版本/通知；任一步失败/取消写明确状态、杀子进程树、清理只针对未引用 staging，旧 verified 不动。重试新 installationId。CPU/CUDA/DirectML 提供同名 `onnxruntime` 命名空间，不能混装到基础 venv；用户自备 venv 永不作为安装目标。

**验证器。** 由随代码审阅的受控 Python 生成器写出极小合法 ONNX 测试图（运行时生成到临时目录，不打包 `.onnx` 权重、不联网下载）做真实前向并检查有限输出；目标 CPU/GPU 必须实际用预期 provider，CUDA 先按已验证方式加载库。独立性也必须实际验证：新解释器 import `cv2`、`numpy` 与目标 ORT，核对实际发行版本与 lock/预期（`opencv-python-headless==5.1.0.95`、锁定 NumPy、目标 ORT 版本），并用真实 cv2/NumPy 做一次图像读取/颜色或尺寸变换等基本预处理操作且校验结果；smoke 结果/verified 记录至少含 `opencvVersion`、`numpyVersion`、`ortVersion`、目标 provider、有限输出与范围，JS verifier 对这些字段缺一不可、版本不符即 `vision_runtime_verify_failed`。cv2 缺失/导入失败/仅 ORT smoke 成功不能写 verified；仅 pip ok/import ok/provider list/directory exists 更不够。DirectML 记录候选时即使通用 smoke 在别的设备过，也保留 AMD 独立验收缺口。真实运行时验收可在临时测试根经用户明确确认安装；既有手工准备环境只能作自备/适配器证据，不能冒充分发安装器验收。**目标 ORT 期望按 target 取值，不得全局硬编码：** `cpu`/`cuda` 的期望发行版本是 `1.30.0`，`directml` 是 `1.24.4`；OpenCV 三者均为 `5.1.0.95`，NumPy 取对应 lock 的精确版本。JS verifier 从目标 catalog/lock 得到期望（`expectedManagedVersions(target)`），应把该目标的 ORT 期望传给 Python smoke，避免维护第二套真相；Python 直接 CLI 所需的默认 target→版本映射必须与该目标 catalog/lock 一致并由测试锁定。`_resolve_versions` 无论读取真实 `ort.__version__` 还是消费测试注入的 `versions`，都必须按「本次 target」比较三个发行版本：DirectML 的 `1.24.4` 必须被接受，报 `1.30.0` 或 CPU/CUDA 报 `1.24.4` 必须拒绝；注入接口只用于模拟 provider/session，不能把 DirectML 的期望值伪装成 `1.30.0` 绕过校验。修复须同时覆盖真实 CLI 入口与 JS→smoke 调用链。

### 6. 配置按“来源”解析，托管 pin 与自备 profile 分开

继续保留 `features.dnn`、`vision.python`、`vision.venv`、`vision.model`、`vision.dnn.backend`、`vision.dnn.device` 原语义，新增两个字段：

- `vision.dnn.runtime`: 默认空，枚举空/`cpu`/`cuda`/`directml`，只表示受管目标。`vision.venv` 非空时自备解释器优先且 runtime 休眠（在状态标注）；`vision.venv` 空且 `backend=onnxruntime` 时必须有已验证 runtime；未选与未就绪分别 `dnn_backend_unavailable`/`vision_runtime_not_ready`。
- `vision.dnn.executionProfile`: 默认空（等价 `null`）。非空时必须是下面版本化判别联合的纯 JSON 对象，仅用于自备环境；宿主校验结构与字段，不按托管 provider 白名单过滤，也不执行其中任何字符串。未知字段、未知 schemaVersion、错误 kind 或类型/范围错误返回 `dnn_config_invalid`，active 不变。

  | 字段 | 规则 |
  | --- | --- |
  | 公共 | JSON 对象，UTF-8 序列化≤16 KiB；`schemaVersion` 必须为整数 `1`；`kind` 必填枚举；顶层及嵌套对象拒绝未知字段。 |
  | `ort-builtin` | `provider` 必填非空字符串≤128（允许实际报告但未知的名称）；`options` 可选。 |
  | `ort-plugin` | `libraryPath` 必填，`registrationName`、`epName` 必填非空字符串≤128，无控制字符；`deviceSelector`、`options` 可选。v1 不接受 `module` 或其他模块/符号字段。 |
  | `opencv` | `engine`、`backend`、`target` 都必填非空字符串≤128，只校验结构；worker 按实际 cv2 版本解析名称，不能把未知名称猜成枚举数字。 |
  | `libraryPath` | 必须为宿主规范化后的本机绝对路径≤1024，按 `realpath` 校验目标是一个已存在的原生插件库普通文件，目标不要求位于仓库内；拒绝 URL、控制字符、`..` 路径分量、目录/设备/坏链或非普通目标。symlink 可指向有效普通文件；路径仅作数据传给 ORT 公开注册 API，不存在/非普通目标在宿主结构校验报 `dnn_config_invalid`，存在但注册加载失败由 worker 报带阶段的 `dnn_device_unavailable`，不自动换库或 import Python 模块。 |
  | `deviceSelector` | 仅 `ort-plugin`；`{epVendor?: string≤128, deviceType?: string≤64, ordinal?: integer 0..255}`，未知字段拒绝，`ordinal` 缺省 0。worker 注册后只在该 `epName` 的实际设备记录中按 `epVendor`/`deviceType` 精确过滤，再按 ORT 实际返回的设备标识稳定排序取零基 `ordinal`；零匹配或越界报 `dnn_device_unavailable`，不退回其它插件/CPU。 |
  | `options` | 若出现必须是扁平 JSON 对象，最多 32 键；键匹配 `[A-Za-z_][A-Za-z0-9_.-]{0,63}`；值只许无 NUL 的字符串（≤256 字符）、布尔或有限 number（绝对值≤2^53−1），不允许 null/数组/嵌套对象。宿主不审核 option 名称含义；worker 原样传原 runtime，由真实 API 判定可用性，失败不静默丢项。 |

  `providers` 等名称只是数据；是否真的能注册、创建 session 和执行由 worker 按实际 ORT/cv2 公开 API 与前述执行证据阶段判断，成功回执记录实际 provider/ep_name/device。`ort-plugin` v1 不定义也不猜测任何 Python 模块入口：worker 不从 `module` 导入包或调用私有函数取路径，只把用户显式给出的 `libraryPath`/`registrationName`/`epName` 经 ORT 公开注册 API 登记、按实际设备选择并建立 session；含 `module` 的 profile 按未知字段返回 `dnn_config_invalid` 且 active 不变。保留模块形式需另立经真实包验证的契约与任务，不在本 change 隐式支持。profile 值可能含环境相关参数，完整对象只存在当前 profile 私有快照/本地编辑框；`vision_status`、日志与错误只显示 option 键名和值类型，永不回显值。`device` 仍由 `vision.dnn.device` 管理：built-in/plugin 显式固定 provider 时 `gpu` 必须真实使用该加速路径；`opencv` profile 只在 `vision.venv` 非空且 backend 为 opencv 时解析，否则 `dnn_config_invalid`；托管 ORT venv 自带的 `cv2 5.1.0.95` 不参与 OpenCV profile 解析。

**解析/优先级：** `vision.venv` 非空→custom（读取它，backend opencv 可用其 cv2；backend onnxruntime 用其 ORT；executionProfile 可显式选 provider/plugin/OpenCV target）；否则 backend=opencv→默认基础 OpenCV CPU；否则 backend=onnxruntime→托管 runtime 目标。默认 OpenCV 的普通 `device=auto|gpu` 仍无效，只有显式自备 OpenCV executionProfile 可选择构建实际报告的 target。旧配置缺新字段等价空，旧自备 venv 不回归。

**device 语义：** 仅 ORT。`cpu` 固定 CPU provider；`auto` 是唯一允许自动选择/回退的模式，可在已知加速 provider 可用时优先推荐，若实际只能 CPU 则报告原因，但不把未知 provider 擅自定义为 GPU；`gpu` 必须使用显式 provider/plugin 或托管 GPU 目标的预期 provider，不可回退到 CPU/OpenCV。自备内置 provider 显式选择时可传 options；托管目标不使用自备 profile 覆盖。plugin profile 只在显式选择时 import/register，会话释放后注销库；缺 API/设备/选项失败显式，不自动尝试其它插件。自备 OpenCV runner 探测 backend/target/engine，选中实际报告名称后设置并验证真实 forward，失败不切换默认 CPU。

新字段加入 DNN schema、runtime snapshot、effective config/status、probe 与两阶段重启集合；旧快照迁移为默认值，不要求用户重配。高级 JSON 可在设置页高级编辑器输入并由 schema 校验，普通用户主流程仍是三类卡片/按钮。

### 7. provider 发现与选择只有一套动态逻辑

删除 `probe.py` 与 `inference/onnxruntime.py` 两份不同的静态 GPU 判断。建立共享能力描述：从实际 ORT import 读取包版本、路径与 `get_available_providers()`；每个名称保留原样，另加可选的“已知档案/建议类别”只用于 UI 推荐和 `auto` 排序，不用于准许/拒绝。已知标准 built-in 包含（版本/self-built 实际为准）：CUDA、TensorRT、DML、旧 ROCm、MIGraphX、旧内置 OpenVINO、CoreML 等的实际报告名称；未知名称也保留并允许显式选择尝试，状态 `unknown/unverified`。plugin EP 不是同一个名称路径，走独立 profile。

**证据阶段** 统一为：硬件被 OS/厂商工具探测→推荐（不影响配置）；用户环境包含某包/列出 provider→available/advertised；strict session 实际注册/选定 EP→registered；真实模型前向有输出→executed/verified（并绑定范围）。`vision_status` 与 probe 读这些阶段但不把推荐/available 提升成 verified。probe 只读 import/能力列，不创建 session、不注册 plugin、不分配 GPU。

### 8. 设置页/宿主协议与旧行为迁移

- 新增 owner-only runtime 管理 RPC，固定方法名为 `vision.runtime.catalog`、`vision.runtime.status`、`vision.runtime.plan`、`vision.runtime.install`、`vision.runtime.cancel`、`vision.runtime.retry`、`vision.runtime.remove`，由 `runtime/vision/runtime-rpc.ts` 接线并生成/校验参数 schema；只接受 catalog target id 与显式确认令牌，不接受任意包/URL/命令；后台安装句柄轮询状态/脱敏日志。Agent 六工具与 `blender_op` 没有安装/删除入口；只新增只读 `vision_infer`。
- 设置卡主区明确三路径：默认 OpenCV CPU 直接可用（标明基础 venv 仍为 `5.0.0.93`）；托管 ONNX Runtime CPU/CUDA/DirectML 卡片（候选/verified/进度/许可/确认，显示自包含包集：目标 ORT、`opencv-python-headless==5.1.0.95`、NumPy 的固定版本与实际安装版本）；自备 runtime/高级 profile（真实 provider 列表、显式选择/options、插件注册诊断、自备 cv2 targets）。默认保持实验性说明；模型区显示 task/adapter/格式/状态并保留旧 YOLOv5 预设入口。
- 旧 `vision_detect`、`models.yml`、`vision_detect` 返回、presets、基础 venv/自备 venv 和现有热切换状态机均保留；新推理路径共享 worker admission/timeout/缓存/权限。整体变更按可单独回滚的切片落地：先描述/runner/adapter/`vision_infer`，再 ORT BYO/provider，再托管安装器，最后 UI/文档/真实硬件验收；每片自带测试/文档。若需回退新 UI/安装器，旧 YAML/默认 OpenCV 路径仍运行；不使用数据破坏性迁移。

**`vision_selftest` 接线：** worker dispatch 不再用 `hasModels`/只读 legacy catalog 推断 DNN 健康。selftest 复用统一 catalog/校验结果与 `RuntimeResolution`：有有效 manifest 或 legacy 条目即可进入 DNN 检查；没有可声明模型时才 skipped。它解析当前 profile 实际选择的 runner/target/provider，不加载用户权重、不创建推理 session、不分配 GPU；ORT 报告实际非空 provider，OpenCV 报告 `provider=null` 与真实 target/device.used，显式 GPU/runtime 不可用为 fail 且不回退，输出 `verification.scope` 表明只是配置/能力自检而非模型精度验收。仍保留内存合成 OpenCV 检查、非 DNN op 不受影响。

### 9. 与并行建模重构、算子入口改进的接缝

本节是与其他 change 的边界与接缝决定，不要求建模重构先实现，也不把它的模块变成 DNN 的依赖。

- **职责归属：** 本 change 拥有 `runtime/vision/**`、`src/features/dnn/**`、DNN 专用设置页及其测试/文档内的 vision 模型接入、执行后端、运行时安装与状态。它不接管建模 Kernel、建模预设、知识/Skill、任务账本，不重构通用 OperatorRegistry／Invoker／Receipt，也不借新增 `vision_infer` 重排无关 catalog 家族、工具面或策略。宿主大模块只在 DNN 必须的接缝处最小修改；需要拆出新的 DNN 状态/安装/诊断模块时，模块归 `runtime/vision/` 所有，不把通用宿主重构夹带进来。
- **调用边界：** 既有 Gateway `createVisionDispatch`／vision service 能力与 `blender_op(op="vision_...")` 是稳定消费面。`vision_infer` 与其他 `vision_*` 一样由该 host-local、session-free、read-only 入口服务；runner、`ModelDescriptor`、adapter registry、`RuntimeResolution`、loaded handle 都是 DNN 内部实现，不要求调用方构造、持久保存或导入。未来建模侧的统一调用适配只能在它之外包装，不得把这些内部类型泄漏成必填参数，也不得为调用视觉而取 Blender lease、写资源或创建建模任务。
- **兼容与命名：** DNN change 只做增量：保留旧 YAML、自备 venv、`vision_detect` 的参数、成功/错误形状与其他非 DNN vision op 行为；新增 `vision_infer` 服务通用任务，不把非检测结果塞进旧 boxes，也不以新 op 退役旧 op。后续若要把 `vision_detect` 下线或改变外显信封，必须另立兼容决定，不能由本 change 或建模重构的下线规则顺带执行。
- **共享文件与生成物：** `contracts/source/op-policy.json`、`contracts/source/vision.json` 及生成的 op-policy／tool-surface／协议投影、计数与锁断言、`src/plugin.ts`／`src/plugin-lifecycle.ts`、`package.json`、文档与 CHANGELOG 可能与建模重构交叠。DNN 任务只提交 vision 所需的最小增量：例如 `vision_infer` 的声明与投影、DNN schema 接线；遇到已有其他 change 的基线时先合入后再从单一来源重新生成，不手改生成文件、不整文件覆盖、不把对方的计数/枚举改动还原。共享入口的较大结构改造归建模重构，由单一集成 owner 串行合并；DNN 的独立分支测试可固定其基线预期（本文与 tasks 立项快照为 239→240），合并后的实际计数以当时生成器输出为准。
- **验证边界：** DNN 自有单测、集成与真实模型证据不得以建模重构的新预设、任务账本或 Invoker 已落地为前置；边界测试通过现有 host dispatch／`blender_op` 调用可独立通过。建模侧集成回归则在合流后的工作树补跑，验证两套调用同时可用、旧 `vision_detect` 无回归且生成物无冲突。

## Risks / Trade-offs

- [多任务范围过宽、某官方模型导出/权重不可得或参考不一致] → 先做数据/输出契约的固定候选证据门，任务表明确“官方真模通过才进矩阵”；无法满足就换合格官方候选或标未验证，绝不假造 golden/删减验收。后续任务只加 adapter，不扩核心。
- [默认 OpenCV 5.0.0.93 与托管 ORT 随附 5.1.0.95 双版本、ONNX 算子/动态 shape/custom layer 差异、macOS 平台交集] → 明确隔离两条路径：默认基础 venv 与模型/格式证据保持 5.0.0.93，托管 ORT venv 的 cv2 仅作图像 I/O/预处理等依赖且各目标 lock 固定 5.1.0.95 官方 wheel；5.1 已移除 classic engine 与 TensorFlow importer，ORT 路径不得依赖这些 API，5.14 在真实隔离环境验证 cv2 5.1.0.95 下的 worker/ORT 产品路径，5.6 的 smoke 对缺失/版本不符直接失败，不能以 5.0 证据代签。macOS 托管资格按 ORT 1.30.0 与 OpenCV 5.1.0.95 wheel 交集收紧到 15+ arm64，macOS 14 仅可自备或走默认 OpenCV 路径。CPU-only pip wheel 不偷开 GPU，自备构建高级路径不纳入默认保证。
- [ORT 包体大、CUDA/cuDNN 驱动错配、available 列表虚报] → 精确锁/哈希/官方源确认前体积许可提示；隔离版本目录、CUDA13/cuDNN9/R580 门槛、真实 smoke、显式 GPU 不回退；失败保留旧 runtime/默认 CPU，不安装驱动。
- [pip NVIDIA CUDA/cuDNN DLL 不在进程搜索路径、ORT Python 缺少 `disable_fallback` 且原生 EP Error 写 stdout] → worker 在 session 前只读预加载环境内已有库；无法严格阻止 ORT 内部重试时，在调用前校验 provider、隔离原生输出、创建后核对实际首选 provider，并保证结构化失败与原始诊断可达；用真实 ORT 1.30.0 回归覆盖预加载与 stdout 污染，不以 fake/provider 列表或 smoke 单独通过来签收。
- [DirectML/AMD 或其它平台无本机验收] → 标候选和证据范围；AMD 实机验收项留未勾，不用 NVIDIA/契约单测代签；Linux/macOS 同理，自备路径只报实际结果不承诺性能。
- [动态 provider 泛化导致 whitelist 漏洞或错误加速] → 不按 names 推断 GPU/能力；显式尝试+strict+真实 smoke，未知/失败如实显示未验证；options schema 校验并有界，不让请求参数指定库路径。plugin 入口只接受宿主显式 profile，防任意代码加载。
- [manifest 恶意/畸形输入、资源放大] → 纯 JSON 未知字段拒绝、路径 containment/symlink 拒绝、候选/大小/张量/像素/时长上限、NaN/Inf/输出缺失验证；大 mask 只能为有界产物，worker 权限不放宽给请求来源。
- [旧 YAML/旧快照/自备 venv 回归或 worker 切换竞态] → legacy 规范化适配器+原 golden，缺省新字段默认空；两阶段切换插入新字段/缓存失效测试，装好 runtime 不自动改 active。
- [许可证误述/weights 或轮子被带入发行物] → 目录/通知分列 ORT MIT、OpenCV 5.1.0.95 的 Apache-2.0 与 NVIDIA/DirectML 等厂商许可，不得用 ORT MIT 概括整个托管 venv；安装前展示链接/大小/哈希，发布包扫描无 wheel/DLL/权重；不缓存镜像，最终条款人工复核。
- [优先实现托管 CUDA 而再次把自备 EP 变成二等公民] → 动态 provider/profile 与托管安装器并列验收；Linux AMD ROCm/MIGraphX、未知名称、plugin profile 用 fake 契约测试加真实可选包验收；自建 cv2 除能力注入单测外必须对可得构建做真实 forward。无硬件/包时在证据矩阵记 `fake-only/UNVERIFIED`，不能当真实验收或为文档承诺。状态 UI 不隐藏任何实际报告名称。

## Migration Plan

1. **先契约与纯函数：** 在 `contracts/source` 加 `vision_infer`/必要时 schema 绑定，生成投影；新增 manifest validator、adapter registry、golden decoder 和 fake runner 测试；旧 `vision_detect`/YAML 回归先锁住。
2. **再执行与多任务：** 重构 OpenCV runner 为命名 I/O，新增 ORT runner 动态能力/严格失败；按分类/embedding→检测布局/非 YOLO→分割/人脸顺序落实真实模型证据与 adapter。每完成一类同步文档/矩阵/单测，不合格候选不勾选。
3. **BYO 与托管并行：** 先打通自备标准 provider/options/未知名称与 OpenCV 高级 profile（用户可自编），再实现 plugin profile；随后托管目录/锁定清单/事务安装器/真实 smoke 与设置 RPC。Linux AMD 始终保留自备入口。
4. **UI/文档/验收：** 三路径设置卡、模型元数据、安装确认/进度/取消/失败恢复；同步中英文配置/DIY/自定义模型/新增 adapter/运行时许可文档与 CHANGELOG；最后分组跑真实模型（默认 OpenCV 5.0.0.93 基线与托管 ORT + cv2 5.1.0.95 分开记录）、Windows NVIDIA managed、AMD DirectML、Windows ARM64 CPU managed（7.6，及其他验收人提供的 Linux/macOS 证据）并记录未验证项。
5. **回退/完成：** 每片可独立 revert，旧 `models.yml`/默认 OpenCV/自备 venv 保持可用；已安装但未选 runtime 不会被删。实现后由用户按 `review-openspec-plan`/verify 验收再归档；本 design 不授权 apply 之外的额外 provider 一律托管。

**并行交付约定：** 两位开发者可同时工作，但 `tasks.md` 的「执行顺序、依赖门与并行分工（非复选框）」是排程与共享文件独占写入的权威说明；编号不是全局串行锁，泳道也不是 Scope 豁免。单个任务的实现仍须先完成其 RED 测试，证据/硬件验收仍受 7.1 全门与单写者合并约束。
