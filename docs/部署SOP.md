# 部署与自检 SOP（写给 AI 执行的标准作业程序）

> 格式借鉴 lurenjia-l/dsh-blender-stylized-shading 的 AI_DEPLOY.md：**目标与完成标准 → 环境探测 → 安装 → 连接 → 自检 → 汇报 → 排障**。
> 原则：**先探测，别猜**；每一步都要有可验证的判据；失败给出明确的下一步而不是笼统报错。

> **当前版本口径（2026-12-24）**：插件 **v3.1.0-alpha.2.1** · **6 个模型工具** · plan catalog **36 family / 239 op** ·
> addon **v2.1.1**（protocol **13**）· Gateway `127.0.0.1:29877` · addon 主动连接（无入站端口）· 历史说明：旧默认 39877/9877 仅保留在历史记录中。
> 验收判据：**GUI 路线 = `doctor` 回 `kind=ok`**；**纯无头路线**（不装 addon）= `blender_run(action="submit", kind="headless")` 出产物自证
> （doctor 的 bpy 往返不可达属预期）。**默认先开 GUI**；无 GUI 时用后台无头作业独立建模，它是备用路径。

## 0. 目标与完成标准

目标：让 DSH 侧 **6 个模型工具**在本机调通；有 GUI 时走 GUI（`blender_py` / `blender_see`），没有 GUI 时用**后台无头作业**（`blender_run(kind="headless")`）同样能建模/出图。
plan catalog 应能列出 **36 family / 239 op**。

完成标准（**通用项 + 你选的路线**全部满足才算装好）：
- **通用**：`blender_op(op="catalog")` 能列出 **36 family / 239 op**；
- **通用**：`blender_inspect()` 能列出 addon **25 条命令**（18 常驻 + 7 集成门控；21 只读 + 4 内部）；
- **通用**：`blender_run(action="tune", op="status")` 能返回 `engine` 字段（默认 EEVEE；QC/白模渲染用 Workbench）。EEVEE 的枚举标识随版本：4.2–4.9 是 `BLENDER_EEVEE_NEXT`，5.0+ 又回到 `BLENDER_EEVEE` —— 看到 `_NEXT` 不是装错；
- **通用**：`blender_op(op="qc_self_check")` 返回 `iou_self = 1.0`；任一渲染类调用产出的 PNG **不是黑图**（可看 `qc_compare` 对照图）；
- **GUI 路线**：`blender_session(action="doctor")` 返回 `kind=ok`（TCP + ping + bpy 往返三级都通）；
- **纯无头路线**（不装 addon）：`blender_run(action="submit", kind="headless", script="print('ok')")` → `wait`/`collect` 能拿回产物即视为通道可用
  （doctor 的 bpy 往返不可达属预期，不是装坏）。

## 1. 环境探测（先做，别猜）

| 探测项 | 命令 | 期望 |
|---|---|---|
| Blender 进程 | 任务管理器 / `tasklist` 里有 `blender.exe` | 有 GUI 最方便；**没有也可以**（blender_run 后台无头作业独立跑） |
| addon 实例 | `blender_session(action="status")` | Gateway 列出 ready 实例（addon 主动连接） |
| 插件后端 | `blender_session(action="doctor")` | `kind=ok`；若 `blender-unreachable` 先确认 Blender 已打开并 Connect，或改用无头 |
| 写作用域 | `blender_session(action="grants")` | 别的会话持有时写操作会被拒绝（只读 op 豁免） |
| 引擎 | `blender_run(action="tune", op="status")` | 默认 EEVEE（4.2–4.9 显示 `BLENDER_EEVEE_NEXT`，5.0+ 为 `BLENDER_EEVEE`）；QC/白模用 Workbench |

## 2. 安装插件

普通用户从 npm 安装（不需要 clone 或构建）：

