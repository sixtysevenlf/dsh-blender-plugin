# Spec Delta

## Purpose

定义可选推理运行时的产品边界：默认 OpenCV CPU 之外，用户可确认安装受验证的 ONNX Runtime 目标，也可只读接入自己准备的 runtime、execution provider 或插件式 EP。托管目录只约束插件安装与支持承诺，不是代码能力白名单；许可、真实执行证据和用户所有权始终透明。

## ADDED Requirements

### Requirement: Default managed vision installation enforces pinned hashes and recovers safely

默认基础 OpenCV 托管安装必须（SHALL）以固定 `requirements.lock` 生成 pip 可执行的 hashed requirements，并在共享锁内串行化创建隔离 venv、安装与验证。每个锁定包的全部 SHA-256 必须作为该包 requirement 自身的 `--hash=sha256:...` 约束，不得成为被 pip `--require-hashes --only-binary=:all:` 忽略的孤立选项；pip 失败不得发布 `ready`。中断留下的临时或备份 venv 不得直接发布为就绪；最终 venv 只有通过实际 import、OpenCV/NumPy 基本图像操作并返回实际版本后才可验证恢复为 `ready`，否则由后续完整安装清理或替换。

#### Scenario: Pinned digests are attached to and enforced for each requirement
- **WHEN** 安装器为支持的平台与 Python 版本生成默认基础环境的 requirements 并调用 pip
- **THEN** 每个固定包的全部 `--hash=sha256:...` 都与该包的 requirement 在同一逻辑行，pip 将其作为该包的摘要约束而非无 requirement 的孤立选项；`--require-hashes --only-binary=:all:` 下摘要缺失、被忽略或不匹配不得安装成功，只有真实安装及 OpenCV/NumPy 轮廓验证通过才写入 `ready`、`hashVerified=true`

#### Scenario: Interrupted base environment is not mistaken for ready
- **WHEN** 上次安装在创建或安装阶段中断，留下 `venv.tmp-*`、不完整依赖或 `.old-*` 备份，随后重试获得共享锁
- **THEN** 未验证的临时目录不会被直接复用为就绪；已有最终 venv（含仅在验证通过后才恢复的备份）必须实际 import OpenCV/NumPy、可读取实际版本并完成基本图像操作才可恢复 `ready`，否则清理陈旧临时/备份目录并按完整锁定依赖重装；全过程不修改用户自备 venv

### Requirement: Managed runtime catalog only governs plugin-installed targets

托管目录必须（SHALL）只列插件可安装并承诺的目标，区分 OS/架构、硬件、精确包/版本与验证级别。每个托管目标使用自包含隔离 venv，锁定目标 ORT 栈、`opencv-python-headless==5.1.0.95` 与精确 NumPy；所有 lock 都必须把 OpenCV 5.1.0.95 列为必需顶层包，带官方 wheel 文件名、SHA-256、大小、来源与许可。精确支持矩阵与未支持组合的返回值见下列场景。

#### Scenario: CPU target remains available without a GPU
- **WHEN** 机器没有受支持 GPU，或用户主动选择 CPU runtime
- **THEN** 目录仍提供与 OS/架构/托管 Python 匹配的 ORT CPU 目标，确认清单列出并安装锁定版本的 `onnxruntime==1.30.0`、`opencv-python-headless==5.1.0.95` 与 NumPy 等官方 CPU wheel（Windows ARM64 使用两者的 `win_arm64` wheel），不安装 CUDA/DirectML 等 GPU 库

#### Scenario: Windows or Linux NVIDIA selects CUDA explicitly
- **WHEN** Windows x64 或 Linux x86_64 用户查看托管 GPU 选项
- **THEN** CUDA 只对兼容 NVIDIA 前提展示为显式目标，清单标明 `onnxruntime-gpu[cuda,cudnn]==1.30.0`、CUDA/cuDNN 配套、`opencv-python-headless==5.1.0.95` 与锁定的 NumPy/其它包及确认清单合计大小（约 1.2 GiB 量级，加入 OpenCV 后精确值以目标 lock 计算为准）、不含驱动/TensorRT SDK，并把 ORT MIT、OpenCV Apache-2.0 与 NVIDIA 库各自许可分列；不把 ROCm、DirectML 或通用“GPU”名称用于该目标

