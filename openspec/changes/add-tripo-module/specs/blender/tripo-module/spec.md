# Spec Delta

## Purpose

为 DSH Blender 插件提供一个 Gateway host 侧的 Tripo 官方 v3 全量 API 深模块：由模块自身安全持久保存 API key 连接，统一管理官方文档中的全部任务、会话式分割、文件、任务查询、账户与账单能力，并把异步结果诚实、完整地交付到调用方工作区，供后续 Agent 算子与 owner UI 共用而不复制 HTTP、状态机或凭据逻辑。

## ADDED Requirements

### Requirement: 全量包装官方 v3 文档化 API 并固定清单快照

模块必须（MUST）直接调用 Tripo 官方 OpenAPI v3，并由带 `docs_as_of` 与逐条来源的版本化清单驱动全部可调用 REST 操作；不得恢复 Premium 或依赖 `tripo-cli`。`docs_as_of=2026-12-23` 的清单必须完整列出 30 个操作入口：20 个异步任务提交端点、4 个会话式分割操作、2 个任务查询、2 个文件上传入口、2 个账户查询。Console/CLI 专属能力不得冒充 API 操作。

#### Scenario: 清单与官方文档快照全集对拍
- **WHEN** 调用方读取模块能力/API 清单并与固定日期的官方文档清单对拍
- **THEN** 恰好得到 20 个异步任务提交（含 `POST /mesh/print-autofix`）、4 个会话式分割、单任务与批量查询、`POST /files` 与 `POST /files/presign`、`GET /account/balance` 与 `GET /account/usage/history`，每项有官方路径、方法、输入/输出种类与文档来源，Webhooks/SSO/充值/设备码登录不在可调用表中

#### Scenario: 官方全部现行模型与参数可发现
- **WHEN** 调用方按能力或模型查询清单
- **THEN** 能看到对应的模型 ID、必填/可选参数、限制与收费提示（例如 H3.5 不支持 `quad`/`smart_low_poly`、image/text/multiview→3D 的 `model` 必填、print check 免费而修复为条件性收费），且每项可溯源到官方版本与 `docs_as_of`

#### Scenario: 退役模型或未知能力在扣费前被拒绝
- **WHEN** 调用方提交清单未声明的能力、路径或已退役模型 ID（例如 `v2.5-20250123` 或清单标为退役的图像模型）
- **THEN** 返回结构化 `tripo_capability_unsupported` 或 `tripo_model_unsupported`，不发送任何任务创建或上传请求、不冻结 credits

#### Scenario: 非异步能力不被伪装成 submit 任务
- **WHEN** 调用方请求余额、usage history、文件上传、单/批任务查询或会话式分割
- **THEN** 分别由对应账户、文件、查询或会话接口执行，不进入 20 个异步任务的 `submit` 表；只有清单中真正的异步任务端点可由 `submit` 创建

### Requirement: API key 连接由模块独占并安全持久化

模块必须（MUST）由自身拥有 API key 的已保存连接：只通过可注入的凭据库端口与 OS 凭据库保存，不依赖未公开的宿主 API、CLI 文件或浏览器存储。连接包含 `ov`/`cn` region 与对应 API key；密钥不得出现在 Agent 可见参数、回执、日志、任务记录、错误或普通 DTO。`connect` 必须先用该 region 的免费账户接口验证，成功后才保存；环境变量完整配对时作为只读、优先的环境连接，不写入或删除于凭据库。

#### Scenario: owner 连接先验证再持久保存
- **WHEN** 调用方以合法 region、API key 与可选标签调用 `connections.connect`，OS 凭据库可用
- **THEN** 模块只用候选 key 调该 region 的免费余额接口验证，成功后写入该 profile 的凭据条目并返回仅含连接 ID、脱敏标签、region、`source=keyring`、`active`/状态的视图；回执、错误与普通日志不含完整或可逆掩码 key

#### Scenario: 验证失败或凭据库不可用不产生伪连接
- **WHEN** key 无效、key 与 region 不匹配、region base 未核实，或 OS 凭据库不可用/写入失败
- **THEN** 分别返回凭证/`tripo_region_unavailable`/`tripo_credential_store_unavailable`，凭据库和内存 active 保持原状（无旧连接则仍未连接），不写插件 settings、profile 文件、明文或弱加密备用文件

#### Scenario: 替换保存失败保留旧连接
- **WHEN** 已有可用的已保存连接，用户以新 key 发起 `connect` 但新 key 验证失败或写入新条目失败
- **THEN** 旧的连接 ID、region、凭据与 active 状态保持不变，不出现半替换或把新 key 留在活动内存中

#### Scenario: 重启恢复且按 profile 隔离
- **WHEN** 已保存连接后 Gateway 重启，或同一机器另一 profile 启动模块
- **THEN** 原 profile 从 OS 凭据库恢复同一连接 ID、region、标签与可用状态，无需 Agent 或浏览器再次得到 key；另一 profile 看不到、也不会使用该凭据

