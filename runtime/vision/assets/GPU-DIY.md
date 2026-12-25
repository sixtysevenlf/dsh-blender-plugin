# GPU / 托管运行时 / 自备推理环境快捷说明 · GPU / Managed runtimes / Custom inference quick start

> 这是模型目录里的快捷版；完整文档（中英双语、各平台细节、排障、维护者清单）：
> - 托管 ONNX Runtime 运行时：https://github.com/sixtysevenlf/dsh-blender-plugin/blob/main/docs/vision-runtimes.md
> - 自备 runtime / 高级 profile：https://github.com/sixtysevenlf/dsh-blender-plugin/blob/main/docs/vision-custom-backend.md
>
> This is the quick copy inside the model directory. Full guides:
> - Managed ONNX Runtime runtimes: https://github.com/sixtysevenlf/dsh-blender-plugin/blob/main/docs/vision-runtimes.md
> - Self-provided runtimes / advanced profiles: https://github.com/sixtysevenlf/dsh-blender-plugin/blob/main/docs/vision-custom-backend.md
>
> 文件生命周期 / File lifecycle: 插件激活时仅当共享模型目录的 `GPU-DIY.md` **缺失** 才从包内模板复制一份；文件已存在时**绝不覆盖**、不重写，你可以自由编辑或保留自己的笔记。 / On activation the plugin copies this template into the shared model directory **only when `GPU-DIY.md` is missing**; an existing file is **never overwritten** or rewritten, so you can freely edit it or keep your own notes.

## 中文

### 默认事实（先读）

- 插件默认只走 **OpenCV DNN + CPU**：`vision.dnn.backend = opencv`、`vision.dnn.device = cpu`。不配置任何 runtime 也能用 DNN，不需要 ONNX Runtime、GPU 或驱动。
- 默认安装**不包含** `onnxruntime`、CUDA / DirectML / OpenVINO / MIGraphX 运行时；插件发行物不打包 wheel、DLL、驱动或模型权重。
- 打开 `features.dnn`、保存其它配置、启动 Gateway、probe 或调用推理都**不会自动安装**运行时，也不会自动改 active 配置。
- 有三条并行路径：① 默认 OpenCV CPU；② 可选的**托管 ONNX Runtime**（由人类在 DSH Blender 设置页确认清单后安装到共享 `vision/runtimes/<target>/<installationId>/`）；③ **自备 venv / 高级 profile**（用户已有环境，插件只读使用，不安装、不改写、不删除）。

### 路径 1：默认 OpenCV CPU（最省事）

- 保持 `vision.venv = ""`、`vision.dnn.backend = "opencv"`、`vision.dnn.device = "cpu"`（默认值）。
- 共享 `<shared root>/vision/venv/` 只装基础 `opencv-python-headless==5.0.0.93` + NumPy；不需要 GPU。默认基础 OpenCV 5.0.0.93 的模型/格式证据与托管 ORT venv 的 `cv2 5.1.0.95` 独立登记。
- 如果只是想跑 CPU 模型，不需要看下面的 GPU 配置。

### 路径 2：托管 ONNX Runtime（可选，人类确认后安装）

- 仅经 owner-only 设置 RPC / DSH 设置页操作；Agent 工具目录没有安装/卸载入口，也不接受任意包名、URL、路径、命令或 pip 参数。
- 固定目录（以 `runtime/vision/runtime-locks/*.json` 为准）：
  - 每个托管 venv 自包含目标 ORT + `opencv-python-headless==5.1.0.95`（Apache-2.0，独立于 ORT MIT）+ 锁定 `numpy==2.4.6` + 传递依赖；`cv2 5.1.0.95` 只用于 ORT worker 读图/预处理/labels，不用于经典 OpenCV DNN/已移除 importer 路径。默认基础 OpenCV venv 仍固定 `opencv-python-headless==5.0.0.93`，不被托管安装改写。
  - `cpu`：`onnxruntime==1.30.0` → `CPUExecutionProvider`；Windows x64/ARM64（含 ORT 与 OpenCV 的 `win_arm64` wheel）、Linux x64/ARM64、macOS 15+ arm64（OpenCV wheel 为 `macosx_15_0_arm64`；不含 macOS x64；macOS 14 及更旧返回 `vision_runtime_unsupported`）；ORT MIT + OpenCV Apache-2.0；锁定清单 688,186,042 B（约 656.3 MiB）；支持 Python 3.11–3.13。
  - `cuda`：`onnxruntime-gpu[cuda,cudnn]==1.30.0` → `CUDAExecutionProvider`；仅 Windows x64 / Linux x64，NVIDIA CUDA 13.x + cuDNN 9.x + 匹配驱动（基线 R580+ 分支，以 NVIDIA 兼容表为准）；ORT 为 MIT、OpenCV Apache-2.0，但锁定的 NVIDIA 库是各自独立专有许可（cuDNN 元数据未声明 SPDX，指向官方 EULA/SLA），不含驱动/TensorRT SDK；锁定清单 1,696,046,546 B（约 1.58 GiB，Windows x64）/ 2,106,130,916 B（约 1.96 GiB，Linux x64）。
  - `directml`：`onnxruntime-directml==1.24.4` → `DmlExecutionProvider`；仅 Windows x64 DX12；**Windows AMD 实验候选，AMD 实机尚未验收**，在真实 AMD 证据回填前不得显示为已验证或承诺性能；含 `DirectML.dll` / sustained engineering（Microsoft 专有组件），ORT 本体 MIT、OpenCV Apache-2.0；锁定清单 167,556,356 B（约 159.8 MiB）。
