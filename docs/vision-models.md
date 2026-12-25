# 通用模型清单与 adapter 扩展指南 · Vision model manifests and adapters

适用版本：v3.1.0-alpha.2（OpenSpec change `add-general-yolo-runtimes`）。本文档定义共享模型目录中的纯 JSON `model.json` v1 清单、v1 硬上限、错误码与受控 adapter 扩展方式。`models.yml` 旧格式仍由 legacy 桥解析，语义不变，见 [vision-custom-backend.md](vision-custom-backend.md)。

## 中文

### 1. 目录与发现

新模型是 `<shared root>/vision/models/` 下的自包含目录：目录内放精确文件名 `model.json` 及它引用的普通文件（模型权重、labels、调色板等）。

- 发现器只递归查找 `model.json`，不按模型扩展名决定是否注册；共享根下未声明的 `.onnx` 等文件最多作为候选提示，不能直接用于 `vision_infer`。
- manifest 与所有引用路径相对 **manifest 所在目录** 解析，必须留在共享模型根内；拒绝绝对路径、`..`、URL、反斜杠、NUL/控制字符、符号链接与非普通文件。
- 每个 `model.json` ≤ **262,144 字节**，最多引用 **32** 个普通文件；每个引用文件 ≤ **4,294,967,296 字节**；单模型引用文件合计 ≤ **8,589,934,592 字节**；共享根最多发现 **256** 个 `model.json` 候选。任一超限显式返回 `vision_model_unconfigured` 并带 `actual`/`limit`，不静默截断。
- 全局重复模型 id（含与 legacy `models.yml` 冲突）返回 `vision_model_unconfigured`，不隐式覆盖。

### 2. `model.json` v1 字段

`schemaVersion` 必须为整数 `1`。未知字段、缺失必填项或类型/范围错误一律 `vision_model_unconfigured`；manifest 中任何位置的 `script`、`module`、`entrypoint`、`code`、`python`、`command`、`url` 字段或 URL 字符串都被拒绝。

| 字段 | 必填 | 语义 |
| --- | --- | --- |
| `schemaVersion` | 是 | 整数 `1` |
| `id` | 是 | 稳定模型 id，匹配 `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$` |
| `version` | 是 | 用户可读版本文本（≤128） |
| `format` | 是 | 小写格式名，如 `onnx`、`tflite`、`tensorflow`、`opencv-ir`；是否可执行由 loader 能力决定 |
| `files` | 是 | 角色到相对路径的对象，必须含 `model` 角色；最多 32 个引用文件（含 `assets`） |
| `task` | 是 | 任务名，如 `classification`、`embedding`、`object_detection` |
| `adapter` | 是 | `{ "id": string, "version": int>=1 }`；只引用已注册 adapter，解析器不校验注册表 |
| `io` | 是 | `inputs`/`outputs` 各 1–16 项，每项严格含 `name`、`dtype`、`layout`、`shape`、`role` |
| `preprocess` | 否 | `resize`（`width`/`height` 1–8192、`mode`: `stretch`/`letterbox`、可选 `padValue`/`stride`）、`color`（`rgb`/`bgr`/`gray`/`none`）、`mean`/`std`（3 个有限数）、`scale`、`layout`、`dtype`、`input` |
| `params` | 否 | 最多 32 个键的扁平标量参数（bool、有限 number、≤256 字符串）；键匹配 `^[A-Za-z_][A-Za-z0-9_.-]{0,63}$` |
| `assets` | 否 | 角色到相对路径的对象，如 `labels`、`palette`、`reference`；labels 必须是非空 UTF-8 文本、无空行 |
| `requires` | 否 | 允许 `engine`、`backend`、`target`、`platforms`、`dtype`/`dtypes`、`opencv`、`onnxruntime`、`loaders`；只作环境选择前检查，不是验证证据 |

`io` 的 `dtype` 允许 `float32`、`float16`、`int8`、`uint8`、`int32`、`int64`、`bool`；`layout` 允许 `N`、`NC`、`NH`、`HW`、`CHW`、`HWC`、`NCHW`、`NHWC`、`1D`、`2D`、`3D`、`4D`；`shape` 的每一维是正整数或 `{ "min": int>=1, "max": int>=min }` 的有界动态范围（最多 8 维）。`requires` 只用于选中环境前检查，不代表该组合已验证。

### 3. 可校验示例

示例位于 `tests/fixtures/vision-models/manifest-examples/`（只含纯 JSON，不含权重/二进制文件）：

- `classification.json`：`classification.topk@1` 的 ONNX 分类模型。
- `embedding.json`：`embedding.pooled_vector@1` 的 ONNX 特征模型。

示例是 manifest schema 的校验样例；某 task/adapter 是否可用仍取决于当前构建注册的 adapter 与真实模型证据矩阵，不能仅凭示例宣称已支持某个模型或任务。

### 3.1 首个已验收任务：`classification.topk@1`（v1）

- **契约**：`task=classification`，输入角色 `image`，输出角色 `logits`；支持声明的 `NC`（`(1,C)`）、`N`/`1D`（`(C,)`）与 `2D`（`(1,C)`）单向量布局。对 logits 用 float64 做数值稳定 softmax（减最大值再 exp/归一化），按分数降序、同分按 class id 升序取 top-k；结果形状为 `{topK, count, labelsAvailable, predictions:[{class, label, score}]}`，不返回原始 logits 或检测框。
- **labels 与未知类**：可选 `assets.labels` 按行号映射 class id；labels 缺失时 `labelsAvailable=false` 且 label 为 null；labels 行数不足以覆盖某个 class 时该条 `label=null`，不猜测、不回退到其它标签文件。labels 文件不可读/为空/有空行属于 `vision_model_unconfigured`。
- **参数边界**：请求 `options.topK` 允许整数 1..50，缺省取 manifest `params.topK`（未声明则 5）；manifest 可声明更紧的默认值 `params.topK` 与上限 `params.topKMax`（各自 1..50，默认 5/50），但必须满足 `1 <= topK <= topKMax <= 50`。manifest 未知参数/越界/默认大于上限 → `vision_model_unconfigured`；请求未知参数、非整数或超过 `topKMax` → `vision_input_invalid`；两者都不静默 clamp。
- **图像预处理**：按 manifest `preprocess` 声明解析（`stretch`/`letterbox`、RGB/BGR/gray、mean/std、可选 `scale` 缺省 1/255、layout NCHW/NHWC/CHW/HWC、float32）；不执行任意公式。
- **真实模型证据（verified）**：`runtime/vision/model-evidence.json` 中 `mobilenet-v2`（`classification.topk@1`）已在 Windows x64 + `opencv-python-headless==5.0.0.93` CPU 上真实验收：官方 OpenCV Zoo `image_classification_mobilenetv2_2022apr.onnx`（Apache-2.0，SHA-256 `c0c3f76d93fa3fd6580652a45618618a220fced18babf65774ed169de0432ad5`，LFS 媒体下载），labels 来自 `labelsimagenet1k.h`（SHA-256 `1352312a…69148`，转成 labels.txt），输入 `opencv_extra` `grace_hopper_227.png`（SHA-256 `f9f5173e…b6e44`），预处理 224×224 stretch + ImageNet mean/std；与独立 NumPy softmax/top-k 参考的 top-5 分数 `maxAbs=0.0`（容差 `1e-6`），Top-1 为 class 834 `suit, suit of clothes`（0.22063652047072724），Top-5 为 834/457/652/667/451；OpenCV 4.10.0 交叉复跑 top-5 `maxAbs=2.76e-6`。真实资产只保存在 gitignored 的 `temp/test-artifacts/vision-classification/`，不入仓库；证据不宣称所有 ONNX 分类模型可用，每个模型仍需 manifest 与证据。

### 3.2 已验收任务：`embedding.pooled_vector@1`（v1）

- **契约**：`task=embedding`，输入角色 `image`，输出角色 `embedding`；支持 `NC`、`N`/`1D`、`2D` 以及 `NCHW`/`NHWC` 中 batch=1 且空间维全为 1 的池化向量（其余维度不符拒绝为 `vision_model_unsupported`）。校验 float32、非空、有限值，并与 manifest 声明的维度边界比较；不返回检测框。
- **L2 归一化**：manifest `params.normalizeL2`（bool，默认 false）与请求 `options.normalizeL2`（可选 bool 覆盖）控制；归一化后向量 L2 norm 为 1，零向量/非有限值显式 `vision_worker_failed`。
- **内联与产物规则**：维度 ≤ **4096** 时 `mode="inline"`，返回完整 `values`、`dimension`、`normalized`、`truncated=false`；维度 >4096 且在原始输出预算内时 `mode="artifact"`，省略 `values`，只写一个完整小端 float32 `.f32` 产物到 `<home>/vision/artifacts/`，返回 `artifact` 元数据（`path`、`mediaType`、`bytes`、`sha256`、`elements`、`dtype`、`shape`、`truncated=false`），绝不截断或返回部分向量。原始输出预算按实际 dtype 合计：恰达 **16,777,216 元素 / 67,108,864 字节**可成功；任一超 1 返回 `vision_output_too_large` 且不留下残缺产物（单元测试覆盖 4096/4097 阈值、16,777,216 恰好与 +1 拒绝）。
- **真实模型证据（verified）**：`runtime/vision/model-evidence.json` 中 `youtu-reid`（`embedding.pooled_vector@1`）已在 Windows x64 + `opencv-python-headless==5.0.0.93` CPU 上真实验收：官方 OpenCV Zoo `person_reid_youtu_2021nov.onnx`（Apache-2.0，SHA-256 `0579683334d4b9440221606dcb461656dd0dc64143b18f48faedaced9b4f580d`，LFS 媒体下载），输入 `opencv_extra` `grace_hopper_227.png`（SHA-256 `f9f5173e…b6e44`），预处理 128×256 stretch + ImageNet mean/std，输出声明 `NCHW` `(1,768,1,1)`；真实前向得到 768 维 inline 向量，原始向量与独立参考 `maxAbs=0.0`（SHA-256 `3bcc0b31…ebbf0`），L2 归一化后 norm=1.0、与独立 NumPy L2 参考 `maxAbs=7.45e-9`（SHA-256 `23ad9baa…ad894`）；`mode=inline`、`truncated=false`。产物模式 metadata/hash 与预算边界由 `test_vision_adapter_embedding.py` 用超 4096 向量验证；不承诺跨模型嵌入可比或相似度阈值，未实模模型不标 verified。

