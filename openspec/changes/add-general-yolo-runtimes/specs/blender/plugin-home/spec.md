# Spec Delta

## MODIFIED Requirements

### Requirement: DNN apply and probe are exposed in settings

DNN 分组必须（SHALL）提供“保存并应用”“检测可用性”“取消等待”“回滚上一版”，显示 phase、active/pending revision、waitingFor、lastSwitchError 与当前执行来源。保存并应用写候选 DNN 配置并调用 owner-only `/dsh-blender` RPC 的 `dnn.apply`：无在途立即生效，有在途登记 pending，不把 pending 显示为已生效。检测可用性调用 `dnn.probe` 使用候选配置，逐项显示 pass/warn/fail 与 fix，不写快照、不改变 Gateway、不加载模型；保存后自动再探一次。

#### Scenario: Probe explains a missing dependency
- **WHEN** 候选配置为 `backend=onnxruntime`，自备 venv 缺少 `onnxruntime`，或所选托管目标未安装/未 verified
- **THEN** 检测结果给出对应 fail、目标/环境与修复入口；不保存、不启动 worker、不自动安装、不改变当前生效配置

#### Scenario: Pending switch can be cancelled
- **WHEN** 配置卡显示 pending revision，用户点“取消等待”
- **THEN** 宿主用当前 active 配置写新 revision，取消 pending，配置卡恢复显示 active 已生效；在途请求不受影响

#### Scenario: Downloaded model is usable without restart
- **WHEN** 用户确认下载 `yolov5n`，宿主完成校验、写 labels 与 legacy `models.yml` 条目
- **THEN** 配置卡提示可使用，下一次 `vision_detect` 直接用该模型，不要求重启 Gateway；新 manifest 模型也按同一热应用规则被发现

#### Scenario: Probe shows model task and adapter diagnostics
- **WHEN** 候选配置含分类、分割或检测 manifest，或 manifest 声明未知 adapter/缺文件
- **THEN** 配置卡逐项显示格式、task、adapter/version、文件与兼容性检查结果；未知/缺项为 fail 并给修复，不把任意 ONNX 标成可用

### Requirement: DNN experimental status and DIY docs are discoverable

DSH 插件设置必须（SHALL）把 `features.dnn` 标为“实验性”，显示影响说明（OpenCV DNN 通用模型接入而非只 YOLO、默认 CPU、结果/模型兼容差异、可选 ONNX Runtime 与硬件边界），并链接到 `https://github.com/sixtysevenlf/dsh-blender-plugin/blob/main/docs/vision-custom-backend.md`；说明托管 ORT venv 自包含 `opencv-python-headless==5.1.0.95`/NumPy/ORT，而默认基础 OpenCV venv 仍固定 `5.0.0.93`，二者不混用。共享视觉资产初始化时在 `vision/models/GPU-DIY.md` 缺失才创建中英双语快捷说明，已存在不得覆盖；`vision_status.dnn.docs` 返回该路径与同一 URL。打开 DNN 或页面不安装 runtime、驱动、模型权重。

#### Scenario: Experimental badge and link are visible
- **WHEN** 用户打开 Blender 配置页的 DNN 分组
- **THEN** 开关旁显示“实验性”与通用模型/默认 CPU/结果边界说明和可点击文档链接，并区分默认 OpenCV（基础 venv 5.0.0.93）、可选托管 ORT（自包含 cv2 5.1.0.95/NumPy/ORT）、自备 runtime/EP 三种路径；不自动安装或 import ONNX Runtime

#### Scenario: Model directory has a bilingual quickstart
- **WHEN** 插件首次初始化共享视觉资产目录且 `vision/models/GPU-DIY.md` 不存在
- **THEN** 创建含中英文小节的快捷说明，涵盖默认 CPU、通用 manifest/adapter、legacy models.yml、自备 venv/provider/plugin、托管 runtime 与许可证边界；再次激活或文件已存在时不覆盖用户内容

### Requirement: Custom DNN backend settings are validated safely

