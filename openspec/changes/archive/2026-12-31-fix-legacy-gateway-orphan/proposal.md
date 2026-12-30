# Proposal

## Why

当前 3.1 的 Gateway 已由宿主持有并会随宿主死亡退出，但真实 3.0.6 用户若在升级前已留下 detached 后端，新宿主会把它当成无 owner 的 legacy Gateway 直接收养。旧进程没有 parent watcher，新宿主也没有它的子进程句柄，退出时不回收，继续锁住 DSH 安装目录。现版本只能防新孤儿，不能完成已受影响用户的平滑升级。

## What Changes

- 空 `gateway.hostId` 的监听者不再被当作可用当前 Gateway 收养。
- Windows 上若无 owner 的 `/health` 是已知的 3.0.6 形状，先要求监听 PID、`backend.pid`、旧运行时入口、端口、可执行体与进程启动身份相互印证，并确认创建它的旧宿主已消失；只有全部成立才定向结束该进程，等待退出与端口释放，再由当前 Supervisor 启动并持有新 Gateway。
- 父宿主仍存活、身份字段缺失或不符、平台无法核验、终止失败或退出未确认时，失败关闭为 `GATEWAY_IN_USE`，不终止不明进程、不冒充已就绪。
- 保留当前有 `hostId` 的 Gateway 所有权规则、自身子进程的 spawn、watch、watchdog 与退出清理不变。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `blender/gateway`：补充升级窗口内旧版无 owner Gateway 不得直接收养、仅可核验回收后替换的所有权语义与失败边界。
- `repo-architecture`：修改 Host Gateway 生命周期要求中原“无 owner Gateway 仍可 adopt”场景，改为 Supervisor 在深模块内委托核验、回收并重启自有进程，未核验不接管。

## Impact

- 生产：`src/supervisor.ts`、`src/host/supervisor-wiring.ts`、`src/host/backend/` 的旧版进程核验适配器及 `shared/platform/win-proc.ts` 的 Windows 进程元数据探针。
- 接口：`HostSupervisor` 公开接口不变；仅内部 `SupervisorDeps` 增加可注入的 legacy 回收能力。无 HTTP 路由、工具 schema、catalog、配置键或依赖变化。
- 平台：Windows 闭环；其他平台对无 owner 监听者 fail closed，不盲杀。
- 测试与文档：Supervisor、所有权 reload、Windows 进程探针/核验单元测试、真实 detached 孤儿→当前自有 Gateway 的 integration；同步 Unreleased CHANGELOG。
