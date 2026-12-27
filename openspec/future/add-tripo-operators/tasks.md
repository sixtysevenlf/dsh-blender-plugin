# Tasks

> 执行约定：每条 tracked task 可独立提交，只改该条 `Scope` 的路径并遵守 `Out`。先落失败用例再改实现/生成器；生成物只能由生成器改写。自动测试只用 fake transport/fake module，不发真实 Tripo 请求。前置：`add-tripo-module` 已实现且 `TripoModule.prepare` 可用。

## 1. Catalog、策略与派生契约

- [ ] 1.1 把能力清单投影为 `tripo_*` catalog 与 tools enum
  - Scope: `contracts/source/catalog.json`、`contracts/source/tripo.json`（仅新增投影元数据如需）、`scripts/gen/tripo.mjs`、`scripts/gen/catalog.mjs`、`scripts/gen/tools.mjs`、`scripts/gen.mjs`、`runtime/catalog/data.generated.ts`、`shared/protocol/tool-surface.generated.ts`、`tests/unit/js/tripo/ops-catalog.test.ts`
  - Out: 不手写第二份任务 capability/op 名清单，不改 Python dispatch `contracts/derived/ops.json`，不新增模型工具/addon command/HTTP route，不手改 generated
  - Verify: `node scripts/gen.mjs && node scripts/gen.mjs --check` 退出 0；`node node_modules/vitest/vitest.mjs run tests/unit/js/tripo/ops-catalog.test.ts` 退出 0，断言 catalog 有 tripo family、六个只读控制名、`tripo_import` 与清单中每个任务 capability 的 `tripo_<capability>`，生成 enum/公开名/工具 catalog 完全对拍且不含退役能力；工具仍为 6，Python ops 表无 Tripo 任务 op
- [ ] 1.2 声明 host-effect 类别与 Tripo 稳定错误码并生成共享投影
  - Scope: `contracts/source/op-policy.json`、`contracts/source/errors.json`、`scripts/gen/op-policy.mjs`、`scripts/gen/errors.mjs`、`scripts/gen.mjs`、`shared/protocol/op-policy.generated.ts`、`shared/protocol/failure-codes.generated.ts`、`tests/unit/js/tripo/ops-policy.test.ts`
  - Out: 不把可计费 op 放进 readOnlyOps/hostLocalOps/sessionFreeOps；不手改 generated；不改现有 vision/普通写集合语义；不实现 transport/错误业务逻辑
  - Verify: `node scripts/gen.mjs && node scripts/gen.mjs --check` 退出 0；`node node_modules/vitest/vitest.mjs run tests/unit/js/tripo/ops-policy.test.ts` 退出 0，断言 `PLAN_HOST_EFFECT_OPS` 恰为 manifest 任务 op 集合、与所有只读集合和 `PLAN_SESSION_READ_OPS` 互斥、每个名字存在 catalog、只读控制 op 在 host-local/session-free 只读集合、`tripo_import` 为普通写，所有 Tripo 对外错误码在生成表且 stage/retryable/fix 完整
- [ ] 1.3 从声明重算 catalog/counts 与公共契约夹具
  - Scope: `contracts/derived/counts.json`、`scripts/sync_counts.mjs`（如计数需要随新家族调整）、`scripts/checks/contracts.mjs`、`tests/fixtures/public-contract.json`、`tests/unit/js/tripo/ops-counts.test.ts`
  - Out: 不写死 36/239 或手工新总数；不改 tools/addon/route/protocol 声明；不放宽契约检查掩盖手写常量
  - Verify: `node scripts/gen.mjs` 后 `node scripts/sync_counts.mjs` 可按声明幂等重算；`node node_modules/vitest/vitest.mjs run tests/unit/js/tripo/ops-counts.test.ts` 退出 0，断言 counts 的 families/ops 等于运行时 PLAN_CATALOG，工具 6、25/26 命令、protocol 13、addon 2.1.1 与既有路由计数不变，public fixture 与运行时 catalog/enum 一致；变更一个 manifest 条目时测试能检出未更新的夹具

## 2. 薄算子与费用确认

- [ ] 2.1 实现只读 Tripo 控制算子的 host adapter
  - Scope: `runtime/tripo/operators.ts`、`runtime/tripo/ops/read.ts`、`runtime/tripo/ops/types.ts`、`tests/unit/js/tripo/ops-read.test.ts`
  - Out: 不直接 import/fetch Tripo HTTP，不复制任务轮询/状态机，不申请会话或写租约，不返回 key，不做模型库/usage history 浏览
  - Verify: `node node_modules/vitest/vitest.mjs run tests/unit/js/tripo/ops-read.test.ts` 退出 0；用 fake TripoModule 断言 status/catalog/balance/task_get/task_list/wait 委托正确方法，catalog 无凭据可用，wait 有界超时返回当前状态，任务列表只来自模块 `tasks()`，无创建/上传调用，任何输出无秘密且无 asset/library/mention op
- [ ] 2.2 为每个 manifest 任务 capability 生成薄提交算子与确认门
  - Scope: `runtime/tripo/operators.ts`、`runtime/tripo/ops/submit.ts`、`runtime/tripo/ops/types.ts`、`tests/unit/js/tripo/ops-submit.test.ts`
  - Out: 不新增每能力手写 HTTP/校验/默认值；不直接调用模块 `submit` 绕过确认；不缓存确认；不把无 confirm 回执制造成任务；不修改模型规则
  - Verify: `node node_modules/vitest/vitest.mjs run tests/unit/js/tripo/ops-submit.test.ts` 退出 0；遍历 manifest 每个任务 capability 都有同一 adapter 生成的入口；合法无 confirm 时 `prepare` 被调用、`tripo_confirmation_required` 含归一化摘要且 submit/网络为 0；非法请求返回模块 prepare 的参数错误而非确认；`confirm:true` 时 submit 恰一次并保留任务视图，模块返回率限/余额/不确定错误原样透传；静态断言 adapter 不 import transport/fetch/凭据实现
