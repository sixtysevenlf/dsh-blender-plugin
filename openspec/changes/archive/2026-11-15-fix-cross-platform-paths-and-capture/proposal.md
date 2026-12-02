# Proposal

## Why

三个在 `v3.1.0-alpha.1` 之后仍可复现的现场故障，根因都在「宿主与 Blender 之间只传了一份有歧义的路径/状态」，而不是参数校验或文档表述：

- **#94**：WSL 宿主 + Windows Blender 时，注入到 Blender 的 `__file__` 仍是宿主 POSIX 路径。`runtime/` 下 15 个 facade 都靠 `__file__` 反解插件根再 `importlib.import_module("runtime.py._facade")`，于是 `blender_op` 的 audit/gate/qc/contract 等家族直接 `No module named 'runtime'`。alpha.1 里 `blender_see` 不受影响，但 feat 分支把 `/host/*` 拆到 `render/view_host_impl` 后，`runtime/py/render/view.py` 也加了同一套 `_ROOT` 逻辑，**不修就会在 alpha2 把 `blender_see` 一起带崩**。
- **#99**：`output="//render/frame_####"` 这一文档化用法必失败，而且报的是假的 `blender_exe_missing`。根因是 `output` 一个字符串同时当了「Blender 渲染模板」和「宿主 mkdir / 产物收集目录」：`path.dirname("//render/frame_####")` 在 Windows 上等于 `\`，`mkdir` 抛 EPERM，异常又被 `prepareFailure` 一律归因成「Blender 起不来」。
- **#98**：GPU 读回在个别驱动上返回「尺寸正确、颜色被强制成灰度」的结果。`_texture_rgba` 已经把布局类问题变成抛错，`viewport`/`custom` 会因此自动降级到 `render.opengl`；但「颜色错但不抛错」仍然静默输出花图，`camera`/`current` 两条 mode 连抛错都不降级。

三者共同的可观测后果是是同一条：模型拿到一个看起来成功、实际不可用的结果，或者拿到一条把用户指向错误方向（改 `blenderExe`）的错误。修的不是某个平台的边角，而是「宿主路径/能力必须在交给 Blender 之前就变成 Blender 侧形态，并如实报告降级」这一条契约。

同一类缺口在 PR #96 里已经出现过一次：EEVEE 引擎标识在 4.2–4.9 叫 `BLENDER_EEVEE_NEXT`、5.0 起又改回 `BLENDER_EEVEE`，而 worker 预热、perf 助手与 GPU 前导硬编码了旧名。main 上的修复换成了版本门，但只改了三个调用点：`rig.py` 仍是相反的试错顺序、赋值失败仍被 `except Exception` 收成 `ok:false` 且不回退、用户面 `engine` 参数仍原样透传（文档还写着 `_NEXT`）。这是同一条「把会变的平台事实写死」的毛病，所以在本次一并收口。

## What Changes

- **注入给 Blender 的模块路径改为 Blender 侧形态**：`injectModule` 与 `preloadChunk` 写 `__file__` 时走宿主已有的 `blenderPath()`；`K.runtime_dir` 同步映射。这样 WSL+Windows（`\\wsl.localhost\…`）、Windows、macOS、原生 Linux、WSL+同 distro Linux Blender（identity）五种组合都由同一个纯函数判定，不再依赖 Python 侧 `__DSH_NATIVE_POSIX__` 的挂载点猜测。
- **注入失败要能自解释**：facade 导入失败（`No module named 'runtime'`）时，错误里带上实际注入的 `__file__`、`wslPathShared(PY_ROOT)` 三态与 `fix`，不再退化成「Blender 有问题」。
- **`output` 契约收口为「宿主形态 + `//` 是唯一的 Blender 相对形式」**：`//` 路径按 `.blend` 所在目录解析出宿主侧收集目录，`//` 原样交给 Blender；绝对路径先做宿主形态归一（`winToWsl`）再做 `dirname`/`mkdir`，交给 Blender 时用 `blenderPath`；纯相对路径、`//` 缺 `file`、`outdir` 与 `output` 冲突一律 `render_output_invalid`（`stage=config`）结构化拒绝。
- **帧模板不再被改写**：只有不含 `#` 的目录式模板才补尾分隔符，`frame_####` 保持原样（现在会被改成 `frame_####/`，产物落进字面量目录）。
- **作业准备阶段的失败不再冒充 `blender_exe_missing`**：新增 `render_output_invalid`（`stage=config`）一类，携带解析出的宿主目录与原始异常；`blender_exe_missing` 只留给真的 spawn 失败。
- **`file` 交给 Blender 时做路径映射**：文档一直声称「自动映射」，队列路径实际是原样透传；补上 `blenderPath(file)`（render 与 headless 两处）。
- **GPU 读回能力探针 + 全 mode 降级**：把 `selftest()` 里的「清屏→读回→首像素比对」抽成共享探针，结果缓存在持久内核 `K`（每 Blender 进程一次，几毫秒）；探针失败时 `camera`/`current` 也降级到同会话的 `render.opengl`，并在回执里给 `fallback_from` 与 `warning`（明确说明降级丢失 overlays / `background=false` / `color_management`）。
- **EEVEE 标识与 `engine` 参数在运行期解析**（承接 PR #96）：#96 已把 worker 预热、perf 助手与 GPU 前导的硬编码 `BLENDER_EEVEE` 改为版本门（4.2–4.9 用 `BLENDER_EEVEE_NEXT`，5.0+ 用 `BLENDER_EEVEE`），本 change 补完三处缺口：`runtime/py/render/qc_render_impl/rig.py` 仍是相反的试错顺序；四处赋值失败仍被 `except Exception` 收成 `ok:false`，没有回退到另一个名字；用户面 `engine` 参数仍被原样写进 `s.render.engine`，而文档把 `BLENDER_EEVEE_NEXT` 写成唯一合法值——5.x 用户照文档传会吃 enum 错误。改为「版本门 + 失败回退另一个名字 + 宿主侧别名归一」，`engine` 接受 `eevee` / `BLENDER_EEVEE` / `BLENDER_EEVEE_NEXT` / `CYCLES` / `BLENDER_WORKBENCH`，其他值入队前拒绝。
- **文档与 CHANGELOG**：`output` 语义、`//` 示例、`passes` 与 `output` 的优先级（给了 passes 时 `output` 不生效）、`blender_see` 降级告警的含义，写入操作教程与工具参数描述；CHANGELOG 记一条 alpha2 修复。

