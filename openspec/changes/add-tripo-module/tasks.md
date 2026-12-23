# Tasks

> 执行约定：每条 tracked task 可独立提交，只能改该条 `Scope` 的路径并遵守 `Out`。新增行为先在任务内以失败用例固定期望，再改实现；命令中的新测试路径由对应任务在同一提交内落地。自动测试只用 fake transport/clock/random/fs/vault，不读取真实 keyring 或 API key，不发真实 Tripo 请求或付费任务；仅 2.3 与 4.3 的显式安装验收可对真实 OS keyring 做随机非秘密 dummy set/get/delete smoke，并在结束前确认无残留。应用首任务前由执行者记录起点 HEAD commit 到环境变量 `TRIPO_APPLY_BASELINE`（如 `export TRIPO_APPLY_BASELINE=$(git rev-parse HEAD)`），供最终无提示词改动验收。
>
> `tests/fixtures/tripo/official-oracle.json` 是独立手写的 2026-12-23 官方文档期望表（方法/路径/模型/必填/结果 selector/role），不得从生成物或运行时同一规则反推；各族的 `tests/fixtures/tripo/responses/*.json` 保存脱敏官方示例，作为实现与测试的共同外部 oracle；output oracle 必须逐项列出官方 `output` 的每个已文档字段及其处置（artifact selector/role、inlineData 白名单，或带理由的非交付诊断），并记录官方 task `type` 到 capability 的映射，不得只列 `model_url` 或只断言存在某字段。校验核心与族级夹具按任务分开落地，不把“非空 selector”当全量证明。

## 1. 官方全量 API 清单、独立 oracle 与声明式规则

- [x] 1.1 建立 Tripo manifest schema、生成器骨架与 30 个入口索引
  - Scope: `contracts/source/tripo.json`、`scripts/gen/tripo.mjs`、`scripts/gen.mjs`、`runtime/tripo/capabilities.generated.ts`、`tests/fixtures/tripo/official-oracle.json`、`tests/unit/js/tripo/manifest-core.test.ts`
  - Out: 不联网、不接 Gateway、不实现 transport/业务；不填未从官方页面核实的参数/默认值/结果；不手改 generated；不把 Console/CLI-only Webhooks/SSO/充值/设备码登录列为 API；暂不宣称未完成族可运行
  - Verify: `node scripts/gen.mjs && node scripts/gen.mjs --check` 退出 0，生成物含源路径/source-sha256；`node node_modules/vitest/vitest.mjs run tests/unit/js/tripo/manifest-core.test.ts` 退出 0：schema 拒重复/缺来源/非法 method 或 path；手写 oracle 与 manifest 索引做逐行集合相等断言，恰 30 个入口按 20 异步任务/4 会话/2 查询/2 上传/2 账户分组，逐条核对 method、官方 path、group、入口与来源；此后各族不得改这 30 行事实，只能补全该行规则
- [x] 1.2 补齐文件、任务查询、账户与会话 10 个非异步操作的清单与 oracle
  - Scope: `contracts/source/tripo.json`、`runtime/tripo/capabilities.generated.ts`、`tests/fixtures/tripo/official-oracle.json`、`tests/unit/js/tripo/manifest-nontask.test.ts`
  - Out: 不实现 transport/上传/会话代码；不把 usage 当资产库；不把 POST /tasks/list 当写操作；不新增官方未文档化的查询/会话字段
  - Verify: `node scripts/gen.mjs --check` 退出 0；`node node_modules/vitest/vitest.mjs run tests/unit/js/tripo/manifest-nontask.test.ts` 退出 0：逐项对拍 4 个 `/mesh/segment-mask/sessions` 操作、`GET /tasks/{task_id}`、`POST /tasks/list`（1–100 已知 ID、返回 tasks/missed）、`POST /files`、`POST /files/presign`、`GET /account/balance`、`GET /account/usage/history`（31 天上限、page_size 1–100、只白名单计费字段）；核对会话状态 ready/awaiting_confirm/closed、四类 send 结果/终止 SSE 与 finish 字段、上传两种格式矩阵来源、账户字段与 retryClass；禁止字段/操作不出现在可选 metadata