### 3.3 已验收任务：`detect.yolo_anchor_free@1`（v1）

- **契约**：`task=object_detection`，输入角色 `image`，输出角色 `detections` 且 manifest 输出 layout 必须为 `3D`；无 objectness 的 raw head（`4+C` 属性）直接取 max class score 作为 confidence，按阈值过滤、class-aware NMS、最多 `maxDetections` 条，counters 为 `raw_candidates`/`above_conf`/`after_nms`，结果字段 `detections`（`class,label,confidence,xyxy`）/`count`/`counters`。
- **显式布局**：默认按 `(1,N,4+C)` 解释；属性优先的 `(1,4+C,N)` 必须由 manifest `params.transpose=true` 显式声明，适配器不按文件名或形状自猜转置；`transpose=true` 且两个非 batch 维相等视为歧义拒绝，属性数 <5、与 labels 行数不匹配或非 detect 元数据（task/output role/layout 不符）均结构化拒绝。
- **坐标**：按 manifest `preprocess` 的声明（含非 640 resize/letterbox、padValue 114、mean/std/scale）预处理，并依据实际预处理 `scale`/`pad` 反变换回原图像素坐标（0-based `[x0,y0,x1,y1)`，边界 clamp）。
- **真实模型证据（verified）**：`runtime/vision/model-evidence.json` 中 `yolov8n`（`detect.yolo_anchor_free@1`）已在 Windows x64 + `opencv-python-headless==5.0.0.93` CPU 上真实验收：官方 Ultralytics assets `v8.4.0/yolov8n.onnx`（AGPL-3.0，SHA-256 `b2bc52f40e8e1c532427d5bde3575a5d5b571b739fab2c6df443733ed1589cbd`），输入 `opencv_extra` `dog416.png`（SHA-256 `61db1624…d9caf`），labels 为 Ultralytics `coco.yaml` 80 类 COCO names（SHA-256 `4d4aaea7…85930`），预处理 640×640 letterbox pad114 + RGB/255，输出声明 `(1,84,8400)` 并 `transpose=true`；真实前向结果 count=4、counters `raw_candidates=8400/above_conf=30/after_nms=4`，Top-1 为 class 16 `dog`（0.829，`[71.24,160.58,167.67,390.46]`），后续 bicycle/truck/car；类别/顺序与独立 NumPy decode/NMS 参考一致，最大分数偏差 0.0、最大框偏差 0.01 px（舍入）在容差内。不宣称所有 YOLO 版本/布局（pose/seg/OBB 等不猜成框），未实测导出不标 verified。

### 3.4 已验收任务：`detect.yolo_end2end@1`（v1）

- **契约**：`task=object_detection`，输入角色 `image`，输出角色 `detections` 且 manifest 输出 layout 为 `3D`，最后一维固定为 6：`[x1,y1,x2,y2,score,class]`（输入模型坐标系的已选框）。适配器只做阈值 `score>=conf`、类别合法性（非负整数且当 manifest 有 labels 时 `< len(labels)`）、有限性/框顺序校验、按 score 降序排序和 `maxDetections` 限额，**不重复执行会改变结果的 NMS**，结果明确返回 `nmsApplied=false`；`conf` 缺省 .25、`maxDetections` 缺省 100，counters 为 `raw_candidates`/`above_conf`/`after_nms`（限额后的选中数）。
- **坐标**：按声明 preprocess 得到的 `scale`/`pad` 反变换到原图像素坐标并 clamp 到图像边界，返回 0-based `[x0,y0,x1,y1)`；越界坐标不丢弃而是夹紧。空行/全低于阈值合法返回空 `detections`；非 6 列、错误 rank/layout、NaN/Inf、畸形框、非法类别与非 detect 元数据均结构化拒绝。
- **真实模型证据（verified）**：`yolo26n`（`detect.yolo_end2end@1`）在 Windows x64 + `opencv-python-headless==5.0.0.93` CPU 上真实验收：官方 Ultralytics assets `v8.4.0/yolo26n.onnx`（AGPL-3.0，SHA-256 `2e947b787d9e787b93a16772a5f55b1d4d8c4d86f53146149c5d6a642442d6f7`），输入 `opencv_extra` `dog416.png`（SHA-256 `61db1624…d9caf`），labels COCO 80 类（SHA-256 `4d4aaea7…85930`），预处理 640×640 letterbox pad114 + RGB/255，输出 `(1,300,6)`；真实前向 `nmsApplied=false`、count=3、counters `raw_candidates=300/above_conf=3/after_nms=3`，检出 dog 0.939 `[70.56,161.77,168.91,389.88]`、bicycle 0.9309 `[65.51,96.02,307.45,301.46]`、truck 0.7964 `[251.8,54.53,376.08,124.36]`；类别/顺序与独立 NumPy 参考一致，最大分数偏差 0.0、最大框偏差 0.01 px（舍入）。适配器不宣称所有 YOLO/端到端导出格式，未实测导出保持未验证。

### 3.5 已验收任务：`detect.boxes_postprocessed@1`（v1）

- **明确合同**：`task=object_detection`，输入角色 `image`，输出角色必须包含 `boxes`（layout `3D`，shape `(1,N,4)`）、`scores`（layout `NC`，`(1,N)`）与 `classes`（layout `NC`，`(1,N)`，float 整数值或 int64），可选 `num_detections`（layout `1D`/`N`，shape `(1,)` 限制有效行数）。不是任意 detector 的兜底，也不复用 YuNet 专属头。
- **声明参数**：manifest 必须显式声明 `params.nmsPreApplied`（bool，必填；为 true 时只阈值/合法类别/排序/限额并记录 `nmsApplied=false, nmsSource="model"`，不再重复 NMS；为 false 时按 `iou` 做 class-aware NMS 并记录 `nmsApplied=true, nmsSource="adapter"`）与 `params.boxFormat`（必填：`xyxy_input` / `xyxy_normalized` / `yxyx_normalized`），可选 `classOffset`（int 0..1000，默认 0，从原始类别 ID 扣除；有 labels 时输出类别必须落在 `0..len(labels)-1`）。请求选项 `conf`（默认 .5）、`iou`（默认 .45）、`maxDetections`（1..1000，默认 100）。
- **预处理与坐标**：归一化坐标格式要求 stretch 预处理且不带 letterbox padding（否则 `vision_model_unconfigured`）；`xyxy_input` 使用实际预处理 `scale`/`pad` 反变换。坐标越界按图像边界 clamp（如 SSD 原生输出略超 [0,1] 时保留合法框）；畸形框、非有限值、越界分数/非法类别、`numDetections` 超范围及非 detect 元数据均结构化拒绝；零结果合法返回空 detections 与零计数。counters 为 `raw_candidates`/`above_conf`/`after_nms`。
- **执行器 dtype 说明**：默认 OpenCV CPU 基线仍为 FP32 计算，但允许后处理检测模型的 `int64` 类别 ID 输出张量（与 float32 boxes/scores 并存），不改计算 dtype；其它未声明输入/输出 dtype 继续拒绝。
- **真实模型证据（verified）**：`ssd-resnet34`（`detect.boxes_postprocessed@1`）在 Windows x64 + `opencv-python-headless==5.0.0.93` CPU 上真实验收：官方 ONNX Model Zoo `ssd/model/ssd-10.onnx`（Apache-2.0，SHA-256 `80013dd940efc1462c616143b461ef35885bcc1706e0670b66623293b4b52c59`），输入 `opencv_extra` `dog416.png`（SHA-256 `61db1624…d9caf`），labels 80 类 COCO（SHA-256 `4d4aaea7…85930`），预处理 1200×1200 stretch + RGB + ImageNet mean/std；输出 `bboxes` float32 `(1,200,4)`、`scores` float32 `(1,200)`、`labels` int64 `(1,200)`，`nmsPreApplied=true`、`boxFormat=yxyx_normalized`、`classOffset=1`；真实前向 `nmsApplied=false, nmsSource=model`、count=2、counters `raw_candidates=200/above_conf=2/after_nms=2`，检出 bicycle 0.7444 `[110.91,78.6,335.1,338.37]`、clock 0.5743 `[161.74,190.97,303.38,303.56]`；与独立 NumPy 参考完全一致（最大分数/框偏差均为 0.0）。

