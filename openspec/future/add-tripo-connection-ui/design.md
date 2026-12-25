# Design — Tripo 连接与任务状态 UI（future）

## Context

本 change 停放于 `openspec/future/`，依赖先实现 `add-tripo-module`（并可参考已完成的算子状态）。现有 Web 接缝：`src/surfaces/web/index.ts` 通过 `connection.rpc.call('/dsh-blender','web',...)` 绑定 RPC；`src/host/web-gateway-rpc.ts` 是 owner-only 固定白名单代理；`src/surfaces/web/settings/**` 已有插件行/Settings 配置页；`src/host/plugin-settings.ts` 明确秘密属于宿主凭据系统，不写插件设置。

`add-tripo-module` 默认接 env 凭据并有 host-only `connections` 接口，持久 owner vault 留给本 future change。OpenAPI 不可枚举 Studio/账户全部模型，产物 7 天过期，且插件已有 future `asset-library-v1` 的本地方向；所以本 UI 只处理连接、免费余额和本模块任务状态，完全放弃模型库/选定引用。

## Goals / Non-Goals

**Goals:**
- owner 可在浏览器安全输入 API key + region、验证、断开、看余额；key 不回传/不落浏览器。
- 复用现有认证 RPC/配置页，不直连 Gateway/Tripo；只读任务进度能区分远端与本地落盘。
- 接口/DTO 稳定，具体 React 审美与布局实现留给前端开发者。

**Non-Goals:**
- 云端/本地模型库、缩略图/画廊、收藏、usage history 资产同步、选择引用、@mention、草稿发送、导入按钮。
- 生成/上传/后期处理表单、OAuth、CLI 登录、账号注册、充值支付、多用户共享。
- 修改 TripoModule 产物默认工作区、Agent 算子/工具、prompt/skill/preset、addon。

## Decisions

### D1. 入口与组件边界

在现有 DSH Blender 插件配置 UI（`plugins.row.config` / `settings.section` 的 Blender 配置面板）里增加一个独立的 `TripoConnectionPanel` 分区/组件，不新开右栏 tab（原右栏动机是模型库，已取消）。新代码放 `src/surfaces/web/tripo/`，拆成纯数据/状态映射 `data.ts` 与展示组件；`src/surfaces/web/index.ts` 只在现有配置组件中挂载它。配色、排版、响应式由前端实现，行为按 spec。

### D2. Owner RPC 与 Gateway 控制接口

浏览器沿用 `connection.rpc.call('/dsh-blender','web',{op,...})`，新增固定 op（名字可沿现有连字符风格）：

| web op | 参数 | 返回（脱敏 DTO） |
| --- | --- | --- |
| `tripo-state` | 无/refresh | `{connections, activeSource, regions, moduleAvailable}`，不含 key |
| `tripo-connect` | `{region:'ov'|'cn', apiKey, label?}` | `{ok:true, connection}` 或结构化错误 |
| `tripo-disconnect` | `{connectionId}` | 更新后的 state；env/不存在/非法 ID 结构化拒绝 |
| `tripo-account` | `{connectionId?}` | 模块 `account()` 的脱敏 balance/frozen/currency/USD 与查询时间 |
| `tripo-tasks` | `{active?,limit?}` | 本模块 `tasks(filter)` 的脱敏 task 列表 |

`src/host/web-gateway-rpc.ts` 的 `WebOp`/`WEB_OPS`/校验分支增加这五个固定名字，逐个校验参数键与类型后代理到 Gateway 单个 owner-only `POST /host/tripo`（body 只允许同一闭集 action）；不接受任意 URL/path/headers。新 route/handler 加入 `contracts/source/routes.json` 与生成物/计数；Gateway handler 只调用注入的 TripoModule，不复制业务。非 owner peer 在 host 与 Gateway 都要拒绝；错误沿用 host RPC `{ok:false,error:{code,message,details:{}}}`，领域错误保真 `tripo_*`。

浏览器 transport 新增对应 `webRpc` op 的类型；数据层 DTO 为纯 JSON，放在共享型模块或由两侧结构类型镜像，禁止把 Gateway 内部 class/secret 类型带进浏览器 bundle。

### D3. 持久凭据由 host 所有，Gateway 只内存持有

