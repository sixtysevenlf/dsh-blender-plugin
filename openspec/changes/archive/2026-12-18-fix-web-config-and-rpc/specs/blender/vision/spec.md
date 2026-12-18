# Spec Delta

## MODIFIED Requirements

### Requirement: DNN configuration is hot-applied without a Gateway restart

DNN 配置（`features.dnn`、`vision.python`、`vision.venv`、`vision.model`、`vision.dnn.backend`、`vision.dnn.device`）必须（SHALL）由宿主原子写入当前 profile home 的 `vision/runtime.json`（不含密钥），Gateway 在 `/doctor` 与每次 `vision_*` 请求边界读取应用，不要求重启 Gateway。快照带 opaque revision；`vision_status.dnn.config` 报告 active/pending revision、phase、waitingFor 与 lastSwitchError。`DSH_BLENDER_DNN=off/on` 必须优先并锁定 `features.dnn`，快照不得覆盖 env；Gateway 不可达时报告 `gateway_unreachable`，不得声称已生效。

#### Scenario: Idle save applies without restart

- **WHEN** 没有视觉请求在途，用户修改 `vision.venv` 并保存
- **THEN** 宿主写当前 profile 快照并触发 Gateway reconcile；下一次 `vision_detect` 使用新 venv，`vision_status.dnn.config.activeRevision` 等于新 revision，全程未重启 Gateway

#### Scenario: Model-only change reaches the worker

- **WHEN** 用户只改 `vision.model`，随后调用 `vision_detect`
- **THEN** 不重启 worker、不出现 `dnn_config_switching`，下一个 worker-backed 请求携带 `config:{revision, model}` 并覆盖上下文，回执 `configRevision` 等于新 revision

#### Scenario: Null clears a lower layer

- **WHEN** 当前 profile 的 runtime.json 中 `vision.venv` 为 `null`，而插件设置里有值
- **THEN** 生效值回落到插件设置中的值，`vision_status` 的 source 与之匹配；缺失该键时同样继承，空字符串不作“清除”

#### Scenario: Apply during the handshake still switches

- **WHEN** worker 正在握手（`state=starting`）时用户把 `vision.venv` 改成另一个 venv
- **THEN** 变更登记为 pending，握手完成后旧 worker 退出、新配置生效；不会“提交了但 worker 一直用旧 venv”

#### Scenario: Env lock wins

- **WHEN** 进程环境设置 `DSH_BLENDER_DNN=on`，用户在配置卡保存 `features.dnn=false`
- **THEN** 配置卡显示 env 锁定，`dnn.apply` 返回 `dnn_env_locked`，快照不覆盖 `features.dnn`，检测仍按 env 的 on 生效

#### Scenario: Unreachable Gateway is not reported applied

- **WHEN** Gateway 不可达时用户点“保存并应用”
- **THEN** 回执为 `gateway_unreachable`、`applied=false`、`savedForNextStart=true`，配置卡不显示已生效

### Requirement: Vision runtime is read-only and sandboxed

视觉 worker 必须（SHALL）只读取调用方提供的图片路径以及 DSH Blender 数据根下允许的模型/缓存（profile home 与共享视觉资产目录），只写入 profile home 下的缓存、预览和日志；不得执行调用方 Python、不得发起任何网络请求、不得读取与请求无关的用户文件。模型下载只能由宿主在人类确认后执行，worker 不参与下载；自定义 venv 只作为用户提供的运行时被读取，插件不得在其中安装、升级或删除包，也不得修改用户驱动。可用性 probe 必须（SHALL）由宿主启动的一次性进程在候选环境上执行，只读解释器信息与模型目录、不写 runtime/模型/缓存、不联网、不安装包、不加载 ONNX；自定义 venv 中 import 产生的副作用由用户自行承担。图片解码必须有尺寸与像素上限，超限返回 `vision_image_too_large`。

#### Scenario: No arbitrary code

- **WHEN** 调用方尝试通过 `vision_analyze` 传入脚本、URL 或模型路径
- **THEN** 参数校验拒绝该字段，worker 不执行任何调用方代码

#### Scenario: Oversized image is rejected

- **WHEN** 图片解码后的像素数超过文档上限
- **THEN** 返回 `vision_image_too_large`，包含尺寸与上限，不进行部分分析

### Requirement: OpenCV runs in an isolated managed venv

系统必须（SHALL）把 OpenCV 安装到共享视觉资产目录的 `vision/venv`（`DSH_BLENDER_SHARED_HOME` 或默认 `$DSH_HOME/dsh-blender` 下的 `vision/venv`），不得把 `cv2` 装进 Blender Python，也不得对系统 Python 执行全局 pip。支持 Python 3.11、3.12、3.13，优先 3.13；没有可用解释器时，必须返回带 `stage`、`root_cause`、`fix`、`fallback` 的结构化失败，而不是静默禁用视觉。

