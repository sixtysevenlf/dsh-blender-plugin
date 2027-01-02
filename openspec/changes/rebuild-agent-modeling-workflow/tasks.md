# Tasks

> 执行约定：每条 tracked task 是一个可独立提交的纵向片，只改该条 Scope 声明的路径并遵守 Out。应用首任务前由执行者记录起点 HEAD、Node／Python／真实 Blender 与 DSH Web、DSH Desktop 各自版本，写入 docs/modeling/baseline.md。除非任务明示，新行为必须先提交失败测试再实现；自动测试不连真实收费服务、不读取用户私密数据。真实 Blender 用例必须启动 4.2 受支持版本，不以 fake bpy 或自制 mock 当最终语义证据。知识正文任务的 Verify 是开发者明确内容验收；编码 Agent 可以协助起草与跑结构检查，但不得自行勾选该类任务。跨线并行与共享写面见各组标记，生成物只由集成 owner 运行生成器更新；4.0 是 1.5 之后唯一拥有扩展 generator（scripts/gen*.mjs、scripts/gen/**）以消费 modeling.json 的集成任务，后续域任务只交自己的声明与域测试，不在各自 Scope 重改 generator。DSH Web 网页版与 DSH Desktop 均为正式目标；ModelingRollout 2.0 必须先于任何创建或修改 Host src/modeling/** 的任务（包括 2.1、3.1、4.1）落地，是首个 Host 建模提交；从 2.1 起每个新增用户可见能力的纵向片（包括新预设、原生知识目录、入口路由、可选预载、软规范及后续算子／GN／评估／视图／迁移片）都在自身测试中验证该片关闭仍沿该片落地前的旧路径、显式开启才暴露；纯知识正文任务不独立激活，所属门控切片验证关闭时不暴露新内容。所有功能旗标的定义、默认值、目标适用性与 off／on 分支只驻留在 src/modeling 的 rollout 策略模块，其它入口只调用稳定选择器；9.11 因此只需清理建模策略模块及已列声明，不得到处改外层开关。测试／验收分别报告两端证据，不能用一端通过代替另一端。

## 1. 基线、协议与早期真实探针（串行优先）

- [x] 1.1 建立实现基线、验证入口与双人写面约定
  - Scope: docs/modeling/baseline.md、docs/modeling/parallel-ownership.md
  - Out: 不修改产品代码、生成物、既有 OpenSpec、依赖或测试断言；不把 Q20 临时脚本直接复制成产品模块
  - Verify: 两份文档存在且列出起点 commit、Node／Python／Blender／DSH Web 与 DSH Desktop 各自版本、npm run typecheck 与 test:contract 基线结果；ownership 表为每个拟新增目录列出唯一 owner、H／P 线、共享生成面与串行合流规则
- [x] 1.2 建立真实 Blender 语义夹具运行器并固化旧几何语义黄金
  - Scope: scripts/modeling-bpy-fixture.mjs、tests/integration/blender/modeling/legacy_geometry_semantics.py、tests/fixtures/modeling/legacy-geometry-golden.json
  - Out: 不建立或猜填旧 op 全量清单（独立任务 1.7）、不删改任何旧 op、不宣称 Q19 替代已通过、不改 DNN vision_* 清单
  - Verify: node scripts/modeling-bpy-fixture.mjs tests/integration/blender/modeling/legacy_geometry_semantics.py 在真实 Blender 4.2 退出 0，覆盖倒角、布尔消费 cutter、立即／live 镜像阵列、旧 join world-space、shade_auto 六组并输出稳定可重复比较的语义快照；对旧结果与独立期望逐项断言，不依赖实现临时ID
- [x] 1.3 双端探针：DSH Web 与 DSH Desktop 的新预设、原生 Skill 读取、只读视图与受信用户来源扩展点
  - Scope: docs/modeling/early-host-probes.md、scripts/modeling-probes/host-surface-probe.mjs、temp/modeling-probes/**
  - Out: 不改 DSH 安装目录或宿主内部；不把 provider 注册或静态文件存在当模型已读；不凭探针给运行时性能或 Flash 成功率背书；不改两端的交付范围；不把可选自动预载的按端降级套用到必需交付的只读视图；未完成 Desktop 视图路径的实证不宣称双端可用
  - Verify: 用当次构建的最小打包插件分别在真实 DSH Web 与真实 DSH Desktop 各自干净 profile 运行，报告按端列实际模型可见工具、Skill 目录、显式读取调用与读到入口的证据，以及可选基础预载能力、宿主可提供的真实用户决定事件来源。两端主动 Skill 读取都必须可行；可选自动预载缺失只记该端降级。只读视图必须在 DSH Web 实际打开最小只读面板并验证其插件槽与查询通道；对 DSH Desktop 必须取得三类可复核结论之一：(a) 用最小打包插件实际挂载并打开自定义只读视图，记录公开入口、查询通道、鉴权与打包要求；(b) 不支持自定义挂载但可用宿主受支持入口打开插件提供的本机受控只读页面，记录入口、URL／访问控制、投影来源与打包方式；(c) 两者都不可用，附可复核探测证据。仅 (a)／(b) 可按已证实薄适配继续 3.10 对应出口；(c) 必须在实现 Desktop 视图前停下并向用户报告，由用户在授权扩展宿主接入范围或暂时接受仅 Web 缩减交付之间明确选择，未获决定不得改宿主、不得伪报双端完成。受信人工来源若某端 API 不同同样记录确切接口、薄适配或不可用降级；具体 Desktop 视图入口不得靠假设填写。
- [x] 1.4 双端真实 DSH 多 Agent → 真实 Gateway → 真实 Blender 联合探针
  - Scope: docs/modeling/early-host-probes.md、scripts/modeling-probes/multi-agent-probe.mjs、temp/modeling-probes/**
  - Out: 不以 fake ws addon 或仅有授权单测替代；不改产品内核、不提前承诺完整 WritePlan 已完成；探针不触碰用户未保存业务场景，只在本任务专用临时目录与新建实验场景
  - Verify: 分别在真实 DSH Web 与 DSH Desktop 会话运行，报告按端记录 main 与子 Agent 在真实会话中各自身份、授权范围、一次依赖资源合法改动使另一对象求值改变的日志与摘要，以及一次无权限或冲突被拒证据；若某端环境不可达如实记阻塞原因和复现命令，作为相应正式任务前置而不伪造通过或略过该端。
- [x] 1.5 冻结首批模型可见与内部契约名称、错误码及所有权
  - Scope: docs/modeling/interface-freeze-v1.md、contracts/source/modeling.json、tests/fixtures/modeling/human-decision-contract.json、tests/contract/modeling/contract-freeze.test.ts
  - Out: 不在此任务实现执行逻辑或生成模型 enum；不继承实验原型 16 个 op 名／字符串回执为正式承诺；不冻结尚未测量的预算数值；不把既有生成物无漂移当新契约已验证，不改 scripts/gen*（4.0 拥有）；不实现令牌签发或验签逻辑（3.14／6.4 拥有），不引入新的密码学依赖
  - Verify: node node_modules/vitest/vitest.mjs run tests/contract/modeling/contract-freeze.test.ts 退出 0：validator 真正读取 modeling.json，核对声明 schema、唯一标识、动作／参数／错误码字段完整、文档与源一致并记录冻结版本 hash；测试拒绝缺字段、重名动作与未登记错误码。node scripts/gen.mjs --check 退出 0 仅作既有生成物回归，不作为新契约被读取的证明。文档与 JSON 列出建模预设与知识资源标识、建模 ops 命名前缀与首批参数、持久性 keep_live／bake、观察 base／evaluated、统一回执字段、失败状态、账本动作与错误码的权威来源及 owner；同时冻结可信决定的单一跨语言契约：只采用 Host 签发、Python 仅验签的 RS256 非对称签名 DecisionGrant 令牌，不再保留 Host 预验后传布尔值／上下文的替代路线；schema 版本、决定引用与 Grant 载荷字段、issuer／audience、用户／会话／任务／finding／几何指纹／规则版本／允许范围／有效期绑定、规范化 UTF-8 载荷与摘要、RSASSA-PKCS1-v1_5＋SHA-256 签名编码、alg／密钥标识、公开验证材料如何经受信通道交付及私钥只留 Host 的边界；Host 用 Node.js 内置 crypto、Python 用标准库 hashlib 与内置模幂验签，不新增运行时依赖。正反共享 fixture 只含公开验证材料、由测试专用密钥产生的签名向量和拒绝样例，绝不含真实私钥；后续实现不得私造第二名称、第二算法或第二套接受格式

- [x] 1.6 为测试入口增加受验证的 Python 单文件／子集过滤并保留其他模式拒绝规则
  - Scope: scripts/test.mjs、tests/unit/js/test-script-python-filter.test.ts、tests/unit/python/test_modeling_python_filter_smoke.py
  - Out: 不改变 npm run test:python 无过滤时运行全量 pytest 的语义、不放宽 python-contract／python-static 等非 Vitest 模式的拒绝规则、不引入 shell 拼接或任意命令注入；不改产品建模代码
  - Verify: node node_modules/vitest/vitest.mjs run tests/unit/js/test-script-python-filter.test.ts 退出 0：只接受仓库 tests/ 下存在的 .py 文件参数并传为 pytest 位置参数，拒绝选项注入／不存在路径并 exit2，原 Vitest 模式行为与 python 无参全量路径回归；npm run test:python -- tests/unit/python/test_modeling_python_filter_smoke.py 实际只运行该夹具并退出 0，后续任务的 Python 文件级 Verify 因而可执行

- [x] 1.7 完成旧建模 op 全量清单、能力分类与替代候选台账
  - Scope: docs/modeling/legacy-operator-inventory.md、tests/fixtures/modeling/legacy-operator-inventory.json、tests/unit/python/test_modeling_inventory.py
  - Out: 不修改任何旧 op 或宣称 Q19 替代已通过；不枚举未读源码的猜测行为；不改 DNN vision_* 清单；不复做 1.2 的真实语义夹具
  - Verify: npm run test:python -- tests/unit/python/test_modeling_inventory.py 退出 0：清单逐项列出当前建模 op 的发布通道、立即／live／纯计算、读写与外部消费、候选替代和证据状态，每项有唯一 id、owner 与稳定分类，未知项明示待核而非编造；与 1.2 黄金夹具引用可关联
## 2. Host：建模预设、知识入口与 Guidance（H 线，可与 P 线并行）

- [x] 2.0 建立 ModelingRollout 最小分片策略、开关注册契约与双端切片矩阵
  - Scope: src/modeling/rollout.ts、eslint.config.mjs、tests/unit/js/modeling/rollout.test.ts、tests/contract/modeling/rollout-contract.test.ts、docs/modeling/rollout-and-rollback.md
  - Out: 不造通用远程配置平台、不永久双轨、不改已退役旧 op 可用性、不默认提前推荐未验片；不在本任务接入尚未实现的产品切片或修改 preset.ts／plugin.ts，各切片须在自己的 Scope 内接入；不把仅 Web 的开关结果当 DSH Desktop 已验
  - Verify: npx eslint src/modeling/rollout.ts 退出 0；eslint.config.mjs 在本任务这一首个 Host 建模提交即登记整个 src/modeling/** 为 declared element 并明确允许到 contracts／host／tools 等架构允许的依赖边，不放宽既有规则；node node_modules/vitest/vitest.mjs run tests/unit/js/modeling/rollout.test.ts tests/contract/modeling/rollout-contract.test.ts 退出 0：版本化切片矩阵逐一预告 2.1 起各切片的 id、旧路径、新能力、适用目标版本与默认关闭状态；默认选择保持旧已发布行为且不暴露未启用能力，显式 opt-in 才走新路径，关闭立即回旧回调，删除开关状态不损坏已写入的向前兼容数据；Web 与 DSH Desktop 各自能力状态独立可查询，未知片或目标结构化拒绝。用测试探针证明注册／关闭／开启契约，本任务自身不激活产品功能；contract 测试还须证明旗标定义、默认值与分支只在 src/modeling 的 rollout 策略模块，外部入口只经稳定选择器消费而不能自行读取旗标；文档写清各纵向片在自己的 Scope 里接入矩阵并加 off/on 回归的方式与最终 9.11 清旗标条件

- [x] 2.1 声明 blender-modeling 预设并保持旧 blender-all 不回归
  - Scope: cordis.patch.yml、package.json、eslint.config.mjs、src/modeling/guidance/preset.ts、src/plugin.ts、tests/unit/js/modeling/preset.test.ts、tests/contract/modeling/preset-compose.test.ts
  - Out: 不替换 blender-all、不向旧预设添加 tool-skill、不改通用设置或其他插件工具；不手写百科到 persona；不接真实知识目录（2.2）；2.0 已交付通用开关内核，本任务必须接入本片开关并证明 off/on，不重造第二套开关
  - Verify: npx eslint src/modeling/guidance 退出 0；延续 2.0 对 src/modeling/** 的登记，本片新增到其它元素的依赖边必须在 eslint.config.mjs 显式声明且不放宽既有规则；node node_modules/vitest/vitest.mjs run tests/unit/js/modeling/preset.test.ts tests/contract/modeling/preset-compose.test.ts 退出 0：两预设并存、DSH Web 与 DSH Desktop 目标声明都含新预设与原生 Skill 工具经 PTC 可见；按 modeling-guidance 实测口径断言 persona≤16,000 tokens、新增提示词 SHOULD≤16,000 且 MUST≤20,000 并记录数值，无长 op／节点清单；旧预设组成快照不回归；npm pack --dry-run 清单含新预设资源。真实原生目录登记与读取归 2.2；本切片接入 ModelingRollout：关闭时保持落地前的预设列表与旧 blender-all 行为，不暴露 blender-modeling；显式开启后新预设才可选择。两态断言及适用目标版本必须由测试记录。
- [x] 2.2 建立插件拥有的知识资源目录、结构校验器并接入 DSH Web 与 DSH Desktop 的原生 Skill 产品目录
  - Scope: src/modeling/guidance/catalog.ts、src/modeling/guidance/native-catalog.ts、src/modeling/guidance/native-host-*.ts、src/host/skill.ts、src/plugin.ts、package.json、scripts/check-modeling-knowledge.mjs、tests/unit/js/modeling/guidance-catalog.test.ts、tests/integration/js/modeling/guidance-native-host.test.ts、skills/blender-modeling/**
  - Out: 不接程序自动预载（2.8）、不改指南正文质量判断、不改 DSH 宿主内部；校验器或 provider 注册不替开发者勾内容、不把静态包存在或注册成功当模型已读到；不以仅 Web 可用算双端完成
  - Verify: node node_modules/vitest/vitest.mjs run tests/unit/js/modeling/guidance-catalog.test.ts 退出 0，覆盖解析 kind、单一来源、拒绝重复 id／断链／缺类型与畸形包不崩；node scripts/check-modeling-knowledge.mjs 退出 0。实际产品接线必须是逐目标实现的两端适配：按 1.3 证实的原生 Skill 接口把插件拥有的入口与 references 注册为模型可发现目录；在 DSH Web 与 DSH Desktop 各自真实打包安装会话中，模型实际列出并显式读取 blender-modeling 入口及至少一份子文档，证据含目标版本、可见工具、目录条目、加载调用与读回内容；仅任一端或仅 fake 测试通过不得勾选；本切片接入 ModelingRollout：关闭时不向原生目录注册新的插件知识，旧 Skill 发现保持该片前行为；显式开启后才可发现新目录，分别记录 DSH Web 与 DSH Desktop 能力。
- [x] 2.3 将旧长篇 Skill 归档并把主入口改为短路由
  - Scope: skills/blender-modeling/SKILL.md、skills/blender-modeling/references/**、docs/modeling/legacy-skill-archive.md、docs/modeling/knowledge-authoring.md、tests/fixtures/modeling/knowledge-router.json
  - Out: 不继续把旧长文留在可被新预设自动加载的主入口；不删除旧经验内容，仅移入明确不自动加载的归档供编写参考；不一次写完全部百科，不把软规范做成程序门
  - Verify: node scripts/check-modeling-knowledge.mjs 退出 0；路由入口列出三类知识、何时读、首批叶子路径与输出方式且不含完整 op／节点全表，links 无断链；归档保留原经验并在新正文取代前明确 legacy 非权威；contribution 文档写明编码 Agent 可协助写、只有开发者明确告知可勾才勾，自动 lint 只报技术问题；主入口改写内容须经开发者明确验收并记录授权后才可标本任务完成；本切片接入 ModelingRollout：关闭时保留旧入口及发现行为，显式开启才换成短路由；off/on 均验证旧经验归档不丢、新路由可读。
- [x] 2.4 编写并验收首批硬表面与着色基础知识正文
  - Scope: skills/blender-modeling/references/foundation/hard-surface-and-shading.md、skills/blender-modeling/references/foundation/README.md
  - Out: 不规定所有硬表面必须布尔或非破坏；不把未经测量的预算／阈值写成定论，不写低模禁细化；不在正文复制完整 op 清单
  - Verify: node scripts/check-modeling-knowledge.mjs 退出 0 且文档经开发者审阅后明确告知可标完成并记录授权；正文解释刚性形体、轮廓采样、平面／倒角／支撑边与着色基本现象、哪些是客观问题哪些依语境，区分正常采样不足与掩盖根因，含适用与不适用；本任务只产正文，不新增运行注册、程序预载或独立激活路径；Verify 记录所属门控切片（目录／路由），确认文件仅位于已门控资源目录的 references 下且不单独列为模型可见入口，关闭时整体目录不可发现、开启时由对应拥有者按需加载。
- [x] 2.5 编写并验收判断方法与常见做法正文
  - Scope: skills/blender-modeling/references/methods/hard-surface-judgement.md、skills/blender-modeling/references/methods/topology-intent-and-exceptions.md
  - Out: 不把拓扑指标写成唯一审美分数或自动通过规则；不把静态软外观等同布料模拟；不跳过开发者内容验收
  - Verify: 开发者明确内容验收并记录授权、node scripts/check-modeling-knowledge.mjs 退出 0；文档用具体判断框架讲支撑边与高光、布尔后清理、细分异常根因、何时加面合法；第二篇说明不同对象与用途的拓扑目标、混合件分区、合理待确认例外的位置理由影响及改拓扑后重审，与 modeling-evaluation 契约不矛盾；本任务只产判断方法正文，不新增运行注册或独立激活；Verify 记录所属门控切片 2.2／2.3，确认文件仅存入已门控 references 目录且不单独列为模型可见 Skill，整体开关关闭时不被发现，开启时只经允许路由按需加载。
- [x] 2.6 编写并验收有机、软表面与程序化路线的基础／方法文档
  - Scope: skills/blender-modeling/references/foundation/organic-soft-procedural.md、skills/blender-modeling/references/methods/procedural-geometry-nodes.md
  - Out: 不声称有机只能雕刻或必须破坏性；不把 GN 写成只点模板或全节点百科；不写未在目标 Blender 验证的节点接口；不自行验收
  - Verify: 开发者明确内容验收、node scripts/check-modeling-knowledge.mjs 退出 0；正文区分有机、静态软外观、真实形变软体与常见拓扑目标；GN 方法篇说明可参数化任务、场／实例基本思维、何时 readback 与看图、realize 的代价及典型误区，具体节点名提示以运行时目录为准；本任务只产有机与 GN 方法正文，不新增运行注册或独立激活；Verify 记录所属门控切片 2.2／2.3，确认文件仅存入已门控 references 目录且不单独列为模型可见 Skill，整体开关关闭时不暴露，开启时由拥有者按需加载。
- [x] 2.7 编写并验收首份按任务取知识的建模 SOP 示例
  - Scope: skills/blender-modeling/references/recipes/hard-surface-live-iteration.md、skills/blender-modeling/references/recipes/task-init-and-review.md
  - Out: 不把 SOP 写成唯一合法路线、不强制每 op 截图、不重复长篇百科正文；不预先勾选内容
  - Verify: 开发者明确内容验收、node scripts/check-modeling-knowledge.mjs 退出 0；首份说明硬表面物体建任务树、选基体／live 修改器或 GN、看反馈、核对预算与拓扑、显式固化与交付的检查点及回退；第二份说明建模卡字段、何时重开／细分、证据与验收如何对照；软规范为自然语言非硬门；本任务只产 SOP 正文，不新增运行注册或独立激活；Verify 记录所属门控切片 2.2／2.3，确认文件仅存入已门控 references 目录且不单独列为模型可见 Skill，整体开关关闭时不暴露，开启时可由拥有者按需读到。
- [x] 2.8 实现 Guidance 查询与可选基础预载适配、去重、限额与降级
  - Scope: src/modeling/guidance/service.ts、src/modeling/guidance/preload.ts、src/modeling/guidance/host-adapter*.ts、src/plugin.ts、cordis.patch.yml、src/host/**（仅程序预载接入与 1.3 证实的原生 hook 薄适配）、tests/unit/js/modeling/guidance-preload.test.ts、tests/integration/js/modeling/guidance-host.test.ts
  - Out: 不独立判断域标签、不强塞判断方法或 SOP、不依赖未验证宿主内部 API；不把适配库或 fake adapter 当真实接通；宿主不支持或注入失败不阻断建模、不伪报已预载；1.3 证实无公开安全预载接口的一端只交付 capability=unavailable 与降级验证，不发明注入路径
  - Verify: node node_modules/vitest/vitest.mjs run tests/unit/js/modeling/guidance-preload.test.ts tests/integration/js/modeling/guidance-host.test.ts 退出 0：只按任务节点显式 foundation 标签确定性映射、同会话去重、有数量／大小上限、不返回高级正文；适配器 capability 为假或抛错时返回 unavailable 降级且 2.2 的显式 Skill 读取路径仍可用；从真实 composition root（src/plugin.ts／cordis 与 1.3 证实的宿主 hook）注册并对具备接口的一端观察首轮真实注入／去重；无安全接口的一端实测 unavailable 且显式主动读取仍可用。真实宿主证据与 1.3 报告按 DSH Web、DSH Desktop 分别一致，一端支持自动预载不能推断另一端，不把 fake adapter 或仅直接调库当真实自动注入已验证；本切片接入 ModelingRollout：关闭时保持无程序预载的旧路径，显式开启且宿主能力可用时才启用预载与降级；off/on 两态及两端分别断言。
- [x] 2.9 将双端一致的建模软规范与首步写入预设／入口并补操作文档
  - Scope: src/modeling/guidance/preset.ts、skills/blender-modeling/SKILL.md、docs/modeling/knowledge-authoring.md、tests/unit/js/modeling/guidance-soft-norms.test.ts
  - Out: 不增加逐 op 强制截图或审批中间件、不要求用户先批准任务树；不把软规范编码成失败条件
  - Verify: node node_modules/vitest/vitest.mjs run tests/unit/js/modeling/guidance-soft-norms.test.ts 退出 0：DSH Web 与 DSH Desktop 两端最终 prompt 与同一入口都含先自建建模任务树、改后倾向同一 run_code 用 blender_see 看关键结果、按各自原生 Skill 主动读取的指引；测试确认无截图／未预载不会触发调用拒绝；文档说明知识贡献与完成勾选授权流程；入口／预设中改写后的软规范文本须由开发者明确内容验收并记录授权后，才可标本任务完成；本切片接入 ModelingRollout：关闭时保持旧 prompt／入口原内容与行为，开启才加入并生效新软规范；两态断言通过后再记录开发者内容授权。


## 3. Host：持久建模任务账本、控制动作与只读双端视图（H 线，可与内核并行）

> 依赖：整组在 2.0 合入后开始（它是首个 Host src/modeling/** 提交并登记 ESLint）；3.1–3.5、3.8、3.13 仅依赖本组前项、2.0 与第 1 组；3.9 消费 3.8 的投影／读 API 与 1.3 的宿主通道结论；3.10 消费 3.9 与 1.3 的 DSH Desktop 视图挂载结论，3.11 起用真实传输验收；3.6–3.7 需要 4.0 的建模契约生成链、4.1–4.2 的统一描述／回执／Invoker 壳，4.0 由集成 owner 完成，4.1–4.2 可在 2.0 后先由 H owner 完成，勿在壳存在前手写平行实现；3.14 依赖1.5 的可信决定契约与4.1–4.2 的 Invoker 壳，待3.7完成后接入，不能早于壳自写一套。

- [x] 3.1 定义版本化账本数据模型、事件与纯状态派生
  - Scope: src/modeling/tasks/types.ts、src/modeling/tasks/schema.ts、src/modeling/tasks/reducer.ts、tests/unit/js/modeling/tasks-reducer.test.ts
  - Out: 不接数据库／HTTP／真实资源；不接受模型自报身份参数；不以当前状态覆盖历史，不把 done 存成永久布尔真相
  - Verify: node node_modules/vitest/vitest.mjs run tests/unit/js/modeling/tasks-reducer.test.ts 退出 0：从追加事件推导 task、acceptance version、assignee、progress、blocked、needs_recovery、done、stale_done 与历史；改验收生成新版本且旧证据不再新鲜；必需子卡过期阻止父完成，重开保留旧完成链
- [x] 3.2 实现事务持久存储、schema 迁移与异常重启恢复
  - Scope: src/modeling/tasks/store.ts、src/modeling/tasks/migrations.ts、tests/unit/js/modeling/tasks-store.test.ts、tests/integration/js/modeling/tasks-durability.test.ts
  - Out: 不改建模内核、不把数据写进 .blend 或临时作业表、不使用无事务平面 JSON 当权威；不承诺跨机同步
  - Verify: node node_modules/vitest/vitest.mjs run tests/unit/js/modeling/tasks-store.test.ts tests/integration/js/modeling/tasks-durability.test.ts 退出 0：在测试专用临时目录实际建库，事务提交后新连接可读、未提交回滚不留半条事件、并发操作串行无重复追加、schema 从上一版本迁入可查询且旧库备份／降级路径明确；子进程强制退出再开启不丢已提交状态
- [x] 3.3 实现角色与范围门：main 验收、sub 提交与拒绝审计
  - Scope: src/modeling/tasks/service.ts、tests/unit/js/modeling/tasks-roles.test.ts
  - Out: 不信任调用者字符串身份、不用提示词代替权限判断；不把 sub 证据当自动完成；不让任何角色直接删历史。人工来源的不可伪造宿主接口与记录由 3.14 实现；本任务不伪造真实用户授权
  - Verify: node node_modules/vitest/vitest.mjs run tests/unit/js/modeling/tasks-roles.test.ts 退出 0：main 创建／分配／记录完成／接受或重开与改验收版本成功；sub 在已分配节点加进度与证据成功而自行 complete、改验收、写别节点均被拒并产生审计事件；未知／父角色不匹配被拒且无半写
- [x] 3.4 实现证据登记、资源戳核对、过期派生与重开补证再完成
  - Scope: src/modeling/tasks/evidence.ts、src/modeling/tasks/freshness.ts、tests/unit/js/modeling/tasks-freshness.test.ts
  - Out: 不在此重做几何提取或视觉识别；不把仅有文件存在／模型声称通过当充分证据；不在资源消失时保留虚假新鲜
  - Verify: node node_modules/vitest/vitest.mjs run tests/unit/js/modeling/tasks-freshness.test.ts 退出 0：用冻结时钟与测试可信 revision provider 复现 E5 关键链：r1 证据完成→外部 r2→stale_done；父完成被拒；main 重开原因入历史→sub 新证→main 再完成→新鲜；恢复为已经验证的等价资源修订须由提供方明确判定，不凭文件名；场景资源消失返回 unavailable／stale
- [x] 3.5 实现递归父任务汇总、阻塞与恢复状态约束
  - Scope: src/modeling/tasks/rollup.ts、src/modeling/tasks/service.ts、tests/unit/js/modeling/tasks-rollup.test.ts
  - Out: 不以多数子卡完成放行、不把 blocked／needs_recovery 当进行中可完成；不替子任务补证
  - Verify: node node_modules/vitest/vitest.mjs run tests/unit/js/modeling/tasks-rollup.test.ts 退出 0：多层树仅当自身验收满足且全部必需子节点递归新鲜 done 时 main 完成成功；缺证据、旧版本、阻塞、待恢复逐类被拒并指出节点；重开任一叶子使祖先当前汇总失效但历史仍在；非必需或可选阶段不阻断有明示规则
- [x] 3.6 将账本控制动作注册为 host-local 建模动作并统一回执
  - Scope: contracts/source/modeling.json、src/modeling/operators/descriptors.ts、src/modeling/tasks/actions.ts、shared/protocol/**、runtime/catalog/data.generated.ts、runtime/core/dispatcher/routes.generated.ts、contracts/derived/**（以上生成物仅集成 owner 运行 4.0 生成器，限本任务声明的账本动作投影）、tests/unit/js/modeling/tasks-actions.test.ts、tests/contract/modeling/tasks-actions-contract.test.ts
  - Out: 不新增模型可见工具、不把账本写操作伪装成 Blender op 或占 Blender 锁；不手改生成物；不在本任务整批清理旧建模 op
  - Verify: node node_modules/vitest/vitest.mjs run tests/unit/js/modeling/tasks-actions.test.ts tests/contract/modeling/tasks-actions-contract.test.ts 退出 0：经注册表可发现创建／读取／进度／证据提交／完成／重开／改验收等动作的 schema 与错误；调用不需要活动的 Blender 会话或写租约，持久结果与 reducer 导出状态一致；集成 owner 用 4.0 已建立的生成器更新本任务声明后 node scripts/gen.mjs --check 退出 0 且六工具集合不变（generator 代码修改只属 4.0，不在本任务重做）
- [x] 3.7 把账本动作接入 blender_op 调用链与受信 DSH 身份上下文
  - Scope: src/modeling/tasks/invoker-bridge.ts、src/modeling/operators/invoker.ts、src/tools/op/**、tests/integration/js/modeling/tasks-invoker.test.ts
  - Out: 不放宽 Gateway 权限、不让普通 blender_py 伪造 main；不把模型参数里的 agentId 当身份；不改视觉 ops 行为
  - Verify: node node_modules/vitest/vitest.mjs run tests/integration/js/modeling/tasks-invoker.test.ts 退出 0：从真实 exec context 提取 main／sub 身份并映射到账本角色，直接伪造参数无效；调用经 blender_op 返回统一 OperatorReceipt 与稳定错误，无需启动 Blender；既有六工具合约测试仍通过
- [x] 3.8 提供只读投影查询与排序／游标／断连语义的后端接口
  - Scope: src/modeling/tasks/projection.ts、src/modeling/tasks/read-api.ts、tests/unit/js/modeling/tasks-projection.test.ts
  - Out: 不暴露写接口、不直接复用 DSH Timeline、不把内部文件路径／密钥或大附件内容发前端；不用事件数量冒充单调版本
  - Verify: node node_modules/vitest/vitest.mjs run tests/unit/js/modeling/tasks-projection.test.ts 退出 0：只读快照含树、验收摘要、状态、阻塞、证据归属、过期／重开事件与单调游标；乱序旧事件不能覆盖新快照；只读请求无任何状态变更；查询不存在或已删会话返回明确不可用，序列化结果无 secrets 和服务器绝对路径
- [x] 3.9 实现只读视图的 Host 查询传输、访问校验与变更通知
  - Scope: src/host/web-gateway-rpc.ts、src/modeling/web/host-read-transport.ts、src/modeling/web/host-read-transport-*.ts、src/modeling/web/local-read-server-*.ts、runtime/http/**（仅新增建模任务只读路由与注册，经集成 owner）、src/plugin.ts、tests/unit/js/modeling/tasks-read-transport.test.ts、tests/integration/js/modeling/tasks-read-transport-auth.test.ts
  - Out: 不新增写操作或第七工具、不改 DSH 宿主内部、不让客户端直接读数据库或账本文件、不放宽 Gateway 权限或凭据边界、不把直接 import read-api 的测试当真实传输已验证；不交付最终页面布局与宿主挂载（3.10）
  - Verify: node node_modules/vitest/vitest.mjs run tests/unit/js/modeling/tasks-read-transport.test.ts tests/integration/js/modeling/tasks-read-transport-auth.test.ts 退出 0：经实际注册的 Host RPC 或受支持本机只读通道提供快照与变更通知，按真实调用上下文校验会话／任务／profile；未认证、错会话、越任务读取与未知操作被结构化拒绝、无状态变更、无 secrets 或绝对路径泄漏；通知乱序旧游标不覆盖新快照，断连报不可用并可重读；测试穿过实际注册入口而非直接调用 read-api，依据 1.3 实测接入路径记录两宿主支持状态
- [x] 3.10 实现并实际挂载 DSH Web 与 DSH Desktop 的建模进度只读视图并呈现失败／陈旧状态
  - Scope: src/modeling/web/**、src/surfaces/web/**（仅客户端入口与传输挂载切片）、scripts/build.mjs、tsconfig.web.json、package.json、eslint.config.mjs、tests/unit/js/modeling/web-task-view.test.ts、tests/contract/modeling/view-surfaces.test.ts
  - Out: 不提供完成／重开／改验收按钮，不做通用任务管理、TUI、通用设置或其他桌面专用功能；不假定两端宿主内部组件相同、不以一套 Web 渲染测试冒充 DSH Desktop 真机；不改 DSH Timeline；不得假定新增 src/modeling/web 会自动进入客户端产物。若 1.3 证实 Desktop 既无受支持自定义视图入口也不能承载受批准的本机只读页面，且用户未明确授权调整范围或退路，本任务停止并报告阻塞，不改宿主内部、不宣称双端完成
  - Verify: npx eslint src/modeling/web 退出 0；node node_modules/vitest/vitest.mjs run tests/unit/js/modeling/web-task-view.test.ts tests/contract/modeling/view-surfaces.test.ts 退出 0：视图组件只经 3.9 实际传输客户端消费，不直接 import 数据库或 read-api；用现有插件前端技术栈和两端实际入口／薄容器分别渲染，显示层级树、节点目标／验收摘要／状态、证据归属、过期与重开；无编辑控件；请求失败、断连、空账本、过期快照明确提示且不显示实时成功。npm run typecheck 与 npm run build 退出 0；生产打包清点证明 Web 现有插件入口已挂载新视图，DSH Desktop 按 1.3 证实的公开挂载入口已接入，或按用户批准的本机受控只读页面退路可从 Desktop 受支持入口打开；仅组件单测或仅 Web 产物包含不通过本任务
- [x] 3.11 在真实 DSH Web 与 DSH Desktop 两端打包安装走通建模会话账本只读视图
  - Scope: tests/integration/js/modeling/tasks-host-view.test.ts、docs/操作教程.md、docs/zh/README.md、docs/modeling/tasks-guide.md
  - Out: 不改 DSH 宿主内部、不用 mock 页面截图或一端截图冒充真实双端；不在本任务实现内核评估证据，使用已冻结的测试资源版本戳与真实账本动作；不新增写入口
  - Verify: node node_modules/vitest/vitest.mjs run tests/integration/js/modeling/tasks-host-view.test.ts 退出 0 或附同次真实运行证据：同一打包插件分别装入真实 DSH Web 与真实 DSH Desktop 各自干净 profile，两端真实建模会话都经 blender_op 建树并更新，各自页面显示其所连 Host 权威账本中的真实状态且与本端查询一致，不要求两端账本内容相同或同步；两端都无写控件，后端断开显示不可用，恢复后重投影；文档含两端安装／打开步骤且照做可达，报告分别记录版本、截图／日志与通过状态，只测一端不得通过
- [ ] 3.12 在 DSH Web 与 DSH Desktop 实测真实会话上下文压缩与进程重启后的账本连续性和恢复
  - Scope: tests/integration/js/modeling/tasks-session-recovery.test.ts、docs/modeling/tasks-guide.md
  - Out: 不模拟成真实宿主压缩来宣称通过；不清空真实用户其他会话或 profile；不把未保存 Blender 资源当已持久；不因一端通过替代另一端
  - Verify: 在专用测试 profile 分别在真实 DSH Web 与 DSH Desktop 建模任务中触发宿主受支持的压缩交接并实际重启各自插件／Host 进程；两端日志分别显示新上下文从本 profile 权威账本恢复同一根任务与未完成节点，旧 done 在资源戳更新后 stale，历史与持久文件一致；命令／证据退出0并报告每端真实触发方式、版本与不可自动化部分，单端未完成如实留阻塞不得称双端通过
- [ ] 3.13 完成账本运维、恢复与用户查看说明
  - Scope: docs/modeling/tasks-guide.md、skills/blender-modeling/references/methods/modeling-task-hygiene.md
  - Out: 不把账本当审批门、不要求用户手改数据库或手工改任务文件；不承诺未测的跨机同步
  - Verify: 开发者明确内容验收、node scripts/check-modeling-knowledge.mjs 退出 0；文档说明任务如何从对话自然生成、main／sub 权限、证据新鲜度与过期、重开补证、DSH Web 与 DSH Desktop 两端只读边界与打开方式、持久目录备份恢复、资源未保存的限制及故障排查

- [x] 3.14 接入 DSH Web 与 DSH Desktop 的可信用户决定来源，作为唯一签发方并注入短期 DecisionGrant
  - Scope: src/modeling/tasks/human-decisions.ts、src/modeling/tasks/decision-grants.ts、src/modeling/tasks/host-user-source.ts、src/modeling/tasks/host-user-source-*.ts、src/modeling/tasks/service.ts、src/modeling/operators/invoker.ts（仅受保护上下文注入切片）、src/tools/op/**（仅可信上下文透传切片）、tests/unit/js/modeling/human-decisions.test.ts、tests/integration/js/modeling/human-decisions-host.test.ts、src/plugin.ts、src/modeling/operators/kernel-transport.ts、src/modeling/operators/invoker-snapshot.ts、src/modeling/tasks/evaluation-runtime.ts、src/modeling/tasks/evaluation-delivery.ts、src/modeling/tasks/delivery-provider.ts、src/modeling/tasks/decision-transport.ts、runtime/core/dispatcher/modeling.ts、runtime/core/dispatcher/plan-call.ts、runtime/http/routes/plan.ts、tests/integration/js/modeling/kernel-authorization.test.ts、tests/integration/js/modeling/evaluation-host-wiring.test.ts（仅 Host 可信来源和受保护决定透传，来源不可用时继续阻断）、tests/integration/js/modeling/primitive-transport.test.ts（仅同步受监督评估的分派样例并验证缺件时只隐藏该项）
  - Out: 不信任模型工具参数或普通任务文本里的“用户已接受”，不把 main 普通完成权等同风险豁免签发权，不新增通用审批 UI／RBAC 平台；不能取得可验证宿主来源的目标不提供该端豁免并保持高风险阻断，不绕过宿主安全机制；不把私有签发材料、长期 API 凭据或可重放主密钥交给 Python、模型或普通调用参数；Python 端验证消费归 6.4；不用 HMAC／任何双方共享的可签名秘密，不新增第三方密码库（Host 用 Node.js 内置 crypto 的 RSA-PKCS#1 v1.5＋SHA-256 签发）
  - Verify: node node_modules/vitest/vitest.mjs run tests/unit/js/modeling/human-decisions.test.ts tests/integration/js/modeling/human-decisions-host.test.ts 退出 0：依 1.5 冻结契约，消费者只接受宿主生成、不可由 Agent 工具参数写入的 HumanDecisionRef，校验用户／会话／任务／finding／几何指纹／规则版本／有效期绑定；伪造 user_accepted、错指纹、跨任务会话重放、普通 main 自述均拒绝并留审计，真实用户拒绝不产生接受。决定服务只对仍有效且匹配当前观察绑定的决定，用仅 Host 持有的测试或运行时 RSA 私钥签发 RS256 DecisionGrant：载荷按 1.5 规范化并以 RSASSA-PKCS1-v1_5＋SHA-256 签名，绑定目标评估请求摘要、用户／会话／任务／finding／几何指纹／规则版本／允许范围／kid／有效期，集合与部分字段不得串用；验证 6.4 以相同公开向量验签通过，且只改任一绑定／换算法／过期即失败。OperatorInvoker 从真实用户决定服务构造受保护调用 sidecar（令牌与可信公开验证材料），先剥除模型参数中的任何同名值，直接调模型可见工具不能注入或覆盖它；测试证明 Python 验证方无签发能力，模型注入伪造 alg／公钥／Grant 均不生效。按 1.3 两端实测接口各实现薄适配；在可用目标上捕获真实用户发起的决定并验证引用落账，若某端无可验证来源则 capability 返回 unavailable、该端高风险持续阻断；报告分别记录两端结果，不以 fake source 当真实宿主通过
  - Evidence: `75e30c0e` 上指定的两份测试共 31 项通过，真实注册链的 9 项联测通过。官方 Web 和 DesktopHostProcess 0.4.0-alpha.2 各经同一次 PTC 观察空网格，均无专项用户来源，实际文本及结构化回执均为 `unavailable`、`highRiskExemption=blocked`、未接受、无签发引用。只在隔离来源验证签发正例。宿主外围探测被拦，完整外层命令非零，未作为可见界面或发布验收。

## 4. 建模算子面与内核最小切片（H 先冻结调用壳，P 建内核；共享生成面串行）

> 依赖：2.0 合入后本组 Host 任务才能开始（4.1–4.2 可在 2.0 后立即开始并解锁 3.6–3.7）；4.0 也必须等 1.5 冻结源契约后由集成 owner 扩展生成器，并成为 3.6／4.10 生成物的前置。4.3 后 P 线先完成 4.4–4.6 最小身份／修订／观察，4.7–4.10 才向模型开放写能力；4.11 随该最小集完成。完整安全写集／恢复是第 7 组，不把最小集当任意写入已安全。

- [x] 4.0 扩展统一生成链消费建模契约并测试全部投影（集成 owner）
  - Scope: contracts/source/modeling.json、scripts/gen.mjs、scripts/gen-*.mjs、scripts/gen/**、scripts/gen-counts.mjs、scripts/gen-docs.mjs、tests/contract/modeling/contract-generation.test.ts、tests/fixtures/modeling/contract-generation.json、shared/protocol/**、runtime/catalog/data.generated.ts、runtime/core/dispatcher/routes.generated.ts、runtime/http/routes.generated.ts、contracts/derived/**、blender/python/dsh_blender_runtime/generated/registry.py（生成物只由生成器写）
  - Out: 不实现实际建模算子、账本存储、资源算法或模型工具；不改变六工具与既有非建模入口的语义；不手改标为 generated 的文件；不把 4.0 排到 1.5 前自造未冻结契约；后续域任务若仅需按已冻结 schema 声明就不得再改 generator，若确需新投影语义须回到本任务扩展并重验
  - Verify: node scripts/gen.mjs --check 与 node node_modules/vitest/vitest.mjs run tests/contract/modeling/contract-generation.test.ts 退出 0；用 1.5 validator 和受控 fixture 证明 gen 真读 modeling.json：新增 host-local／建模 Python 动作能确定性投影到 action enum、显式 tool schema、catalog、op-policy、runtime registry 与 derived counts，重复／非法类型／未注册归属／错版本被拒且不污染其它生成物；空建模集合时既有生成物逐字节不变、GENERATED 登记完整、生成器纯渲染可重跑；记录哪些渲染器由本任务新增或扩展，后续任务只消费

- [x] 4.1 实现 Host 侧 OperatorDescriptor、Registry、Invoker 与版本化回执核心
  - Scope: src/modeling/operators/types.ts、src/modeling/operators/registry.ts、src/modeling/operators/invoker.ts、src/modeling/operators/receipt.ts、tests/unit/js/modeling/operators-core.test.ts
  - Out: 不实现几何算法、不另写第二份权威 op 清单、不改既有 Gateway 传输；不以通用任意 JSON 参数替代显式 schema。账本动作先由 3.6–3.7 的桥消费冻结类型，本任务如调整字段须同步回归
  - Verify: node node_modules/vitest/vitest.mjs run tests/unit/js/modeling/operators-core.test.ts 退出 0：注册／按标签与类别发现／describe 返回权威描述和错误目录；重复名与 schema 不符拒绝；Invoker 只在成功提交后形成成功回执，未知 op／校验错／后端异常／部分失败映射正确 failure.scene_changed 与 recovery；原域结果保存在回执域字段且模型摘要不含冗余整份场景
- [x] 4.2 统一新建模动作回执适配并保留旧工具 envelope 兼容
  - Scope: src/modeling/operators/adapters.ts、src/tools/op/**、tests/unit/js/modeling/operators-adapters.test.ts、tests/contract/modeling/operators-contract.test.ts
  - Out: 不改变六个工具名称、PTC 顶层、原工具 envelope 合法形状或视觉只读行为；不要求模型解析两套冲突 ok／error；不在本任务删除旧动作
  - Verify: node node_modules/vitest/vitest.mjs run tests/unit/js/modeling/operators-adapters.test.ts tests/contract/modeling/operators-contract.test.ts 退出 0：新建模动作经适配有统一字段、域数据与目标／证据引用；旧动作适配前后既有合法调用结果与错误码回归不变；模型可见参数含 schema 所需输入，不二次字符串化损坏对象
- [x] 4.3 建立 Python modeling 域、静态边界与兼容装包启动
  - Scope: blender/python/dsh_blender_runtime/modeling/**、contracts/source/python.json、blender/python/dsh_blender_runtime/generated/registry.py（仅集成 owner 运行生成器更新）、pyproject.toml（含该文件的 import-linter 声明）、tests/unit/python/test_modeling_boundary.py、tests/contract/modeling/python-boundary.test.ts
  - Out: 不把实验 gn.py 或临时 e2*.py 复制成正式实现；不放宽既有导入契约或 per-file waiver；不只做目录搬迁而改旧行为
  - Verify: npm run check:python-imports 与 npm run check:python-static 退出 0；node node_modules/vitest/vitest.mjs run tests/contract/modeling/python-boundary.test.ts 退出 0；新域在真实 Blender addon 导入可用，纯资源规则无需 bpy 可单测，其它域到 modeling 的依赖方向已显式声明；ESLint Host 元素登记已在 2.0 建立，本任务不再改 eslint.config.mjs
- [x] 4.4 实现资源稳定身份、重绑、副本与删除墓碑
  - Scope: blender/python/dsh_blender_runtime/modeling/resources.py、tests/unit/python/test_modeling_resources.py、tests/integration/blender/modeling/resource_identity.py
  - Out: 不用名称或指针作身份、不把 UID 混进几何摘要、不让普通 mesh.copy() 复制出两个同身份可见资源；不实现自动普通 undo
  - Verify: npm run test:python -- tests/unit/python/test_modeling_resources.py 退出 0；node scripts/modeling-bpy-fixture.mjs tests/integration/blender/modeling/resource_identity.py 退出 0：真实 Blender 中 UID 跨改名、保存、重开稳定而指针可变；数据副本获新 UID 或内部检查点显式重绑；删除后旧引用明确失效、后来同名新对象不误绑；仅说明元数据改变不误报几何身份改变
- [x] 4.5 实现资源修订、观察依赖与共享数据失效传播
  - Scope: blender/python/dsh_blender_runtime/modeling/revisions.py、blender/python/dsh_blender_runtime/modeling/dependencies.py、tests/unit/python/test_modeling_revisions.py、tests/integration/blender/modeling/revision_dependencies.py
  - Out: 不只按对象名失效、不把缓存命中当已提交修订、不在无关元数据变化时无谓升级几何；尚未实现评估器与正式锁但依赖接口须能承接
  - Verify: npm run test:python -- tests/unit/python/test_modeling_revisions.py 退出 0；node scripts/modeling-bpy-fixture.mjs tests/integration/blender/modeling/revision_dependencies.py 退出 0：新增／调参 live Bevel 推进修订并使旧观察 stale；两对象共享 mesh 时改其数据两者旧观察均失效；无关对象不误失效；依赖含被引用资源和节点图引用，删除或修订变化可查询
- [x] 4.6 实现基础与完整求值观察、规范摘要和覆盖标记
  - Scope: blender/python/dsh_blender_runtime/modeling/observe.py、blender/python/dsh_blender_runtime/modeling/geometry_stats.py、tests/unit/python/test_modeling_observe.py、tests/integration/blender/modeling/observe_evaluated.py
  - Out: 不用 ob.data 代替 evaluated、不把空基础笼当无输出、不把顶点数相同当几何相等；复杂拓扑审计留到评估域，本任务只提供准确通用统计与原始几何取数接口
  - Verify: npm run test:python -- tests/unit/python/test_modeling_observe.py 退出 0；node scripts/modeling-bpy-fixture.mjs tests/integration/blender/modeling/observe_evaluated.py 退出 0：对带 live Bevel、被禁用修改器、空基础网格等对象，base 与 evaluated 的顶点／边／面／三角面／边界／对象数与 bounds 和 Blender 实际一致；摘要随位置或拓扑变、仅改名不变；观察带资源与依赖修订、求值口径及覆盖，重复读不推进修订
- [x] 4.7 实现最小 ModifierStack 语义编辑：live Bevel 全生命周期
  - Scope: blender/python/dsh_blender_runtime/modeling/modifier_stack.py、blender/python/dsh_blender_runtime/modeling/intents.py、tests/unit/python/test_modeling_modifier_stack.py、tests/integration/blender/modeling/live_bevel_stack.py
  - Out: 不提前 apply、不以临时 modifier 完成立即倒角冒充保留、不暴露任意 RNA 属性透传；暂不支持的类型与组合须显式未支持而非静默降级
  - Verify: npm run test:python -- tests/unit/python/test_modeling_modifier_stack.py 退出 0；node scripts/modeling-bpy-fixture.mjs tests/integration/blender/modeling/live_bevel_stack.py 退出 0：从真实基体添加保留 live 的 Bevel，改 width／segments／角度等声明参数后基础面数不变、evaluated 几何与摘要按预期变化；禁用／重启用、调顺序、移除与显式 bake 各有正确回执和修订；bake 后按契约基础数据为结果，无隐藏删除其它 modifier
- [x] 4.8 为带对象引用的修改器建立依赖与保留输入的显式语义
  - Scope: blender/python/dsh_blender_runtime/modeling/modifier_stack.py、blender/python/dsh_blender_runtime/modeling/intents.py、tests/integration/blender/modeling/boolean_live_dependencies.py、tests/unit/python/test_modeling_boolean_intent.py
  - Out: 不保留旧 Boolean 默认删除 cutter 的副作用、不把 consumer 当可暗删、不伪造实时并发；完整锁与恢复留第 7 组，本任务先保证意图声明与默认安全
  - Verify: npm run test:python -- tests/unit/python/test_modeling_boolean_intent.py 退出 0；node scripts/modeling-bpy-fixture.mjs tests/integration/blender/modeling/boolean_live_dependencies.py 退出 0：对象 B 作 cutter 的 live Boolean 保留 A 基础 data 与 cutter 对象，evaluated 正确；移动 B 推进 A 的依赖观察失效；显式固化 A 后其已固化证据不随 B 再动而变；只有声明消费且满足权限的意图才可删除 cutter，缺声明拒绝且无半删除
- [x] 4.9 为 blender_py 等直接脚本路径建立外部变更栅栏
  - Scope: blender/python/dsh_blender_runtime/modeling/revisions.py、blender/python/dsh_blender_runtime/modeling/observe.py、src/tools/py/**、tests/integration/blender/modeling/external_py_fence.py、tests/integration/js/modeling/py-fence.test.ts
  - Out: 不尝试给任意 bpy 脚本自动事务或逐个插桩、不因合法 py 补充自动判模型失败；不在未证明时让旧缓存继续新鲜
  - Verify: node node_modules/vitest/vitest.mjs run tests/integration/js/modeling/py-fence.test.ts 与 node scripts/modeling-bpy-fixture.mjs tests/integration/blender/modeling/external_py_fence.py 退出 0：经 blender_py 直接改内核管理对象或依赖后，旧求值观察不能再当当前证据，下次读按指纹／依赖重验证或安全重算；只读 py 不误报几何改变；py 仍 exclusive，写入摘要只记绕路事实不改写脚本结果
- [x] 4.10 将首批内核动作经 blender_op 暴露并统一生成目录、策略和模型可见回执
  - Scope: contracts/source/**（经集成 owner）、blender/python/dsh_blender_runtime/generated/registry.py、shared/protocol/**、runtime/catalog/data.generated.ts、runtime/core/dispatcher/routes.generated.ts、contracts/derived/**、src/tools/op/schema.ts、src/modeling/operators/descriptors.ts、tests/contract/modeling/first-ops-surface.test.ts、tests/integration/js/modeling/kernel-ptc-smoke.test.ts（生成物只由集成 owner 运行 4.0 生成器）
  - Out: 不新增工具、不手改-generated、不保留实验原型名称为兼容别名；不移除任何旧 op；不宣称该最小集已覆盖制作任务全流程
  - Verify: node scripts/gen.mjs --check 与 npm run test:contract 退出 0；新测试对拍模型可见 action／op 列表、参数 schema、读策略与 runtime registry 无漂移，六工具计数仍为契约值；真实 Blender 会话经 PTC 同一 run_code 内创建基体→保 live Bevel→调参→观察完整求值→显式固化，回执字段与修订／证据引用完整；记录模型可见回执样例与大小基线
- [x] 4.11 编写内核调用说明与已知边界
  - Scope: docs/modeling/kernel-guide.md
  - Out: 不把内部 Python 类名包装成模型必知 API，不抄规格全文，不宣称未实现 GN／评估已可用
  - Verify: 文档中的最小示例可在真实 Blender 经 blender_op 运行并按说明得到 live 再 bake 结果；列出 base／evaluated、identity、persistence、失败状态、py 栅栏与未覆盖类型，文档链接检查通过且与 4.1–4.10 回执样例一致

## 5. Geometry Nodes 正式路线（P 线；消费冻结资源与回执契约）

> 依赖：5.1 纯模型可早期开始；5.2 只依赖运行时环境；5.3 起消费 4.4–4.6 的引用、修订与观察；5.10 消费 4.1–4.2 与 4.10 的注册回执壳。破坏性节点图操作接入前仍需 7.1–7.4 对共享图与范围恢复的防护。

- [x] 5.1 实现 GN 图结构、稳定节点／socket 句柄与纯验证规则
  - Scope: blender/python/dsh_blender_runtime/modeling/gn/model.py、blender/python/dsh_blender_runtime/modeling/gn/validation.py、tests/unit/python/test_modeling_gn_model.py
  - Out: 不依赖持久 bpy 对象做纯逻辑、不用可改显示名作唯一键、不接受原型字符串命令协议为最终形状；暂不连接真实场景
  - Verify: npm run test:python -- tests/unit/python/test_modeling_gn_model.py 退出 0：图、节点、socket 标识、接口项与实例控制的规范模型可增删改并生成稳定句柄，重命名不更改句柄、重绑后旧名不误解析；类型、非有限数、范围与业务前置（正整数行列、枚举等）纯规则失败给输入名与合法域，拒绝不产生部分变更
- [x] 5.2 以真实 Blender 运行时验证节点目录、说明与语义搜索
  - Scope: blender/python/dsh_blender_runtime/modeling/gn/catalog.py、tests/unit/python/test_modeling_gn_catalog_rules.py、tests/integration/blender/modeling/gn_catalog.py
  - Out: 不硬编码固定 251 为永久数量、不把不可创建类或图标枚举当可用语义、不编造缺失描述、不加载外部百科到运行时；不假设原型搜索排名是最终产品成功率
  - Verify: npm run test:python -- tests/unit/python/test_modeling_gn_catalog_rules.py 退出 0；node scripts/modeling-bpy-fixture.mjs tests/integration/blender/modeling/gn_catalog.py 退出 0：真实 Blender 4.2 临时树逐项验证、清理临时树后原场景无泄漏；所有返回节点均实际可创建，GeometryNode／FunctionNode／可用着色数学节点按规则纳入，无效候选不出现；报告当前版本候选总数／可创建数／缺描述数；label／description／keywords 命中 Surface、Math 乘除正弦等语义且标明 validated 与 truncation，空结果不报错；缓存随版本标识变化失效
- [x] 5.3 实现私有节点图创建、挂接、查询、显式共享与保存重开
  - Scope: blender/python/dsh_blender_runtime/modeling/gn/graph.py、blender/python/dsh_blender_runtime/modeling/gn/intents.py、tests/integration/blender/modeling/gn_graph_ownership.py
  - Out: 不隐式共享已有图、不把两对象同名图混同、不把图当纯对象属性而丢掉保存后的 live 关联；暂不做模板库
  - Verify: node scripts/modeling-bpy-fixture.mjs tests/integration/blender/modeling/gn_graph_ownership.py 退出 0：真实 Blender 为对象 A、B 默认得到不同图，给 A 增节点不影响 B；显式共享同一树时结构编辑影响两者且各 modifier 输入可不同；A 改实例输入不影响 B；保存重开基础 mesh 可空但 NODES 仍 live、图／接口／实例控制与求值等价；直接通过其它入口强行改共享图须经意图检查或使相关观察失效
- [x] 5.4 实现节点与属性增量编辑和重复参数 socket 的无歧义寻址
  - Scope: blender/python/dsh_blender_runtime/modeling/gn/edit_nodes.py、tests/integration/blender/modeling/gn_node_edit.py、tests/unit/python/test_modeling_gn_socket_rules.py
  - Out: 不改未声明域／类型、不因类名相同猜 socket、不调用整图重写破坏未触及节点／连接；不继承原型 API 形状
  - Verify: npm run test:python -- tests/unit/python/test_modeling_gn_socket_rules.py 退出 0；node scripts/modeling-bpy-fixture.mjs tests/integration/blender/modeling/gn_node_edit.py 退出 0：在真实 GN 加 Grid／InstanceOnPoints／Math 等节点，用稳定句柄查询全部 input／output 标识；Math 两个同名 Value 输入可分别接不同来源并求值符合运算；设未连接内置属性有效，删节点／改操作后旧句柄按规则失效且无悬挂；错误类型或不存在句柄拒绝无部分写入
- [x] 5.5 实现连线、断线、移除与输出约束及拓扑合法性错误
  - Scope: blender/python/dsh_blender_runtime/modeling/gn/edit_links.py、tests/integration/blender/modeling/gn_links.py
  - Out: 不允许替换输出节点、不默默覆盖已占用 multi-input 或制造非法环、不返回成功让后续求值崩；不把未实现连接规则猜成通用
  - Verify: node scripts/modeling-bpy-fixture.mjs tests/integration/blender/modeling/gn_links.py 退出 0：合法连一组生成图并输出；对不兼容类型、未知 socket、非法覆盖／环、移除必要输出节点返回结构化错误且图结构摘要不变；断线后原连接消失并使旧读数失效，再接回可正常求值
- [x] 5.6 实现接口曝光、默认值播种、逐实例控制与类型范围元数据
  - Scope: blender/python/dsh_blender_runtime/modeling/gn/interface.py、tests/integration/blender/modeling/gn_controls.py
  - Out: 不让新建 IDProperty 未设值成为零半径／空结果、不把改接口默认当改已连接节点常量、不把接口项显示名当持久键；范围业务规则复用 5.1 纯逻辑
  - Verify: node scripts/modeling-bpy-fixture.mjs tests/integration/blender/modeling/gn_controls.py 退出 0：在已有实例 modifier 上曝光 Float／Int／Vector 等支持控制，现存实例得到明确初始值并立即正确求值；A、B 共图时分别设不同值互不影响而结构改两者变，恢复初值结果回归；接口类型范围可查询；删除／重命名接口或修改相关链接后旧控制标识失效或正确重绑，无 silent 写入错误 socket
- [x] 5.7 实现全类型约束校验、非法 writes 不污染状态与无静默空结果
  - Scope: blender/python/dsh_blender_runtime/modeling/gn/edit_controls.py、blender/python/dsh_blender_runtime/modeling/gn/validation.py、tests/integration/blender/modeling/gn_invalid_inputs.py、tests/unit/python/test_modeling_gn_constraints.py
  - Out: 不只依赖 RNA 类型放行负数／NaN、不允许失败后已改一半、不以默认值或强制 clamp 偷偷改用户值；不把合法零振幅等值一概拒绝
  - Verify: npm run test:python -- tests/unit/python/test_modeling_gn_constraints.py 和 node scripts/modeling-bpy-fixture.mjs tests/integration/blender/modeling/gn_invalid_inputs.py 退出 0：类型错、非有限数、负行列、枚举越界、缺依赖均给字段化错误，失败前后图指纹、修订与求值不变；合法边界包括正的最小网格与显式允许的零振幅通过；Columns=-3 类输入不再返回 ok:true 空几何
- [x] 5.8 保证图、属性和实例输入变化后的失效、求值刷新与数值验真
  - Scope: blender/python/dsh_blender_runtime/modeling/gn/evaluate.py、blender/python/dsh_blender_runtime/modeling/gn/edit_nodes.py、tests/integration/blender/modeling/gn_invalidation_math.py
  - Out: 不返回写入成功却读旧缓存、不把边界或顶点数正确当图案审美正确、不要求调用者手动执行未公开刷新；不以性能为由跳过正确失效
  - Verify: node scripts/modeling-bpy-fixture.mjs tests/integration/blender/modeling/gn_invalidation_math.py 退出 0：真实重建 RippleStudy 的 z=A*sin(F*(x+y)) 可编辑图，分别改未连接的 Ico 属性、已曝光实例值、图连接与上游依赖后下一观察都是真实新值且旧观察失效；独立遍历 evaluated 顶点按公式核对最大绝对误差为 float32 量级（不高于 1e-5 的声明阈值），改振幅至零 z 边界归零再恢复回归；列行与跨度改变统计和 bounds 对应，刷新中间无租户可见半写入
- [x] 5.9 实现 GN evaluated 统计、实例覆盖、边界与显式不支持降级
  - Scope: blender/python/dsh_blender_runtime/modeling/gn/report.py、blender/python/dsh_blender_runtime/modeling/geometry_stats.py、tests/integration/blender/modeling/gn_eval_coverage.py、tests/unit/python/test_modeling_gn_report.py
  - Out: 不把基础网格零顶点报无输出、不把未 realize 实例漏计或重复计为已实现顶点、不对曲线／体积／点云返回貌似完整的零、不把覆盖不足报 pass
  - Verify: npm run test:python -- tests/unit/python/test_modeling_gn_report.py 退出 0；node scripts/modeling-bpy-fixture.mjs tests/integration/blender/modeling/gn_eval_coverage.py 退出 0：Grid→MeshToPoints→InstanceOnPoints(Ico/柱) 未 Realize 时报告正确实例数量／来源与 bounds，Realize 后顶点面统计与遍历一致且区分前后口径；含空 Geometry 输入正常 0；构造曲线、体积、点云等输出时逐域标明 supported／unsupported／degraded，不以不完整数字判全面通过；仅计数与边界供评估不替代视觉
- [x] 5.10 实现 GN 模型可见增量动作、接口错误与统一回执，并通过真实 blender_op 调用
  - Scope: contracts/source/**（经集成 owner）、blender/python/dsh_blender_runtime/modeling/gn/actions.py、blender/python/dsh_blender_runtime/modeling/gn/__init__.py、shared/protocol/**、src/modeling/operators/descriptors.ts、tests/contract/modeling/gn-surface.test.ts、tests/integration/js/modeling/gn-ptc.test.ts、runtime/catalog/data.generated.ts、runtime/core/dispatcher/routes.generated.ts、contracts/derived/**（以上生成物仅集成 owner 运行 4.0 生成器，限本任务声明变化）、blender/python/dsh_blender_runtime/modeling/gn/**、blender/python/dsh_blender_runtime/modeling/actions/dispatch.py、blender/python/dsh_blender_runtime/modeling/intents.py、blender/python/dsh_blender_runtime/modeling/writesets.py、blender/python/dsh_blender_runtime/generated/registry.py、src/modeling/operators/graph-readiness.ts、src/modeling/operators/graph-projection.ts、tests/contract/modeling/**、tests/unit/python/test_modeling_gn_actions.py、tests/unit/python/test_modeling_kernel_dispatch.py、tests/unit/python/test_modeling_boundary.py、tests/integration/blender/modeling/gn_actions.py、tests/integration/blender/modeling/gn_guard.py、tests/integration/js/modeling/gn-kernel-transport.test.ts、tests/integration/js/modeling/activation.test.ts、tests/fixtures/public-contract.json、tests/fixtures/modeling/contract-generation.json（限正式 GN 编辑、接线与真实声明对照，生成物仍由集成 owner 运行原生成器，历史证据不变）、src/modeling/operators/receipt.ts、src/modeling/operators/adapters.ts、src/modeling/operators/graph-rejection.ts（仅 GN 已授权、未写入的输入约束拒绝，回传经核验的当前目标、求值观察及修正线索。权限、会话、身份或修订拒绝不返回目标数据）
  - Out: 不保留实验函数名或 16 个计数为正式承诺、不把每个底层原型都机械做成 op；不手改生成物，不在本任务添加模板按钮；不新增模型工具
  - Verify: node scripts/gen.mjs --check、npm run test:contract 与新测试退出 0，生成的 action／op／schema／routes 对拍真实 Python 声明无缺失；真实 Blender 会话同一 PTC run_code 经 blender_op 完成目录查→建私有图→加节点设属性连线→曝光控制→给两对象设值→读回统一样本；错误 input_is_linked、非法范围等走稳定错误码且统一回执含目标修订／evaluated证据引用，模型可见样例仅必要字段
  - Evidence: `98b507e2` 生成检查 23 文件一致，完整 JS 契约 659 项、Python 契约 5 项通过。官方 Web 与 DesktopHostProcess 分别在同一个 PTC 程序中经 `blender_op` 做 51 次 GN 调用，含单实例设值、共享断线重连和删节点。已连输入和范围错误均提供当前树修订 12 及求值证据，权限与过期标识拒绝不附带目标。双端业务回执和权限隔离分别记录于 9.12，外围拒绝使总命令非零，未计作界面或独立推理成绩。
- [ ] 5.11 增加 GN 黄金任务与知识文档验收，确认可编辑而非只跟脚本
  - Scope: tests/integration/blender/modeling/gn_golden_tasks.py、skills/blender-modeling/references/recipes/procedural-gn-iteration.md、docs/modeling/gn-guide.md
  - Out: 不把同设计者自测写成功率或独立 Flash 验证；不复制全节点百科进 Skill，不把模板当唯一路线；知识内容只开发者明确授权后勾选，代码测试可与内容验收分别记证
  - Verify: node scripts/modeling-bpy-fixture.mjs tests/integration/blender/modeling/gn_golden_tasks.py 退出 0：真实从空图分别搭出规则点阵实例与场驱动位移，再从普通增量动作修改一个结构和一个参数得到不同新几何且保存重开可复现；文档命令与示例实际可走通。方法／SOP 内容经开发者明确验收记录授权，node scripts/check-modeling-knowledge.mjs 退出 0

## 6. 程序化评估、预算、例外与反馈证据（P 线提取／规则，H 线账本／门集成）

> 依赖：6.1、6.7、6.8 可较早开展；6.2–6.6 消费 4.6 求值观察，6.9 消费账本 3.4–3.5，6.10 消费 3.8。最终预算与着色数值校准在 9.7，不以本组占位值结束；6.4 的高风险门以 6.0 已批准分类为前提，先有策略再写门；其 DecisionGrant 验证器与1.5共享 fixture可先单测，但真实 Host 签发→受保护注入→Python 消费的端到端证据依赖3.14完成。

- [x] 6.0 批准并冻结 v1 高风险缺陷分类、判定证据与规则归属
  - Scope: skills/blender-modeling/references/rules/high-risk-v1.md、tests/fixtures/modeling/high-risk-v1.json、tests/unit/python/test_modeling_high_risk_policy.py、docs/modeling/high-risk-policy.md
  - Out: 不写通用审美分数、不给未测量预算／着色阈值填数、不把普通极点／四边面比例或合理开放边界自动列为高风险、不把自主判断交给编码 Agent 拍板；未获开发者内容批准不得勾选，不在此写 gate 代码（6.4）
  - Verify: npm run test:python -- tests/unit/python/test_modeling_high_risk_policy.py 退出 0：fixture schema 与规则版本完整，每个高风险类别有稳定 id、可观察判定／定位证据、适用范围（如是否承诺水密、可打印或仅外观）、反例和依据；一般风格事实、未知／覆盖不足分别有明确处置，未知不得被当作可豁免低风险。文档写明规则由版本化交付策略与领域负责人维护、改类必须评审并更新测试；技能参考正文与策略经开发者明确内容验收并记录授权后，才可标本任务完成

- [x] 6.1 定义 Observation、Coverage、Verdict、规则版本与证据引用纯类型
  - Scope: blender/python/dsh_blender_runtime/modeling/evaluation/types.py、verdict.py、coverage.py、tests/unit/python/test_modeling_evaluation_rules.py
  - Out: 不用一个布尔混合事实／覆盖／判定、不让 degraded 当 pass、不在缺规则或覆盖时默许通过；不实现 bpy 提取器
  - Verify: npm run test:python -- tests/unit/python/test_modeling_evaluation_rules.py 退出 0：规则包与提取器版本参与判定；观察事实不变可由不同规则解释；缺必需覆盖输出 degraded 并列出缺口，明确反例 fail，全满足才 pass；finding 与原 verdict 不被例外覆盖
- [x] 6.2 实现基于 evaluated 产物的核心拓扑提取与定位
  - Scope: blender/python/dsh_blender_runtime/modeling/evaluation/topology.py、tests/integration/blender/modeling/eval_topology_core.py、tests/unit/python/test_modeling_topology_rules.py
  - Out: 不读未求值基础笼作最终结论、不因单一边界边自动判坏、不把所有计数相同当拓扑相同；自交／法线算法未覆盖部分明确标记
  - Verify: npm run test:python -- tests/unit/python/test_modeling_topology_rules.py 退出 0；node scripts/modeling-bpy-fixture.mjs tests/integration/blender/modeling/eval_topology_core.py 退出 0：真实对象含 live Bevel／GN 的最终面类型计数、边界边、非流形、退化、松散元素可定位到面／边／坐标区域，与独立遍历一致；合成闭合正常盒、开放布片、退化边、翻转壳各给出预期事实与覆盖；仅改名不重算不失效几何证据
- [x] 6.3 补充极点、二面角极值／边流与细分支撑等结构风险事实并保持语境化
  - Scope: blender/python/dsh_blender_runtime/modeling/evaluation/topology_advanced.py、tests/integration/blender/modeling/eval_topology_advanced.py、tests/unit/python/test_modeling_topology_advanced.py
  - Out: 不把四边面比例或极点数量作为全局合格线、不在未校准前自动审美判坏、不虚构环线连续性算法；只交付经验证且有 locator 的客观指标
  - Verify: npm run test:python -- tests/unit/python/test_modeling_topology_advanced.py 退出 0；node scripts/modeling-bpy-fixture.mjs tests/integration/blender/modeling/eval_topology_advanced.py 退出 0：构造四边网格、球／圆柱细分、带极点或非平面多边形的夹具，valence、极点位置、锐折／非流形邻域等输出与图结构独立核对；标记风险事实与不确定覆盖时程序不自动给美观或总体 fail，由规则包／Skill 解释
- [x] 6.4 实现“已声明、待确认”例外叠加层、指纹失效与高风险门，并仅验证消费可信 DecisionGrant
  - Scope: blender/python/dsh_blender_runtime/modeling/evaluation/exceptions.py、delivery_policy.py、decision_grants.py、tests/unit/python/test_modeling_exceptions.py、tests/integration/blender/modeling/eval_exception_invalidation.py、blender/python/dsh_blender_runtime/modeling/actions/dispatch.py、blender/python/dsh_blender_runtime/modeling/evaluation/assess.py、blender/python/dsh_blender_runtime/modeling/evaluation/assessment_evidence.py、blender/python/dsh_blender_runtime/modeling/evaluation/decision_context.py、blender/python/dsh_blender_runtime/modeling/evaluation/action.py、tests/integration/blender/modeling/evaluation_action.py、tests/unit/python/test_modeling_kernel_dispatch.py（仅正式评估消费与可信上下文校验，沿用已冻结的决定契约）
  - Out: 不修改原始 finding／verdict、不让 Agent 自标自动 pass、不把用户明确接受由模型自报伪造、不让改拓扑后旧声明继续有效；不新增审批 UI 框架；Python 不持有签发私钥或任何足以签发的共享秘密、不自行签发或创造用户决定，只验证受信调用上下文中的短期 RS256 令牌并消费；不新增第三方密码库（只持公开验证材料，用标准库 hashlib 与内置模幂验签）；不重写 Host 用户事件采集或密钥生命周期（3.14）
  - Verify: npm run test:python -- tests/unit/python/test_modeling_exceptions.py 退出 0；node scripts/modeling-bpy-fixture.mjs tests/integration/blender/modeling/eval_exception_invalidation.py 退出 0：开放布片声明含位置／理由／影响／阶段后报告仍列 finding 和待确认，不报全面 pass；依据 6.0 已批准 high-risk-v1 分类，非高风险可按策略暂缓中间阻断，高风险无修复／无用户可验证来源接受则阻断；经内核 Boolean／remesh／直接修整后旧指纹失效必须重申；原始 verdict 留历史。decision_grants.py 只接受 3.14 经受保护 sidecar 注入、由 Host RSA 私钥签发且与当前评估请求摘要／用户／会话／任务／finding／几何指纹／规则版本／允许范围／有效期完全匹配的 DecisionGrant；只接受 alg=RS256、已知受信 kid 与对应公开验证材料，用标准库 hashlib 与内置模幂完成 RSASSA-PKCS1-v1_5 编码验签，不加载私钥或对称 secret。直接工具参数、模型文本、自报公钥、alg=none／HMAC、未知 kid、坏签名或坏填充、过期、错 audience／错 finding／串用不同请求均拒绝并留审计；有效授权只在该绑定范围按规则放行且原 finding／风险持续披露。Python 与 3.14 共同消费 1.5 的 human-decision-contract.json 正反 fixture，以相同公开测试向量跨语言验过并互拒全部负例，各自不得私改格式或信任自造布尔值
  - Evidence: `75e30c0e` 上 Python 原命令 12 项和真实 Blender 4.2.23 `eval_exception_invalidation.py` 通过。公开评估函数保持原五参数。隔离来源经受保护 IPC、Gateway 和实际 Blender 的 7 次读取中，匹配决定仅落账一条引用，原始失败与风险保留，错验收版本及后续拒绝均被阻断。该组摘要 SHA-256 为 `31651f08210020847040b5381f7b493a0540b5fff94730c5295bf4965a9e2992`，不含真实人工批准。
- [x] 6.5 实现硬预算与 Agent 计划值分离、单位口径与冲突不可满足处理
  - Scope: blender/python/dsh_blender_runtime/modeling/evaluation/budgets.py、tests/unit/python/test_modeling_budgets.py、tests/integration/blender/modeling/eval_budget_stack.py
  - Out: 不让 Agent 自动放宽用户硬值、不把推荐计划当硬要求、不在无校准时硬编码通用三角面上限、不用基础面数或渲染低面数判别达标；不测未定义耗时口径
  - Verify: npm run test:python -- tests/unit/python/test_modeling_budgets.py 退出 0；node scripts/modeling-bpy-fixture.mjs tests/integration/blender/modeling/eval_budget_stack.py 退出 0：用户 hard 三角面／实例上限对 evaluated 与实例数测量；planned 超值可显式调整并记录来源理由；hard 未满足时输出未满足取舍不报 pass；未知指标／缺性能口径 coverage 缺失并降级，不假精确
- [x] 6.6 提取法线、自定义法线／锐边、平滑扇面与几何面偏离的着色可疑事实
  - Scope: blender/python/dsh_blender_runtime/modeling/evaluation/shading.py、tests/integration/blender/modeling/eval_shading_signals.py、tests/unit/python/test_modeling_shading_rules.py
  - Out: 不宣称 BPY 提供完整 shader glitch 检测、不在阈值未校准时自动判所有高光异常、不修改材质／法线以掩盖诊断、不把单一计数当视觉审美结论
  - Verify: npm run test:python -- tests/unit/python/test_modeling_shading_rules.py 退出 0；node scripts/modeling-bpy-fixture.mjs tests/integration/blender/modeling/eval_shading_signals.py 退出 0：对受控平面／细分支撑边／缺支撑折皱／错误法线或锐边夹具报告 normals domain、自定义法线状态、可疑扇面／偏离位置与覆盖；结构正常低段球轮廓不足与真正着色异常分开，阈值未定输出信号或不确定而非伪精确 grade；保留渲染／图片证据接入口
- [x] 6.7 增强 blender_see 取图回执的证据关联并保留原回传、去重与只读语义
  - Scope: src/tools/see/**、shared/protocol/**（经集成 owner）、tests/unit/js/modeling/see-evidence.test.ts、tests/integration/js/modeling/see-evidence-ptc.test.ts、src/plugin.ts、src/gateway-client/frame.ts、src/modeling/operators/kernel-transport.ts、runtime/http/routes/view.ts、runtime/core/engine-api/view.ts、blender/python/dsh_blender_runtime/render/view/**、blender/python/dsh_blender_runtime/modeling/view_evidence.py、tests/integration/blender/modeling/view_evidence.py、tests/integration/js/modeling/view-bundle-ownership.test.ts（仅同帧可信修订、附件与只读相机路径）、config/py-versions.json（仅集成 owner 用原生成器同步 view 入口版本及指纹）
  - Out: 不新增第七工具、不调用有场景副作用内部 quick_views 代替公开入口、不每次写强制图、不改 DNN、不因有图自动 quality pass；不改变用户视口／相机
  - Verify: node node_modules/vitest/vitest.mjs run tests/unit/js/modeling/see-evidence.test.ts tests/integration/js/modeling/see-evidence-ptc.test.ts 退出 0：可归属目标的视口／相机／custom 图回执带目标引用、提交修订、机位与尺寸和内容哈希，用户任意视口未管理对象时仅无可归属证据而非伪绑定；附件真实回传模型；默认同图去重与 force 覆盖新旧行为回归、camera 观察不改 scene.camera；无图合法编辑不失败，图本身不是 pass
  - Evidence: `75e30c0e` 指定的两份测试共 31 项通过，Blender 工厂夹具通过。`ecd3d7bf` 的正式 Web 和 DesktopHostProcess 在独立工厂窗口各经一次 PTC 执行 7 次取图，原生附件服务各回读 6 份 PNG。未管理和多目标不归属，重复图去重，force 恢复同一摘要，相机和视口状态保留。两端原生逐项核验通过，外围防护另有拒绝记录，外层命令非零。零模型推理，未据此认定图像质量通过。
- [x] 6.8 定义版本化规则包、预算校准协议与未知项降级口径
  - Scope: blender/python/dsh_blender_runtime/modeling/evaluation/rulepacks.py、skills/blender-modeling/references/rules/budget-calibration.md、tests/unit/python/test_modeling_rulepacks.py、tests/fixtures/modeling/evaluation-rules-v1.json、skills/blender-modeling/references/foundation/README.md、tests/integration/js/modeling/guidance-native-host.test.ts（限登记已批准的预算方法，保留全部原有资源和路由断言）
  - Out: 不凭感觉填写未测预算数值、不把单台机器一次测量当普适阈值、不将着色可疑信号直接变自动审美结论；不在此完成需要 9.4–9.6 真实回放与视觉人评数据的最终校准
  - Verify: npm run test:python -- tests/unit/python/test_modeling_rulepacks.py 退出 0：规则包版本、单位、用途档与缺失值可由 fixtures 明确表达，未知字段／过期版本拒绝加载；文档给出用途分类、公开依据采集、样本量、机器条件、误差记录、人工评审与更新流程；v1 fixture 只含已验证确定性规则与显式待校准空位并装载 6.0 批准的 high-risk-v1 分类，评估遇空位回退降级或通用口径而不假精确；技能参考正文须经开发者明确内容验收并记录授权后才可标本任务完成
  - Evidence: 开发者于 2026-12-30 通过 `ask_9f5cd778a29732797f845f94` 认可预算校准方法并准许原稿入包。正文 SHA-256 为 `1bdb5197d68880ae1f2b3ae4a78381bc578879b42c8acde1938d93e62fc66177`，保留 `draft` 标记。`4345a75d` 上 16 项规则包检查和目录检查通过。五个未校准槽位仍为空，正式校准由 9.7 验收。
- [x] 6.9 将评估观察与判定登记为账本证据并驱动版本新鲜度
  - Scope: src/modeling/tasks/evaluation-evidence.ts、blender/python/dsh_blender_runtime/modeling/evaluation/evidence.py、tests/unit/js/modeling/evaluation-ledger-bridge.test.ts、tests/integration/blender/modeling/eval_ledger_flow.py
  - Out: 不把未带规则版本／修订的裸数字当全证据、不让账本自己重算几何几何领域、不绕受信角色写 done；不把单纯模型自评当 program verdict
  - Verify: node node_modules/vitest/vitest.mjs run tests/unit/js/modeling/evaluation-ledger-bridge.test.ts 退出 0；node scripts/modeling-bpy-fixture.mjs tests/integration/blender/modeling/eval_ledger_flow.py 退出 0：Evaluation 成功输出的观察／覆盖／verdict／例外绑定转换后可登记到账本，展示规则与资源修订；修订改变或规则包更新后证据过期，未重验不能供 main 完成；模型自称通过不产生同效证据
- [x] 6.10 接入交付门并验证降级／未接受例外／过期证据不会显示干净通过
  - Scope: src/modeling/tasks/delivery-gate.ts、src/modeling/tasks/projection.ts、tests/unit/js/modeling/delivery-gate.test.ts、docs/modeling/evaluation-guide.md
  - Out: 不放宽既有 gate_deliver 安全门、不发明 pass_with_risk 绕过三态、不把普通视觉图当全项检查；不交付 DNN 内部分级模型
  - Verify: node node_modules/vitest/vitest.mjs run tests/unit/js/modeling/delivery-gate.test.ts 退出 0：完成前汇总当前有效规则，stale／incomplete／degraded／未接受高风险例外均不能报全面 pass 或顺利进交付，原始 finding 和人工接受来源可追溯；软规范无图但其它证据充分不误拦；文档与 task 契约及示例输出一致

## 7. 多 Agent 写意图、资源协调、检查点与恢复（内核安全强化；在开放破坏性动作前完成）

> 依赖：7.1–7.2 消费 4.4–4.8；7.4–7.5 消费失败状态与账本 3.4–3.5；7.3 以 4.10 已可调用的最小动作和第 1 组探针为基础，真实联合必须通过后才把带破坏性范围的操作扩到更多迁移波次。

- [x] 7.1 从真实意图和依赖推导读集、写集、消费／删除集与不可避免的独占范围
  - Scope: blender/python/dsh_blender_runtime/modeling/writesets.py、coordination.py、intents.py、tests/unit/python/test_modeling_writesets.py、tests/integration/blender/modeling/writeplan_intents.py
  - Out: 不信任模型传入的 scope 字符串作唯一依据、不只事后 diff、不在影响无法界定时猜测执行；不替代 Gateway 已有权限，只提供内核所需真实计划
  - Verify: npm run test:python -- tests/unit/python/test_modeling_writesets.py 退出 0；node scripts/modeling-bpy-fixture.mjs tests/integration/blender/modeling/writeplan_intents.py 退出 0：对单对象 live Bevel、读 cutter 的 Boolean、共享 mesh 改数据、共享图结构改、全局 active／selection 或 render 设置分别得准确 Reads／Writes／Consumes／Deletes／scope；删 cutter 意图须显式进入 consumes；无法界定的自定义意图标 exclusive；后续权限决策只消费已验证计划
- [x] 7.2 在内核落实资源级协调并继续保持 Gateway 实时授权／租约优先
  - Scope: blender/python/dsh_blender_runtime/modeling/coordination.py、src/modeling/operators/invoker.ts、runtime/core/sessions/**（仅必要接缝）、tests/unit/js/modeling/resource-coordination.test.ts、tests/integration/blender/modeling/coordination_serialized.py
  - Out: 不并行运行 bpy 写线程、不让内核锁复活过期 grant、不绕过人工暂停或跨会话隔离、不在模型思考期间长持锁；不重写已有 Gateway grant 体系
  - Verify: node node_modules/vitest/vitest.mjs run tests/unit/js/modeling/resource-coordination.test.ts 与 node scripts/modeling-bpy-fixture.mjs tests/integration/blender/modeling/coordination_serialized.py 退出 0：按真实 WritePlan 与 actor 权限，互不依赖资源顺序提交成功，读别人 cutter 的 live 依赖允许而写／删须授权，共享图结构写要求覆盖受影响引用；冲突在调用边界等待或结构化拒绝，无 half-write；真实调用前先经既有会话认证，撤权／暂停立即拒写，既有 Gateway 多 Agent 集成回归全过
- [x] 7.3 在 DSH Web 与 DSH Desktop 分别用正式实现复验真实多 Agent → Gateway → 同一真实 Blender 的联合路径
  - Scope: tests/integration/js/modeling/real-multiagent-product.test.ts、scripts/modeling-probes/multi-agent-product.mjs、docs/modeling/multiagent-guide.md、temp/modeling-probes/**
  - Out: 不以 fake ws addon 或单纯 bpy 逻辑模拟充当联合通过；不改 DSH 宿主内部；不能以环境缺失记通过，若某端阻塞须保留复现步骤及待验证状态，不以 Web 结果宣称 DSH Desktop 已验
  - Verify: 分别在目标 DSH Web 与真实 DSH Desktop 安装同一打包插件运行脚本，两端各用真实身份上下文驱动 main 与授权 sub 对同一 live 场景操作：sub 合法移动 cutter 后 main 旧观察失新并刷新；main 固化后冻结；越权删共享或他人资源被拒且原对象仍存在；每端日志包含真实工具调用、资源修订、拒绝审计与恢复结果，命令或批准的真实运行记录两端分别退出 0 并写入指南
- [x] 7.4 实现任务／actor 范围检查点、补偿、身份重绑与提交后校验
  - Scope: blender/python/dsh_blender_runtime/modeling/recovery.py、checkpoint.py、tests/unit/python/test_modeling_checkpoint_identity.py、tests/integration/blender/modeling/scoped_compensation.py
  - Out: 不把整场景文件快照作为每次写成本、不复制出碰撞 UID 的资源、不覆盖其他 actor 检查点后已提交成果、不承诺不可声明资源的自动 undo
  - Verify: npm run test:python -- tests/unit/python/test_modeling_checkpoint_identity.py 退出 0；node scripts/modeling-bpy-fixture.mjs tests/integration/blender/modeling/scoped_compensation.py 退出 0：真实 A 的破坏性意图烤成高面后注入失败并补偿，A 基础数据、UID、modifier、摘要与修订回到已提交前状态；期间 B 对自己或依赖外资源的合法提交保留原 UID／修订／证据；若检测到 A 要恢复的资源已被合法推进则拒绝盲覆盖并报 needs_recovery；补偿后可正常再次编辑与观察
- [x] 7.5 实现可持久恢复状态、失败不发布修订与证据失效联动
  - Scope: blender/python/dsh_blender_runtime/modeling/recovery.py、revisions.py、observe.py、src/modeling/tasks/freshness.ts、tests/integration/blender/modeling/failure_taint.py、tests/integration/js/modeling/recovery-ledger.test.ts、src/modeling/tasks/evaluation-runtime.ts、src/modeling/tasks/evaluation-provider-resolver.ts、src/modeling/tasks/evaluation-refresh.ts、src/modeling/tasks/invoker-bridge.ts、src/modeling/tasks/rollup.ts、src/modeling/tasks/service.ts、src/modeling/tasks/reducer.ts、src/modeling/tasks/types.ts、src/modeling/tasks/schema.ts、src/modeling/tasks/recovery-provider.ts、src/modeling/operators/kernel-transport.ts、src/modeling/operators/receipt-recovery.ts、blender/python/dsh_blender_runtime/modeling/actions/dispatch.py、blender/python/dsh_blender_runtime/modeling/evaluation/assess.py、tests/integration/js/modeling/evidence-reopen-e2e.test.ts（仅内核真实恢复状态到权威账本的失效和恢复联动）
  - Out: 不发生异常仍 ok:true、不让失败尝试留下可用新修订、不静默清 taint 或把待恢复当完成；不自动删除用户未保存恢复数据
  - Verify: node scripts/modeling-bpy-fixture.mjs tests/integration/blender/modeling/failure_taint.py 与 node node_modules/vitest/vitest.mjs run tests/integration/js/modeling/recovery-ledger.test.ts 退出 0：真实强制补偿失败或审批核验后资源返回 needs_recovery 及影响范围，旧观察不得作为当前证据，账本节点显示待恢复不以旧 done 完成父卡；保存重开仍能识别未解决状态，显式恢复或重建有效身份／证据后才解除，历史失败与修订不被抹除
  - Evidence: `98b507e2` 上真实 Blender 4.2.23 `failure_taint.py` 与 `recovery-ledger.test.ts` 均退出 0。开启真实回执的 17 组输入，两个独立 Node 进程与 SQLite 的重开、历史、恢复三组共 25 项通过。并发独立故障分别落账，共享网格同一事故合并，未交证查询不能覆盖事故。授权内可读历史，旧证据不复活。手工报告没有相应可信凭据时保持阻断。
- [x] 7.6 对共享数据、GN 图结构、材质与全局状态实施写入防护和对抗用例
  - Scope: blender/python/dsh_blender_runtime/modeling/coordination.py、writesets.py、tests/integration/blender/modeling/shared_write_adversarial.py、tests/unit/python/test_modeling_shared_resource_policy.py
  - Out: 不按对象名不重叠就放行、不把消费性布尔包装成只改 target、不遗漏选择和 active 对象隐式读；不阻止合法的只读引用，不捏造可安全共享范围
  - Verify: npm run test:python -- tests/unit/python/test_modeling_shared_resource_policy.py 退出 0；node scripts/modeling-bpy-fixture.mjs tests/integration/blender/modeling/shared_write_adversarial.py 退出 0：只获 target 写权调用旧式删 cutter 被预检拒绝且 cutter 存在；共用 mesh／材质改影响另一对象需相应权限或 exclusive；共享图结构修改需覆盖所有引用对象，单独改某实例 modifier 值仅写它自己；active／selection 全局变化走独占，错误 scope 字段无用武之地
- [x] 7.7 验证人工接管、暂停、撤销、过期与恢复后不破现有权限边界
  - Scope: tests/integration/js/modeling/session-authority-regression.test.ts、runtime/core/sessions/**（仅必要修复）、blender/python/dsh_blender_runtime/modeling/coordination.py
  - Out: 不为新内核放宽既有 pytest／vitest 权限断言、不接受过期授权重放、不让读操作产生写租约；不改 UI 通用设置
  - Verify: node node_modules/vitest/vitest.mjs run tests/integration/js/modeling/session-authority-regression.test.ts 退出 0：使用现有 fake transport 权限控制面覆盖 main／sub grant、TTL 到期、revoke、人工 pause／resume、manual edit 冲突与 active py；内核协调器在未授予时一律不执行，权限回收后已排队写被重新核对拒绝，B 的合法资源不被 A 回退，相关既有 sessions 测试全过。真实联合证据引用 7.3，不重复以 fake 假称真实
- [ ] 7.8 编写多 Agent 协作、恢复与故障排查指南
  - Scope: docs/modeling/multiagent-guide.md、docs/modeling/kernel-guide.md、skills/blender-modeling/references/methods/live-dependencies-and-recovery.md、skills/blender-modeling/references/foundation/README.md、tests/integration/js/modeling/guidance-native-host.test.ts（限登记已批准的依赖与恢复方法，保留原路由和全部既有资源）
  - Out: 不把物理串行说成同时跑 bpy、不承诺通用任意 undo、不鼓励模型自行扩大 scope 或删除他人资源；知识正文开发者明确验收后才勾选
  - Verify: 文档示例与真实探针 7.3／测试用例引用一致，链接检查通过；说明哪些操作允许只读依赖、何时必须 exclusive、needs_recovery 如何向用户汇报与恢复、py 边界及证据为何过期。知识正文经开发者明确内容验收并记录授权，node scripts/check-modeling-knowledge.mjs 退出 0

## 8. 逐能力替代验收、算子目录整理与旧入口真正下线

> 依赖：8.1 可在 1.7 后立即整理候选，但任何退役波次须等待对应新实现（8.2–8.9）与第 7 组范围恢复通过。8.10 是有意放在已替代能力验收后的切换提交；8.11审计迁移闭环。所有迁移先保持既有可靠输出与明确 breaking 行为分离，不以搬移代替验收。

- [x] 8.1 建立版本化迁移台账、证据列与双人变更管制
  - Scope: docs/modeling/operator-retirement-ledger.md、tests/fixtures/modeling/operator-retirement.json、tests/unit/python/test_modeling_migration_ledger.py
  - Out: 不在此未验先删、不把互补能力标重复、不授予模型自批准延期；不替用户批准任何迁移；不改 DNN change 任何文件
  - Verify: npm run test:python -- tests/unit/python/test_modeling_migration_ledger.py 退出 0：台账逐项引用 1.7 清单，每项旧建模 op 有 owner、类别（等价替代／语义修正／互补保留／待整理）、目标新名、真实语义证据引用、调用者清单、波次、批准状态；只有证据齐全且用户批准项可转 retired；DNN vision_* 不在待退役集合；未知或泛泛“重复”状态被测试拒绝
- [x] 8.2 通过统一语义效果补齐常用可调修改器栈能力并适配模型可见动作
  - Scope: blender/python/dsh_blender_runtime/modeling/modifier_stack.py、modeling/effects/**、src/modeling/operators/descriptors.ts、contracts/source/**（经集成 owner）、tests/unit/python/test_modeling_modifier_effects.py、tests/integration/blender/modeling/modifier_family_live.py、shared/protocol/**、runtime/catalog/data.generated.ts、runtime/core/dispatcher/routes.generated.ts、contracts/derived/**（以上生成物仅集成 owner 运行 4.0 生成器，限本任务声明变化）
  - Out: 不继承配方里自动 apply 的私有 helper 当正式路径、不只支持 Bevel、不把任意未验证 RNA 写成可调承诺；不手改生成物，不删除立即对象镜像／阵列，不改 World join
  - Verify: npm run test:python -- tests/unit/python/test_modeling_modifier_effects.py 退出 0；node scripts/modeling-bpy-fixture.mjs tests/integration/blender/modeling/modifier_family_live.py 退出 0：真实 Blender 正式动作对 Bevel、Subdivision Surface、Solidify、Mirror、Array、Boolean 常用效果完成查询、添加、设参数、调顺序／启停、移除与显式固化并走统一回执；混合多 modifier 与 GN 下游求值统计一致；修改某参数不悄悄 apply 其它 modifier；类型或组合未支持返回清楚错误且不留脏状态，生成合约检查通过
- [x] 8.3 将立即几何原语、堆叠／放样、切割／孔与法线等迁入共享内核并保持既有可靠结果
  - Scope: blender/python/dsh_blender_runtime/geometry/**（仅迁出职责切片）、blender/python/dsh_blender_runtime/modeling/immediate/**（不含 join 行为修正）、src/modeling/operators/descriptors.ts、contracts/source/**（经集成 owner）、tests/integration/blender/modeling/immediate_geometry_family.py、docs/modeling/operator-migration.md、shared/protocol/**、runtime/catalog/data.generated.ts、runtime/core/dispatcher/routes.generated.ts、contracts/derived/**（以上生成物仅集成 owner 运行 4.0 生成器，限本任务声明变化）
  - Out: 不把立即 bake 冒充 live、不删除仍需要的立即几何工具、不改 world-space join 语义（独立 8.4）、不整文件粗暴搬迁改变可靠算法；不手改生成物、不删旧公开名（8.10）
  - Verify: node scripts/modeling-bpy-fixture.mjs tests/integration/blender/modeling/immediate_geometry_family.py 退出 0：原语创建、堆叠／放样、布尔切孔、非 join 法线／锐边等正式立即路径经统一身份／意图／回执，结果对照 1.2 旧可靠输出与坐标保持预期；立即 Bevel 与 live Bevel 并存各归正确持久性；测试不要求旧 join 缺陷继续存在，旧几何 helper 仅在被替代处删除，生成合约检查通过
- [x] 8.4 单独修正 world-space join 的坐标语义并完成显式 breaking 迁移
  - Scope: blender/python/dsh_blender_runtime/modeling/immediate/join.py、blender/python/dsh_blender_runtime/geometry/**（仅旧 join helper 移除）、src/modeling/operators/descriptors.ts、contracts/source/**（经集成 owner）、tests/integration/blender/modeling/join_world_space.py、docs/modeling/operator-migration.md、CHANGELOG.md、shared/protocol/**、runtime/catalog/data.generated.ts、runtime/core/dispatcher/routes.generated.ts、contracts/derived/**（以上生成物仅集成 owner 运行 4.0 生成器，限本任务声明变化）
  - Out: 不把修正混入 8.3 几何搬移、不保留旧错误丢变换实现或 hidden alias 伪装兼容、不手改生成物、不一次退役其它未验旧名
  - Verify: node scripts/modeling-bpy-fixture.mjs tests/integration/blender/modeling/join_world_space.py 退出 0：复现旧例 A 在 x[0,1]、B 数据[0,1]但 object.location.x=3，新正式 join 结果世界范围同时包含[0,1]与[3,4]且顶点数、三角面、材质与预期归属正确；旋转／非均匀缩放对象矩阵回归；CHANGELOG 与迁移文档明确列行为修正、影响调用者与迁移方式，旧错误语义不可经旧名调用
- [x] 8.5 将网格修复与减面等修改算法适配为统一安全建模动作
  - Scope: blender/python/dsh_blender_runtime/modeling/adapters/mesh_fix.py、src/modeling/operators/descriptors.ts、contracts/source/**（经集成 owner）、tests/integration/blender/modeling/mesh_fix_adapters.py、tests/unit/python/test_modeling_mesh_fix_contract.py、shared/protocol/**、runtime/catalog/data.generated.ts、runtime/core/dispatcher/routes.generated.ts、contracts/derived/**（以上生成物仅集成 owner 运行 4.0 生成器，限本任务声明变化）
  - Out: 不重写成熟修复／减面算法、不让适配器泄漏裸 bpy 给模型、不在未取得写权／范围检查点时执行会改拓扑的 decimate／fix、不把减面伪装 live modifier；不手改生成物、不改 sculpt/remesh 或纯曲面（8.6/8.7）
  - Verify: npm run test:python -- tests/unit/python/test_modeling_mesh_fix_contract.py 退出 0；node scripts/modeling-bpy-fixture.mjs tests/integration/blender/modeling/mesh_fix_adapters.py 退出 0：至少 decimate 与所暴露的网格修复动作经统一意图、真实写集与检查点，成功回执列新基础统计／修订，旧拓扑证据过期；不适用输入被拒且无半写；结果对照旧可靠用例，生成合约无漏
- [x] 8.6 将雕刻／重拓扑类高影响算法适配为可恢复建模动作
  - Scope: blender/python/dsh_blender_runtime/modeling/adapters/sculpt.py、src/modeling/operators/descriptors.ts、contracts/source/**（经集成 owner）、tests/integration/blender/modeling/sculpt_adapters.py、tests/unit/python/test_modeling_sculpt_contract.py、shared/protocol/**、runtime/catalog/data.generated.ts、runtime/core/dispatcher/routes.generated.ts、contracts/derived/**（以上生成物仅集成 owner 运行 4.0 生成器，限本任务声明变化）
  - Out: 不重写成熟雕刻／重拓扑核心、不泄漏裸 bpy／临时 modifier 当正式持久性、不在未取得独占写权与检查点时执行 voxel remesh 等破坏性动作、不把 remesh 结果误标保留原拓扑；不手改生成物、不改 mesh_fix／纯曲面
  - Verify: npm run test:python -- tests/unit/python/test_modeling_sculpt_contract.py 退出 0；node scripts/modeling-bpy-fixture.mjs tests/integration/blender/modeling/sculpt_adapters.py 退出 0：真实 voxel remesh／多级等已公开适配路径走前校验、写集、范围检查点与回执；成功后基础统计改变且修订推进，旧拓扑 finding 和例外失效；失败可补偿或标需恢复，不适用对象被拒；生成合约无漏
- [x] 8.7 将纯计算曲面与形状算法适配到纯计算算子通道
  - Scope: blender/python/dsh_blender_runtime/modeling/adapters/surface.py、shape.py、src/modeling/operators/descriptors.ts、contracts/source/**（经集成 owner）、tests/unit/python/test_modeling_pure_adapters.py、shared/protocol/**、runtime/catalog/data.generated.ts、runtime/core/dispatcher/routes.generated.ts、contracts/derived/**（以上生成物仅集成 owner 运行 4.0 生成器，限本任务声明变化）
  - Out: 不重写纯算法公式、不引入 bpy 依赖、不宣称纯计算曲面已可编辑多边形或可 live 调形、不把它们误列为 Blender 写权限操作；不手改生成物、不改 mesh_fix/sculpt
  - Verify: npm run test:python -- tests/unit/python/test_modeling_pure_adapters.py 退出 0：surface／shape 公开适配在无 bpy 环境可导入并输出与旧可靠数值夹具一致的几何数据，算子声明为纯计算不需会话／写租约，统一回执不标假修订；生成合约对拍无漏
- [x] 8.8 清理第一方 recipe／blockout／shapegen 等私有自动 apply 旁路并接入正式动作
  - Scope: blender/python/dsh_blender_runtime/modeling/recipes/**、blender/python/dsh_blender_runtime/workflow/**（仅建模配方适配切片）、blender/python/dsh_blender_runtime/geometry/**（仅旧 helper 移除）、tests/integration/blender/modeling/first_party_recipes.py、tests/unit/python/test_modeling_no_private_bypass.py、blender/python/dsh_blender_runtime/assembly/vehicle/**、blender/python/dsh_blender_runtime/assembly/human.py、blender/python/dsh_blender_runtime/assembly/assembly/**、blender/python/dsh_blender_runtime/geometry/shapegen.py、src/modeling/operators/recipe-transport.ts、src/modeling/operators/recipe-receipt.ts、runtime/core/dispatcher/recipe.ts、tests/integration/js/modeling/recipe-transport.test.ts、tests/integration/blender/modeling/recipe_entry.py（仅新预设可达的建模配方固化、受保护回执与身份，保留旧入口兼容）、config/py-versions.json（仅集成 owner 用原生成器同步 assembly、human、shapegen、vehicle 的版本及指纹）、tests/integration/blender/modeling/recipe_cut_bindings.py、tests/integration/blender/modeling/recipe_transactions.py、tests/integration/blender/modeling/recipe_collections.py、blender/python/dsh_blender_runtime/modeling/checkpoint.py（仅装配补偿时分槽恢复和已有受管修改器保护）
  - Out: 不保留两套建模写栈供新预设调用、不把旧配方内部函数继续当公开替代、不重写动画配方或 DNN；不删除仍无可替代的算法，只让其经适配器暴露
  - Verify: npm run test:python -- tests/unit/python/test_modeling_no_private_bypass.py 退出 0；node scripts/modeling-bpy-fixture.mjs tests/integration/blender/modeling/first_party_recipes.py 退出 0：新预设可达的第一方建模 recipe／blockout／shapegen 等调用不再私自 apply 或绕过回执／身份；应保留 live 的步骤真 live，确需固化的显式声明，旧 helper 在新路径删除；选真实已有配方任务对照组几何结果合理等价或差异有记录，无功能回归
  - Evidence: `98b507e2` 上原防旁路单测 29 项通过，`first_party_recipes.py`、入口、切割绑定、集合和装配事务五个 Blender 4.2.23 夹具通过。实测覆盖既有可调栈和顶点组、越界集合、失败后共享材质及多刀恢复。受保护装配对 1 mm 双倒角复核出至少 0.2518 mm 的穿透，超过原 0.2 mm 阈值即拒绝，无法证明时降级。普通扫描仍有采样边界，未退役任何旧入口。
- [x] 8.9 按能力整理建模算子发现、命名、帮助与过时攻略，减少重复入口
  - Scope: contracts/source/catalog.json、contracts/source/**（模型 op 族分类与文案，经集成 owner）、blender/python/dsh_blender_runtime/modeling/actions/**、skills/blender-modeling/references/**、tests/contract/modeling/catalog-usability.test.ts、tests/integration/blender/modeling/catalog_help_smoke.py、tests/fixtures/modeling/knowledge-router.json、scripts/check-modeling-knowledge.mjs（仅补齐经阅读地图发现的两篇已授权分册，保留所有直属路由与原契约）、shared/protocol/**、runtime/catalog/data.generated.ts、runtime/core/dispatcher/routes.generated.ts、contracts/derived/**（以上生成物仅集成 owner 运行 4.0 生成器，限本任务声明变化）
  - Out: 不删除尚无替代的可用能力、不把36／239等历史快照计做不变约束、不堆内置模板占目录、不留下与真实动作相矛盾的 help／Skill；不手改生成物、不提前退役旧名（8.10）
  - Verify: node scripts/gen.mjs --check 与 node node_modules/vitest/vitest.mjs run tests/contract/modeling/catalog-usability.test.ts 退出 0：新模型可通过目录与帮助发现切形状基体、live 修改器、立即几何、GN、评估、任务控制能力，同义重复说明合并到清晰入口，未迁移项仍诚实可发现且无假承诺；帮助示例所调动作和参数真实存在且冒烟在真 Blender 可执行；知识链接与检查脚本通过；其中改写的技能参考正文须经开发者明确内容验收并记录授权后才可标本任务完成
  - Evidence: 开发者于 2026-12-30 通过 `ask_9f5cd778a29732797f845f94` 认可 `43c12e1f` 阅读地图（原 SHA-256 `dd12152224361d41c13e7f3ec86feb375cdc30d7b328d1863f3ae803430af63f`），并准许增加 6.8、7.8 两条原稿链接。`4345a75d` 的生成检查、目录契约及 Blender 4.2.23 `catalog_help_smoke.py` 通过。共 19 篇，10 条路由，86 条链接，32 个反例通过。未退役旧名。
- [ ] 8.10 在真实对照与调用者迁移完成后立即退役第一批已替代旧建模名
  - Scope: contracts/source/**（经集成 owner）、shared/protocol/**、src/tools/op/schema.ts、生成产物 blender/python/dsh_blender_runtime/generated/registry.py 与相关生成文件、src/modeling/operators/**、tests/contract/modeling/retired-wave1.test.ts、tests/integration/blender/modeling/retired_names_runtime.py、docs/modeling/operator-migration.md、runtime/catalog/data.generated.ts、runtime/core/dispatcher/routes.generated.ts、contracts/derived/**（以上生成物仅集成 owner 运行 4.0 生成器）、src/contracts/modeling-op.ts、src/tools/op/execute.ts、blender/python/dsh_blender_runtime/modeling/adapters/shape.py、blender/python/dsh_blender_runtime/pure_modeling.py、tests/integration/js/modeling/pure-transport.test.ts、tests/integration/python/test_modeling_pure_worker.py（仅接入真实纯计算绑定的形状输入兼容并与旧输出对照，保留内部冻结类型和原拒绝断言）、blender/python/dsh_blender_runtime/modeling/adapters/sculpt.py、blender/python/dsh_blender_runtime/modeling/adapters/mesh_fix.py、blender/python/dsh_blender_runtime/modeling/actions/protected_adapters.py、tests/integration/blender/modeling/sculpt_adapters.py、tests/integration/blender/modeling/mesh_fix_adapters.py、tests/integration/blender/modeling/migrated_adapters.py、tests/unit/python/test_modeling_sculpt_contract.py、tests/unit/python/test_modeling_mesh_fix_contract.py、tests/integration/js/modeling/migration-transport.test.ts、tests/integration/js/modeling/migration-sdk.test.ts、tests/contract/modeling/contract-freeze.test.ts、tests/contract/modeling/first-ops-surface.test.ts、docs/modeling/interface-freeze-v1.md（仅第 1–4 项指定兼容行为的新增向量、逐目标受保护调用、未减面判据与对应强校验，不增动作名、不放宽原有单件拒绝与恢复约束）、blender/python/dsh_blender_runtime/geometry/geo.py、blender/python/dsh_blender_runtime/modeling/immediate/finish.py、blender/python/dsh_blender_runtime/modeling/immediate/common.py、tests/integration/blender/modeling/legacy_geometry_semantics.py、tests/integration/blender/modeling/immediate_geometry_family.py、tests/integration/js/modeling/catalog-discovery.test.ts、src/contracts/shape-guidance.ts、src/tools/op/plan.ts、config/py-versions.json（仅按用户决定核对形状帮助与步骤、整栈独立操作、切槽、平滑异常恢复及共享网格拒绝，版本指纹由集成 owner 运行原生成器同步）、blender/python/dsh_blender_runtime/modeling/immediate/primitives.py、blender/python/dsh_blender_runtime/modeling/immediate/compensation.py、tests/integration/blender/modeling/migrated_geometry.py、tests/unit/python/test_modeling_migrated_geometry.py、tests/unit/js/modeling/migration-receipt.test.ts（仅前置拒绝重复截面、堆叠顺序及既有上限、分步与着色选择、逐件冲突和真实三角面数复核）、blender/python/dsh_blender_runtime/modeling/actions/dispatch.py、tests/integration/js/modeling/batch-recovery.test.ts（仅批量修复的真实受保护检查点与独立读回复核，未经确认的补偿仍阻断，不更改既有验证器）
  - Decision: `ask_23ac40064f2484be75de8e95` 指定第 13、15 项允许分步保留进度和失败原因；第 14 项默认平直，外观件显式选 32° 平滑；第 16 项连续重复截面在写前拒绝并指出位置；第 17 项保留有序毫米输入和 512 层上限。
  - Decision: `ask_0e8361e70df950ef5c3f9e0b` 指定第 7、8 项启用新动作时优先列新名，未启用保留旧名；第 9、19 项保留独立整栈能力，切槽不自动固化；第 10 项自动平滑禁止改变拓扑，失败时恢复并报告；第 11、12 项先拒绝共享写，明确分离后再处理。仅确认兼容行为，无退役、延期或发布批准。
  - Decision: `ask_e34fc8a2a8de99abb67396f6` 指定第 1 项保留方向向量和多对象批量，第 2 项恢复操作前的活动对象，第 3 项保留已成功的修复并逐件报告失败，第 4 项面数未减少须说明未变化，不能计作减面成功。未批准退役、延期或发布。
  - Decision: `ask_25fd8e13c6d47652769411cb` 指定第 5 项保留空提示和数字类别并先补兼容测试，第 6 项保留逐项列错并同时接受对象和合法 JSON 字符串，第 7 项空类别在内部按省略处理。兼容范围不构成退役、延期、独立复核或发布批准。
  - Out: 不删除仍互补能力、不留永久 alias／hidden fallback、不在验收未全过时切、不押后到最终整合才下线；无用户明确批准不得延期；不手改生成物
  - Verify: 台账标 wave1 的每项有真实语义／结果／错误／副作用／调用者迁移证据且集成 owner 重新生成；node scripts/gen.mjs --check、npm run test:contract 与新测试退出 0：生成目录／enum／route 无 wave1 被替代旧名，新名可用；经真实 blender_op 用旧名只得到不存在或明确迁移错误且零场景改变；第一方 recipe／docs／Skill 无旧调用；互补立即与 live、独立对象阵列与 modifier、DNN vision_detect 仍正常。若某旧名不满足切门禁必须从本波挪回并记录原因，不得放宽断言
- [ ] 8.11 完成剩余能力迁移审计、延期批准记录与用户文档
  - Scope: docs/modeling/operator-migration.md、docs/modeling/operator-retirement-ledger.md、docs/modeling/operator-retirement-audit.md、tests/fixtures/modeling/operator-retirement.json、scripts/modeling-migration-audit.mjs、tests/unit/python/test_modeling_migration_ledger.py、tests/contract/modeling/retired-wave1.test.ts（仅逐项核对原五项及新接入配方的真实绑定和缺失证明，历史清单、裁决、退役条件不变）
  - Out: 不自行批准任何延期、不把未检旧名算完成、不伪造用户同意；不删除仍需保留且列出理由的互补项
  - Verify: 实现收尾时逐项核对台账与生成模型面：任何仍正常可调用的被替代旧名都必须是用户明确批准的未退役例外，记录原话来源、范围、期限与负责人；无例外集合为零；保留项用途／输出结构差异与文档一致；自动清单脚本与人工核对结果写入审计产物且无遗漏

## 9. 整体集成、真实任务回放、校准与发布收尾

> 依赖：9.1–9.2 等待第 2–7 组最小闭环，且分别在 DSH Web 与 DSH Desktop 真实验收；9.4 基线等待 9.3 冻结回放集与协议，不依赖候选实现；9.5 候选运行同样使用 9.3 固定样本与基线环境记录，不按基线结果改样本或评分；9.6 汇总与视觉评审消费 9.4 与 9.5 封存的原始记录；9.7 使用 9.6 报告与试点数据但不反向挑选有利样本；9.8 可随 4.2 适配壳较早回归；9.11 切换推荐只有在两端真实回放、联合探针、规则校准与迁移门均有证据后执行。

- [x] 9.1 在 DSH Web 与 DSH Desktop 分别跑通只经正式工具与 ops 的混合建模黄金闭环
  - Scope: tests/integration/js/modeling/modeling-loop-golden.test.ts、tests/fixtures/modeling/golden-hard-surface-task.json、docs/modeling/golden-task-report.md
  - Out: 不以直接 blender_py 代跑核心步骤、不用原型内部函数作隐藏捷径、不以单张好看渲染代替几何／预算／拓扑检查；不要求所有建模都同一种方法；不以 Web 成功代替 DSH Desktop 实测
  - Verify: 分别在真实受支持的 DSH Web 与 DSH Desktop 安装同一打包插件与 Gateway，再在 blender_modeling 会话同一 PTC run_code／短续轮执行一个汽车外壳类硬表面子任务：目录选 op→立即基体→live 倒角／布尔或下游 GN→调参→blender_see 关键结果→观察完整 evaluated 与预算→声明待确认项如有→显式固化交付；两端回执、渲染附件、观察证据、账本任务项分别一致，标准路径无 py 写；报告按端记录版本、目标实际调用与耗时／上下文大小，不以自测称 Flash 成功率
- [ ] 9.2 在 DSH Web 与 DSH Desktop 联测内核、评估、账本与只读视图的证据新鲜度和重开恢复
  - Scope: tests/integration/js/modeling/evidence-reopen-e2e.test.ts、docs/modeling/tasks-guide.md、docs/modeling/evaluation-guide.md
  - Out: 不用假资源戳终端到端替代真实内核一次、不把过期结果显示有效、不在任一端视图增加写入口；不以单端快照等同双端实际安装；不重测已有独立单元代替联合路径
  - Verify: node node_modules/vitest/vitest.mjs run tests/integration/js/modeling/evidence-reopen-e2e.test.ts 退出 0 或附真实运行脚本日志，并分别在真实 DSH Web 与 DSH Desktop 已安装会话复核：真实 bpy 的已登记评估证据使子卡 done、父可汇总；随后经 ops 合法改 live 参数或共享依赖使旧证 stale，两端各自只读视图显示过期、父完成被拒；main 重开、重建有效证据后再完成且历史完整；未保存资源消失显示不可用，流程无半写；报告按端列证据，任一端未通过如实保留未交付
- [x] 9.3 冻结历史真实建模任务回放集、双端运行协议、隐私处理、评分口径及预先改进判定门
  - Scope: docs/modeling/replay-protocol.md、docs/modeling/replay-evidence/v1/README.md、tests/fixtures/modeling/replay-tasks.json、tests/fixtures/modeling/replay-decision-gate.json、scripts/modeling-replay-summary.mjs、tests/unit/js/modeling/replay-summary.test.ts
  - Out: 不挑只赢的样例、不把本轮自测当目标模型样本、不把主观审美伪造成自动评分、不外传用户私有对话或场景；无用户授权素材不纳入；不只选对某一端有利的任务；不在看到基线或候选结果后制定／放宽阈值，不省略人评协议，不把决策门未批准或人评缺失当通过
  - Verify: node node_modules/vitest/vitest.mjs run tests/unit/js/modeling/replay-summary.test.ts 退出 0。回放集列出来源、难度与用途、适用目标宿主、授权／脱敏、依赖资产与旧基线回答，至少含以前真实做过的硬表面、软外观／混合或程序化代表任务而非只选失败样例，两目标端均有配对任务或写排除理由；固定旧基线、候选定义、同任务同环境（Blender／插件／工具／预算／轮数）与评分维度：客观交付、盲化视觉人评、迭代轮次／耗时／token、ops 采用、py 绕路及原因、返工／接管，不只算 op 数。运行 9.4 前，版本化决策门与协议必须定稿并记录用户或获明确授权产品负责人的真实批准，至少含：主要质量与效率目标及优先序、不可退化守卫、每端最小配对数与允许缺失／中止的处理、真实人评评者最少数量／资格／独立性、盲化随机对照与分歧裁决／最低覆盖率及缺失处理；输出只能是逐端 pass／fail／insufficient_evidence。测试证明缺项、未批准、冻结后改阈值或拿客观分代填人评均被拒；脚本只聚合封存输入，不按结果动态挑样本或改门
- [ ] 9.4 在固定回放集上独立运行并依据已批准决策门封存重构前基线
  - Scope: docs/modeling/flash-replay-baseline.md、docs/modeling/replay-evidence/v1/baseline/**、temp/modeling-replay/**、scripts/modeling-replay-summary.mjs、tests/unit/js/modeling/replay-baseline.test.ts
  - Out: 不运行候选或把原型自测混入基线、不中途改任务／提示／评分／已批准决策门、不向 Flash 透露候选方案或审判预期、不保证旧路径差或好；不把本助手当独立 Flash 样本；不外传原始私有内容；不把只留在可清理 temp 当已持久封存
  - Verify: node node_modules/vitest/vitest.mjs run tests/unit/js/modeling/replay-baseline.test.ts 退出 0；开跑前校验 9.3 协议与决策门版本／哈希及真实批准记录；用重构前发布版本在真实 DSH Web 与 DSH Desktop 上对各自配对任务运行独立 Flash 会话并封存原始记录、模型／宿主／插件版本、事件时间、失败与中止。摘要逐任务列客观验收、轮次／成本／上下文、ops 采用与 py 绕路原因、人工接管，任何缺失及原因公开，不因基线差删样本；把脱敏逐任务表、原始评分、SHA-256 清单与脚本／模型／插件版本写入版本化持久证据包 docs/modeling/replay-evidence/v1/baseline/，与受控原始记录哈希一致可复核，不能只存 temp
- [ ] 9.5 在相同固定回放集、已批准决策门与条件下独立运行并封存候选新预设／ops
  - Scope: docs/modeling/flash-replay-candidate.md、docs/modeling/replay-evidence/v1/candidate/**、temp/modeling-replay/**、scripts/modeling-replay-summary.mjs、tests/unit/js/modeling/replay-candidate.test.ts
  - Out: 不改已冻结样本、评分、预算、已批准决策门或旧基线结果；不以同设计者手搭成功冒充独立 Flash；不针对某题专门硬编码提示或模板刷分；不预设正成功率、不隐藏失败与无改善项；不只把证据留 temp，不把未达门说成通过
  - Verify: node node_modules/vitest/vitest.mjs run tests/unit/js/modeling/replay-candidate.test.ts 退出 0；基线封存后按同协议在真实 DSH Web 与 DSH Desktop 各自回放配对任务，以独立真实 Flash 会话运行候选新预设与 ops，记录同口径并封存原始日志与版本哈希。摘要逐任务及按端列客观 pass／fail／degraded、轮次／成本／上下文、ops 采用与绕路原因、崩溃／需接管；所有基线任务有候选结果或明确缺失原因，不训练／调参式挑样本。将脱敏逐任务表、评分、SHA-256 清单与脚本／模型／插件版本写入 docs/modeling/replay-evidence/v1/candidate/，与受控原始记录哈希可核；脚本只按预注册门版本给出每端初步三态结果，不足证据列明缺项，未达门或不足即保持 opt-in 并记录下一步，不删失败项或放宽门补救
- [ ] 9.6 汇总基线与候选差异、完成盲化视觉人评并按预注册门公开逐端结论与负面发现
  - Scope: docs/modeling/flash-replay-report.md、docs/modeling/replay-evidence/v1/report/**、scripts/modeling-replay-summary.mjs、tests/unit/js/modeling/replay-report.test.ts
  - Out: 不伪造人类审美评分或来源、不代替真实评者填分、不把自动几何指标等同视觉质量、不把主观项伪装成客观 pass、不控制样本只展示有利结果；不通过删负面项或事后改权重取得改善结论；不把候选失败等同任务未完成，也不把证据不足当通过；不外传原始私密素材与凭据
  - Verify: node node_modules/vitest/vitest.mjs run tests/unit/js/modeling/replay-report.test.ts 退出 0，报告由封存原始记录生成逐任务与聚合对照，并引用已批准决策门版本／哈希与批准记录：两目标端分别列完成质量、客观验收、轮次与成本／上下文、ops 使用与绕路原因、崩溃／人工接管及失败／无改善项。按 9.3 协议执行盲化对照，由真实合格评者按最低覆盖评分，记录身份脱敏来源、评者数量／资格、缺失及分歧裁决；不由 Agent 代填，客观代理分不得补主观缺项。逐端给出 pass／fail／insufficient_evidence 与依据：若候选已由守卫确定 fail，可如实完成本任务并保留失败；协议要求的人评仍缺失则报告列未完成、结论按协议不足或不通过，任务不勾 done；候选未达门本身不阻止如实完成评价。把脱敏逐任务评分、评者一致性与最终门结论归档 docs/modeling/replay-evidence/v1/report/ 并从清单校验，统计口径与置信限制、版本／宿主／样本边界写清
- [ ] 9.7 以公开指导与真实回放证据校准预算推荐档位及着色阈值为版本化规则包
  - Scope: blender/python/dsh_blender_runtime/modeling/evaluation/rulepacks.py、tests/fixtures/modeling/evaluation-rules-v1.json、skills/blender-modeling/references/rules/budget-profiles.md、skills/blender-modeling/references/rules/shading-signals.md、docs/modeling/calibration-report.md、tests/unit/python/test_modeling_rulepacks.py
  - Out: 不把某台机器或单个资产数值自称通用真理、不拿未测阈值静默阻断、不将推荐值凌驾用户硬约束、不凭基线／候选差异反向挑选有利样本；色彩美观仍需人／图复核，知识正文开发者明确验收
  - Verify: npm run test:python -- tests/unit/python/test_modeling_rulepacks.py 退出 0，校准报告列每档口径、来源公开依据与本地测量样本、机器／场景条件、误差和适用限制，并引用 9.4／9.5／9.6 封存证据而非只取有利题；规则包版本与 fixture 同步，无样本支持的阈值保持缺失并回退降级，不用空读零通假；规则命中受控确定性夹具且预算硬／计划来源保持可追。更新正文经开发者明确验收，node scripts/check-modeling-knowledge.mjs 退出 0
- [x] 9.8 完成 DNN 稳定调用面的消费侧适配与跨 change 合流回归
  - Scope: src/modeling/operators/adapters.ts、tests/integration/js/modeling/vision-call-boundary.test.ts、docs/modeling/operator-migration.md
  - Out: 不修改 runtime/vision/**、src/features/dnn/**、DNN 安装器／设置或推理后端；不将 vision_* 塞进建模资源锁、任务账本写或 Q19 退役清单；不以本 change 作为 DNN tests 前置
  - Verify: node node_modules/vitest/vitest.mjs run tests/integration/js/modeling/vision-call-boundary.test.ts 退出 0：经 blender_op 可见的现行 vision_detect 与其他 vision_* 在无 GUI 会话／无建模锁时保持 host-local、session-free、只读行为，错误 envelope 兼容；新 Operator 适配仅使用其公开稳定调用面而无内部 import；并行 DNN change 隔离基线 tests 不受建模新增生成物影响，集成 owner 合并后统一重算计数与锁测试通过
- [x] 9.9 更新用户操作、恢复与新预设使用文档（中英同步，覆盖双端）
  - Scope: docs/操作教程.md、docs/zh/README.md、README.md、docs/modeling/user-guide.md
  - Out: 不宣称未完成或未验证能力已支持、不声称 DNN 泛用模型已实现、不把实验原型命令写为用户路径；不只写网页端步骤让 DSH Desktop 用户自行猜；不同步改其他开发者拥有的无关文档
  - Verify: 按文档分别在干净 DSH Web 与 DSH Desktop 安装选择 blender-modeling、新会话建任务树、读取知识、运行混合 live／GN 示例、打开只读进度与恢复步骤可达；中英文列命令／工具名、两端安装入口与实际能力差异一致且链接检查通过；文档明确数值推荐为可覆盖计划、硬约束、软规范不强截图、DNN 仍由其 change 负责
- [x] 9.10 更新开发架构、测试说明、经验规则与变更日志
  - Scope: docs/architecture.md、docs/modeling/architecture.md、tests/README.md、AGENTS.md、CHANGELOG.md
  - Out: 不新建重复规则文件或 per-file waiver、不在 AGENTS 堆实现细节百科、不把未测数据写成架构保证；不改其他活跃 change 文件
  - Verify: 文档说明六工具不变、Host／Backend 模块所有权和 seam、DSH Web 与 DSH Desktop 共用核心与各自薄适配的接缝、证据与回执版本、生成物单写者、如何跑纯规则与真实 bpy 测试及何时降级；AGENTS 只加入长期约束（建模内核边界、py 栅栏、知识完成权、生成面），CHANGELOG 如实列新预设／ops 迁移／breaking world join／schema；所有相对链接检查通过且中英互相引用同步
- [ ] 9.11 让新路径在 DSH Web 与 DSH Desktop 都成为正式推荐入口并清理功能旗标
  - Scope: src/modeling/**、cordis.patch.yml、package.json、tests/contract/modeling/recommended-surface.test.ts、docs/modeling/user-guide.md、CHANGELOG.md
  - Out: 不删除仍受支持的 blender-all、不干掉合法 blender_py、不在任一端真实任务回放与迁移门未过时强行切官方推荐；不把 fail 或 insufficient_evidence 当 pass；不保留永久双轨 runtime 或旧建模 alias；不以一端默认推荐声称另一端也完成；不改外部调用者来清理局部旗标分支——旗标从 2.0 起只许驻留 src/modeling 的 rollout 策略模块，发现外层仍保存或分支判定时应回对应切片修复，不能在本任务越 Scope
  - Verify: 证据满足 9.6 按预注册门对 DSH Web 与 DSH Desktop 分别给出 pass（fail 或 insufficient_evidence 均不得切正式推荐，保持按片 opt-in／回退并记录原因）、7.3 两端真实联合、9.7 质量校准与 migration 审计，且 9.3 的真实批准门版本与报告哈希可对账后，DSH Web 与 DSH Desktop 新建模会话均默认推荐 blender-modeling，旧 blender-all 仍可显式选择且保持；node node_modules/vitest/vitest.mjs run tests/contract/modeling/recommended-surface.test.ts 与 npm run test:contract 退出 0，合同校验两端声明都默认推荐且无残余 rollout 旗标（扫描定义、默认值、读取与分支只存在 src/modeling 的 rollout 策略模块；src/plugin.ts、src/host/**、src/surfaces/web/**、src/tools/op/** 仅调用稳定选择器），清理后同类 always-on 合同回归证明外部调用者无需改动；旗标关闭时回到旧已发布路径但不默默启用被退役旧 op；发布说明告知两入口、可回滚条件与已知限制
- [ ] 9.12 在双端跑完整交付门、打包与扩展检查并完成总验收报告
  - Scope: docs/modeling/refactor-acceptance-report.md、docs/modeling/replay-evidence/v1/release-manifest.json、tests/fixtures/modeling/refactor-release-evidence.json、blender/addon/dsh_blender_bridge.zip（仅集成 owner 用 build:extension 重建的生成包）、temp/test-artifacts/**（测试产物）
  - Out: 不通过删测试／skip／放宽断言／伪造外部成功或手改生成物取得绿；不在报告宣称超范围能力（DNN 泛化、全部动画、通用设置）；不替用户批准迁移例外；不以单端绿或未实机验证推断双端支持；不只引用聚合 fixture 而丢弃逐任务原始可审计证据
  - Verify: 在干净合流后基线运行 npm run typecheck、npm run test:unit、npm run test:integration、npm run test:contract、npm run test:python、npm run check:python-static、npm run check:python-imports、npm run build、npm run build:extension、npm run check:extension、npm run format:check 与必需的 npm run gate、npm pack --dry-run，实际退出码全部为0或对项目允许的明确跳过项记录原始原因并证明非本 change 新缺陷；报告按 DSH Web 与 DSH Desktop 分别列冒烟／打包安装／原生 Skill 读取／只读视图／回放与联合探针证据及未验项，聚合每规范 capability 的验证证据、9.3 决策门批准版本与 9.6 逐任务视觉人评及负面项、实机多 Agent／宿主证据、预算规则版本、回退演练、迁移审计与用户未批准延期清单；打包阶段由集成 owner 运行 npm run build:extension 重建上述已跟踪扩展包、npm run check:extension 核对嵌入版本与 manifest，并把源码版本与 zip SHA-256 写入 release-manifest；禁止手改 zip 或用旧包冒充，运行后 git diff 的跟踪产物只可落在此 Scope。校验持久证据包 docs/modeling/replay-evidence/v1/ 的 baseline／candidate／report 逐任务表、评分记录、哈希清单、脚本版本与 release-manifest 相互可追溯且脱敏不含凭据，不能只依赖 temp 或最终聚合 fixture；未满足任一门项或证据链不完整诚实标未交付不得勾完成

## Workflow follow-up

- 评审本 change 的 proposal、design、specs 与 tasks；有实质修订先同步上下文再实施。
- 经用户明确指示后才进入 apply；一任务一提交，提交披露 AI 协助；本 change 全部实现与验收后按仓库评审要求归档。
