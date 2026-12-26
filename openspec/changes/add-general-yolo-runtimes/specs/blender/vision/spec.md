# Spec Delta

## MODIFIED Requirements

### Requirement: Vision ops are host-local and session-free

`blender_op` 必须（SHALL）暴露 `vision_status`、`vision_analyze`、`vision_compare`、`vision_detect`、`vision_track`、`vision_pass`、`vision_selftest`、`vision_help` 与新增的 `vision_infer` 九个 op。它们全部为 host-local、read-only，不触发 Blender 启动、lease 或虚拟显示；`/plan` 必须把 `PLAN_HOST_LOCAL_OPS` 中这九个 op 与 `PLAN_READ_ONLY_OPS` 合并判定为 read-only，不取写租约、不需要会话、不写 `write_scope`。

#### Scenario: Vision works without Blender
- **WHEN** Gateway 在线、Blender 未连接，调用 `blender_op(op="vision_analyze", args={path:"ref.png"})` 或对已配置模型调用 `vision_infer`
- **THEN** 请求由 Gateway 的视觉路径处理并返回结果，不返回 `stage=session`

#### Scenario: Catalog lists the family
- **WHEN** 调用 `blender_op(op="catalog")`
- **THEN** catalog 的 `vision` 家族包含上述九个 op，新增 `vision_infer`，且该家族仍为 host-local、read-only

#### Scenario: Plan route skips the lease gate
- **WHEN** 带 `x-dsh-*` caller headers 的 `POST /plan {op:"vision_status"}` 或 `vision_infer` 在没有 GUI 会话时到达
- **THEN** 返回 200 的视觉结果或输入校验结果而不是 `session_unavailable`；同一路由上的非 host-local 写 op 仍然返回 `session_unavailable`

### Requirement: DNN detection is an opt-in feature flag

`features.dnn` 必须（SHALL）是插件配置中的布尔开关，默认 `false`，并在 DSH 插件设置中可见；Gateway 读取 `DSH_BLENDER_DNN` 覆盖（只接受 `on|true|1` / `off|false|0`，大小写不敏感，其他非空值忽略并报 `dnn_env_invalid`）。开关关闭时，依赖 DNN 的 `vision_detect` 与 `vision_infer` 必须在启动 worker 前返回 `stage=config`、`code=dnn_disabled`、`retryable=false` 与启用步骤；不得自动启用、下载模型或改用其他路径。关闭不得删除模型或影响不依赖 DNN 的 op。

#### Scenario: Detection is off by default
- **WHEN** 全新安装后未改设置，调用 `vision_detect` 或 `vision_infer`
- **THEN** 回执为 `stage=config`、`code=dnn_disabled`，不启动 worker、不发起网络请求，修复说明指向 DSH 插件设置

#### Scenario: Enabling does not download
- **WHEN** 用户只打开 `features.dnn`，共享模型目录没有任何可声明的 manifest、legacy 条目或候选模型文件
- **THEN** 功能保持开启但不自动下载或安装；DNN op 返回 `dnn_no_model`，配置卡提示添加受支持模型或选择既有预设；若目录有 manifest 但配置非法，则按模型错误码报 `vision_model_unconfigured` 而不是 `dnn_no_model`

#### Scenario: Selftest skips DNN when unavailable
- **WHEN** `features.dnn=false` 或没有可用模型时调用 `vision_selftest`
- **THEN** DNN 检查标记为 skipped，其他自检照常执行，不把 DNN 缺失算作 selftest 失败

### Requirement: DNN configuration is hot-applied without a Gateway restart

DNN 配置（`features.dnn`、`vision.python`、`vision.venv`、`vision.model`、`vision.dnn.backend`、`vision.dnn.device` 及新增托管 runtime/自备 execution profile 选择）必须（SHALL）由宿主原子写入当前 profile home 的 `vision/runtime.json`（不含密钥），Gateway 在 `/doctor` 与每个 `vision_*` 请求边界读取应用，无需重启。快照带 opaque revision，状态报告 active/pending revision、phase、waitingFor 与 lastSwitchError；`DSH_BLENDER_DNN` 锁定开关，不可达 Gateway 不得报已生效。

#### Scenario: Idle save applies without restart

- **WHEN** 没有视觉请求在途，用户修改 `vision.venv`、`vision.dnn.runtime` 或显式 provider 并保存
- **THEN** 宿主写当前 profile 快照并触发 Gateway reconcile；下一次 worker-backed DNN op 使用新配置，`vision_status.dnn.config.activeRevision` 等于新 revision，全程未重启 Gateway

