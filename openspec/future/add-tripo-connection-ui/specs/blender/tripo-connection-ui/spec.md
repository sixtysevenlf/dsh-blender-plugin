# Spec Delta

## Purpose

为未来的 DSH Web 提供一个最小、owner-only 的 Tripo 连接与任务状态面板：安全录入 API key 与 region、查看余额与本模块任务进度，同时明确不做云端/本地模型库、选定引用或任何 Agent prompt 注入。

## ADDED Requirements

### Requirement: Owner 可以连接、查看和断开 Tripo API key 连接

面板必须（SHALL）只经已认证的 DSH host RPC 向用户展示 Tripo 连接状态，并提供 region `ov`/`cn` 选择、一次性 API key 输入、连接、断开与刷新入口。连接由 host 调用模块的免费验证流程，通过后才交给凭据适配层保存；回执只含连接 ID、region、来源与状态。环境变量连接必须显示为只读，不能从 UI 断开或改写。

#### Scenario: 用户成功连接后看到脱敏状态
- **WHEN** owner 选择区域、输入合法 API key 并点击连接
- **THEN** host 验证并保存凭据，面板显示已连接、region、来源和余额；API key 输入被清空，界面与 RPC 回执均不回显完整或部分可恢复的 key

#### Scenario: 验证失败不保存凭据
- **WHEN** 用户输入错误 key、key 与 region 不匹配或目标 region 尚未开放
- **THEN** 面板显示对应 `tripo_*` 错误与修复提示，持久凭据/连接列表不新增条目，key 不进入日志、任务记录或浏览器存储

#### Scenario: 断开与环境连接只读
- **WHEN** 用户断开一个宿主保存的连接，或查看来自环境变量的连接
- **THEN** 宿主删除该保存的凭据并使后续请求为 `tripo_not_connected`；环境连接继续只读显示，不提供可用的断开/编辑动作

### Requirement: 凭据只在 owner 边界内保存且不由浏览器持久化

API key 必须（SHALL）通过 owner-only RPC 在内存中交给 host/Gateway 凭据适配器，持久化只能使用 DSH 宿主凭据系统或 OS 凭据库；不得写入插件 settings、profile home 任务文件、localStorage/sessionStorage、cookie、DOM 属性、URL、日志或 Agent 会话。浏览器不得直接连接 Tripo/Gateway；完整 key 在提交后不得被再次读取或展示。

#### Scenario: 浏览器与回执中查不到密钥
- **WHEN** 连接完成后检查浏览器存储、页面状态、host RPC 回执、Gateway 日志与模块任务 JSON
- **THEN** 均不存在该 API key 或带 key 的 Authorization；只有受保护的 host 凭据适配器能解析它用于出站请求

#### Scenario: 凭据服务不可用时不降级明文
- **WHEN** 宿主凭据存储不可用或写入失败
- **THEN** 面板报告未能保存连接且不把 key 写进插件配置/普通文件，下一次读取没有伪成功连接；已用环境凭据的连接不受影响

#### Scenario: 重启后宿主连接仍可用
- **WHEN** 已通过 owner 面板保存连接并重启 DSH/Gateway
- **THEN** host 凭据适配器恢复引用并让模块可用，面板仍只显示脱敏连接信息；无需把 key 再发给 Agent 或写入前端

### Requirement: 面板显示免费账户余额且不产生费用

连接面板必须（SHALL）通过模块的只读 account 接口显示可用 credits、冻结 credits、对应 USD 金额及币种，并允许显式刷新。它不得调用生成、上传、任务创建或其他可能冻结 credits 的接口；读取失败必须显示具体失败或过期标记，不把旧值冒充刚刷新的结果。

#### Scenario: 查看余额不花 credits
- **WHEN** owner 打开面板或点击刷新余额
- **THEN** 只调用模块只读 account 查询并显示 balance/frozen/余额与冻结的 USD/currency；Tripo 创建任务请求数为 0，credits 不变