`vision.venv` 默认空（使用托管环境），非空时必须（SHALL）是用户自备 venv 的绝对路径，只读使用且不作为托管安装目标。`vision.dnn.backend` 默认 `opencv`、`vision.dnn.device` 默认 `cpu`。新增 `vision.dnn.runtime` 默认空，只接受空、`cpu`、`cuda`、`directml` 托管目标，不接受任意路径或包名；新增高级 `vision.dnn.executionProfile` 默认空，只用于用户自备环境的显式 provider/options、plugin 注册或自备 OpenCV engine/backend/target，不含可执行代码。校验失败返回明确配置错误，不静默改值或切回其它环境。

#### Scenario: Custom backend requires a custom venv
- **WHEN** 用户设置 `backend=onnxruntime`，但 `vision.venv` 与 `vision.dnn.runtime` 都为空，或自备 venv 缺少 ORT
- **THEN** `doctor`/`vision_status` 报告 `dnn_backend_unavailable` 或 `vision_custom_env_invalid`，提示配置自备环境或显式选择并安装托管目标；后台不自动安装

#### Scenario: Selected but unverified managed target is not used
- **WHEN** `vision.dnn.runtime=cuda` 但该目标从未安装、安装失败或验证失败
- **THEN** `doctor`/`vision_status` 报告 `vision_runtime_not_ready` 并带目标状态与修复入口，不自动回退 OpenCV/CPU 或借用其他 runtime

#### Scenario: Managed CPU is a distinct valid target
- **WHEN** 用户在配置页确认并成功安装受管 CPU 目标，保存 `backend=onnxruntime`、`runtime=cpu`、`device=cpu`
- **THEN** worker 使用该 verified CPU venv 的真实 CPU provider 及其自包含的 `opencv-python-headless==5.1.0.95`/锁定 NumPy/`onnxruntime==1.30.0`，状态显示托管来源、实际依赖版本与 `runtime=cpu`，默认基础 OpenCV venv（5.0.0.93）包集合不变

#### Scenario: Default inference remains CPU
- **WHEN** 用户启用 `features.dnn` 但未修改 backend/device/venv/runtime/profile
- **THEN** `doctor` 与 `vision_status` 报告 `backend=opencv`、`device=cpu`，插件不 import onnxruntime、不自动探测切换 GPU

#### Scenario: Self-provided advanced settings are accepted without whitelist
- **WHEN** `vision.venv` 非空，用户显式选择该环境实际报告的 `ROCMExecutionProvider`/`MIGraphXExecutionProvider` 或配置兼容的 plugin profile、自备 OpenCV engine/backend/target
- **THEN** schema 只校验类型与 profile 字段/路径，不要求名称属于托管目标；诊断如实显示实际环境、注册/验证阶段与范围，选项非法或库不可用时给结构化错误而非改写成其它 provider

## ADDED Requirements

### Requirement: DNN settings present three execution paths explicitly

配置页必须（SHALL）把默认 OpenCV CPU、可选托管 ONNX Runtime、用户自备 runtime/高级 execution profile 显示为三条可区分的路径，标出当前来源、选择/验证状态、硬件/平台前提与回退行为。硬件探测只能推荐，不替用户选择；未验证/候选不得显示绿色就绪。用户可以只启用 DNN 留在默认 OpenCV CPU、显式确认托管安装、或指向已自备环境；页面不暗示后两者是唯一 GPU 途径，也不把自备方案藏在不可编辑的代码配置里。

#### Scenario: First enable explains choices without installing
- **WHEN** 用户首次打开 `features.dnn` 且没有托管 ORT
- **THEN** 页面说明当前是 OpenCV CPU 可直接使用、可选安装托管 CPU/CUDA 或使用自备环境；安装操作需进入清单确认，打开开关不下载任何内容

#### Scenario: Hardware advice never auto-selects
- **WHEN** 探测到 NVIDIA、AMD 或无受支持 GPU
- **THEN** 页面分别给出合适推荐或默认 CPU 提示；保存前的活动配置不变，不因显卡名字自动安装、启用 EP 或承诺性能

#### Scenario: Advanced self-provided state is visible
- **WHEN** 用户已在自备环境安装 ROCm/MIGraphX/OpenVINO/CoreML 等非托管 EP 或 plugin EP，或自备带其它 DNN target 的 cv2
- **THEN** 页面可查看实际版本、provider/设备列表与验证范围，并可编辑/选择其显式 execution profile；不因不在托管目录隐藏入口或报“不支持自定义”，也不声称这些组合已被插件验证/安装

