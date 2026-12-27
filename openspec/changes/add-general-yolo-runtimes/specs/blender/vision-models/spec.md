# Spec Delta

## Purpose

定义以 OpenCV DNN 为中心的通用模型接入：用版本化声明和命名张量契约描述模型，用受控任务 adapter 把模型输出变成 Agent 可用的有界结果，并让新格式、新任务和兼容性证据可以增量扩展。

## ADDED Requirements

### Requirement: Versioned model manifests describe executable models

系统必须（SHALL）在共享视觉资产根接受版本化模型 manifest：声明唯一 `id`/`version`、格式与所需模型文件、`task`、`adapter` 的 id/version、命名输入/输出、预处理、输出角色、允许的数值参数、labels/阈值及所需运行环境。manifest 与引用文件必须是模型目录内的相对普通文件；未知字段/版本、缺必填项、重复 id 或路径逃逸必须显式失败，不按文件名猜。旧 `models.yml` 的 `yolov5` 条目必须经 legacy 规范化保持原语义。v1 的发现/校验硬上限为：每个 `model.json` 不超过 262,144 字节且最多引用 32 个普通文件，每个引用文件不超过 4,294,967,296 字节，单模型引用文件合计不超过 8,589,934,592 字节；共享根最多发现 256 个 `model.json` 候选。任一超限必须显式失败，不得静默截断或跳过候选。

#### Scenario: Classification descriptor is accepted
- **WHEN** 用户放入一个校验通过的分类 ONNX 模型、labels 与声明其预处理、输入输出和 `classification.topk@1` adapter 的 manifest
- **THEN** 模型目录列出该 id、版本、task 与 adapter，后续推理按声明执行，不要求改插件源码

#### Scenario: Unknown manifest contract is rejected
- **WHEN** manifest 含未知 schemaVersion、未知或缺失字段、重复 id、越界/符号链接路径，值违反字段类型/范围约束，或 manifest/引用文件/候选数超过 v1 硬上限
- **THEN** 回执必须为 `vision_model_unconfigured`，指出字段/文件与修复方式，不加载模型、不忽略该字段继续执行

#### Scenario: Legacy YOLOv5 entry keeps working
- **WHEN** 已有 `models.yml` 的 `yolov5n` 条目仅有旧字段 `model`、`width`、`height`、`rgb`、`mean`、`scale`、`labels` 与 `postprocessing: yolov5`
- **THEN** 它被规范化为同一模型描述并由 legacy 检测 adapter 处理，旧 `vision_detect` 配置无需改写

### Requirement: Declarative manifests never execute code

manifest 必须（SHALL）是纯数据：adapter 只能引用已安装注册表中的 id/version，参数只接受该 adapter 声明的数值、枚举、字符串和标签文件；脚本、模块路径、代码表达式、URL 及未知参数一律拒绝。worker 不得执行调用方提供的 Python、导入 manifest 指定的模块或执行任意计算图外逻辑；受控 adapter 代码只来自插件发行物，用户自备 runtime/plugin 只按显式宿主配置加载。

#### Scenario: Script field cannot create an adapter
- **WHEN** manifest 写入 `script`、`module`、任意 Python 表达式或 URL
- **THEN** 校验返回 `vision_model_unconfigured`，worker 不导入该路径、不联网、不执行任何调用方代码

#### Scenario: Adapter rejects unknown numeric parameter
- **WHEN** classification manifest 给 `classification.topk@1` adapter 传入其 schema 不认识的阈值字段或越界 top-k
- **THEN** 返回 `vision_model_unconfigured` 并指出参数，不静默忽略或截断后继续

### Requirement: Model catalog is format-aware and version-scoped

模型目录必须（SHALL）发现共享模型根下已声明的模型，而不是只扫描 `.onnx`；每种格式只有在 manifest 声明完整、当前 OpenCV/ORT 构建实际提供相应加载能力且与平台/版本兼容时才可启用。首批以 ONNX 为核心；TFLite、TensorFlow frozen graph 与 OpenCV IR 是否可用必须由固定版本上的真实模型证据决定，不预先宣称。默认 OpenCV DNN 的格式能力与证据固定在 `opencv-python-headless==5.0.0.93`；托管 ORT venv 随附的 `cv2 5.1.0.95` 只用于 ONNX 经 ORT 的 worker/图像预处理，不把 TFLite、TensorFlow frozen graph 或 OpenCV IR 路由给该 cv2，也不因 5.0.0.93 的实测结果宣称 5.1 的 classic engine/TensorFlow importer 可用。ORT 只接受 ONNX；未声明的 Caffe、Darknet、现代 PyTorch 权重不因扩展名或下载成功进入可用目录。