#### Scenario: First install is automatic
- **WHEN** 插件首次激活且机器存在受支持的 Python
- **THEN** 后台在共享视觉资产目录创建 venv、安装 headless OpenCV 与 NumPy、执行一次导入和小轮廓校验，依次经过 `resolving_python`、`creating_venv`、`installing`、`verifying`、`ready`

#### Scenario: No supported Python
- **WHEN** 机器上没有 3.11–3.13 的系统 Python，且托管解释器也不可用
- **THEN** `vision_status` 报告 `python_missing`，给出安装版本与命令，且 `vision_*` 返回 `vision_unavailable` 而非成功空结果

#### Scenario: Install is resumable
- **WHEN** 安装过程中网络中断或进程被杀
- **THEN** 下次启动从上次阶段继续或重试，已完成的 venv/轮子不重复下载，失败不会留下半可用的 ready 状态

#### Scenario: Install steps get their own budgets
- **WHEN** 托管安装需要下载解释器、创建 venv、解压并安装约 40 MB 的 OpenCV 轮子
- **THEN** 每个子进程按自身预算运行（下载 900 s、venv 300 s、解压 300 s、pip 1800 s、probe 60 s），不会在第 15 秒被探测默认超时杀掉

#### Scenario: Failed install keeps the previous venv
- **WHEN** pip 安装失败或最终换入失败
- **THEN** 旧 venv 仍在原位可继续使用，`venv.tmp-*`/`.old-*` 被清理，回执说明失败阶段

#### Scenario: Relative custom venv is rejected
- **WHEN** `vision.venv` 是相对路径
- **THEN** 返回 `vision_custom_env_invalid`（`details.reason="relative_path"`），不相对 home 猜测

### Requirement: Detection models are declared by OpenCV 5 models.yml

`vision_detect` 必须（SHALL）从共享视觉资产目录的 `vision/models/models.yml` 读取模型条目，key 是模型 id；条目字段遵循 OpenCV 5 `samples/dnn/models.yml` 语义：`model`、可选 `mean`/`scale`/`rgb`、`width`、`height`、可选 `labels`、`postprocessing`、可选 `background_label_id`。`model`、`width`、`height`、`postprocessing` 必填；`mean`/`scale`/`rgb` 省略时使用 OpenCV DNN 默认值（mean 0、scale 1、rgb false）；`postprocessing` 本期只接受 `yolov5`。`labels` 可选，省略时只返回数字 class id；存在时必须一行一个类名、UTF-8、无表头、行号即 class id，忽略文件末尾的单个换行。

#### Scenario: Boolean fields follow FileStorage spelling
- **WHEN** models.yml 写 `rgb: true`
- **THEN** worker 接受该条目（不报 `rgb must be 0/1`）并按 RGB 预处理；`rgb: 0` 同样可读

#### Scenario: OpenCV-style entry is used directly
- **WHEN** models.yml 的 `yolov5n` 条目写有 `model`、`width`、`height`、`rgb`、`mean`、`scale`、`labels` 与 `postprocessing: yolov5`
- **THEN** worker 用 `cv.FileStorage` 读取这些字段并按它们预处理，不按模型名猜 mean/scale/layout

#### Scenario: YOLOv5 output rows follow the input size
- **WHEN** models.yml 的 `width`/`height` 不是 640，ONNX 输出为 `(1,N,85)`
- **THEN** 按实际 N 解码，不假设固定的 25200 行，也不返回空检测

## ADDED Requirements

### Requirement: Vision model assets are shared across profiles

共享视觉资产目录（`DSH_BLENDER_SHARED_HOME` 或默认 `$DSH_HOME/dsh-blender` 下的 `vision/`）必须（SHALL）保存所有 profile 共用的模型文件、固定路径 `vision/models/models.yml`、labels、`GPU-DIY.md`、托管 `venv/`、`cache/` 与安装状态/锁/日志/第三方通知，供各 profile 的 worker 读取和复用。profile home 的 vision 目录只保存 `runtime.json`、`runtime-state.json`、活动模型选择与预览/私有缓存。任一 profile 已放入的模型或已下载预设，只要 manifest 条目与文件存在，其他 profile 使用相同模型 id 时 MUST 直接复用，不复制到 profile home，也不重复下载。

#### Scenario: Second profile reuses shared YOLOv5 model

- **WHEN** profile web 已下载默认 YOLOv5 预设并写入共享 models 目录与 `models.yml`，profile desktop 启用 DNN 且默认模型 id 相同
- **THEN** profile desktop 直接找到共享条目与文件并使用，不发起下载，不在自己的 profile home 复制模型文件

#### Scenario: Different model id is not silently substituted

- **WHEN** 共享目录已有 profile web 的 `yolo26` 或 `yolov5s`，而 profile desktop 的默认 `vision.model` 仍为 `yolov5n` 且该条目不存在
- **THEN** profile desktop 报告 `vision_model_unconfigured` / `vision_model_missing`，不自动改用其他模型、不自动下载

#### Scenario: Models live in shared asset root

