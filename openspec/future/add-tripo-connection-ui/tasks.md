# Tasks — Tripo 连接与任务状态 UI（future）

> 停放说明：本文件是 future 规划，不进入当前 apply。激活前由用户移回 `openspec/changes/`。依赖 `add-tripo-module` 已实现；每个 tracked task 可独立提交，只改 `Scope` 并遵守 `Out`。自动测试不创建付费任务，只用 fake module/vault/RPC。

## 1. 共享 DTO、owner RPC 与 Gateway 控制接口

- [ ] 1.1 定义 Tripo UI 的纯 JSON DTO、固定 action 与类型投影
  - Scope: `shared/protocol/tripo-ui.ts`、`src/surfaces/web/data/transport.ts`、`tests/unit/js/tripo/ui-types.test.ts`
  - Out: 不引入 React/Node 专属类型到浏览器共享 DTO，不把凭据/Authorization 放进返回类型，不定义生成/上传/usage history/asset library/mention 字段或 action
  - Verify: `npm run typecheck` 退出 0；`node node_modules/vitest/vitest.mjs run tests/unit/js/tripo/ui-types.test.ts` 退出 0，断言 action 仅为 state/connect/disconnect/account/tasks，view 仅白名单脱敏字段，Transport WebRpcOp 接受新操作
- [ ] 1.2 在 Gateway 增加 owner-only Tripo 控制接口
  - Scope: `runtime/http/host/tripo.ts`、`runtime/http/host/routes.ts`、`runtime/http/routes.generated.ts`、`runtime/core/dispatcher/routes.generated.ts`（若该投影也随声明更新）、`contracts/source/routes.json`、`runtime/tripo/ui-service.ts`、`tests/unit/js/tripo/ui-gateway.test.ts`
  - Out: 不新增模型工具/plan op/addon command，不把端点暴露给非 owner，不调用生成/上传/usage history，不复制模块校验/轮询逻辑；生成物由生成器改写
  - Verify: `node scripts/gen.mjs && node scripts/gen.mjs --check` 退出 0；`node node_modules/vitest/vitest.mjs run tests/unit/js/tripo/ui-gateway.test.ts` 退出 0；用 fake TripoModule 断言 owner 的 state/account/tasks 调用对应只读方法、connect 先验证并返回脱敏连接、disconnect 只接受 host-managed ID；非 owner 被拒且无模块调用；未知 action/额外字段/invalid region 返回 invalid_params；创建任务/usage history 调用数为 0
- [ ] 1.3 扩展 host owner-only web RPC 白名单并代理 Tripo 控制接口
  - Scope: `src/host/web-gateway-rpc.ts`、`src/host/virtual-gui-permission.ts`（仅若 handler 接线需要）、`tests/unit/js/tripo/ui-rpc.test.ts`
  - Out: 不接受任意 route/method/URL，不旁路 owner 检查，不把原始 Gateway client 暴露给浏览器，不改其它 web op 行为
  - Verify: `node node_modules/vitest/vitest.mjs run tests/unit/js/tripo/ui-rpc.test.ts` 退出 0；覆盖五个固定 op 参数白名单并仅代理到 `/host/tripo` 闭集 action，owner 成功、非 owner/extra field/未知 op 在联系 Gateway 前或 Gateway 处拒绝，错误经统一 `{ok:false,error:{code,message,details:{...}}}` 保留 `tripo_*`，`switch_in_progress` 不误报 gateway_unreachable

## 2. 宿主凭据保存与 Gateway 内存 provision

