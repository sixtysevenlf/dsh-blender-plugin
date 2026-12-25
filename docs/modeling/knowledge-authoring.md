# 建模知识的编写和试读

内容范围见[工作流设计](../../openspec/changes/rebuild-agent-modeling-workflow/design.md)、[知识规范](../../openspec/changes/rebuild-agent-modeling-workflow/specs/blender/modeling-guidance/spec.md)和[评估规范](../../openspec/changes/rebuild-agent-modeling-workflow/specs/blender/modeling-evaluation/spec.md)。本分支的知识正文供开发者审阅，Host 的选择逻辑按[分片策略](rollout-and-rollback.md)接入。原始版本、实验脚本和取舍记录见[历史材料索引](legacy-skill-archive.md)。

## 从问题出发

[短入口](../../skills/blender-modeling/SKILL.md)按现象给出建议阅读顺序，[目录](../../skills/blender-modeling/references/foundation/README.md)供按类型查找。每份正文只维护一处。单独打开一篇也应能知道前提、判断依据和失效条件。术语与参数从当前运行环境确认，正文不复制私有接口、历史发布笔记、实验脚本或全量算子名。

| 类型与目录 | 要回答的问题 | 可用于评审的反例 |
| --- | --- | --- |
| `foundation` · `references/foundation/` | 哪个量决定现象，依赖什么前提 | 同一圆弧换输出画幅后，采样误差是否仍相同 |
| `method` · `references/methods/` | 哪个可复测的观察能排除一个原因 | 同样的暗区是孔、凹槽还是材质，换观察方向会怎样 |
| `recipe` · `references/recipes/` | 如何组合方法，什么条件下改路或回退 | 改变底座、刚性壳、活动件的关系后，原检查是否还够 |

具体产品只在应用例里充当对象。若把名字换成另一种产品，仍应能保留判断依据并明确哪些条件需要重设。复杂案例可复用方法，不要给每种品类增加一套专用接口。基础知识只给出推断边界，判断方法负责比较，配方写操作选择与证据。涉及量化例子时给出输入、单位、可复算的期望和失败反例。

## 文件和检查

文件名使用稳定的小写连字符 `id`。单层 YAML 头中 `kind` 对应上表，`title` 与一级标题相同，`applies_to` 和 `not_for` 分别说明适用条件与限制。新稿的 `stability` 为 `draft`。`tags` 是可选的任务标签数组。文本值用 JSON 双引号字符串，数组用 JSON 行内语法，便于无第三方依赖的结构检查。文件头的具体键名是本内容分支的约定，供后续 Host 契约对接。

改动入口时同步[试读题](../../tests/fixtures/modeling/knowledge-router.json)。在仓库根目录运行 `node scripts/check-modeling-knowledge.mjs --self-test`，或加 `--json` 查看索引。检查器从真实入口表格解析文件顺序，对比每个问题的预期路径，并检查唯一来源、分类、适用字段、链接及已知旧依赖。反例在内存中注入。8 KiB 是本分支短入口的回归护栏，不代表预设真实 token 用量。

逐题试读时先隐藏参考答案和预期路径。记录读者实际选篇、解释、验证方式和需要补的证据，再换一种对象确认它能区分用途。不能用链接可达、关键词匹配或脚本成功证明知识质量。开发者明确同意后才能记录审阅人、版本、具体条目及结论，再按授权更新对应 OpenSpec 任务。编码 Agent 不自行勾选。

## 集成边界

在原生插件内，2.2 负责索引，2.3 负责切换入口。两者同时启用时才能从新入口发现分册。只启用索引时仍使用原资源根。2.4 至 2.7 的基础、方法与配方只放在 `references` 下，不独立注册。可选预载仅限与显式标签匹配的基础知识。方法和配方由 Agent 按需读。直接把知识包复制进全局 Skill 目录会绕开插件选择器，不能用这种方式验收产品接入。

在 0.4.0-alpha.1 的隔离 Web 进程中，用同一份测试包比较全关、只开索引、启用预设加索引和路由三种组合。前两组原生注册表读回旧入口，第三组读回短路由，每次仅有一个同名候选。该结果来自服务查询，未观察到此包在登录后的 Web 或独立 Desktop 中由模型实际读完入口和分册。验收时逐端记录版本、安装包摘要、模型可见工具、原生读取事件及可复查摘录。

### 怎样试读和复核

在隔离进程只开启 2.1、2.2 和 2.3，检查两个预设都可选择，按入口读取一篇基础知识。再在同一目标的选择列表里加入 2.9，重新加载插件并新建会话。检查角色提示和原生 Skill 正文是否都引导先自建任务树、主动读取分册、关键改形后尽量在同一个 `run_code` 里调用 `blender_see`。替换为只要求量孔宽的任务，确认仍可依据数值回读交付。撤去 2.9 后，既有角色、读取路径和工具组成应保持原样。此指引不会增加审批、截图或任务树拦截条件。独立打开磁盘草稿能看到注释标记，正式读取以原生服务返回的正文为准。

2.8 的查询只匹配任务上已有的精确标签。`mixed` 可以命中两篇基础知识。每个会话最多预载 3 篇、合计 12 KiB 的 UTF-8 正文，超限不截断，已读和已注入的分册不重复计数。这是可选上下文的保护上限。原生 Web 0.4.0-alpha.1 试验中，开启时插件返回 `capability=unavailable`，关闭时未安装该服务。没有观察到可信的任务级注入接口，保留主动读取。Desktop 目前只有组合测试，不能由 Web 的结果推断桌面端能力。

### 内容确认记录

2.3 至 2.7 和 2.9 的正文均为待审。开发者明确认可某一项后，记录任务号、对应提交、审阅人、日期、授权原文所指范围和未覆盖项，再按授权勾选。仅通过 Gate、结构检查或编码 Agent 的试读不能改变内容状态。

The native registry exposes one Skill. The catalog and router opt in separately. Only an explicit developer decision accepts content. Real model reads on Web and Desktop require separate evidence.
