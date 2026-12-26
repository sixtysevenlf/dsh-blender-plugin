# 视觉检测自定义后端（DNN / ONNX Runtime） · Vision custom backend

适用版本：v3.1.0-alpha.2（OpenSpec change `blender-vision-opencv`）。本文件是 DNN 自定义推理环境的完整事实源；模型目录里的 `GPU-DIY.md` 是同一内容的快捷版。

## 中文

### 0. 一句话结论

DNN（`vision_detect`）默认使用 **OpenCV DNN + CPU**，不安装、不打包、也不默认 import `onnxruntime`。除自备环境外，插件还提供**可选、需人类在设置页确认清单的托管 ONNX Runtime 目标**（CPU/CUDA/DirectML；见 [vision-runtimes.md](vision-runtimes.md)）；它不会自动安装、不会自动改 active，也不会修改自备 `vision.venv`。本文余下平台组合是自备/高级 DIY 路径：插件只对自备环境做 **import / provider 校验**，默认不替你安装驱动、CUDA/cuDNN 或 ONNX Runtime，也不保证所有平台与驱动组合可用。

### 1. 边界（先读）

- **不做**：未经人类确认自动安装运行时、自动装驱动、自动配 CUDA/cuDNN、联网下载模型、运行期联网校验、静默回退到未声明的 backend；不修改、不删除自备 `vision.venv` 或默认 OpenCV venv。
- **做**：读取你显式填写的 `vision.python` / `vision.venv` / `vision.dnn.backend` / `vision.dnn.device` / `vision.dnn.executionProfile`；启动一次性 probe 进程校验 import、provider 与 profile 结构；把不满足条件的组合报成结构化错误（`vision_custom_env_invalid`、`dnn_backend_unavailable`、`dnn_device_unavailable`、`dnn_config_invalid`）。托管目标（`vision.dnn.runtime`）仅在人类通过 owner-only 设置 RPC 确认固定清单后安装，并需通过真实 strict smoke 才写 verified 指针；细节、许可与恢复见 [vision-runtimes.md](vision-runtimes.md)。
- `backend=onnxruntime` 或 `device=auto|gpu` 时，插件只确认“包能 import、provider 在列表里”不等于模型/设备已验证；**不保证**模型在你的驱动/显卡上一定跑得起来。自备标准 provider、未知实际 provider、插件 EP 与自建 OpenCV 构建均按实际报告名称保留并可显式选择，不要求落到托管 pin。
- 预设模型来自 ultralytics 官方 release，许可 **GPL-3.0**；使用与再分发前请自行确认许可义务。
- 本文不涉及任何凭据；插件不需要 token、账号或云端密钥。

### 2. 模型目录与 `models.yml`

模型与托管环境属于**共享视觉资产**，默认位于共享 root 下（不是某个 profile 的私有 home；`DSH_BLENDER_SHARED_HOME` 可覆盖，且只改变共享 root，不移动 profile home）：

```text
<shared root>/vision/models/      # 默认 $DSH_HOME/dsh-blender/vision/models
  GPU-DIY.md              # 本文件的快捷版，插件激活时缺失才复制，不覆盖用户文件
  coco80.txt              # 预设下载时补齐的 80 类标签
  models.yml              # 模型清单（OpenCV FileStorage 可读）
  <你的子目录>/*.onnx      # 任意深度，宿主递归扫描
```

- 旧 `models.yml` / `vision_detect` 路径仍为 **YOLOv5 only**（只接受 `postprocessing: yolov5`）；通用模型通过 `vision_infer` + 自包含 `model.json` manifest 支持更多任务与模型（classification、embedding、object_detection、semantic_segmentation、face_detection，已验收列表与证据见 [vision-models.md](vision-models.md)）。
- 每个 profile 的默认 `vision.model` 仍为 `yolov5n`、`features.dnn` 默认关闭，活动选择与 DNN 快照保存在当前 profile 的 `<profile home>/vision/runtime.json`（不共享）。共享目录已有其他模型不会改变当前 profile 的默认选择。
- **不自动下载**，也不自动切换模型：只有人类在下载弹窗明确确认后才下载固定 YOLOv5 预设；当前默认 id 缺失时返回未配置/缺失错误。
- **复用**：任一 profile 已放入共享目录的模型或下载的预设，其他 profile 使用相同 id 时直接复用，不复制到 profile home、不重复下载；仅存在于共享目录但无 `models.yml` 条目的 `.onnx` 不会自动注册。
- 共享写入（`models.yml`/labels/模型下载与共享 venv 安装）统一使用 `<shared root>/vision/install.lock`（含 pid/进程启动时间/hostId/获取时间，支持忙/超时/过期回收；空/损坏残余锁超过 30 秒宽限期后隔离为 `install.lock.malformed-*` 保留证据，新锁在宽限期内仍 fail closed），原子 rename，已有同名 key 不覆盖。
- **旧共享视觉资产**（模型、`models.yml`/labels、venv、cache）保留在原位，可继续复用并原子新增/更新。

`models.yml` 用 OpenCV 5 `samples/dnn/models.yml` 的键名与语义；宿主不解析 YAML，worker 用 `cv.FileStorage` 读取。顶层 key 就是模型 id（对应 `vision.model`）：

```yaml
%YAML:1.0
---
yolov5n:
  model: yolov5n.onnx
  labels: coco80.txt
  width: 640
  height: 640
  postprocessing: yolov5
  rgb: true
```

校验规则（probe 与 worker 一致）：

- 必填：`model`、`width`、`height`、`postprocessing`；`labels` 可省略。
- `postprocessing` 本期只支持 `yolov5`。
- `width` / `height` 必须为正数。
- `rgb` 可省略，接受 `true/false`、`0/1`、`yes/no`、`on/off`（大小写不敏感）；宿主下载弹窗写的就是 `rgb: true`。
- `model` / `labels` 必须是模型目录内的相对路径；绝对路径、`..` 逃逸与符号链接越界会被拒绝。
- `labels` 文件必须存在且非空（当前不强制 80 行，自定义类别集可以不是 COCO）。
- 缺少 `vision.model` 对应条目 → `vision_model_unconfigured`；条目存在但文件缺失 → `vision_model_missing`；字段/后处理/路径非法 → `vision_model_unsupported`；启用了 DNN 但模型目录完全没有 `.onnx` → `dnn_no_model`。

下载弹窗只会写 `models.yml` 里**不存在**的同名 key；已有条目不会被覆盖。手动放模型时把 `.onnx` 放进模型目录任意子目录，并在 `models.yml` 增加顶层 key。

#### 2.1 通用模型清单（model.json v1）

新模型使用共享模型目录下的自包含目录与纯 JSON `model.json`（v1），字段、硬上限、错误码与受控 adapter 扩展规则见 [vision-models.md](vision-models.md)。发现器只查找 `model.json`；旧 `models.yml` 继续由 legacy 桥解析，YOLOv5 配置无需迁移。`model.json` 与所有引用文件必须是模型目录内相对普通文件，拒绝绝对路径、`..`、URL、符号链接；任一大小/数量硬上限超限返回 `vision_model_unconfigured`，不静默截断。某 task/adapter 只有在注册且通过真实模型证据后才会标 `verified`。

#### 2.2 render pass manifest 字段

`vision_pass` 读 `blender_run(kind="render", passes=[...])` 写出的 manifest：

- depth：`dtype:"uint16"`、`range:[0,1]`、`surfaces:camera`、`near`/`far`、`noGeometryValue:0`（**唯一**无效值）、`clampedAt:"far"`、`decodeFormula`。渲染侧把 `[near, far]` 重映射到 `[1/65535, 1]`，所以 near 平面对应原始值 1/65535；原始值 0 专门表示“无几何”，不是 near。远端裁到 far，表现为 `clampedAt:"far"`。
- normal：`encoding:"n*0.5+0.5"`、`coordinateSpace:"camera"`。Normal pass 在 Cycles 与 EEVEE 下都是世界空间，渲染脚本对**每个引擎**都做世界→相机的 numpy 转换（Cycles 也走同一条路径），所以 manifest 声明相机空间时消费者无需再转换。
- object_index：`mapping`（`pass_index` → 对象名）与 `background:0`；`object_index` **只支持 Cycles**，EEVEE / Workbench 下请求它会得到 `stage=input` 的 `pass_unsupported`，错误里点名当前引擎并提示改用 `CYCLES` 或去掉该 pass。
- 分析结果在 `roi.stride > 1` 时带 `sampled:true`（像素计数是采样计数，不是全图计数）；object_index 行另带 `unmapped_pixels`，统计不在 `mapping` 里的非背景索引。

### 3. 推理后端与三条运行路径

除默认 OpenCV CPU 与自备 venv 外，可选托管 ONNX Runtime（CPU/CUDA/DirectML）仅在人类通过 owner-only 设置页确认固定清单后安装并做 strict smoke 验证，不改写自备/默认 venv；详见 [vision-runtimes.md](vision-runtimes.md)。下表是 legacy/默认后端字段；`vision_infer` 通用模型与两者兼容。

| backend | 默认 | 运行位置 | 依赖 | 说明 |
|---|---|---|---|---|
| `opencv` | ✅ | 本机 CPU | 托管 venv 内的 `opencv-python-headless` + `numpy` | 不开 GPU，不 import `onnxruntime`；`device` 必须是 `cpu` |
| `onnxruntime` |  | 你提供的 venv | 你自行安装的 `onnxruntime` 发行包 | 插件只校验 import 与 providers；`device=cpu/auto/gpu` |

