# Proposal — Tripo 官方 API v3 host 深模块

## Why

仓库在 v3.0 删除了只能经旧 Premium 代理使用的 Tripo，当前没有 Tripo 运行时。Tripo 官方现在提供 v3 OpenAPI、官方 SDK 和 API key 直连；先把认证与安全持久保存、模型约束、全部可调用 API、异步任务、会话式交互、文件、账户与失败语义收进一个 Gateway host 侧深模块，后续 Agent 算子与 owner UI 才能只调用稳定接口，不各自重复写 HTTP 或保存凭据。

官方 REST API 不替客户端保存 key，也不提供可直接复用的登录凭据库；官方 CLI 的设备码登录与自有 profiles 是 CLI 产品行为，不是本模块要依赖或读取的接口。由于 UI change 仍停放在 future，本模块自身必须把 owner 提供的 API key 安全保存下来，才能在没有 UI 时完成真实可恢复的连接。

## What Changes

- 新增 **`TripoModule` Gateway host 内部深模块**（`runtime/tripo/`），直接调用 Tripo 官方 v3 REST；不恢复 Premium、不依赖 `tripo-cli`、不把 Tripo 写进 Blender addon。对后续算子层和 future owner UI 只暴露窄接口，隐藏认证、参数校验、文件上传、轮询、下载、错误归一化与任务恢复。
- **全量包装官方文档中所有可调用 REST 操作**（以 2026-12-23 核对的文档为清单快照）：20 个异步任务提交端点（H/P 系列 text/image/multiview→3D、image→splat、四种图像生成、texture/convert/import、rig-check/rig/retarget、segment/complete/decimate/smartsegment/UV、**3D 打印检查与修复 `POST /mesh/print-autofix`**）、4 个会话式分割操作（创建、发消息含非流式/SSE、读取、结束结算）、单个与批量任务查询、小文件 multipart 与大文件预签名上传（含直传 PUT 流程）、余额与 usage history。Webhooks/SSO/充值等 Console 或 CLI 专属能力没有公开可调用 REST 操作，不包装其 UI/接收服务。
- **登录只处理 API key + Tripo Region**：接受 `ov` / `cn` region 与对应 API key，仅用官方 `Authorization: Bearer`；不实现 OAuth、浏览器设备码或读取 CLI 凭据。`ov` 使用已核实官方 base；`cn` 在核实独立 base 前 fail-closed `tripo_region_unavailable`，不把 cn key 发往 ov。
- **凭据由本模块拥有并安全持久化**：模块在 Gateway 进程内定义可注入 `TripoCredentialVault` 端口，生产 adapter 使用 OS 凭据库（推荐并拟引入 `@napi-rs/keyring` `2.1.3` production 依赖）。每个 profile 保存一条 region/key/标签/连接 ID；`connect` 先用免费账户接口验证，成功后才保存；重启恢复、断开删除、替换失败保留旧连接。环境变量 `TRIPO_API_KEY` + `TRIPO_REGION` 只读且优先；库不可用时如实报告 `tripo_credential_store_unavailable`，绝不降级写明文、插件 settings、任务 JSON 或自制弱加密文件。future UI 只调用模块 connections，不保存第二份。
- **任务输入、结果与状态按能力声明**：带版本的能力/API 清单驱动参数、模型兼容、输入规则、输出映射与收费属性；不同任务可返回模型/预览/多图/mask/内联检查数据，不能只假设 `model_url`。过期任务仅在目标能力官方接受 `file_token` 且本地备份仍在时自动重传；retarget 等仅接受特定 `task_id` 的能力明确返回过期与恢复提示，不伪造直接重传，也不偷偷创建额外任务。纯数据成功进入 `completed_inline`，不强行下载。
- **严格异步与诚实副作用**：`submit` 立即返回任务引用；后台 reconciler 由 Gateway App 所有并负责启动/停止，约 1 秒起步、有上限与抖动的退避，观察成功立即唤醒下载；重启从持久记录恢复。任务创建/会话变更等计费写入只在明确安全的 HTTP 429 语义下有界重试；网络错误、超时或 5xx 记 `submission_uncertain`，不自动重新 POST。只读 GET 与只读批量查询等安全读取可按 `Retry-After`/退避重试；旧 `banned`/`expired` 与未知远端状态按官方兼容规则归一化。
- **任务状态与产物分开**：持久化最小任务记录以支持重启恢复、对账和防自动重放；成功后把全部声明的产物先写任务 staging，全部完成后原子发布到调用方指定目录，未指定用调用上下文当前工作区；多文件失败不暴露部分最终产物，不覆盖已有文件。不在插件 home 建模型库、不保存第二份长期副本，不增加云/本地模型浏览、收藏、同步、选择引用或 @mention。usage history 仅用于按 key 的用量/账单对账，只有成功任务计费元数据，不保存为资产或本地任务库。
- **无提示词/行为注入**：不新增或修改 Agent persona、skill、preset、system guidance，也不写“请保存到工作区”等提示；默认目录由模块调用参数和上下文处理。

## Capabilities

### New Capabilities

- `blender/tripo-module`: Gateway host 侧 Tripo v3 全量 API 深模块，包括安全持久凭据、版本化 API 清单、全部任务/会话/文件/查询/账户能力、输入输出归一化、任务恢复、工作区原子落盘与失败语义。

### Modified Capabilities

（无。本 change 只新增 host 内部能力并装配到 Gateway；不改模型工具、算子 catalog、HTTP 路径、plugin-home 布局或 Web UI。后续 change 再投影为 Agent 算子和 owner UI。）

## Impact

- 新增 `runtime/tripo/**`、`contracts/source/tripo.json` 与生成投影/单测；模块作为 App-owned 服务装配到 Gateway runtime（含 `runtime/app.ts` 生命周期释放），但不注册任何新模型工具或 `blender_op` 算子，不改变当前 6 工具、36 family / 239 op、25/26 addon 命令、HTTP 路由或协议计数。
- 任务元数据与可选 staging 引用只写当前 profile home 既有 `state/tripo/`；最终产物只写调用方/当前工作区，不进入 npm 包、Blender 安装目录或 profile home 长期模型库。
- 新增 production 依赖 `@napi-rs/keyring`（MIT，N-API 预编译包）及 lockfile；OS 凭据库不可用不阻止 env-only/catalog 使用。密钥只在 OS 凭据库与服务进程内存，不存在宿主→Gateway 明文发放流程。原有“不引入原生依赖/持久 vault 留 UI”的方案被本提案替代。
- 文档：更新架构、配置参考、CHANGELOG、MIGRATIONS 中的 Tripo 全量模块、OS 凭据库、env 优先、工作区产物与无模型库边界；不添加 Agent 可见提示词。
