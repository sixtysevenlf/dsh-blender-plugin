# Proposal — 以 OpenCV DNN 为中心的通用模型接入与可选推理运行时

## Why

`features.dnn` 是让 Agent 用 OpenCV 的视觉能力理解参考图、渲染预览和用户提供的图像。当前实现却把它缩成了 YOLOv5 专用检测器：`models.yml` 只接受 `postprocessing: yolov5`、单个模型文件、固定的图像预处理和输出 labels；宿主只扫描 `.onnx`；OpenCV 后端只接受 CPU、FP32、无名单输入和单输出；检测器直接按 YOLOv5 的 objectness/类别布局解码。用户遇到 YOLO26 或需要 GPU 时发现换一个模型都不行，根因是模型配置、任务语义和执行后端一起被硬编码，而不是缺少某一个版本分支。

进一步核实 OpenCV 本身和插件锁定的运行时后，需要把目标定得更准确：**OpenCV DNN 是通用推理引擎，但要由应用做输入准备、输出解码和必要的多步编排。** 官方材料覆盖的不只是检测，还包括分类与特征/embedding、多种检测器和人脸、语义/实例分割、姿态与关键点、OCR/语音/VLM、光流/跟踪/深度、超分/风格化/着色/inpainting 等；固定的 `opencv-python-headless==5.0.0.93`（`cv2 5.0.0`）本身有 ONNX、TFLite、TensorFlow frozen graph 等导入入口，但本机隔离探测显示其 DNN 可用 target 只有 CPU，其他格式能否运行以及能否在 GPU 上运行取决于版本、构建和具体模型。OpenCV 官方 pip 包是 CPU-only。默认基础 OpenCV DNN 路径继续固定 `opencv-python-headless==5.0.0.93`（`cv2 5.0.0`，已有真实模型/格式证据，且 5.1 移除了 classic engine 和 TensorFlow importer，不能把默认路径顺手升级）；托管 ONNX Runtime venv 则是另一条隔离路径：为自包含 `cv2/numpy/ORT` 并覆盖 `win32-arm64` CPU 目标，按用户决定在其各目标 lock 中固定 PyPI 官方 `opencv-python-headless==5.1.0.95`，该版本提供 `win_arm64` wheel（5.0.0.93 没有）。5.1.0.95 在这些 venv 中只承担图像 I/O/预处理等 worker 依赖，不把默认 OpenCV DNN 后端或已被 5.1 移除的 loader/engine 纳入承诺。

因此，本 change 不再以“补齐 YOLO 版本分支、首批只做检测”为中心，而以 OpenCV DNN 为默认中心，建设**可声明、可扩展、可验证的通用模型接入层**：尽可能覆盖 DNN 能实际承载的格式与任务，用户可自配模型，Agent 按任务拿到规范化结果。接口必须抽象且不绑定 YOLO；同时诚实区分“库能计算的通用张量”与“插件能解释的任务结果”，不承诺任意模型零适配。默认路径保持 OpenCV DNN CPU FP32，不自动安装或 import 可选运行时；用户自备环境继续可选，用户确认后的官方源快捷安装只是便利层。

## What Changes