- [x] 1.3 完成 3D 生成 H/P 系列与 Gaussian Splat 的 manifest 与官方输出夹具
  - Scope: `contracts/source/tripo.json`、`runtime/tripo/capabilities.generated.ts`、`tests/fixtures/tripo/official-oracle.json`、`tests/fixtures/tripo/responses/text_to_model.json`、`tests/fixtures/tripo/responses/image_to_model.json`、`tests/fixtures/tripo/responses/multiview_to_model.json`、`tests/fixtures/tripo/responses/image_to_splat.json`、`tests/unit/js/tripo/manifest-generation3d.test.ts`
  - Out: 不猜模型默认/兼容；不选已退役模型；不实现验证器或下载；不改其它族规则
  - Verify: `node scripts/gen.mjs --check` 与 `node node_modules/vitest/vitest.mjs run tests/unit/js/tripo/manifest-generation3d.test.ts` 退出 0：四能力逐字段对比手写 oracle，覆盖共用三路由的 H/P 模型 ID/必填 model、H3.5 不支持 quad/smart_low_poly、P 系列独有选项、splat 输入/结果；每个响应夹具对应 `output.model_url` 的 role/官方后缀（splat 为 `.splat`）和必需性，所有标为 retiring/退役的模型不在可选列表；D3 表的字段、selector、billing 计费提示及逐条来源无缺
- [x] 1.4 完成 2D 图像四任务 manifest、计费提示与官方输出夹具
  - Scope: `contracts/source/tripo.json`、`runtime/tripo/capabilities.generated.ts`、`tests/fixtures/tripo/official-oracle.json`、`tests/fixtures/tripo/responses/text_to_image.json`、`tests/fixtures/tripo/responses/image_to_image.json`、`tests/fixtures/tripo/responses/image_to_multiview.json`、`tests/fixtures/tripo/responses/edit_multiview.json`、`tests/unit/js/tripo/manifest-image.test.ts`
  - Out: 不把 retiring 的 chat_image 模型列入可选；不把多视图只映射为单文件；不把上游 task 限制猜测为均可重传；不联网
  - Verify: `node scripts/gen.mjs --check` 与 `node node_modules/vitest/vitest.mjs run tests/unit/js/tripo/manifest-image.test.ts` 退出 0：text_to_image/image_to_image 的 `generated_image_url`、image_to_multiview 的 `generate_multiview_image.{front_view_url,left_view_url,back_view_url,right_view_url}` 各为独立 role，edit_multiview 的官方输出与只接受前序 image_to_multiview task_id 的 inputPolicy；四夹具与手写 oracle 全字段对比，模型/参数/文件像素或大小限制来源齐全
- [x] 1.5 完成模型加工、动画三任务及 rig-check 的 manifest 与官方输出夹具
  - Scope: `contracts/source/tripo.json`、`runtime/tripo/capabilities.generated.ts`、`tests/fixtures/tripo/official-oracle.json`、`tests/fixtures/tripo/responses/texture_model.json`、`tests/fixtures/tripo/responses/convert_model.json`、`tests/fixtures/tripo/responses/import_model.json`、`tests/fixtures/tripo/responses/rig_check.json`、`tests/fixtures/tripo/responses/rig_model.json`、`tests/fixtures/tripo/responses/retarget_animation.json`、`tests/unit/js/tripo/manifest-postanim.test.ts`
  - Out: 不把 retarget 声明为可接受 file_token/URL；不把 rig-check 当文件；不假设 convert 输出永远是单模型/固定后缀；不虚构官方默认 model
  - Verify: `node scripts/gen.mjs --check` 与 `node node_modules/vitest/vitest.mjs run tests/unit/js/tripo/manifest-postanim.test.ts` 退出 0：逐项核 texture/convert（含 type=zip 的整包语义）、import（只 file_token/URL、不接受 task_id）、rig-check（纯 data riggable/rig_type）、rig、retarget（只接受 rigged task_id，过期只能 import 新 task，不自动直传）；每个结果 selector/role/必需性入 oracle，官方可选预览 `rendered_image_url` 声明为可选 artifact 而非漏字段；texture/convert/import 的 model_url 与输入 file_token 能力逐项核对
- [x] 1.6 完成网格六任务 manifest 与官方输出夹具（含 print-autofix）
  - Scope: `contracts/source/tripo.json`、`runtime/tripo/capabilities.generated.ts`、`tests/fixtures/tripo/official-oracle.json`、`tests/fixtures/tripo/responses/mesh_segment.json`、`tests/fixtures/tripo/responses/mesh_complete.json`、`tests/fixtures/tripo/responses/mesh_decimate.json`、`tests/fixtures/tripo/responses/mesh_smartsegment.json`、`tests/fixtures/tripo/responses/mesh_uv.json`、`tests/fixtures/tripo/responses/print_autofix.json`、`tests/unit/js/tripo/manifest-mesh.test.ts`
  - Out: 不把 mesh_complete 对任意备份直传；不把 UV 只当模型而漏官方预览；不把 print free/conditional 写成固定必扣；不猜未公布结果字段
  - Verify: `node scripts/gen.mjs --check` 与 `node node_modules/vitest/vitest.mjs run tests/unit/js/tripo/manifest-mesh.test.ts` 退出 0：mesh_segment 的 ref_image 允许来源、complete 仅接受 mesh/segment task_id、decimate 官方 model_url/rendered_image_url、smartsegment mask_url+seg_model_url 两角色、uv model_url+可选 uv_render_url、print-autofix printable 数据/条件 model_url；对每个能力比对全部官方 selector/role/必需性/前缀与 billing，direct reupload 只按官方 input 能力声明；print check-only free、repair 10 credits条件/无模型全退写清但不承诺固定必扣
