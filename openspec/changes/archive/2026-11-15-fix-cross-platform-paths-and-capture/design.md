# Design

## Context

见 `proposal.md` 的 Why。这里只记影响实现的现状约束：

- **路径形态已经在两处各自判定**：宿主侧 `runtime/config.ts` 有纯函数 `blenderUsesWindowsPaths(platform, isWsl, blenderExe)` 与 `blenderPath()`（决策表测试在 `tests/unit/js/platform-paths.test.ts`），Blender 侧 `runtime/paths.ts` 的 `PATH_HELPERS` 用的是另一套启发式 `__DSH_NATIVE_POSIX__ = IS_MAC || (!IS_WIN && !fs.existsSync('/mnt/c'))`。3.1 新增「WSL 宿主 + 同 distro Linux Blender」（virtual-gui）之后，两套判据在第五种组合上已经不一致。
- **注入通道只有一个方向**：宿主 `fs.readFileSync` 源码 → 拼成字符串 → addon `execute_code` 在 Blender 里 `exec`。`__file__` 是宿主塞进去的普通变量，没有第二份元数据；模块之间的相对导入全靠它。
- **facade 结构固定**：15 个 facade 都是三行（`_ROOT` 由 `__file__` 反解、`sys.path.insert`、`importlib.import_module("runtime.py._facade")`），`_facade.find_root()` 再用 `K.runtime_dir` 与 `__file__` 祖先目录做 marker 探测。`runtime/__init__.py` 不存在（namespace package）。
- **作业队列把 `outdir` 当宿主路径用**：`artifactsIn()` 用宿主 `fs` 遍历，缓存键用 `path.resolve(file)` 读文件头哈希；只有 `renderPrelude()` 把 `output` 交给 Blender。同一字符串两种身份是 #99 的结构性成因。
- **`prepare()` 的异常没有类型**：`SpawnJobExecutor.start()` 只把 `JobParamError`/`PassConfigError` 分流，其余全部落到 `prepareFailure()` → 固定 `blender_exe_missing`。
- **`view.py` 的降级只覆盖一条路径**：`viewport` 的 `except` 会 `mode = "render"` 并落到 `_capture_render`；`camera`/`current` 的 `except` 直接 `return ok:false`。`selftest()` 已经有「清屏 + 读回 + 首像素」判定，但它每次都连矩阵对拍和 PNG 落盘一起跑。
- **函数预算**：`view.py:capture`（92 行）与 `SpawnJobExecutor.start()`（95 行）已在 `config/function-budget-allowlist.json` 软带登记，硬上限 120 行；`buildJobArgs` 未登记，必须留在 80 行以下。

## Goals / Non-Goals

**Goals:**

- 一个判定点决定「宿主路径 → Blender 路径」，五平台组合都有明确结果与测试。
- 注入失败能定位到「哪个路径、能不能被 Blender 看见」，不再指向 Blender 安装。
- `output` 的两种合法形态有唯一解析，解析结果同时服务 Blender 与宿主收集器。
- 作业准备阶段的失败按真实阶段归因。
- GPU 读回不可用时，四种 see mode 行为一致，且降级在回执里可见。

**Non-Goals:**

- 不改 `__DSH_NATIVE_POSIX__` 判据本身（WSL+Linux Blender 的反向映射另开 change，见 Open Questions）。
- 不做 `runtime/py` 暂存副本（staging）方案；`runtime/staging.ts` 保持现状。
- 不给 `passes` 增加「按 `output` 决定 pass 产物目录」的能力。
- 不重构 `blender_see` 的参数面；不把降级实现成 headless。
- 不改 #97（已在 feat 分支修复）。

## Decisions

### D1 — 注入的 `__file__` 在宿主侧用 `blenderPath()` 映射

`injectModule` 与 `preloadChunk` 写 `__file__` 时改成 `blenderPath(file)`；`runtime/paths.ts` 注入 `K.runtime_dir` 时用 `blenderPath(HERE)`。

