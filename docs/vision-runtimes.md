# 托管 ONNX Runtime 运行时（vision.dnn.runtime）

> 面向用户与维护者：说明托管的 CPU / CUDA / DirectML 运行时目录、自包含 OpenCV 5.1.0.95 + NumPy + ORT 锁定清单、安装确认、真实验证、失败恢复、升级保留与安全卸载。默认路径仍是 **OpenCV DNN + CPU**（基础 venv 固定 `opencv-python-headless==5.0.0.93` + NumPy）；托管运行时只在人类确认后可选安装，不会自动安装、不会自动改动当前 profile 的 active 配置。相关文档：[配置参考.md](配置参考.md) §12、[vision-custom-backend.md](vision-custom-backend.md)、[vision-models.md](vision-models.md)、[操作教程.md](操作教程.md)。

## 1. 三条路径与边界

| 路径 | 何时使用 | 安装/所有权 |
|---|---|---|
| 默认 OpenCV CPU | 不配置 `vision.venv` 且 `vision.dnn.backend=opencv`（默认） | 基础共享 venv `<shared root>/vision/venv/` 只装 `opencv-python-headless==5.0.0.93` + NumPy；不需要 ONNX Runtime / GPU 驱动 |
| 托管 ONNX Runtime 目标 | `vision.venv` 为空、`vision.dnn.backend=onnxruntime` 且选择 `vision.dnn.runtime=cpu\|cuda\|directml` | 仅在 owner-only 设置 RPC 中由人类确认固定清单后安装到 `<shared root>/vision/runtimes/<target>/<installationId>/`；venv 自包含 `opencv-python-headless==5.1.0.95` + 锁定 NumPy + 目标 ORT |
| 自备 venv / 高级 profile | 用户已有环境，或需要使用任意实际 provider / 插件 EP / 自建 OpenCV 构建 | `vision.venv` 只读使用；插件不安装、升级、修改或删除其中任何文件；不要求版本落在托管 pin 内 |

边界：

- 打开 `features.dnn`、保存其它 DNN 配置、启动 Gateway、probe、Agent 调用推理都**不会自动安装**托管运行时，也不会自动切换 active 配置。
- 托管安装器不接受请求里的任意包名、URL、路径、命令或 pip 参数；只接受固定 catalog target id 与绑定该 target/plan 的确认令牌。
- 安装器不修改系统 Python、Blender、默认 OpenCV venv、自备 `vision.venv`、驱动或仓库；不源码构建、不绕过 TLS。默认基础 venv 仍固定 `opencv-python-headless==5.0.0.93`，其模型/格式证据保持不变；托管 venv 的 `cv2 5.1.0.95` 只服务 ORT worker 的读图、预处理与 labels，不充当默认 OpenCV DNN 后端，也不声称支持已移除的 classic engine / TensorFlow importer 路径。
- DirectML 是 **Windows x64 AMD/DX12 待实机验证候选**：在真实 AMD 设备证据回填前不显示 AMD 已验证，也不承诺 AMD 性能；目录中 `supportLevel=candidate`。
- 目录只承诺官方 wheel 可得的组合；ROCm、MIGraphX、OpenVINO、TensorRT、QNN、Apple GPU、macOS x64 等不在托管目录中，但仍可通过自备环境/高级 profile 使用。Windows ARM64 CPU 使用官方 `win_arm64` wheel（ORT 与 OpenCV 均包含）；托管 macOS 仅支持 macOS 15+ arm64（OpenCV wheel 为 `macosx_15_0_arm64`，macOS 14 及更旧返回 `vision_runtime_unsupported`，可走默认/自备路径）。
- 托管目录不打包、不缓存、不下载 wheel/DLL/驱动/权重到插件发行物；运行时文件只存在用户共享数据目录或自备环境。

## 2. 固定目录与锁定清单

纯数据目录在 `runtime/vision/runtime-catalog.ts`；四份锁定清单在 `runtime/vision/runtime-locks/`：

| target | 必需顶层/direct 包（固定版本） | 平台 | 预期 provider | 支持级别 | 锁定清单 | 包数/文件数 | 锁定压缩下载大小（合计 wheel 大小） |
|---|---|---|---|---|---|---|---|
| `cpu` | `onnxruntime==1.30.0` + `opencv-python-headless==5.1.0.95` | `win32-x64`、`win32-arm64`、`linux-x64`、`linux-arm64`、`darwin-arm64`（仅 macOS 15+，不含 macOS x64） | `CPUExecutionProvider` | `verified`（官方 CPU 基线） | `cpu.json` | 6 / 38 | 688,186,042 B（656.3 MiB） |
| `cuda` | `onnxruntime-gpu[cuda,cudnn]==1.30.0` + `opencv-python-headless==5.1.0.95` | `win32-x64`、`linux-x64` | `CUDAExecutionProvider` | `verified`（仅兼容 NVIDIA 路径；不代表 AMD/其它 OS） | `cuda-windows-x64.json` | 13 / 17 | 1,696,046,546 B（1.58 GiB） |
| `cuda` | 同上 | 同上 | 同上 | 同上 | `cuda-linux-x86_64.json` | 13 / 17 | 2,106,130,916 B（1.96 GiB） |
| `directml` | `onnxruntime-directml==1.24.4` + `opencv-python-headless==5.1.0.95` | `win32-x64`（DX12） | `DmlExecutionProvider` | `candidate`（AMD 实机未验收） | `directml-windows-x64.json` | 8 / 12 | 167,556,356 B（159.8 MiB） |

每个 lock 现在都强制把目标 ORT 包与 `opencv-python-headless==5.1.0.95` 作为必需顶层/direct 包，并含精确 `numpy==2.4.6`（同时满足 ORT 与 OpenCV `numpy>=2`）；validator 拒绝缺 OpenCV、旧 `5.0.0.93` pin、错版本/哈希/平台或额外未声明 direct 包。各清单解析出的固定包版本（以 JSON 为准）：

- **CPU**：`onnxruntime==1.30.0`、`opencv-python-headless==5.1.0.95`、`numpy==2.4.6`、`flatbuffers==26.12.11`、`packaging==26.4`、`protobuf==7.37.1`。含 `win32-arm64` 的 ORT `win_arm64` 与 OpenCV `win_arm64` wheel；无 GPU 库；支持 Python 3.11–3.13。
- **CUDA（Windows/Linux）**：`onnxruntime-gpu[cuda,cudnn]==1.30.0`、`opencv-python-headless==5.1.0.95`、`numpy==2.4.6`、`flatbuffers==26.12.11`、`packaging==26.4`、`protobuf==7.37.1`，以及 NVIDIA 运行库 `nvidia-cuda-runtime==13.5.76`、`nvidia-cuda-nvrtc==13.5.79`、`nvidia-cufft==12.5.0.65`、`nvidia-curand==10.4.5.76`、`nvidia-cudnn-cu13==9.29.0.40`、`nvidia-cublas==13.11.0.59`、`nvidia-nvjitlink==13.5.79`。前提是兼容 NVIDIA GPU、CUDA 13.x、cuDNN 9.x 与匹配驱动（调研基线 R580+ 分支，以 NVIDIA 官方兼容表为准）；清单不含 GPU 驱动与 TensorRT SDK。
- **DirectML**：`onnxruntime-directml==1.24.4`、`opencv-python-headless==5.1.0.95`、`numpy==2.4.6`、`flatbuffers==26.12.11`、`packaging==26.4`、`protobuf==7.37.1`、`sympy==1.14.0`、`mpmath==1.3.0`。Windows 10 1903+、DX12 GPU；`DirectML.dll` / sustained engineering 属 Microsoft 专有组件。

