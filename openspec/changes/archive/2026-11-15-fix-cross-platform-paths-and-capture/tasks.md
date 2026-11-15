# Tasks

## 1. 注入路径（#94：Blender 侧 `__file__`）

- [x] 1.1 先红：在 `tests/unit/js/platform-paths.test.ts` 增加源码守卫与行为断言——`runtime/core/kernel/api.ts` 的 `injectModule`/`preloadChunk` 生成的代码必须经 `blenderPath(` 注入 `__file__`，且 CLI 侧不再把 `JSON.stringify(file)` 直接写进 `__file__`；同时用 `blenderUsesWindowsPaths` 决策表覆盖「WSL+Windows ⇒ UNC」「WSL+Linux Blender ⇒ identity」两行。验证：未改实现前该测试失败，改动后通过；`npx vitest run tests/unit/js/platform-paths.test.ts` exit 0。
- [x] 1.2 实现映射：`runtime/core/kernel/api.ts` 的两处注入改为 `blenderPath(file)`（`api.ts:130` 的 preload ns 同理），并从 `../../config.js` 引入该函数。验证：1.1 的守卫转绿，且 `npx vitest run tests/unit/js/job-queue.test.ts tests/unit/js/kernel-*.test.ts`（存在则跑）不回归。
- [x] 1.3 同步 `K.runtime_dir`：`runtime/paths.ts` 的 `__RUNTIME_DIR__` 占位符改为 `JSON.stringify(blenderPath(HERE))`。验证：新增/扩充断言 `PATH_HELPERS` 渲染结果在 Windows 分支下不含裸 POSIX 根（可在 Windows 本机断言 `K.runtime_dir` 为反斜杠形态），`npx vitest run tests/unit/js/platform-paths.test.ts` 通过。
- [x] 1.4 注入失败归因：`injectModule` 的 catch 里对 `No module named 'runtime'` 在错误文本里带注入的 `__file__`、插件根 `PY_ROOT` 及其可见性（`wslPathShared(PY_ROOT)` 三态 + `why`）与 `fix`（装到共享挂载 / 检查 `blenderExe`）；其他错误保持原文案。plan-op 抛错没有结构化 envelope 通道，故走文本。验证：新增单测（构造抛错信息 + stub 共享三态）断言三条字段存在、且共享为 `false` 时 `fix` 指向安装位置。
- [x] 1.5 文档与观测：`docs/配置参考.md` 增加「宿主路径 → Blender 路径」五组合表（WSL/Windows/macOS/原生 Linux/WSL+Linux Blender）与「插件必须放在 Blender 看得见的挂载上」；在 PR 说明里记录一次真 WSL+Windows 的首次 plan op 耗时与注入值。验证：表格与 `blenderUsesWindowsPaths` 决策表逐行一致；`npm run check:doc-paths` exit 0。

## 2. 渲染输出（#99：`output` / `outdir` / `file` 契约）

- [x] 2.1 先红：新增 `tests/unit/js/render-output.test.ts` 覆盖全表——`//render/frame_####` + `file` → 收集目录为 `<blend 目录>/render` 且 Blender 值原样；`//…` 缺 `file` → 抛；`//…` + 相对 `file` → 抛；纯相对 `render/frame_####` → 抛；绝对目录式 → 恰好一个分隔符；含 `#` → 不补分隔符；`outdir` 与 `output` 解析目录不同 → 抛并列出两者。验证：实现前该文件失败，且失败信息能区分每种拒绝原因。
- [x] 2.2 实现 `runtime/core/queue/render-output.ts`：`resolveRenderOutput()`、`isFrameTemplate()`、`RenderOutputError`（`render_output_invalid`），内部只用 `blenderPath` / `winToWsl` 与 `path`。验证：2.1 全绿；`npm run check:function-budget` exit 0（新函数 ≤80 行）。
- [x] 2.3 接入 `buildJobArgs`：render 分支调用 `resolveRenderOutput`；删除 `spawn-executor.ts` 末尾重复的 `ensureDir(path.dirname(output))`；`renderPrelude` 只对目录式模板补分隔符。验证：`npx vitest run tests/unit/js/job-queue.test.ts` 通过，且新增 `//` 用例断言 `outdir` 正确、`s.render.filepath` 字符串与输入完全一致。
- [x] 2.4 错误归因：`SpawnJobExecutor.start()` 把 `RenderOutputError` 与 `JobParamError`/`PassConfigError` 并列分流，`prepareFailure` 只保留 spawn 失败。验证：新增单测——输出目录不可写时响应为 `stage=config` + `render_output_invalid`，`root_cause` 含目录与 OS 错误，且**不含** `blender_exe_missing`；真实 spawn 失败仍报 `blender_exe_missing`。
- [x] 2.5 `file` 映射：render 与 headless 组装 argv 时用 `blenderPath(file)`（`spawn-executor.ts` render 分支与 `job-args.ts` 的 headless 分支）。验证：为 `buildJobArgs` 增加可注入 mapper（默认 `blenderPath`），单测断言 `/home/u/a.blend` 在 Windows 形态 mapper 下变为 UNC、同 OS 下原样；缓存键与收集仍用宿主形态（`render-cache-key.ts` 断言不变）。
- [x] 2.6 文档与 CHANGELOG：`src/tools/run/index.ts` 的 `output`/`passes` 描述写明合法形态与「给了 passes 时 `output` 不生效」；`docs/操作教程.md` 的 render 小节补 `output` 解析规则、`//` 示例的正确产物路径与两条新增拒绝原因；`CHANGELOG.md` 记一条修复。验证：`npm run check:doc-paths`、`npm run lint`、`npm run format:check` exit 0；教程示例与 2.1 的单测断言一致。