#### Scenario: Windows AMD DirectML is an unverified candidate
- **WHEN** Windows x64 AMD/DX12 用户查看或选择 DirectML 候选
- **THEN** 目录标明独立版本线 `1.24.4`、sustained engineering 与“待 AMD 实机验证”，在真实 AMD 证据记录前不得显示为已验证或承诺性能；用户确认后可作实验安装，失败保持显式且默认 OpenCV CPU 仍可用

#### Scenario: Managed unsupported does not disable self-supplied runtimes
- **WHEN** Linux AMD 用户请求 ROCm/MIGraphX 一键安装，或 macOS／Windows ARM64 用户请求托管 GPU
- **THEN** 托管接口返回 `vision_runtime_unsupported` 并说明不在承诺范围，不启动 pip；同一页面/文档明确保留自备兼容 runtime、实际 provider 或插件 profile 的选择与诊断，不将其写成不支持或隐藏


#### Scenario: Managed support matrix is exact
- **WHEN** 调用方查询或请求托管目标矩阵
- **THEN** CPU 仅列 ORT 1.30.0、OpenCV 5.1.0.95 与锁定 NumPy 均有匹配官方 wheel 的 Windows x64/ARM64、Linux x64/aarch64、macOS 15+ arm64；macOS 14 arm64 因 `macosx_15_0_arm64` 标签不满足而拒绝，macOS x64 不列。GPU 仅列 Windows x64 与 Linux x86_64 的兼容 NVIDIA，固定 `onnxruntime-gpu[cuda,cudnn]==1.30.0`（CUDA 13.x/cuDNN 9.x）；Windows x64 AMD/DX12 仅列 `onnxruntime-directml==1.24.4` 实验候选。每个目标都锁定 OpenCV 5.1.0.95 与 NumPy，其它组合返回 `vision_runtime_unsupported`。
### Requirement: Runtime install is one explicit user action

只有人类在 DSH Blender 设置页选择目标并确认清单后，宿主才可以（SHALL）启动托管安装；打开 `features.dnn`、保存其它 DNN 配置、启动 Gateway、Agent 调用推理或探测都不得自动安装。确认清单必须列出目标、精确直接/传递包版本与锁定来源、许可证链接、大致体积、平台/驱动前提、是否含专有组件与安装后的验证范围；用户可取消，拒绝后仍可用默认 OpenCV CPU。

#### Scenario: Enable DNN does not install ORT
- **WHEN** 用户只打开 `features.dnn` 或调用 `vision_infer`，从未确认 runtime 安装
- **THEN** 不联网、不创建 ORT venv、不安装包；活动路径仍是默认 OpenCV CPU，其它 runtime 的已有安装不被改写

#### Scenario: One confirmation installs the chosen target
- **WHEN** 用户在清单弹窗确认 Windows x64 NVIDIA CUDA 目标
- **THEN** 宿主在隔离受管环境完成解析/校验、创建 venv、pip 安装、导入与真实推理验证并报告进度，不要求用户手敲 pip 或手填 venv 路径；只有明确保存/应用时活动配置才改变

#### Scenario: Cancelled install leaves prior runtime usable
- **WHEN** 用户在开始前或下载/安装/验证中取消
- **THEN** 回执说明停止阶段，不把目标标 ready，旧 verified runtime 和当前活动配置继续可用，后台不再自动重试

### Requirement: Managed runtimes are isolated and crash-safe

托管运行时必须（SHALL）位于共享视觉根下由安装器管理的独立版本化 venv，该 venv 自包含锁定的目标 ORT 栈、`opencv-python-headless==5.1.0.95` 与 NumPy，不借用默认基础 OpenCV venv；使用接入既有 `install.lock` 的串行化、临时目录、原子状态/指针和可取消进程树；禁止源码构建，只从确认清单中的官方源按锁定版本/哈希取 wheel，不修改系统、Blender、默认 OpenCV venv 或自备 `vision.venv`。失败、中断或旧版本升级失败不得发布半成品或覆盖已验证安装。

