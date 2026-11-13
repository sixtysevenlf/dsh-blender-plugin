# Tasks

## 1. 基础层：改名、握手下发根、单一访问器（切片 1）

- [ ] 1.1 包改名 `runtime/` → `dsh_runtime/`，并同步所有命名它的路径——**门禁路径算在内**：`modules.json`、`_facade.py` marker、注册表测试、`PY_ROOT`（`runtime/paths.ts:16-21`）、KIT/GEO 路径（`:102-105`）、`scripts/check-runtime-layout.mjs:8,23-26`、`runtime/py/core/offline_bootstrap.py:32-45`（含 `DSH_BLENDER_RUNTIME` 默认值）、`package.json` 的 `files`（`runtime` → `dsh_runtime`）、`scripts/check-python-static.mjs:32` 的 `PYTHON_ROOTS`、`pyproject.toml:32,38` 的 `root_packages`/`containers`、`config/function-budget-allowlist.json` 与 `config/plan-ids.json` 里的路径、`pyrightconfig*.json` 的 include；TS 根 `runtime/` 不动。验证：`check:python-static`、`check:python-imports`、`check:runtime-layout`、`npm pack --dry-run`（输出含 `dsh_runtime/py/**`）四项全绿，`grep -rn "import runtime\.py" --include=*.py .` 为空。**这条必须最先落地：只改目录不改门禁，第一个失败的是 `check:python-static`（"tracked Python files outside the Python static roots"）。**
- [ ] 1.2 协议与版本 sweep，一次做完：`scripts/gen-gateway-schema.mjs:47` 的 12、`scripts/build-extension.mjs:117`（协议不等于 12 时硬失败）、`gateway_schema.ADDON_VERSION` 与 `extension/dsh_blender_bridge/blender_manifest.toml:5` 升 2.1.0、`scripts/check-behavior-matrix.mjs:378-379`、`scripts/install-smoke.mjs:133`、`tests/BEHAVIOR_MATRIX.md`、`tests/README.md:44`、`tests/e2e/addon_extension_install.mjs:274`、`tests/integration/js/gateway-addon-channel.test.ts:154`、`tests/integration/js/package-contract.test.ts:156`（钉 addon `2.0.0`）、`tests/helpers/fake-addon.mjs:17`、`tests/helpers/fake-ws-addon.mjs:15,69`、`tests/e2e/blender/package_check.py`（`:58` manifest、`:65` 协议）、升级提示文案 `runtime/transport/addon-handshake.ts:34,58,90`、`runtime/core/engine-api/doctor.ts:187,202`、`runtime/core/engine/lifecycle.ts:102`、`runtime/launch/resolve.ts:188`、`docs/操作教程.md`/`docs/配置参考.md`/`docs/部署SOP.md`/`docs/AI-安装提示词.md`/`docs/architecture.md:30,297,350`、`AGENTS.md`；重建 committed `extension/dsh_blender_bridge.zip`。验证：`build:extension`、`check:extension`、`test:contract`、`test:integration` 全绿，且 `grep -rn "protocol.*12\|2\.0\.0" --include=*.{ts,mjs,py,md,toml} docs runtime scripts tests extension AGENTS.md` 只剩 CHANGELOG 的历史条目。
- [ ] 1.3 握手带 `session.runtime` + ack 状态机：`scripts/gen-gateway-schema.mjs` 增出 `session` 的 JSON Schema（host 侧校验 + 契约文档，addon 不引入 schema 库）；`addon-ws.ts:471-477` 的 `handshake_ok` 携带已映射的根、`form`、`manifest`、`versions`；**host 侧**补 `session_ack` 分支（`addon-ws.ts:365-385` 现在对未知类型回 `protocol_error`），`:469-479` 改为"发出 `handshake_ok` 后等待 ack 再置 ready"，超时读 `handshake_ms`；addon 侧负责发送 `session_ack` 并按 manifest 比对（`server.py:52` 是入站集合，只加入站逻辑以外的东西）。验证：contract 测试断言 ack 形状与 applied/ignored/failed 分桶；ack 缺失时该实例不进 ready，`doctor` 说明原因；旧 addon 连接得到 `unsupported_protocol` 与重装提示。
- [ ] 1.4 addon 冷路径：`_kernel_view_api()`（`extension/dsh_blender_bridge/commands/core/screenshot.py:22-27`）改为从会话根 import，`kernel_not_loaded` 保留为「根未知」时的结构化错误；验证：**不执行任何 host 代码**、直接暂停后 `blender_see` 返回帧；未握手的实例返回带 `fix` 的 `kernel_not_loaded`。
- [ ] 1.5 `K.api("<domain>.<module>")` 取代 38 条 `MODULE_ATTR`（`api.ts:61-100`）与 37 个 `ensure*`（`:280-388`，导出表 `:417-453`），删除 `preloadChunk`、`injectModule`、指纹缓存、`ready` marker 与 `injectionFailure`；PEP 562 帮助文本迁入 `K.api()`；保留**一个**只拦 `dsh_*_api` 的 `__getattr__`，抛指向 `K.api(addr)` 的迁移错误（不恢复任何功能）。验证：单测断言未知地址报错含地址、根、尝试的文件与可用地址列表；`K.dsh_qc_api` 得到迁移错误而不是裸 `AttributeError`；`ensureShape→ensureVehicle→…` 那条隐式预载链消失后，相关 op 仍能调到所需模块。
- [ ] 1.6 路由表去列改址：`config/routing.json` 的 42 条路由把 `api`/`ensure` 换成地址（`render.qc` 形式），`scripts/gen-routes.mjs:31,80,91` 的正则改为校验地址，`plan-call.ts` 的全部消费点（`route.api` 在 `:94,123,134,158,183,210,248`，`route.ensure` 在 `:122,131,154,179,205,247`）改为 `K.api(route.api)[op](...)` 且不再单独 ensure；`config/contracts.json` 的 `families.*.api` 同步，parity 测试（`tests/unit/js/contract/catalog-dispatch-parity.test.ts:209` 的 `dsh_*_api` 正则）同改。验证：`npm run check:routes` 与 `npm run test:contract` 通过，故意写回 `dsh_qc_api` 时生成器报错并指名路由。
- [ ] 1.7 `preload` 值改为 `<domain>.<module>` 地址：`plan-call.ts` 默认值、headless（`src/tools/run/index.ts:74` → `job-args.ts:145-151` 的 import 生成）、`src/tools/op/loop.ts:35` 的 `runner` 预设、`runtime/classes.ts:199` 帮助行；裸名在 host 侧拒绝并给出地址示例；验证：`tests/unit/js/job-queue.test.ts` 增两例（地址→import、未知地址→`invalid_params`），提交裸名得到含示例的参数错误。
- [ ] 1.8 **没有握手的进程自己装根**：四个 `preloadChunk` 消费点改为「地址 + 脚本头 `sys.path.insert`」——`runtime/core/dispatcher/plan-call.ts:85-88`、`runtime/execution/headless/options/gpu.ts:36`、`runtime/execution/jobs/script/preload.ts:88`、`runtime/execution/workers/worker-start.ts:47`（连同三处 `preloadChunk` 类型声明）；根由启动方映射后写入脚本头，`job-args.ts:145-151` 的 `import <name>` 之前必须有这一步。验证：`blender_run` headless 与 worker 在**不装 addon** 的场景下 import 成功；删掉 `sys.path` 行时以命名的 `ModuleNotFoundError` 诊断失败（含地址、根、`fix`）。
- [ ] 1.9 转换 `runtime/py` 之外的引用：`tests/e2e/blender/native/*`（72 个文件里 170 处在 `runtime/py`，其余分布在这些 e2e 脚本与一处单元测试）与 `tests/unit/python` 的那一处；验证：`git ls-files '*.py' | xargs grep -n "K\.dsh_[a-z_]*_api"` 只剩即将删除的 facade 内部用量，native e2e 本地跑一遍通过。
- [ ] 1.10 文档与示例：`docs/操作教程.md`（11 处 `preload=`、14 处 `dsh_*_api`）、`docs/证据分级与读图纪律.md`（4）、`skills/blender-modeling/SKILL.md`（138/317/1104）、`docs/examples/chair-backrest/run.py`（24/156/378）；验证：`grep -rn "K\.dsh_[a-z_]*_api\|preload=\"[a-z_]*," docs skills` 为空，`npm run check:doc-paths` 通过。
- [ ] 1.11 `MIGRATIONS.md` 记录三处破坏（`K.dsh_*_api` → `K.api(addr)`、`preload` 值形式、`import runtime.py.*` → `dsh_runtime`）并写明 addon 必须重装到 2.1.0；`CHANGELOG.md` 对应条目；验证：`openspec validate --strict` 与 `npm run check:doc-paths` 通过。