#### Scenario: 环境变量连接只读且优先
- **WHEN** 同时存在完整有效的 `TRIPO_API_KEY` + `TRIPO_REGION=ov|cn` 与已保存连接
- **THEN** active source 为 env，已保存条目即使存在也不用于认证；`connections.disconnect` 不得修改或删除 env 连接（拒绝为只读），删除已保存条目后 env 仍可用；环境变量只设置一半或 region 非法时明确配置错误，不静默切到 stored

#### Scenario: env active 时 connect 只写 stored 不抢 active
- **WHEN** 完整有效 env 已是 active，调用方以合法新 key 调用 `connections.connect` 且免费验证、保存均成功
- **THEN** 只用候选新 key 对该 region 免费验证；keyring stored 成功新增/替换但 active 仍为 env，回执 `source=keyring`、`status=connected`、`active=false`；候选与旧 stored 都不用于认证，随后删除 stored 只动库、env 继续可用

#### Scenario: 断开删除后重启不再恢复
- **WHEN** 调用方断开当前 profile 的已保存连接，随后重启模块
- **THEN** 先从 OS 凭据库删除并清活动引用，返回后需要认证的调用为 `tripo_not_connected`；重启后也不再出现该连接，env 不受影响

### Requirement: 参数与模型约束在消费 credits 前校验

模块必须（MUST）依据清单校验必填项、类型、枚举、长度、文件格式/大小与模型/输入兼容性，不得用猜测默认值替代官方必填 `model`。任何本地可判定的非法任务/会话/上传请求不得先上传或创建远端任务。异步任务的 `prepare` 只做本地校验并返回归一化、非敏感的请求摘要，不联网也不消费 credits，规则与 `submit` 一致。

#### Scenario: 不兼容组合本地拒绝且零请求
- **WHEN** 对不支持 quad 的 H3.5 提交 `quad=true`、缺 `model`、提交未知 print 模式或格式/大小超限的文件
- **THEN** 返回具名字段的 `tripo_invalid_request` 或模型错误，远端创建/上传请求数为零且冻结 credits 为零

#### Scenario: 本地 preview 不访问网络
- **WHEN** 对合法异步任务调用 `prepare`，或对缺 model/不兼容选项调用它
- **THEN** 合法请求返回 capability、model、关键选项、结果种类与工作区/落盘目标（适用时）的归一化摘要且 HTTP 调用数为 0；非法请求返回与 `submit` 相同的参数/模型错误

#### Scenario: 打印检查的免费与条件收费被区分
- **WHEN** 清单/预检描述 `print-autofix` 或调用方提交该任务
- **THEN** `autofix_3d_printer` 省略/false 明示为免费检查，true 明示为修复可能预扣 10 credits 且未产出修复模型时全退；任务视图保留官方返回的真实 `credits_consumed`/`cost_amount`/`currency`，不把免费检查当付费任务或声称固定必扣

#### Scenario: P 系列与后期处理共享声明式校验
- **WHEN** 提交 P2/P1 的文本、图片或多视图生成，以及纹理、转换、重定向等后期能力
- **THEN** 模块按该能力条目校验支持参数并把四边面、PBR、纹理等选项传给正确官方字段，不把不同能力的参数混成同一个 quality 枚举

### Requirement: 本地文件与官方上传流程统一封装

模块必须（MUST）接受文本、存在的本地文件、`file_token`、公开 URL、本人本 region 关联的 task/session 引用及其清单允许的组合，并把官方要求的输入形式隐藏在实现内。本地文件支持 multipart `POST /files` 与较大文件的 `POST /files/presign` 后直传 PUT；必须校验清单声明的格式、大小与模式，不把 key、任意宿主路径或 URL 当可执行脚本。

#### Scenario: 本地图片 multipart 上传再生成
- **WHEN** `image_to_model` 收到受支持的本地 JPEG/PNG 小文件
- **THEN** 模块经 `POST /files` multipart 字段 `file` 上传并取得 `file_token`，再用它创建任务；对外任务视图不暴露上传凭据或内部 headers

#### Scenario: 大文件走预签名并处理过期
- **WHEN** 本地模型文件需要 `presign` 模式（自动策略通常 >60 MB，或调用方显式选择），`POST /files/presign` 返回 URL/token
- **THEN** 模块用标准 PUT 直传存储（不把 Tripo `Authorization` 发给存储主机），成功后以对应 `file_token` 继续；PUT 遇到过期 URL 可在 R9 的统一尝试预算内重新申请 presign 并上传，不把 presigned URL 写入日志、任务 JSON 或长期回执

#### Scenario: presign-only 小文件也自动走预签名
- **WHEN** 本地文件是官方 multipart 不接受的 presign-only 格式（如 WebP/BMP/TIFF 图片或 3MF/USDZ 模型），未超过 20 MB 图片/150 MB 模型上限，且 `files.upload(mode=auto)` 或会话本地图片自动上传
- **THEN** 按清单格式矩阵选 `POST /files/presign`＋无 Bearer 的 PUT，不以 ≤60 MB 为由走 multipart；显式 `mode=multipart` 对不支持格式在零 HTTP 前返回 `tripo_invalid_request`；回执 mode 为 `presign`

