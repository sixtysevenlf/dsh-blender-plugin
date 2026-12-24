# 建模知识的编写和试读

内容范围见[工作流设计](../../openspec/changes/rebuild-agent-modeling-workflow/design.md)、[知识规范](../../openspec/changes/rebuild-agent-modeling-workflow/specs/blender/modeling-guidance/spec.md)和[评估规范](../../openspec/changes/rebuild-agent-modeling-workflow/specs/blender/modeling-evaluation/spec.md)。本分支供知识审阅，不改变宿主、预设、运行时、算子或版本声明。原始版本、实验脚本和取舍记录见[历史材料索引](legacy-skill-archive.md)。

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

当前个人分支直接提供可试读的内容。接入共享版本前由宿主开发线统一实现目录、入口和提示的启用策略。关闭时继续原有发现及加载行为，开启后分别在 DSH Web 和 Desktop 核对模型实际发现、读取入口与子文档，记录安装来源和版本。可选预载仅限显式标签对应的基础知识，去重、限量，失败时仍允许主动读取；方法和配方不自动注入。不得将单端结果扩展到另一端。

This branch contains reviewable guidance only. Static checks cover resource integrity and fixture routes. Developer acceptance and native reads on both hosts are separate steps.