#### Scenario: Model-only change reaches the worker

- **WHEN** 用户只改 `vision.model`，随后调用 `vision_infer` 或 `vision_detect`
- **THEN** 不重启 worker、不出现 `dnn_config_switching`，下一个 worker-backed 请求携带新 revision 与模型 id，回执 `configRevision` 等于新 revision

#### Scenario: Null clears a lower layer

- **WHEN** 当前 profile 的 runtime.json 中 `vision.venv` 为 `null`，而插件设置里有值
- **THEN** 生效值回落到插件设置中的值，`vision_status` 的 source 与之匹配；缺失该键时同样继承，空字符串不作“清除”

#### Scenario: Apply during the handshake still switches

- **WHEN** worker 正在握手（`state=starting`）时用户把 `vision.venv` 或 execution profile 改成另一个值
- **THEN** 变更登记为 pending，握手完成后旧 worker 退出、新配置生效，不会提交后一直用旧环境

#### Scenario: Env lock wins

- **WHEN** 进程环境设置 `DSH_BLENDER_DNN=on`，用户在配置卡保存 `features.dnn=false`
- **THEN** 配置卡显示 env 锁定，`dnn.apply` 返回 `dnn_env_locked`，快照不覆盖 `features.dnn`，DNN op 仍按 env 的 on 生效

#### Scenario: Unreachable Gateway is not reported applied

- **WHEN** Gateway 不可达时用户点“保存并应用”
- **THEN** 回执为 `gateway_unreachable`、`applied=false`、`savedForNextStart=true`，配置卡不显示已生效

### Requirement: DNN config switching never interrupts in-flight work

需要换 worker 的 DNN 配置变更（`vision.python`、`vision.venv`、`vision.dnn.backend`、`vision.dnn.device`、托管 runtime 或自备 execution profile）必须（SHALL）两阶段提交：无 worker-backed 请求在途时立即切换；有 `vision_analyze`/`vision_compare`/`vision_detect`/`vision_infer`/`vision_track`/`vision_selftest` 在途时只登记 pending，在途请求用旧 revision 完成，归零后提交。pending 期间新的 worker-backed 请求返回 `dnn_config_switching`、`retryable=true` 与 active/pending revision、waitingFor；仅模型或 manifest 变化不得重启 worker。

#### Scenario: Detection in flight defers the switch
- **WHEN** 一个 `vision_detect` 或 `vision_infer` 正在执行，用户把 `backend` 从 `opencv` 改为 `onnxruntime`
- **THEN** 该请求用旧 revision 完成并带旧 `configRevision`；新的 `vision_analyze`/`vision_infer` 返回 `dnn_config_switching`；结束后 pending 自动提交，下一次请求使用新配置

#### Scenario: Feature toggle does not restart the shared worker
- **WHEN** 用户把 `features.dnn` 从 true 改为 false，同时有 `vision_analyze` 在途
- **THEN** 新的 `vision_detect`/`vision_infer` 立即返回 `dnn_disabled`；在途 `vision_analyze` 继续用旧 worker 完成，后续非 DNN op 仍可使用共享 worker

#### Scenario: Model-only change is immediate
- **WHEN** 用户只修改 `vision.model` 或模型 manifest，没有换 venv/backend/device/profile
- **THEN** 配置立即提交并失效对应模型缓存，不产生 `dnn_config_switching`，在途请求不受影响

### Requirement: DNN config switch failures are explicit and recoverable

旧 worker 无法优雅关闭时必须（SHALL）保持旧 active、`phase=failed`、`code=dnn_config_switch_failed`，保留 pending 供重试/取消，新的 worker-backed 请求返回该错误，不得落到半关闭进程。新配置提交后 worker 启动失败时必须保留新 active，`vision_status` 报告 `worker.lastStartError` 与 `previous` 配置，请求返回相应结构化错误（如 `vision_custom_env_invalid`、`dnn_backend_unavailable`、`dnn_device_unavailable` 或 `vision_runtime_not_ready`）；不得静默回退旧配置。宿主必须支持覆盖 pending、取消 pending 与显式回滚上一版。

#### Scenario: Stop failure keeps the old active
- **WHEN** 切换时旧 worker 在 2 秒内未退出且杀进程树失败
- **THEN** 回执与状态为 `dnn_config_switch_failed`，active 仍是旧 revision，pending 保留；新的 worker-backed 请求返回可重试错误，不启动半个新配置