- [x] 1.7 实现通用声明式校验引擎与稳定错误目录
  - Scope: `runtime/tripo/capabilities.ts`、`runtime/tripo/errors.ts`、`runtime/tripo/types.ts`、`tests/unit/js/tripo/validation-core.test.ts`
  - Out: 不手写第二份能力/默认表、不改 generated/HTTP/store/任务状态；不用猜测默认替代官方必填；不发明未文档化 capability/model
  - Verify: `node node_modules/vitest/vitest.mjs run tests/unit/js/tripo/validation-core.test.ts` 退出 0：从 generated 驱动必填/类型/枚举/范围/互斥/条件必填/模型兼容/文件 kind+format+size；合法请求归一化为官方 snake_case params/inputs，未知 model/capability/退役模型/缺必填返回 D1 稳定码与字段 details 且零 HTTP；TripoModuleError 字段/retryable/错误码表与 D1 完全一致，raw message/headers/API key不泄漏；测试含未知字段不穿透、数组仅 manifest 允许、prepare 本地文件只读头部/大小
- [x] 1.8 补齐生成与 2D 图像族的表驱动校验夹具
  - Scope: `contracts/source/tripo.json`、`runtime/tripo/capabilities.generated.ts`、`runtime/tripo/capabilities.ts`、`runtime/tripo/types.ts`、`runtime/tripo/errors.ts`、`tests/fixtures/tripo/official-oracle.json`、`tests/unit/js/tripo/validation-generation.test.ts`
  - Out: 不改 transport/状态/持久化；不把不同 H/P/图像模型的参数混成同一个枚举；不在测试里联网补规则；不减少前六任务的范围
  - Verify: `node scripts/gen.mjs --check` 与 `node node_modules/vitest/vitest.mjs run tests/unit/js/tripo/validation-generation.test.ts` 退出 0：table-driven 覆盖八种生成能力的每个可选模型与每个条件规则，至少含 text/image/multiview→3D 缺 model、H3.5 禁 quad/smart_low_poly、按手写 oracle 核对的 P2/P1 各自 quad/PBR/texture 等合法与非法组合、通用 3D 参数边界、splat 选项、2D 各模型互斥输入/尺寸/质量/多图上限、edit 上游限制；每组非法具名字段零 HTTP，合法归一化逐字段对官方 oracle
- [x] 1.9 补齐模型加工、动画与网格族的表驱动校验夹具
  - Scope: `contracts/source/tripo.json`、`runtime/tripo/capabilities.generated.ts`、`runtime/tripo/capabilities.ts`、`runtime/tripo/types.ts`、`runtime/tripo/errors.ts`、`tests/fixtures/tripo/official-oracle.json`、`tests/unit/js/tripo/validation-postmesh.test.ts`
  - Out: 不改 transport/下载/会话流；不把 retarget、mesh_complete、edit_multiview 的受限输入混入通用可重传；不编造未文档化组合；不减少前六任务范围
  - Verify: `node scripts/gen.mjs --check` 与 `node node_modules/vitest/vitest.mjs run tests/unit/js/tripo/validation-postmesh.test.ts` 退出 0：12 个后期/动画/网格能力的合法/非法矩阵，至少覆盖 texture/convert/import/rig/retarget 输入来源与模型/选项互斥、rig-check 格式/大小、segment ref_image、complete 仅 segmentation、decimate 参数、smartsegment seg_type=image|model+transform+GLB约束、UV 输入、print-autofix max_size_3d_printer>0/autofix_3d_printer boolean/model=default/唯一上游；失效本地具名字段零 HTTP，合法字段逐项对 oracle
- [x] 1.10 更新模块边界声明并让新 runtime 目录通过静态门
  - Scope: `eslint.config.mjs`、`tests/unit/js/tripo/manifest.test.ts`
  - Out: 不新增 per-file waiver 或未登记忽略路径；不改其它模块边界规则
  - Verify: `node node_modules/vitest/vitest.mjs run tests/unit/js/tripo/manifest.test.ts` 退出 0；`npx eslint runtime/tripo tests/unit/js/tripo` 退出 0，证明 `runtime/tripo` 已登记、对现有 core/gateway/root 的必要边已声明且未放宽其它模块

