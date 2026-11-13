# Tasks

## 1. 包根与导入通路（切片 1）

- [ ] 1.1 把顶层包 `runtime/` 改名为 `dsh_runtime/`，同步 `modules.json`、`_facade.py` 的 marker 路径、测试与文档里的 `import runtime.py.*`；验证：`grep -rn "import runtime\.py\|from runtime\.py" --include=*.py .` 为空，`npm run test:unit` 与 `npm run test:python` 全绿。
- [ ] 1.2 在 `KERNEL_BOOTSTRAP` 里做一次 `sys.path` 握手：用 `blenderPath()` 映射包根、仅在缺失时插入、随后按需 `import dsh_runtime.py.<domain>.<module>`；验证：新建 Blender 会话后第一次 `blender_py` 直接 `import dsh_runtime.py.render.view` 成功，`blender_see` 仍返回帧。
- [ ] 1.3 用 `K.api("<domain>.<module>")` 取代 19 个 `dsh_*_api` 属性，删除 `MODULE_ATTR`、`ensure*`、`preloadChunk`、`injectModule`、指纹缓存、`ready` marker 探测与 `injectionFailure`；验证：新增单测断言未知地址的报错含地址、包根、尝试过的文件与可用地址列表，`npm run test:contract` 全绿。
- [ ] 1.4 把 `preload` 值改成 `<domain>.<module>` 地址：改 `config/routing.json`、`scripts/gen-routes.mjs`、`plan-call.ts:86` 默认值、`scripts/check-routes.mjs` 校验；验证：`npm run check:routes` 通过，提交裸名 `preload="qc"` 得到含地址形式的参数错误。
- [ ] 1.5 headless 的 `preload` 经 `modules.json` 解析成 `--python-expr` 里的 import 语句，未知地址在启动 Blender 前失败；验证：`tests/unit/js/job-queue.test.ts` 新增两例（地址→import、未知地址→`invalid_params`）。
- [ ] 1.6 更新文档与工具描述：`docs/操作教程.md` 五处 `preload=`/`K.dsh_*_api` 配方、`src/tools/run/index.ts` 参数描述、`runtime/classes.ts` 帮助行；验证：`npm run check:doc-paths` 通过，文档中不再出现 `K.dsh_view_api`。
- [ ] 1.7 在 `MIGRATIONS.md` 增加本节（`K.dsh_*_api` → `K.api(addr)`、`preload` 值形式、`import runtime.py.*` → `import dsh_runtime.py.*`），`CHANGELOG.md` 加对应条目；验证：`openspec validate --strict` 与 `npm run check:doc-paths` 通过。

## 2. Python 侧依赖转为 import（切片 4 的机械部分）

- [ ] 2.1 转换 `dsh_runtime/py/core/*`（gate/txn/contract/audit/planner/perf/runner/presets/evalharness）中的 `K.dsh_*_api` 引用为 import，循环依赖改成函数内 import 并注明原因；验证：`npm run test:python` 全绿，`npm run check:python-imports` 通过。
- [ ] 2.2 转换 `render/*` 与 `geometry/*`；验证：同上，且 `tests/unit/python/test_render_*` 全绿。
- [ ] 2.3 转换 `export/*`、`assembly/*`、`animation/*`；验证：`grep -rn "K\.dsh_[a-z_]*_api" dsh_runtime/py | wc -l` 为 0（帮助文本里的模板字符串除外，需逐处说明）。
- [ ] 2.4 `pyproject.toml` 的 import-linter 契约改用 `dsh_runtime.py` 前缀，并新增「同域内模块图无环、跨域只走声明层」的两条契约；验证：故意加一条违规 import 时 `npm run check:python-imports` 失败并指名文件与契约。
- [ ] 2.5 更新 `pyrightconfig.json`、`pyrightconfig.python.json`、`scripts/check-python-static.mjs` 的扫描根；验证：`npm run check:python-static` 输出新的 tracked 文件数为 386 且 ruff/pyright 干净。