- **建立任务无关的模型声明、张量 I/O 契约和受控 adapter 注册表。** 模型 manifest 以稳定 id/version 描述格式、所需模型文件、任务与 `adapter: {id, version}`、命名输入/输出、dtype、layout、形状/允许的动态范围、输入预处理（resize/crop/letterbox、颜色、mean/std 等）、输出角色、阈值/top-k/NMS/labels 及所需引擎和兼容范围；未知字段、未知格式或 adapter 必须显式报错。数值可参数化的部分留在声明中，检测 head 解码、mask 后处理、热图坐标、CTC、embedding 归一化、图像合成及多阶段编排由受控、版本化、带 fixture 的任务 adapter 实现。模型目录、引擎、任务语义三层解耦：切换执行引擎不能改变任务前后处理；新增任务只扩展 adapter/契约及测试；worker 不执行用户提供的任意 Python，也不把万能配置当成代码。
- **首批以多任务 adapter 的广度交付，检测也面向多种输出契约。** 本期交付通用模型接入层，并把 OpenCV 官方有成熟示例、可复现公开权重的多个任务族纳入首批实现与实模验收：至少覆盖图像分类/特征向量（logits→top-k、embedding）、对象检测（多种输出布局，既包括已验证的 YOLO 系列，也包括不同输出契约的非 YOLO 检测器路径）、分割（至少验证一种语义/实例分割输出到 mask 的契约），以及姿态/关键点或人脸识别/对齐中的已验证路径。检测按输出契约注册，不再按 YOLO 版本名堆分支；旧网格/多输出模型使用专用 adapter，形状歧义不能猜测。OCR、语音、VLM/生成、光流/跟踪、深度、图像复原等都属于同一通用入口的适用范围，按同一协议继续接入；需要多阶段/状态化编排或特殊构件的任务明确单列为对应 adapter，不虚报一次 `forward()` 即可完成，也不把“首批先做几个成熟族”写成永久排除非检测任务。每个具体任务/模型只有真实权重前向、参考输出容差、产物/结果校验通过后才进入支持矩阵。
- **格式支持按固定 OpenCV 版本和实际构建探测，不再只认 `.onnx`。** 默认 OpenCV DNN 后端继续在 `opencv-python-headless==5.0.0.93` 基线上按实际构建探测：manifest 和模型发现支持多个已声明的格式及所需文件；首批以 ONNX 为核心，并把固定 wheel 暴露的 TFLite、TensorFlow frozen graph 及可用的 OpenCV IR 入口纳入按真实官方模型验证的候选范围，通过实测的格式才能启用。Caffe、Darknet、Torch7 在 5.0 已不可直接导入，现代 PyTorch 权重必须导出为受支持格式；OpenCV IR 只有在构建实际带相应后端时可用；缺少算子、opset、动态形状或自定义层的模型显式报告不支持，不靠扩展名猜测。ORT 后端只接 ONNX，不能代替 OpenCV 对其他格式的执行；托管 ORT venv 随附的 `cv2 5.1.0.95` 不是第二个默认 OpenCV DNN 后端，不宣称它支持 classic engine/TensorFlow importer 或新的 loader 能力。默认 OpenCV 路径仍不升级到 5.1；自编 GPU OpenCV 仍属另行评估的独立能力，不顺带写入托管目录。
- **统一执行边界，默认 OpenCV DNN CPU FP32。** 执行后端提供能力探测、模型加载和命名输入/输出的前向，支持多输入、多输出选择、dtype/shape 校验与资源上限，不在引擎内部解码任务结果。OpenCV 默认 FP32/CPU；启用 DNN 后未显式选择时不自动安装或 import ONNX Runtime、CUDA、cuDNN、DirectML，也不要求用户先有 GPU。ONNX Runtime 是可选的、懒加载的加速/备选后端，只在用户选择且已验证的环境启用；ONNX 模型经 OpenCV 或 ORT 执行时共享同一模型语义与 adapter，结果回执记录实际 backend/engine/device/provider/dtype，不能据包名推断后端。
- **Agent 面向任务获得有界、结构化的结果，旧接口保持兼容。** 分类、embedding、检测框、mask 摘要/产物、关键点、图像输出等由相应 adapter 规范化为稳定任务结果，并附模型、adapter 版本、引擎、实际设备、receipt 与失败原因；不把非检测模型硬塞进 `vision_detect` 的 boxes 结果，也不把巨大原始张量直接倾倒给 Agent。旧 `models.yml` 的 `yolov5` 配置经 legacy 检测 adapter 保持可用，旧 `vision_detect` 作为检测任务的兼容入口或薄包装，旧 runtime 快照与自备 `vision.venv` 路径不回归。若新增 Agent 可见的 vision op，按仓库单一来源同步 catalog、contract 与文档，不改变 Blender 会话拓扑。
- **可选运行时按平台、设备、精确版本和实测状态诚实呈现。** 用户首次启用 DNN、主动打开运行时设置或所选环境不可用时，设置页用普通语言展示默认 OpenCV CPU、可选 ONNX Runtime CPU/GPU 及硬件前提；硬件探测只作推荐，不代替用户决定。查询日 ORT 主线最新 1.32.0，本计划只在选定目标上 pin 已核实的 `onnxruntime==1.30.0` 或独立版本线的精确包，并按目标保存实际 freeze；不能把一个版本线的结论套给全部 execution provider。这里的 pin 只约束我们托管的安装包，不约束用户自备 runtime。安装与启用是两个显式动作，状态至少区分硬件/目标可选、wheel 已安装、provider available、strict session 已注册、真实模型 smoke 通过；`get_available_providers()` 或 `session.get_providers()` 不等于真实 GPU 执行，不能静默回退却显示 GPU 加速成功。
- **首期托管快捷安装的硬件边界以调研证据为准。** 默认 OpenCV CPU 覆盖支持平台；每个托管 runtime venv 自包含 `cv2/numpy/ORT`，其目标只有在该平台对全部锁定包都有官方 wheel 时才开放。ORT CPU 对官方 1.30.0 与 `opencv-python-headless==5.1.0.95` 均有 wheel 的目标开放：Windows x64/ARM64、Linux x64/aarch64、macOS 15+ arm64（ORT 1.30.0 自身从 macOS 14 起有 arm64 wheel，但 OpenCV 5.1.0.95 的 arm64 wheel 标签是 `macosx_15_0_arm64`，所以托管下限为 macOS 15+；无 macOS x64 的 ORT 1.30 wheel）。四个托管 target 的 lock（CPU、CUDA Windows x64、CUDA Linux x86_64、DirectML Windows x64）都固定 `opencv-python-headless==5.1.0.95`、目标 ORT 栈与精确 NumPy/传递依赖，列出官方 wheel 来源、哈希与许可；Windows ARM64 CPU 使用 ORT 与 OpenCV 的 `win_arm64` wheel。GPU 快捷安装首批聚焦：Windows x64 和 Linux x86_64 上兼容的 NVIDIA GPU，用户确认后按官方 `onnxruntime-gpu[cuda,cudnn]==1.30.0` extras 安装，明确提示这是 CUDA 13.0 + cuDNN 9.x、需要兼容的较新 NVIDIA 驱动、Windows x64 的 ORT/NVIDIA wheel 为约 1.2 GiB 量级压缩下载且尚未计展开，加入 OpenCV 5.1.0.95/NumPy 后精确包集与大小以该目标 lock 生成的确认清单为准，extras 不含驱动或 TensorRT SDK；严格 session + 目标模型实测后可声明该模型/后端可用，不保证所有模型或全图 GPU。Windows x64 的 AMD DirectML 作为实验候选，使用独立版本线 `onnxruntime-directml==1.24.4`（Windows x64 only、含 DirectML.dll、官方标记 sustained engineering），必须在 AMD/DX12 实机验证后才会标为可用；未验证时明确提示不保证、默认仍可回 CPU。Linux AMD 的旧 ROCm EP 已从主线移除、MIGraphX 不是 1.30 且依赖系统栈，首期不提供托管一键，但用户自备兼容环境仍可按下面的自备路径使用 ROCm/MIGraphX；macOS 首期不承诺托管 GPU/ANE 快捷安装（CoreML 属自备/后续研究），Linux ARM64 GPU、Windows ARM64 GPU、TensorRT/RTX、OpenVINO（旧内置或独立插件）、Qualcomm QNN 及其它 NPU、Intel GPU 同样不因不在托管列表而被代码禁用。只有经过 wheel、许可证和目标实机验证的组合才能从托管候选升为承诺；自备路径的可用性由用户环境的实际证据决定。
- **托管范围不是能力白名单：用户自备 runtime/execution provider 是一等的高级路径。** `vision.venv`/解释器与手写 runtime 配置继续由用户所有，插件不安装、不修改；任何能在该环境成功导入的兼容 ORT 发行版或自编构建都参与动态发现，不要求包名/版本落在托管 pin 中。对标准 built-in EP，运行时从实际 `onnxruntime.get_available_providers()` 枚举并按包版本记录，用户可显式选择 provider（例如已有发行版实际报告的 `CUDAExecutionProvider`/`TensorrtExecutionProvider`、`DmlExecutionProvider`、旧 `ROCMExecutionProvider`/`MIGraphXExecutionProvider`/`OpenVINOExecutionProvider`、`CoreMLExecutionProvider`，以及自编构建报告的其他名称）并传入其 provider options；未知名称不得仅因不在预设列表被丢弃或误判为 GPU。对需要显式加载的 plugin EP（例如 `onnxruntime-ep-openvino` 的 `register_execution_provider_library` → `get_ep_devices` → `add_provider_for_devices`，或采用相同 ORT 公开插件 API 的包），v1 的受控注册 profile 只接受用户显式配置并存在于本机的原生插件库绝对路径、注册名、EP 名、设备选择与 options：worker 只经 ORT 公开注册 API 登记该库与设备，报告 `ep_name`、设备和 option 支持，再建立 session；不导入插件 Python 模块、不调用插件私有入口或执行任意代码，代码结构不写死只能处理几个内置名字。模块入口若以后需要，须另立经真实包验证的契约，不隐式支持。自备 OpenCV 定制构建同理：除默认固定 5.0.0.93 CPU wheel 与托管 ORT venv 自带的 5.1.0.95 外，允许用户选择其自备 cv2 实际报告的 engine/backend/target 并呈现探测结果；托管 ORT venv 中的 cv2 5.1.0.95 不作为自备高级 OpenCV profile 或默认 OpenCV 后端。自备路径的证据链仍是包暴露 → strict session 注册 → 真实模型 smoke：未验证或失败显式报告，不进入托管承诺矩阵，不自动安装其系统依赖/驱动，也不代用户审核其许可证或声称性能。
- **快捷安装只发生在用户主动确认之后，且不越过再分发边界。** 设置页展示精确包名/extras/版本、官方发行源、大致体积、平台/驱动前提、各组件许可链接和第三方通知；人类确认后在隔离可回滚的受管环境由正常 pip 渠道从官方源直接安装，复用共享视觉锁、取消/重试/失败恢复、脱敏日志与原子启用，不碰用户自备 venv。Agent 不调用安装工具；安装就绪不静默改活动配置，一次明确确认可以同时安装所选依赖并在当前 profile 启用该目标。失败或用户拒绝对应可理解原因，并保留默认 OpenCV CPU。插件发行物、仓库和扩展不打包、不镜像、不缓存再分发 ONNX Runtime、NVIDIA CUDA/cuDNN/cuBLAS/其它原生 wheel、DLL、GPU 驱动或模型权重；不代替用户接受条款，不自动升级。ORT 本体 MIT，但随托管 venv 安装的 `opencv-python-headless==5.1.0.95` 是独立的 Apache-2.0 组件，不能并入 ORT 的 MIT 声明，须在通知中单列；NVIDIA direct/transitive wheels 元数据是独立的 `LicenseRef-NVIDIA-Proprietary`（cuDNN 的 PyPI 许可字段为空，受 NVIDIA SLA 约束），其它 EP wheel 也可能携带各自许可文件；不能以 ORT 的 MIT 概括整个原生栈，发布前由人工复核适用条款及通知，本 proposal 不作法律结论。
- **可证伪的兼容矩阵、状态与向后兼容。** 每个支持声明绑定模型/导出、adapter 版本、OpenCV/ORT 版本、OS/架构、engine/backend/target、dtype/shape，并保留真实模型前向与参考 runtime/原模型输出的容差证据；`readNet` 成功、安装成功、合成形状单测、provider 列表或单机 NVIDIA 实测都不能代替其他模型、任务或平台验收。调研与本机既有实测只证明方向及个别 ONNX/CUDA 路径，不把官方 benchmark 条目直接写成插件支持清单。所有状态/回执能诊断缺失依赖、平台不支持、算子失败、shape/dtype 不符、provider 未注册/回退与模型未验证；默认 CPU 不 import ORT。