host 是 DSH 进程，负责持久 vault；定义 `TripoCredentialVault` 宿主 adapter：优先 DSH 宿主凭据服务，若没有公开可用接口则实现 OS 凭据库 adapter（Windows Credential Manager / macOS Keychain / Linux Secret Service）。**不接受**把 key 写成 profile home JSON、plugin settings 或浏览器存储的降级。若没有可用安全存储，面板如实显示“当前环境无法保存连接”，只保留环境变量连接。

Gateway 的模块只保留内存凭据 store。owner `tripo-connect` 流程：浏览器 → host → Gateway 以一次内存请求传 key，Gateway 用模块免费验证；成功回执只含 sanitized view，然后 host 把 key 存 vault。Gateway 重启时由 host 用受保护的子进程环境注入已保存凭据（不进命令行参数、settings 或日志），模块将其视为 host-managed 持久来源；host 删除后不再注入，并通知 Gateway 清内存。用户自己的 `TRIPO_API_KEY` 属外部只读连接，优先级高于 host-managed；面板显示来源为 env 且断开按钮禁用；两种来源不同时混用。

生产 Gateway spawn 目前只传 `DSH_BLENDER_PLUGIN_CONFIG` 等普通值；实现本 change 时增加专用 host→Gateway secret provisioning adapter，不对模型工具暴露。若未来 DSH 提供更直接的凭据引用/解析 API，可只替换 vault/provision adapter。

### D4. 数据读取与状态模型

面板打开与用户显式刷新时读取 state/account/tasks。任务进度可在分区可见时短轮询 `tripo-tasks`（如约 2s，组件卸载/不可见即停止），不建立新 job、不改变后台 reconciler。UI 状态映射直接用 `TripoTaskView.remoteStatus/localStatus`，不得把 remote success 折叠成完成/已保存；stored 可显示本地可用，download_failed/expired 有明确标签。余额查询失败显示错误或“数据可能过期”，不清成 0。

连接输入用一次性受控 password 输入，提交后立即清空组件 state；不在 console、错误、URL query 或 analytics 里输出 key。region 下拉允许模块报告的可用项；`cn` 若模块 `tripo_region_unavailable`，仍可展示说明但提交得到同一错误不保存。

### D5. 不创建模型库或输入集成

任务视图只有文本/状态，不下载/生成缩略图，不添加 `AssetRef`、mention codec、`conversation.input.dock`、草稿插入或导入按钮。实现中不 import `asset-library-v1` 或其未实现模块；未来若资产库落地，要另立 change 决定是否连接，本 change 不预留引用字段。无生成表单；提交仍只经 Agent tripo ops。

## Risks / Trade-offs

- **宿主凭据 API 未知** → 先查 DSH 公开凭据 seam；不可用则 OS vault adapter；都没有则 UI 只能环境变量，绝不写明文。此选择不改 spec/任务范围以外的行为。
- **Secret 出现在错误/日志** → 专用 redact 测试扫描 RPC/日志/状态/DOM；错误 never echo input key；连接响应只白名单字段。
- **Gateway 重启/子进程环境泄露** → 用继承环境或受控通道，不放 argv；只注入已保存的 active 连接；任务/日志不记录环境。
- **轮询刷屏/泄漏计时器** → 仅面板可见时轮询，卸载/切换取消；错误不盲目立即重试风暴。
- **UI 漂移成资产库/生成台** → spec 明确非目标和 RPC 闭集；测试无 usage history/asset/mention/upload 调用。
- **路由计数漂移** → 单一 routes/contracts 源重新生成，更新派生计数不是手改。

## Migration Plan

本 change 当前只停放在 `openspec/future/add-tripo-connection-ui/`；等 `add-tripo-module`（以及可选算子）落地后，由用户明确要求移回 `openspec/changes/` 再 apply。纯新增 UI/owner route/凭据 adapter，不需要迁移旧 Premium 设置。停用 UI 只需删新增组件/RPC 分支并清理 owner vault；env 凭据和工作区文件不受影响。

## Open Questions

- 前端视觉设计（配色/排版/组件）由另一位开发者决定，不影响本规格/任务的可观察结果。
- 持久 vault 首选 DSH 凭据服务还是 OS keyring、以及其依赖形态，在激活 apply 时根据当时 DSH 公共接口确定；行为和“不可用不落明文”的约束已固定。