#### Scenario: Manifest enables a supported non-ONNX loader candidate
- **WHEN** 用户在固定 `opencv-python-headless==5.0.0.93` 环境添加一个经真实验收的 TFLite 模型 manifest，且 manifest 要求的加载器在能力探测中可用
- **THEN** 目录显示其格式与已验证状态，`vision_infer` 使用 OpenCV 的 TFLite loader，而不是尝试交给只认 ONNX 的 ORT

#### Scenario: Managed ORT runtime does not inherit OpenCV DNN format support
- **WHEN** `backend=onnxruntime` 使用已验证托管目标，而 manifest 声明 TFLite、TensorFlow frozen graph 或 OpenCV IR
- **THEN** 返回 `vision_model_unsupported`，说明 ORT 只接 ONNX；不因该 venv 自带 `cv2 5.1.0.95` 就调用 OpenCV DNN、宣称已被 5.1 移除的 TensorFlow importer/classic engine 可用或静默改用默认 OpenCV 5.0.0.93 后端

#### Scenario: Unavailable format is explicit
- **WHEN** manifest 声明当前构建没有的加载能力、OpenCV IR 缺少所需后端、模型是 Caffe/Darknet/Torch，或把非 ONNX 格式配置给 ORT 后端
- **THEN** 返回 `vision_model_unsupported`，说明格式、后端与环境，不按后缀猜测其他 loader、不静默切换后端

#### Scenario: Unlisted file is not auto-registered
- **WHEN** 共享模型目录出现没有合法 manifest 的模型文件
- **THEN** 它最多作为未配置文件提示，不能被设为活动模型、不能通过 `vision_infer` 使用，也不自动生成 manifest

### Requirement: Named tensor contracts are explicit and validated

模型契约必须（SHALL）为每个输入/输出声明名字、dtype、layout、固定 shape 或有限动态范围及语义角色。执行器必须在真实 forward 前校验输入数量、名字、dtype、shape/范围内动态维，支持命名多输入与选定多输出；不匹配、缺输出、歧义转置或未验证 dtype 必须显式失败。预处理只按 manifest 与 adapter schema 执行，不得因模型名或偶然形状猜测 layout。

#### Scenario: Multiple named inputs are bound by name
- **WHEN** 测试模型声明两个命名输入与两个输出角色，调用侧提供两个对应命名张量并请求其中指定输出
- **THEN** 执行器按名字绑定而非位置猜测，返回被选输出的字典与名称；缺任一输入或请求不存在输出时在返回结果前失败

#### Scenario: Shape and dtype mismatch are rejected
- **WHEN** 实际模型输入是 `tensor(float16)` 或 shape 与 manifest 声明不符，或动态维超出已声明上限
- **THEN** 返回 `vision_model_unsupported` 并带期望/实际名字、dtype、shape；不把未验证 dtype 强转后当成功，也不以文件名补救

### Requirement: Execution engine is replaceable without changing task semantics

模型加载与前向必须（SHALL）和预处理、解码、结果规范化分离。OpenCV DNN 为默认 CPU FP32 执行器（基础 venv 固定 `cv2 5.0.0.93`）；ONNX Runtime 只是可选 ONNX 执行器（托管 ORT venv 自包含 `cv2 5.1.0.95`、NumPy 与目标 ORT），同一模型经任一已支持引擎执行时必须使用同一份 manifest 预处理和 adapter。共享的 adapter 预处理/解码代码必须在默认 OpenCV 5.0.0.93 与托管 ORT 的 5.1.0.95 两种受支持 cv2 环境都能运行，但两者的执行证据分开记录，不能互相代签。回执必须按执行引擎报告真实 backend/engine/target/dtype、设备与 provider：OpenCV 的 provider 必须为 `null`，ORT 成功时必须是实际非空 provider；不得为没有该概念的引擎虚构值。引擎选择不得改变 task 或输出含义；引擎不可用/未验证时显式失败，不在调用中偷换任务或后端。