## 3. `view.py` 拆包（切片 2）

- [ ] 3.1 新建 `dsh_runtime/py/render/view/`（`__init__.py`/`capture.py`/`probe.py`/`matrices.py`/`png.py`/`gui.py`/`diagnostics.py`/`host.py`），按职责迁移代码，公开 API 与 `__all__` 不变；验证：现有 22 个 `test_render_view_texture.py` 用例不改一行即通过。
- [ ] 3.2 删除 `view.py` 里的 `_ROOT` + `importlib` 启动逻辑与 `view_host_impl` 的独立注入路径，`host.py` 成为普通 import；验证：`grep -rn "view_host_impl" .` 只剩测试或为空，`blender_see` 的 camera/current/viewport 三视角仍返回帧。
- [ ] 3.3 清掉 `config/exceptions.json` 中为 `view.py` 保留的条目（若存在）；验证：`npm run check:structure` 与 `npm run check:exceptions` 通过。
- [ ] 3.4 实机三版本验证：4.2.23 / 4.5.16 / 5.2.4 各跑一次三视角截图与一次强制探针失败的回退；验证：回执含 `fallback_from` 与 `warning`，PNG 字节数为真实渲染量级。

## 4. TypeScript 里的 Python 源码迁出（切片 3）

- [ ] 4.1 新建 `dsh_runtime/py/_paths_live.py`，从注入的环境记录读取 `distro`/`native_posix` 等事实，替代 `PATH_HELPERS` 字符串；验证：新增 Python 单测覆盖 `/mnt/c`、`/mnt/d`、家目录与 identity 四种输入。
- [ ] 4.2 删除 `runtime/paths.ts` 的 `PATH_HELPERS` 常量与占位符替换（`__DSH_NATIVE_POSIX__`、`__DISTRO__`）；验证：`tests/unit/js/platform-paths.test.ts` 迁移后全绿，`grep -rn "__DSH_NATIVE_POSIX__\|__DISTRO__" .` 为空。
- [ ] 4.3 删除 `KIT_SRC`、`GEO_SRC` 常量，改为 import 真实文件；验证：`grep -rn "KIT_SRC\|GEO_SRC" runtime src` 为空，`npm run test:python` 全绿。
- [ ] 4.4 新增门禁：`runtime/**/*.ts` 不得包含多行 Python 源码常量（白名单仅注释与单行表达式）；验证：故意加入一段 `def ` 常量时门禁失败并指名文件，移除后通过。

## 5. 会话通道与 protocol 13（切片 5）