#### Scenario: 文件令牌、URL 与会话引用按能力传递
- **WHEN** 调用方传入已由 `files.upload` 取得的 `file_token`、公开 URL、先前成功任务的 `task_id`，或将成功 mask session 的 `session_id` 作为 `mesh/segment` 的 `ref_image`
- **THEN** 清单允许时模块原样归一化到官方 `input`/`ref_image`，不允许的来源/组合在本地拒绝且不发 POST

#### Scenario: 本地不支持的格式或超限立即拒绝
- **WHEN** 上传不支持的扩展/内容、超过官方限制的图片（20 MB）或模型（150 MB），或提供不存在的本地路径
- **THEN** 返回具名字段的本地校验失败，上传/创建请求为零，不读取任意越界路径

### Requirement: 过期任务引用按能力声明恢复而非统一重传

任务引用解析必须（MUST）由清单按输入字段声明是否接受 `file_token`、URL、特定 `task_id`/上游类型；只有在目标能力官方接受 `file_token` 且本模块保存的对应本地备份仍存在时，才可自动重传备份后继续原请求。仅接受特定 `task_id` 的能力在资源过期时不得伪造直接恢复，也不得偷偷创建额外任务。

#### Scenario: 标准后期处理可从本地备份恢复
- **WHEN** 对清单声明接受 `file_token` 的标准后处理（如 texture/rig/convert/decimate/UV）引用已过期任务，且该任务有完整本地备份
- **THEN** 模块只重新上传该备份，以新 `file_token` 创建原目标任务，不把过期 task_id 原样提交，结果记录来源与新的任务引用

#### Scenario: 仅接受特定 task_id 的能力明确过期
- **WHEN** retarget、mesh completion、edit-multiview 等仅接受特定上游 `task_id`/类型的能力引用过期任务，即使本地有备份
- **THEN** 返回 `tripo_output_expired`，在结构化 details 中说明所需上游/可先调用 `import_model` 等恢复提示且不自动 POST 额外任务；不把备份上传后直接作为该能力的 `input`

#### Scenario: 没有完整本地备份则不创建必然失败的任务
- **WHEN** 引用已过期且模块没有该产物的完整本地备份
- **THEN** 返回 `tripo_output_expired`，不重新上传缺失资源、不提交过期 task_id、不冻结 credits

### Requirement: 异步任务结果按声明提取文件、内联数据或两者

清单必须（MUST）为每个异步任务声明结果种类与官方响应字段映射；模块不得假定所有成功结果都有 `output.model_url`。成功结果可包含一个或多个文件、嵌套多文件、纯内联结构化数据或文件加数据；声明的文件角色与内联数据必须完整归一化并保存到任务视图/记录，未知字段不得猜测下载地址。

#### Scenario: 图像任务提取非 model_url 产物
- **WHEN** text-to-image 成功返回 `output.generated_image_url`，或 image-to-multiview 成功返回 `output.generate_multiview_image.{front_view_url,left_view_url,back_view_url,right_view_url}`
- **THEN** 模块按清单保存对应生成图/全部视图文件为不同 artifact 角色并返回真实本地路径，不因没有 `model_url` 而报无文件或丢失嵌套 URL

#### Scenario: 同时有模型与 mask 的任务保存全部角色
- **WHEN** smartsegment 成功返回 `output.mask_url` 与 `output.seg_model_url`
- **THEN** 两个文件均进入 staging、分别以安全且可区分的文件名保存，全部发布成功后任务为 `stored` 并列出两个本地 artifact

#### Scenario: 纯数据成功不强行下载
- **WHEN** rig-check 成功只返回 `riggable`/`rig_type`，或 print check-only/无需修复的成功只返回 `printable` 数据而无输出文件
- **THEN** 内联白名单结果写入任务视图与记录，`localStatus=completed_inline`，不创建空模型、不因缺少 URL 转 `download_failed` 或永远停在 `pending_download`

#### Scenario: 条件性产出文件与数据同时保留
- **WHEN** `print-autofix` 修复模式成功返回 `printable` 数据与新的 `model_url`
- **THEN** 模块保存检查数据并下载修复模型，完成后 `localStatus=stored` 且视图同时含内联结果与本地 artifact；若官方成功但未产出模型，则为 `completed_inline` 并保留实际退费/零消耗字段

### Requirement: 远端与本地状态可区分、诚实且兼容官方状态

模块必须（MUST）分开保存远端规范状态与本地交付状态。远端可识别 `queued/running/success/failed/cancelled`；官方文档所述旧响应内部 `banned`/`expired` 必须归一化为远端失败并保留原始原因，未知状态不得当成功或失败；本地状态必须区分等待下载、已落盘、内联完成、下载失败与产物过期，远端 `success` 不等于已交付。

