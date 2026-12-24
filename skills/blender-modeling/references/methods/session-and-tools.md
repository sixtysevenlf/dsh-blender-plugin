---
id: session-and-tools
kind: method
title: "会话、算子和后台作业的选择"
applies_to: "确认 GUI 归属、选择写入通道、检查单位和执行结果"
not_for: "猜测未发布的工具名，或将示例中的时延与参数上限当成当前环境保证"
stability: draft
tags: ["session","tools","safety"]
source: "R54 · SKILL 50–65, SKILL 68–74, SKILL 84–89, SKILL 307–317"
---

# 会话、算子和后台作业的选择

先查 `blender_session` 的状态与实例，再按 `blender_op(op="catalog")` 确认支持范围和参数。上下文有多个实例时显式指定目标。只读能力与写入授权分开核对。已有场景出现暂停、编辑冲突或未保存的人工作品时，停止写入并保留原件。这里保留 R54 工具边界，当前执行结果以宿主实际暴露的能力为准。

## 按执行条件选通道

| 工具 | 什么时候用 | 关键点 |
|---|---|---|
| blender_session | 会话、归属与事务 | status / doctor 查状态，attach 连接目标实例，grant / revoke 管授权，action=txn 做快照和回滚。pause / resume 仅由人操作 |
| blender_op | 造型、检查、导出和参数搜索 | op=catalog 查当前能力。vision_* 按主机能力执行，animation_report 读取 GUI 场景。另有 action=loop / opt / preset |
| blender_py | 改一步看一眼 | 在已 attach 的 GUI 会话里跑 Python，持久内核 K；see=true 回一帧；仅 GUI，重活转 blender_run |
| blender_see | 看一眼画面 | 仅 GUI 取帧：viewpoint 选 viewport、camera 或 custom，mode 选 frame 或 sequence，固定分档；不动用户视口 |
| blender_run | 批处理/长活 | 唯一作业入口：submit 选择 render 或 headless 立即回 job id；status/wait/collect/cancel/list；action=tune 管渲染性能；超时不等于失败 |
| blender_inspect | addon 命令目录 | 默认 help 列出可执行只读命令；command=X args=Y 执行；写命令已删除，会回 wrong_tool |

**硬规则**：
1. **先查目录，不要猜 op**：blender_op(op="catalog")；单族 args={family:"audit"}；算子细节 <family>_help。写错 op 会回 did_you_mean，参数名错会回“不认识的参数”。
2. **区分会话与授权**。先确认目标实例与会话归属。共享场景时由所有者给协作者分配匹配的写作用域，读取无需写授权。遇到暂停、归属冲突或人工改动，先停止写入并检查状态。
3. **分开检查执行、质量和文件**。先查作业终态、退出码和错误日志，再读 ok、verdict、覆盖范围与 warnings。fail、degraded、unresolved 各自记录。成功写出文件仍要复核内容与交付门。
4. **数字必须可复算**：尺寸、px_per_mm、bbox、md5、IoU 要带来源；没有标定就不许把像素当毫米。

## GUI 与后台作业

- **GUI 回路**（人在 Blender 前）：blender_py / blender_see 走 addon，blender_see(mode="sequence") 看动画有没有动。
- **后台作业**（没有人看画面）：blender_run(action="submit", kind="headless", script=...) 立即拿 job id，再 wait/collect 收产物；渲染用 kind="render" 的声明式参数。**这是异步作业，不是同步交互。**
- **执行条件**。catalog 与 vision_* 按设计在主机执行，先用实际回执验证。依赖场景的操作需要 ready 会话，animation_help / animation_report 即使 dry_run 也需要。若网关返回 session_unavailable，记录该版本限制，不把未执行的检查算通过。
- **选择通道**。编辑已有场景先定位并附着目标 GUI。新建场景或批处理可直接提交后台作业。每次 headless 都是新进程，需要延续时显式传 file 或重新加载已保存的工程。GUI 中可复用场景，跨次 Python 调用按名称重新取得对象。

## 单位与尺度

- 场景单位默认 1 BU = 1 m = 1000 mm（unit_settings.scale_length=1）；写代码前先读 scene.unit_settings。
- 所有尺寸用毫米写进 spec，再统一换算；不要一会儿米一会儿毫米。
- 装配 manifest / blockout / asm_scan 都用 mm 口径；导出前确认 units 字段。
- 参考图没有标尺时只能给像素比例；px_per_mm 必须由已知边长、标尺两端点或 img_calib 标定得到。

## 何时补充 bpy 或 bmesh

- 目录没有合适的操作，先核对 catalog 和帮助；
- 需要 op 没暴露的局部编辑（例如某个面的微调），且对象/选择状态明确；
- 生成器/plan op 已经给出基线，只做局部精修。

写 bpy 的约束：
- headless 里优先 bpy.data/bmesh，慎用依赖 screen/context 的 bpy.ops；
- 每段代码要可重跑、少依赖选择状态；对象按名字取，不要靠“当前选中”；
- 用适用的检查复核受影响范围。`audit_mesh` 的基础网格读数还要结合完整求值结果。
- 拓扑改动前 snapshot/checkpoint；不要在没有回退点的情况下 Boolean/合并。

---

[图像与动画反馈](vision-feedback.md) · [任务证据](modeling-task-hygiene.md) · [后台上下文](headless-context.md) · [阅读地图](../foundation/README.md)