- [ ] 5.1 在 `config/gateway.json` 里定义 `session` 的单一来源 schema，生成器同时产出 `runtime/transport/gateway-schema.generated.ts` 与 `extension/dsh_blender_bridge/gateway_schema.py` 的 session 类型；验证：`npm run check:gateway-schema` 重生成后无 diff。
- [ ] 5.2 host 在 `handshake_ok` 下发 `session`，addon 逐键应用并回报一次 `session_ack`（applied/ignored/failed/blocked_by）；验证：addon 单测覆盖未知键被忽略并上报、坏值不被应用；contract 测试断言 ack 形状。
- [ ] 5.3 `runtime` 块：根（已映射）+ `form` + `manifest`，addon 导入前比对 manifest；验证：坏根得到 `root_unreadable`，manifest 不符得到 `manifest_mismatch`，两种情况都不执行任何 capture。
- [ ] 5.4 `env` 块接线：Python 侧读会话值而非占位符；验证：`platform-paths` 五种组合测试通过，实机 WSL 场景 `native_posix=false`。
- [ ] 5.5 `engine.default` 接线：host 的 `planEngine` 以会话值为默认，四处 EEVEE 版本门读同一偏好；验证：`tests/unit/js/job-queue.test.ts` 与 `tests/unit/python/test_engine_compat.py` 全绿，且不再出现「偏好默认值」的第二个副本。
- [ ] 5.6 `capture` 块接线：dispatcher 与 addon 暂停态路径读同一组默认值（overlays/background/color_management/shading）；验证：两路径产出的回执记录相同设置，实机暂停态截图与该设置一致。
- [ ] 5.7 `timeouts` 与 `diagnostics` 应用并在 ack 中回显：`command_ms`/`handshake_ms`/`pause_grace_ms` 生效，`readback_probe="always"` 时每次 capture 都探测；验证：addon 单测断言探针调用次数与超时预算来自会话值。
- [ ] 5.8 `logging` 块实现：`level`、`modules`（点号前缀）与 `stderr` 接到 addon 自身记录与 `dsh_runtime` 的 `logging` 树，记录只去 stderr 或内存环形缓冲（`doctor` 可读），绝不进 stdout；验证：单测断言低于阈值的记录被丢弃、模块过滤生效、`execute_code` 结果里不出现日志行，`doctor` 显示生效级别。
- [ ] 5.9 `bytecode` 块实现：`write=false` 设 `sys.dont_write_bytecode`，`dir` 设 `sys.pycache_prefix`；不提供清理动作，manifest 忽略 `__pycache__/` 与 `*.pyc`；验证：实机导入后包根下无新的 `__pycache__`，指定 `dir` 时缓存落在该目录，应用会话后包根文件集合与之前逐项一致（不删任何东西）。
- [ ] 5.10 `session_update` 发送差量、只应用变化键，回执带 `session_rev`；验证：单测断言未变更键不重新应用，后续回执记录新 revision。
- [ ] 5.11 `protocol` 升到 13、addon 升到 2.1.0、重建 `extension/dsh_blender_bridge.zip`，更新 `docs/宿主集成-接口契约-v2.3增补.md` 与 `AGENTS.md` 的协议计数；验证：`npm run check:extension` 与 `npm run test:contract` 通过，旧 addon 连接得到 `unsupported_protocol` 与重装提示。
- [ ] 5.12 `doctor` 逐键呈现 applied/ignored/failed 与导入耗时；验证：`doctor` 单测覆盖三种状态，实机输出含 `python: ok … ms`、生效日志级别或失败码与 `fix`。

## 6. 删除旧机制、门禁与收尾

- [ ] 6.1 删除 `dsh_runtime/py/_facade.py`、14 个 facade 模块与 `modules.json` 里的 facade 标记，`runtime/py/render/qc_render.py` 等改为普通包入口；验证：`npm run check:no-shims` 通过，`npm run test:python` 全绿。
- [ ] 6.2 确认对外计数未变（6 tools / 36 families / 239 ops / 25 addon commands / 29 routes），`tests/fixtures/capability.lock.json` 仅因协议号变化而更新；验证：`npm run test:contract` 与 `node scripts/sync_counts.mjs --check` 一致。
- [ ] 6.3 跑完整门禁：`npm run build && npm run typecheck && npm run lint && npm run format:check && npm test`；验证：全部退出 0，无 skip、无放宽断言。
- [ ] 6.4 实机矩阵：Blender 4.2.23 / 4.5.16 / 5.2.4 各验证一次冷启动 `blender_see`、暂停态截图、`blender_run` headless 与 `preload` 地址；验证：四条通路各自返回成功回执，失败项在任务里写明原因而不是勾掉。
- [ ] 6.5 分切片提交，提交信息说明改了什么与为什么，附 `AI-Assisted: <assistant> (<model>)` trailer；验证：`npm run check:git-hygiene` 通过，`git log --oneline origin/feat/gateway-topology-3-1..HEAD` 每片一条。

## Workflow follow-up

- 合入并归档后，答复 issue #94 的「`__file__` 跨 OS 映射」提问：该注入层已整体删除，根改由会话下发。
- 若后续出现「冷会话暂停截图」之外的新需求，走 `session` 增量键，不再动 `protocol`。