#### Scenario: Startup failure offers explicit rollback
- **WHEN** 新配置提交后 worker 因自备 venv 缺少 ORT、所选托管目标未就绪或加载插件库失败而启动失败
- **THEN** active 保持新 revision，`vision_status.worker.lastStartError` 指向对应错误，并返回 `previous` 配置供显式回滚；不自动切回旧配置

#### Scenario: Invalid config is not committed
- **WHEN** 保存的候选配置字段非法或类型错误，包括非法托管目标、自备 provider profile 或 plugin 注册项
- **THEN** 快照不被接受，`phase=failed`、`code=dnn_config_invalid`，active 不变

#### Scenario: Invalid snapshot does not disable detection
- **WHEN** runtime.json 损坏（`dnn_config_invalid`），上一份 active 仍有效
- **THEN** `vision_detect`/`vision_infer` 继续用上一份 active 执行，`vision_status` 报告 lastSwitchError；只有 `dnn_config_switching`/`dnn_config_switch_failed` 才阻塞 worker-backed op

### Requirement: DNN availability probe is non-mutating

配置卡“检测可用性”必须（SHALL）经 owner-only `/dsh-blender` RPC 的 `dnn.probe` 用候选配置启动一次性宿主侧 probe；probe 不写快照、不改变 Gateway、不启动常驻 worker、不加载模型/创建 session、不注册 plugin EP、不分配 GPU、不联网/下载/安装/写模型目录，超时 10 秒。结果逐项 `pass`/`warn`/`fail` 与 `fix`，至少覆盖解释器、cv2/numpy、backend 与实装 provider、设备/目标/自备 profile、模型 manifest/格式加载能力/adapter/文件/labels；无 fail 即 ok，warn 不阻止保存。

#### Scenario: Missing ONNX Runtime is a fail
- **WHEN** `backend=onnxruntime`，候选自备 venv 没有 `onnxruntime`，或所选托管目标未安装
- **THEN** 对应检查为 fail，附安装到该 venv 或选择/安装托管目标的修复说明，不启动 worker、不写快照、不自动安装

#### Scenario: Missing model is a warning
- **WHEN** DNN 关闭或模型目录没有可用模型/合法 manifest
- **THEN** probe 的模型检查为 warn，允许保存，并说明 DNN op 会返回 `dnn_no_model`/`vision_model_unconfigured`；不自动下载

#### Scenario: Probe has no side effects
- **WHEN** 用户连续点击“检测可用性”且 Gateway 正在运行
- **THEN** `runtime.json`、active/pending revision、worker pid、模型目录、plugin 注册和设备状态均不变；probe 只返回检查结果，不把“列出 provider”当成已验证执行

### Requirement: DNN inference is CPU-only by default

`features.dnn` 启用后默认 `vision.dnn.backend` 必须（SHALL）为 `opencv`、`vision.dnn.device` 为 `cpu`；默认路径与基础 OpenCV venv（固定 `opencv-python-headless==5.0.0.93` + NumPy）不安装、打包或 import `onnxruntime`，不安装 GPU runtime，也不被托管 ORT 的 OpenCV 5.1.0.95 改写。`vision_status` 必须报告 `dnn.experimental=true`、backend、请求/实际 device、执行来源与验证范围；安装或使用 ORT 不改变默认选择，也不自动探测切换 GPU。

#### Scenario: Default install stays CPU-only
- **WHEN** 全新安装启用 `features.dnn`，用户未设置 backend/device/venv/runtime/execution profile，且已有一个可用模型
- **THEN** `vision_infer` 或 legacy `vision_detect` 使用 OpenCV DNN CPU，`vision_status` 报告 `backend=opencv`、`device.used=cpu`，进程未 import onnxruntime

#### Scenario: Selftest follows the default backend
- **WHEN** `features.dnn=true` 且存在可用模型，调用 `vision_selftest`
- **THEN** 自检使用当前 backend/target/device 并报告 `device.used`；ORT 报告实际非空 provider，OpenCV 的 provider 为 `null`，不尝试未配置或未验证的 GPU

#### Scenario: Installed runtime is not auto-selected
- **WHEN** 共享目录已有一个通过验证的 CUDA 托管运行时，但当前 profile 的活动 backend 仍是 OpenCV
- **THEN** 下一次推理仍走 OpenCV CPU，安装其他 runtime 不改变活动配置或触发 worker 切换