#### Scenario: Same adapter runs on both execution backends
- **WHEN** 同一分类 manifest 分别在已验证的 OpenCV CPU 和显式选择的 ONNX Runtime（CPU 或已实测 GPU）上执行
- **THEN** 两者返回相同 task 与 schema、同类别标签与在约定容差内的分数，回执分别记录实际引擎、目标/设备和 provider

#### Scenario: Optional engine never changes the model contract
- **WHEN** 一个 TFLite 模型选择 `backend=onnxruntime`，或 ORT 会话无法用所选 provider 建立
- **THEN** 前者返回模型/后端不兼容，后者按运行时规则失败，不转去 OpenCV 加载其他格式、不改用其他模型或 adapter

### Requirement: Versioned task adapters own semantic decoding

每个任务结果必须（SHALL）由一个注册的 adapter id/version 产生；adapter 声明接受的输入/输出角色及参数 schema，完成预处理、后处理和解码并返回规范化结果。未知 adapter/版本或非法参数必须拒绝；新增 adapter 只需受控代码模块、注册项、fixture/契约测试与文档，不得修改托管安装器、模型传输协议或允许调用方注入代码。一个 adapter 可以服务多种兼容模型，模型特有解码不得伪装成通用参数。内置 `classification.topk@1` v1 的 top-k 请求缺省 5、允许范围 1 至 50；manifest 可声明更紧的默认值或上限，但不得放宽到 50 以上。

#### Scenario: Unknown adapter cannot fall back to detection
- **WHEN** manifest 声明的 adapter id/version 未在注册表安装（如未注册的 `optical_flow` 或已注册 id 的不支持版本），即使模型文件是合法 ONNX
- **THEN** 返回 `vision_model_unsupported` 并列出已注册 task/adapter id 与 version，不加载模型、不把张量按检测框或 embedding 返回

#### Scenario: Adding an adapter does not touch runtime installers
- **WHEN** 新任务按注册表接口加入 adapter、registry 项与 fixture 并通过契约测试
- **THEN** 它可被 manifest 选择，`blender/vision-runtimes` 的安装矩阵与 `vision_infer` 传输形状无需改变；缺该 adapter 的环境仍明确报不支持

### Requirement: First release validates multiple task families

首批必须（SHALL）交付并实模验证：图像分类的 logits→top-k/labels、embedding 的向量提取、对象检测的 legacy `yolov5` 与至少一种无 objectness raw 布局及端到端布局、至少一种非 YOLO 检测器契约、语义或实例分割到 mask 的契约，以及至少一条人脸/关键点路径。每个宣称适配的 task 至少有一个公开可复现模型与参考输出容差；OCR、语音、VLM/生成、光流/跟踪、深度、图像复原等复用同一 registry 增量接入，不宣称一次 forward 自动完成多阶段任务。

#### Scenario: Classification and embedding return their own tasks
- **WHEN** `vision_infer` 分别执行已验收的分类模型并请求其允许的 top-k=5，以及执行 embedding 模型并按其 schema 请求可选归一化
- **THEN** 分类回执含 task=classification、按分数排序的前 5 个稳定类 id/label/score；embedding 回执含 task=embedding 与维度≤4096 的完整有界向量（更高维仅返回 Oversized embedding 场景定义的有界产物），二者都不返回检测框

#### Scenario: Detection contracts do not share one guessed decoder
- **WHEN** 分别执行 legacy objectness、无 objectness raw、端到端已选框和已验收的非 YOLO 检测模型
- **THEN** 各由声明的 adapter 处理，分别体现阈值过滤/NMS 是否由 worker 执行与候选计数；任何非 detect 元数据或形状不符的模型不被截成检测框

#### Scenario: Segmentation and face/keypoint results are bounded
- **WHEN** 执行已验证的分割模型或人脸/关键点模型
- **THEN** 分割返回尺寸、类别/颜色映射与 mask 摘要或允许目录内的产物引用，人脸/关键点返回置信度阈值后的框与原始/对齐坐标说明；不在回执内嵌完整原始 tensor/mask 数组

#### Scenario: No adapter means unsupported, not invented output
- **WHEN** 请求的任务族尚无已实现 adapter，或声明的 task/输出角色不符合任何已注册 adapter
- **THEN** 返回 `vision_model_unsupported` 并说明缺少或不匹配的 adapter，不输出猜测语义或空成功结果

  合法的自备模型仅缺本环境验收证据时不属于此错误：adapter 可运行则返回成功结果并标 `unverified`，不得把“尚无证据”当作拒绝任意用户模型的白名单。