## 2. Transport、上传、凭据库与只读模块 API

- [x] 2.1 实现唯一 v3 REST transport、预算/退避、响应解码与错误归一化
  - Scope: `runtime/tripo/transport.ts`、`runtime/tripo/errors.ts`、`tests/unit/js/tripo/transport.test.ts`
  - Out: 不引入 tripo-cli/SDK/第三方 HTTP 库；不实现轮询器/落盘；不请求真实 Tripo；不把创建任务/会话写入归为安全重试；不改 D2 默认预算
  - Verify: `node node_modules/vitest/vitest.mjs run tests/unit/js/tripo/transport.test.ts` 退出 0：fake fetch+假 clock/random 断言 `requestTimeoutMs=30000`、文件/mask send `fileTimeoutMs=300000`可覆盖且正值校验；`maxAttempts=3` 含首次，第 n 次退避 `min(2000,250*2^(n-1))`±20%后夹到 `[0,2000]`；safe-read/token-upload 对超时/断网/429/503 有界重试，预算尽返 `tripo_rate_limited` 或 `tripo_upstream_unavailable`且 `retryable:true/attempts` 正确；Retry-After=2000 等待取大者、>5000 不提前重发而返结构错误附 `details.retryAfterMs`、缺失/非法/过去走正常退避；billable-submit 超时/断网/5xx 只发一次，仅官方明确未受理 429 才在预算内重试；ov base/path、Bearer 只出站 Tripo、multipart/presign PUT 不误带认证、`{code,status?,data}`与 HTTP/业务错保留 request_id/官方 upstreamCode/进度/费用并脱敏，cn 未登记时 `tripo_region_unavailable` 零 HTTP
- [x] 2.2 封装 multipart 与预签名直传并按格式矩阵路由
  - Scope: `runtime/tripo/files.ts`、`runtime/tripo/transport.ts`、`runtime/tripo/types.ts`、`tests/unit/js/tripo/files.test.ts`
  - Out: 不发任务 POST、不把 Tripo Bearer 发给存储主机、不日志/持久化 presigned URL、不依赖其它上传库；不把 presign-only 小文件送 multipart；不放宽 20/150 MB 产品上限
  - Verify: `node node_modules/vitest/vitest.mjs run tests/unit/js/tripo/files.test.ts` 退出 0：用临时工作区+小型头/注入大小 fake 文件断言 D8 矩阵每一行：JPEG/PNG（含 `.jpg` 别名归一为 jpeg）≤20 MB auto→multipart 字段 file；WebP/BMP/TIFF 即使几 MB auto→presign；GLB/GLTF/FBX/OBJ/STL ≤60 MB→multipart、>60 且≤150 MB→presign；3MF/USDZ 即使几 MB→presign；超 20/150 MB、空/不存在、不在 workspaceDir realpath 内的路径、未知/内容签名与扩展名冲突/显式 multipart 用于 presign-only 均本地具名字段零 HTTP；presign body 规范 format、返回 URL/token 后 PUT 无 Authorization、只返回脱敏 `TripoFileTokenView`且无 URL/token 日志；URL 过期重签/PUT 临时错总计最多 3 次含首次并只保留成功 token
- [x] 2.3 添加 OS 凭据库端口、生产 adapter 与 production 依赖
  - Scope: `runtime/tripo/credential-vault.ts`、`runtime/tripo/os-keyring-vault.ts`、`package.json`、`package-lock.json`、`tests/unit/js/tripo/credential-vault.test.ts`
  - Out: 不写明文/编码/自制弱加密备份到 profile、settings、任务 JSON 或浏览器；不假设未验证的 DSH 私有 vault API；不读取 tripo-cli 或开发者真实密钥；不把 @napi-rs/keyring 降为 devDependency
  - Verify: `node node_modules/vitest/vitest.mjs run tests/unit/js/tripo/credential-vault.test.ts` 退出 0；注入 fake keyring backend 验证 load/save/delete、缺条目、写入失败/删除失败/绑定缺失归一化为 `tripo_credential_store_unavailable`（不降级）、序列化只含版本化白名单字段且无明文文件；`package.json` production dependencies 固定 `@napi-rs/keyring` 且 lockfile 一致、`npm run typecheck` 退出 0；另完成一次当前 Windows Node 的真 adapter smoke：生成随机非秘密测试串 set→get 相等→delete→再读不存在，随后确认无残留；不得打印真实或测试 key，任一原生加载失败则停任务报告