- [ ] 2.3 实现受限的 `tripo_import` Blender 写适配
  - Scope: `runtime/tripo/operators.ts`、`runtime/tripo/ops/import.ts`、`runtime/tripo/ops/types.ts`、`tests/unit/js/tripo/ops-import.test.ts`
  - Out: 不新增/重写网格加载器，不接受任意路径/URL，不在导入中调用 Tripo 创建/下载，不跳过 session/lease；如确需 Python helper，仅复用既有导入入口并另记 Scope 后再做
  - Verify: `node node_modules/vitest/vitest.mjs run tests/unit/js/tripo/ops-import.test.ts` 退出 0；用 fake module/fake importer 断言只接受本地 `stored` 任务引用及合法 artifact role，默认选主模型，任意外部路径/URL/download_failed/expired 返回 `tripo_artifact_unavailable` 或 `tripo_invalid_request` 且 importer 调用为 0；成功把模块返回的精确本地文件交给既有 importer 并回传对象/引用，期间 Tripo HTTP 调用为 0

## 3. host/Gateway 门禁与接线

- [ ] 3.1 在共享生成策略和 /plan 门控中实现 host-effect
  - Scope: `shared/protocol/op-policy.generated.ts`（生成）、`runtime/http/middleware.ts`、`runtime/catalog/logic.ts`（如分类消费需要）、`src/tools/op/plan.ts`、`src/tools/op/read-only.ts`、`tests/unit/js/tripo/ops-gate.test.ts`
  - Out: 不手工改 generated payload，不改写只读/host-local/session-read/普通写 gate 语义，不给 host-effect 发 write_scope 或 Blender lease，不通过放宽所有 op 的 gate 实现
  - Verify: `node scripts/gen.mjs --check` 退出 0；`node node_modules/vitest/vitest.mjs run tests/unit/js/tripo/ops-gate.test.ts` 退出 0；无任何会话时合法已确认提交 op 得到 hostEffect=true/readOnly=false/needsSession=false、不附 write_scope、通过 session/lease 门到达 stub adapter；host planRequestBody 不发 write_scope；只读 tripo op、vision、普通 audit 读与 material 写/`tripo_import` 的门禁结果保持原契约
- [ ] 3.2 把 Tripo operators 接入 plan dispatch 与 Gateway 装配
  - Scope: `runtime/tripo/operators.ts`、`runtime/tripo/ops/index.ts`、`runtime/core/plan-dispatch.ts`、`runtime/core/engine/assemble.ts`、`runtime/core/engine/context.ts`、`runtime/gateway/build.ts`、`tests/unit/js/tripo/ops-integration.test.ts`
  - Out: 不把 Tripo 导出到公开 `runtime/engine.ts` 门面，不新增 HTTP 路由/工具/addon 命令，不改 module transport/存储/下载，不接入真实凭据 UI
  - Verify: `node node_modules/vitest/vitest.mjs run tests/unit/js/tripo/ops-integration.test.ts` 退出 0；以 fake TripoModule 经真实 plan dispatch/Gateway 请求断言 catalog/status 可无 Blender 调用、合法任务无 confirm 零提交、confirm:true 提交且结果返回任务引用、`tripo_import` 在未授权时被普通写 gate 拒绝而合法会话可调用 stub importer，未知 Tripo 名给最近邻，其它 op 回归；`npm run typecheck` 退出 0

## 4. 文档、公开文案与最终回归

- [ ] 4.1 同步 Tripo 算子文档、计数展示与帮助文案
  - Scope: `docs/architecture.md`、`docs/操作教程.md`、`CHANGELOG.md`、`tests/unit/js/tripo/ops-docs.test.ts`、`tests/unit/js/contract/docs-bilingual.test.ts`（仅必要同步）
  - Out: 不修改 Agent persona/skill/preset/system prompt，不写保存位置提示或“已支持 OAuth/云模型库”；不手写与 counts.json 不一致的 family/op 总数
  - Verify: `node node_modules/vitest/vitest.mjs run tests/unit/js/tripo/ops-docs.test.ts tests/unit/js/contract/docs-bilingual.test.ts` 退出 0；文档列出 Tripo family/控制算子、manifest 投影任务能力、`confirm:true` 费用确认、host-effect 与普通导入边界、产物由模块默认写工作区且无模型库/提示词注入；文档展示的计数来自最新 counts；`npx prettier --check docs/architecture.md docs/操作教程.md CHANGELOG.md` 退出 0
- [ ] 4.2 执行算子层整体验收
  - Scope: `tests/unit/js/tripo/**`、`tests/unit/js/contract/**`（只补测试断言，不改生产/生成物；实现问题回对应任务）
  - Out: 不访问真实 Tripo/不消耗 credits，不修改模型工具契约去让测试变绿，不将未跑的 E2E 写成通过
  - Verify: `node scripts/gen.mjs --check` 退出 0；`node node_modules/vitest/vitest.mjs run tests/unit/js/tripo tests/unit/js/contract` 退出 0；`npm run typecheck` 退出 0；`npm run gate` 退出 0；记录生成后的 `counts.json`（工具仍 6、协议/命令/路由不变，families/ops 为新派生值）、工具 enum 含所有 `tripo_*`、工作区无真实生成/测试残留

## Workflow follow-up

- 完成 apply/verify 后由用户决定是否 archive；本 change 不改 UI，也不写任何 Agent prompt/skill。
- 连接/凭据/任务状态 UI 由 future change 另行接 owner RPC；本 change 只暴露其所需模块控制接口给 host，不暴露给 Agent。
