# Tasks

> 同一时刻执行一个任务。每项新增行为先提交失败测试，再提交实现。任务状态只更新本变更对应行，原建模变更独立验收。测试用临时文件仅放在项目内忽略目录。所有自动试验不得请求付费模型或操作用户工程。

## 1. 原生身份和私有传递

- [x] 1.1 核对直属 spawn 的活跃身份与降权
  - Scope: src/host/native-delegation.ts、src/host/exec-context.ts、src/plugin.ts、tests/unit/js/native-delegation.test.ts、openspec/changes/bind-native-agent-delegation/tasks.md
  - Out: 不改 Gateway、Host 内核或预设，不用字符串声称亲属关系，不把原始子会话标识替换为父标识
  - Verify: node node_modules/vitest/vitest.mjs run tests/unit/js/native-delegation.test.ts tests/unit/js/caller-identity.test.ts 退出 0。核对直属一层、早期创建、无来源、错误根、不同对象、冷恢复、孙级、注销和卸载。两端另用真实宿主试验交叉核对生命周期。
- [x] 1.2 将请求绑定到插件自管的进程通道
  - Scope: src/host/native-delegation.ts、src/host/backend/delegation-channel.ts、src/host/backend/spawn.ts、src/contracts/exec-context.ts、src/contracts/tool.ts、src/gateway-client/index.ts、runtime/app.ts、runtime/gateway.ts、runtime/http/router.ts、runtime/http/delegation-channel.ts、runtime/core/sessions/native-delegation.ts、runtime/core/sessions/types.ts、tests/unit/js/delegation-channel.test.ts、tests/integration/js/delegation-channel.test.ts、openspec/changes/bind-native-agent-delegation/tasks.md
  - Out: 不新增公开 HTTP 路由、用户配置或模型身份参数，不改变无证明路径的权限，不泄露凭据或请求证明，不写生成物
  - Verify: node node_modules/vitest/vitest.mjs run tests/unit/js/delegation-channel.test.ts tests/integration/js/delegation-channel.test.ts tests/unit/js/src-backend-spawn.test.ts 退出 0。独立核对一次性、目标绑定、错身份、超时、通道断开和真实子进程传递，未证明调用不能取得委派。

## 2. GUI 成员与实测

- [ ] 2.1 接入显式附着、授予、读写和立即失效
  - Scope: runtime/core/sessions/native-delegation.ts、runtime/core/sessions/types.ts、runtime/core/sessions/attach.ts、runtime/core/sessions/grants.ts、runtime/core/sessions/grant-ops.ts、runtime/core/sessions/registry.ts、runtime/core/sessions/lookup.ts、runtime/core/sessions/visibility.ts、runtime/core/sessions/presence.ts、runtime/core/sessions/presence-ops.ts、runtime/core/sessions/virtual-gui.ts、runtime/core/sessions/write-gate.ts、runtime/http/session-gate.ts、runtime/http/routes/session/api.ts、runtime/http/delegation-channel.ts、src/tools/session/presenter.ts、tests/unit/js/native-member.test.ts、tests/integration/js/native-member.test.ts、openspec/changes/bind-native-agent-delegation/tasks.md
  - Out: 不放宽 ownerMatches 或 isMain，不给予子项虚拟控制、转授、首领或自动续租能力，不改真实调用者及作业身份，不改暂停、人工冲突和锁的安全条件
  - Verify: node node_modules/vitest/vitest.mjs run tests/unit/js/native-member.test.ts tests/integration/js/native-member.test.ts tests/unit/js/session-registry.test.ts tests/integration/js/lease-scope.test.ts 退出 0。核对未授权拒绝、显式授予、冲突、撤销和复测，验证失活、过期、串实例、异 Host、换主、重新附着与原有同会话隔离，检查撤销的实际命中。
- [ ] 2.2 在两个官方 Host 复核运行期调用和联合条件
  - Scope: scripts/modeling-probes/native-delegation-probe.mjs、docs/modeling/native-delegation.md、temp/modeling-probes/**、openspec/changes/bind-native-agent-delegation/tasks.md
  - Out: 不连接日常实例，不申请虚拟 GUI，不消耗收费模型，不伪造七步联合记录，不改原建模工作流任务状态
  - Verify: node scripts/modeling-probes/native-delegation-probe.mjs --check 退出 0，缺失或不完整记录必须拒绝。Web 与 Desktop Host 各自从真实本地 spawn 取得独立会话、可信激活与退出证据并回读一次受控工具调用。另列与 1.4 联合授权的实测结果或具体阻塞，未有同次实景记录不得宣称 1.4 通过。openspec validate bind-native-agent-delegation --strict --no-interactive 退出 0，原变更保持有效。