- 流程：在设置页选择目标 → 查看固定清单（精确版本、wheel 哈希与官方源、许可链接、体积、平台/驱动前提、专有组件、验证范围）→ 人类确认（确认绑定 target/plan，约 10 分钟过期）→ 后台获取既有共享 `install.lock`、创建版本化隔离 venv、运行固定官方 index 的 `pip install --only-binary=:all: --require-hashes`、生成临时极小 ONNX 并由预期 provider 做 strict smoke → 仅在真实 smoke 通过且 provider/有限输出符合后原子发布 verified 指针。
- 生产 worker 在创建首个 session 前于当前 worker 隔离解释器内只读预加载该托管 venv 已安装的 pip NVIDIA 库（存在公开 `preload_dlls` 时调用，否则只读扫描 venv 内 `nvidia/cu13/bin/x86_64`、`nvidia/cudnn/bin` 或 Linux `nvidia/cu*/lib`、`nvidia/cudnn/lib` 等布局），不安装驱动/系统库、不改 venv/PATH；安装 smoke 与生产 worker 使用同等加载契约。smoke 单独通过或 provider 列表包含 CUDA 不等于真实 GPU 推理已验收。
- 失败/取消/中断会记录明确状态、清掉未引用的本次 staging，不发布 ready，旧 verified 与默认 OpenCV CPU 仍可用；重试使用新 installationId。安装成功**不自动改 active**，必须在设置页人工“保存并应用”。
- 排障：先看设置页状态/阶段/脱敏日志（`<shared root>/vision/runtime-install.log`）与 `runtime-install-state.json`。常见错误：`vision_runtime_unsupported`（不在托管目录，如 ROCm/MIGraphX/OpenVINO/TensorRT/QNN/Apple GPU/不支持平台）、`vision_install_busy`（共享锁被占用）、`vision_runtime_confirm_invalid`/`vision_runtime_confirm_expired`（确认失效，重新查看清单）、`vision_runtime_verify_failed`（strict smoke 未用预期 provider/回退 CPU/输出非有限/超时）、`vision_runtime_not_ready`（选中 target 无已验证 ready 指针）、`vision_runtime_active`/`vision_runtime_in_progress`（活动或在途的托管目标不能卸载，先切换或等待）。
- 许可与边界：逐包许可/来源见包内 `runtime/vision/assets/THIRD_PARTY_RUNTIME_NOTICES.md`（发布前人工复核，不是法律结论）；插件不替用户接受任何第三方条款，不改驱动/系统 Python/默认 OpenCV venv/自备 venv。卸载只允许非活动、非在途的托管安装，在共享锁内只删自有版本目录并更新状态；不静默回退或重装。

### 路径 3：自备 venv 与高级 profile（只读使用）

1. 自建 venv（不要改系统 Python，也不要把自备目录当托管安装目标）：
   - Windows: `py -3.12 -m venv D:\venvs\blender-ort`
   - Linux: `python3.12 -m venv ~/venvs/blender-ort`