#### Scenario: 旧 banned/expired 与未知远端状态被正确处理
- **WHEN** 查询响应曾出现旧内部状态 `banned`/`expired`，或出现非文档 `unknown` 状态
- **THEN** 前两者归一化为远端 `failed`（保留 `rawRemoteStatus` 与失败原因）并停止自动轮询，不把旧远端 `expired` 当成本地 `files_expired`；未知状态保留 raw、始终非终态，连续未知达到可配置超时（默认 120000 ms）后停止自动轮询并返回 `tripo_task_status_unknown` 与 task_id/rawStatus，手动刷新可重新观察

#### Scenario: 远端成功但下载失败不报已交付
- **WHEN** 官方任务为 `success` 且有必需文件，但网络、磁盘或发布校验导致文件未完整写入/发布
- **THEN** 本地保持 `download_failed` 并保留可重试原因，不把 `success`、签名 URL 或仅有 staging 文件当成本地可用产物

#### Scenario: 后台发现产物过期后不再冒充可取回
- **WHEN** 查询得到 `files_expired=true` 或输出被省略且本地尚未保存完整最终文件
- **THEN** 本地标 `expired`，下载重试不得用旧签名 URL、猜测地址或部分 staging 冒充恢复成功；已保存的完整最终文件不因远端过期被删

### Requirement: 后台对账、有界退避、重启恢复与 App 所有生命周期

模块必须（MUST）由 Gateway App 独占启动与释放后台 reconciler：组件构造不启动 timer，App 成功开始监听后启动，停机/启动失败回滚/插件重载时幂等取消 timer、中止在途网络与下载并等待收敛。reconciler 只轮询持久记录中活跃的任务，按约 1 秒起步、上限约 5 秒的指数/抖动退避，获知成功立即在同一轮唤醒下载；单任务自动轮询总时长有可配置上限（默认 30 分钟），到期停止自动轮询但保留真实远端状态、不伪造失败，手动只读刷新可重置窗口；重启从记录恢复而不重新创建任务。

#### Scenario: 重启后继续同一任务不重复创建
- **WHEN** 任务处于 queued/running 或 `pending_download` 时 Gateway 重启且凭据、记录仍可用
- **THEN** 新 App 启动后恢复该 `task_id` 的查询与后续下载，创建任务调用数不增加、不重复冻结 credits；App 未成功启动时不新建 timer

#### Scenario: 退避有界且成功立即唤醒下载
- **WHEN** 活跃任务持续运行，假时钟推进初始、增长、抖动与上限间隔，随后远端返回 `success`
- **THEN** 相邻查询间隔在声明的下界/上界内且不忙轮询，成功被观察到的同一次 reconcile 即启动/唤醒下载，不等下一个长退避窗口

#### Scenario: 活跃任务超过自动轮询窗口不伪造失败
- **WHEN** 一个已知远端任务持续 `queued`/`running` 超过可配置的 `activePollTimeoutMs`（默认 30 分钟）
- **THEN** 停止自动轮询并返回可重试的 `tripo_task_poll_timeout`，仍保留真实 `remoteStatus`/进度、不标远端失败也不下载或重提；显式 `task(ref,{refresh:true})`/`wait` 可手动只读刷新并重置窗口

#### Scenario: 下载失败后可显式重试或重启恢复
- **WHEN** 已知远端任务已 success 且有必需文件，但下载或最终记录写失败使本地为 `download_failed`／仍为 `publishing`，随后调用方显式刷新或重建 reconciler 重启
- **THEN** 新实例对持久 `download_failed` 自动重新读取任务并用新的签名 URL 尝试下载一次；同一进程内显式刷新重新挂起未完成交付并触发一次尝试，成功后原子发布且标 `stored`。仅 stored 记录写失败而最终文件完整时只校验并补记，不重新下载或 rename；不重新创建远端任务，重复失败不形成无界自动忙重试
#### Scenario: App 停止后无 timer、无在途写入悬挂
- **WHEN** App 正在对账/下载时调用 `stop`/`dispose`，再次调用或并发调用停止
- **THEN** 启动阶段创建的 timer 被取消、在途 fetch/流被中止并等待收敛，停止后查询/写入次数不再增加；重复调用幂等，旧 App 的 disposer 不影响新 App，下次启动可幂等恢复

#### Scenario: 任务查询批量读取已知活跃任务
- **WHEN** reconciler 有多个已知远端 task_id（超过单批 100 个）
- **THEN** 按官方上限分块调用只读 `POST /tasks/list` 并将 found/missed 归一到各自记录，不向 usage history 或任何列表接口枚举未知任务

### Requirement: 外部副作用不自动重放且错误诚实归一化