插件维护两类独立 venv（profile home 只保留 `runtime.json`/`runtime-state.json` 与私有缓存）：默认基础 OpenCV venv（共享 `<shared root>/vision/venv`，固定 `opencv-python-headless==5.0.0.93` + NumPy，供默认 OpenCV DNN 路径与既有 5.0.0.93 模型/格式证据使用）；可选托管 ONNX Runtime venv（`<shared root>/vision/runtimes/<target>/<installationId>/`，每个都自包含目标 ORT + `opencv-python-headless==5.1.0.95` + 锁定 `numpy==2.4.6` + 传递依赖，`cv2 5.1.0.95` 只服务 ORT worker 读图/预处理/labels，不充默认 OpenCV DNN 后端或已移除的 classic engine/TensorFlow importer）。一旦设置非空 `vision.venv`，插件**完全使用你的 venv**：不创建、不 pip、不回退，也不要求版本等于托管 pin。因此你的 venv 里必须至少有：

```text
numpy
opencv-python-headless          # 用于读图、FileStorage；默认 OpenCV DNN 后端也依赖它（默认基础 venv 仍为 5.0.0.93）
onnxruntime 或平台对应发行包      # 仅 backend=onnxruntime 时需要
```

#### 3.1 Runner、格式能力与动态 provider / plugin profile（v1）

- 任务 adapter 的预处理/解码与 runner 分离；runner 按 manifest 绑定命名输入/输出，返回原始张量与执行回执。默认 `opencv` + `cpu` 是 FP32 基线，不 import `onnxruntime`。OpenCV 格式 loader 表按当前实际构建动态探测：`onnx`、`tflite`、`tensorflow` 在固定 pip wheel 可用；`opencv-ir` 仅当构建配置实际包含 OpenVINO/Inference Engine 后端时可用（固定 `opencv-python-headless==5.0.0.93` wheel 不含该后端，保持 candidate/unsupported）；Caffe、Darknet、Torch7 不在 v1 可用列表。真实非 ONNX 模型前向证据见 [vision-models.md](vision-models.md) §6。托管 ORT venv 的 `opencv-python-headless==5.1.0.95` 只用于 ORT worker 的读图/预处理/labels，不用于 OpenCV DNN loader/classic engine/TensorFlow importer 证据；OpenCV DNN 的固定 wheel 证据仍以默认基础 venv 的 `opencv-python-headless==5.0.0.93` 为准。
- ONNX Runtime provider 只有一套动态发现：读取实际导入包的 `__version__`、`__file__` 与 `get_available_providers()`。已知名称 `CUDAExecutionProvider`、`TensorrtExecutionProvider`、`DmlExecutionProvider`、`ROCMExecutionProvider`、`MIGraphXExecutionProvider`、`OpenVINOExecutionProvider`、`CoreMLExecutionProvider`、`CPUExecutionProvider` 只用于建议类别和 `auto` 排序；`AzureExecutionProvider` 与未知名称原样保留，但不会仅因名字被当成 GPU。**advertised（列表里出现）不等于已注册、已执行或 verified**。`device=gpu` 看不到已知加速 provider 或 strict session 失败时返回 `dnn_device_unavailable`，不回退；只有 `device=auto` 允许回落 CPU 并记录 reason。旧自备 ORT 不支持 `disable_fallback` 时记录 `strictLimitations`，仍以实际首选 provider 与真实前向证据判断。
- ORT 原生库预加载与协议隔离（2.9/2.10）：导入 onnxruntime 后、创建首个 session 前，worker 在当前隔离解释器内**只读预加载该 venv 已安装的 pip NVIDIA 库**（有公开 `preload_dlls` 时按该 API 调用；否则只读扫描 venv 的 `site-packages/nvidia/cu13/bin/x86_64`、`nvidia/cudnn/bin`（Windows）或 `nvidia/cu*/lib`、`nvidia/cudnn/lib`（Linux）布局），不安装驱动/运行库，不修改 `PATH`、venv、系统配置或文件。显式请求的 provider 不在 `get_available_providers()` 真实列表时，在预加载/session/forward 前返回结构化 `dnn_device_unavailable`（`details.requestedProvider`/`availableProviders`/`actualProviders=[]`）；session 创建后调用 `get_providers()` 核对实际首选 provider，若被回退（如 ORT 静默落到 CPU）则关闭 session、不执行 CPU 前向并返回 `dnn_device_unavailable`。显式 GPU 失败不回退 CPU；仅 `device=auto` 可按既有规则以 CPU 完成并带脱敏 `fallbackReason`；默认 OpenCV 恒 `provider=null`。ORT/CUDA/cuDNN 在 import 后探测、DLL 预加载、session/元数据、forward 与关闭阶段写到原生 stdout/stderr 的警告、`EP Error`、provider options 解析失败或 `Falling back to CPU` 由 fd 级隔离捕获。**Windows ORT 1.30 原生 stderr 可能是 UTF-16LE**（如无 BOM 的 `1b 00 5b 00...` NUL 交错形状，也支持 UTF-16LE BOM）；捕获按 BOM/宽字符 NUL 形状解码 UTF-16LE，普通 ASCII/UTF-8 保持正常（截断奇数字节/多字节不崩溃），再去除 ANSI CSI/SGR/OSC/ESC 控制噪音，在完整可读文本上脱敏（含宽字符里的 `TOKEN=...`、`Bearer ...`、URL userinfo），最后折叠空白并有界截断；仅进入 stderr 日志（`vision-worker.log`）与错误 `details`，协议 stdout 只输出 JSON-lines，不因原生诊断变成 `vision_protocol_error`。日志/details 为可读文本，不含 NUL 交错、逐字符空格或 ANSI 噪音，凭据不可还原。失败 details 含 `provider`/`requestedProvider`/`availableProviders`/`actualProviders`/`actualProvider`/`packageVersion`/`strictLimitations`（如 ORT 1.30.0 未暴露 `disable_fallback` 时如实记录，不伪造已禁用）/`optionKeys`/脱敏 `rawReason`/`message`/有界 `nativeDiagnostics`。
- 执行来源解析优先级：非空 `vision.venv`（自备）→ `backend=opencv` 默认 CPU → `vision.venv` 为空且 `backend=onnxruntime` 时选择 `vision.dnn.runtime` 对应托管目标。托管目标只接受 `<shared root>/vision/runtime-install-state.json`（`schemaVersion:1`）中已验证的 `targets.<target>.ready`（`installationId`/`directory`/`python`/`provider`/`engine`/`verifiedAt`，以及实际 `ortVersion`/`opencvVersion`/`numpyVersion`）；未选目标返回 `dnn_backend_unavailable`，未 ready/状态不完整返回 `vision_runtime_not_ready`，不回退默认 venv/CPU/其它 target。托管目标不允许 `executionProfile` 覆盖；自备 `vision.venv` 与 `runtime` 并存时自备优先。未执行时状态投影保持 `provider=null`、`verified=false`，只区分 `configured`/`advertised` 能力阶段；实际 provider 只写进真实执行回执（OpenCV 恒为 `null`，ORT 必为非空字符串）。
- `executionProfile` 严格 schema：JSON ≤16 KiB、`schemaVersion:1`、顶层未知字段拒绝、`options` ≤32 键（键名 `^[A-Za-z_][A-Za-z0-9_.-]{0,63}$`，值仅 bool/有限数 ≤2^53-1/≤256 字符无 NUL string）、`ort-plugin` 仅现存绝对普通库路径且 v1 拒绝 `module`。`ort-builtin`/`ort-plugin` 要求 `backend=onnxruntime` 且 `vision.venv` 非空；`opencv` profile 要求 `backend=opencv` 且 `vision.venv` 非空。非法统一 `dnn_config_invalid`（`details.field`/`reason`），不回显 option 值或完整私有路径。合法 `ort-builtin` 示例：

```json
{"schemaVersion":1,"kind":"ort-builtin","provider":"CPUExecutionProvider","options":{"intra_op_num_threads":2}}
```

  非法示例（都会在保存/解析/请求前以 `dnn_config_invalid` 拒绝）：`{"schemaVersion":1,"kind":"ort-builtin","provider":"CPUExecutionProvider","module":"evil"}`（未知字段 `module`）、`{"schemaVersion":1,"kind":"ort-plugin","libraryPath":"relative/evil.dll","registrationName":"r","epName":"E"}`（非绝对现存普通文件）、`{"schemaVersion":1,"kind":"ort-builtin","provider":"CPUExecutionProvider","options":{"nested":{}}}`（options 值非标量）。
- 自备 OpenCV 高级 executionProfile 只按该 cv2 实际暴露的枚举名解析（不跨版本复制数字枚举）：

