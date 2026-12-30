# Tasks

## 1. 先让升级窗口回归变红

- [x] 1.1 新增真实 Windows integration：旧式 detached 后端在创建者退出后成为孤儿，插件启用后应回收旧 PID、启动并持有不同的新 Gateway；在未实现前运行该用例确认它因旧进程被收养而失败。
- [x] 1.2 扩展 Supervisor 契约测试：无当前 owner 且没有回收能力时返回 `GATEWAY_IN_USE`；有回收能力时只核验回收再 spawn，不再返回 `adopted=true`；先确认这些新断言在旧实现上失败。

## 2. Windows 进程归属证据

- [x] 2.1 为 Windows 进程元数据解析补单测：found 返回 PID/父 PID/命令行/可执行体/启动时间，空输出表示 absent，非法输出表示 unknown；先运行到失败。
- [x] 2.2 在 `shared/platform/win-proc.ts` 实现有界的 CIM 探针与纯解析器，使 2.1 转绿且原有 win-proc 测试不回归。
- [x] 2.3 为 legacy 核验适配器写 fake-probe 单测：真实旧形态孤儿成功；PID 非监听者、缺 PID、错入口/端口/可执行体、启动时间未知均不杀；活父母拒绝、已复用父 PID 可回收；终止后未退出为失败且不无限等待。先确认失败。
- [x] 2.4 在 `src/host/backend/legacy-gateway.ts` 实现核验、终止前身份复查、定点终止、有界退出确认及非 Windows fail closed，使 2.3 转绿。

## 3. Supervisor 内部交接

- [x] 3.1 更新受所有权语义影响的既有 Supervisor/owner-reload 测试并补桩：成功 retirement 后等待端口 free、spawn 当前 child 并返回 `adopted=false`；失败/超时/仍占用不 spawn、不冒充 ready；stop 在回收期间不产生后继 spawn。
- [x] 3.2 在 `src/supervisor.ts` 的内部 `SupervisorDeps` 加入可选 retirement 能力并实现状态转移、结构化 `GATEWAY_IN_USE` 证据与生命周期日志；`HostSupervisor` 公开接口保持不变，使 1.2 与 3.1 转绿。
- [x] 3.3 在 `src/host/supervisor-wiring.ts` 注入生产适配器；真实 integration 通过 `plugin.apply` 与 `productionDeps` 验证 wiring；不新增路由、工具、配置键或依赖。

## 4. 验收与交付

- [x] 4.1 复跑真实 Windows integration：detached 孤儿被替换为不同 PID、旧 PID 退出、新 Gateway 由 Supervisor 持有且 dispose 后退出、端口 free；另验证父宿主仍存活时保持原后端不动。3.x、unit 与 integration 回归均通过（全量 integration 仅既有用户豁免的 GN 保留夹具 7 项失败）。
- [x] 4.2 更新 CHANGELOG Unreleased：说明仅回收 Windows 上已核验的 v3.0.6 孤儿、其他平台/未证实 fail closed；`openspec validate fix-legacy-gateway-orphan --strict` 与 `openspec status --json` 确认 artifacts done。
- [x] 4.3 实际结果：targeted 88 passed；全量 unit 256 files / 2818 passed / 2 skipped，function-budget PASS；全量 integration 119 passed files / 839 passed tests，另 1 file / 7 GN 保留夹具失败按用户既有豁免未改；静态门禁 typecheck/typecheck-scripts/lint/format/build/structure/old-paths/no-transitional-job/process-boundary/build-check/git-hygiene/finalization/contract 13/13 PASS。证据在 local-workspace/issue151-152-evidence/。
- [x] 4.4 检查最终 diff 仅有本 change 的规划、实现、测试、文档，提交本地 commit（含 `AI-Assisted: DeepSeek Harness (deepseek-flash)`），工作树干净；不 push、不改 GitHub。

## Workflow follow-up

- 归档需用户另行确认；当前保留 active change `fix-legacy-gateway-orphan`，不修改主规格。