#### Scenario: Linux AMD is manual but fully configurable
- **WHEN** 配置页在 Linux AMD 请求托管 ROCm 一键安装
- **THEN** 托管入口明确 `vision_runtime_unsupported`、不启动 pip；同时可见指向自备 ROCm/MIGraphX venv、显式 provider 与排障文档的入口，不是只留一句“不支持”

### Requirement: Managed runtime controls are human-only and recoverable

DSH Blender 配置页必须（SHALL）提供托管运行时区域：按当前 OS/架构/硬件展示目标适用性、候选/已验证状态、清单、确认安装、取消、重试、日志/许可与保存应用。只经 owner-only `/dsh-blender` 设置 RPC 驱动，不新增 Agent 可调用的安装/卸载工具或 op；进度只在真实验证通过后显示 ready，失败保留旧 verified 并给修复/清理/重试，安装成功不自动改活动配置直到用户应用。

#### Scenario: License review precedes install
- **WHEN** 用户点击 CUDA 或其它托管目标的安装入口
- **THEN** 先展示由目录生成的精确包/版本/哈希、官方源、许可证链接、体积、驱动/平台前提与 NVIDIA 等专有组件提示，其中每个目标都单列 `opencv-python-headless==5.1.0.95`（Apache-2.0）、锁定 NumPy 与目标 ORT 栈，并区分 ORT MIT、OpenCV Apache-2.0 与 NVIDIA/DirectML 等专有条款；再次确认才开始，取消不改变磁盘、安装状态或 active 配置

#### Scenario: Installing reports progress without claiming success
- **WHEN** 安装处于创建环境、下载依赖、安装、加载原生库或真实模型验证任一阶段
- **THEN** 配置卡显示目标、阶段、脱敏日志入口与取消操作，目标保持非 ready；验证失败显示 `vision_runtime_verify_failed`/根因和重试，不显示绿勾或 GPU 已可用

#### Scenario: Ready runtime can be applied to current profile
- **WHEN** CUDA 目标在受支持环境 verified，用户显式保存/应用 `backend=onnxruntime`、`runtime=cuda`、`device=gpu`
- **THEN** 宿主原子写当前 profile 快照并复用现有两阶段热切换，状态显示 activeRevision、来源与验证范围；其他 profile 的配置/Gateway 不重启或改写

#### Scenario: Installer RPC is unreachable from agent tools
- **WHEN** 检查 Agent 可见的六个工具、`contracts/source` 生成的 op/catalog 与 RPC
- **THEN** 只新增读取/推理用途的 host-local `vision_infer`，没有 Agent 可调的 runtime install/remove/upgrade RPC；安装控制仅 owner-only 设置 RPC，catalog/tool-surface 计数由单一来源同步更新，不把新增 op 伪装成保持 239 个

#### Scenario: Failed or cancelled install is recoverable
- **WHEN** 用户取消安装、网络/pip 失败或验证失败后再点重试/清理
- **THEN** 旧已验证 runtime 与默认 CPU 保持可用，失败/取消目录不 ready，重试重新生成安装 id 并再次走显式确认/进度，不静默安装或删除其它目标

### Requirement: Model settings expose generic task metadata without dropping legacy presets

配置页与 `vision_status` 必须（SHALL）为已声明模型显示 id/version、格式、task、adapter id/version、文件/labels 完整性和已验证/未验证/不支持状态，不把非检测模型显示成检测器。空目录时原有 YOLOv5 预设下载入口与 GPL/来源说明继续存在且仍只由人类确认，不与通用模型安装混淆；新增通用模型由用户显式放置 manifest/文件或自备工具准备，插件不自动下载权重。

#### Scenario: Generic models show their actual task
- **WHEN** 目录含已验收的分类、embedding、分割、人脸与检测 manifest
- **THEN** 状态逐项显示相应 task、adapter、格式和验证等级；不按文件名把模型误显示为检测器，也不显示未安装 runtime 能保证运行

#### Scenario: Legacy preset remains available and licensed
- **WHEN** 用户启用 DNN 且模型目录为空，打开原先的预设列表
- **THEN** 仍列出固定的 YOLOv5 v7.0 n/s/m/l/x、来源、大小与各自许可/权重限制，默认不开始下载；确认后的行为与旧 `models.yml` 兼容，新增通用入口不自动下载任何模型

