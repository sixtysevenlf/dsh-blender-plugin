# 旧版建模 Skill 归档

这里保留迁移依据，供开发者追溯。归档不参与发现、自动加载或基础预载。以下历史内容不代表当前目录、参数和默认工作流。

| 快照 | 复现位置 |
| --- | --- |
| 个人分支起点 `5288841` | [迁移前 dev 的完整 Skill](https://github.com/sixtysevenlf/dsh-blender-plugin/tree/5288841fb910b5055fc4a00eacebf4e0562ea0af/skills/blender-modeling)，Git 树 `3ec093abe832046c9ece2ab6de377461c5c5f892` |
| R54 `7eebec7` | [Alpha 2.1 的完整 Skill](https://github.com/sixtysevenlf/dsh-blender-plugin/tree/7eebec7321620d72d9a197c329c0009b6b9bd05a/skills/blender-modeling)，Git 树 `2c625719b0994309a066d98f7c34c11f2efa892f` |
| 原入口及长手册 | [原入口文本](../archive/blender-modeling-r54/entry.md.txt) · [原手册文本](../archive/blender-modeling-r54/handbook.md.txt)，文件内容保留原版，历史相对路径按上一行的完整源树解释 |

## 去向

- 旧入口的工具边界、协作、视觉、单位和任务卡移入[阅读地图](../../skills/blender-modeling/references/foundation/README.md)中的开工、图像与任务配方。原状态机用还原阶段表保留，不要求每次操作截图。
- 原手册里的静态算子全表、固定阈值、旧版命令、性能假设和已过期路径留在归档。主动查询当前目录。网格排错、取景和动画案例按适用场景单独读取。
- 参考图、实物、验收、摄影、曲面、标定、上游网格备查各自保留同名导航页。原文中的 Python 标定程序已提取为独立 `multiview_calib.py`，其余九个检查脚本沿用 R54。实际几何检查还需相同版本的运行时依赖。
- 原文中操作和数值属于历史案例。新文档针对可调栈、求值、预算、待确认例外和任务重开补充说明。阅读模型时请以新入口及当前可用工具为准。

版权与许可见 [NOTICE](../../skills/blender-modeling/NOTICE.md) 和 [LICENSE](../../skills/blender-modeling/LICENSE)。
