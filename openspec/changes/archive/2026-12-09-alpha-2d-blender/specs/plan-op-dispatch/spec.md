# Spec Delta

## MODIFIED Requirements

### Requirement: plan 分派路由来自声明表

`contracts/source/dispatch.json` MUST 保存 Gateway 到 Python 的 GUI 分派路由（当前 42 条：main 7、module 11、ext 24）；`runtime/core/dispatcher/routes.generated.ts` MUST 由 `scripts/gen.mjs` 生成，MUST NOT 再出现手写的 `MAIN_ROUTES`、`MODULE_ROUTES` 或 `EXT_ROUTES`。每条路由的 `addr` MUST 出现在由 Python 声明生成的 `contracts/derived/addresses.json` 中；路由的 `id`、`kind`、`match`、`op`、`prefix`、`strip`、`addr`、`timeoutMs`、`sub`、`preload` 和 `subAliases` MUST 与现有表逐项一致。

#### Scenario: 生成表覆盖 42 条

- **WHEN** 生成器运行
- **THEN** 生成的 GUI 路由总数为 42，分 family 计数为 7/11/24

#### Scenario: 生成物替代手写表

- **WHEN** 搜索 dispatcher 目录
- **THEN** 没有手写的 `MAIN_ROUTES`/`MODULE_ROUTES`/`EXT_ROUTES` 数组，只有生成的表和消费代码

#### Scenario: 路由地址必须存在

- **WHEN** 某条路由的 `addr` 不在 `addresses.json` 中
- **THEN** 生成失败并列出 route id、地址和最近的合法地址

## ADDED Requirements

### Requirement: Python declarations are the source of op existence and addresses

系统 MUST 从 Python 模块的字面 `API = api({...})` 声明、函数签名以及模块声明的 Python dispatch 表生成 `contracts/derived/ops.json`；`contracts/derived/addresses.json` MUST 只从字面 API 声明生成。生成过程 MUST NOT import bpy。catalog 的 Python-backed op 存在性、路由地址、preload 和 parity 检查 MUST 消费这两个生成物；host-only catalog op MUST 用 `hostOps` 元数据表达，不进入 `ops.json`；dispatch-only op MUST 通过模块声明的 dispatch 表解析，不要求新增 API key；API 已存在的 op MUST 保持 API 来源；alias MUST 指向已存在的 op。不得再维护手写 op 名单或第二份地址表。

#### Scenario: New op is generated

- **WHEN** 一个模块的字面 `API` 声明或声明的 Python dispatch 表新增 op
- **THEN** `ops.json` 与 catalog 看到新 op；API 新增时 `addresses.json` 同步更新，dispatch-only 新增不要求新地址

#### Scenario: Dispatch table declaration is explicit

- **WHEN** `DISPATCH_SPECS` 声明一个模块的 dispatch 表
- **THEN** 声明只包含模块/文件/函数位置并被测试校验；它不包含 op 名，也不成为第二份 op 名单

#### Scenario: An address requires a literal API declaration

- **WHEN** `contracts/source/python.json` lists a module that is not in `target.nonAddresses` and that module has no literal `API = api({...})` declaration
- **THEN** `addresses.json` does not contain that address; the generator fails and names the module instead of deriving an address from its name

#### Scenario: Removing an API removes its address

- **WHEN** a literal API key is removed from a module
- **THEN** `addresses.json` and `shared/protocol/addresses.generated.ts` lose the address, and any route or preload that still references it fails validation

#### Scenario: Non-catalog API row is preserved

- **WHEN** 一个字面 API op 不在 catalog 的 opOrder 或 pythonExtras 中
- **THEN** ops.json 仍保留该行且 catalog:false，catalog 不把它列为成员

#### Scenario: Shared API key uses an alias

- **WHEN** 两个 catalog family 指向同一个 literal API key
- **THEN** ops.json 只有一条 API 行，另一个 catalog 条目用 alias 指向它

#### Scenario: Host-only op stays catalog metadata

- **WHEN** catalog 的某个 family 声明 host-only op
- **THEN** 该 op 只出现在 `hostOps` 中并带 reason，不进入 `ops.json`，239 总数不变

#### Scenario: Removed op fails parity

- **WHEN** catalog 仍列出一个已从 Python API 声明或 dispatch 表删除的 op
- **THEN** parity gate 失败并指名 family、op 和缺失的声明

#### Scenario: Generator does not import bpy

- **WHEN** 生成器在无 bpy 的进程运行
- **THEN** 它只解析源码并成功产出两个 JSON，不执行模块

### Requirement: The address table is the only route address source

所有 GUI 路由、worker/headless 入口和 `preload` MUST 使用同一个 `addresses.json` 中的 `<domain>.<module>` 地址。`core.*` 与 `*_impl` 地址 MUST 被拒绝，并给出迁移后的地址；不得有路由白名单或按 family 的第二套地址解析。

#### Scenario: core address is rejected

- **WHEN** `dispatch.json` 或 `preload` 仍写 `core.motion`
- **THEN** 生成失败并提示 `animation.motion`

#### Scenario: impl address is rejected

- **WHEN** 路由写 `render.qc_impl`
- **THEN** 生成失败并提示公开地址 `render.qc`

### Requirement: modules.json retirement is one atomic unit

`blender/python/dsh_blender_runtime/modules.json` 及其所有读取器 MUST 在同一个原子单元内退役：生成器先产出 `ops.json`、`addresses.json` 和 `generated/registry.py`，addon 2.1.1 与 manifest 切换完成，然后删除 `modules.json`、`--compat`/`--shadow` 生成模式、过渡投影和 D-owned expected-fail 条目。删除后 MUST NOT 有 runtime、addon 或测试再读取该文件。

#### Scenario: Retirement unit is green

- **WHEN** 原子单元完成后运行完整 gate
- **THEN** 没有 `modules.json` 文件或读取器，没有 `--compat`/`--shadow` 模式，7 域 registry 与 2.1.1 addon 的 manifest 一致

#### Scenario: Partial retirement fails

- **WHEN** 只删除 `modules.json` 但仍有读取器
- **THEN** gate 失败并指名读取器，而不是让运行时静默回退