#### Scenario: 余额读取失败不清零成假状态
- **WHEN** 未连接、凭据失效或网络失败导致余额查询失败
- **THEN** 面板显示 `tripo_not_connected`、认证/网络错误或“数据可能过期”，不把余额显示为 0 credits 或成功刷新

### Requirement: 只读任务进度视图不是模型库

面板只可以（SHALL only）展示本模块本地记录的任务：capability、远端状态/进度、本地落盘状态（如 pending_download/stored/download_failed/expired）、credits/cost 与错误摘要，数据来自模块任务视图。不得调用 usage history 枚举其他任务，不得展示云端账户模型库、本地缩略图/画廊、收藏、选择引用、发送给 Agent 或导入/生成表单。

#### Scenario: 展示本插件任务及其真实落盘状态
- **WHEN** 本模块提交的任务处于运行中、远端成功但下载失败或已落盘
- **THEN** 面板分别显示 running、download_failed 或 stored 等真实状态与关联 task ref，不把远端 success 显示为本地已保存

#### Scenario: 没有云端或资产库入口
- **WHEN** 遍历面板的导航、按钮、RPC 与数据字段
- **THEN** 不存在云模型列表/同步、资产库、缩略图浏览、收藏、@mention、发送草稿/Agent 或直接导入按钮；`tripo_task_list` 只返回模块记录，不查询 API key 的 usage history 或 Studio 资产

### Requirement: 浏览器只使用绑定且 owner-only 的 host RPC

Web 面板必须（SHALL）使用 DSH `connection` 注入的已认证 RPC 绑定到 `/dsh-blender` host 代理，由 host 固定白名单转发 Gateway 的 Tripo owner 操作；不得硬编码 Gateway 端口、直接 fetch Gateway/Tripo 或接受任意 URL/method。只有 owner peer 可以调用连接/断开/任务查询；非 owner、过期绑定或断连必须拒绝且不泄露任何凭据/连接数据。

#### Scenario: owner 面板不配置端口也可用
- **WHEN** DSH connection 服务可用且用户是 owner
- **THEN** 面板通过注入 RPC 调用 Tripo 状态/连接/断开/余额/任务列表操作，不读取 localStorage 的 Gateway 地址、不直接访问 loopback Gateway

#### Scenario: 非 owner 或任意路由被拒
- **WHEN** 非 owner 调用 Tripo 连接 RPC、调用方传入任意路由/未知 op，或 connection 绑定已释放
- **THEN** host 返回 forbidden/invalid_params/rpc_unavailable 风格的结构化失败且不联系 Gateway，面板禁用操作并显示 DSH 连接不可用；无 key/余额/任务内容返回

#### Scenario: 失败信封稳定且不误报 Gateway 不可用
- **WHEN** Gateway 正常返回 Tripo 业务失败或端口切换正在进行
- **THEN** 前端收到 `{ok:false,error:{code,message,details:{...}}}`，details 恒为普通对象；业务错误保留具体 `tripo_*` 码与字段，端口切换按 `switch_in_progress` 展示，不把所有错误归为 Gateway 离线

### Requirement: 这是独立未来 UI，不注入提示词或绑定 Agent 输入

本 UI 必须（SHALL）作为独立的 future change 实现，不改变 `TripoModule` 默认工作区落盘、算子接口、Agent persona/skill/preset/system prompt，也不注册 Tripo mention source、输入框 dock、草稿插入或“选择资产发送给 Agent”动作。视觉布局、配色和组件美观由前端实现决定，本规格只约束可观察行为与安全边界。

#### Scenario: UI 上线不改变 Agent 行为或引用方式
- **WHEN** 仅启用本 UI change 而模型/算子保持不变
- **THEN** Agent 的 tools、catalog、prompts、skills、presets 与默认文件落盘位置均不变；DSH 输入框没有新增 Tripo @mention/草稿注入，也无资产 ref 或模型库概念进入会话

#### Scenario: UI 不承担生成表单
- **WHEN** owner 查看面板上的可用动作
- **THEN** 只有连接/断开/刷新余额/查看本地任务状态等 owner 操作，不提供 prompt、图片上传或生成参数提交表单；生成仍由 Agent 算子或模块调用方发起