```json
{"schemaVersion":1,"kind":"opencv","engine":"ENGINE_OPENCV","backend":"DNN_BACKEND_CUDA","target":"DNN_TARGET_CUDA"}
```

  未知或未报告的 engine/backend/target 名称、以及显式 target 上的 forward 失败都显式报 `dnn_device_unavailable` / `vision_model_unsupported`，不切回默认 CPU；成功回执记录实际 cv2 版本、`engine=opencv.dnn`、实际小写 target/device 与 `provider=null`。**真实自建构建验收（2026-12-26，替代旧 CPU-only 降级结论）：** 可得的默认 cv2 4.10.0、pinned headless 5.1.0.95、自备 `opencv-python==5.1.0.95` wheel 仍只报告 CPU；获用户明确授权后，验收员仅在仓库 ignored scratch 构建 OpenCV 5.1.0 CUDA 12.9/cuDNN 9.29.0，实际枚举 `ENGINE_AUTO/ENGINE_OPENCV/ENGINE_ORT`、CUDA targets `[6,7]`。更早自编 4.12.0 没有 `ENGINE_*`，显式 profile 被如实拒绝为 `dnn_device_unavailable` 且不回退，不作为通过。最终自建构建经真实宿主产品 worker 以 `{schemaVersion:1,kind:opencv,engine:opencv,backend:cuda,target:cuda}`（实际解析到 `ENGINE_OPENCV (1)`、`DNN_BACKEND_CUDA (5)`、`DNN_TARGET_CUDA (6)`）成功：`execution={backend:opencv,engine:opencv.dnn,target:cuda,device:cuda,provider:null,dtype:float32}`、cv2 5.1.0、raw float32 logits 1000 个、provider=null；top-5 概率与独立直接 cv2 CUDA forward 完全一致（`maxAbs=0.0`），同构建 CPU control 与产品 `maxAbs=0.0009868790158406582` 且 raw logits maxAbs=0.013308525085449219，证明未回退 CPU（worker 也未安装/导入 ORT，该构建 `ONNX Runtime: NO`）。只签本机 RTX 3070 Laptop 的该 scratch 构建/模型/adapter/CUDA FP32 target，不发布该构建或承诺其它版本/硬件；详见 [vision-runtimes.md](vision-runtimes.md) §9。
- 受控 ORT plugin EP profile v1 只接受显式原生插件库绝对路径（存在的 `.dll`/`.so`/`.dylib` 普通文件或指向普通文件的 symlink）、`registrationName`、`epName`，可选 `deviceSelector`（`epVendor`/`deviceType`/`ordinal`，ordinal 0..255，缺省 0）与扁平 `options`：

```json
{
  "schemaVersion": 1,
  "kind": "ort-plugin",
  "libraryPath": "C:\\native\\my_ep.dll",
  "registrationName": "my_ep_registration",
  "epName": "VendorPluginExecutionProvider",
  "deviceSelector": {"epVendor": "VendorX", "deviceType": "NPU", "ordinal": 0},
  "options": {"device_id": 0}
}
```

  v1 **不接受** `module` 或其他未知字段；相对路径、`..`、URL、缺失/非原生库在加载前以 `dnn_config_invalid` 拒绝，不 import 任何插件 Python 包。worker 只调用 ORT 公开 API：`register_execution_provider_library` → `get_ep_devices` → 按 `epName` 及精确 `epVendor`/`deviceType` 过滤、按实际设备标识稳定排序取 `ordinal` → `SessionOptions.add_provider_for_devices` → strict session；失败带 `registrationStage`（缺 API/注册/设备枚举/设备选择/加 provider/建 session/实际 provider 校验）并脱敏（不回显 options 值或完整库路径），不尝试其他插件或 CPU 回退；关闭会话释放后调用 `unregister_execution_provider_library`。共享注册生命周期：同一 worker 只有一个受控 plugin profile，其进程级 registration 由多个缓存 session 共用，首次成功 load 才注册，失败的新 session 不清除已有注册；close/owner cleanup 必须清除 session/plugin 引用并回收后才在最后一个使用者释放时 `unregister_execution_provider_library`（真实 ORT 1.30 Python session 无 `close()`）；worker 在 graceful shutdown 与 EOF 都释放自有缓存。**严格实机验收（2026-12-26，替代旧降级结论）：** 官方 PyPI `onnxruntime-ep-openvino==1.9.0` 仅在自建隔离 scratch venv 中、移开会令本机 OpenCL 崩溃的可选 GPU 子插件后，用其 CPU 设备真实注册、选择并执行。真实产品 `ort-plugin` 请求返回 `ok=true`、实际 `provider=OpenVINOExecutionProvider`、设备 `CPU:7`、cv2 5.1.0/NumPy 2.4.6/ORT 1.30.0，top-5 与独立 ORT `CPUExecutionProvider` 参考 `maxAbs=9.092834584445431e-7 ≤ 1e-5`。验收发现并修复了重复注册、失败 load/提前 close 注销共享库、仍持有 session 时注销及 shutdown 未释放缓存的真实产品缺陷；修复后 raw worker 热 retire 三次真实 forward 后正常注销并 `exit code=0`。不签 GPU、其它插件/平台或托管分发，详见 [vision-runtimes.md](vision-runtimes.md) §9。
- 成功执行回执的 `execution` 始终恰有六键 `backend,engine,target,device,provider,dtype`：OpenCV 为 `backend=opencv,engine=opencv.dnn,target=<实际报告的小写 target，默认 cpu>,device=<实际设备，默认 cpu>,provider=null,dtype=<实际执行 dtype，基线 float32>`；ORT 成功为 `backend=onnxruntime,engine=onnxruntime,target=null,device=<实际 cpu/gpu 或插件设备标识>,provider=<实际非空 provider 或 ep_name>,dtype=<实际执行 dtype>`。不省略键，也不用空字符串冒充。
- 硬上限：`model.json` ≤262,144 字节、最多引用 32 个文件、单文件 ≤4,294,967,296 字节、单模型合计 ≤8,589,934,592 字节、共享根最多 256 个候选；单次 runner forward 选定的全部原始输出合计 ≤16,777,216 元素，且按实际 dtype 的原始字节 ≤67,108,864（64 MiB）。恰达上限合法，任一项超限返回 `vision_output_too_large`，不截断或用后续降采样/编码变小放宽。

### 4. 配置字段

| 字段 | 默认 | 含义 |
|---|---|---|
| `features.dnn` | `false` | DNN 总开关。关闭时 `vision_detect` 在启动 worker 前返回 `dnn_disabled` |
| `vision.python` | `""` | 指定解释器绝对路径；留空自动探测 3.13→3.12→3.11 |
| `vision.venv` | `""` | 自定义 venv 根目录绝对路径；留空使用托管 venv |
| `vision.model` | `yolov5n` | legacy `models.yml` 顶层 key 或 `model.json` 模型 id；必须匹配 `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`，路径/URL 不是合法 id（传路径/URL 的 `vision_detect` 返回 `vision_model_unsupported`） |
| `vision.dnn.backend` | `opencv` | `opencv` 或 `onnxruntime` |
| `vision.dnn.device` | `cpu` | `cpu` / `auto` / `gpu`；`opencv` 只允许 `cpu` |
| `vision.dnn.runtime` | `""` | `""` / `cpu` / `cuda` / `directml`；仅 `backend=onnxruntime` 且 `vision.venv` 为空时生效，需命中已验证 ready 指针，未 ready 为 `vision_runtime_not_ready`，不回退 |
| `vision.dnn.executionProfile` | `null` | `null` 或 `ort-builtin` / `ort-plugin` / `opencv` 三 kind；严格 schema/16 KiB/32 键/脱敏；`ort-*` 需 `backend=onnxruntime` + 非空 venv，`opencv` 需 `backend=opencv` + 非空 venv；非法为 `dnn_config_invalid` |

环境变量 `DSH_BLENDER_DNN` 只接受 `on/true/1` 与 `off/false/0`（大小写不敏感），优先级最高，并**锁定** `features.dnn`：配置卡只冻结这一个开关；尝试改开关的 `dnn.apply` 返回 `dnn_env_locked` 且不写运行时快照。其它非空值（如 `yes`、`maybe`）不算锁：忽略该变量，沿用配置里的 `features.dnn`，doctor 报 `dnn_env_invalid` 并带原值。其他 DNN 字段仍可保存并热应用；移除变量并重启 Gateway 后才能改开关。

`vision.*` 的层叠语义：键缺省表示沿用下层；空字符串同样按“继承”处理（不是清空）。`runtime.json` 里的 `vision.*: null` 是显式清空，覆盖低层值并让字段回到未配置（空）。在 DSH 设置里把字段清回默认值则不再序列化到 `DSH_BLENDER_PLUGIN_CONFIG`，于是回落 home/config 层。

### 5. 平台组合（示例，不构成承诺）

以下只是常见安装方式；包名/版本随 ONNX Runtime 发布变化，请以官方文档为准。

#### 5.1 Windows · CPU（最省事）

```powershell
py -3.11 -m venv D:\venvs\blender-onnx
D:\venvs\blender-onnx\Scripts\python.exe -m pip install --upgrade pip
D:\venvs\blender-onnx\Scripts\python.exe -m pip install numpy opencv-python-headless onnxruntime
```

配置卡：`vision.venv = D:\venvs\blender-onnx`、`backend = onnxruntime`、`device = cpu`。

#### 5.2 Windows · NVIDIA / AMD / Intel GPU（DirectML）

```powershell
D:\venvs\blender-onnx\Scripts\python.exe -m pip install onnxruntime-directml
```

provider 期望包含 `DmlExecutionProvider`。`device=gpu` 在没有 DML provider 时会失败；`device=auto` 会回退 CPU 并给出 warn。

#### 5.3 Windows / Linux · NVIDIA CUDA

```powershell
# Windows
D:\venvs\blender-onnx\Scripts\python.exe -m pip install onnxruntime-gpu
```

```bash
# Linux
python3.11 -m venv ~/venvs/blender-onnx
~/venvs/blender-onnx/bin/python -m pip install onnxruntime-gpu
```

provider 期望包含 `CUDAExecutionProvider`。CUDA / cuDNN 版本必须与安装的 `onnxruntime-gpu` 版本匹配；驱动太旧时 import 可能成功但 provider 初始化失败。插件只报 `dnn_device_unavailable` / `dnn_backend_unavailable`，不替你修驱动。