#### Scenario: GPU install leaves the default OpenCV venv alone
- **WHEN** 默认基础 OpenCV venv（固定 `opencv-python-headless==5.0.0.93`）已经 ready，用户确认安装 CUDA 目标成功
- **THEN** ORT、NVIDIA 库与 `opencv-python-headless==5.1.0.95` 只在该 CUDA 运行时 venv 中，基础 OpenCV venv 的 5.0.0.93/NumPy 包集合不变并仍服务默认路径；升级或卸载托管目标也不得改动基础 venv

#### Scenario: Custom venv is never a managed install target
- **WHEN** `vision.venv` 指向用户自备目录，用户点击托管安装
- **THEN** 安装器只写自己的共享 runtime 目录，不创建、修改或删除自备目录内任何文件，也不把它作为卸载对象

#### Scenario: Concurrent or interrupted install never publishes ready early
- **WHEN** 两个 profile 同时确认安装不同或相同目标，或安装在验证完成前被终止
- **THEN** 唯一共享锁串行化/复用或返回忙；未完成目录不是 ready、不更新 verified 指针，旧 verified 仍可用，清理只针对未引用的临时/失败目录

#### Scenario: Failed upgrade preserves the last verified runtime
- **WHEN** 某目标已有 verified 版本，重新安装的 pip 或验证失败
- **THEN** 当前指针仍指旧 verified 版本，新失败目录不 ready，回执列出阶段、脱敏日志、重试与清理入口

### Requirement: Managed readiness requires verified real execution

托管目标只有在（SHALL）新解释器成功 import 全部锁定依赖、实际发行版本与 lock 一致，并用真实 cv2/NumPy 完成图像预处理、按目标加载原生库、以真实小 ONNX 模型建立 strict session 得到有限输出后才是 `verified`。CPU/CUDA/DirectML 必须分别实际使用 `CPUExecutionProvider`/`CUDAExecutionProvider`/`DmlExecutionProvider`；显式 GPU 不得以 CPU session 充数。仅 pip 成功、目录存在、provider 名出现或只通过 ORT smoke 都不够，失败条件与报错见下列场景。

#### Scenario: Managed venv is self-contained and version-verified
- **WHEN** 托管目标安装后的解释器缺少 `cv2`，OpenCV/NumPy/目标 ORT 的实际发行版本与 lock 不符，`import cv2` 或图像预处理基本操作失败，或只有 ORT smoke 通过而没有验证这些依赖
- **THEN** 目标为 failed，带 `vision_runtime_verify_failed`、缺失/不匹配的组件、期望/实际版本与修复，不发布 ready/verified；成功时状态/验证记录实际 ORT、OpenCV 5.1.0.95 与 NumPy 的已装版本，范围仅限该目标 venv 的 runtime smoke

#### Scenario: GPU libraries missing fails instead of ready
- **WHEN** 安装了 `onnxruntime-gpu` 但其 CUDA/cuDNN 运行库不能加载或预期 GPU EP 初始化失败
- **THEN** 目标为 failed，带 `vision_runtime_verify_failed`、目标 provider、脱敏根因与修复；不显示 GPU 已就绪、不写 verified、不自动标成 CPU 可用或改用其他目标

#### Scenario: Verified CUDA session is reported with scope
- **WHEN** Windows x64 或 Linux x86_64 兼容 NVIDIA 实机上目标 smoke 成功
- **THEN** 状态记录目标、实装包版本、实际首选 provider、验证时间与模型/设备摘要，并限定为该 OS/架构/驱动环境的 NVIDIA 路径；不推断 AMD、其他 OS 或所有模型均已验证

#### Scenario: DirectML candidate needs its own hardware evidence
- **WHEN** DirectML 安装只在 NVIDIA/其它 DX12 设备上成功，或尚无 AMD 实机记录
- **THEN** 记录为候选/未完成 AMD 验收，不标为 AMD 已验证；只有真实 AMD 设备上的 strict session、实际 DML provider 与有限推理记录才可将该路径标 verified，不能从包可导入推断

### Requirement: Self-provided runtimes and reported providers stay first-class

