# blender-modeling（随插件捆绑）

> **这份 skill 已经并进插件仓库**（`dsh-blender-plugin` 的 `skills/blender-modeling/`），
> 从 **v2.2.0** 起由插件在 DSH 启动时**自动注册为 bundled skill** —— 装插件就自带，
> **不需要**再单独 clone / 下载 / 软链。

## 用户怎么用

- 安装插件并**重启 DSH** 后，会话里的技能目录（`skill` 工具的 available skills 列表）会直接出现 `blender-modeling`；
  模型遇到「建一个 / 捏一个 3D 物体」「按参考图还原外形」「多 agent 分工造一台机器」「装配体检」这类任务时会自动加载。
- 手动确认：在会话里让模型 `skill` 加载 `blender-modeling`，或看技能目录里是否有这一条。
- **优先级**：如果你此前已经把独立仓库装进了 `~/.dsh/skills/blender-modeling`（user 级），它会**优先于**本包内的 bundled 副本
  （DSH 的 rank 规则为 user 400 < bundled 600）。两份内容可能不同。要确认本次加载的版本，在新会话核对来源路径及正文开头的「还原任务入口」及配套参考中「物品专项卡」。只看插件版本号无法确认 Skill 版本。保留用户自定义副本，切换前先备份。

## 不装插件、只想把 skill 给别的宿主（Claude Code / Codex / Cursor…）