当前固定 ORT 1.30.0 的 pip CUDA/cuDNN 包位于该 venv 的 `site-packages/nvidia/...`，默认不在 DLL/共享库搜索路径；安装 smoke 与生产 worker 都会在首个 session 前只读预加载该 venv 已安装的库（存在公开 `preload_dlls` 时调用，否则只读扫描 venv 布局），不安装驱动/系统库、不改 PATH/venv。**smoke 通过或 provider 列表出现 CUDA 不等于真实 GPU 推理已验证**；需要真实证据时用已登记模型经宿主产品 `vision_infer` 验证并记录回执（见 [vision-models.md](vision-models.md) 与 [vision-runtimes.md](vision-runtimes.md)）。显式 GPU/options 失败返回结构化 `dnn_device_unavailable`，不尝试 CPU 前向；仅 `device=auto` 可按规则带 reason 回退 CPU。2026-12-25 再次修复后（UTF-16LE 原生日志）在最终代码树用现有自备 `yolo26-gpu` venv 经同一宿主产品入口重取三路回执（时段 `2026-12-25T15:28:53Z-15:29:00Z`）：显式 CUDA 成功、不可用 provider 与非法 CUDA options 失败均符合契约，真实 ORT UTF-16LE stderr 经解码/去 ANSI/脱敏后 `vision-worker.log` 可读且无 NUL/逐字符空格/ANSI；独立验证脚本实际阈值 `maxAbs=1e-3`、实测 `9.8769e-4`，自备 venv 包清单前后不变，结果登记 `runtime/vision/model-evidence.json`。仅覆盖该自备环境/adapter/模型，不等于托管 CUDA、其他 GPU 或平台已验证（7.4 任务未勾、待 dsh 复审；托管 CUDA 验收仍阻塞，见 vision-runtimes.md §9）。

#### 5.4 Linux · Intel GPU（OpenVINO）

```bash
python3.11 -m venv ~/venvs/blender-onnx
~/venvs/blender-onnx/bin/python -m pip install onnxruntime-openvino
```

provider 期望包含 `OpenVINOExecutionProvider`。是否需要系统 OpenVINO runtime 取决于发行包版本。

#### 5.5 Linux · AMD（MIGraphX，高级 DIY）

MIGraphX EP 通常不在标准 PyPI 包里，需要自行构建 ONNX Runtime 或使用带该 EP 的发行版。插件不提供构建支持、不承诺可用；`device=gpu` 找不到 provider 时会明确失败，不会静默伪装成功。

#### 5.6 macOS（可选）

onnxruntime CPU 包可用；CoreML EP 需对应构建。本仓库当前只承诺文件协议与校验逻辑，不承诺具体加速效果。

### 6. 热应用、probe 与状态机

保存 DNN 配置不需要重启 Gateway：

1. 配置卡把字段写成当前 profile 的 `<profile home>/vision/runtime.json`（原子写：临时文件 + rename；revision 单调递增；不含密钥；不共享）。
2. Gateway 在下一次 `/doctor` 与每个 `vision_*` 请求边界读取快照并 reconcile。
3. 需要换 worker 的字段（`vision.python`、`vision.venv`、`vision.dnn.backend`、`vision.dnn.device`、`vision.dnn.runtime`、`vision.dnn.executionProfile`）走两阶段切换：空闲时立即切换；有在途请求时只登记 pending，新 worker-backed 请求返回 `dnn_config_switching`（`retryable=true`，带 active/pending revision 与 `waitingFor`），在途请求用旧 revision 完成。
4. 只改 `features.dnn` 或 `vision.model` 不重启 worker，也不重启 Gateway：`vision.model` 随每个 worker-backed 请求下发（`frame.config = {revision, model}`），下一次请求即用新模型；`vision_status` 与成功回执都回显生效的 `configRevision`/`activeRevision`。切换失败时 phase=`failed`、保留 pending，新请求返回 `dnn_config_switch_failed`；可以“取消等待”用当前生效配置覆盖，或“回滚上一版”。

worker 协议：stdin/stdout 各一行一个 JSON（`{id, op, args, configRevision?, config?}`），每帧（去掉行尾换行后）上限 **8 MiB**；超限的完整行同样被拒绝（`vision_protocol_error`），不是只拒未闭合的残行。worker 不回传像素，只回标量/路径与 `configRevision`。

配置卡与 `vision_status.dnn.config` 会显示：`activeRevision`、`pendingRevision`、`phase`（idle/pending/switching/failed）、`waitingFor`、`lastSwitchError`、`previousRevision`，以及 `gateway.reachable`。Gateway 不可达时保存返回 `gateway_unreachable` + `savedForNextStart=true`，不会显示“已生效”。

“检测可用性”运行一次性 probe 进程（10 秒超时，不经 shell）：

- 不写 `runtime.json`/不改 revision、不改 Gateway 配置或 worker pid、不启动常驻 worker、不加载 ONNX 模型/不创建 session/不注册 plugin/不分配 GPU、不联网/不安装/不写模型目录；宿主投影先校验候选 `runtime` / `executionProfile`（不合法 `invalid_params`，不 spawn），托管目标未 ready 直接 fail 且不回退。
- 逐项返回 `pass/warn/fail`（可带 `code`/`details`）：解释器版本（3.11–3.13）、`import cv2`、`import numpy`、`import onnxruntime`、providers × device、worker 协议模块、模型目录、`.onnx` 数量、`models.yml`/旧条目、`vision.model` 条目/labels/路径逃逸，以及通用的 `runtime_profile`（仅结构校验、脱敏 option 键名）、`runtime_resolution`（source/target/device/provider=null/verified=false）、`model_manifest`（manifest 数量/有效条目/adapter/格式 loader 能力与 issues：`manifest`/`model`/`code`/`message`/`field`/`details`，覆盖畸形 manifest、未知 adapter、缺文件/空 labels）；无模型为空目录时是 warn 不是 fail。
- `ok` = 没有 fail；warn 不阻止保存；候选或 advertised 能力不会被标成 verified。
- 超时 → `dnn_probe_timeout`；进程/解析异常 → `dnn_probe_failed`。

预设下载（仅在人类确认后）：URL / 字节数 / SHA-256 固定在 `src/features/dnn/pins.ts`；单并发；先写 `.part`，校验字节数与 SHA-256 后原子 rename；写 `coco80.txt`；向 `models.yml` 追加不覆盖已有 key；失败清理 `.part`。下载进程不联网（worker 也不联网）。

### 7. 验证与排障

先看 `vision_status` 的 `dnn` 块与配置卡状态；再点“检测可用性”读逐项结果。

```bash
# 解释器与包（用你填进 vision.venv 的那个 python）
D:\venvs\blender-onnx\Scripts\python.exe -c "import sys, cv2, numpy; print(sys.version); print(cv2.__version__); print(numpy.__version__)"
D:\venvs\blender-onnx\Scripts\python.exe -c "import onnxruntime as ort; print(ort.__version__); print(ort.get_available_providers())"
```

| 现象 | 原因 | 处理 |
|---|---|---|
| `vision_custom_env_invalid` | 自定义 venv 缺 cv2/numpy，或解释器不可执行 | 用该 venv 的 python 安装依赖；`vision.venv` 填绝对路径 |
| `dnn_backend_unavailable` | `backend=onnxruntime` 但 import 失败 | 在该 venv 安装对应平台的 onnxruntime 发行包 |
| `dnn_device_unavailable` | `device=gpu` 但没有 GPU provider，或 OpenCV 非 CPU/无效 target/profile | 安装 `onnxruntime-gpu`/`onnxruntime-directml`，检查 CUDA/cuDNN/驱动；或改 `auto`/`cpu`/自备 OpenCV target |
| 缺 `cublasLt64_13.dll`；原生 `EP Error` / provider options 解析失败 / `Falling back to CPU` | pip CUDA/cuDNN 库在 venv 内但未被加载或版本不匹配，或 `providerOptions` 非法 | worker 已在 session 前只读预加载该 venv 已装库，并用 fd 级隔离捕获原生输出；显式 GPU 返回结构化 `dnn_device_unavailable`，无 CPU 前向；查看 `vision-worker.log` 与 details 的 `rawReason`/`nativeDiagnostics`/`optionKeys`/`strictLimitations`，按实际情况修正 venv 内 CUDA/cuDNN 包或 options；插件不自动装驱动/系统库，协议错误不应是 `vision_protocol_error` |
| Windows ORT 原生 stderr 为 UTF-16LE / NUL 交错 / ANSI 色码 | ORT 1.30 直接向原生 stderr 写宽字符（如 `1b 00 5b 00...`），按 UTF-8 解码会逐字符空格且可能绕过凭据脱敏 | worker 按 BOM/宽字符 NUL 形状解码 UTF-16LE（普通 ASCII/UTF-8 保持可读），去除 ANSI CSI/SGR/OSC/ESC 噪音，再在完整可读文本上脱敏并有界折叠；`vision-worker.log`/details 可读且无 NUL/ESC/逐字符空格，宽字符中的 `TOKEN`/`Bearer`/URL userinfo 不可还原；不改变显式 GPU 失败返回结构化 `dnn_device_unavailable` 且无 CPU 前向的契约 |
| `dnn_config_invalid` | `runtime` / `device` / `executionProfile` 非法、未知字段或跨 backend/venv 冲突 | 按本文 §3.1/§4 修正；选项值不在错误里回显 |
| `vision_runtime_not_ready` | 托管 runtime 目标没有已验证 ready 指针 | 完成该 target 的托管安装/验证，或改用自备 `vision.venv`；不会回退 |
| `ImportError: DLL load failed` | CUDA/cuDNN/VC++ 运行库缺失或版本不匹配 | 对齐 onnxruntime-gpu 与 CUDA/cuDNN 版本；装 VC++ Redistributable |
| provider 列表没有期望项 | 包类型不对（CPU 包没有 CUDA EP） | 换对应发行包，不要混装多种 onnxruntime |
| `dnn_no_model` | 模型目录无 `.onnx` | 下载预设或手动放模型 |
| `vision_model_unconfigured` | `vision.model` 在 `models.yml` 没有条目 | 增加顶层 key 或改 `vision.model` |
| `vision_model_missing` | 条目存在但文件不在 | 检查相对路径与文件名大小写 |
| `vision_model_unsupported` | 字段/后处理/路径非法 | 按第 2 节校验规则修正 |
| `dnn_env_locked` | 尝试修改被 `DSH_BLENDER_DNN` 锁定的 `features.dnn` | 移除环境变量并重启 Gateway；其他 DNN 字段不受影响 |