### Requirement: GPU inference is an opt-in user-managed backend

`vision.venv` 非空时必须（SHALL）只读使用该自备解释器，不创建、pip、升级或删除它，也不改用户驱动；校验可执行、Python 3.11–3.13 及 backend 所需模块，失败返回 `vision_custom_env_invalid` 且不回退。自备版本不受托管 pin 限制，实际报告的 provider/profile 不受托管白名单拒绝。`vision.venv` 为空且 `backend=onnxruntime` 时必须选择已验证托管目标，不自动安装或借用默认 venv；仅 `device=auto` 可回退 CPU 并报告原因，显式或固定 GPU 目标不静默回退，托管 ORT 隔离 venv 的锁定依赖与失败码见下列场景。

#### Scenario: Custom venv is used as-is
- **WHEN** 用户把 `vision.venv` 指向一个已安装 OpenCV/NumPy/ONNX Runtime 的 venv
- **THEN** Gateway 直接使用该解释器，`vision_status.env.source=custom`，不在 home 下创建第二个 venv，也不执行 pip 或改包

#### Scenario: Explicit GPU failure does not fall back
- **WHEN** `backend=onnxruntime`、`device=gpu`，请求的 provider 不可用或无法建立真实 session
- **THEN** 返回 `dnn_device_unavailable`，列出请求/实际 provider、可用列表、环境来源与修复，不切回 CPU、OpenCV 或其他 provider

#### Scenario: Auto may fall back with a reason
- **WHEN** `backend=onnxruntime`、`device=auto` 且显式选择或自动选择无可用的加速 provider
- **THEN** 只在所执行环境实际能建 CPU session 时使用 CPU，状态与回执报告 `device.used=cpu` 与 `reason`；显式 GPU 或已选固定托管 GPU 目标不适用静默回退

#### Scenario: Invalid custom venv is rejected
- **WHEN** `vision.venv` 指向不存在目录，或解释器缺少 cv2/numpy/onnxruntime（按其 backend 所需）
- **THEN** 返回 `stage=config`、`code=vision_custom_env_invalid`，列出缺失模块与修复说明，不回退托管 venv

#### Scenario: Managed Runtime requires a verified target
- **WHEN** `vision.venv` 为空，用户选 `backend=onnxruntime` 但托管目标为空、未安装或验证失败时调用推理
- **THEN** 分别返回 `dnn_backend_unavailable` 或 `vision_runtime_not_ready`，带目标、状态与设置修复指引，不在调用内安装或借用其他已安装目标

#### Scenario: Managed ORT runtime carries its own pinned OpenCV and NumPy
- **WHEN** `vision.venv` 为空且用户选择已验证的托管 `cpu`/`cuda`/`directml` 目标执行 `backend=onnxruntime`
- **THEN** worker 从该目标隔离 venv 使用实际非空 ORT provider 执行 ONNX，并用其中的 `opencv-python-headless==5.1.0.95` 与锁定 NumPy 读图和预处理，状态/回执报告实际版本与 provider；默认基础 OpenCV venv 的 `opencv-python-headless==5.0.0.93`/NumPy 包集合不变，随附依赖缺失、版本不符或验证失败使目标保持未就绪，不回退默认 venv 或其它 provider

#### Scenario: User chooses another supported managed target
- **WHEN** 当前 profile 从已验证的 CUDA 目标切换到已验证的 CPU 目标并保存，且没有在途视觉请求
- **THEN** 后续推理使用 CPU 目标的隔离解释器并报告实际 CPU provider，默认 OpenCV venv 和用户自备环境不受影响

#### Scenario: Self-provided provider outside managed matrix is selectable
- **WHEN** 自备环境实际报告受支持的 `ROCMExecutionProvider`、`MIGraphXExecutionProvider` 或插件式 EP 设备，用户显式选择该 provider/profile，且它能以 strict session 真实推理
- **THEN** 回执报告该实际 provider 与用户环境的验证范围；它不因不在 `cpu`/`cuda`/`directml` 托管目标中被丢弃或误标为托管已验证，失败也不静默改用其他 provider

### Requirement: Backend and device failures are explicit