### Requirement: Task results are bounded and self-describing

推理结果必须（SHALL）是可 JSON 序列化的有界结构，至少带 task、modelId、adapter id/version、实际执行 backend/target/dtype/provider 与验证范围；`execution` 的这些键都必须按引擎取值规则出现：OpenCV 的 `provider` 为 `null`，ORT 成功时其 `provider` 为实际非空名称，其他引擎没有对应概念时用 `null`，不得省略键或虚构值。坐标、单位、阈值、归一化方式和是否截断必须自描述。工具回执不得包含完整原始张量、完整像素或完整大 mask；只允许限额内的小数组（如 top-k、≤4096 维的完整 embedding）与受允许目录约束的产物引用。超限必须按任务规则显式转产物或返回明确错误，不静默截断或丢弃信息。

#### Scenario: Oversized embedding uses a full artifact instead of a partial vector
- **WHEN** embedding 模型输出维度大于 4096 且未超过原始输出的元素/字节预算
- **THEN** adapter 不得内联或返回被截断的部分向量；结果必须为 `result.mode="artifact"`，标明实际完整维度、归一化设置、产物路径/格式/字节数/哈希，产物仅位于允许目录并保存完整向量，内联 `values` 必须省略

#### Scenario: Output beyond hard resource budget is an explicit error
- **WHEN** embedding 或其它任务的单次 forward 选定原始输出合计超过 16,777,216 个元素或 67,108,864 个原始字节
- **THEN** 返回结构化 `vision_output_too_large`，带任务、输出角色、实际规模与预算；预算按单次 runner forward 选定的全部原始输出合计判定，元素上限为 16,777,216、按实际 dtype 计算的原始字节上限为 67,108,864（64 MiB），恰达上限合法，不因后续 dtype 转换、降采样或产物编码变小而放宽；不创建残缺产物、不返回部分数组、不把错误伪装为成功

#### Scenario: Result carries evidence identity
- **WHEN** 任意任务推理成功
- **THEN** 回执包含 task、modelId、adapter 的 id/version、实际 backend/engine/target/device/dtype、按引擎规则取值且非省略的 provider 与校验状态，无原始内部张量或调用方文件之外的内容

### Requirement: Compatibility is proven by real model evidence

每个支持声明必须（SHALL）绑定模型/导出的身份与哈希、adapter 版本、OpenCV/ORT 包版本、OS/架构、engine/backend/target、dtype/输入 shape，并保留真实前向与参考 runtime/原模型输出的容差证据。`readNet`/导入成功、文件存在、合成形状单测、provider 列表或其它平台的通过不得标 `verified`；状态必须区分 `verified`、`unverified` 与 `unsupported`。调研材料、官方 benchmark 条目和本机既有单模型实测不自动进入支持矩阵。默认 OpenCV CPU 证据绑定 `opencv-python-headless==5.0.0.93`；托管 ORT 证据绑定该目标 venv 的 `opencv-python-headless==5.1.0.95`、NumPy 与目标 ORT 版本，两类证据不得互相沿用。

#### Scenario: Importable but unverified model stays unverified
- **WHEN** 模型能成功加载，或只在合成张量单测中通过，但没有该环境组合的真实参考输出记录
- **THEN** 状态为 `unverified` 或明确失败，不回执为已验证支持，也不写入支持矩阵的通过项

#### Scenario: Verified evidence is scoped to its environment
- **WHEN** 分类模型在固定默认 OpenCV `5.0.0.93` CPU 版本上实模通过并记录参考容差
- **THEN** 矩阵仅将该模型/导出、adapter、版本、平台、cv2/ORT 版本与执行组合标为 verified；切换到托管 ORT venv（`cv2 5.1.0.95`）、未测 ORT GPU、其它 OpenCV 版本或不同导出时仍显示未验证或待测，必须先在该组合实测，不能沿用 5.0.0.93 的通过标记

#### Scenario: Compatibility mismatch explains why
- **WHEN** 固定模型要求未安装的 OpenCV 次要版本、不可用的 backend/target 或未验证的插件 EP
- **THEN** 目录与推理错误说明缺失的版本/能力与证据范围，提供可用默认路径建议但不自动安装或自动选择未经允许的 runtime