### 8. 相关文档

- 操作教程：[操作教程.md](操作教程.md)
- 配置参考：[配置参考.md](配置参考.md)
- 托管 ONNX Runtime 运行时（catalog/许可/验证/恢复/卸载）：[vision-runtimes.md](vision-runtimes.md)
- 通用模型清单与 adapter 证据：[vision-models.md](vision-models.md)
- 架构说明：[architecture.md](architecture.md)
- 模型目录快捷版：`vision/models/GPU-DIY.md`（仅缺失时由插件激活复制模板，不覆盖用户文件）

## English

### 0. One-paragraph summary

DNN (`vision_detect`) defaults to **OpenCV DNN on CPU**. The plugin does not install, bundle, or import `onnxruntime` by default. In addition to self-provided environments, the plugin offers **optional managed ONNX Runtime targets** (CPU/CUDA/DirectML) that require explicit human confirmation of a fixed manifest in settings (see [vision-runtimes.md](vision-runtimes.md)); they are never auto-installed, never auto-change active configuration, and never modify a custom `vision.venv`. The platform recipes below are the self-provided/advanced DIY path: the plugin validates imports and execution providers in an environment you provide, while drivers, CUDA/cuDNN, and ONNX Runtime packages remain your responsibility. No platform/driver combination is guaranteed.

### 1. Boundaries

- **Not done by the plugin**: installing runtimes without explicit human confirmation, setting up drivers/CUDA/cuDNN, network model downloads, runtime network calls, or silent fallback to an undeclared backend; it never modifies or deletes a custom `vision.venv` or the default OpenCV venv.
- **Done by the plugin**: reading the explicit `vision.python` / `vision.venv` / `vision.dnn.backend` / `vision.dnn.device` / `vision.dnn.executionProfile` values, running a one-shot probe for imports, providers, and profile structure, and returning structured errors (`vision_custom_env_invalid`, `dnn_backend_unavailable`, `dnn_device_unavailable`, `dnn_config_invalid`). Managed targets (`vision.dnn.runtime`) are installed only after an owner-only settings RPC confirms the fixed manifest and require a real strict smoke before a verified pointer is written; see [vision-runtimes.md](vision-runtimes.md).
- With `backend=onnxruntime` or `device=auto|gpu`, the plugin only verifies that the package imports and that a provider is listed—that is not model/device verification. It does **not** guarantee that a model runs on your GPU/driver. Self-provided standard providers, unknown actual providers, plugin EPs, and custom OpenCV builds are preserved by their actual reported names and can be explicitly selected; they are not required to match managed pins.
- Preset models come from the official ultralytics releases and are licensed **GPL-3.0**; check the license before use or redistribution.
- This document contains no credentials. The plugin needs no token, account, or cloud key.

### 2. Model directory and `models.yml`

