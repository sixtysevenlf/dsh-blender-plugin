# 建模知识的编写与复查

本分支把 R54 迁为 Alpha 3 的知识文件格式。范围限于入口、知识、随附检查资源和对应契约。设计依据见 [建模工作流设计](../../openspec/changes/rebuild-agent-modeling-workflow/design.md) 和 [modeling-guidance](../../openspec/changes/rebuild-agent-modeling-workflow/specs/blender/modeling-guidance/spec.md)。

## 单一来源

`skills/blender-modeling/SKILL.md` 只有路由和首步。`references/foundation/README.md` 是阅读地图。已有旧文件名只保留转向和历史锚点。每份可加载正文只在一个文件里维护，文件名与 `id` 一致。基础放 `foundation/`，方法放 `methods/`，任务配方放 `recipes/`。使用相对 Markdown 链接连接文档，不复制正文，也不维护第二份运行时算子表。

每份正文用单层 YAML 头，`id` 是稳定小写连字符名，`kind` 取 `foundation`、`method` 或 `recipe`。`title`、`applies_to`、`not_for` 写清标题与正反边界。`stability` 标为 `draft`、`reviewed` 或 `stable`，新迁移稿一律 `draft`。`tags` 是可选的任务标签数组。文本用 JSON 双引号字符串，数组用 JSON 行内形式，保留 UTF-8。由旧分册移入的文章可用 `source` 记载来源与原行范围。这些键名是内容分支的约定，后续和 Host 正式契约对齐。

标题或内容变化先更新对应文章，然后检查地图和 [试读用例](../../tests/fixtures/modeling/knowledge-router.json)。入口应指向首批常用正文。不要加第二个 `SKILL.md`。显式读取是主要路径，若宿主以后接入预载，仅从显式基础标签选基础正文并去重限量，排除地图、方法、配方和归档。

## 检查和验收

从仓库根目录运行 `node scripts/check-modeling-knowledge.mjs`。`--json` 输出从正文计算的索引，`--self-test` 在内存中注入损坏的链接和元数据。8 KiB 是本分支入口的本地回归上限，不能作为预设的实际 token 测量。运行 `node skills/blender-modeling/references/shape-check.mjs --self-test` 和 `python skills/blender-modeling/references/multiview_calib.py --selftest` 检查两个离线脚本。

按试读用例核对能否只读所需的几篇就说明操作、证据和限制。记录审阅人、提交号、具体条目与结论。只有开发者明确认可相应内容后，才允许记录人工验收并更新相关 OpenSpec 任务。格式检查、离线测试、AI 自评均不授予完成状态。

## 与共享代码集成

本分支直接展示短入口，方便独立试读。共享 `dev` 和 `main` 未切换。默认入口切换、预设和自动预载归 Host 侧统一 rollout，不能把直接合入这份预览当作开关实现。集成时先保留关闭状态对应的原入口与原发现行为，开启后才选择新路由。分别在真实 DSH Web 和 Desktop 上核对安装包、实际加载来源、入口、至少一份子文档的读回、重复加载和降级。任务账本、资源修订、GN 目录、权限或求值能力均以运行时实测为准。

The check validates structure and reachability only. Both host integrations and developer content acceptance remain independent release requirements.
