# 建模知识的历史材料

历史材料只用于追溯和复盘。它们不参与正式知识加载、自动预载或参数发现。使用旧例前必须对照本次运行时，不能据此承诺接口、版本或默认阈值。

| 来源 | 内容 |
| --- | --- |
| [共享分支起点 5288841](https://github.com/sixtysevenlf/dsh-blender-plugin/tree/5288841fb910b5055fc4a00eacebf4e0562ea0af/skills/blender-modeling) | 工作流重构提案落地时的原始目录 |
| [Alpha 2.1 的 R54 源树](https://github.com/sixtysevenlf/dsh-blender-plugin/tree/7eebec7321620d72d9a197c329c0009b6b9bd05a/skills/blender-modeling) | 原始分册与上游署名。仓库内另存[原入口](../archive/blender-modeling-r54/entry.md.txt)与[原手册](../archive/blender-modeling-r54/handbook.md.txt)，相对链接按原始源树解释 |
| [首次迁移稿 52b78eb](https://github.com/sixtysevenlf/dsh-blender-plugin/tree/52b78eb3fc3c016815f731ee6eadebd3bf36f0a6/skills/blender-modeling) | 旧分类、专用案例、实验脚本和历史版本笔记，保存在 Git 快照中。该稿没有获得内容验收 |

## 内容取舍

从旧案例提取的是观察问题。例如端点吻合而中段外鼓、几处接点不能被同一个最小距离代表、轮廓相似却有遮挡错误。对应思路重写为[参考配准](../../skills/blender-modeling/references/methods/registration.md)、[接触与支承](../../skills/blender-modeling/references/methods/contact-and-support.md)和[独立复核](../../skills/blender-modeling/references/recipes/independent-review.md)。具体车型只用于[混合装配示例](../../skills/blender-modeling/references/recipes/mixed-assembly.md)，不扩展专用命令或运行时。

旧辅助脚本及其运行时依赖已从此次内容增量中撤回。旧版 API 笔记、项目专用量表和静态阶段编号保留在历史材料中。既有外部文档引用的入口仍可从原文件名转到当前分册。贡献者请查看[编写与试读](knowledge-authoring.md)。