| 组合                                   | 结果                                                       |
| -------------------------------------- | ---------------------------------------------------------- |
| Windows 宿主 + Windows Blender         | 反斜杠化（等价 identity）                                  |
| macOS / 原生 Linux 宿主 + 同机 Blender | identity                                                   |
| WSL 宿主 + Windows Blender             | `/mnt/x` → `X:\`；其余 `/…` → `\\wsl.localhost\<distro>\…` |
| WSL 宿主 + 同 distro Linux Blender     | identity                                                   |

**为什么不用 Python 侧 `K.win_path()`**：它读 `__DSH_NATIVE_POSIX__`，而该值是「有没有 `/mnt/c`」的代理，无法区分 WSL+Windows 与 WSL+Linux Blender；用它会在第五种组合上把路径反向映射成 UNC，让同机 Linux Blender 打不开。`blenderUsesWindowsPaths()` 是 3.1 为这件事新加的判据，且是纯函数、有决策表测试，宿主侧调用还能在 Node 里断言。

**为什么不做 staging 副本**：插件通常装在 `~/…`（发行版根文件系统，`\\wsl.localhost` 可达，`wslPathShared()` 能判定）。staging 引入失效判定、清理与「副本比源码旧」的新失败模式，属于另一个 change 的规模。先修映射，延迟问题用测量结果决定是否升级（见 Risks）。

**代价**：每个 facade 首次 import 会走 UNC，`_facade.find_root()` 最多 12 次 `isfile`。一次性成本，之后由 `sys.modules` 缓存。

### D2 — 注入失败按「哪个根、能不能被看见」归因

`injectModule` 的 catch 里：若错误文本含 `No module named 'runtime'`，用 `wslPathShared(PY_ROOT)`（三态）与注入值组装可诊断响应，文案里同时给出注入的 `__file__`、插件根、可见性三态与 `fix`（`fix` 指向「把插件装在 `/mnt/<drive>` 或发行版根文件系统」或「确认 `blenderExe` 指向预期进程」）。这条路径的失败以文案返回（没有独立的 structured evidence 通道），所以路径写在文案里而不是伪装成字段；其他错误保留原文案与 stage，只补 `__file__=<注入值>`。

**替代方案**：在每个 facade 里包 try/except 拼提示（15 处重复，且 facade 是 Python 侧最不该感知宿主平台的地方）——否决。

### D3 — `output` 契约：宿主形态 + `//` 例外，解析集中在 `render-output.ts`

新增 `runtime/core/queue/render-output.ts`（纯函数，无 FS 写入除交给调用方的目录外）：

```
resolveRenderOutput({ output, outdir, file })
  -> { blenderOutput: string, hostOutdir: string }   // 失败抛 RenderOutputError
```

| 输入                                | 宿主侧                                                        | 交给 Blender                              |
| ----------------------------------- | ------------------------------------------------------------- | ----------------------------------------- |
| `//rel/tpl_####` + 绝对 `file`      | `hostOutdir = resolve(dirname(hostForm(file)), dirname(rel))` | 原样 `//rel/tpl_####`                     |
| `//…` 缺 `file` / `file` 是相对路径 | 拒绝 `render_output_invalid`（stage `config`）                | —                                         |
| 绝对路径（含目录式）                | `hostOutdir = dirname(hostForm(output))`                      | `blenderPath(output)`，目录式补一个分隔符 |
| 纯相对（非 `//`）                   | 拒绝 `render_output_invalid`（stage `config`）                | —                                         |
| 同时给 `outdir` 且解析结果不同      | 拒绝 `render_output_invalid`（stage `config`），列出两者      | —                                         |
| `output` 含 `#`                     | 不补分隔符                                                    | 原样                                      |

`hostForm(p) = IS_WIN ? p : winToWsl(p)`；两个方向都复用已有纯函数，不新增映射逻辑。

**为什么不在 Blender 里解析**：可以让 Blender 打印 `bpy.path.abspath(s.render.filepath)` 或用 stdout 的 `Saved: '…'` 回填收集目录，但那要求解析日志、且多帧时是 N 条；宿主用 `.blend` 所在目录解析是 Blender 文档化的 `//` 语义，确定性更好。日志解析留作「`//` + `file` 不可读」时的兜底观测，不进契约。

**为什么拒绝而不是猜**：纯相对 `output` 的基准是 Blender 进程的 CWD（跨 OS 时根本不存在），猜一个 workDir 会让产物落在一个用户想不到的地方；本项目的原则是「宁可报错，不可静默写错」。

**错误类型**：`RenderOutputError` → `code: 'render_output_invalid'`、`stage: 'config'`、`root_cause` 带解析出的目录 + 底层 OS 错误、`fix` 指向该目录的权限/父目录。`prepareFailure` 恢复为只处理 spawn 失败。