~~~bash
dsh plugin --profile <profile> add dsh-blender-plugin@3.1.0-alpha.2.1
dsh --profile <profile> --dump-config | grep -A3 dsh-blender-plugin
# 然后重启 DSH
~~~

只有修改插件源码时才需要 clone + `npm ci --legacy-peer-deps` + `npm run build`，再把 checkout 以 `link:` 方式装进 profile。

## 3. 连接 Blender addon（人工一步）

1. Blender 里 `Edit ▸ Preferences ▸ Extensions ▸ Install from Disk...` 选 `blender/addon/dsh_blender_bridge.zip`，安装并启用本仓 **DSH Blender Bridge** addon（**v2.1.1+** / protocol 13）。旧单文件 `dsh_blender_bridge.py` 与旧 `MCP for Blender` 均不再支持，如已安装请先停用并移除（见 [../MIGRATIONS.md](../MIGRATIONS.md)）；
2. 3D 视口按 `N` → **DSH Blender Bridge** 面板 → **Connect**（addon 主动连接 Gateway，默认 29877）；
3. 回到 DSH 跑 `blender_session(action="doctor")` 复核；
4. Gateway 由 DSH 宿主启动；模型面没有 launch/restart 工具，Blender 由用户自己打开并 Connect。

## 4. 自检（部署后必须做）

~~~text
blender_session(action="doctor")                 # 通道三级体检（kind=ok）
blender_op(op="catalog")                          # 36 family / 239 op
blender_inspect()                                 # 25 条命令 + 5 个集成状态
blender_run(action="tune", op="status")           # 引擎/采样/光追状态
blender_op(op="qc_self_check")                    # QC 算法自检（自比 IoU 应为 1.0）
blender_see()                                     # 回一帧视口（有 GUI 时）
blender_run(action="submit", kind="headless", script="print('HEADLESS {ok:1}')")  # 后台无头作业
blender_run(action="wait", id="<jobId>")           # 收日志与产物（无头备用；默认先开 GUI）
~~~

## 5. 向用户汇报的格式

1. 结论（能用 / 不能用，以及是 GUI 还是无头通路）；2. 判据（doctor 的 kind、catalog 的 34/228、engine、qc_self_check 的 iou_self）；
3. 未判明项与下一步（如果某步失败，给出具体修法）。

## 6. 排障速查

| 症状 | 先看 | 常见原因 |
|---|---|---|
| 工具报"后端不可用" | 是否 `blender.exe` 在跑 / Gateway 29877 是否在 | Blender 没启动；或 addon 没 Connect；或 Gateway 没起来（重启 DSH 宿主） |
| `doctor` 报 `main-thread-busy` | 是不是刚跑过重活 | 主线程被占；重活改走 `blender_run(kind="headless")` / `blender_run(kind="render")` |
| 工具数不是 6、catalog 不是 34/228 | 插件版本 / 是否重启 | 安装 v3.1.0-alpha.2.1 后**重启 DSH**；`--dump-config` 确认 profile bundle 已加载 |
| `blender_py`/`blender_see` 连不上但无头可用 | 是否有 GUI | 纯无头：用 `blender_run(kind="headless")` 提交后台作业 |
| 渲染暗部纯黑 | `docs/EEVEE-工作要点.md` §2 | `Shader to RGB` 只含直接光；用双 Background + Is Camera Ray 或加环境灯 |
| 渲染很慢 | 是否冷启动 | EEVEE 首帧着色器编译约 16 s → 用同一个 GUI 会话（`blender_py`）热迭代 |
| QC 分数与历史不可比 | `engine_at_qc` | 换了引擎（EEVEE ↔ Cycles）；判据只在同引擎内可比 |

> 相关文档：`docs/操作教程.md`（工具逐个上手）· `docs/配置参考.md`（配置项 + 引擎索引）· `docs/EEVEE-工作要点.md`（引擎与材质踩坑）·
> `docs/AI-安装提示词.md`（可粘贴给任意 AI 的安装提示词）。