每个 lock 条目记录 `name`、精确 `version`、`requirement`、`direct`、`extras`、`license`、`licenseUrl`、`proprietary`、`source`、每个 wheel 的 `filename`/`sha256`/`size`/`pythonTag`/`abiTag`/`platforms`/`url`；所有文件 URL 指向官方 `files.pythonhosted.org`（NVIDIA 包使用其官方发布源；不列任意镜像）。固定官方 index 为 `https://pypi.org/simple`。`opencv-python-headless==5.1.0.95` 的 wheel 文件名/大小/SHA-256/官方 URL/Apache-2.0 许可来源按 PyPI 5.1.0.95 校验；CPU lock 含 `opencv_python_headless-5.1.0.95-cp37-abi3-win_arm64.whl`（15,631,616 bytes，SHA-256 `a508c7c30815ccb5990d15427daf1397e33c850d8aab6efc3a5eaff035bebc80`）；macOS arm64 的 OpenCV 仅接受 `macosx_15_0_arm64`。独立于托管 lock，默认基础 `runtime/vision/requirements.lock` 仍是 `opencv-python-headless==5.0.0.93`，基础安装路径不改。

许可与通知：

- ONNX Runtime 本体为 MIT；**OpenCV 5.1.0.95 为独立必需顶层包，Apache-2.0**（官方许可链接 `https://github.com/opencv/opencv/blob/4.x/LICENSE`，官方来源 `https://pypi.org/project/opencv-python-headless/5.1.0.95/`），不并入 ORT MIT；NVIDIA CUDA/cuDNN 运行库为各自独立 NVIDIA 专有许可（cuDNN 元数据未声明 SPDX，文档/通知不虚构 SPDX，指向官方 EULA/SLA 链接）；DirectML 含 Microsoft 专有组件。不得把整套依赖概括为 MIT。
- 逐包版本的许可链接、来源、专有标记和人工复核清单见 `runtime/vision/assets/THIRD_PARTY_RUNTIME_NOTICES.md`（由 `runtime/vision/runtime-notices.ts` 从 catalog/locks 确定性生成）。该文件是发布前人工复核项，不是法律结论，也不代替用户接受第三方条款。

> 维护者注意：每份托管 lock 都自包含目标 ORT + `opencv-python-headless==5.1.0.95` + 锁定 NumPy；默认基础 OpenCV venv 与托管 runtime venv 分离。修改 catalog/lock 时必须同步重生成 lock、通知、`estimatedCompressedBytes`、README/文档与测试；不要把托管 5.1.0.95 写成默认 OpenCV DNN 后端，不要把 5.0.0.93 或旧平台边界写回托管 lock 文档。

## 3. 隔离布局、状态与日志

所有托管资产位于共享视觉根（默认 `~/.dsh/dsh-blender/vision`，可用 `DSH_BLENDER_SHARED_HOME` 覆盖）：

```text
<shared root>/vision/
  install.lock                         # 既有唯一共享锁（{version:1,pid,processStartedAt,hostId,acquiredAt}）
  runtime-install-state.json           # schemaVersion:1 状态与 verified 指针（原子写）
  runtime-install.log                  # 脱敏安装/验证/卸载日志（不记录令牌、完整 env 或 pip 原始大日志）
  runtimes/<target>/<installationId>/  # 版本化隔离 venv（自包含 cv2 5.1.0.95 + NumPy + 目标 ORT）
    requirements-runtime.txt           # 本次安装生成的精确版本 + hash 要求
  venv/                                # 基础 OpenCV CPU venv（5.0.0.93，不因托管安装而改写）
```

状态文件 `runtime-install-state.json`（版本 1）：

- `targets.<cpu|cuda|directml>.ready`：唯一可被 worker 解析的 **已验证** 指针，字段含 `installationId`、`target`、`directory`、`python`、`provider`、`engine`（`onnxruntime`）、`verifiedAt`、`supportLevel`、`ortVersion`、`opencvVersion`、`numpyVersion`（可含 `cv2Version`）、`modelSha256`、`modelBytes`、`lockFile`、`lockSha256`、`packages`、`verification`。`packages` 含目标 ORT、`opencv-python-headless`、`numpy` 等固定包；`verification` 与安装记录的顶部实际三版本一致。
- `targets.<target>.history`：升级后被替换的旧 verified 指针，保留旧 `installationId`/目录供审计与显式回退引用。
- `targets.<target>.installations.<installationId>`：安装记录，`status` 为 `staged` / `verified` / `failed` / `cancelled` / `removed`，含 `stage`、起止时间、`lockFile`/`lockSha256`、`planDigest`、实际 `opencvVersion`/`numpyVersion`/`ortVersion`、脱敏 `error`、`logPath`、`removedAt`。
- 只有真实 smoke 通过、且实际 `opencvVersion` / `numpyVersion` / `ortVersion` 与 lock/plan 固定版本一致时，才会把 ready 指针与 verified 记录在同一次原子状态写入中发布；staged/failed/cancelled/candidate 永远不会被解析为 ready。
- 成功安装**不会**自动改写任何 profile 的 `<profile home>/vision/runtime.json`；需用户在设置页显式“保存并应用”后 active 才改变。

## 4. 安装流程、确认与取消

宿主流程（owner-only RPC，设置页控制；Agent 工具目录没有安装/卸载入口）：