2. 在自备 venv 中按需安装 OpenCV、NumPy 与 ONNX Runtime 或你的插件式 EP / 自建 OpenCV；托管 pin 不限制自备版本：
   - NVIDIA CUDA（Windows/Linux）: `pip install onnxruntime-gpu`（版本与 CUDA/cuDNN/驱动自行匹配）
   - Windows DirectML：`pip install onnxruntime-directml`
   - Linux AMD ROCm/MIGraphX、Intel OpenVINO、Apple CoreML 等：使用环境实际报告的标准 provider 名称；未知 provider 也会原样保留并可显式尝试；插件不要求托管审核。
   - 自建 OpenCV 构建：高级 `opencv` execution profile 可显式选构建实际报告的 engine/backend/target；不在实际探测列表或 forward 失败时显式报错，不自动切回 CPU。
   - 插件式 EP：使用显式 `ort-plugin` profile（已存在原生库绝对路径、注册名、EP 名、设备与 options）；v1 不支持 `module` 导入。
3. 在 DSH 插件设置里填：
   - `vision.venv` = 该 venv 目录（或其中的 python.exe；自备路径优先，托管目标休眠）
   - `vision.dnn.backend` = `opencv` 或 `onnxruntime`
   - `vision.dnn.device` = `cpu` / `auto`（仅在可用的 `auto` 语义下回退 CPU 并写 reason） / `gpu`（显式 GPU 不可用直接报错，不静默回退）
   - 需要时编辑 `vision.dnn.executionProfile`（`ort-builtin` / `ort-plugin` / `opencv`；严格 JSON schema，未知字段/非法值报 `dnn_config_invalid` 且 active 不变）。
4. 点“检测可用性”（probe），再“保存并应用”。probe 只读校验，不加载模型、不建 session、不注册插件、不分配 GPU、不联网、不安装。

### 自备路径的验证与排障

- probe 逐项显示解释器、`cv2`/`numpy`/`onnxruntime`、实际 providers、device 是否匹配，以及 `runtime_profile`/`runtime_resolution`/`model_manifest` 诊断；advertised/import 不等于 executed/verified。
- `vision_status` 的 `dnn.backend`、`dnn.device.used`、`dnn.provider` 与 `dnn.availableProviders` 反映实际运行回执；托管目标的 `provider=null`/`verified=false` 在未执行前只表示 configured/advertised。
- `vision_custom_env_invalid`：自备 venv 不存在/不可执行、Python 不在 3.11–3.13、`import cv2/numpy` 失败（或 backend=onnxruntime 时 import onnxruntime 失败）；不回退托管 venv。
- `dnn_backend_unavailable`：`backend=onnxruntime` 但未设置自备 venv 且未选择/未就绪托管 runtime；`vision_runtime_not_ready`：托管目标缺 ready 指针。
- `dnn_device_unavailable`：显式 GPU 无对应 provider、provider 初始化失败或 OpenCV 目标不在实际构建/forward 失败；按错误 details 检查驱动/CUDA/cuDNN/options，不自动改用其它 provider 或 CPU（仅 `auto` 在其语义内可回退并报告 reason）。
- pip CUDA/cuDNN 库位于 venv 内（Windows `site-packages/nvidia/cu13/bin/x86_64`、`nvidia/cudnn/bin`；Linux `nvidia/cu*/lib`、`nvidia/cudnn/lib`）但默认不在搜索路径：生产 worker 只读预加载该 venv 已安装的库，不安装驱动/运行库、不改 PATH/venv/系统配置；若仍缺 `cublasLt64_13.dll` 或 CUDA/cuDNN 版本不匹配，显式 GPU 返回结构化 `dnn_device_unavailable`（details 含 `provider`、`requestedProvider`、`availableProviders`、`actualProviders`、`strictLimitations`、`optionKeys`、脱敏 `rawReason`、`nativeDiagnostics`），不会执行 CPU 前向。smoke 与生产 worker 加载契约一致，smoke 单独通过不等于真实 GPU 推理已验证；需要真实证据时用宿主产品 `vision_infer` 跑已登记模型与 provider 并记录回执。
- ORT/CUDA 写到 stdout/stderr 的原生 `EP Error`、provider options 解析失败或 `Falling back to CPU` 会被 fd 级隔离捕获，只进入 `vision-worker.log` 与结构化错误 details，不得污染 JSON-lines 或变成 `vision_protocol_error`。**Windows ORT 1.30 原生 stderr 可能是 UTF-16LE**（无 BOM 的 `1b 00 5b 00...` NUL 交错形状或带 BOM）：捕获先按 BOM/宽字符 NUL 形状解码 UTF-16LE，普通 ASCII/UTF-8 保持正常（奇数尾字节/截断多字节不崩溃），再去除 ANSI CSI/SGR/OSC/ESC 控制噪音，在完整可读文本上脱敏（含宽字符里的 `TOKEN=...`、`Bearer ...`、URL userinfo），最后折叠空白并有界截断；因此日志/details 是可读文本，不含 NUL 交错、逐字符空格或 ANSI 噪音，凭据不可还原。遇到时先查看 `vision-worker.log` 与 details，修正 CUDA/cuDNN 包或 `executionProfile.providerOptions`（例如未知 option、非法 `device_id`/`cudnn_conv_algo_search`）；显式 GPU 失败不自动改用其它 provider 或 CPU（仅 `auto` 在语义内可回退并报告 reason）。
- 模型文件请放在本目录；通用模型用各自目录的 `model.json`（见 `docs/vision-models.md`），旧预设继续用 `models.yml`。插件不自动下载任意模型/权重；预设下载仅限人工确认的固定 YOLOv5 v7.0 URL，许可 GPL-3.0。