## Capabilities

### New Capabilities

- `blender/vision-models`: 任务无关的模型清单/发现、命名张量 I/O 契约、版本化任务 adapter 注册表、结构化任务结果与兼容矩阵；支持多格式/多任务的声明式模型接入，新增语义通过受控 adapter 代码与 fixtures 扩展。
- `blender/vision-runtimes`: 可选推理运行时的能力探测、平台/硬件推荐与声明、用户确认后的隔离快捷安装、精确版本/许可说明、严格 provider 验证、状态/回执与失败恢复；同时提供用户自备 runtime 与标准 built-in/plugin execution provider 的可扩展发现、选择与诊断，不把托管矩阵当成代码白名单。

### Modified Capabilities

- `blender/vision`: `features.dnn` 从 YOLOv5 专用配置/检测/decode 扩展为使用通用模型接入层；OpenCV DNN CPU FP32 默认、ORT 仅作可选 ONNX 后端；支持多任务规范化结果与兼容旧检测入口/配置，不再把非检测任务排除在能力架构外。
- `blender/plugin-home`: DNN 设置卡改为展示通用模型与执行后端状态、依赖提示、CPU/ONNX Runtime/GPU 候选路线及硬件推荐、许可/体量确认、安装/启用/取消/重试与诊断；保留默认 OpenCV CPU 和用户自备路径。