- [ ] 2.1 实现宿主持久凭据 vault 与可替换安全 adapter
  - Scope: `src/host/tripo-credential-vault.ts`、`tests/unit/js/tripo/ui-vault.test.ts`、`package.json`、`package-lock.json`（仅确需 OS keyring 依赖时）
  - Out: 不写 plugin settings、profile home JSON 或浏览器存储；不在无安全存储时静默写明文；不实现 OAuth；不把 key 写命令行参数
  - Verify: `node node_modules/vitest/vitest.mjs run tests/unit/js/tripo/ui-vault.test.ts` 退出 0；用注入 fake secure backend 验证 set/resolve/delete 只经抽象端口；backend 不可用/写入失败返回结构化 `tripo_credential_store_unavailable` 且磁盘/日志无 key；若引入原生依赖，`npm run build`/`npm test` 的对应安装验收通过并在依赖清单中固定来源
- [ ] 2.2 把持久凭据安全 provision 到 Gateway 内存并支持重启/断开
  - Scope: `src/host/tripo-credential-vault.ts`、`src/host/backend/spawn.ts`、`src/host/supervisor-wiring.ts`、`src/host/profile-lock.ts`（仅若 owner 启动接线需要）、`runtime/tripo/credentials.ts`、`runtime/tripo/production.ts`、`tests/unit/js/tripo/ui-provision.test.ts`
  - Out: 不把 key 放进 `DSH_BLENDER_PLUGIN_CONFIG`、argv、日志、任务 JSON 或普通 profile 文件；不让 env 用户连接可被 UI 修改/删除；不改公开 TripoModule 接口或 Agent 算子
  - Verify: `node node_modules/vitest/vitest.mjs run tests/unit/js/tripo/ui-provision.test.ts` 退出 0；fake spawn 断言保存的凭据在启动时经专用受控环境/内存 provision 进入模块，不出现在 argv/plugin config/log；Gateway 重启后恢复 host-managed 连接；断开后清内存且下次启动不注入；外部 `TRIPO_API_KEY`+`TRIPO_REGION` 优先且只读，store 失败不产生伪连接
- [ ] 2.3 完成 connect/disconnect 的顺序与回执脱敏集成
  - Scope: `src/host/web-gateway-rpc.ts`、`src/host/tripo-credential-vault.ts`、`runtime/tripo/ui-service.ts`、`tests/unit/js/tripo/ui-connect.test.ts`
  - Out: 不先保存后验证，不回传完整/可逆 key，不在错误中回显输入，不改余额查询为收费请求，不添加账号注册/充值
  - Verify: `node node_modules/vitest/vitest.mjs run tests/unit/js/tripo/ui-connect.test.ts` 退出 0；合法连接仅验证通过后写入 vault，响应无 key；验证失败 vault 无新条目；disconnect 删除 vault 并清 Gateway 内存；并发两次 connect/disconnect 串行且有确定终态；全程日志/RPC/持久化不含测试密钥

## 3. Web 数据层与连接/任务状态面板

- [ ] 3.1 实现 Tripo Web 数据层、可见性轮询与错误/余额状态映射
  - Scope: `src/surfaces/web/tripo/data.ts`、`src/surfaces/web/tripo/types.ts`、`src/surfaces/web/tripo/state.ts`、`tests/unit/js/tripo/ui-data.test.ts`
  - Out: 不持有 API key 持久状态，不硬编码 Gateway 端口/直接 fetch，不把 remote success 当 stored，不把余额失败显示为 0，不添加模型库/usage history/资产/mention 方法
  - Verify: `node node_modules/vitest/vitest.mjs run tests/unit/js/tripo/ui-data.test.ts` 退出 0；fake transport 覆盖 state/refresh、连接输入只用一次、错误保真、余额失败保留上次时间并标陈旧、任务映射 remote/local 状态与 download_failed/expired；轮询只在组件可见时调度，卸载/不可见后无 timer；可调用 op 集合仅五个且无生成/上传/usage history/资产/mention