1. **查看 catalog/status/plan**：只读，无文件/进程/网络副作用。`plan` 只接受 `{target}`（拒绝额外字段、任意包/URL/path/命令/pip 参数），从固定 catalog/lock 与当前平台生成 `planDigest`、精确直接/传递包、wheel 哈希/来源、许可链接、大小、平台/驱动前提、专有组件与支持级别；`darwin-arm64` 仅在注入/实际 macOS ≥15 时可生成 plan，旧版返回 `vision_runtime_unsupported`；未知/不支持目标或平台返回 `vision_runtime_unsupported`。
2. **人类确认**：签发绑定 `target` + `planDigest` 的确认令牌（HMAC，默认 10 分钟 TTL），回显清单后用户确认。确认前拒绝/取消零副作用。
3. **后台事务安装**（`runtime/vision/runtime-installer.ts` 的 `installManagedRuntime`）：
   - 先校验固定 plan 与绑定确认（过期/篡改/不匹配分别返回 `vision_runtime_confirm_expired` / `vision_runtime_confirm_invalid` / `vision_runtime_plan_invalid`），再获取既有 `<shared root>/vision/install.lock`；并发安装等待/复用该锁，超时返回 `vision_install_busy` 且不触达 pip。
   - 生成新的 `installationId`，在状态里登记 `staged` 记录，创建版本化目录；重试总是使用新 id，不复用失败/取消记录目录。
   - 用找到的 Python 3.11–3.13 创建隔离 venv；写 `requirements-runtime.txt`（每个锁定包精确 `==version` 与该平台全部允许 wheel 的 `--hash=sha256:...`，不含任何 URL/任意包；必需包含目标 ORT、`opencv-python-headless==5.1.0.95` 与精确 NumPy）。
   - 运行固定 pip 参数：`--isolated --disable-pip-version-check --no-input --index-url https://pypi.org/simple --only-binary=:all: --require-hashes -r requirements-runtime.txt`；不源码构建、不绕过 TLS、不接受用户附加 pip 参数。子进程环境使用最小白名单（剔除 `DSH_TOKEN`/`OPENAI_API_KEY`/`PIP_INDEX_URL` 等 token/PIP 覆盖变量）。

## 4.1 设置页与 owner-only RPC 接线

- 托管管理走 owner-only presence RPC（通道 `dsh-blender-runtime`，endpoint `runtime`，固定方法 `vision.runtime.catalog` / `status` / `plan` / `install` / `cancel` / `retry` / `remove`）；非 owner 拒绝，只接受 `target` 与绑定确认令牌，不接受任意包/URL/path/命令/pip 参数；Agent 工具目录与普通 RPC 没有安装/删除入口。
- DNN 设置页同时呈现三条并行路径：默认 OpenCV CPU（可直接使用、无需安装）、托管 ONNX Runtime 卡片（硬件只建议、不自动选择/安装，候选/未准备/验证中不显示 ready 绿）和自备 runtime / 高级 profile 入口（只读诊断 + 可选编辑，不声称托管验证）。
- 点击托管 target 先调用 `plan` 展示固定清单（包/版本/wheel SHA-256/官方源/许可链接/体积/驱动前提/专有组件/支持级别）并显示确认按钮；确认前取消零副作用。安装/验证阶段只显示脱敏进度（不含完整 pip 日志、凭据或原始 options），支持取消/刷新/失败或取消后重试（新 installationId）；活动/在途目标卸载禁用。验证成功后只标记“已验证（需手动保存并应用；尚未应用）”，保存并应用仍走既有 `dnn` apply RPC；Gateway 不可达时明确显示尚未生效。
- 高级自备区域只展示真实 backend/engine/target/device/provider/版本/验证阶段和 options 的键名/类型（不回显值或完整私有路径）；`ort-builtin` / `ort-plugin` / `opencv` 三种 profile 可选编辑，提交前先做结构校验（`ort-plugin` 的现存普通文件检查由 owner RPC 4.4 完成），不自动 import/注册原生库、不执行用户脚本、不自动下载。

## 5. 验证层级与范围

不要把下列阶段混为一谈：

- `import`/`get_available_providers()`：只表示包能导入、provider 被广告，不是 executed/verified。
- `probe`：只读诊断，不建 session、不加载模型、不注册 plugin、不分配 GPU；会检查托管 ready 指针是否存在，未 ready 时失败且不回退其它解释器。
- `vision_selftest`：不加载模型、不建 session 的 worker 自检；不能代替真实模型/GPU smoke。
- **托管运行时 smoke（本模块）**：`verification.scope=runtime-smoke`、`level=verified`，证明该安装目录在 strict session 中可用预期 provider 运行小图并得到有限输出；同时实际 import `cv2`/`numpy`/ORT，要求实际发行版本 `opencvVersion=5.1.0.95`、`numpyVersion=2.4.6`、`ortVersion` 与目标 lock/plan 一致（另记录 `cv2Version`），用 cv2/NumPy 完成一次基本预处理，缺版本/版本不符/cv2 导入或预处理失败一律 `vision_runtime_verify_failed`，不发布 verified。
- **模型推理验证**：具体模型/任务的真实执行证据另见 [vision-models.md](vision-models.md) 与 `runtime/vision/model-evidence.json`；runtime smoke 不代表所有模型/全图 GPU/性能已验证。
- **Worker 原生库预加载与 provider 契约（2.9/2.10 修复后）**：托管或自备 ORT venv 的 pip CUDA/cuDNN 库位于 venv 内的 `nvidia/cu13/bin/x86_64`、`nvidia/cudnn/bin`（Windows）或 `nvidia/cu*/lib`、`nvidia/cudnn/lib`（Linux）等目录，默认不在进程搜索路径。生产 worker 在创建首个 session 前于当前隔离解释器内只读预加载该 venv 已安装的原生库：存在公开 `preload_dlls` 时按该 API 调用，否则只读扫描上述 venv 布局；不安装驱动/运行库，不修改 `PATH`、venv、系统配置或文件。安装 smoke 与生产 worker 采用同等加载契约，**smoke 单独通过或 provider 列表包含 CUDA 不等于真实 GPU 推理已验证**。显式请求的 provider 不在真实报告列表时在 session/forward 前返回结构化 `dnn_device_unavailable`；session 创建后仍调用 `get_providers()` 核对首选 provider，实际回退 CPU 时关闭 session 并返回 `dnn_device_unavailable`；显式 GPU 失败不回退 CPU，仅 `device=auto` 可按既有规则以 CPU 完成并报告 reason。
- **JSON-lines stdout 隔离与结构化原生诊断**：worker stdout 只允许协议帧。ORT/CUDA/cuDNN 在 import 后探测、DLL 预加载、session 构造/元数据、forward 与关闭期间写到原生 stdout/stderr 的警告、`EP Error`、provider options 解析失败或 `Falling back to CPU` 由 fd 级隔离捕获，仅进入 stderr 日志（`vision-worker.log`）和失败 `details`，不得变成 `vision_protocol_error`。**Windows ORT 1.30 原生 stderr 可能是 UTF-16LE**（无 BOM 时以 NUL 交错形状识别，如 `1b 00 5b 00...`；也支持 UTF-16LE BOM）；捕获先按实际编码解码（普通 ASCII/UTF-8 保持正常，奇数尾字节/截断多字节不崩溃且不留下半个码元），再去除 ANSI CSI/SGR/OSC/ESC 控制噪音，在完整可读文本上脱敏（含宽字符文本里的 `TOKEN=...`、`Bearer ...`、URL userinfo），最后统一折叠空白并有界截断；因此 `vision-worker.log` 与 details 中是可读文本，不含 NUL 交错/逐字符空格/ANSI 噪音，凭据不可还原。失败 details 含 `provider`/`requestedProvider`/`availableProviders`/`actualProviders`/`actualProvider`/`packageVersion`/`strictLimitations`（如 ORT 1.30.0 未暴露 `disable_fallback` 时如实记录）/`optionKeys`/脱敏 `rawReason`/`message`/有界 `nativeDiagnostics`；显式 GPU 失败不会执行 CPU 前向。
- **5.14 兼容性证据（与默认 5.0.0.93 基线分开）**：在 Windows x64 的隔离 pinned venv（`temp/ispinned-ort-venv`，`python 3.11.1`、`opencv-python-headless==5.1.0.95` → `cv2 5.1.0`、`numpy==2.4.6`、`onnxruntime==1.30.0`）跑 ORT runner/native failures/plugin/provider/worker infer/worker main/runtime smoke/classification 定向测试（**106 passed**；默认 `.venv` 同范围 100 passed + 2 个条件跳过），并通过宿主产品入口 `createVisionDispatch` → 真实 manager → pinned worker 的 `vision_infer`（临时隔离 home/sharedRoot）对已登记真实 `mobilenet-v2`（`classification.topk@1`，Apache-2.0）以 `backend=onnxruntime`、`CPUExecutionProvider`、`cv2 5.1.0.95` 完成推理；统一成功信封含六键 `execution={backend:onnxruntime,engine:onnxruntime,target:null,device:cpu,provider:CPUExecutionProvider,dtype:float32}`，top-5 类别与默认 5.0.0.93 基线一致，独立 NumPy softmax/top-k 参考 `maxAbs=5.1989906e-7`（容差 `1e-5`）。**2.9/2.10 再次修复（UTF-16LE 原生日志）后**于 2026-12-25 在最终代码树重跑定向 Python 测试与宿主产品 `vision_infer`，结果一致；宿主运行时间戳 `2026-12-25T15:29:36.678Z`，已更新 `runtime/vision/model-evidence.json`。本轮 7.4 另在自备 `yolo26-gpu` venv 执行真实 CUDA 成功/失败重验（证据登记 `model-evidence.json`；后经 dsh 独立复核已勾选，仍只限该自备环境，见 §9），但不属于 5.14 CPU 兼容性证据，也不代替以下 7.3 的托管安装实机证据。证据仅覆盖 Windows x64 + 该模型/adapter + ORT CPU + 该隔离环境，**不等于** win32-arm64、Linux、macOS 15+、托管 CUDA/DirectML 或默认 OpenCV DNN 后端已验证。5.1.0.95 仅用于 ORT worker 的读图/预处理/labels；不用于 classic engine/TensorFlow importer 或 OpenCV 高级 profile 的证据；相关 5.1 已移除的 loader 行为不写成默认 OpenCV 路径能力。

