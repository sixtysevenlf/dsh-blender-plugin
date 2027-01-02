# DSH × Blender 直连实时插件

[English](../../README.md)

DSH × Blender 把 DeepSeek Harness 接到 Blender，让 AI 能在真实 Blender 会话里建模、检查、验收和导出。默认走 GUI：先打开 Blender、连接 addon，AI 对着你正在看的场景做“看一眼 → 改一步 → 再确认”。没有 GUI 时，后台无头作业（`blender_run(kind="headless")`）仍能执行脚本并返回渲染图。

<!-- dsh:counts:model:start -->
6 个工具 · 37 families · 246 ops
<!-- dsh:counts:model:end -->
<!-- dsh:counts:addon:start -->
25 个命令 · 26 条 wire · protocol 13
<!-- dsh:counts:addon:end -->
<!-- dsh:counts:version:start -->
插件 3.1.0-alpha.3 · addon 2.2.0
<!-- dsh:counts:version:end -->

## 目录

- [功能](#功能)
- [快速开始](#快速开始)
- [工具](#工具)
- [Agent 预设（`blender-all`）](#agent-预设blender-all)
- [建模工作流（实验性，显式开启）](#建模工作流实验性显式开启)
- [文档](#文档)
- [常见问题](#常见问题)
- [开发](#开发)
- [支持](#支持)
- [许可](#许可)

## 功能

- **GUI 优先的交互式建模。** AI 直接操作你面前的 Blender 会话：查看场景、在持久内核里跑 Python、截取视口或自定义角度、一步一步改并确认。
- **无头作业，但仍有视觉反馈。** 没有 GUI 时，AI 提交后台无头作业（`blender_run(kind="headless")`），从中收集脚本日志并取回渲染图。逐步交互需要 GUI 会话；作业通路用于长活或全新场景，保证没人盯着也能干完。
- **参考图量测。** 建模前量轮廓、孔、对称、可读特征和比例；没有标定时返回像素口径，不猜毫米。
- **参数化曲面。** 用截面放样 / 沿路径扫掠 / 四边补片生成可复现的曲面网格，跑连续性、曲率、自交、厚度体检，再导出 GLB；同一份规格得到同一个 `spec_hash` 与同一批顶点，不靠手工捏。
- **装配审计与修复。** 校验装配清单，分类穿模、允许的隐藏交叠、接触、间隙、浮空和完全包含，做安全修复，过门后导出 GLB / FBX / OBJ，并生成 manifest 与合并账本。
- **白模与视频参考包。** 用声明式零件搭低模，渲染正交/透视参考视图，输出转台 MP4，供 Seedance 这类视频模型使用。
- **视觉验收与交付门。** 同机位对比渲染与参考图，输出带裁剪和量测的缺陷报告，跑缺陷注入评估；门不是 pass 就拦住交付。
- **自动化与长任务。** `blender_run` 提交渲染或无头作业后立即返回 job id；参数搜索与批量校验在 GUI 会话里通过 `blender_op` 执行。两者都不会全程占用 GUI。
- **原生选中。** 在 Blender 里选中物体或集合，一键送进当前 DSH 草稿。
- **资产库与 Asset Browser。** 六个 `asset_*` op（`asset_save` / `asset_list` / `asset_get` / `asset_import` / `asset_selftest` / `asset_help`）统一使用 `AssetRef` `{source, library, id_type, name}`，覆盖 `dsh` / `user` / `essentials` / `current_file` 四类本地来源与 36 种可资产化 ID 类型（Blender 4.2.23 实测，KEY/LIBRARY/WINDOWMANAGER 不可资产化）。保存只新建不覆盖、原子落位、保护当前文件、跨平台清理 Windows 文件名、缩略图 best-effort；临时清理失败仍成功并返回 `temp_cleanup_failed` warning 对象。Essentials 是本地可导入来源，`asset_not_local` 只用于 addon 发送边界。Asset Browser 工具侧栏新增只读 `DSH Assets` 面板，把 1–20 个本地资产发送进当前 DSH 草稿（`selection.kind=asset`）。详见 [配置参考](../配置参考.md) §14。
- **dsh-TUI 里也能用。** 在 dsh-TUI 里，Blender 选中会以上下文 chip 的形式挂到下一条消息上；页脚显示 Blender 通道状态（连接 / AI 暂停 / 渲染 / 作业）；`@` 可以提及场景里的对象、材质和集合；`/blender status|doctor|jobs|presence` 不经过模型直接查状态或列出哪些 agent 观察过 Blender。这些都要 dsh-TUI 提供对应接缝，没有就自动不启用。

## 快速开始

**先做这一步：安装随包 addon。** 用本仓库提供的 **blender/addon/dsh_blender_bridge.zip**，它必须是你唯一的 Blender 侧 agent 桥：不要安装或启用 `MCP for Blender`、`blender_mcp` 或任何自带 socket 服务的同类 addon（旧 MCP 桥仍监听 127.0.0.1:9876；3.1 本仓 addon 只主动外连，不占入站端口，但两个 Blender 侧 agent 桥会互相干扰）。无关的普通 addon（建模、材质、渲染、资产库）不受影响。请先在 Blender 里安装并启用它，再做后面的步骤。如果按下面安装后仍然用不了，先回来检查是不是这个 addon、有没有启用、有没有 Connect。

### 前置条件

- 已安装并可用的 DSH（DeepSeek Harness）。
- 从 npm 安装时不需要单独安装 Node.js；只有从源码构建才需要 Node.js `^24.22.3 || >=26.13.1`（24.x 需 24.22.3 及以上，或 26.13.1 及以上），与上游 DSH 的 `engines.node` 一致；CI 使用 Node 24。
- Blender **4.2 LTS** 是已验证版本；4.x 可能可用，5.x 尚未验证。GUI 模式必须先安装随包 addon；无头模式只需要能找到 Blender 可执行文件。
- addon 兼容性：随包 addon 是唯一需要、也是唯一支持的 agent 桥。其他 addon 与之不冲突；旧的 `MCP for Blender` / `blender_mcp` 不受支持（仍可能占用 127.0.0.1:9876），停用即可，不必卸载。
- 可选：如果你想重新构建插件，需要 DSH 源码 checkout。

### 方案 A：从 npm 安装

> **Alpha 3 试用包。** 本地测试请在独立配置中使用提供的 `dsh-blender-plugin-3.1.0-alpha.3.tgz` 和配套的 Blender Bridge `2.2.0`。下方按包名安装的命令适用于该版本已发布到 npm 的情形。新版建模工作流仍需显式启用。

这是支持的安装方式，不需要 `git clone`、`npm ci` 或 `npm run build`。

1. **先安装随包 addon。** 从 [最新 GitHub Release](https://github.com/sixtysevenlf/dsh-blender-plugin/releases/latest) 下载 `dsh_blender_bridge.zip`；在 Blender 中打开 `Edit > Preferences > Extensions > Install from Disk...`，选择 zip，启用 **DSH Blender Bridge**，在 3D 视图按 `N` 打开面板，点 **Connect**。

2. **从 npm 安装 DSH 插件。** 按你使用的 DSH 宿主选择：

   - **DSH Web / DSH TUI：** 使用你实际运行的 profile：

         dsh plugin --profile <profile> add dsh-blender-plugin@3.1.0-alpha.3

     装完后按第 3 步重启 DSH。

   - **DSH Desktop：** 打开 Plugins 页面，安装 bundle `dsh-blender-plugin@3.1.0-alpha.3`。DSH Desktop 通过 Plugins 页面安装后不需要重启 DSH。

3. **重启 DSH（仅 DSH Web / DSH TUI）。** 从 DSH Desktop 的 Plugins 页面安装的用户跳过这一步。

4. **验证安装。** GUI 路线的唯一验收判据是 `doctor` 返回 `kind` 等于 `ok`：

        curl -sS http://127.0.0.1:29877/doctor

   GUI 路线：`curl -sS http://127.0.0.1:29877/health` 和 `/doctor`，`doctor.kind` 必须是 `ok`。

   纯无头路线（不装 addon）：`blender_run(action="submit", kind="headless", script="print('ok')")` 后接 `wait`/`collect`，必须返回作业及其产物。

addon 仍然是唯一支持的 Blender 侧 agent 桥。其他 Blender 侧 agent 桥要停用（旧 MCP 桥仍占 9876；3.1 addon 不占入站端口）；普通建模、材质、渲染、资产类 addon 不受影响。

### 方案 B：让 AI 帮你装

把下面这段提示词交给能执行命令的 AI：

    请先安装并启用最新 GitHub Release 提供的 addon：dsh_blender_bridge.zip。
    如果已有桥接类 addon（MCP for Blender / blender_mcp，或任何 Blender 侧桥接服务
    提供服务的 addon），先停用它；不要卸载用户的其他 addon，也不要要求用户这么做。
    然后从 npm 安装 DSH × Blender 插件到我的 DSH profile：
    dsh plugin --profile <profile> add dsh-blender-plugin@3.1.0-alpha.3
    先读 docs/AI-安装提示词.md 并严格照做；
    最后必须验收：GUI 路线 doctor 返回 kind=ok，
    纯无头路线用 blender_run 的 headless 提交 + wait 能返回产物。
    不要跳过验收，也不要在没验收时声称安装成功。

把完整安装提示词拉到本地：

    curl -fsSL https://raw.githubusercontent.com/sixtysevenlf/dsh-blender-plugin/main/docs/AI-安装提示词.md -o AI-安装提示词.md

安装独立的建模 skill（只给不加载本插件的宿主用；DSH 会随插件自动注册，不需要这一步）：

    curl -fsSL https://raw.githubusercontent.com/sixtysevenlf/dsh-blender-plugin/main/skills/blender-modeling/install.sh | bash

### 方案 C：从源码构建（开发者）

1. **先安装随包 addon。**

   从本仓库的 blender/addon/ 目录下载 **blender/addon/dsh_blender_bridge.zip**。打开 Blender，进入 Edit > Preferences > Extensions > Install from Disk...，选择该 zip，启用 DSH Blender Bridge；在 3D 视图按 N 打开面板，点 Connect。addon 会在 Connect 后主动连接 DSH Gateway（默认 127.0.0.1:29877），不监听端口；升级/替换 addon 后必须重启 Blender（无热重载，旧 3.0.x addon 的 9876 listener 不会自动释放）。如果之前装过单文件 `dsh_blender_bridge.py`，请先停用并移除：3.1 只通过 Blender Extensions 安装这个扩展包。

   只能用这个 addon 作为 agent 桥。若已启用 `MCP for Blender` / `blender_mcp`（或其他 Blender 侧 agent 桥），停用它即可，不必卸载；其他 addon 可以留着。如果后面的安装用不了，先回来检查这一步。

2. **开发者路径：** 克隆仓库并构建。lib/ 是构建产物，不再入库，所以新 clone 必须先构建一次。`npm run setup:dev` 会装好 npm 与 Python 开发依赖（并创建 `.venv`）；除非你在开发这个插件，否则请使用上面的 npm 安装。

        git clone https://github.com/sixtysevenlf/dsh-blender-plugin.git
        cd dsh-blender-plugin
        npm run setup:dev
        npm run build

3. 把插件加入 DSH profile。先把 checkout 软链到 profile，再在 profile 的 package.json 里加依赖和 bundle 条目。

        ln -s /absolute/path/to/dsh-blender-plugin <profile>/node_modules/dsh-blender-plugin

    profile 的 package.json：

        {
          "dependencies": {
            "dsh-blender-plugin": "link:/absolute/path/to/dsh-blender-plugin"
          },
          "dsh": {
            "profile": {
              "bundles": ["dsh-blender-plugin"]
            }
          }
        }

    校验 profile，然后重启 DSH：

        dsh --profile <profile> --dump-config

4. 验收。

    GUI 路线：

        curl -sS http://127.0.0.1:29877/health
        curl -sS http://127.0.0.1:29877/doctor

    GUI 路线唯一验收判据：doctor 返回 kind=ok。没到就是没装好。

    Blender 与 Gateway 由宿主启动：请自行打开 Blender、启用 addon 并点 Connect；3.1 没有模型侧的启动工具。

    纯无头路线（不装 addon）：

        blender_run(action="submit", kind="headless", script="print('ok')")
        blender_run(action="wait", id="<jobId>")

    作业返回且产物里带脚本日志，就说明无头通路正常。此时 doctor 的 bpy 往返不可达是预期现象。

## Profile、配置与端口切换

每个 DSH profile 拥有私有 home（优先级：`DSH_BLENDER_HOME` → 宿主注入的 `DSH_BLENDER_PROFILE_HOME` → `$DSH_HOME/dsh-blender/profiles/<encoded>-<hash8>` → legacy 回退）；共享 root（`DSH_BLENDER_SHARED_HOME` → `$DSH_HOME/dsh-blender` → `~/.dsh/dsh-blender`）存放跨 profile 的端点登记与共享视觉资产，覆盖它**不移动** profile home、profile 锁、queue/jobs。profile 单写者锁（`.dsh-blender-profile.lock`，失败 `profile_in_use`）阻止两个活宿主共享同一 profile 的 queue/jobs/state。

- **Gateway 端口**：默认 **29877**。DSH Web 配置页（设置 → Blender 与已安装插件行配置）修改当前 profile 的端口，确认停止活跃会话（已停止会话**不会自动恢复**），无需重载插件即可热重启 Gateway。切换期间请求快速返回 `switch_in_progress`（HTTP 409）；失败返回 `switch_failed` 并尽可能恢复旧 Gateway/配置。宿主崩溃时 Gateway 子进程随之退出，不留 guard 或孤儿。
- **Blender add-on 发现**：addon 从 `DSH_BLENDER_SHARED_HOME`（或偏好 `shared_home`）只读共享端点记录（`host-<sha256(hostId)[:16]>.json`），在 N 面板列出多个 host，保存 `bound_host_id`/`bound_port` 或手工 `gateway_port`。`auto_follow` 默认关闭：绑定 host 端口变化需确认/拒绝，开启后自动跟随；显式 env/手工端口锁定优先。
- **迁移与视觉**：profile 模式首次启动一次性把旧用户/旧共享配置迁移到 profile home，并写 `.dsh-blender-config-migration.json`；端口/监听键不迁移，旧文件不被改写。共享视觉资产位于 `<shared root>/vision/` 并被各 profile 复用；旧 `vision_detect` / `models.yml` 路径仍为 YOLOv5 only（`YOLOv5 only`，每个 profile 默认 `yolov5n`），通用 `vision_infer` 通过 `model.json` manifest 支持 classification、embedding、object_detection、semantic_segmentation、face_detection 等已验收任务（见 [vision-models.md](../vision-models.md)）。DNN 有三条并行路径——默认 OpenCV CPU、可选托管 ONNX Runtime（CPU/CUDA/DirectML，仅人工确认后安装）、自备 `vision.venv` / 高级 `executionProfile`——绝不自动下载模型或自动安装运行时。详见 [配置参考](../配置参考.md) §2.2、§6、[vision-custom-backend.md](../vision-custom-backend.md)、[vision-runtimes.md](../vision-runtimes.md) 与 [MIGRATIONS.md](../../MIGRATIONS.md)。
- **资产库**：DSH 托管库根是 `<profile home>/assets`，由当前 profile 私有 home 派生，经握手 `settings.assets.root` 下发给 addon（headless 读 `DSH_ASSET_ROOT`）；**没有 host `assetLibraryDir` 配置键**。用户选的外部可写 Blender 库保存时资产归属该库；Python saver 只写显式 `SaveTarget`，由 `register_target_provider` seam 注入。`asset_list` / `asset_get` / `asset_help` 对文件库 session-free，但 `current_file` 参数即使 `dry_run` 也要求只读 GUI 会话；`asset_save` / `asset_import` / `asset_selftest` 需写门。`asset_get` 最多附 1 张临时 PNG 并总是 best-effort 清理；列表不返回像素。详见 [配置参考](../配置参考.md) §14 与 [操作教程](../操作教程.md) §13。

## 工具

插件提供 6 个模型工具；plan、审计、装配、导出、评估等操作都收在 `blender_op`（37 family / 246 op）里，所以工具面保持很小。

| 工具 | 它能给你什么 |
|---|---|
| blender_session | GUI 会话生命周期与归属：list/status/doctor、attach、claim/release、写作用域 grant/revoke、暂停状态、presence，以及 `action=txn` 快照/标记回滚。Blender 与 Gateway 由宿主管理。 |
| blender_op | 能力目录（`op="catalog"`，37 family / 246 op）与执行入口，覆盖建模、审计、装配、交付、评估；另有 `action=loop|opt|preset`。执行 op 需要 ready 的 GUI 会话。 |
| blender_py | 在已 attach 的 GUI 会话里执行 Python，内核跨调用保留；`see=true` 顺带回一帧。仅 GUI，没有无头回退。 |
| blender_see | 仅用于 GUI 取帧：`viewpoint=viewport|camera|custom`、`mode=frame|sequence`，固定宽高比分档。相机动画与批量渲染走 `blender_run(kind="render")`。 |
| blender_run | 唯一作业入口：`action=submit` 配 `kind=render|headless` 立即返回 job id；`status/wait/collect/cancel/list` 管理作业；`action=tune` 管渲染性能。 |
| blender_inspect | 列出并执行 addon 的可执行只读命令（`command=` + `args=`）；已删除的写命令返回 `wrong_tool` 提示。 |

3.0 的旧工具名不再注册；迁移表见 [MIGRATIONS.md](../../MIGRATIONS.md) §0.3.

## Agent 预设（`blender-all`）

插件 bundle 自带一条 DSH agent 预设：id `blender-all`，显示名 **Blender 综合（建模 + 动画）**，order 40。该预设是 PTC 会话：顶层唯一可直接调用的工具是 `run_code`；6 个 `blender_*` 工具与预设内的通用工具（当前平台 shell、文件 read/read_image/write/edit、glob/grep、后台作业、联网搜索/fetch）都在 `run_code` 内通过生成的 `tools.*` SDK 调用。

- **原生组成：** `persona`（一句英文 prefix + 英文精简版 suffix，对齐 DSH 内置与 Flash 预设思路）、`tool-registry-ptc`、`tool-bash`（Windows 禁用）/ `tool-pwsh`（非 Windows 禁用）、`tool-jobs`、`tool-fs`（`applyPatch: false`）、`tool-fs-search`（`sampleOverCapGlobResults: false`）、`tool-web`（`fetch: true`），以及 compaction 组（`compaction-basic`、`command-compact`、`tool-result-pruner`，阈值 8192 / 4096 / 1024）。
- **不过滤第三方插件：** 预设不声明作用于全局工具的 allow / deny / restrict 过滤规则，也不禁用或改写其他插件行；用户额外安装的 profile 插件注册的工具仍会出现在 SDK 中并可在 `run_code` 内调用。
- **宿主支持：** 仅 DSH 0.3.x（验证于 DSH Desktop 0.3.0-rc.3）；旧版本不支持、行为未验证。
- **生效方式：** 预设随 bundle patch 分发。DSH Desktop 需完全退出并重启应用，DSH Web 需刷新页面才会加载；已有会话保持各自记录的预设，新建会话才会使用 `blender-all`。
- **提示词预算（tokens 口径，不是字符数）：** persona prefix + suffix 硬上限 16,000 tokens（保守估算 4,943 tokens）。提示词为英文精简版，对齐 DSH 内置与 Flash 预设思路，保留最小建模/动画流程骨架与硬约束，Blender / 3D 工作优先使用 DSH Blender 插件工具（bpy/Blender Python 通过 `blender_py` 或 `blender_run(kind="headless")` 执行，shell/CLI 仅作为插件未覆盖场景的 fallback），不内联 skill 常见坑/深水经验，不复述自动注入的 PTC 指令、工具 guidance 与 PTC SDK 声明，也不重复 `blender_op(op="catalog")` / 家族 help / `animation_help` 可查的 op 清单与参数表。本预设新增的提示词——persona prefix/suffix、预设挂载工具插件注入的 guidance、PTC-only 指令与 SDK 固定说明、`run_code` schema、预设挂载的 DSH 工具的 PTC SDK 声明——优先 ≤16,000 tokens，硬上限 ≤20,000 tokens。只安装 `dsh-blender-plugin` 的干净 profile（DSH 0.3.0-rc.3）下，DeepSeek Messages `count_tokens` 实测预设新增提示词为 8,517 tokens。不计入：DSH base/web 固定 sections、Computer Use（`computer-use:dsh-cua` 与 `cua_run_code`）、Blender 6 工具声明，以及其他全局/第三方插件工具与提示词。整个系统提示词总量受宿主与额外插件影响，不作为本预算对象。统计口径、条件与实测值见 [操作教程](../操作教程.md)。

## Agent 观察视锥

每次 `blender_see` 成功后，Gateway 会把这次观察的位姿、投影矩阵和宽高冻结进 presence；用户之后移动视口，视锥仍停在 agent 当时看的位置。Blender 视口里画蓝色视锥和短号标签（默认用 A 加数字的短号），N 面板的 Agent Presence 区域可以改颜色、切换按 agent 配色、显示/隐藏短号，并逐行隐藏某个视锥。短号只用于显示，后端身份是稳定哈希。

DSH Web 客户端在右侧栏提供 Blender Presence 标签页（右侧栏引导页也有入口），列出每个 agent 的短号、最近活动和观察方式；在输入框执行 `/blender-presence` 可打开该标签页，不会提交消息。`full=true` 的整窗口截图没有独立观察位姿，只在 Blender 状态栏短暂提示，不覆盖上一次视锥。

## 虚拟显示（virtual-gui）

Windows 与 Linux 上 Gateway 可以为 agent 拉起一个隔离的 Blender GUI。Windows 在 V0 验收后默认 `auto`；Linux 是需要显式开启的 preview。agent 启动仍默认被拒绝：插件配置 `allowVirtualGui` 默认 `false`，人类需在 DSH Blender Presence 标签页打开开关（开关只在当前 DSH 进程生效，重载后回到配置值）；该标签页同时显示已连接的 user-gui Blender 数量。缺依赖时绝不静默启动：`blender_session start kind=virtual-gui` 返回 `stage=config` 和确切安装命令，`/blender doctor --fix`（或 addon 偏好设置按钮）只执行同一份安装计划。一键安装仅限 Ubuntu 22.04/24.04 与 Debian 12 的 `xvfb`（走 `pkexec`）；VirtualGL 必须来自官方仓库，GPU 驱动只检测不安装，不支持的平台给手动命令。详见 [配置参考 §5.7](../配置参考.md)。

## 建模工作流（实验性，显式开启）

新建模工作流包括 `blender-modeling` 预设、原生知识目录、任务账本、只读进度视图、建模内核与评估。它**默认关闭**，9.11 的推荐入口切换仍待验收。分别核实 DSH Web 和 Desktop 的版本。仅在 `0.4.0-alpha.2` 上，将该端插件配置 `modelingTrialVersion` 填为这个精确版本，重启宿主后新建「Blender 建模」会话。进程环境变量 `DSH_BLENDER_MODELING_ROLLOUT` 优先，即使为空或格式错误也不会改用插件设置。回退时同时清空设置并移除环境变量。模型不能自行开启试用。

离线调用 `blender_session(action="help")` 即可查看 `WORKFLOW` 中的目标版本、注册的技能入口、可识别的当前预设和可用动作数。还要核对模型实际读取的技能。若要在后台新建工程，先从 `blender_run(action="help")` 查询 `modeling_batch` 可用子集。用 `wait` 看终态摘要，缺细节时再 `collect`。交付前用原始 `scope_lock` 复核范围并核对最终文件。

- **安装与启动：** 按上文安装（DSH Web：`dsh plugin --profile <profile> add dsh-blender-plugin@3.1.0-alpha.3` 后重启；DSH Desktop：Plugins 页面安装 bundle，无需重启），重新加载插件后**新建**会话并选择预设 `blender-modeling`（需切片 `2.1`；知识目录与短入口用 `2.2`／`2.3`，可选预载 `2.8` 可能不可用、继续主动读取即可，软指引 `2.9`）。账本动作与只读视图是 Host-local，不要求 Blender 连接；内核与几何节点动作需要 `doctor` 为 `ok` 的 ready GUI 会话。
- **参数形状与恢复：** 建模动作都是 `blender_op` 的 op，带顶层闭合 `modeling` 对象：任务树 `modeling_task_*`（`modeling_task_create` 的 `requirements {goal, constraints, delivery, acceptance, parameters, budgets}`）、内核 `modeling_observe`／`modeling_bevel_*`／`modeling_boolean_add`、几何节点 `modeling_gn_*`（共享树写入需显式 `shared: true`）、只读评估 `modeling_evaluate`（证据经 `modeling_task_evidence` 登记后再 `modeling_task_complete`）。失败时检查 `failure {code, scene_changed, recovery}`。遇到 `needs_recovery` 先停写并核查现场。旧证据过期时，用 `modeling_task_reopen` 重开、重新评估并用当前 `acceptance_version` 完成。数值预算未标 `hard` 时是可覆盖的 `planned` 计划；截图是软规范，既不阻断也不产生 `pass`。
- **查询可用动作**时，用 `blender_op` 传入 `op=catalog` 和 `args={"family":"modeling"}`。全部启用且运行依赖齐全时共 62 项（8 H + 48 P + 6 C），包括 8 个宿主任务动作、48 个场景动作、6 个无需会话的纯计算动作。8.3 包含 `modeling_box_create`。需要保留可调效果时，用 `modeling_effect_add` 配合 `keep_live`，固化须显式选择 `bake`。场景动作要传 `session_id`。8.8 的 16 个受保护计划用 `args`，预览也需要独占会话。`blockout_batch` 须传 `cleanup:false`。修改装配前可用 `asm_repair` 配合 `dry_run:true` 预览。节点编辑先查 `domain.gn.edits`，改线后重读当前控制标识。
- **用空场景试做。** 将[建模指南](../modeling/user-guide.md)第 4、5、6 节的首个 JavaScript 代码块依次放在同一次 `run_code` 调用里。确认场景可写后，分别建立倒角方块和程序网格。从 `added.domain.modifier` 取倒角引用，编辑节点树后更新树引用，连线用 `domain.gn.interface.bpy_identifier`，实例调参用 `domain.gn.interface.identifier`。四行网格的顶点数应从 12 变到 20。子卡只记录观察，质量和交付结论另查。
- **核对预算读数。** 一个实体方块和两个可调实例，每件 12 个三角面，合计 36 个。把实例展开后，三角面仍为 36 个，未展开实例数降为 0。样本、误差与适用范围见[测量报告](../modeling/calibration-report.md)。五项推荐预算仍未赋值。
- **当前证据与限制。** 此前双端受控联测未调用推理，每端完成 45 次几何节点操作、1 次初始化脚本并记录 19 条账本事件。质量判定为 `degraded`，交付门保持 `blocked`。两端可见的“建模任务”只读面板已实测。Web 由本人连接本机 Host。Desktop 可在欢迎页选择“添加 API Key”再选“稍后配置”，无需登录 DeepSeek 账号即可进入。断连时看最后成功时间，重连后核对离线期间写入的进度。真实几何证据的可见重开联测仍待完成。新动作保持显式开启，旧入口继续保留。DNN 由独立变更负责。

完整说明见[建模工作流用户指南](../modeling/user-guide.md)、只读视图双端步骤见[建模任务只读视图说明](../modeling/tasks-guide.md)、开关与回退见[启用与回退](../modeling/rollout-and-rollback.md)、操作教程见[操作教程](../操作教程.md) §1.11。

## 文档

- 曲面算法：[skills/blender-modeling/references/曲面算法.md](../../skills/blender-modeling/references/曲面算法.md)
- 操作教程：[docs/操作教程.md](../操作教程.md)
- 建模工作流（实验性，显式开启）：[docs/modeling/user-guide.md](../modeling/user-guide.md)
- 建模任务只读视图（DSH Web / DSH Desktop 安装与打开）：[docs/modeling/tasks-guide.md](../modeling/tasks-guide.md)
- 配置参考：[docs/配置参考.md](../配置参考.md)
- AI 安装提示词：[docs/AI-安装提示词.md](../AI-安装提示词.md)
- 部署 SOP：[docs/部署SOP.md](../部署SOP.md)
- 第三方安装清单：[docs/给第三方的安装清单.md](../给第三方的安装清单.md)
- DSH 升级适配：[docs/DSH-更新适配.md](../DSH-更新适配.md)
- 架构说明：[docs/architecture.md](../architecture.md)
- 建模 skill：[skills/blender-modeling/](../../skills/blender-modeling/)
- 版本说明：[GitHub Releases](https://github.com/sixtysevenlf/dsh-blender-plugin/releases) 与 [CHANGELOG.md](../../CHANGELOG.md)

## 常见问题

| 现象 | 处理 |
|---|---|
| doctor 没回 kind=ok | 检查 Blender 是否在跑、addon 是否 Connect。GUI 路线只认这一条。 |
| 没有 GUI | 逐步交互需要 GUI 会话。用 `blender_run(kind="headless")` 提交后台作业，再用 `action="wait"`/`collect` 收取；渲染图从作业产物里取。 |
| 另一个会话正在写同一个场景 | 用 `blender_session(action="grant", scopes=...)` 声明写作用域，或 attach 另一个 GUI 会话；并行作业走 `blender_run` 即可。 |
| 还在启用旧 MCP for Blender / blender_mcp | 停用它（不必卸载），改用随包的 DSH Blender Bridge addon；3.1 桥主动外连不占端口，但两个 agent 桥会互相干扰；旧 MCP 桥仍监听 127.0.0.1:9876。 |
| 图生成了但没附上 | 升级到最新构建（已包含 Windows 路径修复）；仍不行就直接打开返回的路径。 |
| 按下面步骤装完还是用不了 | 先检查 addon：只支持 blender/addon/dsh_blender_bridge.zip，并且必须启用、必须 Connect。 |

## 开发

- Node.js `^24.22.3 || >=26.13.1` 是支持的版本范围，与上游 DSH 对齐；CI 使用 Node 24。
- 开发环境：克隆后运行 `npm run setup:dev`，它会探测 Python 3.11+、创建或复用 `.venv`，安装
  `requirements-dev.txt`、`requirements-typecheck.txt` 与 npm 依赖（仅当 `node_modules` 缺失时才跑
  `npm ci --legacy-peer-deps`）。`npm run setup:dev -- --check` 只验证不写入；
  `npm run setup:dev -- --force` 重建 `.venv`。`.venv` 与 `node_modules` 都不入库。
- Python 测试需要装有 `pytest` 的虚拟环境（virtualenv，由 `npm run setup:dev` 创建）。测试会自动探测
  `.venv`；需要换解释器时用 `PYTHON` 指向别处（Windows 另设 `PYTHONIOENCODING=utf-8`、
  `PYTHONUTF8=1`）；测试直接导入 TypeScript 源码。
- 完整门禁是 `npm run gate`（exit 0 通过、1 失败、3 阻塞）。命令的唯一事实源（构建、typecheck、测试、lint、打包）见
  [`AGENTS.md` §1](../../AGENTS.md#1-commands-single-source)；`lib/` 由 `src/` 重新构建，不要手改。
- 测试分层、fixture 与各层命令：[`tests/README.md`](../../tests/README.md)。
- 贡献流程：[English CONTRIBUTING](../../CONTRIBUTING.md) · [中文 CONTRIBUTING](./CONTRIBUTING.md)。
- 随包 skill 真源：`skills/blender-modeling/`。

## 支持

如果这个项目对你有帮助，欢迎在爱发电支持开发：<https://afdian.com/a/sixtysevenlf>

## 许可

DSH 宿主插件本体为 BSD-3-Clause（见仓库根 [LICENSE](../../LICENSE)）。随包的 Blender 扩展位于
[`blender/addon/`](../../blender/addon/)，按 GPL-3.0-or-later 分发（见 [blender/addon/LICENSE](../../blender/addon/LICENSE)），
并包含源自 [ahujasid/blender-mcp](https://github.com/ahujasid/blender-mcp) 的 MIT 代码；其版权与 MIT 声明保留在
[blender/addon/NOTICE](../../blender/addon/NOTICE)。随包建模 skill 为 MIT；见 skills/blender-modeling/LICENSE 与 NOTICE.md。
Blender 是 Blender Foundation 的商标。