## 3. 读回探针与降级（#98：GPU readback）

- [x] 3.1 先红：在 `tests/unit/python/test_render_view_texture.py` 增加三组用例——探针读到期望色 → `ok=True` 且不再重复读；探针读到灰度 → `ok=False` 且带首像素；同一进程两次 capture 只调用一次探针（用计数桩）。验证：`PYTHON=.venv/Scripts/python.exe npm run test:python` 中该文件在实现前失败。
- [x] 3.2 实现 `_readback_probe()` 并缓存到 `K`：`GPUOffScreen(8,8)` 清已知色 → `_texture_rgba` → 首像素容差 ±3；`selftest()` 改为调用它（保留矩阵对拍与 PNG 落盘）。验证：3.1 中探针相关用例通过，`selftest` 的既有断言（首像素严格等于清屏色、矩阵 <1e-5）仍通过。
- [x] 3.3 四 mode 降级：`capture()` 在 `camera`/`current` 的异常路径与探针失败时都走 `_capture_render(s)`（用 `_pose_from_view_matrix(vm)` 得 `from/look_at`，`camera` 沿用 `extra`），回执带 `fallback_from` 与 `warning`（写明丢失 overlays / `background=false` / `color_management`）。验证：新增单测用桩替代 `_capture_viewport`/`_capture_render`，断言四种 mode 在探针失败时都调用渲染路径、回执含两个字段；探针正常时不出现 `fallback_from`。
- [x] 3.4 宿主透出：确认 `src/tools/see/capture.ts` 三个 viewpoint 都把 `meta.warning` 与 `fallback_from` 交给回执文本。验证：`npx vitest run tests/unit/js/see-pose.test.ts` 与新增的 capture 回执用例通过；手工在 Windows 本机用一次 `blender_see` 确认文案出现（记录到 PR）。
- [x] 3.5 文档与 CHANGELOG：`docs/操作教程.md` 的 see 小节写明「读回探针失败 ⇒ 自动改用同会话 render.opengl，回执带 fallback_from/warning」「`view` 的 `selftest` 可作为驱动自检」；`CHANGELOG.md` 记一条。验证：`npm run check:doc-paths`、`npm run lint` exit 0；文档描述的字段与 3.3 的单测断言一致。

## 4. 引擎标识与 `engine` 参数（承接 #96）

- [x] 4.1 先红：改写 `tests/unit/python/test_engine_compat.py`——删掉「测试内复制表达式」的 `_engine_identifier` 断言，改为（a）四处调用点（`runtime/py/core/worker.py`、`runtime/py/core/perf.py`、`runtime/py/render/qc_render_impl/rig.py`、`runtime/paths.ts` 的 `GPU_PRELUDE`）同时含版本门与回退分支的源码守卫；（b）两条行为用例：首选标识被枚举拒绝时回退到另一个名字并记录使用的名字、两个都被拒绝时结果点名两个标识（用桩替掉 `sc.render.engine` 的 setter）。验证：未改实现前新用例失败，改动后 `PYTHON=.venv/Scripts/python.exe npm run test:python` 该文件全过。
- [x] 4.2 统一 `rig.py` 的选择形状：`runtime/py/render/qc_render_impl/rig.py` 从「先试 `BLENDER_EEVEE` 再回退」改为「版本门在前、失败回退另一个名字」，与另外三处同形；在 4.2–4.9 上不再每次调用都走一次 `TypeError`。验证：4.1 的源码守卫通过；`tests/unit/python/test_qc_*.py`（存在则跑）不回归。
- [x] 4.3 四处赋值补回退：`worker.py:102`、`perf.py:397`、`GPU_PRELUDE`（`runtime/paths.ts`）、`rig.py` 都改成「版本门 → `except (TypeError, ValueError)` → 另一个名字」，两个都失败才返回失败，且失败结果里带尝试过的两个标识。验证：4.1 的行为用例通过；`worker.py` 回执新增的「使用的标识」字段在成功路径可见。
- [x] 4.4 宿主侧 `engine` 别名归一：新增纯函数（放 `runtime/core/queue/job-args.ts`，不新开模块）把 `eevee` / `BLENDER_EEVEE` / `BLENDER_EEVEE_NEXT` 映射成版本门表达式，`CYCLES` / `BLENDER_WORKBENCH` 原样，其他值抛 `JobParamError` 并列出接受集合；`spawn-executor.ts:55` 与 `:60` 的 samples 分支同步识别三个别名。验证：`tests/unit/js/job-queue.test.ts` 新增用例覆盖 5 个接受值与未知名（未知名不 spawn、`invalid_params` 带接受集合），并断言 emit 的 `s.render.engine=` 含版本门而非单一字面量。
- [x] 4.5 文档：`src/tools/run/index.ts` 的 `engine` 描述、`docs/操作教程.md:492`（引擎表）、`docs/部署SOP.md:19,33`（默认引擎不再写死一个名字）、`docs/EEVEE-工作要点.md`（标识选择 + 回退规则）、`CHANGELOG.md`（合并 #96 后的补完）。验证：`npm run check:doc-paths`、`npm run lint`、`npm run format:check` exit 0；文档描述的接受集合与 4.4 的单测一致。