backend/device 配置错误、provider 或 plugin 不可用、真实 session 创建/推理失败必须（SHALL）返回结构化错误，包含 `stage=config`、`code`、请求/实际 provider、实际可用列表、设备、根因、修复与文档 URL；不得静默切回 OpenCV/CPU、其他模型/provider，不得自动安装。错误优先级为 `dnn_disabled` → `dnn_config_switching` → `dnn_config_switch_failed` → `vision_custom_env_invalid` → `dnn_backend_unavailable` → `vision_runtime_not_ready` → `dnn_device_unavailable` → 模型错误。

#### Scenario: OpenCV backend rejects GPU request
- **WHEN** 使用默认固定 CPU OpenCV 构建且未声明任何已探测的 engine/backend/target，却请求 `backend=opencv`、`device=gpu`（包括绕过设置校验的配置文件）
- **THEN** 返回 `dnn_device_unavailable`，说明该 OpenCV 构建仅报告 CPU target，并指向自备 runtime/受验证目标；用户自备 cv2 若实际报告并验证非 CPU target，只能通过显式高级 profile 选择

#### Scenario: Status exposes provider diagnostics
- **WHEN** 用户配置了 `backend=onnxruntime`，无论使用托管还是自备环境
- **THEN** `vision_status.dnn` 包含 backend、请求/实际 device、执行来源、请求/实际 provider、真实包环境报告的 available providers、设备/注册阶段、reason/验证范围与文档链接；缺 ORT/驱动/插件加载失败以错误码和修复呈现，不崩溃，不把列表出现当实际使用

#### Scenario: Unknown self-provided provider name is not hidden
- **WHEN** 自备环境没有列出用户显式填写的 provider 名称，或它只在可用列表中出现但 strict session 注册失败
- **THEN** 分别返回 `dnn_device_unavailable` 的明确原因和原始可用列表；不把它改写成已知 GPU 名称、不当作 CPU 成功，也不因不在托管矩阵提前拒绝尝试

### Requirement: Vision runtime is read-only and sandboxed

视觉 worker 必须（SHALL）只读取调用方图片、允许的模型/缓存与用户显式配置的运行环境；除解释器及其导入的受信任包、用户显式配置的 runtime/plugin 库外不加载外部代码。不得执行调用方 Python、manifest 脚本、发起请求侧网络或读取无关用户文件；模型/依赖下载与安装只由宿主经人类确认后执行，worker 不参与。manifest 必须为纯数据；probe 只在候选环境只读检查，不加载模型、建 session 或注册 plugin。图片解码有尺寸/像素上限，超限返回 `vision_image_too_large`。

#### Scenario: No arbitrary code
- **WHEN** 调用方通过 `vision_analyze`、`vision_detect` 或 `vision_infer` 传入脚本、模块路径、URL、模型路径或未声明参数
- **THEN** 参数/manifest 校验拒绝，worker 不执行调用方代码、不导入它指定的模块，也不读取模型目录外路径

#### Scenario: Oversized image is rejected
- **WHEN** 图片解码后的像素数超过文档上限
- **THEN** 返回 `vision_image_too_large`，包含尺寸与上限，不进行部分分析

#### Scenario: Plugin code loads only from an explicit owner profile
- **WHEN** worker 需要加载一个自备 ORT plugin EP，只有宿主 profile 显式配置了其原生插件库绝对路径、注册名、EP/设备选择与 options
- **THEN** worker 只经 ORT 公开注册 API 加载该已配置项并报告设备；调用方请求或模型 manifest 不能新增/改变 plugin 路径，未配置时返回结构化不可用而不是自动发现执行任意库

### Requirement: Shared vision asset updates are concurrency-safe

宿主对共享 `models.yml`、labels、预设模型及托管 runtime 的写入必须（SHALL）使用跨进程锁、临时文件与原子 rename；锁含 pid/启动时间/hostId/获取时间，支持忙/超时/过期回收；已有同名 key 不覆盖，失败清理半文件。预设下载仍只限人类确认的固定内置项并遵守旧 YAML 的 `yolov5` 语义；通用 manifest/adapter 由显式声明选择，未声明文件不自动注册，不要求保留任意 YAML 注释。

#### Scenario: Concurrent downloads keep manifest valid
- **WHEN** 两个 profile 的 host 同时确认下载相同或不同 YOLOv5 预设
- **THEN** 跨进程锁串行化写入，共享 legacy `models.yml` 保持可解析、已有 key 不被覆盖、所有已完成文件校验通过，失败下载清理临时文件