- [x] 2.4 实现模块独占的连接 API、OS 持久恢复与完整 env 优先规则
  - Scope: `runtime/tripo/connections.ts`、`runtime/tripo/credentials.ts`、`runtime/tripo/index.ts`、`runtime/tripo/types.ts`、`runtime/tripo/errors.ts`、`tests/unit/js/tripo/connections.test.ts`
  - Out: 不新增 host RPC/UI/浏览器存储或读取 CLI；不把 API key 放回执/错误/日志；不把 env 写入/删除于 vault；不静默降级明文；env 完整有效时绝不让 keyring 抢 active
  - Verify: `node node_modules/vitest/vitest.mjs run tests/unit/js/tripo/connections.test.ts` 退出 0：fake vault/transport 断言 connect 只用候选 key 调免费 GET balance 且先验后存、无效 key 归 `tripo_auth_invalid`；无 env 时成功返回 D1 `source:'keyring',status:'connected',active:true`、失败不保存/不激活；已有 stored 时验证或 save 失败保旧 ID/region/label/active；完整 env active 时 connect 成功只新增/替换 stored、返回 `active:false`、业务始终用 env、候选/旧 stored 不成为 active，删除该 stored env 仍可用；半配置/非法 env 返 `tripo_invalid_configuration` 且 connect 不写库；vault 不可用/save 失败返回 `tripo_credential_store_unavailable`；新实例从 fake vault 恢复同 ID/region/label 且另一 profile namespace 看不到；disconnect 只删匹配 keyring 条目，env id 返 `tripo_connection_readonly`；错误/DTO/state/log/JSON 扫描无测试密钥
- [x] 2.5 实现公开模块 facade 的 catalog/prepare、余额、usage history 与只读批量查询
  - Scope: `runtime/tripo/index.ts`、`runtime/tripo/module.ts`、`runtime/tripo/account.ts`、`runtime/tripo/types.ts`、`runtime/tripo/errors.ts`、`tests/unit/js/tripo/module-read.test.ts`
  - Out: 不导出内部 mutable store/transport/vault；不添加 Agent/route/UI 接口；不把 usage 条目写进 tasks/catalog 或保存资产；不调用付费接口测试余额/usage；公共 DTO 不得另起同义名
  - Verify: `node node_modules/vitest/vitest.mjs run tests/unit/js/tripo/module-read.test.ts` 退出 0：TypeScript 类型夹具按 D1 引用 `TripoModule/TripoRequest/TripoPreparedView/TripoCatalogView/TripoBalanceView/TripoUsageQuery/Page/TripoBatchTasksView/TripoModuleError`；catalog 无凭据离线、过滤返回同形子集且含30入口/模型/规则；prepare 合法返回 D1 非敏感摘要/解析后 outputDir，非法/缺 model 与 submit 同错且 HTTP0；balance 只 GET 返回 D1 金额字段；usage 正确 camelCase→官方 snake_case 查询、白名单/分页、不落盘/无 prompts/URL，RFC3339/31天/page_size/空或非字符串 cursor 本地零 HTTP，合法 opaque cursor 原样透传官方400归一 `tripo_invalid_request`；queryTasks 仅官方 ID、1–100、返回 tasks/missed 不写库/不探测未知；facade 不导出内部可变依赖

## 3. 任务持久化、结果、恢复与会话

- [x] 3.1 实现任务记录、发布事务字段与崩溃恢复读取
  - Scope: `runtime/tripo/store.ts`、`runtime/tripo/types.ts`、`runtime/tripo/errors.ts`、`tests/unit/js/tripo/store.test.ts`
  - Out: 不存产物副本、缩略图、云资产索引、用户 prompt 原文、API key、Authorization、签名 URL 或上传内容；不新增 home 子根/改 plugin-home；不自行覆盖损坏记录
  - Verify: `node node_modules/vitest/vitest.mjs run tests/unit/js/tripo/store.test.ts` 退出 0：在临时 profile home `state/tripo/tasks/` 原子写读 D5 白名单字段（localRef、可选 remoteTaskId、externalTaskIdLabel、capability/model、脱敏摘要、pollWindowStartedAt/pollPausedReason、remote/raw/localStatus、进度、费用、outcomeKind、inlineData、outputDir/stagingDir/finalDir、publication、错误）；`publication={state:'publishing'|'stored',targetDir,expected:[{role,relativePath,bytes,sha256}]}` 与 `submission_uncertain/stored/completed_inline/download_failed` 往返保真；expected bytes/sha 校验拒绝坏 shape；损坏单文件只报告自身不破坏其它记录；任务 JSON 无测试密钥/签名 URL/临时文件内容；临时工作区运行后 profile home 无模型副本