模块必须（MUST）只对官方安全的只读查询（GET、只读 `POST /tasks/list`）、不创建任务也不扣 credits 的文件令牌上传/重新预签名，以及获得明确允许的 HTTP 429 语义做有界重试；默认每次逻辑调用总尝试最多 3 次（含首次）。单次总超时默认普通 REST JSON 为 30000 ms，multipart、预签名 PUT 与 `maskSessions.send` 为 300000 ms；重试退避从 250 ms 起每次 ×2，叠加 ±20% jitter 后夹到 0–2000 ms；可解析的 `Retry-After` 不超过 5000 ms 时等待取它与退避的较大值，超过 5000 ms 或预算耗尽时不得提前重发，改为返回可重试结构化错误并在能取得时附 `retryAfterMs`；以上默认可配置但须为正有限值。任务创建、会话打开/发消息/结束等计费或变更写入在超时、断网或 HTTP 5xx 后不得自动重放。错误必须归一化成稳定结构化结果，保留 `request_id`、进度、credits/cost 等可用信息并脱敏。

#### Scenario: 创建响应丢失只提交一次
- **WHEN** 异步任务 `POST` 在收到响应前连接超时、断网或返回 HTTP 5xx
- **THEN** 本地记录为 `submission_uncertain` 且上游只收到一次创建 POST，提示核对账户/任务后再决定，不自动重试也不假装失败已全额退款；重启也不自动重提该记录

#### Scenario: 会话消息流中断不暗中再扣一轮
- **WHEN** mask session 发送消息时 SSE 中断、请求超时或返回 5xx，无法确认该轮是否已受理/计费
- **THEN** 该会话标为待对账/结果不确定并返回结构化失败，不自动重发同一消息；调用方通过只读 `get`/任务查询恢复会话真实状态后才可显式再次发送

#### Scenario: 可重试限流与任务失败、额度错误可区分
- **WHEN** 官方明确返回可重试 429 且未创建任务、任务最终 `failed`、余额不足或安全只读请求 503/429 带 `Retry-After`
- **THEN** 分别按上述默认最多 3 次总尝试与有界退避处理、报告任务失败详情、`tripo_insufficient_balance` 或带 `retryAfterMs` 的可重试限流/不可用错误；不把队列中/失败任务显示为已有本地文件，不无限重试

### Requirement: 产物默认进当前工作区、整组原子发布且不建立模型库

`prepare`/`submit` 的调用上下文必须（MUST）提供当前工作区；请求可选 `outputDir` 覆盖。模块必须在任务创建前用本地生成的 `localRef` 确定唯一 final/staging 路径并持久化；所有声明文件先下载到同一任务 staging，完整校验后一次性原子发布为最终任务目录。不得覆盖已有不同文件，不得在插件 settings、profile home 或包目录保存第二份模型、缩略图库或历史资产库。

#### Scenario: 默认与显式目标进入正确工作区
- **WHEN** 调用方不传 `outputDir` 或传入显式目录并提供当前工作区上下文
- **THEN** 最终产物分别只发布到当前工作区或显式目录下的唯一任务目录，任务回执给出实际本地路径，profile home 只留元数据/可清理 staging 引用而没有模型副本

#### Scenario: 多文件第二项失败不暴露半套最终产物
- **WHEN** 多视图/分割任务下载第一项成功后第二项网络或磁盘失败、或最终目录 rename 失败
- **THEN** 记录 `download_failed`，最终任务目录不存在或不完整集不可见，只有任务 staging 可被重试复用/清理；重试成功后才一次发布全部文件并标 `stored`

#### Scenario: POST 前未知 task_id 仍可确定持久路径
- **WHEN** `submit` 在 POST 前写记录，随后响应超时永远未知远端 `task_id`
- **THEN** 记录的 staging/final 路径已由 `localRef` 和调用方目录确定且不依赖远端 ID；结果标 `submission_uncertain`，不会遗留以猜测 task_id 命名的最终目录

#### Scenario: 同名文件不静默覆盖
- **WHEN** 目标路径已有同名不同内容文件，或服务端返回的文件名含 `../`/绝对路径/保留字符
- **THEN** 模块选唯一任务目录/安全 basename，不覆盖既有工作区文件、不把文件写到任务 staging 之外；没有第二份模型库副本

### Requirement: 任务查询区分本地记录与已知远端 ID 的只读刷新

模块必须（MUST）把本地任务列表与官方远端查询分开：本地 `tasks` 仅返回本模块持久记录；`task`/`wait` 可刷新/等待这些引用；官方单任务查询与批量查询只接受已知 task_id 并从官方读取状态/元数据，不得用 usage history、files 或列表接口枚举未知资产或冒充模型库。

#### Scenario: 单任务查询刷新已知远端任务
- **WHEN** 调用方对已保存任务调用 `task` 并请求刷新，或调用 `wait` 有界等待
- **THEN** 使用官方 `GET /tasks/{task_id}` 归一化更新远端状态/进度/产物元数据，不创建任务；等待超时只返回当前状态，不把超时当任务失败