DirectML 即使在其它 DX12 设备（如 NVIDIA/Intel）通过通用 smoke，也仍然只是 Windows x64 AMD 候选路径的未完成验收；必须在真实 AMD 机器记录 strict session 实际 `DmlExecutionProvider` 与有限推理输出后，才能按该范围标 AMD verified。

## 6. 升级保留、回退引用与安全卸载

- **升级**：重新安装先创建新 `installationId`；成功时新指针成为 ready，旧 ready 指针进入 `history`，旧版本目录与 `verified` 记录保留不动，旧 `installationId` 仍可按历史引用审计/回退。新版本失败或取消时旧 ready 指针、目录和记录保持不变。
- **卸载边界**：只允许针对托管 target（`cpu|cuda|directml`）的非活动、非在途安装，并且在既有共享 `install.lock` 内原子完成。调用方明确传入 `activeTargets` / `activeInstallations` / `inFlightTargets` / `inFlightInstallations`；活动目标返回 `vision_runtime_active`，在途/staged 返回 `vision_runtime_in_progress`，锁忙返回 `vision_install_busy`，均不改动文件与状态。
- **只删自身**：`removeManagedRuntime` 只接受窄参数（`sharedRoot`、`target`、可选 `installationId` 等；拒绝 `directory`/自定义路径等额外字段）。删除前逐一校验目标记录与 ready/history 指针的目录必须严格等于 `<shared root>/vision/runtimes/<target>/<installationId>/`；越界/被篡改目录返回 `vision_runtime_remove_unsafe` 且不删除任何文件。目标级卸载只影响该 target 的版本目录与状态记录，不影响其它 target、默认基础 `vision/venv` 或自备目录；用户自备 venv 与默认 OpenCV venv 永远不是托管卸载对象。
- **删除后状态**：被删记录标为 `removed` 并写 `removedAt`；若删除的是 ready 指针，清空该 target 的 ready（**不**静默把旧 history 提升为 ready，也不自动重装），删除的 history 引用同步清理；日志追加脱敏 `removed` 行。缺失安装 id 返回 `vision_runtime_remove_not_found`。
- **损坏状态**：`runtime-install-state.json` 非法/未知 schema/字段时返回 `vision_runtime_state_invalid`，不会静默覆盖或基于坏状态删除目录；需要人工修复/恢复状态文件后再操作。

## 7. 配置、错误码与排障

配置字段：

- `vision.dnn.runtime`：默认 `""`，可选 `cpu` / `cuda` / `directml`；仅当 `vision.venv` 为空且 `vision.dnn.backend=onnxruntime` 时解析托管 ready 指针。未选择返回 `dnn_backend_unavailable`；选中但无完整 ready 指针返回 `vision_runtime_not_ready`；不自动回退默认 OpenCV/CPU 或其它 target。`vision.venv` 非空时自备环境优先，托管 runtime 休眠。
- `vision.dnn.executionProfile`：仅是自备环境的高级 profile；托管目标与 profile 不能互相覆盖/混用。

常见错误：

