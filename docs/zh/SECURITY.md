# 安全策略

[English](../../SECURITY.md)

只对**最新发布版**提供安全修复（当前版本见 `package.json` 的 `version`）。旧版本请先升级。

## 上报漏洞

请**不要**用公开 issue 报安全问题，走 GitHub 的私密通道：

1. <https://github.com/sixtysevenlf/dsh-blender-plugin/security/advisories/new>
   （仓库 -> **Security** -> **Advisories** -> *Report a vulnerability*）。
2. 若该通道不可用，可以开一个 issue **只写**「我想上报一个安全问题，请给私密联系方式」，
   **不要附细节**。

报告请包含：影响版本、复现步骤、影响面（谁能触发、需要什么前置条件），以及（如有）PoC。
我们会在 7 天内首次回应；修复发布后会在 advisory 里致谢（除非你要求匿名）。

## 本插件的执行面（评估信任时请一并考虑）

这个插件**按设计**就会执行代码并启动进程，不是只读的数据插件：

| 面 | 说明 |
|---|---|
| Blender 侧 Python | `blender_py`（GUI 会话）与 `blender_run(kind="headless")` 会把调用方给的 Python 交给 Blender 的 `bpy` 执行；`K` 是 GUI 会话内跨调用保留的持久内核 |
| 本地进程 | 会 spawn 后端 `node lib/runtime/gateway.js`（先 `npm run build`）、无头 `blender -b`、`runtime/ext/` 下的外部校验器（glTF-Validator / open3d），以及可选的 vision Python worker / 一次性 probe（仅 `features.dnn` 开启时；worker 用 stdin/stdout，不监听端口）；必要时用 `SIGTERM` -> `SIGKILL` 清残留后端 |
| 本地网络 | Gateway 只监听 `127.0.0.1`（默认 29877；历史说明：旧默认 39877/9877 仅存于历史记录）；Blender addon 主动连接 Gateway 的 WebSocket，不开放入站端口。owner-only `/dsh-blender` RPC 包含端口切换（`gateway-port-set`），切换期间请求返回 `switch_in_progress`；端口切换不会把 Gateway 暴露到回环地址之外。除这条本地控制通道外，插件**没有**遥测 |
| Profile 隔离与锁 | 每个 profile 的私有数据使用 `DSH_BLENDER_PROFILE_HOME`（或 `$DSH_HOME/dsh-blender/profiles/` 下按 profile 派生的 home）；共享 root 为 `DSH_BLENDER_SHARED_HOME` 或默认 `$DSH_HOME/dsh-blender`。profile 单写者锁 `.dsh-blender-profile.lock` 让第二个活宿主以 `profile_in_use` fail closed；显式/legacy home 不取该锁。共享端点记录在共享 runtime 目录下，文件名为 `host-<sha256(hostId)[:16]>.json`，只含本机 host/端口元数据，由所属宿主原子写，addon 只读发现 |
| 文件读写 | 持久数据位于 profile 私有 home（`DSH_BLENDER_HOME` → 宿主注入的 `DSH_BLENDER_PROFILE_HOME` → `$DSH_HOME/dsh-blender/profiles/<encoded>-<hash8>` → legacy 回退）：配置、queue/jobs/sessions、日志、渲染缓存、DSH 托管资产库 `<profile home>/assets`、当前 profile 的 DNN runtime 及活动选择。资产保存只新建不覆盖、原子落位、拒绝保存到当前文件、清理 Windows 保留名/非法字符；资产选择只发送 refs（不含 sourceVersion/thumbnail/像素）并经 1–20 的 `kind=asset` 严格校验；托管根由 `settings.assets.root`/`DSH_ASSET_ROOT` 下发（无 host `assetLibraryDir` 键），用户选择的外部库保存时归属该库。共享 runtime 与共享视觉资产（模型、托管 venv、缓存、唯一 install lock）位于 `DSH_BLENDER_SHARED_HOME` / `$DSH_HOME/dsh-blender`，不含 profile 的 DNN 活动选择；覆盖共享 root 不移动 profile home。旧 `~/.dsh-blender-rt` 等目录仅作为只读兼容来源、不删除；profile 模式下旧共享 home 数据只读保留。临时产物仍可用 `workDir` / 已弃用的 `DSH_BLENDER_WORKDIR` 覆盖 |
| gate 表达式 | `gate_run` 的 `pass_if` / `degrade_if` 是**受限表达式**：先过 `blender/python/dsh_blender_runtime/workflow/gate/plan.py` 的 `_check_ast` 语法白名单，再由 `_eval_node` 逐节点求值（**不调用 `eval` / `exec`**）；禁用下划线属性，函数仅限 `min` / `max` / `len` / `abs` / `round` / `all` / `any` / `sum` / `float` / `int` / `str` |
| 凭据 | 宿主插件**不读取、不存储、不传输**任何 API key / token / 凭据文件。随包 addon 提供可选的资产集成凭据（Hyper3D、Sketchfab、Poly Pizza、Hunyuan3D），以密码字段形式保存在 Blender 的 add-on preferences 中；也可通过 `DSHBB_*` 环境变量提供（旧的 `BLENDERMCP_*` 名称仍兼容），且只发送给你主动调用的对应第三方 API |
| 遥测 | 没有。随包 addon 不含遥测、统计、同意偏好或人工编辑事件缓冲；活动状态只在内存中计算，不落盘也不外发 |

## 第三方依赖 / Blender 侧 addon

- Blender 侧需要本仓附带的 addon（`DSH Blender Bridge` v2.2.0 / protocol 13，以 `blender/addon/dsh_blender_bridge.zip`
  分发，源码在 `blender/addon/dsh_blender_bridge/`）。旧 `MCP for Blender` / category-action 实现**不在本仓库**，
  自 v2.3 起不再支持；不要为它安装或授予信任。
- 发布包由 `npm pack` 生成，只含 `package.json` 的 `files` 白名单内容；
  构建依赖来自 DSH checkout，运行期依赖由宿主注入（`peerDependencies`）。
- 建议把本仓库加入 Dependabot（见 `.github/dependabot.yml`）。
