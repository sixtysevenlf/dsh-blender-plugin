# Proposal — Tripo 连接与任务状态 UI（future）

> 已停放于 `openspec/future/add-tripo-connection-ui/`：本 change 只写规划、不实现，也不属于当前 active apply 队列。

## Why

直连 API 采用 API key + Tripo Region，且密钥不应由 Agent 代填或进入聊天记录，需要一个 owner 人工入口完成连接。经核对，OpenAPI 不能枚举 Tripo Studio 云端模型库，生成结果又只保留 7 天；原“在侧栏浏览云端模型并选中引用”的想法已取消，避免与 `openspec/future/asset-library-v1` 的本地资产库职责冲突。Agent 生成的文件默认直接进入工作区，不需要新的资产库或提示词。保留一个未来可做的**连接与任务状态面板**：让用户安全登录、看余额与进度；视觉设计留给前端开发者。

## What Changes

- 在 DSH Web 的 owner-only 入口增加 Tripo 连接面板（可挂现有插件配置区/右栏 slot）：显示已连接/未连接、region、脱敏来源、余额与冻结 credits；提供 region `ov`/`cn` 单选与一次性 API key 输入、连接、断开、刷新余额。
- 浏览器只调用现有已认证的 `/dsh-blender` host RPC，由 host 固定白名单代理到 Gateway 的 Tripo owner 接口；浏览器不直连 Gateway/Tripo，不 localStorage 存 key，不从 host 回读完整 key。连接请求只在内存中传给 host 凭据 adapter，校验成功才持久化；所有错误/日志脱敏。
- 面板只读展示本模块记录的当前/最近任务（capability、进度、远端状态、本地 stored/download_failed/expired、credits/cost），用于知道生成是否完成/文件是否落盘。**不列出云端账户资产，不提供本地缩略图/画廊、收藏、选择引用、发送给 Agent 或模型库入口。**
- 不提供生成表单（提交由 Agent 算子负责），不改 Agent prompt/skill/preset，不新增 mention codec 或输入框 dock。
- 持久化 owner 凭据由本 change 实现：先确认 DSH 宿主凭据 seam；若公开接口不可用，使用 OS 凭据库适配器，失败则如实不可保存，绝不降级到插件 settings/任务 JSON/明文日志。模块接口与 Agent 算子不变。

## Capabilities

### New Capabilities

- `blender/tripo-connection-ui`: Tripo 的 owner-only 连接/余额/任务进度面板、凭据输入与脱敏展示、host RPC 数据契约及对无模型库/无 mention/无 prompt 的约束。

### Modified Capabilities

（无。新 UI 独立成能力；复用既有 owner web RPC、插件配置页与任务/网关认证行为，不改其规格。）

## Impact

- **未来实现**：`src/surfaces/web/**` 新增 Tripo 连接/任务状态视图与数据层；`src/host/web-gateway-rpc.ts` 固定白名单增加 `tripo-*` owner 操作；Gateway 增加对应的 owner-only Tripo 控制接口；`runtime/tripo/**` 接入 host 凭据 broker/vault；契约测试覆盖非 owner 拒绝、key 不回显、state 在重启后保存。
- 可能扩展现有 Web host RPC 或 `/host` 路由；若新增 route/handler 必须更新 `contracts/source/routes.json` 与派生计数/文档，不修改 addon 命令/模型工具/plan op 集合。
- 本 change 不修改生成产出位置：模型/图像仍由 `TripoModule` 默认写当前工作区。无云/本地模型库，无资产引用/发送给 Agent，无 OAuth，无 prompt/skill/preset 修改。
- 目前是 future 规划，不修改前端、凭据存储或任何产品代码；实施前先由用户把 change 移回 active。