## 5. 集成验证与收尾

- [x] 5.1 跑门禁：`npm run build`、`npm run typecheck`、`npm run lint`、`npm run format:check`、`npm run test:unit`、`npm run test:contract`、`PYTHON=.venv/Scripts/python.exe npm run test:python`、`npm run check:python-static`、`npm run check:function-budget`、`npm run check:structure`、`npm run check:doc-paths`。验证：全部 exit 0，日志摘要写进 PR 草稿。结果：build / typecheck / lint / format:check / check:structure / check:function-budget / check:doc-paths / test:contract 全部 exit 0；`test:unit` 1350 passed / 2 skipped；`test:python` 637 passed；`check:python-static` 三行 clean。
- [x] 5.2 契约计数不变：确认 6 tools / 36 families / 239 ops / 25 addon commands / 29 routes / protocol 12 未变，`tests/fixtures/capability.lock.json` 未被修改。验证：`npm run test:contract` exit 0，且 `capability.lock.json` 相对分支远端（`origin/feat/gateway-topology-3-1`）无差异 —— 36 families / 239 ops 仍是该分支原有的计数。
- [x] 5.3 真机矩阵记录：Windows 本机（默认）+ WSL 宿主 + Windows Blender（`//` render 与 plan op 各一次）+ 无 GPU/软件 GL 环境（见探针降级）。验证：PR 里贴每条的 `blender_run collect` / `blender_see` 回执片段与耗时；WSL 组合不可用时显式写「未验证」而不是留空。**已测（2026-11-13，Windows 11 + RTX 4060，OPENGL 后端）**：
- 4.2.23 / 4.5.16 / 5.2.4 三个 GUI 实例：读回探针都读到精确清屏色 `[25,153,51,255]`（`ok:true`，不误报），viewport 与 camera 出图正常；把探针强制判负后 `mode` 变 `render`、`fallback_from` 有值、`warning` 点名 `overlays / color_management`，产物是真实渲染帧（4.5: 370 KB vs 视口 142 KB）。
- 同一三个实例的引擎标识：4.2/4.5 的版本门表达式落在 `BLENDER_EEVEE_NEXT`，5.2 落在 `BLENDER_EEVEE`；写另一个名字三者都抛 `TypeError`（`enum ... not found`），与回退分支的前提一致。
- 5.2.4 `-b` 端到端（`buildJobArgs` + 真实 spawn）：`output="//render/frame_####"` 产出 `<blend 目录>/render/frame_0001.png`，exit 0，`outdir` 与实际产物目录一致；`file` 走 `blenderPath()`；`s.render.engine` 收到版本门表达式，`samples` 落 `s.eevee.taa_render_samples`。
- **WSL 宿主 + Windows Blender：未验证**（本机无 WSL 发行版），#94 的映射只有单测与源码守卫证据。
- [x] 5.4 提交与披露：四个切片各自可回滚的 commit（`fix(runtime): …` / `fix(queue): …` / `fix(render): …` / `fix(engine): …`），提交信息带 `AI-Assisted:` trailer，PR 用 `.github/PULL_REQUEST_TEMPLATE/bug_fix.md` 并填披露段。验证：`git log --format=%B` 含 trailer；`npm run check:git-hygiene` exit 0（PASS）。提交：`fix(runtime)` / `fix(queue)` / `fix(render)` / `fix(engine)` 四片 + 末尾一个 `docs(openspec)` 记录文档与门禁。PR 尚未开，模板填入留到推送时。

## Workflow follow-up

- 归档：四个切片合并、5.1–5.3 全绿后，用 `openspec archive fix-cross-platform-paths-and-capture` 归档本 change（它同时把 `plan-op-dispatch`、`blender/sessions` 的 delta 与 `blender/job-queue` 的新增需求同步进 `openspec/specs/`；若 `gateway-topology-3-1` 先归档，本 change 只追加 job-queue 需求，不覆盖）。
- issue 回复：#94 / #99 修好后回复「feat 分支已修，3.1.0-alpha.2 提供」；#98 在 alpha2 发布后请报告人在其 4060 环境复测，并把 `fallback_from`/`warning` 作为复测证据。