## English

### Default facts (read first)

- The plugin defaults to **OpenCV DNN + CPU**: `vision.dnn.backend = opencv`, `vision.dnn.device = cpu`. DNN works with no runtime configuration and needs no ONNX Runtime, GPU, or driver.
- The default install ships **no** `onnxruntime` and no CUDA / DirectML / OpenVINO / MIGraphX runtime; the package never bundles wheels, native DLLs, drivers, or model weights.
- Enabling `features.dnn`, saving other settings, starting the Gateway, probing, or calling inference never auto-installs a runtime and never changes active configuration.
- Three parallel paths exist: (1) default OpenCV CPU; (2) optional **managed ONNX Runtime**, installed into shared `vision/runtimes/<target>/<installationId>/` only after a human confirms the fixed manifest in DSH Blender settings; (3) **self-provided venv / advanced profile**, used read-only—never installed, modified, or removed by the plugin.

### Path 1: default OpenCV CPU (simplest)

- Keep `vision.venv = ""`, `vision.dnn.backend = "opencv"`, `vision.dnn.device = "cpu"` (defaults).
- Shared `<shared root>/vision/venv/` holds only base `opencv-python-headless==5.0.0.93` + NumPy; no GPU is required. Default base OpenCV 5.0.0.93 model/format evidence is tracked separately from the managed ORT venv's `cv2 5.1.0.95`.
- If CPU inference is all you need, skip the GPU configuration below.

### Path 2: managed ONNX Runtime (optional, human-confirmed install)