| code | 含义与处理 |
|---|---|
| `vision_runtime_unsupported` | target/平台不在固定托管目录（如 ROCm/MIGraphX/OpenVINO/TensorRT/QNN/macOS x64/CUDA ARM、macOS 14 及更旧等）；使用自备环境或高级 profile |
| `vision_runtime_plan_invalid` | plan/请求字段非法、被篡改或与固定 catalog 不一致；重新请求 plan，不要手改 |
| `vision_runtime_confirm_invalid` / `vision_runtime_confirm_expired` | 确认令牌被篡改/不匹配或过期；重新查看清单并确认 |
| `vision_install_busy` | 共享 `install.lock` 被占用；等待其它共享写入/安装完成后重试，不手删有效锁 |
| `vision_runtime_install_failed` | venv/pip/哈希/缺 wheel/网络/磁盘失败；查看脱敏日志中的阶段与 `reason`，修复后重试（新 id），旧 ready 仍可用 |
| `vision_runtime_install_cancelled` | 用户取消/中止；不发布 ready，旧 ready 仍可用，可重新发起安装 |
| `vision_runtime_verify_failed` | 真实 smoke 失败、预期 provider 未使用/回退 CPU、输出非有限、超时，或实际 `opencvVersion`/`numpyVersion`/`ortVersion` 缺失/与 lock/plan 不符、cv2 导入/基本预处理失败；检查驱动/CUDA/cuDNN/包与隔离 venv，禁止把 advertised 列表当成功 |
| `vision_runtime_state_invalid` | 状态文件损坏或写入失败；先诊断/恢复状态文件，不自动覆盖 |
| `vision_runtime_active` / `vision_runtime_in_progress` | 卸载被拒：先切换到其它运行路径或等待在途完成 |
| `vision_runtime_remove_unsafe` / `vision_runtime_remove_not_found` | 卸载路径不在托管目标根内/记录不存在；不要手工改状态指向外部目录 |
| `vision_runtime_not_ready` | 选中的托管目标无已验证指针；完成安装并成功 smoke，或在设置页切回默认 OpenCV CPU/自备环境 |
| `dnn_backend_unavailable` / `dnn_device_unavailable` / `dnn_config_invalid` | worker 解析阶段错误；见 [配置参考.md](配置参考.md) §12.6 |
| 缺 `cublasLt64_13.dll` 等 pip CUDA/cuDNN 库；`EP Error` / provider options 解析失败 / ORT `Falling back to CPU` | pip 包安装在 venv 但默认不在 DLL/共享库搜索路径，或 `executionProfile.providerOptions` 非法/与 onnxruntime-gpu 不匹配。worker 已在 session 前只读预加载该 venv 已安装的库，并用 fd 级隔离捕获原生警告/错误后输出结构化 `dnn_device_unavailable`（details 含 `provider`、`availableProviders`、`actualProviders`、`strictLimitations`、`optionKeys`、脱敏 `rawReason`、`nativeDiagnostics`），不会变成 `vision_protocol_error`，显式 GPU 也不会执行 CPU 前向。查看 `vision-worker.log` 与 details，确认自备/托管 venv 内 CUDA 13/cuDNN 9 包版本匹配并修正 provider options；插件不自动安装驱动或系统库。 |
| Windows ORT 原生 stderr 为 UTF-16LE / NUL 交错 / ANSI 色码 | ORT 1.30 在 Windows 直接向原生 stderr 写宽字符（如 `1b 00 5b 00...`）；若按 UTF-8 解码会出现逐字符空格乱码，且凭据正则可能在 NUL 清理前失效 | worker fd 捕获按 BOM/宽字符 NUL 形状解码 UTF-16LE（普通 ASCII/UTF-8 保持正常），去除 ANSI CSI/SGR/OSC/ESC 噪音，再在完整可读文本上脱敏并有界折叠；`vision-worker.log` 与 details 应为可读文本，无 NUL/ESC/逐字符空格，宽字符内 `TOKEN`/`Bearer`/URL userinfo 不可还原；该路径不改变预加载/provider 校验与显式 GPU 不回退 CPU 的契约。 |
| `vision_protocol_error` | 若在 CUDA/ORT 原生库加载或失败场景出现，说明 worker 原生诊断泄漏到协议 stdout；先确认 `ort_native` 隔离与 worker 版本，不以放宽解析或重试掩盖；正常失败应返回结构化 `dnn_device_unavailable`，检查 `vision-worker.log` 与失败 details。 |

排障顺序：先看设置页 catalog/status 的支持级别、阶段、脱敏日志路径，再看 `runtime-install-state.json` 的 ready/history/installations 与实际版本字段，最后检查实际环境（Python 版本、驱动、CUDA/cuDNN、是否把 `vision.venv` 与 `vision.dnn.runtime` 混用）。OR2/GPU 场景还要查看 `vision-worker.log` 与结构化失败的 `details.rawReason`/`nativeDiagnostics`/`strictLimitations`，确认实际 provider 与参数；默认 OpenCV CPU 始终是可用的回退路径（用户显式切回，不由插件静默切换）。

## 8. 维护者清单

- 修改 catalog/lock 时同步更新 `runtime-catalog.ts`、四份 `runtime-locks/*.json`、`runtime-notices.ts` 生成资产、catalog/notices/installer 测试和本文档；检查 `npm pack --dry-run` 只包含 JSON/代码/文档/许可元数据，不含 `.whl`、DLL、驱动或权重；保持基础 `runtime/vision/requirements.lock` 的 `opencv-python-headless==5.0.0.93` 不变。
- 运行定向测试（含 CUDA/ORT 原生诊断与协议隔离回归）：

```bash
npm run test:unit -- tests/unit/js/vision-runtime-catalog.test.ts tests/unit/js/vision-runtime-notices.test.ts tests/unit/js/vision-runtime-verify.test.ts tests/unit/js/vision-runtime-installer-plan.test.ts tests/unit/js/vision-runtime-installer-transaction.test.ts tests/unit/js/vision-runtime-installer-lifecycle.test.ts
PYTHON=temp/ispinned-ort-venv/Scripts/python.exe npm run test:python -- tests/unit/python/test_vision_runtime_smoke.py tests/unit/python/test_vision_ort_runner.py tests/unit/python/test_vision_ort_runtime_failures.py -q
```

- `runtime_smoke.py` 的真实 ORT 验证只证明 smoke 图在该解释器/环境下的 provider、版本与有限输出；不要把它写成全模型/全硬件已验证。DirectML 的 AMD 实机验收与 CUDA 实机验收按任务清单保留独立证据；未测范围保持未验证，不代签。
- `docs/vision-runtimes.md`、`docs/vision-custom-backend.md`、`runtime/vision/assets/GPU-DIY.md` 与中英说明同步维护；不要把“默认 OpenCV CPU（5.0.0.93）”与托管 venv 的自包含 OpenCV 5.1.0.95 混写，也不要把自备 EP 写成需要托管审核。

## 9. 实机验收状态与未验证范围（7.x 收尾记录）