## Non-Goals

- 不把插件变成训练、模型转换或导出工具，不自动安装 Ultralytics/torch，不自动下载模型权重，不做模型市场。
- 不保证任意 ONNX、任何 opset/算子/动态形状或自定义 layer 零适配即可运行；不能自动理解任意模型输出或把 raw tensor 前向宣称为完成任务。用户任意 Python 后处理不进入 worker。
- 不改变 OpenCV 默认引擎地位，不要求默认用户安装 ORT/GPU；不把自备 venv 迁移到受管环境，也不在本 change 内把默认/基础 OpenCV 升级到 5.1、构建或维护自编 CUDA/OpenVINO 版 OpenCV。本 change 对 5.1 的唯一采用是把 PyPI 官方 `opencv-python-headless==5.1.0.95` 作为托管 ORT runtime venv 的自包含依赖固定进各目标 lock（含 `win_arm64` wheel），不移植 5.1 已移除的 classic engine/TensorFlow importer，也不把它变成第二个默认 OpenCV DNN 后端；用户自备兼容 cv2 构建仍走上述高级路径，只是不在托管承诺内。
- 不承诺所有任务族在同一个首批提交里全部实模验收；首批按成熟代表任务落地，其余按同一协议在途扩展，未经真实证据的模型/任务不得写进支持矩阵。
- 首期不提供 Linux AMD ROCm/MIGraphX、macOS GPU/ANE、Windows ARM64 GPU、TensorRT/RTX、OpenVINO、QNN/NPU 或 Intel GPU 的托管快捷安装；这不限制用户通过自备 runtime/EP 配置使用其环境中实际已装且兼容的 accelerator，插件只是不代为安装、审核或保证它们，也不把硬件检测或 provider 列表当成性能/实际执行保证。
- 不捆绑、不再分发任何第三方运行库、DLL、驱动或权重，不更新 GPU 驱动，不对法规/许可证作法律结论；不改变 Blender 会话拓扑。