### 3.6 已验收任务：`semantic_segmentation.argmax@1`（v1）

- **契约**：`task=semantic_segmentation`，输入角色 `image`，主输出角色 `logits`（layout `NCHW` shape `(1,C,H,W)` 或 layout `NHWC` shape `(1,H,W,C)`，2≤C≤256；可选 `aux` 输出角色会被忽略但仍参与 runner shape/有限值校验）。`manifest params.backgroundClass` 默认 0；可选 `assets.labels`（每类一行，数量须等于 C）与 `assets.palette`（每类一行 `#rrggbb` 或 `r,g,b`，数量等于 C）；无 palette 时生成确定性调色板。
- **输出**：按声明用双线性插值把 logits 上采样到原图宽高后逐像素 argmax 得到 `uint8` 类别 mask；返回 `width/height/channels/backgroundClass/labelsAvailable/palette/classes/mask/maskEncoding="u8-class-index"/truncated=false`。`classes` 列出全部类别的 `class/label/isBackground/area/ratio/bbox`（0-based 半开 `[x0,y0,x1,y1]`，空类 bbox=null）；`mask` 仅为 `common.write_artifact` 写入 `<home>/vision/artifacts` 的完整原始 `.u8` 产物引用（path/mediaType/bytes/sha256/elements/dtype/shape/truncated=false），**不在 JSON 内联整图 mask 或原始 tensor**。
- **拒绝**：C 不在 2..256、非法 shape/layout、NaN/Inf、labels 或 palette 数量不匹配、颜色格式非法、`backgroundClass` 越界、错误 task/role 均结构化失败；产物路径只能落在允许目录并由 pipeline 校验不可逃逸。
- **真实模型证据（verified）**：`fcn-resnet50`（`semantic_segmentation.argmax@1`）在 Windows x64 + `opencv-python-headless==5.0.0.93` CPU 上验收：官方 ONNX Model Zoo `fcn-resnet50-12-int8.onnx`（MIT，SHA-256 `67fcba8ebd435c2fb6b297d2e7c084f3c3b9ae6bc7ae41453b748ae4ed8c0331`），输入 `opencv_extra` `dog416.png`（SHA-256 `61db1624…d9caf`），labels 21 类 VOC（SHA-256 `3cb45be7…8cba`），预处理 500×500 stretch + RGB + ImageNet mean/std，输出 `out`/`aux` 均 float32 `(1,21,500,500)`；真实前向得到 416×416 mask 产物（173,056 字节，SHA-256 `00e8c16a25b5eec6d19a654b186a876f1158c38631bb339f3bc2f7288edf4e01`），present classes 包括 background 138541、bicycle 20110、car 414、dog 13865、tvmonitor 126，bbox/面积齐全；与独立 NumPy/OpenCV 参考 mask 偏差 0 像素。

### 3.7 已验收任务：`face.yunet_landmarks@1`（v1，YuNet 专用）

- **固定契约**：`task=face_detection`，输入角色 `image`（NCHW float32，BGR 0..255，右/下零填充到 32 的倍数，不 resize），输出必须包含 strides 8/16/32 的 12 个 head 角色：`cls_8/16/32`（`(1,N,1)`）、`obj_8/16/32`（`(1,N,1)`）、`bbox_8/16/32`（`(1,N,4)`）、`kps_8/16/32`（`(1,N,10)`），layout 必须为 `3D`。它是 YuNet 专用人脸/关键点路径，**不复用** `detect.boxes_postprocessed@1`，也不宣称人脸识别、对齐或其它关键点架构。
- **解码与阈值**：按 stride 网格解码，`score = sqrt(clamp(cls,0,1) * clamp(obj,0,1))`；`score >= conf` 保留（`conf` 默认 .6），框 `cx=(col+dx)*stride, cy=(row+dy)*stride, w=exp(dw)*stride, h=exp(dh)*stride`，框输出 `[x,y,width,height]`（左上角 + 宽高），5 个关键点按 `(kps + col/row)*stride` 还原并映射回原图坐标；随后按 OpenCV `NMSBoxes` 做 classless NMS（`nms` 默认 .3，`topK` 默认 5000，范围 1..100000）。`x/y/width/height` 与关键点坐标均为原图像素坐标（origin top-left，x 向右，y 向下），结果显式给出 `coordinateSystem` 与 `landmarkOrder=[right_eye,left_eye,nose_tip,right_mouth_corner,left_mouth_corner]`；输出 `detections`/`count`/`threshold`/`nmsThreshold`/`topK`/`counters`（`raw_candidates`/`above_conf`/`after_nms`）。阈值后空结果合法返回空列表与零计数；缺失/畸形 head shape、NaN/Inf、错误 layout/task/role 结构化拒绝。
- **真实模型证据（verified）**：`yunet`（`face.yunet_landmarks@1`）在 Windows x64 + `opencv-python-headless==5.0.0.93` CPU 上验收：官方 OpenCV Zoo `face_detection_yunet_2023mar.onnx`（Apache-2.0，SHA-256 `8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4`），输入 `grace_hopper.png` 227×227（SHA-256 `f9f5173e165918db972a36b61f73d9548f43a9859ebbcc4b5603c887f5bb6e44`）；真实前向 `conf=0.6/nms=0.3/topK=5000` 得 count=1、counters `raw_candidates=1344/above_conf=9/after_nms=1`，检测框 `[79.01,40.17,78.17,90.56]`、confidence 0.9338、5 landmarks `[100.15,70.59] [135.07,70.07] [118.37,89.26] [104.17,104.35] [134.73,103.27]`；与 OpenCV 内置 `FaceDetectorYN` 参考差异仅舍入（maxConfidenceAbs 0.0、maxBoxPx 0.0042、maxLandmarkPx 0.0036）。

### 3.8 `vision_infer` 使用、统一 Envelope、结果示例与兼容矩阵

**调用方式**：`vision_infer({path?, model?, options?})` 经现有 host-local/read-only 入口（`blender_op(op="vision_infer")` 或 Gateway vision dispatch）调用，不取建模 lease、不写场景资源、不需要建模任务/预设，也不要求调用方接触 runner、manifest 解析器、adapter registry 或 loaded handle。`path` 是可选本地图片路径（存在才校验，拒 URL/通配符/脚本）；`model` 只传模型 id（拒路径/URL）；`options` 是 ≤32 键的扁平对象，值仅 bool / 有限 number / ≤256 字符且不含控制字符、URL 或路径分隔符的 string。未知字段、非法路径/模型 id/options 都在 host 侧确定性拒绝（`vision_input_invalid` / `vision_invalid_image` / `vision_model_unsupported`），DNN 门顺序（`dnn_disabled` → `dnn_config_switching` → `dnn_config_switch_failed` → `vision_custom_env_invalid` → `dnn_backend_unavailable` → `dnn_device_unavailable` → `dnn_no_model`）先于参数校验。旧 `vision_detect` 与 legacy `models.yml` 路径保持不变，两者并存。

**统一成功 Envelope**：`{ok:true, op:"vision_infer", configRevision, task, model:{id,version,format,adapter:{id,version}}, result, execution, verification:{level,scope}, warnings, receipt:{revision,elapsedMs,rawOutput,limits}}`。`execution` 固定六键 `{backend,engine,target,device,provider,dtype}`：OpenCV CPU 路径为 `{backend:"opencv",engine:"opencv.dnn",target:"cpu",device:"cpu",provider:null,dtype:"float32"}`，OpenCV 成功时 `provider` 必须为 `null`；ONNX Runtime 路径成功时 `provider` 必须是非空实际 provider 名称（`device=auto` 回退 CPU 时由实际执行回执说明）。Host 对 worker envelope 做封闭校验：缺失/多余字段、错误 execution provider 规则、畸形 model/receipt 都返回 `vision_worker_failed`（`stage=vision`），错误信封不携带 raw runner/handle/runtimeResolution 等内部对象。

**首批任务结果示例**（完整字段与真实数值见 §3.1–§3.7）：

- 分类 `classification.topk@1`：`result={topK,count,labelsAvailable,predictions:[{class,label,score}]}`，不返回原始 logits。
- 特征 `embedding.pooled_vector@1`：`result={mode:"inline",dimension,normalized,values,truncated:false}` 或 `mode:"artifact"` 时省略 `values` 仅返回 `.f32` `artifact` 元数据；维度 ≤4096 内联，>4096 写完整产物不截断。
- 检测 `detect.yolo_anchor_free@1` / `detect.yolo_end2end@1` / `detect.boxes_postprocessed@1`：`result={detections:[{class,label?,confidence,xyxy}],count,counters:{raw_candidates,above_conf,after_nms}}`；后两者还返回 `nmsApplied`（end2end 固定 false；boxes_postprocessed 取决于 `nmsPreApplied`）及 `nmsSource`。
- 语义分割 `semantic_segmentation.argmax@1`：`result={width,height,channels,backgroundClass,labelsAvailable,palette,classes:[{class,label,isBackground,area,ratio,bbox}],mask:{path,mediaType,bytes,sha256,elements,dtype,shape,truncated:false},maskEncoding:"u8-class-index",truncated:false}`，整图 mask 只作为 `.u8` 产物引用，不内联。
- 人脸 `face.yunet_landmarks@1`：`result={detections:[{box:[x,y,width,height],confidence,landmarks:[[x,y]×5]}],count,threshold,nmsThreshold,topK,coordinateSystem,landmarkOrder,counters}`，坐标均为原图像素（左上原点，x 向右、y 向下），不宣称人脸识别/对齐。