#### Scenario: Unlisted ONNX is not auto usable
- **WHEN** 共享 models 目录出现一个既没有合法新 manifest、也没有 `models.yml` 条目的自定义 ONNX 文件
- **THEN** 它只出现在未配置文件列表中，不被自动设为活动模型，也不能在没有合法声明时被 `vision_infer`/`vision_detect` 使用

#### Scenario: Concurrent venv install is serialized
- **WHEN** 两个 profile 首次同时启用需要托管视觉环境的 DNN 功能或安装同一托管 runtime 目标
- **THEN** 共享安装锁保证只有一个安装过程修改对应环境，另一个等待/复用已就绪结果，不并行破坏环境

#### Scenario: Busy or stale shared lock is handled explicitly
- **WHEN** 一个共享安装/模型写入锁仍由活跃进程持有，或记录指向已死亡进程
- **THEN** 活跃锁导致等待/超时/忙错误且不覆盖目标，过期锁只在确认原持有者已死亡后回收，不并发写入半文件

#### Scenario: Fresh malformed shared lock fails closed during the write grace period
- **WHEN** 共享 `install.lock` 已被创建但其内容为空、截断或不是合法锁记录，且其 mtime 距当前不足 30 秒写入宽限期
- **THEN** 获锁者返回可重试的 `vision_install_busy`（`details.reason=lock_malformed`），不删除、覆盖或改名该锁，也不开始安装；稍后重试或宽限期后的恢复可以继续，不能把正在创建锁的短暂中间状态当成陈旧锁

#### Scenario: Aged malformed shared lock is quarantined with its evidence
- **WHEN** 空、截断或无法解析的残余 `install.lock` 超过 30 秒写入宽限期未被修改，且获锁者再次读取时内容仍与首次观察到的损坏记录一致
- **THEN** 获锁者将其原子改名为唯一的 `install.lock.malformed-<timestamp>-<pid>-<random>` 并保留原字节作为证据，随后竞争新锁；安装应能恢复而不是永久卡在 `lock_malformed`，但不得以隔离为由删除或改写有效活锁、忽略 PID 复用或停止校验未知进程存活

#### Scenario: Existing manifest key is never overwritten
- **WHEN** 两个 host 在锁内先后尝试写入同一模型 key，而第一个已写入该 key
- **THEN** 第二个保留已有条目与文件，不覆盖或静默改指向另一文件，并报告冲突或复用结果

## ADDED Requirements

### Requirement: General inference is exposed through vision_infer

启用 `features.dnn` 后，Gateway 必须（SHALL）通过只读 host-local op `vision_infer` 执行共享模型目录中由合法 manifest 声明的模型：参数只引用模型 id、调用方图像路径及 adapter 允许的有界任务选项，不接受模型路径、URL、脚本或未声明参数。它按 manifest 的 task/adapter 返回规范化任务结果，不固定为检测框；旧 `vision_detect` 继续按旧请求/返回形状服务 legacy YOLOv5，两者共享受控执行/适配管线但不能互相冒充任务。

#### Scenario: Classification uses a classification result
- **WHEN** 调用 `blender_op(op="vision_infer", args={path:"ref.png", model:"mobilenet-v2"})`，其 manifest task 为 classification
- **THEN** 回执 `ok=true`、`task=classification` 并含 top-k 类别与分数，不含检测框或原始 logits tensor

#### Scenario: Detection has a general path without changing legacy output
- **WHEN** 分别通过 `vision_infer` 执行新检测 manifest，以及通过旧 `vision_detect` 执行旧 `models.yml` 的 YOLOv5 模型
- **THEN** 前者按 manifest 的 adapter 标识返回一般任务信封与检测结果；后者保持原有 boxes 字段、排序、计数和 `postprocessing: yolov5` 配置兼容，不要求改为新结构

#### Scenario: Invalid inference arguments fail before execution
- **WHEN** `vision_infer` 的 model 为路径/URL、语法合法但未知的 id，或请求包含 `script`、provider 路径、未声明或越界的任务参数
- **THEN** 路径/URL 或畸形 id 返回 `vision_model_unsupported`，合法未知 id 返回 `vision_model_missing`，请求内禁用字段/未知或越界参数返回 `vision_input_invalid`；均在启动推理前失败，不改 runtime/config、不尝试任意代码

### Requirement: Vision inference stays independent of modeling orchestration