| 验收项 | 当前状态 | 证据或阻塞 |
|---|---|---|
| 7.1 静态/类型/格式/单测/集成/契约/Python/扩展/打包门禁 | 已通过（2026-12-26 严格复验及生命周期修复后的最终工作树） | 最终工作树包含 7.7/7.8 真实证据、文档与勾选，以及 ORT plugin 生命周期修复和新增回归；`npm run gate` 实际退出 0：`28 passed / 0 failed / 0 blocked`（含 typecheck、typecheck-scripts、lint、python-imports、format、build、build-check、git-hygiene、unit、integration、contract、python、matrix、python-static、package 与 smoke-install 等）。完整日志保留于 ignored `temp/strict-accept-20261226/evidence/strict-gate.log`；本轮首次 lint 曾扫到验收 scratch 内第三方 OpenCV 源码的 JS 文件，已将解压源码移至 `local-workspace/` 后重跑，未通过修改 lint 配置或放宽规则规避。证据、修复与提交仍待独立代码评审及人工门复核。 |
| 7.2 默认 OpenCV 5.0.0.93 CPU 基线首批真实模型验收 | 已完成（宿主产品 `vision_infer` 入口） | 用临时隔离 home/sharedRoot 与临时基线 venv（Windows x64、Python 3.11.1、`opencv-python-headless==5.0.0.93`/cv2 5.0.0、`numpy==2.4.6`）经宿主产品 `vision_infer`（Gateway host-local `createVisionDispatch` → 真实 manager → worker）逐一验证 classification `mobilenet-v2`、embedding `youtu-reid`、anchor-free `yolov8n`、end2end `yolo26n`、postprocessed `ssd-resnet34`、segmentation `fcn-resnet50`、face `yunet`，统一成功信封含 `op=vision_infer`、`task`、`model`、`execution`、`verification`、`warnings`、`receipt`，结果与既有独立参考/证据值一致且为有界 JSON；`node scripts/check-vision-model-evidence.mjs --require-verified` 通过（10 records / 9 verified）；`tflite`/`tensorflow` 仍只算 loader 资格，`vision_detect` legacy 回归由 7.1 门禁测试证实。 |
| 5.14 ORT 兼容性证据（隔离环境，宿主产品入口） | 已完成（限该范围；本轮最终代码重验） | Windows x64 临时隔离 home/sharedRoot + 隔离 pinned venv `temp/ispinned-ort-venv`（`opencv-python-headless==5.1.0.95`/cv2 5.1.0、`numpy==2.4.6`、`onnxruntime==1.30.0`、Python 3.11.1、pytest 9.2.0）经宿主产品 `vision_infer`（Gateway host-local `createVisionDispatch` → 真实 manager → worker）执行 `mobilenet-v2` `classification.topk@1`：统一成功信封 `ok=true`、`op=vision_infer`、`execution={backend:onnxruntime,engine:onnxruntime,target:null,device:cpu,provider:CPUExecutionProvider,dtype:float32}`、`verification.level=unverified`、有界 top5 结果、有限回执；top5 与 5.0.0.93 基线一致，独立参考 `maxAbs=5.1989906e-7` ≤ `1e-5`；2.9/2.10 再次修复后最终代码树重跑定时测试 106 passed（默认 .venv 100 passed + 2 skipped），宿主运行时间戳 `2026-12-25T15:29:36.678Z`，结果已更新 `model-evidence.json`。仅覆盖该模型/adapter/ORT CPU/Windows x64 隔离环境。 |
| 7.3 托管 CUDA 端到端 | 已验收通过：真实托管安装 + 自包含依赖 + 真实产品 CUDA 推理，已勾选（仅本机 Windows x64／RTX 3070 Laptop／mobilenet-v2 classification.topk@1） | 2026-12-26 人类在已展示隔离 scratch 根与固定计划后明确回复“可以安装”；验收员工用真实产品 `planRuntimeInstall → issueRuntimeInstallConfirmation → installManagedRuntime` 在 `temp/accept73-evidence/managed-cuda/shared` 执行（最初在 transient `temp/test-artifacts/accept73-managed-cuda/shared` 亦已真实成功；最终 `npm run gate` 按约定清理整个 `temp/test-artifacts` 后，以同一真实安装事务、固定计划和已获批准的隔离 scratch 范围在该持久 ignored 证据根重放并保留，以下 ID／时间／状态均取自保留运行），未触碰用户活动 runtime。固定 `cuda` / `win32-x64` / `verified` / `CUDAExecutionProvider`，`onnxruntime-gpu[cuda,cudnn]==1.30.0`，lock `cuda-windows-x64.json` SHA-256 `96c2950db1006afd81d484221a73643043c6b5d8d21e95507759f9d88f26ab6d`，planDigest `27428a74e661c35ce95668330055d9deb69fe825d69471a4f42e0558701d3352`，13 个锁定轮子／压缩 1,696,046,546 B。最终干净安装 `rt-my3vhvq3-84a96f4b9a04`：`2026-12-26T03:41:50.070Z` 开始，`2026-12-26T03:43:22.624Z` verified；真实结果 `ok=true, exit 0`，`runtime-install-state.json` 的 cuda 仅该 verified 记录，`ready.supportLevel=verified`、`ready.verifiedAt=2026-12-26T03:43:22.621Z`。实际 pip freeze 含 `onnxruntime-gpu==1.30.0`、`opencv-python-headless==5.1.0.95`、`numpy==2.4.6`、`flatbuffers==26.12.11`、`packaging==26.4`、`protobuf==7.37.1` 与锁定 NVIDIA CUDA/cuDNN 栈（runtime 13.5.76、nvrtc 13.5.79、cuFFT 12.5.0.65、cuRAND 10.4.5.76、cuBLAS 13.11.0.59、cuDNN 9.29.0.40、nvjitlink 13.5.79）；freeze 前后 SHA-256 `b805c0f397eb9f4f290f8d1c042a5c33201bf1aa1395ab0afdde325a588af4d8`。托管 Python 3.13.13 的 `cv2.__file__`、NumPy、ORT 均在自身 venv；直接 `import cv2,numpy,onnxruntime` 得 cv2 5.1.0／发行 5.1.0.95、NumPy 2.4.6、ORT 1.30.0。安装器自身的真实 runtime smoke 给出 verified；独立重跑托管 Python `runtime/vision/worker/runtime_smoke.py --target cuda --expected-opencv-version 5.1.0.95 --expected-numpy-version 2.4.6 --expected-ort-version 1.30.0` 退出 0，stdout 591 B、stderr 0 B，JSON `ok=true, provider=CUDAExecutionProvider, actualProviders=[CUDAExecutionProvider,CPUExecutionProvider], finite=true, outputs=[1.5,1.0]`、版本精确匹配、cv2 读图/转换/resize 预处理通过；如实登记 ORT 1.30 的 `strictFallbackDisabled=false, limitations=[disable_fallback]`，实际首 provider 为 CUDA，非 CPU 结果。随后经真实宿主产品 `createVisionDispatch → createVisionManager → ready 托管 Python worker` 用隔离 home 和同一 sharedRoot 运行真实 `mobilenet-v2`：配置 `dnn=true,python="",venv="",backend=onnxruntime,device=gpu,runtime=cuda,executionProfile=null`；`2026-12-26T03:43:37.660Z–2026-12-26T03:43:40.069Z` 返回 `ok=true, op=vision_infer, task=classification`、六键 `execution={backend:onnxruntime,engine:onnxruntime,target:null,device:gpu,provider:CUDAExecutionProvider,dtype:float32}`、`warnings=[]`、有界 rawOutput 1000 float32／4000 B、worker ready／restarts 0，无 native 警告日志；信封 `verification.level=unverified` 是 execution-only 回执，不冒充 registered evidence。真实权重 SHA-256 `c0c3f76d93fa3fd6580652a45618618a220fced18babf65774ed169de0432ad5`，真实图 `f9f5173e165918db972a36b61f73d9548f43a9859ebbcc4b5603c887f5bb6e44`；托管 cv2 5.1.0 读图/preprocess，ORT CUDA 执行，输出有限 top-5 类 834/457/652/667/451（scores 0.2207023676067421／0.20663723812178203／0.1598492028608579／0.07487788464783446／0.03647332603904616）；同一托管 venv 内独立 ORT 1.30 CPUExecutionProvider raw logits + NumPy 2.4.6 softmax/top-k 参考，类与标签全匹配，`maxAbs=0.0009876938843072225 ≤ 1e-3`。已登记 `runtime/vision/model-evidence.json` 的第四条 `mobilenet-v2` 环境记录（cv2 5.1.0.95、NumPy 2.4.6、ORT GPU 1.30.0、实际 CUDA），未沿用默认 OpenCV 5.0.0.93 路径或自备 7.4 记录。所有权边界：安装器写入仅限已批准 scratch 根；仓库默认 `runtime/vision/requirements.lock` 的 OpenCV 5.0.0.93 pin、默认安装逻辑/基础 venv 逻辑未改，仓库开发 `.venv` 仍 cv2 4.10.0.84，用户活动 vision 目录无新的 runtime-install-state 且未由本次安装改写。证据在 ignored `temp/accept73-evidence/managed-cuda/{approval.json,progress.ndjson,result.json,shared/vision/runtime-install-state.json,shared/vision/runtime-install.log}`、`temp/accept73-evidence/plan.json`、`temp/accept73-evidence/strict-smoke.json/.err`、`temp/accept73-evidence/runtime-facts.json`、`temp/accept73-evidence/host-result.json`、`temp/accept73-evidence/freeze-{before,after}.txt`、`temp/accept73-evidence/verified.json`；不把仅 RTX 3070 的实测扩展为其它 GPU／模型／平台／性能或弃用 TensorRT/AMD 证据。 |
| 7.4 自备 NVIDIA CUDA / 失败分支 | 已验收通过（限本机自备环境／模型／adapter；已勾选，不代签 7.3） | 2026-12-25 再次修复后在最终代码树重取：Windows x64 + RTX 3070 Laptop GPU（驱动 621.40）现有自备 `yolo26-gpu` venv（Python 3.11.1、onnxruntime-gpu==1.30.0、opencv-python==5.1.0.95/cv2 5.1.0、numpy==2.4.6、CUDA 13/cuDNN 9 wheels）经宿主产品 `vision_infer`（createVisionDispatch → 真实 manager → 自备 worker，临时隔离 home/sharedRoot）重跑（运行时段 `2026-12-25T15:28:53Z-15:29:00Z`，verified `2026-12-25T15:29:00.442Z`）：显式 `CUDAExecutionProvider`+options `{"device_id":0}` 成功，实际 session 首 provider=CUDAExecutionProvider，六键回执 `{backend:onnxruntime,engine:onnxruntime,target:null,device:gpu,provider:CUDAExecutionProvider,dtype:float32}`，真实 mobilenet-v2 top-5 类 834/457/652/667/451，有限分数对独立 CPU 参考 `maxAbs=9.8769e-4` ≤ `1e-3`（独立验证脚本实际应用并写入的阈值 `1e-3`，不是事后放宽）；真实 ORT UTF-16LE stderr 警告经 fd 捕获解码、去 ANSI/脱敏后在 `vision-worker.log` 中可读，无 NUL/逐字符空格/ANSI；不可用 provider `MissingExecutionProvider` 在 session/forward 前返回结构化 `dnn_device_unavailable`（请求/可用/实际 providers）；非法 CUDA options `{"definitely_bad_option":1}` 捕获原生 EP Error/Falling back 后返回结构化 `dnn_device_unavailable`（actualProviders=[CPUExecutionProvider]、optionKeys、脱敏且可读的 rawReason/nativeDiagnostics、strictLimitations=["disable_fallback"]、无 CPU 前向，未出现 `vision_protocol_error`）；自备 venv 只读使用，pip freeze（sha256 `10d3045...` 不变）与 27,737 文件 site-packages 清单/45 dist-info METADATA 前后一致；结果登记 `model-evidence.json`。dsh 验收复审后已在已提交 HEAD `10921f28` 上以独立隔离配置重跑三路：成功回执运行时段 `2026-12-25T18:07:55Z–18:07:59Z`，实际首选 CUDA、`target=null`、`provider=CUDAExecutionProvider`，top-5 与独立 CPU 参考 `maxAbs=9.876938843072225e-4 ≤ 1e-3`，成功及失败日志可读、无 CPU 前向/协议错误，自备 venv 包清单未变。据此本项已勾选；证据仍只覆盖本机自备环境、模型和 adapter，不写成托管 CUDA 验收，不代签其它 provider／GPU／平台。 |
| 7.5 DirectML AMD/DX12 候选 | 阻塞 / 未验证 | 没有指定 AMD/DX12 实机验收者；DirectML 仍为 `candidate`，未显示 AMD verified，不承诺性能；不勾选。 |
| 7.6 Linux / macOS 15+ / Windows ARM64 等平台 | 阻塞 / 未验证 | 无这些平台的真实机器证据；`win32-arm64` 只在 lock 中固定了 ORT/OpenCV `win_arm64` wheel 与平台/gate 测试，不算实机验收；Linux x64/aarch64、macOS 15+ arm64 同样未实机验证；不勾选。 |
| 7.7 真实 ORT plugin EP | 已验收通过并勾选（仅本机 Windows x64、Intel Core i7-12700H CPU 的官方 OpenVINO plugin CPU 设备、mobilenet-v2 classification.topk@1；不代表 NVIDIA/Intel GPU、其它 EP 或托管安装） | 2026-12-26 用户拒绝旧 `fake-only` 降级并要求重开、严格真实验收及隔离 scratch 依赖。使用 PyPI 官方 `onnxruntime-ep-openvino==1.9.0` 的 `win_amd64` wheel（SHA-256 `b972a7f4f8fe1221b51aab8b4caf05b64a88e281e78455357b116eae0d44ddd2`）与 `onnxruntime==1.30.0`、`numpy==2.4.6`、`opencv-python-headless==5.1.0.95`，独立 scratch venv 位于 `temp/strict-accept-20261226/plugin/venvs/ovep190`（Python 3.13.13）。原 wheel 直接注册先触发 `OpenCL.dll` 原生崩溃；仅在自建 scratch venv 移开可选 `openvino_intel_gpu_plugin.dll` 后使用包的 CPU 设备，未改用户 venv、系统或活动配置。真实宿主产品 `createVisionDispatch → createVisionManager → 真实 worker` 用 owner-only `ort-plugin`（自建库绝对路径 `onnxruntime_providers_openvino_plugin.dll`、`registrationName=openvino_ep`、`epName=OpenVINOExecutionProvider`、`deviceSelector={epVendor:Intel,ordinal:0}`、`options={}`）成功：`ok=true`，六键 `execution={backend:onnxruntime,engine:onnxruntime,target:null,device:CPU:7,provider:OpenVINOExecutionProvider,dtype:float32}`，top-5 类 834/457/652/667/451，分数 `0.22063841307754356 / 0.2056485929400026 / 0.16023781271985657 / 0.07477748670835306 / 0.03644773779937522`；独立 ORT 1.30.0 `CPUExecutionProvider` 参考 `maxAbs=9.092834584445431e-7 ≤ 1e-5`。真实运行暴露四种生产生命周期缺陷：同 worker 多缓存模型/retire 重复注册报 `library is already registered`；失败 load 或单模型 close 注销仍被 live session 使用的共享库；仍持有原生 session 时注销使 worker 退出 `3221225477`（真实 ORT Python session 无 `close()`）；shutdown/EOF 未释放自有缓存。已按 RED→GREEN 修复 `ort_plugins.py`、`ort_session.py`、worker `main.py` 并新增回归；最终 raw worker 热 retire 三次 OpenVINO 真实 forward 后正常 shutdown、释放并 `exit code=0`/stderr 空；最终产品 manager dispose 后 `stopped/alive=false/inFlight=0/restarts=0`。命令/原始回执/日志仅存 ignored `temp/strict-accept-20261226/evidence`（`7.7-product-final.json`、`plugin-vs-cpu-reference.json`、`worker-exit-retire-fixed.json`、`red-plugin-lifecycle.log`、`green-plugin-lifecycle-final.log`），并登记 `runtime/vision/model-evidence.json`。插件不随包分发、不自动安装，未把 CPU 结果写成 GPU 结果。 |
| 7.8 真实自备 cv2 非默认 target/profile | 已验收通过并勾选（仅本机 Windows x64、NVIDIA GeForce RTX 3070 Laptop GPU 8 GiB、driver 621.40 的 scratch-built OpenCV 5.1.0 CUDA 12.9/cuDNN 9.29.0、CUDA FP32 target、mobilenet-v2 classification.topk@1；不发布该构建） | 2026-12-26 用户明确授权在隔离 scratch 准备真实依赖后，先前默认/pinned/自备 CPU wheel 只报告 CPU 的局限仍保留为历史；验收员仅在 ignored `temp/strict-accept-20261226/opencv` 内用官方 OpenCV 5.1.0 源码与配套 contrib `cudev` 编译 `OPENCV_DNN_CUDA=ON`、`WITH_CUDNN=ON`、`CUDA_ARCH_BIN=8.6` 的静态扩展（NVIDIA 官方 nvcc 12.9.41 + PyPI CUDA/cuDNN runtime；MSVC 14.44/Ninja；生成 `cv2.cp313-win_amd64.pyd` 69,830,656 B），产物和 DLL 只在自建 `installs/cuda5-venv`，未改系统、默认基础 venv、托管 runtime、yolo venv、活动 profile 或插件发行物。独立探测该 cv2：`__version__=5.1.0`、CUDA devices=1、`ENGINE_AUTO/ENGINE_OPENCV/ENGINE_ORT=0/1/2`、CUDA backend(5) targets `[6,7]`，build info `NVIDIA CUDA YES (12.9, CUFFT CUBLAS)`、`cuDNN YES (9.29.0)`、`ONNX Runtime NO`。更早自编 4.12.0 无 `ENGINE_*`，显式 profile 被产品如实拒绝，不作为通过证据。最终产品经 `createVisionDispatch → createVisionManager → 真实 worker`，自备 `backend=opencv,device=gpu,venv=<scratch cuda5-venv>` 与显式 `{schemaVersion:1,kind:opencv,engine:opencv,backend:cuda,target:cuda}`（解析为真实 `ENGINE_OPENCV / DNN_BACKEND_CUDA / DNN_TARGET_CUDA`）返回 `ok=true`，`execution={backend:opencv,engine:opencv.dnn,target:cuda,device:cuda,provider:null,dtype:float32}`，`warnings=[]`，top-5 类 834/457/652/667/451，概率 `0.2207023676067421 / 0.20663723812178203 / 0.1598492028608579 / 0.07487788464783446 / 0.03647332603904616`，raw output 1000 float32/4000 B；worker 版本 cv2 5.1.0/NumPy 2.4.6/`onnxruntime:null,onnxruntimeInstalled:false`，dispose 后 stopped/alive=false/inFlight=0。独立直接 cv2 CUDA forward（同一自建构建、真实模型/图/预处理）的 raw float32 logits 经 NumPy float64 softmax/top-k 与产品五个概率逐项完全一致（`maxAbs=0.0 ≤ 1e-6`）；同构建 CPU control 的 1000 个 raw logits 全部不同，raw `maxAbs=0.013308525085449219`，CPU softmax 对产品 `maxAbs=0.0009868790158406582`，排除 CPU 回退。最终产品运行时用系统 `nvidia-smi` 非侵入采样：显存由基线 600 MiB 升至峰值 810 MiB（+210 MiB），load/forward 窗口有 1–2% 利用率采样，运行后回落至 666 MiB；仅作硬件活动佐证，不作性能宣称。证据保留在 ignored `temp/strict-accept-20261226/evidence`（`7.8-product-final.json`、`opencv-product-final.out`、`cv2-built5-probe.out`、`cv2-independent-forward.json/.out`、独立 CUDA/CPU raw `.npy`、`product-vs-independent.json`、`7.8-gpu-telemetry.json`、`opencv5-build.log`）并登记 `runtime/vision/model-evidence.json`。仅对上述自建环境/GPU/模型/adapter/CUDA target 6 范围有效，不签 CUDA FP16 target 7、其它硬件/模型/平台或托管/分发该构建。 |
| 7.9 交付前人工复核/许可通知/归档 | 待人工确认，未勾选、未归档 | 本轮已有 7.3、7.4 与重开后的 7.7／7.8 严格真实证据；7.7／7.8 不再以旧的 fake-only 降级记录作为完成依据，旧失败记录只保留历史。`runtime/vision/assets/THIRD_PARTY_RUNTIME_NOTICES.md` 的许可通知、7.5 AMD／DX12 与 7.6 其它平台（含 Linux／macOS 15+ arm64／Windows ARM64）未实机范围、以及验收专用 scratch 构建未纳入发行物这一边界，仍需用户／审查者逐条人工复核；不自动确认人工门、不归档、不合并 dev。最终验收记录交付后以实际 HEAD 的四路 PR CI 结果为准。 |