**兼容矩阵（`vision_infer`，固定 OpenCV 5.0.0.93 CPU 基线）**：

| task | adapter（v1） | 典型输出契约 | 已验证模型（真实前向+独立参考） | 状态/限制 |
| --- | --- | --- | --- | --- |
| `classification` | `classification.topk@1` | `logits` 单向量 | `mobilenet-v2` | verified；`topK` 1..50，labels 缺失/不够则 label=null |
| `embedding` | `embedding.pooled_vector@1` | `embedding` 池化向量 | `youtu-reid` | verified；≤4096 inline，>4096 artifact；不承诺跨模型可比/相似度阈值 |
| `object_detection` | `detect.yolo_anchor_free@1` | `detections` raw `4+C` head | `yolov8n` | verified；`transpose=true` 必须显式声明，不猜布局；pose/seg/OBB 不猜框 |
| `object_detection` | `detect.yolo_end2end@1` | `detections` `[x1,y1,x2,y2,score,class]` | `yolo26n` | verified；不重复 NMS（`nmsApplied=false`），只支持 6 列 end2end 导出 |
| `object_detection` | `detect.boxes_postprocessed@1` | `boxes`/`scores`/`classes`(+可选 `num_detections`) | `ssd-resnet34` | verified；必须声明 `nmsPreApplied`/`boxFormat`；允许 int64 类别输出，不允许 arbitrary detector 兜底 |
| `semantic_segmentation` | `semantic_segmentation.argmax@1` | `logits` NCHW/NHWC | `fcn-resnet50` | verified；2≤C≤256，mask 只写 artifact；palette/labels 可选且数量须匹配 |
| `face_detection` | `face.yunet_landmarks@1` | 12 个 strides 8/16/32 heads | `yunet` | verified；固定 YuNet 解码、BGR 0..255 pad-to-32、不 resize；不复用通用 detection |

**格式与执行环境边界**：本矩阵的 `verified` 只针对表中真实模型、固定 `opencv-python-headless==5.0.0.93`、Windows x64 CPU 及 manifest 声明（不代表任意同格式模型自动可用）。格式 loader 资格另见 §6：`onnx` 由 OpenCV DNN 与上述模型验收覆盖；`tflite`/`tensorflow` 仅有小型 loader 资格证据，v1 未注册对应任务 adapter，不能作为任务模型直接 `vision_infer`；`opencv-ir` 为 unsupported；Caffe/Darknet/Torch7 不在 v1 可用格式。ONNX Runtime 路径与 provider 规则已由宿主执行回执约束；除默认 OpenCV 基线外，5.14 兼容性证据记录了 `mobilenet-v2` 在 Windows x64 隔离 home/sharedRoot + 隔离 pinned venv（`temp/ispinned-ort-venv`，`opencv-python-headless==5.1.0.95`/`numpy==2.4.6`/`onnxruntime==1.30.0`）经宿主产品 `vision_infer`（Gateway host-local `createVisionDispatch` → 真实 manager → worker）、`onnxruntime` + `CPUExecutionProvider`、cv2 5.1.0.95 读图/预处理完成 `classification.topk@1`：统一成功信封 `ok=true`、`task=classification`、`execution={backend:onnxruntime,engine:onnxruntime,target:null,device:cpu,provider:CPUExecutionProvider,dtype:float32}`、`verification`/`receipt` 存在且有界，top-5 与 5.0.0.93 基线一致、独立参考 `maxAbs=5.199e-7` ≤ `1e-5`；2.9/2.10 再次修复（UTF-16LE 原生日志）后于 2026-12-25 在最终代码树重跑定向 ORT/worker Python 测试（隔离 pinned venv 106 passed；默认 `.venv` 同范围 100 passed + 2 个条件跳过）与同一宿主产品 `vision_infer`（时间戳 `2026-12-25T15:29:36.678Z`），结果与版本（Python 3.11.1、cv2 5.1.0/OpenCV 5.1.0.95、NumPy 2.4.6、ORT 1.30.0）不变并更新到 `model-evidence.json`。7.2 的 7 个默认 OpenCV 模型也都经宿主产品 `vision_infer` 入口验证。另，7.4 本轮在现有自备 `yolo26-gpu` venv（Windows x64 + RTX 3070 Laptop GPU）经同一宿主产品入口对 `mobilenet-v2` 做显式 `CUDAExecutionProvider`（options `{"device_id":0}`）+ CPU 独立参考重验（运行时段 `2026-12-25T15:28:53Z-15:29:00Z`，再次修复后最终代码树）：成功回执 `provider=CUDAExecutionProvider`、实测 `maxAbs=9.8769e-4` 且独立验证脚本实际应用阈值 `1e-3`；真实 ORT UTF-16LE stderr 经解码、去 ANSI、脱敏后写入 `vision-worker.log` 与 details 可读，无 NUL/逐字符空格/ANSI 噪音；不可用 provider 与非法 CUDA options（捕获原生 EP Error/Falling back 后）均返回结构化 `dnn_device_unavailable` 且无 CPU 前向，自备 venv 包清单前后不变，证据登记在 `model-evidence.json` 的第三条 `mobilenet-v2` verification（7.4 任务保持未勾待 dsh 复审）。该 7.4 证据仅覆盖该自备环境/模型/Windows x64，托管 CUDA 仍阻塞/未验证；CPU 5.14 证据仅覆盖 Windows x64 的该模型/adapter/ORT CPU 隔离环境，不代表 CUDA/DirectML/其它平台或默认 OpenCV DNN 后端已验证；`device=gpu` 在 opencv 后端明确失败不回退。

**设置页模型展示**：DNN 设置页的模型面板只展示后端报告的真实 task / adapter / format 与三态 `verified` / `unverified` / `unsupported`；快照未验证或候选不会显示为可用，也不会自动下载模型/权重。旧 YOLOv5 预设继续标明来源 `ultralytics/yolov5 v7.0`、许可 GPL-3.0，下载前需人工确认。

**限制与 Agent 边界**：图片解码上限 64 MP；单次 forward 原始输出预算 16,777,216 元素/67,108,864 字节；manifest 大小/引用文件数/候选数上限见 §1；所有模型文件与资产必须由用户手动放置，**Agent 没有安装、删除、下载或更新模型的入口**，也不暴露任意脚本/module/URL 执行；`vision_infer` 失败不伪造成功结果，`verification=unverified` 是默认级别，只有 `model-evidence.json` 中带真实环境/参考容差记录的模型才标 `verified`；不返回原始大张量，只返回有界摘要或 artifact 引用。

### 4. 受控 adapter 扩展

新增任务只需增加仓库内受控代码模块、注册项、fixture/契约测试与文档，不修改 `model.json` 协议、托管安装器或 `vision_infer` 传输形状：

1. 在 `runtime/vision/worker/model_adapters/` 新增 adapter 模块，声明 `AdapterSpec`：稳定 `id`、`version`、`task`、接受的 `input_roles`/`output_roles`、`manifest_params` 与 `request_options` 的 `ParamSpec` schema、`preprocess(descriptor, request)` 与 `decode(descriptor, outputs, context, options)`。
2. 在注册表中通过代码常量注册；manifest 只能引用 `adapter.id`/`adapter.version`，不能指定模块路径或动态 import。
3. 未知 adapter id/version、task 不匹配或输入/输出角色不接受 → `vision_model_unsupported`，不加载模型、不回退到检测或其他任务。
4. manifest 的 `params` 未知或越界 → `vision_model_unconfigured`；请求覆盖选项未知或越界 → `vision_input_invalid`。两者都在调用具体实现前拒绝。
5. 新任务未经过真实模型前向与参考容差证据前只标 `unverified`，不得写入支持矩阵的 `verified`。

### 5. 错误码

| 错误码 | 触发 |
| --- | --- |
| `dnn_no_model` | DNN 已启用但共享目录完全没有 manifest、legacy 条目或候选模型文件 |
| `vision_model_missing` | 请求 id 语法合法但不存在同 id 声明或同名候选文件 |
| `vision_model_unconfigured` | manifest schema/字段/路径/重复 id/参数/大小或候选数问题，或缺少/非法 labels 等引用文件 |
| `vision_model_unsupported` | adapter id/version 未注册或 task/role 不匹配、格式/loader/后端不支持、实际 shape/dtype 不兼容 |
| `vision_input_invalid` | 请求图片/参数/选项非法或超出 adapter 请求上限 |
| `vision_output_too_large` | 单次 forward 选定原始输出超 16,777,216 元素或 67,108,864 原始字节 |

### 6. 格式证据（固定 OpenCV 5.0.0.93）