## 2. `view.py` 拆包（切片 2）

- [ ] 2.1 新建 `dsh_runtime/py/render/view/`（`__init__.py`/`capture.py`/`probe.py`/`matrices.py`/`png.py`/`gui.py`/`diagnostics.py`/`host.py`），公开 API 与 `__all__` 不变；验证：现有 22 个 `test_render_view_texture.py` 用例不改一行即通过。
- [ ] 2.2 注册表变为「模块 = 文件或包」：改 `runtime/py/modules.json` 的形态与 `tests/unit/python/test_modules_registry.py:24-39`（不再断言「一模块一文件」，改为断言包内 `__init__.py` 存在且导出 `API`）；验证：注册表测试全绿，且漏写包内 `__init__.py` 时测试失败。
- [ ] 2.3 删除 `view.py:969-978` 的 `_ROOT`/`importlib` 与 `view_host_impl` 独立注入路径，`host.py` 成为普通 import；验证：`grep -rn "view_host_impl" .` 为空，三视角截图仍返回帧。
- [ ] 2.4 实机三版本验证：Blender 4.2.23 / 4.5.16 / 5.2.4 各跑三视角与一次强制探针失败的回退；验证：回执含 `fallback_from` 与 `warning`，PNG 为真实渲染量级。

## 3. 源码迁出内核引导（切片 3）