- [ ] 3.2 实现并挂载 Tripo 连接与任务状态面板
  - Scope: `src/surfaces/web/tripo/connection-panel.ts`、`src/surfaces/web/tripo/index.ts`、`src/surfaces/web/settings/config-page.ts`（或实际共享配置组件）、`src/surfaces/web/index.ts`、`tests/unit/js/tripo/ui-panel.test.ts`
  - Out: 不新建右栏模型库/缩略图/画廊/收藏/发送引用/dock/mention，不做生成/上传/导入表单，不改视觉规范之外的其它设置卡，不改 Agent prompts/skills/presets，不直连网络
  - Verify: `node node_modules/vitest/vitest.mjs run tests/unit/js/tripo/ui-panel.test.ts` 退出 0；在 jsdom/fake WebCtx 中渲染 panel，owner 填 region+password 提交调用 connect 且 state 立即清空密码、成功后显示脱敏连接与余额；错误显示且输入不清为空成功态；env 连接断开按钮禁用；余额/任务状态准确；无模型库/生成/上传/mention/发送 Agent 控件，不使用 localStorage/sessionStorage/cookie，不输出 console key；`npm run typecheck` 退出 0
- [ ] 3.3 验证真实 Web 接缝的 owner 认证、卸载清理与无泄漏
  - Scope: `tests/unit/js/tripo/ui-rpc.test.ts`、`tests/unit/js/tripo/ui-panel.test.ts`、`tests/unit/js/tripo/ui-data.test.ts`
  - Out: 不改生产实现；若发现缺陷回对应任务修，不通过放宽 owner/secret 断言变绿；不调用真实 Tripo 付费任务
  - Verify: `node node_modules/vitest/vitest.mjs run tests/unit/js/tripo/ui-rpc.test.ts tests/unit/js/tripo/ui-data.test.ts tests/unit/js/tripo/ui-panel.test.ts` 退出 0；断言连接 RPC scope disposal 清绑定后操作禁用并显示不可用，旧 scope 不解除新绑定；非 owner/任意 route 均拒绝；逐项扫描 fake DOM、logs、RPC payload 与存储无测试密钥/Authorization；任务轮询卸载后停止

## 4. 文档与验收

- [ ] 4.1 更新 Tripo 连接 UI 文档、计数与变更记录
  - Scope: `docs/architecture.md`、`docs/操作教程.md`、`docs/配置参考.md`、`CHANGELOG.md`、`tests/unit/js/tripo/ui-docs.test.ts`
  - Out: 不写云端/本地模型库、选定引用、生成表单或 OAuth 已支持；不写“请保存到工作区”等 Agent 提示；不修改 prompt/skill/preset；计数/路由文档消费派生值
  - Verify: `node node_modules/vitest/vitest.mjs run tests/unit/js/tripo/ui-docs.test.ts tests/unit/js/contract/docs-bilingual.test.ts` 退出 0；文档说明 owner-only API key+region 连接、env 只读、余额免费、任务状态仅本模块本地记录、无模型库/mention/生成表单，及宿主凭据存储失败不降级明文；`npx prettier --check docs/architecture.md docs/操作教程.md docs/配置参考.md CHANGELOG.md` 退出 0
- [ ] 4.2 执行本 future change 的整体验收
  - Scope: `tests/unit/js/tripo/**`、`tests/unit/js/contract/**`（只补测试断言，不改生产/生成物）
  - Out: 不发真实付费/扣费请求，不修改模型工具/算子来让测试变绿，不以纯单测冒充实机凭据服务已可用；若实际宿主凭据不可用按 spec 显示不可保存并注明限制
  - Verify: `node scripts/gen.mjs --check` 退出 0；`node node_modules/vitest/vitest.mjs run tests/unit/js/tripo tests/unit/js/contract` 退出 0；`npm run typecheck` 退出 0；`npm run gate` 退出 0；记录生成后的路由/契约计数与 UI 测试结果，证明浏览器无直连 Gateway/Tripo、无 key 回显/落盘、无新增模型库/mention/prompt/生成表单

## Workflow follow-up

- 保持 `openspec/future/add-tripo-connection-ui/` 停车，直到用户明确要求实现；激活时移回 `openspec/changes/`。
- 若届时要接资产库/模型库、生成台或 mention，另立 change；本 change 不预埋。