用户自备 `vision.venv`/解释器必须（SHALL）作为高级路径原样只读使用，不要求其 ORT 版本落在托管 pin 内。worker 必须从实际包动态枚举 `get_available_providers()` 并记录包版本；用户可显式选择任何报告出的标准 provider 名称并传入其支持的 options（包括旧 `ROCMExecutionProvider`、`MIGraphXExecutionProvider`、`OpenVINOExecutionProvider`、`CoreMLExecutionProvider` 等非托管名称）。未知名称必须保留、可显式尝试，不因预设列表丢弃或误标 GPU；仅 `auto` 可按已验证档案推荐/回退并报告原因。

#### Scenario: Reported ROCm or MIGraphX provider is visible and selectable
- **WHEN** Linux AMD 用户在自备环境安装或自编一个能在真实 session 注册 `ROCMExecutionProvider` 或 `MIGraphXExecutionProvider` 的 ORT，即使版本不是 1.30 或依赖系统栈
- **THEN** 状态列出真实 ORT 版本、provider 名称和验证阶段；用户显式选择后 worker 以该 provider/options 建 session，成功报告实际 provider，失败返回结构化 `dnn_device_unavailable` 并保留原因；不触发托管安装或白名单拒绝

#### Scenario: Unknown actual provider name is not discarded
- **WHEN** 自编 ORT 的 `get_available_providers()` 报告一个插件内置列表没有的 accelerator 名称
- **THEN** 状态原样列出该名称和来源环境，用户可显式选择尝试；不得静默忽略、改成 CUDA/CPU 或仅因不在已知列表显示无 GPU；验证状态保持未验证直到真实 smoke 有证据

#### Scenario: Advertised provider cannot masquerade as executed
- **WHEN** 仅 `get_available_providers()` 或 `session.get_providers()` 包含所选名称，但真实严格会话/模型执行失败或只能回落到 CPU
- **THEN** 显式 GPU 请求返回错误，状态区分 advertised/registered/executed，不报告 GPU 成功；只有实际成功路径记录 provider 与范围

### Requirement: Plugin execution providers use explicit registration profiles

对不能仅按旧 built-in 名称选择的新式 plugin EP，系统必须（SHALL）提供由宿主/用户显式配置的可扩展受控 profile，而不是硬编码几个名字或自动 import。v1 profile 只声明一个已存在的原生插件库绝对路径、注册名、EP 名、设备选择与 options；worker 仅用 ORT 公开插件 API 注册该已配置库，经 `get_ep_devices`/设备能力选定 EP 后加入 session，并报告实际 `ep_name`、设备与版本。worker 不导入插件 Python 模块或通过私有入口查找库；未经配置的库不加载，不能通过 ORT 公开注册 API 加载的包显式报不支持。

#### Scenario: Configured plugin EP is discovered by its actual devices
- **WHEN** 用户在自备环境安装采用 ORT plugin API 的包（例如 `onnxruntime-ep-openvino` 或兼容插件），并以宿主可读的本机绝对路径显式配置其原生插件库、注册名与 ep_name
- **THEN** worker 注册后从实际设备列表筛选该 EP/设备，传入 options 建 strict session 并运行；回执带实际 ep_name/设备/provider 证据，不假设它出现在旧 `get_available_providers()` 或被插件自动安装

#### Scenario: Missing or incompatible plugin is explicit
- **WHEN** 配置的库路径不存在或不是可注册的原生库、注册名/EP 不被接受、无匹配设备、options 不受支持或 session 失败
- **THEN** 返回结构化配置/设备错误并带注册阶段与脱敏原因，不尝试其它未声明插件、不动态安装依赖、不把内置 provider 列表当作加载成功

### Requirement: Self-supplied OpenCV builds keep advanced targets available

OpenCV DNN 后端除默认固定 CPU wheel 外，必须（SHALL）支持高级自备构建：探测用户环境的 cv2 版本、实际可用 engine/backend/target，并允许显式选择构建实际报告的 engine/backend/target。只有 `vision.venv` 非空且 `backend=opencv` 的自备环境可以声明 `executionProfile.kind=opencv`；所选组合不在探测列表或真实 forward 失败时显式报 `dnn_device_unavailable`/`vision_model_unsupported`，不自动切回 CPU。默认与托管边界见下列场景。

