# blender-modeling · Alpha 3 知识包

从[短入口](SKILL.md)开始。这里移植的是 R54 的建模经验、配方和检查工具。插件版本和六个工具的公开接口沿用分支基线。打开[阅读地图](references/foundation/README.md)可以按任务找文章，旧链接保留为导航页。

## 在个人分支上试读

此分支用于单独评审知识内容。已有 DSH 插件使用目录内的 `SKILL.md`，本分支构建物会读到短入口。独立使用时保留整个 `blender-modeling` 目录和相对路径，在隔离的测试环境里使用。避免把同名目录覆盖到现有用户配置。新会话核对实际加载路径和“Alpha 3 知识路由 · R54 移植版”标记，再按下列问题选读。

1. “音箱壳体开孔后，斜光下出现夹点。”从入口读硬表面基础、布尔诊断和可调外壳配方，给出一次只改一个变量的实验和回退点。
2. “壶口看起来对，侧壁偏矮。”读主形首检和灰模复核，分别保留侧壁、口沿及投影误差。
3. “同一对零件一端贴合，另一端浮空。”读接触与落座、整机复核，分别报告各处的间隙、重叠和未决项。

现有工程优先使用配套插件。本目录中的 Python 探针需要 Blender 和 NumPy，其中 `object_fit.py`、`joint_gaps.py`、`plane_seat.py` 还依赖随本分支或 R54 分发的 `dsh_blender_runtime.assembly.vehicle` 辅助模块。单独拷贝 Skill 不会安装这些模块。仅检查已记录数据时可在本目录运行 `node references/shape-check.mjs --self-test`。

## 维护与范围

- 在仓库根目录运行 `node scripts/check-modeling-knowledge.mjs` 检查元数据、引用、入口和试读路径。正文修改后需开发者审阅。此检查只验证结构。
- 这里没有注册新预设、自动预载、持久化账本或几何节点算子。既有的 `blender-all`、Host 注册逻辑和插件版本均保持原状。与共享分支集成前，由 Host 负责人接入统一开关并在 Web 与 Desktop 分别验证关闭旧路径、开启新路径及主动读取。
- 开发说明及原版快照索引在仓库的 `docs/modeling/knowledge-authoring.md` 和 `docs/modeling/legacy-skill-archive.md`。旧版长文仅供追溯。
- This is a review build of the R54 knowledge port. Read [SKILL.md](SKILL.md) first. Content review and the two host integration checks remain separate.

派生内容的上游说明见 [NOTICE.md](NOTICE.md)，许可见 [LICENSE](LICENSE)。