#### Scenario: 批量查询返回 found 与 missed
- **WHEN** 调用 `queryTasks`/批量查询传入 1–100 个已知格式 task_id，其中部分不存在
- **THEN** 上游只发 `POST /tasks/list`，返回的任务与 `missed` 按 ID 对应；missed 不伪造成功/失败，也不触发对未知 ID 的自动探测或列举

#### Scenario: 非法批量参数本地拒绝
- **WHEN** 批量查询为空、超过 100 项或含非 task_id 的非法格式
- **THEN** 返回具名字段 `tripo_invalid_request`，不发送批量查询 POST；模块内部对超过 100 个已知活跃任务必须自行分块而非一次越限

### Requirement: 账户余额与 usage history 只读、计费且不是模型库

模块必须（MUST）包装官方 `GET /account/balance` 与 `GET /account/usage/history`。余额查询免费且不改变 credits；usage 只作为调用 key 的成功任务账单对账元数据，必须校验 RFC 3339 时间窗、结束晚于开始且不超过 31 天、`page_size` 1–100 与 cursor 分页，不返回/保存提示词、输入、输出、缩略图、下载链接，也不写入本地任务/模型库。

#### Scenario: 余额查询免费且字段完整
- **WHEN** 调用方请求余额
- **THEN** 只调用 `GET /account/balance` 并归一化 `balance`、`frozen`、`balance_amount`、`frozen_amount`、`currency` 等字段；不调用生成、上传或任务创建接口，credits 不变

#### Scenario: usage history 只返计费元数据
- **WHEN** 以合法时间窗调用 `account.usage`，官方返回成功任务计费记录
- **THEN** 返回白名单 `task_id`/`type`/`model_version`/`status`/`created_at`/`completed_at`/`credits_consumed`/`cost_amount`/`currency` 与分页字段，不出现/持久化提示词、资产、输出 URL或缩略图；不将结果写入 `tasks()` 或 `catalog()`

#### Scenario: 分页保持时间窗且无无限重试
- **WHEN** 首页 `has_more=true`、返回 `next_cursor`，或安全 GET 遇到 429/可重试 503 + `Retry-After`
- **THEN** 下一页保持相同 `start_time`/`end_time` 只改 cursor；遵守 R9 的默认总尝试最多 3 次、单请求超时与 `Retry-After` 上限，仍失败则结构化返回并可带 `retryAfterMs`，不丢页/重复汇总成资产

#### Scenario: 非法时间窗或分页本地拒绝
- **WHEN** `start_time`/`end_time` 不是合法 RFC 3339、end≤start、跨度超过 31 天、page_size 不在 1–100，或 cursor 不是非空字符串
- **THEN** 返回具名字段 `tripo_invalid_request`，HTTP 调用数为零；合法格式但过期的 opaque cursor 原样交给官方，官方拒绝时归一化为结构化 `tripo_invalid_request`，不自动跳过该页

### Requirement: 会话式分割四操作完整封装并正确处理流与结算

模块必须（MUST）完整封装官方 `/mesh/segment-mask/sessions` 四类操作：创建会话、发送消息（非流式或 SSE streaming）、读取会话全部 mask 版本与对话、结束并选择 mask 版本或取消。会话 ID 同时是 task ID；模块负责校验、请求超时、流事件归一化与按会话串行，不把会话当作普通 `submit`；结束成功选中的最终 mask 必须下载并原子保存为工作区文件产物。

#### Scenario: 打开会话并保留预算元数据
- **WHEN** 调用 `maskSessions.open` 传入本地上传/URL 图片与 `autoAnalyze`
- **THEN** 调用 `POST /mesh/segment-mask/sessions` 并归一化 `sessionId`、`status`、`turnCount`/`maxTurns`/`maxMasks`、`finalMaskVersion`、`expiresAt`、mask/messages 等脱敏元数据；未结束时明确为待交互状态，不自动结束或轮询成普通后台任务

#### Scenario: 非流式消息返回真实分支
- **WHEN** 调用 `maskSessions.send` 未启用 streaming，官方返回 reply/mask/mask_failed/limit_reached 等
- **THEN** 保留返回的 `type`、`assistantReply`、mask 版本与 URL/错误/已结算计费字段并归一化为结构化结果，不把绘图失败当新 mask 或把达到上限当可继续发送；若返回 `taskStatus=success` 的 `limit_reached` 最终 mask，则立即按调用上下文走 staging 原子发布并返回本地路径，不等待再调用 finish

#### Scenario: SSE streaming 有序、可中止且断流不重发
- **WHEN** 以 streaming 发送消息，官方依次发 `progress`/`mask`/终止事件并可能含 keep-alive，或流在中途断开/被调用方 abort
- **THEN** 按序交付归一化事件并在完成时返回最终结果；中止/超时/断流后停止读取并标该会话待对账/不确定，不自动重新发送同一计费消息，调用方只能先通过 `get`/只读任务查询恢复真实会话状态