**`passes` 与 `output`**：passes 分支早退（`passEntry` 拥有 outdir），保持行为不变，只在 `src/tools/run/index.ts` 与 `docs/操作教程.md` 写明「给了 passes 时 `output` 不生效」——改行为会破坏现有调用，而现状是「静默忽略但产物仍可收集」，不构成静默错误。

**`file` 映射**：render 与 headless 组装 argv 时都过 `blenderPath(file)`；缓存键与收集仍用宿主形态，这条把文档里「自动映射」的承诺补齐。

### D4 — 读回能力按进程探测，四种 mode 共用一次降级

- 新增 `_readback_probe()`：`GPUOffScreen(8,8)` → `clear(25/255,153/255,51/255,1)` → `_texture_rgba` → 首像素容差 ±3 比对。`selftest()` 改为调用它（矩阵对拍与 PNG 落盘保留在 selftest 内，仍然更严）。
- 结果缓存在持久内核：`K.dsh_view_readback = {ok, first_px, error}`。缓存必须挂在 `K` 上——`injectModule` 按 size+mtime+KIT_HASH 指纹重新注入模块时，模块级全局会被重建，`K` 才是跨注入状态（与 `K.dsh_view_api` 同一约定）。
- `capture()`：`mode` 四种都在使用 FBO 读回前检查探针；探针失败时统一走 `_capture_render(s)`（`s` 已含 `from/look_at/lens/ortho/shading/engine/path`，`camera` 额外有 `extra` 的 lens/ortho_scale）。不再需要报告人提的「从 pm 反算镜头」——`_pose_from_view_matrix(vm)` 已能给出一致的机位。
- 回执：`fallback_from`（含 `readback_probe` 与首像素）与 `warning`，明确写出降级丢失 `overlays`、`background=false`、`color_management`。宿主侧三个 viewpoint 都要透出（`appendCaptureWarning` 的既有通路）。降级原因分开写：读回判据触发时给出期望/实际首像素，视口异常触发时写「视口捕获失败（原因见 fallback_from）」，不把后者也说成读回坏了。探针结论缓存在 `K.dsh_view_readback` 上（注入重建后不必重探）。

**为什么不每次跑完整 selftest**：selftest 含相机矩阵对拍与 PNG 写盘，`blender_see` 是高频调用；8×8 探针是毫秒级，且每进程一次。

**为什么不是「只在捕获结果可疑时探测」**：可疑判定（唯一色数 ≤2、通道均值相等）会把合法的单色/灰度场景误判为故障，误判后果是永久改用渲染路径、丢掉 overlays——比偶发花图更糟。探针是自证式的，误判面更小。

### D5 — 引擎标识与 `engine` 参数：运行期解析，失败要回退

main 上的 PR #96 已把三个调用点改成版本门（`runtime/py/core/worker.py:102`、`runtime/py/core/perf.py:397`、`runtime/paths.ts` 的 `GPU_PRELUDE`）。本 change 在此基础上补三件事：

| 现状                                                                                                    | 改动                                                                                                                                                                                                 |
| ------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `runtime/py/render/qc_render_impl/rig.py:67-72` 先试 `BLENDER_EEVEE` 再回退 `_NEXT`（与三处相反的顺序） | 改为同一形状：先版本门，失败再试另一个名字                                                                                                                                                           |
| 四处赋值失败都被 `except Exception` 收成 `ok:false`，不回退                                             | 版本门 → `except (TypeError, ValueError)` → 另一个名字；两个都失败才报错                                                                                                                             |
| `spawn-executor.ts:55` 把 `engine` 原样写进 `s.render.engine`；文档只写 `_NEXT`                         | 宿主侧别名归一：`eevee` / `BLENDER_EEVEE` / `BLENDER_EEVEE_NEXT` 都解析成版本门表达式，`CYCLES` / `BLENDER_WORKBENCH` 原样（大小写不敏感），集合之外一律入队前 `invalid_params` 并点名 `engine` 字段 |

**为什么不抽共享 Python helper**：`worker.py` 是独立脚本（不 import `runtime.py.core.*`），`perf.py` / `rig.py` 走不同加载路径（`kit` 注入 / `_impl` 包）；抽一个 `engine_compat.py` 要给三种加载方式都补导入通路，还要同步 import-linter 契约与 pyright 纯逻辑作用域。本次只是修复，选「四处同形的六行两段式探测」：重复是显式的，但不需要新的边界声明，也不会把失败悄悄变成 import 错误。等 3.1 的 Python 域拆分稳定后再把四个调用点收成 helper。