- [ ] 3.1 新建 `dsh_runtime/py/_paths_live.py`，从会话 `env` 读取 `os`/`distro` 等事实替代 `PATH_HELPERS`；验证：新增 Python 单测覆盖 `/mnt/c`、`/mnt/d`、家目录、identity 四种输入。
- [ ] 3.2 删除 `runtime/paths.ts` 的 `PATH_HELPERS` 与 `__DSH_NATIVE_POSIX__`/`__DISTRO__` 占位符替换；验证：`tests/unit/js/platform-paths.test.ts` 迁移后全绿，`grep -rn "__DSH_NATIVE_POSIX__\|__DISTRO__" .` 为空。
- [ ] 3.3 删除 `KIT_SRC`/`GEO_SRC`（`paths.ts:507-522`）与 `bootstrap.ts:86` 的源码拼接，`kit`/`geo` 改为普通 import；验证：`grep -rn "KIT_SRC\|GEO_SRC" runtime` 为空，`npm run test:python` 全绿。
- [ ] 3.4 新增门禁：`runtime/**/*.ts` 不得包含多行 Python 源码常量、不得把 `readFileSync` 的 Python 源码拼进注入代码；验证：故意植入一段 `def ` 时门禁失败并指名文件，移除后通过。

## 4. 模块依赖转 import 与 facade 退场（切片 4）

- [ ] 4.1 转换 `dsh_runtime/py/core/*` 的 `K.dsh_*_api` 引用为 import，循环依赖改为函数内 import 并注明原因；验证：`npm run test:python` 全绿，`npm run check:python-imports` 通过。
- [ ] 4.2 转换 `render/*` 与 `geometry/*`；验证：同上。
- [ ] 4.3 转换 `export/*`、`assembly/*`、`animation/*`，并清掉 facade 内部剩余的属性引用；验证：`grep -rn "K\.dsh_[a-z_]*_api" dsh_runtime` 为 0（帮助文本模板除外，逐处说明）。
- [ ] 4.4 删除 `_facade.py` 与 14 个 facade，改为包/模块入口；`pyproject.toml` 的 `containers` 与层契约改前缀，`exhaustive_ignores=["_facade"]` 删除，`pyrightconfig*.json` 的 `_facade` include 删除；验证：`npm run check:python-imports`、`npm run check:no-shims`、`npm run check:python-static` 全绿。
- [ ] 4.5 确认删除后没有残留引用：`config/facades.json`/`build.mjs`/`modules.json`/测试；验证：`npm run build` 与 `npm run test:python` 通过，`grep -rn "_facade" --include=*.py --include=*.mjs --include=*.json .` 为空。

## 5. 会话通道铺开（切片 5，全部增量、不再动协议号）

