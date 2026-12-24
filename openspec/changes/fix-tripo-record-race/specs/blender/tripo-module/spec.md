# Spec Delta — Tripo task record concurrency and monotonic delivery

## Purpose

为 Gateway host 的 Tripo 任务持久化建立并发安全与本地交付单调性：多个异步查询、后台对账、下载发布和恢复可以交错，但任何较旧的观察都不得丢失已提交的远端信息、内联结果、本地交付状态或唯一一份工作区产物。

## ADDED Requirements

### Requirement: 并发任务记录更新不得丢失已提交状态

同一 `localRef` 的任务记录更新 MUST 是原子的串行事务或具有等价冲突控制的读—改—写；从较早快照构造的显式刷新、`wait()` 刷新、后台对账、下载、发布或恢复不能以整条旧记录覆盖较新的已提交字段。并发成功的独立更新必须合并保留，不能采用最后到达的旧快照获胜。

#### Scenario: 显式刷新晚于后台发布返回

- **WHEN** 后台真实下载已完成最终目录 rename 且记录已持久化为 `stored/stored`，一个在发布前已发起并持有旧快照的 `task(refresh:true)` 或 `wait()` 刷新此时才收到远端 success
- **THEN** 该调用返回及随后所有本地读取仍是 `stored/stored`，保留原 `targetDir`、`expected`、artifact 结果和完整文件，不退化为 `pending_download/publication:null`，且该旧刷新不触发第二次 artifact 下载

#### Scenario: 慢后台批量查询晚于发布返回

- **WHEN** 后台对账在一次批量查询中用任务当时的旧快照观察到 running，期间并发显式刷新触发真实下载并已发布为 `stored/stored`，随后旧的批量响应才返回 success 或 running
- **THEN** 最终持久记录和 `task/tasks` 视图仍是本地已交付的 `stored/stored` 与原 artifact，旧后台响应只能无破坏地完成或按版本冲突重读，不能回退本地状态

### Requirement: 远端观察只合并最新记录的远端拥有字段

远端查询结果 MUST 只更新最新已提交任务记录中的远端拥有字段；本地交付状态、发布事务及预期文件、内联结果、已选定的输出/暂存/最终路径与本地失败恢复进度不得由旧远端快照改写。较旧的 queued/running/progress/费用观察不得把同记录已接受的远端终态或更高进度降级。查询新鲜度只属于预留该观察的同一任务记录，不因响应到达顺序或本地提交生命周期推断；旧任务的观察只能作用于旧 `localRef` 的记录，不得写入另一任务。

#### Scenario: 晚到旧进度与旧活跃状态被拒绝

- **WHEN** 同一任务已有较新的远端 success 或更高 progress 已提交，一个更早开始的单任务或批量查询随后返回 queued/running 或更小 progress
- **THEN** 已提交的远端终态、progress、费用元数据及本地 `stored` 交付保持不回退，旧观察不会删除出版信息或把结果改为待下载

#### Scenario: 远端 success 不改写本地拥有字段

- **WHEN** 本地记录包含已持久化的 `publication`、已发布 result 元数据、`inlineData` 或已恢复的下载失败进度，同时到达另一份仅含合法远端状态的 success 观察
- **THEN** 仅远端拥有且较新的字段按事务提交，已有本地拥有字段逐项保留，不因浅拷贝旧记录而被 null、缺失值或旧值替换

### Requirement: 本地交付终态和结果单调不可回退

任务一旦成功交付为 `stored` 或 `completed_inline`，该本地终态及其结果 MUST 单调保留，直到调用方明确创建新任务；任何晚到的远端刷新、轮询、失败回报、过期观察或重复下载入口都不得将其降级为 `pending_download`、`download_failed`、`expired`、`submission_uncertain` 或 `null`，也不得清空 artifacts、publication、inlineData 或 result。

#### Scenario: stored 记录不被晚到失败或过期观察清除

- **WHEN** 文件任务已 `stored/stored` 并含可校验 artifact，之后到达迟到的远端 failed、files_expired、下载异常回报或重复的下载请求
- **THEN** 记录、视图与磁盘最终文件仍指向原成功交付，不标下载失败或过期、不删除 publication 或工作区产物，也不发起新的 artifact 下载