#### Scenario: 读取与并发发送保护
- **WHEN** 调用 `maskSessions.get` 读取全部 mask 版本/对话，或对同一 session 重叠发送两条消息
- **THEN** `get` 只走 `GET …/sessions/{id}` 并返回完整脱敏元数据；模块按会话串行或返回可重试 `tripo_session_busy`，不让本地并发线程同时 POST 两条消息，并把官方“上一条仍在处理”归一化而不自动重试

#### Scenario: 结束结算并保存最终选中 mask
- **WHEN** 调用 `maskSessions.finish` 指定可用 `maskVersion`，或省略版本/传 null 以取消
- **THEN** 调用官方 `POST …/finish` 并归一化 `taskStatus`、最终 mask、`chargedCredits`/`llmTurns` 等实际结算字段；成功选中时下载该最终 mask 到调用方工作区的任务 staging 整组原子发布并返回本地路径，取消/无版本为 `cancelled` 且不生成 mask 文件；未选中的历史版本只保留远端元数据，不建画廊

### Requirement: 模块可独立测试且不增加 Agent/提示词可见表面

模块接口必须（MUST）可在无 Blender 会话、无真实网络、无真实 OS 凭据库时通过注入 transport、时钟、抖动源、文件系统根与凭据库端口验收；生产默认才使用真实 OS keyring/fetch。模块不得导入 bpy、要求 addon/GUI lease/`blender_op`，不得在本 change 注册 Agent 可见算子、模型工具、Web UI/路由，或修改 persona/skill/preset/system guidance。

#### Scenario: 无 Blender/网络夹具覆盖全量成功与失败
- **WHEN** 测试以内存凭据库、假时钟/随机源、临时工作区与可编排 HTTP/SSE transport 驱动模块
- **THEN** 可验证全量清单、校验、上传两种模式、凭据持久/恢复、提交一次、429退避、不确定、各类结果、重启恢复、原子发布、会话流/结算与过期状态，全程未启动 Blender、未访问真实 Tripo、未读取真实凭据库

#### Scenario: 模块秘密不落入持久数据或回执
- **WHEN** 使用测试密钥完成连接、提交、失败、日志记录、序列化 DTO 与重启
- **THEN** 所有任务文件、日志字符串、错误、普通回执与生成的文档/记录都不含该测试密钥或 `Authorization`；只有注入的凭据库端口/OS adapter 可持有持久 key

#### Scenario: 不新增提示词或可见表面
- **WHEN** 模块装配到插件并检查工具/路由/提示词来源
- **THEN** 工具/路由/addon command/catalog family 计数不变，没有 tripo mention、模型库、保存位置 guidance 或 persona/skill/preset/system prompt 改动；回执只表达实际本地路径与状态

### Requirement: 第三轮独立复核的自动交付、后续计费写入与生命周期边界

模块必须（MUST）让所有成功观察路径自动完成 manifest 声明的结果交付，让每一次计费 POST（含过期恢复的第二 POST）采用同一不确定分类，并让 mask 串行/待对账、dispose、传输长度核验及批量查询限额在公开 API 上可观察且不可绕过。

#### Scenario: 后台成功观察自动交付纯数据
- **WHEN** 后台 reconcile 或显式只读刷新/等待观察到 `rig_check` 的远端 `success`，输出仅含 `riggable`/`rig_type` 等白名单纯数据，或另一个按 manifest 只有可选文件且实际无文件的结果为成功
- **THEN** 无需调用方再手动调用 downloader 或进入另一个 timer，自动归一化并持久化 `inlineData`，任务记录与 `task/tasks/wait` 的 `localStatus=completed_inline` 且 `result.data` 可读；不创建空 artifact/最终目录，不报 `download_failed`，不停在 `remoteStatus=success` 且 `localStatus=null`/`result` 缺失；mixed 结果仍先保存 data 再交付文件

#### Scenario: 过期恢复的第二次计费 POST 模糊结果也待对账
- **WHEN** 首个创建 POST 明确返回输出过期，模块按 manifest 上传仍完整的本地备份并发起恢复 POST，而该后续 POST 在收到响应前超时、断网、返回 5xx 或无法解析结果
- **THEN** 最终记录持久化 `submissionUncertain:true`、`localStatus=submission_uncertain` 与稳定错误并返回 `tripo_submission_uncertain`；不得写 `submissionUncertain:false`、`localStatus:null`，不得把它呈现为确定失败或重启自动重提。明确的官方确定拒绝仍按确定失败处理

#### Scenario: mask 待对账或写入冲突时 finish 不发 POST
- **WHEN** 一个会话的 send 因超时/断流/5xx/无法解析进入待对账，或一个已在途的 send/finish 尚未完成，或会话已 confirmed closed，调用方随后调用 finish（包括有效版本或取消）
- **THEN** 对待对账会话 finish 本地返回 `tripo_session_uncertain` 且 HTTP=0，只有只读 get/任务查询观察到真实进展解除后才能显式写入；与在途写入冲突返回可重试 `tripo_session_busy` 且 HTTP=0，已确认 closed 的重叠 finish 也不发 POST。已确认的 finish 响应先记录 closed 终态，后续最终 artifact 下载/发布失败不得引发第二次结算 POST