- [x] 3.2 实现 submit、上传输入解析、按能力过期恢复与提交前记录
  - Scope: `runtime/tripo/module.ts`、`runtime/tripo/inputs.ts`、`runtime/tripo/tasks.ts`、`runtime/tripo/errors.ts`、`tests/unit/js/tripo/tasks.test.ts`
  - Out: 不实现工作区文件下载/结果落盘（3.4）；不重放不确定 POST；不编造取消 API/官方默认 model；不自动为受限过期引用创建隐藏 import/生成任务；不改清单规则
  - Verify: `node node_modules/vitest/vitest.mjs run tests/unit/js/tripo/tasks.test.ts` 退出 0：fake transport/files/temp store 覆盖 D1 `TripoRequest` 信封与 TripoInput 各 kind，本地文件只在 context.workspaceDir 内先经 files.upload 得 token 再 POST，text/URL/file_token/task_id/session ref_image 只按清单传递，非法 kind/逃逸路径零上传/零 POST；POST 前持久化 localRef/staging/final/outputDir、publication=null 与提交记录并返回 queued 视图，不阻塞等待、保存 externalTaskIdLabel；POST 超时/5xx 上游创建恰一次、记录 submission_uncertain 并返回/呈现 `tripo_submission_uncertain` 无自动重提；标准后处理过期+完整本地备份重传提交原目标；retarget/complete/edit-multiview 过期即使有备份返 `tripo_output_expired` details 恢复提示且目标 POST=0，无备份不创建；本地可判非法在计费 POST 前失败
- [x] 3.3 实现后台 reconciler、状态归一化、有界退避、批量刷新与注入下载端口
  - Scope: `runtime/tripo/reconciler.ts`、`runtime/tripo/module.ts`、`runtime/tripo/tasks.ts`、`runtime/tripo/errors.ts`、`runtime/tripo/types.ts`、`tests/unit/js/tripo/reconciler.test.ts`
  - Out: 不实现真实下载/结果落盘（3.4），仅用注入 `TripoDownloadPort.requestDownload(localRef)`；不自动重放创建任务/会话计费写入；不把签名 URL 存为持久结果；不真实 sleep/开真实 timer；不改 Gateway App 生命周期（4.1）；不混同旧内部 expired 与本地过期
  - Verify: `node node_modules/vitest/vitest.mjs run tests/unit/js/tripo/reconciler.test.ts` 退出 0：注入假 clock/random/transport 与 `requestDownload` spy，断言初始1000ms、×1.5、cap5000ms、±20% jitter后边界且不忙轮询；模拟成功任务在同一次 reconcile 内立即调用 `requestDownload(localRef)` 恰一次、在下一 timer 前发生，不等待退避；传输重试仍只用 D2 单套预算；任务创建 timeout/5xx 只一次 POST 且 submission_uncertain 重启不重提；>100已知活跃 ID 分块≤100、tasks/missed归一；queued/running→success、failed/cancelled终态、banned/旧expired→remote failed保留raw；unknown非终态到120000ms→task_status_unknown停自动轮询；活跃超 activePollTimeoutMs默认1800000ms→task_poll_timeout保留真实状态/不下载/不重提；显式 task({refresh:true})/wait 重置并持久化 pollWindowStartedAt/清暂停原因，暂停与窗口跨重启保持；wait(timeoutMs?)缺省30000ms到期返当前视图不算失败；stop/dispose后无timer/在途查询