不是 **BREAKING**：工具名、op/family/route 计数（6 tools / 36 families / 239 ops / 25 addon commands / 29 routes）、协议 12、addon 版本都不变；`//` 与绝对路径的合法用法保持可用，被拒绝的只有本来就必然失败的输入。

## Capabilities

### New Capabilities

- `blender/job-queue`: 本 change 只 **ADDED** 渲染作业的输出路径解析、作业准备失败归因，以及渲染引擎标识/`engine` 参数解析三组需求。该 capability 目前只在进行中的 `gateway-topology-3-1` 里以 delta 形式存在（`openspec/specs/` 尚无此目录），所以本 change 以「新 capability」引入、只追加不修改，两个 change 归档顺序任意都不会互相覆盖。

### Modified Capabilities

- `plan-op-dispatch`: 新增「注入 Blender 的模块路径必须是 Blender 侧形态、且注入失败必须给出可诊断原因」的要求；现有「Catalog op 必须在声明入口可解析」「链接层不得白名单漂移 op」「worker/无头入口与主入口一致」保持不变。
- `blender/sessions`: 新增「see 的 GPU 读回能力按进程探测一次」与「读回不可用时降级必须在回执里如实报告」两条要求；现有「failed GUI capture MUST NOT fall back to a headless Workbench render」不变——降级只发生在同一 GUI 会话内的 `render.opengl`。

## Impact

- **代码**：`runtime/core/kernel/api.ts`（两处 `__file__` 注入 + 注入失败提示）、`runtime/paths.ts`（`__RUNTIME_DIR__` 占位符映射；`GPU_PRELUDE` 的引擎赋值加回退）、`runtime/core/queue/spawn-executor.ts`（render 分支改为调用新模块；`engine` 别名归一）、新增 `runtime/core/queue/render-output.ts`、`runtime/core/queue/job-args.ts`（headless `file` 映射）、`runtime/py/render/view.py`（`_readback_probe` + camera/current 降级 + 告警）、`src/tools/see/capture.ts`（确认 `warning`/`fallback_from` 透出）、`runtime/py/core/worker.py` / `runtime/py/core/perf.py` / `runtime/py/render/qc_render_impl/rig.py`（引擎标识选择统一为版本门 + 失败回退）。
- **API/协议**：无协议或计数变化；`blender_run(kind=render)` 的部分非法输入从「假的 blender_exe_missing」变为 `invalid_params` / `render_output_invalid`（**行为修正**，需要 CHANGELOG 与教程同步）；`engine` 从「只认一个 EEVEE 名字」变为「接受三个别名、运行期解析」，未知名改为入队前 `invalid_params`（**行为修正**）。`blender_see` 回执新增 `fallback_from`/`warning` 字段（附加字段，向后兼容）。
- **依赖/平台**：不引入新依赖。UNC 首次 import 的延迟需要在真 WSL+Windows 上实测记录（仅观测，不改架构）；`__pycache__` 可能写回 WSL 侧插件目录（已在 `.gitignore`）。
- **测试与门禁**：新增 `render-output` 纯函数单测（含 `//`、绝对路径、目录式模板、拒绝分支）、注入路径的源码守卫与决策表、`view.py` 探针/降级单测（stub GPU 读回）、`engine` 别名归一与四处引擎标识调用的行为单测（替换 `tests/unit/python/test_engine_compat.py` 里「测试内复制表达式」的写法），并保持 `check:contract`、`check:python-static`、`check:function-budget`、`npm test` 全绿；`capture`（view.py）与 `SpawnJobExecutor.start` 已登记在软带，改动后不得越过 120 行硬上限。
- **文档/用户可见**：`docs/操作教程.md`（`output` 语义、`engine` 别名、see 降级告警）、`docs/配置参考.md`（路径映射表）、`docs/部署SOP.md`（默认引擎不再写死一个名字）、`docs/EEVEE-工作要点.md`（标识选择与回退规则）、`src/tools/run/index.ts` 的 `output`/`passes`/`engine` 描述、`CHANGELOG.md`；`docs/zh/README.md` 与 `README.md` 仅在需要提及 alpha2 修复时同步。
- **非目标**：不改 `__DSH_NATIVE_POSIX__` 判据（WSL+Linux Blender 的反向映射另开 change）；不做 `runtime/py` 暂存副本方案；不给 `passes` 增加基于 `output` 的输出路径（保持「passes 自己拥有 outdir」）；不重新设计 `blender_see` 的取景参数；不改 #97（已在 feat 分支修好，随 alpha2 发布）；不新增渲染引擎、不改引擎默认值，也不把 render passes 的 5.x File Output API 分支收进本 change（那是另一个版本兼容面）。