#### Scenario: Managed ORT venv OpenCV is not a DNN backend profile
- **WHEN** `backend=onnxruntime` 使用已验证托管目标，或试图在 `vision.venv` 为空时声明 OpenCV execution profile
- **THEN** 托管 venv 中的 `cv2 5.1.0.95` 仅用于读图/预处理等 worker 依赖，执行仍由所选 ORT provider 完成，回执 engine 为 `onnxruntime`；不能把它当成默认 OpenCV DNN 5.1 能力或可显式选择的 OpenCV target，非自备 OpenCV profile 按配置错误拒绝

#### Scenario: Self-built OpenCV target is reported and selectable
- **WHEN** 用户自备的 cv2 实际报告某个非 CPU DNN target/backend 与所需 engine，并在高级 execution profile 中显式选择
- **THEN** worker 只按该 profile 设置并尝试加载；成功后回执报告实际 OpenCV 版本/engine/backend/target 与验证范围，未在目标硬件实模通过前不标 verified

#### Scenario: Default wheel cannot pretend to have GPU OpenCV
- **WHEN** 用户未配置高级 OpenCV profile，只请求 GPU，或所选名不在实际探测结果中
- **THEN** 返回 `dnn_device_unavailable` 并列出实际构建的可用 targets；不按枚举存在、OpenCL 编译标志或教程假设开启 GPU，不自动 import ORT 替代


#### Scenario: Advanced OpenCV support does not widen defaults
- **WHEN** 用户未提供自备 `vision.venv` 或 OpenCV execution profile
- **THEN** 默认基础 OpenCV DNN 路径只承诺固定 `opencv-python-headless==5.0.0.93` CPU，其 `requirements.lock`、模型/格式证据和默认选择不被 5.1 改写。托管 ORT runtime venv 自带的 cv2 5.1.0.95 只服务 `backend=onnxruntime` 的 worker/图像预处理，不是可选 OpenCV DNN engine/backend/target，不新增 5.1 classic engine、TensorFlow importer 或 loader 承诺；自备 GPU 或其他 engine 不进入托管安装或默认选择，也不以托管 CPU-only 结论禁止用户选用自己的构建。
### Requirement: Runtime status and removal are non-destructive

`vision_status` 必须（SHALL）报告所选来源、托管目标的支持级别/安装与验证阶段/固定与实际包版本（至少目标 ORT、OpenCV 5.1.0.95、NumPy）/实际 provider，或自备环境的版本、实际 provider 列表、显式 profile 与验证范围；不得泄露令牌、完整 pip 日志或无关环境变量。解除选择不删除文件；卸载只允许针对非活动、非在途使用的托管目标并在共享锁内进行；用户自备 venv、自定义库与默认 OpenCV venv 永不作为托管卸载对象。

#### Scenario: Status distinguishes candidate, advertised and verified
- **WHEN** 某个目标只是目录候选、只安装了包并列出 provider、或只在其它硬件验证过
- **THEN** 状态分别显示候选/未验证/已验证及证据范围，不把任一前者显示为当前 GPU 已用；真实 worker 推理成功后追加本次实际 provider/device

#### Scenario: Switching away does not delete runtime files
- **WHEN** 用户从已验证的 CUDA 目标切回 OpenCV CPU，或解除选择某个自备 provider
- **THEN** 新推理不使用旧 runtime，状态仍可看见已安装目标及其版本，目录、日志与许可通知保留，不改写自备环境

#### Scenario: Active managed runtime cannot be removed underneath work
- **WHEN** 请求卸载当前活动或有推理在途的托管目标，或试图卸载自备 venv
- **THEN** 前者被拒绝并说明先切换/等待，自备路径请求从不执行删除；非活动已验证目标的卸载在锁内原子完成，不触及其它目标

### Requirement: License and distribution metadata are explicit and reproducible