- [x] 3.4 实现清单驱动结果提取、staging校验、两阶段原子发布、崩溃恢复与全结果夹具
  - Scope: `runtime/tripo/download.ts`、`runtime/tripo/results.ts`、`runtime/tripo/module.ts`、`runtime/tripo/tasks.ts`、`runtime/tripo/types.ts`、`runtime/tripo/errors.ts`、`tests/unit/js/tripo/download.test.ts`、`tests/unit/js/tripo/publish-recovery.test.ts`
  - Out: 不把产物复制到 profile home/包目录/第二模型库；不建缩略图/画廊/收藏/资产索引；不覆盖已有文件；不信任服务端文件名；不把无文件成功当 download_failed 或强行下载；不破坏/删除不匹配的外来目标目录
  - Verify: `node node_modules/vitest/vitest.mjs run tests/unit/js/tripo/download.test.ts tests/unit/js/tripo/publish-recovery.test.ts` 退出 0：downloader 接到3.3注入端口的真实实现，观察 success 后无需下个timer即可完成；table-driven 读取 `tests/fixtures/tripo/official-oracle.json` 与 `responses/*.json`，为全部20个任务逐一断言官方 selector→role 映射、必需/可选产物及 files/data/mixed；必须覆盖 text/image task 的 generated_image_url、四嵌套视图、rig-check/print 纯data、print有/无model、convert zip原样、mesh/uv的 model+可选uv_render、smart mask+seg_model、后处理可选 rendered_image_url及所有其余 capability，不能只靠非空；每文件stream校验字节数/内容SHA256，全部 expected 完整后先持久化 publication=publishing 再一次 rename；多文件第二项网络/磁盘失败与 rename失败→download_failed/final无半套，重试刷新URL成功；注入 rename 成功→写task record stored抛错/重建store/重启，断言见publishing且目标文件bytes/sha匹配则只补记stored、不GET下载/不rename/无第二份目录；targetDir外部已有不匹配内容时保留它并持久化新唯一targetDir；targetDir缺失/staging完整时只重试发布；staging损坏时保download_failed并刷新URL重下；同名/../绝对/保留名只清洗或拒越界；expired与无必需产物区分；profile home无模型副本、DTO/持久记录无签名URL/密钥
- [x] 3.5 封装会话式分割 open/send/get/finish、SSE、会话串行与最终 mask 交付
  - Scope: `runtime/tripo/mask-sessions.ts`、`runtime/tripo/mask-sse.ts`、`runtime/tripo/module.ts`、`runtime/tripo/types.ts`、`runtime/tripo/download.ts`、`runtime/tripo/errors.ts`、`tests/unit/js/tripo/mask-sessions.test.ts`
  - Out: 不把会话放进 submit/通用 reconciler；不自动发送/结束；不重放断流/超时计费消息；不保存未选中mask/图库/签名URL；不改其它视觉/Blender功能；不假设已结束会话可跨重启恢复
  - Verify: `node node_modules/vitest/vitest.mjs run tests/unit/js/tripo/mask-sessions.test.ts` 退出 0：open 接收 D1 `{image:TripoInput,autoAnalyze?}+context`，本地图按 D8 矩阵上传（含几MB WebP/BMP/TIFF→presign），只POST sessions并归一 `TripoMaskSessionView` 全字段；非流 send 四分支严格匹配 `TripoMaskMessageResult`，reply不落文件、limit_reached成功最终mask自动按context staged+发布返回artifact，取消无文件；streaming任意chunk/CRLF/多行data/:ping按序归一 progress+终止事件，最终结果与终止variant一致；abort/timeout/5xx只发一次、会话needsReconcile且返回/呈现 `tripo_session_uncertain` 不重发，随后 get 只GET看到真实结果才清不确定；同session并发send不并行POST（串行或 `tripo_session_busy`），上游previous still running映射retryable busy；finish字段匹配 `TripoMaskFinishView`，正版本成功下载最终mask到workspace staging/哈希核验/原子发布返回artifact，省略/null取消无文件；中间mask短时元数据不写任务JSON/日志；fake clock send默认/可配300000ms及D2预算，所有DTO/日志无测试密钥或签名URL

## 4. Gateway 装配、文档与最终验收

- [x] 4.1 把模块（env+vault）装配为 Gateway App-owned 服务并接入 start/dispose
  - Scope: `runtime/tripo/index.ts`、`runtime/tripo/wire.ts`、`runtime/core/engine/context.ts`、`runtime/core/engine/assemble.ts`、`runtime/core/engine/index.ts`、`runtime/gateway/build.ts`、`runtime/app.ts`、`tests/unit/js/tripo/wire.test.ts`、`tests/unit/js/tripo/lifecycle.test.ts`
  - Out: 不新增 HTTP route/model tool/addon command/plan op/RPC/UI；不写插件设置秘密；不在 build/createApp 构造阶段启动 timer；不改启动/关闭协议外部行为；不导出 Tripo 到 runtime/engine.ts 公共入口
  - Verify: `node node_modules/vitest/vitest.mjs run tests/unit/js/tripo/wire.test.ts tests/unit/js/tripo/lifecycle.test.ts` 退出 0：Gateway 装配在 engine deps 与 App 取同一 TripoModule 实例且公共方法与 D1 类型一致，生产默认注入 OS keyring vault+env，测试注入 fake vault/transport/env 不访问真实 keyring；构造/build 不产生 timer，监听成功写 owner 后 `tripo.start()` 恰一次，listening/start失败回滚 listener/owner不启动后台，stop 在释放其它服务前 await dispose、abort/等待在途下载/对账且幂等，旧disposer不伤新实例，重启先恢复publishing再恢复凭据/任务；无凭据catalog可用、其它认证调用 `tripo_not_connected`；`contracts/derived/counts.json` 仍6/36/239、25/26命令、协议13、路由数不变；`npm run typecheck` 退出0