- [ ] 5.1 `engine.default`：host 的 `planEngine` 以会话值为默认，四处 EEVEE 版本门读同一偏好；验证：`job-queue.test.ts` 与 `test_engine_compat.py` 全绿，且「默认值」不再有第二份副本。
- [ ] 5.2 `capture`：dispatcher 与 addon 暂停态路径读同一组默认值（overlays/background/color_management/shading）；验证：两路径回执记录相同设置，实机暂停态截图与该设置一致。
- [ ] 5.3 `timeouts` 与 `diagnostics`：`command_ms`/`handshake_ms`/`pause_grace_ms` 生效，`readback_probe="always"` 时每次 capture 都探测；验证：addon 单测断言超时预算与探针调用次数来自会话值。
- [ ] 5.4 `logging`：`level`、`modules`、`stderr` 接到 addon 记录与 `dsh_runtime` 的 `logging` 树，只去 stderr 或内存环形缓冲；验证：低于阈值被丢弃、模块过滤生效、`execute_code` 结果里不出现日志行，`doctor` 显示生效级别。
- [ ] 5.5 `bytecode`：`write=false` 设 `sys.dont_write_bytecode`，`dir` 设 `sys.pycache_prefix`，manifest 排除 `__pycache__/` 与 `*.pyc`；验证：实机导入后包根下无新缓存，指定 `dir` 时缓存落位，应用会话前后包根文件集合逐项一致（不删任何东西）。
- [ ] 5.6 `features`：能力协商双向传播，未知能力只降级不上报为失败；验证：单测断言旧 addon 收到新键时 `ignored` 含该键且连接保持。
- [ ] 5.7 `session_update` 与 `session_rev`：差量发送、只应用变化键、回执带 revision、后续回执记录 revision；验证：单测断言未变更键不重新应用。
- [ ] 5.8 `doctor`：逐实例逐键显示 applied/ignored/failed/blocked_by 与导入耗时，`runtime` 失败时该实例标为不可用于暂停态截图；验证：`doctor` 单测覆盖四种状态，实机输出含 `python: ok … ms` 或失败码与 `fix`。

- [ ] 5.9 重载：`K.reload("<domain>")` 弹出 `sys.modules` 前缀后重新 import（不用 `importlib.reload`，它不重载子模块），回执带新 `__version__`；manifest 版本与已加载树不符时写入回执并显示在 `doctor`；验证：单测断言子模块被替换、未重载的包仍报自己的版本、重载后 `K.api()` 返回新对象；实机改一行源码重载后下一次调用运行新代码。

## 6. 收尾

- [ ] 6.1 校对计数与 fixtures：6 tools / 36 families / 239 ops / 25 addon commands / 29 routes 不变，`tests/fixtures/capability.lock.json` 只按实际变化更新（它不含协议号）；`AGENTS.md` 的协议数字改为 13；验证：`npm run test:contract` 与 `node scripts/sync_counts.mjs --check` 一致。
- [ ] 6.2 全量门禁：`npm run build && npm run typecheck && npm run lint && npm run format:check && npm test`；验证：全部退出 0，无 skip、无放宽断言。
- [ ] 6.3 实机矩阵：4.2.23 / 4.5.16 / 5.2.4 各验证冷启动 `blender_see`、暂停态截图、`blender_run` headless、`preload` 地址；失败项写明原因，不勾选。
- [ ] 6.4 分切片提交（每片一条），附 `AI-Assisted: <assistant> (<model>)`；验证：`npm run check:git-hygiene` 通过。

## Workflow follow-up

- **前置条件**：先把 `fix-cross-platform-paths-and-capture` 归档，使其两条 `plan-op-dispatch` 需求（注入 `__file__` 使用 Blender 侧形式、注入失败指名路径）进入基线；本 change 用 `REMOVED` delta 退役它们。
- **违反顺序不会报错**：目标 header 不存在时 OpenSpec 只 warn 并照常归档，两条 requirement 会被静默丢弃、随后由另一个 change 的归档再写回基线。归档前先跑 `openspec show plan-op-dispatch --type spec`，确认两条仍在；不在就先归档另一个 change。
- 归档后答复 issue #94：注入层已整体删除，根改由会话下发。
- 后续会话级需求走 `session` 增量键，不再动 `protocol`；`bytecode.purge` 不做（见 design D9）。