## Parallel Change Boundaries

- 本 change 与并行的“建模工作流／算子入口重构”各自独立推进。DNN change 拥有 vision 模型接入、执行后端、运行时与 DNN 设置；建模重构拥有建模预设、知识、任务树、建模内核与统一算子调用体验。
- 本 change 不要求建模重构先落地，也不改其建模行为或把新调用架构作为 vision 的前提。现有 host-local `blender_op`／vision dispatch 就是调用接缝；调用方不需要导入 runner、adapter 或 provider 内部类型，更不进入 Blender 会话、建模资源锁或任务账本。
- 本 change 保留旧 `vision_detect` 的兼容入口，新增只读 `vision_infer` 是增量，不以此退役旧 op。建模重构的旧入口下线规则不适用于这里的 `vision_detect`。
- 详细设计接缝见 `design.md` §9；共享文件、生成投影和计数的串行规则见 `tasks.md` 的并发总则与写锁表。

## Impact

- **代码/契约**：模型 schema 从固定图像/YOLOv5 字段泛化为版本化模型 manifest、命名 I/O、adapter id/version 与任务参数；新增模型注册/发现（不再只扫 `.onnx`）、多任务纯 NumPy/受控解码 adapter、规范化结果与兼容矩阵；重构 `runtime/vision/worker/models.py`、旧 `detect.py`（保留 legacy wrapper）、`inference/opencv.py`、`onnxruntime.py`、`select.py`、`runtime/vision/models.ts`、`dispatch.ts` 和 Agent vision op 参数/结果契约；可扩展的 provider profile（标准 provider 名称/options 与 plugin EP 显式注册）及用户自备 runtime 配置；托管运行时安装器、宿主 DNN RPC/配置 schema、Web 设置卡、共享锁/状态/通知随之更新。
- **数据与状态**：旧 `models.yml`/旧 runtime 快照兼容，新增字段可选；受管运行时独立版本化环境与精确 pinned freeze，用户自备 `vision.venv` 只读；状态/回执新增格式、任务、adapter、引擎、实际 provider/device、模型验证等级及诊断，不静默切换已选目标。
- **文档/验收**：更新中英文配置参考、自定义模型/新增 adapter 指南、`docs/vision-custom-backend.md`、运行时/许可说明（含每个托管 venv 自包含 OpenCV 5.1.0.95/NumPy/ORT 与默认 5.0.0.93 基线的区别）、CHANGELOG 与第三方通知；增加托管锁清单/真实安装自包含依赖及 cv2 5.1.0.95 与 worker/ORT 产品路径的兼容性验证，以及每个已宣称任务/模型/格式的真实模型回归（含参考输出容差、mask/向量/框等任务产物）、旧 YOLOv5 配置与旧 `vision_detect` 兼容、默认 CPU 不 import ORT/不联网、导入格式/算子拒绝、严格 provider 与显式失败、硬件推荐/确认/取消/失败恢复及目标平台证据；自备 provider 动态枚举、未知名称显式选择、provider options 与 plugin 注册 profile 的 fixture/集成测试，禁止把自备列表收窄为托管名称。
- **证据边界**：已有本机 RTX 3070 Laptop、驱动 621.40、隔离 venv 中 ONNX Runtime 1.30.0 的 YOLO26x ONNX/CUDA 实测只能证明一个已有检测模型路径，不能作为通用任务、TFLite/TensorFlow、AMD DirectML、Linux AMD 或 macOS 已支持的证据；完整调研记录保存在工作区供后续 specs/design/tasks 与验收矩阵引用。托管 ORT venv 的 `cv2 5.1.0.95`、`win32-arm64` 或自包含安装同样不能用 Windows x64 + OpenCV 5.0.0.93 的既有证据代签。
