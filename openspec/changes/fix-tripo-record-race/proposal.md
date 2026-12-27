# Proposal — Tripo 任务记录并发更新不丢失交付状态

## Why

Tripo 模块已经可以通过真实接口完成任务并把产物发布到工作区，但独立复现确认了一个 High 严重度的并发丢失更新：下载器已经把任务记录写成 `stored/stored`、最终文件也已完整落盘后，一个更早开始的显式刷新、`wait()` 刷新或后台 `/tasks/list` 轮询仍能用请求开始前的整条旧快照覆盖记录，把它退回 `pending_download/publication:null`。同一进程随后错误地显示未交付并持续空转；重启后又因为不知道第一份目录已经交付而重新下载，产生第二个重复目录。现在必须把“多个异步写者共享一条任务记录”的并发不变量写成明确契约，防止真实计费任务的结果状态或本地交付被旧观察破坏。

## What Changes

- 为 profile home 中的 Tripo 任务记录建立统一的并发更新边界：显式刷新、`wait()`、后台对账、下载/发布及发布恢复对同一 `localRef` 的读—改—写不得再以旧 snapshot 整条覆盖较新的持久状态。
- 远端观察只能更新自己拥有的字段；本地交付状态、`publication` / `expected` / artifact 元数据、内联结果、已选定的目标目录及本地错误/恢复进度不能因晚到的远端响应回退。
- 已完整发布的 `stored` 或 `completed_inline` 是本机交付终态：旧观察不得把它们降级为 `pending_download`、`download_failed`、`expired` 或清空结果；失败/取消也不能清除先前已成功交付的文件。
- 一次成功的下载/发布保留唯一有效交付和同一 `targetDir`；当前进程不得因 stale 写回而卡死，重启不得仅为同一成功结果重新下载或创建第二个目录。只有真实的本地交付缺口或发布事务恢复才能触发下载，且 retained pending/新进程恢复都必须继续遵守既有 single-flight 与计费不重放约束。
- 不改变 Tripo 公共方法/DTO 签名、官方 API 清单、凭据存储、正常等待超时语义或文件布局；不新增工具、UI、网络调用、依赖或提示词。
- 增加覆盖真实 reconciler + downloader + filesystem store 的对抗性回归，证明两种旧写者交错（显式 `task(refresh:true)`/`wait()` 与慢后台 `/tasks/list`）都不会覆盖已发布结果，并证明重启不重复交付。

## Capabilities

### New Capabilities

- `blender/tripo-module`: 与尚未归档的 `add-tripo-module` 使用同一 capability path；本 change 只为该模块追加“任务记录并发更新、字段所有权与本地交付单调性”的规范增量，不建立相近的重复 capability。待归档时预期先归档 `add-tripo-module` 再归档本 change，以保留完整的主规格 Purpose；本 change 的验证与实现不依赖归档动作。

### Modified Capabilities

（无。仓库主 specs 尚未归档该新 capability；没有已有主规范 requirement 被修改或删除。）

## Impact

- 影响 `runtime/tripo/store.ts`、`runtime/tripo/store-record.ts`、`runtime/tripo/reconciler-base.ts`、`runtime/tripo/reconciler-cycle.ts`、`runtime/tripo/reconciler-support.ts`、`runtime/tripo/download*.ts` 及其直接调用方/内部依赖装配；具体事务 API 与不变量由 design 决定。
- 新增/扩展 `tests/unit/js/tripo` 下的确定性并发与重启回归；不修改远端 API 或缴费行为，不进行真实付费测试。
- 持久任务记录可能增加内部版本/事务元数据或采用等价串行化；公共 `TripoTaskView`、`TripoTaskRecord` 的外部可观察语义与文件布局保持兼容，旧记录须能加载并安全升级/写入。
- 不改变 6 工具、36 family / 239 ops、25/26 addon 命令、HTTP routes、addon 协议、生成投影或提示词表面，不新增依赖。