Models and the managed runtime are **shared visual assets** under the shared root (not inside any profile's private home; `DSH_BLENDER_SHARED_HOME` can override it without moving profile home):

```text
<shared root>/vision/models/      # default $DSH_HOME/dsh-blender/vision/models
  GPU-DIY.md              # quick-start copy of this document; created when missing, never overwrites
  coco80.txt              # 80 COCO labels, written together with preset downloads
  models.yml              # model manifest (readable by OpenCV FileStorage)
  <your subdirs>/*.onnx    # any depth; the host scans recursively
```

- Legacy `models.yml` / `vision_detect` remains **YOLOv5 only** (only `postprocessing: yolov5` is accepted); general models use `vision_infer` with self-contained `model.json` manifests for additional tasks/models (classification, embedding, object_detection, semantic_segmentation, face_detection; verified list and evidence in [vision-models.md](vision-models.md)).
- Each profile keeps its default `vision.model` as `yolov5n`, `features.dnn` defaults off, and its own active selection and DNN snapshot in `<profile home>/vision/runtime.json` (never shared). Shared files from another profile never change this profile's default selection.
- There is **no automatic download** and no automatic model switch: fixed YOLOv5 presets download only after explicit human confirmation, and a missing default id fails explicitly.
- Shared models are **reused**: once any profile puts a model or preset into the shared directory with its `models.yml` entry, other profiles using the same id reuse it without copying it into profile home or re-downloading. An `.onnx` with no manifest entry is never registered automatically.
- All shared writes (`models.yml`/labels/model downloads and managed venv installs) serialize on the single `<shared root>/vision/install.lock` (pid/process start time/hostId/acquiredAt, busy/timeout/stale recovery; an empty or corrupt residual older than the 30-second write grace is quarantined as `install.lock.malformed-*` without destroying evidence, while fresh locks still fail closed) with atomic renames; existing same-name manifest keys are never overwritten.
- **Legacy shared vision assets** (models, `models.yml`/labels, venv, cache) — legacy shared vision assets stay in place: they remain reusable and atomically extendable.

`models.yml` follows the key names and semantics of OpenCV 5 `samples/dnn/models.yml`. The host does not parse YAML; the worker reads it with `cv.FileStorage`. The top-level key is the model id used by `vision.model`:

```yaml
%YAML:1.0
---
yolov5n:
  model: yolov5n.onnx
  labels: coco80.txt
  width: 640
  height: 640
  postprocessing: yolov5
  rgb: true
```

Validation rules (probe and worker agree):

- Required: `model`, `width`, `height`, `postprocessing`; `labels` is optional.
- Only `postprocessing: yolov5` is supported in this release.
- `width` / `height` must be positive.
- `rgb` is optional and accepts `true/false`, `0/1`, `yes/no`, `on/off` (case-insensitive); the host download dialog writes `rgb: true`.
- `model` / `labels` must be relative paths inside the model directory; absolute paths, `..` escapes, and symlinks that leave the directory are rejected.
- A `labels` file must exist and be non-empty (80 lines are not enforced; custom class sets are allowed).
- Missing `vision.model` entry → `vision_model_unconfigured`; entry exists but file missing → `vision_model_missing`; invalid fields/postprocessing/path → `vision_model_unsupported`; DNN enabled but no `.onnx` anywhere → `dnn_no_model`.

The download dialog only appends `models.yml` keys that do not already exist; existing entries are never overwritten. For manual models, drop the `.onnx` into any subdirectory and add a top-level key.

#### 2.1 General model manifests (model.json v1)

New models use a self-contained directory with a pure-JSON `model.json` (v1). Field definitions, v1 hard limits, error codes and controlled adapter extension rules live in [vision-models.md](vision-models.md). Discovery only looks for `model.json`; legacy `models.yml` stays supported through the legacy bridge and YOLOv5 configs need no migration. `model.json` and every referenced file must be relative regular files inside the model directory; absolute paths, `..`, URLs and symlinks are rejected, and any size/count hard-limit excess returns `vision_model_unconfigured` instead of silent truncation. A task/adapter is marked `verified` only after registration and real model evidence.

#### 2.2 Render pass manifest fields

`vision_pass` reads the manifest written by `blender_run(kind="render", passes=[...])`:

- depth: `dtype:"uint16"`, `range:[0,1]`, `surfaces:camera`, `near`/`far`, `noGeometryValue:0` (the **only** invalid value), `clampedAt:"far"`, `decodeFormula`. The renderer remaps `[near, far]` onto `[1/65535, 1]`, so the near plane is raw 1/65535; raw 0 means “no geometry” exclusively, never near. The far end is clipped to far and reports `clampedAt:"far"`.
- normal: `encoding:"n*0.5+0.5"`, `coordinateSpace:"camera"`. Blender's Normal pass is world space under Cycles and EEVEE, and the render script applies the world→camera numpy conversion for **every engine** (Cycles included), so consumers must not convert again.
- object_index: `mapping` (`pass_index` → object name) and `background:0`; `object_index` is **Cycles-only**. Requesting it under EEVEE or Workbench returns `pass_unsupported` with `stage=input`; the error names the current engine and suggests switching to `CYCLES` or dropping the pass.
- When `roi.stride > 1`, analyses carry `sampled:true` (pixel counts are sample counts, not full-image counts); object_index rows additionally carry `unmapped_pixels` for non-background indexes absent from `mapping`.

### 3. Inference backends and the three runtime paths

Besides default OpenCV CPU and a self-provided venv, optional managed ONNX Runtime targets (CPU/CUDA/DirectML) are installed only after a human confirms the fixed manifest in the owner-only settings page and passes a strict smoke check; they never modify a custom/default venv (see [vision-runtimes.md](vision-runtimes.md)). The table below documents the legacy/default backend fields; `vision_infer` general models work with both.

| backend | Default | Runs on | Dependencies | Notes |
|---|---|---|---|---|
| `opencv` | ✅ | Local CPU | `opencv-python-headless` + `numpy` in the managed venv | No GPU, never imports `onnxruntime`; `device` must be `cpu` |
| `onnxruntime` |  | A venv you provide | An ONNX Runtime distribution you install | The plugin only checks imports/providers; `device=cpu/auto/gpu` |

The plugin maintains two independent kinds of venvs (profile home keeps only `runtime.json`/`runtime-state.json` and private caches): the default base OpenCV venv (shared `<shared root>/vision/venv`, pinned `opencv-python-headless==5.0.0.93` + NumPy, used by the default OpenCV DNN path and existing 5.0.0.93 model/format evidence) and optional managed ONNX Runtime venvs (`<shared root>/vision/runtimes/<target>/<installationId>/`, each self-contained with target ORT + `opencv-python-headless==5.1.0.95` + locked `numpy==2.4.6` + transitive dependencies; `cv2 5.1.0.95` serves only ORT worker image reading/preprocessing/labels, not default OpenCV DNN or removed classic engine/TensorFlow importer paths). Once `vision.venv` is non-empty, the plugin **uses that venv exclusively**: it does not create it, pip-install into it, or fall back, and does not require managed pins. Your venv must contain at least:

```text
numpy
opencv-python-headless          # image IO, FileStorage; default OpenCV DNN backend also needs it (base venv remains 5.0.0.93)
onnxruntime or a platform package  # only for backend=onnxruntime
```

#### 3.1 Runner, format capabilities, and dynamic provider/plugin profiles (v1)

- Task adapters own preprocessing/decoding; runners bind named inputs/outputs from the manifest and return raw tensors plus an execution receipt. Default `opencv` + `cpu` is the FP32 baseline and never imports `onnxruntime`. The OpenCV format loader table is probed from the actual build: `onnx`, `tflite` and `tensorflow` work on the pinned pip wheel; `opencv-ir` is available only when the build configuration actually includes OpenVINO/Inference Engine (`opencv-python-headless==5.0.0.93` does not, so it stays candidate/unsupported); Caffe, Darknet and Torch7 are not v1-available formats. Real non-ONNX forward evidence lives in [vision-models.md](vision-models.md) §6. The managed ORT venv's `opencv-python-headless==5.1.0.95` is used only for ORT worker image reading/preprocessing/labels, not as OpenCV DNN loader/classic engine/TensorFlow importer evidence; fixed-wheel OpenCV DNN evidence remains tied to the default base venv's `opencv-python-headless==5.0.0.93`.
- ONNX Runtime provider discovery is single-sourced: read the actually imported package's `__version__`, `__file__` and `get_available_providers()`. Known names `CUDAExecutionProvider`, `TensorrtExecutionProvider`, `DmlExecutionProvider`, `ROCMExecutionProvider`, `MIGraphXExecutionProvider`, `OpenVINOExecutionProvider`, `CoreMLExecutionProvider`, `CPUExecutionProvider` provide suggestion categories and `auto` ordering only; `AzureExecutionProvider` and unknown names are preserved verbatim but never treated as GPU merely by name. **Advertised is not registered, executed, or verified.** `device=gpu` fails with `dnn_device_unavailable` when no known accelerator is reported or the strict session fails, with no fallback; only `device=auto` may fall back to CPU and record the reason. Old self-built ORT builds without `disable_fallback` record `strictLimitations` and are still judged by the actual first provider and real forward evidence.
- ORT native-library preloading and protocol isolation (2.9/2.10): after importing onnxruntime and before the first session is created, the worker **read-only preloads pip NVIDIA libraries already installed in that venv** from the current isolated interpreter (calls public `preload_dlls` when present; otherwise read-only scans the venv's `site-packages/nvidia/cu13/bin/x86_64`, `nvidia/cudnn/bin` on Windows or `nvidia/cu*/lib`, `nvidia/cudnn/lib` on Linux layouts). It never installs drivers/runtimes or edits `PATH`, the venv, system configuration, or files. An explicitly requested provider absent from the real `get_available_providers()` list fails before preload/session/forward with structured `dnn_device_unavailable` (`details.requestedProvider`/`availableProviders`/`actualProviders=[]`). After session creation the worker calls `get_providers()` and verifies the actual first provider; a fallback (such as ORT silently landing on CPU) closes the session, never runs a CPU forward, and returns `dnn_device_unavailable`. Explicit GPU failures never fall back to CPU; only `device=auto` may complete on CPU under its existing rules with a redacted `fallbackReason`; default OpenCV always reports `provider=null`. Native warnings, `EP Error`, provider-option parse failures, or `Falling back to CPU` written by ORT/CUDA/cuDNN to stdout/stderr during post-import probing, DLL preload, session/metadata, forward, or close are captured by fd-level isolation. **Windows ORT 1.30 native stderr may be UTF-16LE** (for example NUL-interleaved `1b 00 5b 00...` without BOM, or with a UTF-16LE BOM); capture decodes UTF-16LE by BOM/wide-NUL shape while keeping ordinary ASCII/UTF-8 readable (odd trailing bytes or truncated multibyte sequences never crash), strips ANSI CSI/SGR/OSC/ESC terminal noise, redacts credentials on the full readable text (including wide-character `TOKEN=...`, `Bearer ...`, URL userinfo), then folds whitespace and bounds the result; logs (`vision-worker.log`) and error `details` contain only readable text with no NUL interleave, per-character spaces or ANSI noise, and credentials are unrecoverable. Protocol stdout remains JSON-lines only and native diagnostics never turn into `vision_protocol_error`. Failure details include `provider`/`requestedProvider`/`availableProviders`/`actualProviders`/`actualProvider`/`packageVersion`/`strictLimitations` (reported honestly when ORT 1.30.0 does not expose `disable_fallback`, never faked)/`optionKeys`/redacted `rawReason`/`message`/bounded `nativeDiagnostics`.
- Execution-source priority: non-empty `vision.venv` (BYO) → default OpenCV CPU → when `vision.venv` is empty and `backend=onnxruntime`, the managed target selected by `vision.dnn.runtime`. Managed targets only accept a verified `targets.<target>.ready` pointer (`installationId`/`directory`/`python`/`provider`/`engine`/`verifiedAt`, plus actual `ortVersion`/`opencvVersion`/`numpyVersion`) in `<shared root>/vision/runtime-install-state.json` (`schemaVersion:1`). No selected target returns `dnn_backend_unavailable`; missing/incomplete readiness returns `vision_runtime_not_ready`, with no fallback to the default venv, CPU, or another target. Managed targets reject `executionProfile` overrides; a non-empty `vision.venv` wins over `runtime`. Before execution the status projection keeps `provider=null` and `verified=false`, exposing only `configured`/`advertised` capability stages; actual providers appear only in real execution receipts (`null` for OpenCV, non-empty for ORT).
- `executionProfile` strict schema: JSON ≤16 KiB, `schemaVersion:1`, unknown top-level fields rejected, `options` ≤32 keys (key regex `^[A-Za-z_][A-Za-z0-9_.-]{0,63}$`, values only bool/finite number ≤2^53-1/≤256-char NUL-free string), and `ort-plugin` accepts only an existing absolute regular library path while rejecting `module` in v1. `ort-builtin`/`ort-plugin` require `backend=onnxruntime` and a non-empty `vision.venv`; `opencv` profiles require `backend=opencv` and a non-empty `vision.venv`. Invalid profiles fail as `dnn_config_invalid` (`details.field`/`reason`) without echoing option values or full private paths. Valid `ort-builtin` example:

```json
{"schemaVersion":1,"kind":"ort-builtin","provider":"CPUExecutionProvider","options":{"intra_op_num_threads":2}}
```

  Invalid examples (rejected as `dnn_config_invalid` before save/resolve/request): `{"schemaVersion":1,"kind":"ort-builtin","provider":"CPUExecutionProvider","module":"evil"}` (unknown `module`), `{"schemaVersion":1,"kind":"ort-plugin","libraryPath":"relative/evil.dll","registrationName":"r","epName":"E"}` (non-absolute/missing library), `{"schemaVersion":1,"kind":"ort-builtin","provider":"CPUExecutionProvider","options":{"nested":{}}}` (non-scalar option value).
- A BYO OpenCV advanced executionProfile resolves names against the actual cv2 build enums (never copying enum numbers across versions):

```json
{"schemaVersion":1,"kind":"opencv","engine":"ENGINE_OPENCV","backend":"DNN_BACKEND_CUDA","target":"DNN_TARGET_CUDA"}
```

  Unknown/unreported engine/backend/target names and forward failures on an explicit target fail explicitly as `dnn_device_unavailable` / `vision_model_unsupported` with no default-CPU fallback; successful receipts record the actual cv2 version, `engine=opencv.dnn`, actual lowercase target/device and `provider=null`. **Real self-built acceptance (2026-12-26, superseding the earlier CPU-only downgrade):** the available default cv2 4.10.0, pinned headless 5.1.0.95 and self-provided `opencv-python==5.1.0.95` wheels still report CPU only. With explicit user authorization for scratch dependencies, the acceptance worker built OpenCV 5.1.0 with CUDA 12.9/cuDNN 9.29.0 only in the repository-ignored scratch area. That build exposes real `ENGINE_AUTO/ENGINE_OPENCV/ENGINE_ORT` names and CUDA targets `[6,7]`. An earlier custom 4.12.0 build had no `ENGINE_*` names and was correctly rejected as `dnn_device_unavailable` without fallback; it is not accepted evidence. The final scratch build through the real product worker with `{schemaVersion:1,kind:opencv,engine:opencv,backend:cuda,target:cuda}` (resolved to actual `ENGINE_OPENCV (1)`, `DNN_BACKEND_CUDA (5)`, `DNN_TARGET_CUDA (6)`) returned `ok=true`, `execution={backend:opencv,engine:opencv.dnn,target:cuda,device:cuda,provider:null,dtype:float32}`, cv2 5.1.0, 1000 finite float32 raw logits and no warnings. Top-5 probabilities exactly matched an independent direct cv2 CUDA forward on the same build (`maxAbs=0.0`); the same-build CPU control differed from the product by `maxAbs=0.0009868790158406582` in softmax and `maxAbs=0.013308525085449219` in raw logits, ruling out CPU fallback. The worker had no ONNX Runtime installed/imported and the build reports `ONNX Runtime: NO`. Scope is limited to this local RTX 3070 Laptop scratch build, model, adapter and CUDA FP32 target; the build is not distributed or claimed for other versions/hardware. See [vision-runtimes.md](vision-runtimes.md) section 9.
- The controlled ORT plugin EP profile v1 accepts only an explicit existing native absolute library path (`.dll`/`.so`/`.dylib` regular file or a symlink to a regular file), `registrationName`, `epName`, optional `deviceSelector` (`epVendor`/`deviceType`/`ordinal` 0..255, default 0) and flat `options`:

```json
{
  "schemaVersion": 1,
  "kind": "ort-plugin",
  "libraryPath": "C:\\native\\my_ep.dll",
  "registrationName": "my_ep_registration",
  "epName": "VendorPluginExecutionProvider",
  "deviceSelector": {"epVendor": "VendorX", "deviceType": "NPU", "ordinal": 0},
  "options": {"device_id": 0}
}
```

  v1 **rejects** `module` and any other unknown field; relative paths, `..`, URLs, missing or non-native libraries fail with `dnn_config_invalid` before any registration, and no plugin Python package is imported. The worker calls only public ORT APIs: `register_execution_provider_library` → `get_ep_devices` → exact `epName`/`epVendor`/`deviceType` filtering, stable ordering by the actual device identifier and zero-based `ordinal` → `SessionOptions.add_provider_for_devices` → strict session. Failures include `registrationStage` (missing API/register/device enumeration/device selection/add provider/create session/actual provider check) and are sanitized (never echoing option values or the full library path); no other plugin or CPU fallback is attempted. Releasing the session calls `unregister_execution_provider_library`. Shared-registration lifetime: one controlled plugin profile per worker owns one process-level registration shared by its cached sessions. Only the first successful load registers; a failed new session must not clear an existing live registration. Close/owner cleanup clears session/plugin references and collects them before `unregister_execution_provider_library` is called for the last live user (real ORT 1.30 Python sessions expose no `close()`). The worker releases its owned cache on both graceful shutdown and EOF. **Strict real acceptance (2026-12-26, superseding the earlier downgrade):** official PyPI `onnxruntime-ep-openvino==1.9.0` ran in an isolated scratch venv after moving aside its optional GPU subplugin (which crashed the system OpenCL runtime here), using the package CPU device. The real product `ort-plugin` request returned `ok=true` with actual `OpenVINOExecutionProvider`, device `CPU:7`, cv2 5.1.0/NumPy 2.4.6/ORT 1.30.0; its top-5 matched an independent ORT `CPUExecutionProvider` reference with `maxAbs=9.092834584445431e-7 <= 1e-5`. Acceptance exposed and fixed real lifecycle defects: duplicate registration, failed-load/premature per-model close unregistering a shared library, unregistering while live sessions still owned references, and missing cache cleanup at worker shutdown. After the fix a raw worker retired its cache key and completed three real OpenVINO forwards, then unregistered and exited with code 0. This does not verify GPU plugin execution, other EPs or platforms, managed installation or distribution. See [vision-runtimes.md](vision-runtimes.md) section 9.
- A successful receipt's `execution` always has exactly six keys `backend,engine,target,device,provider,dtype`: OpenCV uses `backend=opencv,engine=opencv.dnn,target=<actual reported lowercase target, default cpu>,device=<actual device, default cpu>,provider=null,dtype=<actual execution dtype, baseline float32>`; ORT success uses `backend=onnxruntime,engine=onnxruntime,target=null,device=<actual cpu/gpu or plugin device id>,provider=<actual non-empty provider or ep_name>,dtype=<actual execution dtype>`. Keys are never omitted or filled with empty strings.
- Hard limits: `model.json` ≤262,144 bytes, ≤32 referenced files, ≤4,294,967,296 bytes per file, ≤8,589,934,592 bytes total per model, ≤256 candidates under the shared root; a single runner forward's selected raw outputs total ≤16,777,216 elements and ≤67,108,864 raw bytes (64 MiB) by actual dtype. Exact limits are allowed; exceeding either returns `vision_output_too_large` and is never relaxed by truncation, downsampling or encoding.

### 4. Configuration fields

| Field | Default | Meaning |
|---|---|---|
| `features.dnn` | `false` | Master DNN switch. When off, `vision_detect` returns `dnn_disabled` before starting a worker |
| `vision.python` | `""` | Absolute interpreter path; empty means auto-detect 3.13→3.12→3.11 |
| `vision.venv` | `""` | Absolute custom venv root; empty means the managed venv |
| `vision.model` | `yolov5n` | Legacy top-level key in `models.yml` or a `model.json` model id; must match `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`, so paths/URLs are not valid ids (`vision_detect` with a path/URL returns `vision_model_unsupported`) |
| `vision.dnn.backend` | `opencv` | `opencv` or `onnxruntime` |
| `vision.dnn.device` | `cpu` | `cpu` / `auto` / `gpu`; `opencv` allows only `cpu` |
| `vision.dnn.runtime` | `""` | `""` / `cpu` / `cuda` / `directml`; effective only when `backend=onnxruntime` and `vision.venv` is empty; requires a verified ready pointer, otherwise `vision_runtime_not_ready` with no fallback |
| `vision.dnn.executionProfile` | `null` | `null` or one of `ort-builtin` / `ort-plugin` / `opencv`; strict schema/16 KiB/32 keys/redaction; `ort-*` require `backend=onnxruntime` + non-empty venv, `opencv` requires `backend=opencv` + non-empty venv; invalid → `dnn_config_invalid` |

The environment variable `DSH_BLENDER_DNN` accepts only `on/true/1` and `off/false/0` (case-insensitive). It has the highest priority and **locks** `features.dnn`: the config card freezes only that switch; a `dnn.apply` that changes the switch returns `dnn_env_locked` and does not write the runtime snapshot. Any other non-empty value (for example `yes` or `maybe`) does not lock anything: the variable is ignored, the configured `features.dnn` stays in effect, and doctor reports `dnn_env_invalid` with the raw value. Other DNN fields can still be saved and hot-applied; remove the variable and restart the Gateway to edit the switch again.

Layering of `vision.*`: an absent key inherits from the layer below; an empty string is also “inherit”, not “clear”. In `runtime.json`, `vision.*: null` is an explicit clear: it overrides lower layers and leaves the field unconfigured (empty). Clearing the field back to its default in DSH settings removes the key from `DSH_BLENDER_PLUGIN_CONFIG`, so the home/config layer applies again.

### 5. Platform recipes (examples, not promises)

Package names and versions change with ONNX Runtime releases; consult the official documentation.

#### 5.1 Windows · CPU (simplest)

```powershell
py -3.11 -m venv D:\venvs\blender-onnx
D:\venvs\blender-onnx\Scripts\python.exe -m pip install --upgrade pip
D:\venvs\blender-onnx\Scripts\python.exe -m pip install numpy opencv-python-headless onnxruntime
```

Config card: `vision.venv = D:\venvs\blender-onnx`, `backend = onnxruntime`, `device = cpu`.

#### 5.2 Windows · NVIDIA / AMD / Intel GPU (DirectML)

```powershell
D:\venvs\blender-onnx\Scripts\python.exe -m pip install onnxruntime-directml
```

Expect `DmlExecutionProvider`. `device=gpu` fails when no DML provider exists; `device=auto` falls back to CPU with a warning.

#### 5.3 Windows / Linux · NVIDIA CUDA

```powershell
D:\venvs\blender-onnx\Scripts\python.exe -m pip install onnxruntime-gpu
```

```bash
python3.11 -m venv ~/venvs/blender-onnx
~/venvs/blender-onnx/bin/python -m pip install onnxruntime-gpu
```

Expect `CUDAExecutionProvider`. The CUDA/cuDNN versions must match the installed `onnxruntime-gpu`; an old driver may import fine but fail to initialize the provider. The plugin reports `dnn_device_unavailable` / `dnn_backend_unavailable`; it does not repair drivers.

The pinned ORT 1.30.0 pip CUDA/cuDNN packages live in that venv's `site-packages/nvidia/...` and are not on the default DLL/shared-library search path; install smoke and the production worker both read-only preload libraries already installed in that venv before the first session (public `preload_dlls` when available, otherwise read-only venv layout scanning), without installing drivers/system libraries or editing PATH/the venv. **Smoke passing or a provider list containing CUDA does not verify real GPU inference**; use the host product `vision_infer` with an evidenced model and record the receipt (see [vision-models.md](vision-models.md) and [vision-runtimes.md](vision-runtimes.md)). Explicit GPU/option failures return structured `dnn_device_unavailable` and never attempt a CPU forward; only `device=auto` may fall back to CPU with a reason under its rules. After the second 2026-12-25 fix (UTF-16LE native logging), the final code tree re-ran all three branches through the same host product entry with the existing self-provided `yolo26-gpu` venv (window `2026-12-25T15:28:53Z-15:29:00Z`): explicit CUDA success and unavailable-provider/invalid-options failures all match the contract, the real ORT UTF-16LE stderr warning is decoded/ANSI-stripped/redacted into a readable `vision-worker.log` with no NUL, per-character spaces or ANSI noise, the independent verification harness actually applies `maxAbs=1e-3` (measured `9.8769e-4`), the self-provided venv package manifest is unchanged, and the evidence is recorded in `runtime/vision/model-evidence.json`. It covers only that self-provided environment/adapter/model, not managed CUDA, other GPUs, or other platforms (7.4 task stays unchecked pending dsh review; managed CUDA acceptance remains blocked; see vision-runtimes.md §9).

#### 5.4 Linux · Intel GPU (OpenVINO)

```bash
python3.11 -m venv ~/venvs/blender-onnx
~/venvs/blender-onnx/bin/python -m pip install onnxruntime-openvino
```

Expect `OpenVINOExecutionProvider`. Whether a system OpenVINO runtime is also required depends on the distribution package.

#### 5.5 Linux · AMD (MIGraphX, advanced DIY)

The MIGraphX EP is typically not in the standard PyPI wheels; you must build ONNX Runtime or use a distribution that carries it. The plugin offers no build support and no guarantee. `device=gpu` fails explicitly when no provider is present; it never pretends success.

#### 5.6 macOS (optional)

ONNX Runtime CPU wheels work; the CoreML EP requires a matching build. This repository commits to the file protocol and validation logic, not to a specific acceleration result.

### 6. Hot apply, probe, and the state machine

Saving DNN configuration does not require a Gateway restart:

1. The config card writes the current profile's `<profile home>/vision/runtime.json` atomically (temp file + rename, monotonic revision, no secrets; never shared).
2. The Gateway reads the snapshot at the next `/doctor` and at every `vision_*` request boundary.
3. Fields that require a new worker (`vision.python`, `vision.venv`, `vision.dnn.backend`, `vision.dnn.device`, `vision.dnn.runtime`, `vision.dnn.executionProfile`) use a two-phase switch. When idle the switch happens immediately. When requests are in flight only a pending revision is registered; new worker-backed requests return `dnn_config_switching` (`retryable=true` with active/pending revisions and `waitingFor`), and in-flight requests finish on the old revision.
4. Changing only `features.dnn` or `vision.model` restarts neither the worker nor the Gateway: `vision.model` travels with every worker-backed request (`frame.config = {revision, model}`), so the next request uses the new model, and `vision_status` plus successful receipts echo the applied `configRevision`/`activeRevision`. A failed switch leaves phase=`failed` and keeps the pending revision; new requests return `dnn_config_switch_failed`. Use “cancel waiting” to overwrite pending with the active configuration, or “roll back” to the previous revision.

Worker protocol: one JSON frame per line over stdin/stdout (`{id, op, args, configRevision?, config?}`), capped at **8 MiB per frame after stripping the trailing newline**. A complete oversized line is rejected too (`vision_protocol_error`); the cap is not limited to an unterminated remainder. The worker never returns pixels, only scalars/paths and `configRevision`.

The config card and `vision_status.dnn.config` expose `activeRevision`, `pendingRevision`, `phase` (idle/pending/switching/failed), `waitingFor`, `lastSwitchError`, `previousRevision`, and `gateway.reachable`. When the Gateway is unreachable, saving returns `gateway_unreachable` with `savedForNextStart=true` and never claims the change is active.

“Check availability” runs a one-shot probe process (10 s timeout, no shell):

- It does not write `runtime.json` or change its revision, change Gateway configuration or worker pid, start a resident worker, load an ONNX model/create a session/register a plugin/allocate a GPU, use the network, install anything, or write model directories. The host projection first validates candidate `runtime` / `executionProfile` (invalid → `invalid_params`, no spawn); an unready managed target fails without falling back.
- Each check returns `pass/warn/fail` (optionally with `code`/`details`): interpreter version (3.11–3.13), `import cv2`, `import numpy`, `import onnxruntime`, providers × device, worker protocol module, model directory, `.onnx` count, `models.yml`/legacy entries, and the `vision.model` entry/labels/path escape, plus generic `runtime_profile` (structural validation only, redacted option keys), `runtime_resolution` (source/target/device/provider=null/verified=false), and `model_manifest` (manifest count/valid entries/adapter/format loader capability/issues with `manifest`/`model`/`code`/`message`/`field`/`details`, covering malformed manifests, unknown adapters, missing files and empty labels); an empty model directory is a warning, not a failure.
- `ok` means no failures; warnings do not block saving; candidates or advertised capabilities are never reported as verified.
- Timeout → `dnn_probe_timeout`; process/parse failures → `dnn_probe_failed`.

Preset downloads (only after explicit human confirmation): URL, byte count, and SHA-256 live in `src/features/dnn/pins.ts`; downloads are single-concurrency; bytes go to `.part`, are verified, then atomically renamed; `coco80.txt` is written; `models.yml` entries are appended without overwriting; `.part` files are cleaned up on failure. The download process does not use the network beyond the pinned URLs, and the worker never uses the network.

### 7. Verification and troubleshooting

Start with the `dnn` block of `vision_status` and the config-card status, then click “Check availability” for per-item results.

```bash
# The interpreter you put in vision.venv
D:\venvs\blender-onnx\Scripts\python.exe -c "import sys, cv2, numpy; print(sys.version); print(cv2.__version__); print(numpy.__version__)"
D:\venvs\blender-onnx\Scripts\python.exe -c "import onnxruntime as ort; print(ort.__version__); print(ort.get_available_providers())"
```

| Symptom | Cause | Fix |
|---|---|---|
| `vision_custom_env_invalid` | Custom venv lacks cv2/numpy, or the interpreter cannot run | Install dependencies with that venv's python; use an absolute `vision.venv` |
| `dnn_backend_unavailable` | `backend=onnxruntime` but import failed | Install the matching ONNX Runtime distribution in that venv |
| `dnn_device_unavailable` | `device=gpu` but no GPU provider | Install `onnxruntime-gpu`/`onnxruntime-directml`, check CUDA/cuDNN/driver, or use `auto`/`cpu` |
| Missing `cublasLt64_13.dll`; native `EP Error` / provider-option parse failure / `Falling back to CPU` | pip CUDA/cuDNN libraries exist in the venv but were not loaded or mismatch, or `providerOptions` are invalid | The worker read-only preloads libraries already installed in that venv before the session and captures native output with fd-level isolation; explicit GPU returns structured `dnn_device_unavailable` with no CPU forward. Inspect `vision-worker.log` and details `rawReason`/`nativeDiagnostics`/`optionKeys`/`strictLimitations`, then fix the venv's CUDA/cuDNN packages or options; the plugin never auto-installs drivers/system libraries, and this must not surface as `vision_protocol_error` |
| Windows ORT native stderr is UTF-16LE / NUL-interleaved / ANSI-colored | ORT 1.30 writes wide characters directly to native stderr (for example `1b 00 5b 00...`); decoding as UTF-8 yields per-character spaces and can bypass credential redaction | The worker decodes UTF-16LE by BOM/wide-NUL shape (ordinary ASCII/UTF-8 stays readable), strips ANSI CSI/SGR/OSC/ESC noise, redacts on the full readable text, then bounds/folds whitespace; `vision-worker.log`/details are readable with no NUL/ESC/per-character spaces and wide-character `TOKEN`/`Bearer`/URL userinfo are unrecoverable; the explicit-GPU structured `dnn_device_unavailable`/no-CPU-forward contract is unchanged |
| `ImportError: DLL load failed` | Missing/mismatched CUDA, cuDNN, or VC++ runtime | Match onnxruntime-gpu to CUDA/cuDNN; install the VC++ Redistributable |
| Expected provider is absent | Wrong package type (CPU wheel has no CUDA EP) | Install the correct distribution; do not mix multiple onnxruntime packages |
| `dnn_no_model` | No `.onnx` in the model directory | Download presets or place a model manually |
| `vision_model_unconfigured` | `vision.model` has no entry in `models.yml` | Add a top-level key or change `vision.model` |
| `vision_model_missing` | Entry exists but the file is gone | Check the relative path and filename case |
| `vision_model_unsupported` | Invalid fields/postprocessing/path | Follow the validation rules in section 2 |
| `dnn_env_locked` | Tried to change `features.dnn` while `DSH_BLENDER_DNN` locks it | Remove the variable and restart the Gateway; other DNN fields are unaffected |

### 8. Related documents

- Operation guide: [操作教程.md](操作教程.md)
- Configuration reference: [配置参考.md](配置参考.md)
- Managed ONNX Runtime runtimes (catalog/licenses/verification/recovery/removal): [vision-runtimes.md](vision-runtimes.md)
- General model manifests and adapter evidence: [vision-models.md](vision-models.md)
- Architecture: [architecture.md](architecture.md)
- Model-directory quick start: `vision/models/GPU-DIY.md` (template copied at plugin activation only when missing; never overwrites user files)