每个托管目标必须（SHALL）固定官方发行源、直接/传递版本与哈希、许可名称/链接和第三方通知，并在确认前展示；安装后记录实际 freeze 与通知。每个托管 venv 的 `opencv-python-headless==5.1.0.95`（Apache-2.0）及其官方许可链接必须单列，ORT 本体 MIT 不得概括 OpenCV 或 NVIDIA/CUDA/cuDNN 等原生依赖，cuDNN 元数据为空时按其官方 SLA 说明而非虚构 SPDX。插件发行物不含 ORT/厂商 wheel、DLL、驱动、权重或运营镜像，不替用户接受条款；默认基础 OpenCV venv 必须（SHALL）由实际探针记录 `pythonVersion` 与 `pythonOrigin`（宿主机检测为 `detected`，插件下载为 `python-build-standalone`）；`vision_status`、licenses 与 `THIRD_PARTY_NOTICES.md` 的 Python 版本和来源必须同源准确，不得把宿主解释器写成下载版本。该边界不是法律结论，发布前人工复核。

#### Scenario: CUDA plan discloses proprietary libraries
- **WHEN** 用户展开 Windows/Linux NVIDIA CUDA 清单
- **THEN** 清单区分 MIT 的 ONNX Runtime 与独立许可的 NVIDIA 运行库，列明确切 extras/解析版本、来源、大小和许可链接，需再次确认；不写成整套单一 MIT，也不在插件内下载缓存再分发

#### Scenario: Package artifact contains no runtimes or weights
- **WHEN** 发布构建生成 npm tarball 与扩展资产
- **THEN** 包内没有 ORT/CUDA/cuDNN/DirectML/ROCm/OpenVINO/QNN wheel、原生 DLL、GPU 驱动或 `.pt`/`.onnx`/`.tflite`/`.pb` 权重；只有运行时代码、固定清单、许可元数据与安装逻辑，模型和第三方 runtimes 只存在用户共享数据目录或自备环境

#### Scenario: Installed versions can be audited without secrets
- **WHEN** 安装/验证完成或失败
- **THEN** 状态与脱敏日志列出实际已安装版本（含目标 ORT、OpenCV 5.1.0.95、NumPy）和与计划的偏差，不记录认证令牌或完整环境变量；失败目标不伪造 lock/freeze，发布前许可/通知人工复核项保持可追溯

#### Scenario: Default interpreter version and provenance are truthful
- **WHEN** 插件在宿主机检测到可用解释器并成功创建默认基础 OpenCV venv，或没有可用宿主解释器而下载 python-build-standalone，随后上报状态并生成许可通知
- **THEN** 安装器从实际 venv 解释器探针读取版本并记录 `pythonVersion`；宿主检测来源记 `pythonOrigin=detected`，只有下载的托管解释器记 `pythonOrigin=python-build-standalone`。`vision_status`（含 env）、licenses 的 Python version 与 `THIRD_PARTY_NOTICES.md` 的 Python 行必须使用同一实际版本与对应来源，宿主 Python 标为宿主环境提供而非插件下载，下载解释器才标 python-build-standalone 官方来源

#### Scenario: Recovery refreshes notices from the actual interpreter
- **WHEN** Gateway 再次调用安装器检查或恢复一个已存在的托管 venv，需要重新探测依赖并发布/保持 `ready`
- **THEN** 安装器重新读取 venv 的实际 Python 版本，并保留有效来源或对旧状态依据实际基础解释器判断，重新生成与真实版本/来源一致的 licenses 与 notices；旧的硬编码或过期通知不得覆盖恢复结果，缺少来源的旧状态不得仅因曾下载过而把宿主解释器误标为 python-build-standalone

### Requirement: Verified CUDA remains executable by the production worker

托管 CUDA 目标的验证与生产 worker 必须（SHALL）采用同等原生库加载契约：对同一隔离 venv，smoke 能加载的已安装 CUDA/cuDNN 库在生产 worker 中也必须无需用户激活 shell、改系统 PATH 或额外手工设置即可加载。仅 smoke 单独预加载成功不能发布会被真实推理回落 CPU 的 `ready/verified` 指针。

#### Scenario: Verified CUDA remains loadable by the production worker
- **WHEN** Windows x64 或 Linux x86_64 的 CUDA 目标 venv 安装了 pip 分发的 CUDA/cuDNN 库，安装 smoke 成功并准备发布 ready/verified
- **THEN** 生产 worker 用同一目标解释器加载其已安装库并以实际 `CUDAExecutionProvider` 为首选 provider 建立 session 运行真实模型；smoke 与 worker 的加载策略一致，仅有 smoke 的独立预加载成功不算该环境已可被生产路径使用