- **WHEN** 检查 schema 可见的模型目录与 profile home
- **THEN** 模型目录指向共享视觉资产根，profile home 中只保留该 profile 的 runtime/活动选择与私有缓存

#### Scenario: Shared root can be overridden explicitly

- **WHEN** host 设置 `DSH_BLENDER_SHARED_HOME` 指向另一个可访问目录
- **THEN** 共享模型、`vision/models/models.yml`、venv、缓存与安装锁都使用该共享根，profile home 的 runtime/活动选择仍保持独立

#### Scenario: All shared asset writes use one lock

- **WHEN** 两个 profile 同时更新 `models.yml`/labels、下载模型，或安装/升级共享 venv
- **THEN** 这些操作都在同一个 `<shared root>/vision/install.lock` 上串行化，具备忙/超时/stale 处理，不使用第二把锁，也不修改另一个 profile 的 runtime/活动选择

#### Scenario: Worker receives profile and shared paths separately

- **WHEN** host 启动视觉 worker
- **THEN** worker 环境中的 `DSH_BLENDER_VISION_HOME` 指向当前 profile home，而 `DSH_BLENDER_VISION_MODELS` 指向共享 `models` 目录；worker 不要求 profile home 中存在模型副本

### Requirement: Vision model selection and defaults stay per-profile

每个 profile 的 `vision.model` 默认值必须（SHALL）保持 `yolov5n`，`features.dnn` 默认关闭；活动 model/backend/device 与 DNN runtime 快照必须保存在各自 profile home 的 `vision/runtime.json`。共享模型文件或其他 profile 的选择 MUST NOT 改变默认值或触发自动下载；用户必须在当前 profile 显式选择模型 id 才会使用非默认模型。

#### Scenario: Shared model does not change default selection

- **WHEN** 共享模型目录已有自定义模型，profile desktop 未修改 `vision.model`
- **THEN** profile desktop 的默认选择仍为 `yolov5n`，不会因共享文件存在而自动切到自定义模型

#### Scenario: Web selection does not change desktop selection

- **WHEN** profile web 将活动模型改为自定义 id 并保存，profile desktop 没有保存配置
- **THEN** profile desktop 仍使用自己的 runtime 快照/默认值，两者互不覆盖

#### Scenario: Missing default does not auto download

- **WHEN** profile desktop 启用 DNN、默认模型为 `yolov5n`，但共享目录没有该 id 的条目或文件
- **THEN** 返回明确的未配置/缺失错误，不自动发起网络下载，也不静默选择其他已有模型

#### Scenario: DNN disabled performs no model action

- **WHEN** profile desktop 未启用 `features.dnn`
- **THEN** 即使共享目录有模型，也不启动 DNN worker、不加载模型、不触发下载

### Requirement: Shared vision asset updates are concurrency-safe

共享 `models.yml`、labels 与模型下载必须（SHALL）使用跨进程锁、临时文件与原子 rename；锁为包含 pid/启动时间/hostId/获取时间的简单独占锁，支持超时/退避忙错误与过期回收；已有同名 key 不得覆盖，并发 host 下载不得损坏 manifest 或留下半文件。下载仍必须由人类明确确认，只允许固定 YOLOv5 预设；共享 venv 安装/升级同样必须加锁。插件不得自动下载，也不得把仅存在于共享目录的 ONNX 自动注册为可用模型；当前只支持 `postprocessing: yolov5`，不新增 YOLO26/YOLOv8 支持，也不要求保留任意 YAML 注释。

#### Scenario: Concurrent downloads keep manifest valid

- **WHEN** 两个 profile 的 host 同时确认下载相同或不同 YOLOv5 预设
- **THEN** 跨进程锁串行化写入，共享 `models.yml` 保持可解析、已有 key 不被覆盖、所有已完成文件校验通过，失败下载清理临时文件

#### Scenario: Unlisted ONNX is not auto usable

- **WHEN** 共享 models 目录出现一个没有 `models.yml` 条目的自定义 ONNX 文件
- **THEN** 它只出现在未配置文件列表中，不被自动设为本 profile 的模型，也不能在没有合法条目时被 `vision_detect` 使用

#### Scenario: Concurrent venv install is serialized

- **WHEN** 两个 profile 首次同时启用需要托管视觉环境的 DNN 功能
- **THEN** 共享安装锁保证只有一个安装过程修改 venv，另一个等待/复用已就绪结果，不并行破坏环境

#### Scenario: Busy or stale shared lock is handled explicitly

- **WHEN** 一个共享安装/模型写入锁仍由活跃进程持有，或记录指向已死亡进程
- **THEN** 活跃锁导致等待/超时/忙错误且不覆盖目标，过期锁只在确认原持有者已死亡后回收，不并发写入半文件

#### Scenario: Existing manifest key is never overwritten

- **WHEN** 两个 host 在锁内先后尝试写入同一模型 key，而第一个已写入该 key
- **THEN** 第二个保留已有条目与文件，不覆盖或静默改指向另一文件，并报告冲突或复用结果