以下为 loader 资格证据（`task=loader_qualification`，不代表某个任务 adapter 的支持声明）；机器可读记录在 `runtime/vision/model-evidence.json`，真实小型资产只保存在被 gitignore 的 `temp/test-artifacts/vision-formats/`，不入仓库。

| 格式 | 固定 wheel 与 loader | 公开小型资产与算子 | 真实前向结果 | 状态 |
| --- | --- | --- | --- | --- |
| `tflite` | `opencv-python-headless==5.0.0.93`，`readNetFromTFLite` | `opencv_extra` `fully_connected.tflite`（956 B，SHA-256 `1471a7…b264`），Dense(FULLY_CONNECTED)/ReLU/Softmax，输入名 `inputs` `(1,2)` float32，输出名 `Identity` `(1,3)` | 与 `fully_connected_out_Identity.npy` 参考输出 `maxAbs=0.0`（容差 `1e-5`），Windows x64 CPU | `verified`（仅该 wheel/loader/模型） |
| `tensorflow` | `opencv-python-headless==5.0.0.93`，`readNetFromTensorflow` | `opencv_extra` `square_net.pb`（73 B，SHA-256 `f0f16d…0635`），`Square` 算子，输入名 `input` `(2,3)` float32，输出名 `Square` `(2,3)` | 与 `square_out.npy` 参考输出 `maxAbs=0.0`（容差 `1e-5`），Windows x64 CPU | `verified`（仅该 wheel/loader/模型） |
| `opencv-ir` | 5.0.0.93 pip wheel 虽有 `readNetFromModelOptimizer` 符号，但构建配置不含 OpenVINO/Inference Engine 后端，能力探测不报告该 loader | 未执行真实前向，也不以符号存在代替模型证据 | 显式失败：`vision_model_unsupported`，`availableFormats` 仅 `onnx`/`tflite`/`tensorflow` | `unsupported`/candidate（未实测，不列可用） |

Caffe、Darknet、Torch7 不在 v1 可用列表；不记录未测性能数字。`onnx` 由独立 ONNX Runtime 证据与真实模型验收覆盖。

## English

### 1. Layout and discovery

A model is a self-contained directory under `<shared root>/vision/models/` containing the exact filename `model.json` plus the regular files it references. Discovery only walks for `model.json`; undeclared model files are at most hints and never executable. All referenced paths resolve relative to the manifest directory and must stay inside the shared models root; absolute paths, `..`, URLs, backslashes, NUL/control characters, symlinks and non-regular files are rejected.

v1 hard limits: each `model.json` ≤ **262,144 bytes**; at most **32** referenced regular files per model; each referenced file ≤ **4,294,967,296 bytes**; total referenced bytes per model ≤ **8,589,934,592**; at most **256** `model.json` candidates under the shared root. Any violation returns `vision_model_unconfigured` with `actual`/`limit`, never silent truncation. Duplicate model ids are a global conflict.

### 2. `model.json` v1 fields

`schemaVersion` must be integer `1`. Unknown fields, missing required fields and type/range errors are `vision_model_unconfigured`. Forbidden executable/remote fields (`script`, `module`, `entrypoint`, `code`, `python`, `command`, `url`) and URL strings are rejected anywhere in the manifest.

| Field | Required | Meaning |
| --- | --- | --- |
| `schemaVersion` | yes | integer `1` |
| `id` | yes | stable model id matching `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$` |
| `version` | yes | human-readable version text (≤128) |
| `format` | yes | lower-case format name such as `onnx`, `tflite`, `tensorflow`, `opencv-ir`; executability depends on loader capabilities |
| `files` | yes | role-to-relative-path map; must include the `model` role; combined with `assets` ≤32 referenced files |
| `task` | yes | task name such as `classification`, `embedding`, `object_detection` |
| `adapter` | yes | `{ "id": string, "version": int>=1 }` referencing a registered adapter; the parser is not the registry |
| `io` | yes | `inputs`/`outputs`, 1–16 entries each, strict keys `name`, `dtype`, `layout`, `shape`, `role` |
| `preprocess` | no | `resize` (`width`/`height` 1–8192, `mode`: `stretch`/`letterbox`, optional `padValue`/`stride`), `color` (`rgb`/`bgr`/`gray`/`none`), `mean`/`std` (3 finite numbers), `scale`, `layout`, `dtype`, `input` |
| `params` | no | flat scalar map, ≤32 keys (bool, finite number, ≤256 string); key regex `^[A-Za-z_][A-Za-z0-9_.-]{0,63}$` |
| `assets` | no | role-to-relative-path map such as `labels`, `palette`, `reference`; labels must be non-empty UTF-8 text without blank lines |
| `requires` | no | allowed keys `engine`, `backend`, `target`, `platforms`, `dtype`/`dtypes`, `opencv`, `onnxruntime`, `loaders`; pre-selection checks only, never verification evidence |

`io.dtype` ∈ {`float32`, `float16`, `int8`, `uint8`, `int32`, `int64`, `bool`}; `io.layout` ∈ {`N`, `NC`, `NH`, `HW`, `CHW`, `HWC`, `NCHW`, `NHWC`, `1D`, `2D`, `3D`, `4D`}; each `shape` dimension is a positive integer or a bounded `{ "min", "max" }` range (≤8 dims). `requires` is not evidence that a combination is verified.

### 3. Validated examples

Pure-JSON examples live in `tests/fixtures/vision-models/manifest-examples/` (`classification.json`, `embedding.json`). They validate the manifest schema only; adapter availability and verified model support still require registered adapters and real model evidence.

### 3.1 First verified task: `classification.topk@1` (v1)

- **Contract**: `task=classification`, input role `image`, output role `logits`; the declared single-vector layouts `NC` (`(1,C)`), `N`/`1D` (`(C,)`) and `2D` (`(1,C)`) are accepted. Logits use a float64 numerically stable softmax (subtract max, exponentiate, normalize), then descending score order with ascending class id tie-break; result shape is `{topK, count, labelsAvailable, predictions:[{class, label, score}]}` with no raw logits or detection boxes.
- **Labels and unknown classes**: optional `assets.labels` maps line numbers to class ids; without labels `labelsAvailable=false` and labels are null; when the file has fewer lines than classes, that class gets `label=null` without guessing or falling back to another file. Unreadable/empty/blank-line labels fail as `vision_model_unconfigured`.
- **Parameter bounds**: request `options.topK` accepts integers 1..50 and defaults to manifest `params.topK` (5 when absent); a manifest may declare tighter `params.topK` and `params.topKMax` (each 1..50, defaults 5/50) but must satisfy `1 <= topK <= topKMax <= 50`. Unknown/out-of-range manifest params or default > max → `vision_model_unconfigured`; unknown/non-integer/over-`topKMax` requests → `vision_input_invalid`; neither is silently clamped.
- **Image preprocessing**: declarative manifest `preprocess` only (`stretch`/`letterbox`, RGB/BGR/gray, mean/std, optional `scale` defaulting to 1/255, layouts NCHW/NHWC/CHW/HWC, float32); no arbitrary formulas.
- **Real model evidence (verified)**: the `mobilenet-v2` (`classification.topk@1`) record in `runtime/vision/model-evidence.json` was verified on Windows x64 + `opencv-python-headless==5.0.0.93` CPU: official OpenCV Zoo `image_classification_mobilenetv2_2022apr.onnx` (Apache-2.0, SHA-256 `c0c3f76d93fa3fd6580652a45618618a220fced18babf65774ed169de0432ad5`, downloaded via LFS media), labels from `labelsimagenet1k.h` (SHA-256 `1352312a…69148`, converted to labels.txt), input `opencv_extra` `grace_hopper_227.png` (SHA-256 `f9f5173e…b6e44`), preprocessing 224×224 stretch + ImageNet mean/std; top-5 scores matched an independent NumPy softmax/top-k reference with `maxAbs=0.0` (tolerance `1e-6`), Top-1 class 834 `suit, suit of clothes` (0.22063652047072724), Top-5 834/457/652/667/451; OpenCV 4.10.0 cross-check top-5 `maxAbs=2.76e-6`. Real assets stay only under gitignored `temp/test-artifacts/vision-classification/`; the evidence does not claim all ONNX classifiers work and every model still needs its manifest and evidence.

### 3.2 Verified task: `embedding.pooled_vector@1` (v1)