#### Scenario: dispose 后的新请求不触达网络或持久状态
- **WHEN** App 已调用模块 dispose，或对同一模块并发/重复调用 dispose，之后调用方调用 submit、带刷新的 task、wait、批量查询、账户/上传、mask open/send/get/finish 或 connections connect/disconnect
- **THEN** dispose 从调用开始即不可逆；上述新工作均在本地被拒绝，HTTP 调用、任务/会话写入及新记录计数不增加，使用既有 `tripo_invalid_configuration`（`retryable:false`，details 可含 disposed/operation），不新增错误码；纯同步 catalog/prepare 与纯本地历史读取可继续，重复 dispose 幂等

#### Scenario: 声明长度与实际 staging 字节不符不能发布
- **WHEN** 普通任务或 mask 的文件下载收到成功响应，未进行内容解码且响应给出合法非负十进制 `Content-Length`，但流实际结束前写入的字节数与声明不等（包括截断或超出）
- **THEN** 返回可重试 `tripo_download_failed`，清理 partial/staging，绝不 rename、持久化 stored 或返回本地 artifact；声明匹配、无声明或压缩解码响应不得被错误拒绝，后者不以编码长度直接比较解码字节数

#### Scenario: queryTasks 校验成员后去重再应用数量限制
- **WHEN** 调用方传入重复的官方格式 task_id，例如 101 项均为同一 UUID，或传入超过 100 个唯一 ID、空数组、非数组或一个非法元素
- **THEN** 每个元素先校验格式并按首次出现顺序去重，再要求唯一数量 1–100；101 个同 UUID 去重为 1 个并只发送一次去重后的只读请求；超过 100 个唯一项、空/非数组/非法成员均在零 HTTP 返回 `tripo_invalid_request`

### Requirement: 第四轮独立复核的最终产物失败恢复、畸形结算响应与已准入读取边界

模块必须（MUST）让已确认但未完成的最终 mask 发布可在原会话内恢复且不重发计费/结束 POST，把无法解析的 finish 成功响应列为待对账写入，并使 dispose 对已准入直接只读请求的边界可观察且诚实。

#### Scenario: limit_reached 的最终 mask 发布失败后只重试本地交付
- **WHEN** `send` 收到可解析的 `limit_reached`、`taskStatus=success` 且包含最终 `maskUrl`，模块已先标记会话 closed，但随后最终 mask 的 fetch、暂存、哈希或原子发布失败
- **THEN** 首次调用不返回伪 artifact，而返回可重试 `tripo_download_failed` 并保留进程内 pending 最终结果；随后同一会话显式调用 `send` 或 `finish` 只重试本地发布，messages/finish/open/GET 等网络 POST/GET 计数均不增加、不消费新 content、不创建新轮次；成功后 `send` 返回原 `limit_reached` 终端字段与真实本地 artifact，`finish` 返回对应 `TripoMaskFinishView` 与 artifact；成功后清 pending，再调用为 closed 的 `tripo_invalid_request` 零 HTTP。重试下载再失败继续保留 pending 且仍为可重试错误；重试在途的重叠调用返回 `tripo_session_busy` 零额外下载或 POST；cancelled 分支不产生 pending/文件；pending 与签名 URL 不持久化

#### Scenario: finish 的成功响应无法解析或身份不符也进入待对账
- **WHEN** finish 的 POST 已获正常 HTTP 响应，但成功体缺少/错误编码必需字段，或返回的 session_id 与请求不符
- **THEN** 保留发送前基线，将 session 标为 uncertain 并返回 `tripo_session_uncertain`（不自动重试），不得作为普通可重试 upstream 错误允许再次 POST；之后 send/finish（有效版本、null 或缺省）全部本地返回 `tripo_session_uncertain` 且 HTTP=0，直到只读 get 证明相对该基线有真实进展/终态；明确 HTTP 拒绝及可解析 confirmed success/cancel 仍按各自既有规则处理

#### Scenario: dispose 前已准入的直接只读请求可自然结算，新调用仍全部拒绝
- **WHEN** 调用方在 dispose 前已发起 account.balance/account.usage 等直接只读请求且响应尚未到达，随后（包括并发或重复）调用 dispose
- **THEN** dispose 从入口不可逆并立即拒绝此后新调用，已准入的只读请求不被强制取消也不阻塞 dispose，仍受其 signal/timeout 约束可在之后成功或结构化失败；晚到结果不触发新 timer、持久写入或新的模块调用。开启该读取之后再次发起任何被拒工作或连接的本地写调用仍 zero HTTP/写，沿用 `tripo_invalid_configuration(retryable:false)`