- Driven only through the owner-only settings RPC / DSH settings page; the Agent tool catalog has no install/remove entry and requests never accept arbitrary package names, URLs, paths, commands, or pip arguments.
- Fixed catalog (authoritative data in `runtime/vision/runtime-locks/*.json`):
  - Every managed venv is self-contained: target ORT + `opencv-python-headless==5.1.0.95` (Apache-2.0, separate from ORT MIT) + locked `numpy==2.4.6` + transitive dependencies; `cv2 5.1.0.95` is used only for ORT worker image reading/preprocessing/labels, not for classic OpenCV DNN / removed importer paths. The default base OpenCV venv stays pinned to `opencv-python-headless==5.0.0.93` and is never modified by managed installs.
  - `cpu`: `onnxruntime==1.30.0` → `CPUExecutionProvider`; Windows x64/ARM64 (both ORT and OpenCV `win_arm64` wheels), Linux x64/ARM64, macOS 15+ arm64 (OpenCV wheel `macosx_15_0_arm64`; no macOS x64; macOS 14 and older return `vision_runtime_unsupported`); ORT MIT + OpenCV Apache-2.0; lock 688,186,042 B (~656.3 MiB); Python 3.11–3.13.
  - `cuda`: `onnxruntime-gpu[cuda,cudnn]==1.30.0` → `CUDAExecutionProvider`; Windows x64 / Linux x64 only, NVIDIA CUDA 13.x + cuDNN 9.x + matching driver (R580+ branch baseline; verify against NVIDIA's compatibility table); ORT is MIT and OpenCV is Apache-2.0 while locked NVIDIA libraries keep their own proprietary licenses (cuDNN metadata declares no SPDX; links point to NVIDIA EULA/SLA); driver and TensorRT SDK are not included; lock 1,696,046,546 B (~1.58 GiB Windows x64) / 2,106,130,916 B (~1.96 GiB Linux x64).
  - `directml`: `onnxruntime-directml==1.24.4` → `DmlExecutionProvider`; Windows x64 DX12 only; **experimental Windows AMD candidate, not yet validated on AMD hardware**; must not be shown as verified for AMD or promised performance until real AMD evidence exists; includes `DirectML.dll` / sustained engineering (Microsoft proprietary), while ORT is MIT and OpenCV is Apache-2.0; lock 167,556,356 B (~159.8 MiB).
- Flow: choose target in settings → review the fixed manifest (exact versions, wheel hashes and official sources, license links, size, platform/driver prerequisites, proprietary components, verification scope) → human confirmation (bound to target/plan, expires in ~10 minutes) → background transaction takes the existing shared `install.lock`, creates a versioned isolated venv, runs `pip install --only-binary=:all: --require-hashes` against the fixed official index, generates a tiny temporary ONNX and runs a strict smoke on the expected provider → atomically publishes the verified pointer only after real smoke passes with the expected provider and finite outputs.
- Before the first session, the production worker read-only preloads pip NVIDIA libraries already installed inside that managed venv from the current isolated worker interpreter (calls public `preload_dlls` when present; otherwise read-only scans venv layouts such as `nvidia/cu13/bin/x86_64`, `nvidia/cudnn/bin` on Windows or `nvidia/cu*/lib`, `nvidia/cudnn/lib` on Linux). It never installs drivers/system libraries or edits the venv/PATH; install smoke and the production worker share the same loading contract. Smoke passing or a provider list containing CUDA alone does not mean real GPU inference has been verified.
- Failure/cancel/interruption records an explicit status, cleans unreferenced staging from this attempt, never publishes ready, and keeps the old verified pointer and default OpenCV CPU usable; retries use a new installationId. Success **never changes active automatically**—you must explicitly "Save & apply" in settings.
- Troubleshooting: start with the settings status/stage/redacted log (`<shared root>/vision/runtime-install.log`) and `runtime-install-state.json`. Common errors: `vision_runtime_unsupported` (not in managed catalog, e.g. ROCm/MIGraphX/OpenVINO/TensorRT/QNN/Apple GPU/unsupported platform), `vision_install_busy` (shared lock held), `vision_runtime_confirm_invalid`/`vision_runtime_confirm_expired` (confirmation invalid/expired; review manifest again), `vision_runtime_verify_failed` (strict smoke did not use expected provider / fell back to CPU / non-finite output / timeout), `vision_runtime_not_ready` (selected target has no verified ready pointer), `vision_runtime_active`/`vision_runtime_in_progress` (active or in-flight managed target cannot be removed; switch or wait first).
- Licenses and boundaries: per-package licenses/sources are in `runtime/vision/assets/THIRD_PARTY_RUNTIME_NOTICES.md` (manual review before release; not a legal conclusion); the plugin never accepts third-party terms for you and never modifies drivers, system Python, the default OpenCV venv, or custom venvs. Removal is limited to inactive, non-in-flight managed installations under the shared lock and deletes only its own version directory plus state; no silent fallback or reinstall.

### Path 3: self-provided venv and advanced profiles (read-only)

1. Create your own venv (never modify the system Python, and never use a custom directory as a managed install target):
   - Windows: `py -3.12 -m venv D:\venvs\blender-ort`
   - Linux: `python3.12 -m venv ~/venvs/blender-ort`
2. Install OpenCV, NumPy, and ONNX Runtime—or your plugin EP / custom OpenCV build—as needed; managed pins do not constrain custom environments:
   - NVIDIA CUDA (Windows/Linux): `pip install onnxruntime-gpu` (match your CUDA/cuDNN/driver)
   - Windows DirectML: `pip install onnxruntime-directml`
   - Linux AMD ROCm/MIGraphX, Intel OpenVINO, Apple CoreML: use the standard provider name actually reported by the environment; unknown provider names are preserved and can be explicitly attempted; no managed review is required.
   - Custom OpenCV builds: an advanced `opencv` execution profile can explicitly select the engine/backend/target actually reported by the build; combinations absent from the probe or failing forward fail explicitly, never silently falling back to CPU.
   - Plugin EPs: use an explicit `ort-plugin` profile (existing absolute native library path, registration name, EP name, device, options); v1 rejects `module`.
3. In DSH plugin settings set:
   - `vision.venv` = that venv directory (or its python.exe; custom paths take precedence and managed targets sleep)
   - `vision.dnn.backend` = `opencv` or `onnxruntime`
   - `vision.dnn.device` = `cpu` / `auto` (CPU fallback only within `auto` semantics, with a reason) / `gpu` (fail explicitly when GPU is unavailable; no silent fallback)
   - edit `vision.dnn.executionProfile` when needed (`ort-builtin` / `ort-plugin` / `opencv`; strict JSON schema; unknown fields/invalid values return `dnn_config_invalid` and keep active unchanged).
4. Run "Check availability" (probe), then "Save & apply". Probe is read-only: it never loads models, creates sessions, registers plugins, allocates GPUs, uses the network, or installs anything.

### Self-provided verification and troubleshooting

- Probe lists interpreter, `cv2`/`numpy`/`onnxruntime`, actual providers, whether device matches, plus `runtime_profile`/`runtime_resolution`/`model_manifest` diagnostics; advertised/imported is not executed/verified.
- `vision_status` reports actual `dnn.backend`, `dnn.device.used`, `dnn.provider` and `dnn.availableProviders` from execution receipts; for managed targets, `provider=null`/`verified=false` before execution only means configured/advertised.
- `vision_custom_env_invalid`: custom venv missing/not executable, Python outside 3.11–3.13, `import cv2/numpy` failing (or `import onnxruntime` failing for `backend=onnxruntime`); no fallback to a managed venv.
- `dnn_backend_unavailable`: `backend=onnxruntime` with no custom venv and no selected/ready managed runtime; `vision_runtime_not_ready`: managed target lacks a verified ready pointer.
- `dnn_device_unavailable`: explicit GPU without a matching provider, provider initialization failure, or OpenCV target absent from the actual build/forward failure; inspect error details for driver/CUDA/cuDNN/options; never auto-switch provider or CPU (only `auto` may fall back within its semantics and report a reason).
- pip CUDA/cuDNN libraries inside a venv (Windows `site-packages/nvidia/cu13/bin/x86_64`, `nvidia/cudnn/bin`; Linux `nvidia/cu*/lib`, `nvidia/cudnn/lib`) are not on the default search path: the production worker read-only preloads libraries already installed in that venv without installing drivers/runtimes or editing PATH/venv/system config. If `cublasLt64_13.dll` is still missing or CUDA/cuDNN versions mismatch, explicit GPU returns structured `dnn_device_unavailable` (details include `provider`, `requestedProvider`, `availableProviders`, `actualProviders`, `strictLimitations`, `optionKeys`, redacted `rawReason`, bounded `nativeDiagnostics`) and never runs a CPU forward. Smoke and production worker share the loading contract; smoke passing alone does not verify real GPU inference—use the host product `vision_infer` with an evidenced model/provider and record the receipt.
- Native `EP Error`, provider-option parse failures, or `Falling back to CPU` written by ORT/CUDA to stdout/stderr are captured with fd-level isolation, entering only `vision-worker.log` and structured error details—never JSON-lines protocol stdout or `vision_protocol_error`. **Windows ORT 1.30 native stderr may be UTF-16LE** (NUL-interleaved `1b 00 5b 00...` without BOM or with a UTF-16LE BOM): capture decodes UTF-16LE by BOM/wide-NUL shape while keeping ordinary ASCII/UTF-8 readable (odd trailing bytes/truncated multibyte never crash), strips ANSI CSI/SGR/OSC/ESC noise, redacts credentials on the full readable text (including wide-character `TOKEN=...`, `Bearer ...`, URL userinfo), then folds whitespace and bounds the result; logs/details are readable with no NUL interleave, per-character spaces or ANSI noise, and credentials are unrecoverable. Inspect `vision-worker.log` and details and fix CUDA/cuDNN packages or `executionProfile.providerOptions` (for example unknown options or invalid `device_id`/`cudnn_conv_algo_search`); explicit GPU failures never switch to another provider or CPU (only `auto` may fall back within its semantics and report a reason).
- Put model files in this directory; general models use their own `model.json` (see `docs/vision-models.md`), legacy presets keep `models.yml`. The plugin does not auto-download arbitrary models/weights; preset downloads are limited to human-confirmed fixed YOLOv5 v7.0 URLs (GPL-3.0).