- **Contract**: `task=embedding`, input role `image`, output role `embedding`; accepts `NC`, `N`/`1D`, `2D` and `NCHW`/`NHWC` pooled vectors with batch=1 and all spatial dims 1 (other shapes fail as `vision_model_unsupported`). Validates float32, non-empty, finite values against manifest dimension bounds; never returns detection boxes.
- **L2 normalization**: manifest `params.normalizeL2` (bool, default false) and optional request `options.normalizeL2` override; normalized vectors have L2 norm 1, while zero/non-finite vectors fail explicitly as `vision_worker_failed`.
- **Inline vs artifact**: dimensions ≤ **4096** use `mode="inline"` with complete `values`, `dimension`, `normalized`, `truncated=false`; dimensions >4096 within the raw output budget use `mode="artifact"`, omit `values`, write one complete little-endian float32 `.f32` artifact under `<home>/vision/artifacts/`, and return `artifact` metadata (`path`, `mediaType`, `bytes`, `sha256`, `elements`, `dtype`, `shape`, `truncated=false`) with no truncation or partial vector. The raw output budget is computed by actual dtype: exactly **16,777,216 elements / 67,108,864 bytes** succeeds; one over either returns `vision_output_too_large` with no partial artifact (unit tests cover the 4096/4097 threshold and 16,777,216 exact vs +1 rejection).
- **Real model evidence (verified)**: the `youtu-reid` (`embedding.pooled_vector@1`) record in `runtime/vision/model-evidence.json` was verified on Windows x64 + `opencv-python-headless==5.0.0.93` CPU: official OpenCV Zoo `person_reid_youtu_2021nov.onnx` (Apache-2.0, SHA-256 `0579683334d4b9440221606dcb461656dd0dc64143b18f48faedaced9b4f580d`, downloaded via LFS media), input `opencv_extra` `grace_hopper_227.png` (SHA-256 `f9f5173e…b6e44`), preprocessing 128×256 stretch + ImageNet mean/std, declared `NCHW` `(1,768,1,1)` output; real forward produced a 768-dimensional inline vector matching the independent reference with `maxAbs=0.0` (SHA-256 `3bcc0b31…ebbf0`), and the L2-normalized vector has norm 1.0 with independent NumPy L2 reference `maxAbs=7.45e-9` (SHA-256 `23ad9baa…ad894`); `mode=inline`, `truncated=false`. Artifact-mode metadata/hash and budget boundaries are covered by `test_vision_adapter_embedding.py` with >4096 vectors; cross-model embedding comparability or similarity thresholds are not promised, and unverified models stay unverified.

### 3.3 Verified task: `detect.yolo_anchor_free@1` (v1)

- **Contract**: `task=object_detection`, input role `image`, output role `detections` with manifest layout `3D`; the raw head has no objectness (`4+C` attributes), uses max class score as confidence, threshold filtering, class-aware NMS, at most `maxDetections` entries, counters `raw_candidates`/`above_conf`/`after_nms`, and result `detections` (`class,label,confidence,xyxy`) / `count` / `counters`.
- **Explicit layout**: default interpretation is `(1,N,4+C)`; attribute-first `(1,4+C,N)` must be declared with manifest `params.transpose=true` and is never guessed from the filename or shape. Equal non-batch dimensions with `transpose=true` are rejected as ambiguous; attributes <5, labels count mismatch and non-detection metadata (wrong task/output role/layout) fail structurally.
- **Coordinates**: preprocessing follows the declarative manifest `preprocess` (including non-640 resize/letterbox, padValue 114, mean/std/scale), and map-back uses the actual preprocess `scale`/`pad` to original image pixel coordinates (0-based `[x0,y0,x1,y1)`, clamped to bounds).
- **Real model evidence (verified)**: the `yolov8n` (`detect.yolo_anchor_free@1`) record in `runtime/vision/model-evidence.json` was verified on Windows x64 + `opencv-python-headless==5.0.0.93` CPU: official Ultralytics assets `v8.4.0/yolov8n.onnx` (AGPL-3.0, SHA-256 `b2bc52f40e8e1c532427d5bde3575a5d5b571b739fab2c6df443733ed1589cbd`), input `opencv_extra` `dog416.png` (SHA-256 `61db1624…d9caf`), labels from Ultralytics `coco.yaml` 80 COCO names (SHA-256 `4d4aaea7…85930`), preprocessing 640×640 letterbox pad114 + RGB/255, declared output `(1,84,8400)` with `transpose=true`; real forward gave count=4, counters `raw_candidates=8400/above_conf=30/after_nms=4`, Top-1 class 16 `dog` (0.829, `[71.24,160.58,167.67,390.46]`), followed by bicycle/truck/car; labels/classes/order match the independent NumPy decode/NMS reference with max confidence deviation 0.0 and max box deviation 0.01 px (rounding) within tolerance. No claim is made for all YOLO variants/layouts (pose/seg/OBB are not guessed as boxes), and untested exports stay unverified.

### 3.4 Verified task: `detect.yolo_end2end@1` (v1)

- **Contract**: `task=object_detection`, input role `image`, output role `detections` with manifest layout `3D` and last dimension fixed to 6: `[x1,y1,x2,y2,score,class]` (already-boxed detections in model input coordinates). The adapter only applies threshold `score>=conf`, class validity (non-negative integer, `< len(labels)` when manifest labels exist), finiteness/box-order validation, descending score sort and `maxDetections` cap, and **does not repeat NMS that would change results**; the result explicitly reports `nmsApplied=false`. `conf` defaults to .25, `maxDetections` to 100; counters are `raw_candidates`/`above_conf`/`after_nms` (selected after cap).
- **Coordinates**: map back with the declared preprocess `scale`/`pad` to original image pixels and clamp to image bounds, returning 0-based `[x0,y0,x1,y1)`. Out-of-bounds coordinates are clamped, not dropped. Empty rows / all below threshold legally return empty `detections`; wrong column count, rank/layout, NaN/Inf, malformed boxes, illegal classes and non-detection metadata fail structurally.
- **Real model evidence (verified)**: `yolo26n` (`detect.yolo_end2end@1`) was verified on Windows x64 + `opencv-python-headless==5.0.0.93` CPU: official Ultralytics assets `v8.4.0/yolo26n.onnx` (AGPL-3.0, SHA-256 `2e947b787d9e787b93a16772a5f55b1d4d8c4d86f53146149c5d6a642442d6f7`), input `opencv_extra` `dog416.png` (SHA-256 `61db1624…d9caf`), COCO 80 labels (SHA-256 `4d4aaea7…85930`), preprocessing 640×640 letterbox pad114 + RGB/255, output `(1,300,6)`; real forward gave `nmsApplied=false`, count=3, counters `raw_candidates=300/above_conf=3/after_nms=3`, detections dog 0.939 `[70.56,161.77,168.91,389.88]`, bicycle 0.9309 `[65.51,96.02,307.45,301.46]`, truck 0.7964 `[251.8,54.53,376.08,124.36]`; labels/classes/order match the independent NumPy reference with max confidence deviation 0.0 and max box deviation 0.01 px (rounding). The adapter does not claim all YOLO/end-to-end export layouts; untested exports stay unverified.

### 3.5 Verified task: `detect.boxes_postprocessed@1` (v1)

- **Explicit contract**: `task=object_detection`, input role `image`, output roles must include `boxes` (layout `3D`, shape `(1,N,4)`), `scores` (layout `NC`, `(1,N)`) and `classes` (layout `NC`, `(1,N)`, integral float values or int64), with optional `num_detections` (layout `1D`/`N`, shape `(1,)` limiting valid rows). It is not a generic fallback for arbitrary detectors and does not reuse YuNet's face-specific head.
- **Declared parameters**: manifest must explicitly declare `params.nmsPreApplied` (bool, required; true means threshold/valid-class/sort/cap only with `nmsApplied=false, nmsSource="model"` and no repeated NMS; false runs class-aware NMS with `iou` and reports `nmsApplied=true, nmsSource="adapter"`) and `params.boxFormat` (required: `xyxy_input` / `xyxy_normalized` / `yxyx_normalized`), optional `classOffset` (int 0..1000, default 0, subtracted from raw class IDs; with labels output classes must be in `0..len(labels)-1`). Request options `conf` (default .5), `iou` (default .45), `maxDetections` (1..1000, default 100).
- **Preprocess and coordinates**: normalized coordinate formats require stretch preprocessing without letterbox padding (otherwise `vision_model_unconfigured`); `xyxy_input` maps back with the actual preprocess `scale`/`pad`. Out-of-bounds coordinates are clamped to image bounds (e.g. SSD native boxes slightly outside [0,1] remain valid); malformed boxes, non-finite values, out-of-range scores/classes, out-of-range `numDetections` and non-detection metadata fail structurally; zero results return empty detections with zero counters. Counters are `raw_candidates`/`above_conf`/`after_nms`.
- **Runner dtype note**: the default OpenCV CPU baseline remains FP32 compute but permits `int64` class-ID output tensors for postprocessed detectors alongside float32 boxes/scores; compute dtype is unchanged and other undeclared input/output dtypes stay rejected.
- **Real model evidence (verified)**: `ssd-resnet34` (`detect.boxes_postprocessed@1`) was verified on Windows x64 + `opencv-python-headless==5.0.0.93` CPU: official ONNX Model Zoo `ssd/model/ssd-10.onnx` (Apache-2.0, SHA-256 `80013dd940efc1462c616143b461ef35885bcc1706e0670b66623293b4b52c59`), input `opencv_extra` `dog416.png` (SHA-256 `61db1624…d9caf`), 80 COCO labels (SHA-256 `4d4aaea7…85930`), preprocessing 1200×1200 stretch + RGB + ImageNet mean/std; outputs `bboxes` float32 `(1,200,4)`, `scores` float32 `(1,200)`, `labels` int64 `(1,200)`, `nmsPreApplied=true`, `boxFormat=yxyx_normalized`, `classOffset=1`; real forward gave `nmsApplied=false, nmsSource=model`, count=2, counters `raw_candidates=200/above_conf=2/after_nms=2`, detections bicycle 0.7444 `[110.91,78.6,335.1,338.37]` and clock 0.5743 `[161.74,190.97,303.38,303.56]`; matches the independent NumPy reference exactly (max confidence/box deviation 0.0).