**残留**：渲染作业的前导（`runtime/core/queue/spawn-executor.ts` 的 `renderPrelude`）只发版本门表达式，不带「换另一个标识再试」。它按运行版本取值，只有供应商分叉才会两边都不认；真发生时会以 Blender 的 `--python-exit-code 2` 失败并带 traceback，属于已知残留而不是静默。

**为什么别名归一放在宿主**：宿主不需要知道 Blender 版本（那会多一次探测且可能过期），只需要把用户给的字符串映射成一段运行时表达式；Blender 自己知道该用哪个名字。未知引擎在入队前报错，比等 Blender 抛 enum 错误再冒泡成 `spawn` 失败更早、也更准。

### D6 — 三块改动的边界

三块互不依赖，各自可独立回滚；共同点只有「如实上报」与「不写死平台事实」两条原则。实现上必须保持既有契约计数不变（6 tools / 36 families / 239 ops / 25 addon commands / 29 routes / protocol 12），不新增 op/route，只改既有路径。

## Risks / Trade-offs

- **UNC 首次 import 的延迟未知** → 先在真 WSL+Windows 记录「首次 plan op 的 `usedMs` 与 `/doctor` 的 `runtimeDir`」，超过 ~200 ms 再讨论预热或 staging；本 change 只记录数字，不改架构。
- **Python 会在 WSL 侧插件目录写 `__pycache__`** → 已在 `.gitignore`（`__pycache__/`、`*.pyc`）；若观测到污染，注入前设 `sys.dont_write_bytecode`，作为后续小修。
- **`//` 的宿主解析依赖 `file` 与实际打开的 `.blend` 一致** → 如果调用方先用 `file` 提交、Blender 内部又 `open_mainfile` 到别处，产物目录会按提交的 `file` 解析而偏；文档写明「`output` 的基准是提交时给的 `file`」，并且 `collect` 返回空时给出这条提示。
- **拒绝纯相对 `output` 是行为收紧** → CHANGELOG 明确写「过去必然失败或写错位置的输入改为显式报错」，并在错误 `fix` 里给出绝对路径与 `//` 两种写法。
- **`outdir` + `output` 冲突从「静默空收集」变成报错** → 同上；这类组合目前没有任何可用路径，报错是净收益。
- **探针误判导致长期降级** → 探针是自证式（清一个已知颜色再读回），容差 ±3 吸收 8-bit 舍入；`selftest` 仍可手动跑出完整矩阵证据，回执里给出首像素供人判断。
- **`capture` 行数增长** → 探针逻辑放在新函数里，`capture` 只加分支判断；若越 120 行，把 `camera`/`current` 的捕获分支抽成 `_capture_with_matrices()`。

## Migration Plan

1. 切片 1（#94）：`api.ts` 两处 + `paths.ts` 占位符 + 注入失败归因；测试先行（源码守卫 + 决策表），不需要配置迁移。回滚 = 单 commit revert。
2. 切片 2（#99）：新增 `render-output.ts` + 接入 `buildJobArgs` + `file` 映射 + 错误码；测试先行（纯函数全表 + 现有 job-queue 用例）。回滚 = revert，非法输入的报错文案回落为 `blender_exe_missing`。
3. 切片 3（#98）：`view.py` 探针 + 四 mode 降级 + 告警；宿主 `capture.ts` 透出校验。回滚 = revert，行为回到「viewport/custom 异常降级、camera/current 报错」。
4. 切片 4（EEVEE 标识，承接 #96）：`rig.py` 并入版本门 + 四处失败回退 + 宿主 `engine` 别名归一；测试先行（别名表 + 两个名字都失败时的报错）。回滚 = revert，回到「一个名字 + `ok:false`」。
5. 文档与 CHANGELOG 随各自切片落地；四个切片都完成后跑一次 `npm test`、`npm run check:contract`、`check:python-static`、`check:function-budget` 作为集成验证。
6. 发布：随 3.1.0-alpha.2，与 #97 的修复一起在 issue 里回复「feat 分支已修，alpha2 提供」。

## Open Questions

- 真机 WSL+Windows 的 UNC 首次 import 延迟与 `__pycache__` 落点：只影响是否追加「预热/暂存」小 change，不影响本设计的契约。
- `__DSH_NATIVE_POSIX__` 是否与 `blenderUsesWindowsPaths()` 对齐：这会改变 `K.win_path`/`workdirBlock`/`scriptFileBlock` 在 WSL+Linux Blender 下的行为，单独评估。