#### Scenario: completed_inline 记录不被并发刷新回退

- **WHEN** 纯数据任务已持久化 inlineData 为 `completed_inline`，其早先发出的远端 success 刷新或后台轮询在之后才返回
- **THEN** 最终仍是 `completed_inline` 且 inlineData、result.data 与该任务结果完整保留，不出现重新待下载、空结果或远程成功但本地未完成的混合视图

### Requirement: 成功交付只记一次且当前进程与重启都不重复下载

对正常一致的旧记录以及修复版本中形成的成功交付，真实发布成功并与持久记录提交后，同一任务 MUST 只有一份有效 publication 和原定最终目录；当前进程不得因 stale 写回而卡在待下载，新实例、显式刷新、后台周期或重复恢复也不得为已经 `stored` 的同一结果再次下载或另建目录。真实未交付的失败重试与已 rename 但 stored 记录写失败的恢复仍按原契约工作。

#### Scenario: 发布成功后当前进程收敛且不重新下载

- **WHEN** 真实下载发布已完成并在上面任一种并发旧写者返回后继续调用本地 `task/tasks`、只读刷新、`wait()` 或运行下一轮后台对账
- **THEN** 视图从第一次成功发布起持续为 `stored` 并带原产物，工作区只有原定最终目录，artifact fetch 计数不增加，也不会因旧快照或遗留的已请求标记永久停在 `pending_download`

#### Scenario: 重启看到已交付结果不重复建目录

- **WHEN** 成功交付并经过并发刷新后在同一 profile home 与 workspace 重建模块并启动后台恢复
- **THEN** 新实例直接识别持久 `stored` 与 publication，不重新获取 artifact、不创建带 `-2` 等后缀的第二目录，原文件字节和哈希保持不变

#### Scenario: 真正未发布的失败与 publishing 恢复不回归

- **WHEN** 下载在发布前真实失败且不存在另一较新成功交付，或 rename 已完成但 stored 记录写失败使记录仍为 publishing
- **THEN** 前者如实保持可重试 `download_failed` 且不暴露最终产物，后者仅校验已有最终文件并补记 `stored`、不重新下载或 rename；恢复继续遵守每任务 single-flight 与显式重试边界

### Requirement: 并发失败与恢复不得覆盖较新的成功交付

下载失败处理、暂存清理、轮询错误或恢复补记 MUST 针对该任务最新已提交状态执行原子转换；只有在转换时记录仍是未交付且该失败对应有效在途尝试，才可进入失败或清理可重试临时资源。已经被另一有效尝试或恢复推进为 `stored/completed_inline` 的记录不得被晚到异常降级。

#### Scenario: 较早下载异常晚于另一成功恢复到达

- **WHEN** 一次下载尝试最终抛错，但其等待期间另一有效恢复已经验证并持久化同一任务的完整最终产物为 `stored`
- **THEN** 晚到的错误处理不得覆盖 stored、把 publication 置空或清理最终目录，调用结果与后续记录保持该成功交付，不出现假 download_failed

### Requirement: 修复保持现有公共契约和旧记录兼容

修复 MUST 保持现有公共方法、DTO、错误码、等待超时、发布目录规则及计费/重放边界；并发控制只引入本地协调，不新增远端 API 调用、credits 消耗或用户可见身份。既有持久任务记录即使没有内部并发版本元数据也必须可加载、读取并在下一次安全事务中正常推进。修复前已经处于本地交付与记录不一致状态的遗留损坏记录不在“成功后不重复下载/目录”保证内：它仍 MUST 可加载读取，恢复可能按既有契约再下载一次或保留无法证明所有权的旧目录供人工核对，但修复版本不得再产生新的不一致，也不得自动删除未知目录。

#### Scenario: 旧记录可继续刷新和交付且无新增副作用

- **WHEN** 从修复前版本读取一个合法的 `queued/running`、`pending_download` 或 `download_failed` 旧记录，并执行其原有刷新、后台对账或正常交付流程
- **THEN** 记录无需手工迁移即可继续推进到其原契约应得状态；并发协调不发送额外计费 POST 或新种类请求，`wait()` 的超时/当前视图语义、`tasks({limit})`、单任务/批量查询与错误结构均保持不变