### 3.6 Verified task: `semantic_segmentation.argmax@1` (v1)

- **Contract**: `task=semantic_segmentation`, input role `image`, primary output role `logits` (layout `NCHW` shape `(1,C,H,W)` or layout `NHWC` shape `(1,H,W,C)`, 2≤C≤256; optional `aux` output role is ignored but still shape/finiteness checked by the runner). `manifest params.backgroundClass` defaults to 0; optional `assets.labels` (one class per line, count must equal C) and `assets.palette` (`#rrggbb` or `r,g,b` one per line, count equal C); without palette a deterministic palette is generated.
- **Result**: logits are bilinearly upsampled to original image size then per-pixel argmax gives a `uint8` class mask; result returns `width/height/channels/backgroundClass/labelsAvailable/palette/classes/mask/maskEncoding="u8-class-index"/truncated=false`. `classes` lists every class with `class/label/isBackground/area/ratio/bbox` (0-based half-open `[x0,y0,x1,y1]`, empty class bbox=null); `mask` is only the complete raw `.u8` artifact reference written by `common.write_artifact` under `<home>/vision/artifacts` (path/mediaType/bytes/sha256/elements/dtype/shape/truncated=false), with **no inline full mask or raw tensor in JSON**.
- **Rejections**: C outside 2..256, invalid shape/layout, NaN/Inf, labels/palette count mismatch, malformed colors, out-of-range `backgroundClass`, wrong task/role fail structurally; artifact paths are confined to the allowed directory and checked by the pipeline.
- **Real model evidence (verified)**: `fcn-resnet50` (`semantic_segmentation.argmax@1`) was verified on Windows x64 + `opencv-python-headless==5.0.0.93` CPU: official ONNX Model Zoo `fcn-resnet50-12-int8.onnx` (MIT, SHA-256 `67fcba8ebd435c2fb6b297d2e7c084f3c3b9ae6bc7ae41453b748ae4ed8c0331`), input `opencv_extra` `dog416.png` (SHA-256 `61db1624…d9caf`), 21 VOC labels (SHA-256 `3cb45be7…8cba`), preprocessing 500×500 stretch + RGB + ImageNet mean/std, outputs `out`/`aux` float32 `(1,21,500,500)`; real forward produced a 416×416 mask artifact (173,056 bytes, SHA-256 `00e8c16a25b5eec6d19a654b186a876f1158c38631bb339f3bc2f7288edf4e01`), present classes include background 138541, bicycle 20110, car 414, dog 13865, tvmonitor 126 with full area/bbox summaries; mask mismatch vs independent NumPy/OpenCV reference is 0 pixels.

### 3.7 Verified task: `face.yunet_landmarks@1` (v1, YuNet-specific)

- **Fixed contract**: `task=face_detection`, input role `image` (NCHW float32, BGR 0..255, zero-padded right/bottom to a multiple of 32, no resize), outputs must contain all 12 stride-8/16/32 head roles: `cls_8/16/32` (`(1,N,1)`), `obj_8/16/32` (`(1,N,1)`), `bbox_8/16/32` (`(1,N,4)`), `kps_8/16/32` (`(1,N,10)`), all with layout `3D`. It is the YuNet-specific face/landmark path, **does not reuse** `detect.boxes_postprocessed@1`, and makes no face recognition, alignment or other-keypoint-architecture claim.
- **Decoding and threshold**: grid decoding per stride with `score = sqrt(clamp(cls,0,1) * clamp(obj,0,1))`; `score >= conf` is kept (`conf` default .6), box `cx=(col+dx)*stride, cy=(row+dy)*stride, w=exp(dw)*stride, h=exp(dh)*stride`, output box `[x,y,width,height]` (top-left + size), 5 landmarks restored by `(kps + col/row)*stride` and mapped back to original image coordinates; classless NMS via OpenCV `NMSBoxes` (`nms` default .3, `topK` default 5000, range 1..100000). Box and landmark coordinates are original image pixels (origin top-left, x right, y down); result reports `coordinateSystem` and `landmarkOrder=[right_eye,left_eye,nose_tip,right_mouth_corner,left_mouth_corner]`, plus `detections`/`count`/`threshold`/`nmsThreshold`/`topK`/`counters` (`raw_candidates`/`above_conf`/`after_nms`). Empty results after threshold are legal with empty list and zero counters; missing/malformed head shapes, NaN/Inf and wrong layout/task/role fail structurally.
- **Real model evidence (verified)**: `yunet` (`face.yunet_landmarks@1`) was verified on Windows x64 + `opencv-python-headless==5.0.0.93` CPU: official OpenCV Zoo `face_detection_yunet_2023mar.onnx` (Apache-2.0, SHA-256 `8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4`), input `grace_hopper.png` 227×227 (SHA-256 `f9f5173e165918db972a36b61f73d9548f43a9859ebbcc4b5603c887f5bb6e44`); real forward with `conf=0.6/nms=0.3/topK=5000` gave count=1, counters `raw_candidates=1344/above_conf=9/after_nms=1`, box `[79.01,40.17,78.17,90.56]`, confidence 0.9338, 5 landmarks `[100.15,70.59] [135.07,70.07] [118.37,89.26] [104.17,104.35] [134.73,103.27]`; deviations vs OpenCV built-in `FaceDetectorYN` reference are rounding-only (maxConfidenceAbs 0.0, maxBoxPx 0.0042, maxLandmarkPx 0.0036).

### 3.8 `vision_infer` usage, unified envelope, result examples and compatibility matrix

**Calling**: `vision_infer({path?, model?, options?})` uses the existing host-local/read-only entry (`blender_op(op="vision_infer")` or Gateway vision dispatch), takes no modeling lease, writes no scene resources, needs no modeling task/preset, and never requires callers to handle runners, manifest parsers, adapter registries or loaded handles. `path` is an optional local image path (validated only when present; URLs/globs/scripts rejected); `model` is a model id only (paths/URLs rejected); `options` is a flat object of ≤32 keys whose values are bool, finite number, or ≤256-character string without control characters, URL schemes or path separators. Unknown fields and invalid path/model id/options fail deterministically on the host (`vision_input_invalid` / `vision_invalid_image` / `vision_model_unsupported`), and the DNN gate order (`dnn_disabled` → `dnn_config_switching` → `dnn_config_switch_failed` → `vision_custom_env_invalid` → `dnn_backend_unavailable` → `dnn_device_unavailable` → `dnn_no_model`) runs before argument validation. Legacy `vision_detect` and `models.yml` remain unchanged and coexist.

**Unified success envelope**: `{ok:true, op:"vision_infer", configRevision, task, model:{id,version,format,adapter:{id,version}}, result, execution, verification:{level,scope}, warnings, receipt:{revision,elapsedMs,rawOutput,limits}}`. `execution` always has six keys `{backend,engine,target,device,provider,dtype}`: the OpenCV CPU path is `{backend:"opencv",engine:"opencv.dnn",target:"cpu",device:"cpu",provider:null,dtype:"float32"}`, and `provider` must be `null` for successful OpenCV execution; the ONNX Runtime path must report a non-empty actual provider name on success (`device=auto` CPU fallback is explained by the actual execution receipt). The host performs closed validation of the worker envelope: missing/extra fields, wrong execution-provider rules and malformed model/receipt fail as `vision_worker_failed` (`stage=vision`), and error envelopes never carry raw runner/handle/runtimeResolution objects.

**First-batch task result examples** (full fields and real values in §3.1–§3.7):

- Classification `classification.topk@1`: `result={topK,count,labelsAvailable,predictions:[{class,label,score}]}` with no raw logits.
- Embedding `embedding.pooled_vector@1`: `result={mode:"inline",dimension,normalized,values,truncated:false}`, or `mode:"artifact"` omitting `values` and returning `.f32` artifact metadata; ≤4096 is inline, >4096 writes a complete artifact without truncation.
- Detection `detect.yolo_anchor_free@1` / `detect.yolo_end2end@1` / `detect.boxes_postprocessed@1`: `result={detections:[{class,label?,confidence,xyxy}],count,counters:{raw_candidates,above_conf,after_nms}}`; the latter two also return `nmsApplied` (always false for end2end; depends on `nmsPreApplied` for boxes_postprocessed) and `nmsSource`.
- Semantic segmentation `semantic_segmentation.argmax@1`: `result={width,height,channels,backgroundClass,labelsAvailable,palette,classes:[{class,label,isBackground,area,ratio,bbox}],mask:{path,mediaType,bytes,sha256,elements,dtype,shape,truncated:false},maskEncoding:"u8-class-index",truncated:false}`; the full mask is only an `.u8` artifact reference, never inlined.
- Face `face.yunet_landmarks@1`: `result={detections:[{box:[x,y,width,height],confidence,landmarks:[[x,y]×5]}],count,threshold,nmsThreshold,topK,coordinateSystem,landmarkOrder,counters}` with original-image pixel coordinates (top-left origin, x right, y down); no face recognition/alignment claim.

**Compatibility matrix (`vision_infer`, pinned OpenCV 5.0.0.93 CPU baseline)**:

| task | adapter (v1) | typical output contract | verified model (real forward + independent reference) | status/limits |
| --- | --- | --- | --- | --- |
| `classification` | `classification.topk@1` | single `logits` vector | `mobilenet-v2` | verified; `topK` 1..50, missing/short labels yield label=null |
| `embedding` | `embedding.pooled_vector@1` | pooled `embedding` vector | `youtu-reid` | verified; ≤4096 inline, >4096 artifact; no cross-model comparability or similarity threshold promised |
| `object_detection` | `detect.yolo_anchor_free@1` | `detections` raw `4+C` head | `yolov8n` | verified; `transpose=true` must be explicit, layouts never guessed; pose/seg/OBB not guessed as boxes |
| `object_detection` | `detect.yolo_end2end@1` | `detections` `[x1,y1,x2,y2,score,class]` | `yolo26n` | verified; no repeated NMS (`nmsApplied=false`), only 6-column end2end exports |
| `object_detection` | `detect.boxes_postprocessed@1` | `boxes`/`scores`/`classes` (+ optional `num_detections`) | `ssd-resnet34` | verified; must declare `nmsPreApplied`/`boxFormat`; int64 class output allowed, no arbitrary-detector fallback |
| `semantic_segmentation` | `semantic_segmentation.argmax@1` | `logits` NCHW/NHWC | `fcn-resnet50` | verified; 2≤C≤256, mask artifact only; optional labels/palette counts must match |
| `face_detection` | `face.yunet_landmarks@1` | 12 stride 8/16/32 heads | `yunet` | verified; fixed YuNet decoding, BGR 0..255 pad-to-32, no resize; does not reuse generic detection |

**Format and execution-environment limits**: `verified` above applies only to the listed model, pinned `opencv-python-headless==5.0.0.93`, Windows x64 CPU and the declared manifest (not to every model of a format). Loader qualification is separate (§6): `onnx` is covered by OpenCV DNN and the model acceptances above; `tflite`/`tensorflow` have only small loader-qualification evidence and no task adapter registered in v1, so they are not executable task models for `vision_infer`; `opencv-ir` is unsupported; Caffe/Darknet/Torch7 are not v1-available formats. The ONNX Runtime path and provider rules are enforced by host receipt validation; beyond the default OpenCV baseline, the 5.14 compatibility evidence records `mobilenet-v2` in a Windows x64 isolated home/sharedRoot + isolated pinned venv (`temp/ispinned-ort-venv`, `opencv-python-headless==5.1.0.95`/`numpy==2.4.6`/`onnxruntime==1.30.0`) running the host product `vision_infer` (Gateway host-local `createVisionDispatch` -> real manager -> worker) `classification.topk@1` through `onnxruntime` + `CPUExecutionProvider` with cv2 5.1.0.95 image reading/preprocessing: unified success envelope `ok=true`, `task=classification`, `execution={backend:onnxruntime,engine:onnxruntime,target:null,device:cpu,provider:CPUExecutionProvider,dtype:float32}`, bounded `verification`/`receipt`, top-5 matching the 5.0.0.93 baseline and the independent reference `maxAbs=5.199e-7` ≤ `1e-5`. After the second 2.9/2.10 fix (UTF-16LE native logging), the final code tree was revalidated on 2026-12-25 with targeted ORT/worker Python tests (106 passed in the isolated pinned venv; default `.venv` same scope 100 passed + 2 environment-skipped) and the same host product `vision_infer` (timestamp `2026-12-25T15:29:36.678Z`), with unchanged results and versions (Python 3.11.1, cv2 5.1.0/OpenCV 5.1.0.95, NumPy 2.4.6, ORT 1.30.0), and `model-evidence.json` was updated. All seven 7.2 default OpenCV models were also verified through the host product `vision_infer` entry. In addition, 7.4 revalidated `mobilenet-v2` in the final code tree this round through the same host product entry in the existing self-provided `yolo26-gpu` venv (Windows x64 + RTX 3070 Laptop GPU) with explicit `CUDAExecutionProvider` (options `{"device_id":0}`) against an independent CPU reference (window `2026-12-25T15:28:53Z-15:29:00Z`): the success receipt reports `provider=CUDAExecutionProvider` with measured `maxAbs=9.8769e-4`, and the independent verification harness actually applies `1e-3`; the real ORT UTF-16LE stderr is decoded/ANSI-stripped/redacted into a readable `vision-worker.log` and details with no NUL, per-character spaces or ANSI noise; an unavailable provider and invalid CUDA options (after capturing native EP Error/Falling back) both return structured `dnn_device_unavailable` with no CPU forward; the self-provided venv package manifest is unchanged before/after; and the evidence is registered as the third `mobilenet-v2` verification in `model-evidence.json` (7.4 task stays unchecked pending dsh review). That 7.4 evidence covers only that self-provided environment/model on Windows x64; managed CUDA remains blocked/unverified. The CPU 5.14 evidence covers only that model/adapter and ORT CPU isolated environment on Windows x64, not CUDA/DirectML, other platforms or the default OpenCV DNN backend; `device=gpu` on the opencv backend fails explicitly without fallback.

**Settings model display**: the DNN settings model panel shows only the real task/adapter/format and three-state `verified`/`unverified`/`unsupported` reported by the backend; unverified or candidate snapshots are never shown as usable, and no model/weight is auto-downloaded. Legacy YOLOv5 presets keep source `ultralytics/yolov5 v7.0` and license GPL-3.0, and downloads still require explicit human confirmation.

**Limits and Agent boundary**: image decoding limit 64 MP; per-forward raw output budget 16,777,216 elements / 67,108,864 bytes; manifest size/file-count/candidate limits in §1; all model files and assets must be placed manually by the user—**the Agent has no install, delete, download or update endpoint for models**, and no arbitrary script/module/URL execution; failed `vision_infer` never fakes success, `verification=unverified` is the default level, and only models with real environment/reference-tolerance records in `model-evidence.json` are marked `verified`; no raw large tensors are returned, only bounded summaries or artifact references.

### 4. Controlled adapter extension

Add a controlled adapter module under `runtime/vision/worker/model_adapters/`, declare an `AdapterSpec` (stable `id`/`version`, `task`, accepted `input_roles`/`output_roles`, `ParamSpec` schemas for `manifest_params` and `request_options`, `preprocess` and `decode`), and register it as code constants. Manifests only reference id/version; dynamic module paths or imports are never accepted. Unknown adapter/version, task mismatch or unacceptable roles → `vision_model_unsupported`. Unknown/out-of-range manifest params → `vision_model_unconfigured`; request options → `vision_input_invalid`. New tasks stay `unverified` until real forward and reference-tolerance evidence exist.

### 5. Error codes

`dnn_no_model` (no manifest/legacy/candidate models), `vision_model_missing` (valid syntax but absent id), `vision_model_unconfigured` (manifest/schema/path/duplicate/params/labels/size/candidate-count problems), `vision_model_unsupported` (unregistered adapter/version, task/role mismatch, format/loader/backend unsupported, shape/dtype incompatibility), `vision_input_invalid` (bad request paths/arguments/options), `vision_output_too_large` (raw outputs over 16,777,216 elements or 67,108,864 raw bytes).

### 6. Format evidence (pinned OpenCV 5.0.0.93)

These records qualify loaders (`task=loader_qualification`) and do not claim support for a task adapter by themselves. Machine-readable evidence lives in `runtime/vision/model-evidence.json`; the tiny public assets live only in the gitignored `temp/test-artifacts/vision-formats/` and are never committed.

| Format | Pinned wheel and loader | Public tiny asset and ops | Real forward result | Status |
| --- | --- | --- | --- | --- |
| `tflite` | `opencv-python-headless==5.0.0.93`, `readNetFromTFLite` | `opencv_extra` `fully_connected.tflite` (956 B, SHA-256 `1471a7…b264`), Dense(FULLY_CONNECTED)/ReLU/Softmax, input `inputs` `(1,2)` float32, output `Identity` `(1,3)` | matches `fully_connected_out_Identity.npy` with `maxAbs=0.0` (tolerance `1e-5`) on Windows x64 CPU | `verified` (only this wheel/loader/model) |
| `tensorflow` | `opencv-python-headless==5.0.0.93`, `readNetFromTensorflow` | `opencv_extra` `square_net.pb` (73 B, SHA-256 `f0f16d…0635`), `Square` op, input `input` `(2,3)` float32, output `Square` `(2,3)` | matches `square_out.npy` with `maxAbs=0.0` (tolerance `1e-5`) on Windows x64 CPU | `verified` (only this wheel/loader/model) |
| `opencv-ir` | The 5.0.0.93 pip wheel exposes the `readNetFromModelOptimizer` symbol, but its build has no OpenVINO/Inference Engine backend, so capability probing does not report this loader | No real forward was run and symbol presence is not treated as model evidence | Explicit failure: `vision_model_unsupported`, `availableFormats` only `onnx`/`tflite`/`tensorflow` | `unsupported`/candidate (untested, not listed available) |

Caffe, Darknet and Torch7 are not v1-available formats; no untested performance numbers are recorded. `onnx` is covered by separate ONNX Runtime evidence and real-model acceptance.