如果只是想先浏览或走一遍这套 90 KB 中文建模 SOP 与 5 份参考规范，也可以[在线打开 blender-modeling 建模 SOP](https://socialistic.ai/zh/skill/blender-modeling-2790d5?utm_source=github&utm_medium=readme&utm_campaign=20261204-3d-modeling-social-skills&utm_content=hyperlink)（托管会话按 SOP 与无头作业流程跑，不直接连接本机 Blender GUI）。

包安装目录就是一份标准 `skills/<name>/SKILL.md` 目录，直接软链或拷贝即可：

```bash
# 找到本包安装位置（示例：DSH profile 的 node_modules）
PLUGIN="$(dirname "$(node -e "console.log(require.resolve('dsh-blender-plugin/package.json'))")")"
mkdir -p ~/.dsh/skills
ln -s "$PLUGIN/skills/blender-modeling" ~/.dsh/skills/blender-modeling   # 或者 cp -r
```

> ⚠ `SKILL.md` **必须保留 YAML frontmatter**（`name` / `description` / `license`）——加载器靠它建技能目录。

## 结构复核版 R54 · 适配 3.1.0-alpha.2.1

先用 [还原 SOP](references/参考图通用还原SOP.md#workflow) 对照原片和同机位成图，再按 [主形首检](references/multiview-calibration.md#primary-form) 与 [验收清单](references/验收清单.md#fidelity-check) 复核灰模、装配和第二视角。

- 实物造型和装配见 [实物建模实战](references/实物建模实战.md)。同一对零件有多个接点时，按 [分区测线](references/实物建模实战.md#contact-lines) 分别记录各位置的间隙、内部重叠与不确定项。抽样结果不能代替完整验收。
- 建筑、外景和产品布光见 [静态场景与摄影](references/静态场景与摄影.md)。
- 配套 Python 脚本在 Blender 内运行。使用 `object_fit.py`、`joint_gaps.py` 或 `plane_seat.py` 需要此提交配套的 Python 运行时。只复制技能目录不会安装运行时。车辆扩展检查先核实 `vehicle_help` 返回的实际能力，未提供的项目需按 [多视图校准](references/multiview-calibration.md#vehicle-route) 中的替代步骤复核。

- [重复结构与薄壳](references/参考图通用还原SOP.md#repeated-parts) 增加网罩节点、输送带肋条、泵头腔体与接触面检查。[求值尺寸与分岛](references/曲面算法.md#evaluated-parts) 支持带倒角曲线和非圆剖面。

- [整机可见性与轮廓](references/参考图通用还原SOP.md#final-assembly) 检查车轮遮挡、灯阵列安装、侧进气口和花瓣中段。[后台检查](references/曲面算法.md#visibility) 可在独立作业中测首命中、基础网格和各机位实际取景范围。

针对完整装配和显示产品，补充 [通路检查](references/曲面算法.md#assembly-path) 与 [等比检查副本](references/multiview-calibration.md#pixel-grid)。`shape-check.mjs` 对开口要求标明用途，区分零件穿孔、装配遮挡和显示内容越界。

- 本版将 §3–7 和附录放在同级 [建模手册](HANDBOOK.md)。读取返回有 `Omitted` 或 `[...]` 时，按回执里的技能根目录和标题重读所需段落。
- 使用本地 ZIP 时保留 `skills/blender-modeling/` 内全部文件。不要运行会从远程拉取其他版本的 `install.sh`。保留原有用户副本并放到技能扫描目录外。重新加载后核对正文开头出现“结构复核版 R54”，同时实际读取 [指定车型检查](references/参考图通用还原SOP.md#shell-review) 及 [等比对照](references/multiview-calibration.md#registration)。
- `references/shape-check.mjs` 用本机 Node.js 检查已记录的点位及分件证据，`--self-test` 自检，`--example` 显示输入格式。它不运行 Blender，不形成最终验收结论。附带 [凹腔检查和导流条自检](references/曲面算法.md#recess)。

## 高还原建模快速入口（适配 3.1.0-alpha.2.1）

- [通用建模 SOP](references/参考图通用还原SOP.md#workflow) 按 S0–S8 执行，先锁定辨识特征和空隙，随后分件、做白模、原位对比、修形与验收。
- [品类专项卡](references/参考图通用还原SOP.md#categories) 按产品、机械、软装、建筑、人物、自然等实际品类选择形体方法。另有 [回转灯罩和柜门示例](references/参考图通用还原SOP.md#product-example)。
- [关键点和相机复核](references/multiview-calibration.md#landmarks) 给出像素偏差与覆盖范围。[变化截面](references/曲面算法.md#variable-section) 提供开放面板示例。[验收清单](references/验收清单.md#fidelity-check) 分列还原度与成品质量。

### 车辆建模

- 从 [建模流程](SKILL.md) §0.7.2 进入。按车型和输入选择规格白模、三视图放样或分件建模。
- [参考图通用还原 SOP 第 6 节](references/参考图通用还原SOP.md#vehicle) 提供车轴和轮胎定位、SUV 数值示例、开轮赛车拆分、车壳精修及故障定位。
- [车辆验收清单](references/验收清单.md#vehicle-check) 可单独给验证者使用，覆盖构件、接地、逐轮间隙及活动范围。

## 内容

- `SKILL.md` —— **插件架构优先的建模/装配作业指导书**：先 catalog → plan op（GUI 会话）→ 回执/verdict → 门/交付；与 [建模手册](HANDBOOK.md) 合读，覆盖标准状态机、工具选择矩阵、参考图量测、装配修复/门/导出、白模与 Seedance 参考包、同机位 QC、缺陷评估、blender_see 序列帧、多 Agent 协议与反模式。通用 Blender 配方降为附录 A（深水参考，不是首选路径）。
- `references/modeling-overview.md` —— 上游英文原文收录（深水参考；不替代插件架构）。
- `references/multiview-calibration.md` 提供多视标定、误差计算、相机复投影及标定自检。
- `references/参考图通用还原SOP.md` —— 通用还原流程、品类选路、车壳专项与可复算的工业产品和家具示例。
- `references/验收清单.md` —— 独立验收用，包含参考对照、成品质量和几何检查。
- `references/曲面算法.md` 提供曲面生成、按需重采样、独立复核和变截面示例。

> 优先使用能表达目标结构的插件算子。生成器未覆盖的局部结构按 `SKILL.md` §1.6 精修，修改后用插件复核。

## 许可与来源

- 本目录内容：**MIT**（见 [LICENSE](LICENSE)），Copyright © 2026 sixtyseven67。
- 派生自两个 MIT 项目（决策树 / 配方 / 坑表 / 六步总纲等），工具调用已改写为本插件 6 个模型工具的直连链：
  [RobLe3/cc-blender-skill](https://github.com/RobLe3/cc-blender-skill) ·
  [arjun988/blender-skills](https://github.com/arjun988/blender-skills)。
- 完整归属与本地改动见 [NOTICE.md](NOTICE.md)。
- 独立分发镜像（历史仓库，内容与本目录同步）：<https://github.com/sixtysevenlf/dsh-skill-blender-modeling>。

---

**同步口径**：v2.6（2026-10-21）已按插件架构重写 SKILL.md 并校正 references；此后**以本仓库为真源**维护，独立仓库仅作镜像/历史。