- [x] 4.2 同步全量模块、公共契约、文件矩阵、OS凭据、生命周期与边界文档
  - Scope: `docs/architecture.md`、`docs/配置参考.md`、`CHANGELOG.md`、`MIGRATIONS.md`、`tests/unit/js/tripo/manifest.test.ts`（仅文档断言如需）
  - Out: 不改 Agent persona/skill/preset/prompt 或加保存位置指令；不把 future UI写成已可用；不宣称OAuth/CLI登录/Webhooks/SSO已实现，不宣称cn已核实；不把usage写成模型库
  - Verify: `node node_modules/vitest/vitest.mjs run tests/unit/js/tripo/manifest.test.ts` 退出0；`npx prettier --check docs/architecture.md docs/配置参考.md CHANGELOG.md MIGRATIONS.md`退出0；文档覆盖 host模块30项全量API、print免费/条件收费、multipart/presign格式矩阵与自动阈值、@napi-rs/keyring独立持久化/每profile一条/env只读优先与connect不抢active/无明文降级、公共错误/引用/DTO入口、D2请求/重试默认预算、App-owned start/dispose、全结果/过期恢复/两阶段原子发布与崩溃补记、usage只账单、无模型库/无提示词，且不含未核实事实
- [ ] 4.3 完成整体验收、打包安装 smoke 与无提示词/无可见表面回归记录
  - Scope: `tests/unit/js/tripo/**`（只允许补测试，不改生产实现/生成物/文档）
  - Out: 不触达算子/Web RPC/UI/模型工具或真实付费 Tripo API；自动测试只用 fake；除打包安装验收可按2.3对真实OS keyring做随机非秘密 dummy smoke并清理外不读真实 keyring；不改期望/放宽断言变绿；不改追踪的生成物/文档/生产代码（可写被忽略的 lib 与 temp/test-artifacts，pack 后生成物必须逐字节无漂移）
  - Verify: 按顺序执行并全部退出0：①`node scripts/gen.mjs --check`；②`node node_modules/vitest/vitest.mjs run tests/unit/js/tripo`（全部单元套件含新 oracle/崩溃/预算）；③`npm run typecheck`；④`npm run gate -- --only lint`；⑤`node scripts/build.mjs all`（直接调用构建脚本，避免 package.json 的 build 前置写模式生成器）。⑥打包安装门：先建 `temp/test-artifacts/tripo-pack`，运行 `npm pack --json --pack-destination temp/test-artifacts/tripo-pack`（prepack 可写 lib/生成物，但随后必须 `node scripts/gen.mjs --check` 与 `git diff --exit-code -- contracts runtime shared docs` 均0，确认无追踪漂移），检查 tarball 含 `package/lib/runtime/tripo/**` 构建产物及 production dependency 声明；创建空目录 `temp/test-artifacts/tripo-pack/install`，执行 `npm install --prefix temp/test-artifacts/tripo-pack/install --ignore-scripts --no-audit --no-fund <npm pack --json 返回的 .tgz 绝对路径>`，用该 prefix 安装后的 Node ESM 路径导入 `@napi-rs/keyring` 与 `lib/runtime/tripo/os-keyring-vault.js`，做随机非秘密 dummy set→get→delete且确认无残留；最后清理临时安装目录/条目并把结果写入验收记录。⑦记录 `contracts/derived/counts.json` 仍6工具/36family/239op/25registered26wire/协议13/既有路由数，工具enum无tripo；`git diff --exit-code "$TRIPO_APPLY_BASELINE" -- skills src/host/skill.ts`退出0；逐个检查 `git log --format=%H "$TRIPO_APPLY_BASELINE"..HEAD` 的每个apply commit `git show --name-only` 路径全部落在对应 task Scope，起点已有 dirty files不归因本次，不把未提交残留当完成；同时确认无 persona/preset/system guidance或“请保存到工作区”的Agent可见文案改动。若pack/安装/原生smoke失败，停下并按design Migration Plan报告选项，不降级明文、不把自动测试改绿冒充通过。

## Workflow follow-up

- 完成实现与验证后按项目 review 流程等待用户决定是否 archive；本 change 只新增 Gateway host 内部模块、正常依赖声明与文档，不生成算子或 UI。
- Agent 算子与 owner UI 分别由独立 change 处理；future UI 只能通过模块 `connections` 使用持久化，不另建 vault；本 change 不创建提示词或技能。