本 change 对 `vision_*` 的模型接入、执行后端与回执演进不得（MUST NOT）把既有调用改成依赖建模预设、建模知识、任务账本、建模内核、Blender 会话或新的统一算子包装才能使用。Gateway 现有 vision dispatch 调用面和 `blender_op(op="vision_...")` 必须继续是可直接使用的边界；runner、ModelDescriptor、adapter registry、RuntimeResolution 与 loaded handle 保持 DNN 内部实现细节。`vision_detect` 在本 change 中继续保留，新增 `vision_infer` 不得撤销或隐式替换旧 op，也不得把非检测任务结果塞进旧 boxes 契约。

#### Scenario: Vision works before or without the modeling refactor
- **WHEN** Gateway 在线、Blender 未连接，工作区尚未合入建模重构、也没有建模预设或任务账本实例，但 DNN 已按本 change 配置好
- **THEN** 既有 `vision_detect` 仍经原 host-local `blender_op` 路径按旧契约工作，`vision_infer` 经同一 host-local 路径按声明的 adapter 返回任务结果；不要求创建建模任务、取得建模资源锁或导入建模内核

#### Scenario: Internal inference types do not become caller prerequisites
- **WHEN** 调用方只通过 `blender_op` 请求旧检测或新的通用推理
- **THEN** 调用参数与成功/错误信封不要求携带或构造 runner handle、adapter 实例、RuntimeResolution 对象或 Blender 数据块引用；后续统一算子调用适配可以只在这一公开边界外包装

#### Scenario: Retirement belongs to another owner
- **WHEN** 建模重构按自己的规则下线被替代的旧建模入口
- **THEN** 该规则不删除、改名或禁用 `vision_detect`；若将来 DNN 自己确需改变其兼容承诺，须单独给出迁移决定，不由本 change 或并行 change 顺带执行


## ADDED Requirements

### Requirement: GPU native libraries load read-only

托管或自备 ORT 使用 CUDA 等由 pip 安装的原生运行库时，worker 必须（SHALL）在创建 session 前于当前解释器内只读预加载该环境已有库，使默认不在进程搜索路径的 CUDA/cuDNN DLL 对 ORT 可见；不得修改 venv、系统 PATH 或安装驱动/系统库。provider 列表与预加载成功均不等于 GPU 执行，成功必须有实际首选加速 provider 与真实前向证据。

#### Scenario: Pip-installed NVIDIA libraries load read-only on the real GPU path
- **WHEN** 托管或自备隔离 venv 安装了 CUDA 版 ORT 及 pip 分发的 CUDA/cuDNN 库，库文件位于该环境 `site-packages` 下且默认不在进程 DLL 搜索路径
- **THEN** worker 在创建 session 前只读预加载该解释器环境内已有库，不修改 venv 或系统 PATH；显式 GPU 成功时实际 session 首选 provider 为请求的加速 provider，真实模型回执 provider 非空；库无法加载或实际 session 首选 CPU 时返回带原始原因的 `dnn_device_unavailable`，不得用 CPU 前向结果充当 GPU 成功

### Requirement: Native runtime diagnostics never corrupt worker protocol

worker 的 JSON-lines stdout 必须（SHALL）只包含合法协议帧。ORT/CUDA/cuDNN 等原生依赖在 import 后的探测、预加载、session 构造、前向或关闭期间写到原生 stdout/stderr 的警告、EP Error、options 解析或回退诊断，必须与协议流隔离、有界收集并脱敏到日志或结构化错误；显式 GPU 失败必须返回含请求/实际/可用 provider 与原始原因摘要的 `dnn_device_unavailable`，不得在 CPU session 上执行推理或仅因原生输出返回 `vision_protocol_error`；仅 `device=auto` 可按既有规则以 CPU 完成并报告 reason。

#### Scenario: Native runtime diagnostics cannot corrupt worker protocol or hide the cause
- **WHEN** ORT/CUDA/cuDNN 在探测、库预加载、session 构造或前向期间向原生 stdout/stderr 输出警告、`EP Error`、provider 不匹配、options 解析失败或回退提示（包括未知 provider、错误 options 或缺失原生 DLL）
- **THEN** worker 的 JSON-lines stdout 仍只包含合法协议帧，请求收到结构化 `dnn_device_unavailable`，details 至少含请求 provider、实际可用/实际选中的 provider、脱敏后的 ORT 原始失败原因摘要及修复；原生诊断仅进入有界日志/stderr，不因第三方输出而报 `vision_protocol_error`，且不在回落到 CPU 的 session 上执行模型前向
