---
id: assembly-delivery
kind: recipe
title: "装配清单、交付和缺陷复测"
applies_to: "多零件合装、导出和验收逻辑回归"
not_for: "对所有作品都要求合并、盲目修复结构或以缺陷样本推断用户任务成功率"
stability: draft
tags: ["assembly","delivery","review"]
source: "R54 · SKILL 300–305, HANDBOOK 92–110, HANDBOOK 138–161, SKILL 240–243"
---

# 装配清单、交付和缺陷复测

先检查每件的独立证据，再核实安装接口和用户要求的交付形态。以下是 R54 的调用范例，路径、阈值、授权和参数按项目实际替换。计划和执行分开，修改前保留可恢复副本。

## 规格与接口清单

- 建模前先有 spec（尺寸、单位、接口、验收门）；并行前先冻结，所有人只读。
- 多件装配必须有 manifest（id/文件/md5/接口帧/allow 列表）；asm_scan/asm_gate/asm_export 都以它为准。
- 记录已知接口、待核接口和允许的间隙。未知关系保持待核。
- manifest 里的 hidden_ok/allow 是设计内隐藏交叠；不是穿模的免罪符，扩大 allow 必须有理由。

## 装配与导出示例

    # 1) 清单（id/文件/md5/接口/allow）
    blender_op(op="asm_manifest", args={action:"build", parts:[...]})
    # 2) 全对全分类（clash/hidden_ok/contact/gap/float/contained/unresolved）
    blender_op(op="asm_scan", args={manifest:"assembly.json"})
    # 3) 低风险修复：safe 只做 translate/snap，硬禁布尔/缩放；先 dry_run
    blender_op(op="asm_repair", args={manifest:"assembly.json", policy:"safe", dry_run:true})
    # 4) 门（verdict 三态；export_allowed 只在 pass）
    blender_op(op="asm_gate", args={manifest:"assembly.json"})
    # 5) 交付导出（GLB/FBX/OBJ + manifest + merge_ledger）
    blender_op(op="asm_export", args={
      manifest:"assembly.json", merge:true, dry_run:false,
      out_dir:"<项目交付目录>", name:"assembly",
      formats:["glb","fbx","obj"], ledger:true
    })

边界：hidden_ok 是 manifest 里声明允许的隐藏交叠，不是穿模；不要为了让 clash=0 随意扩大 allow。非合并导出 gate 非 pass 时文件会写出但 verdict=fail + warnings，不可当出厂件。

## 交付门示例

    # 先体检/留回退点
    blender_op(op="gate_preflight")
    blender_op(op="gate_checkpoint", args={label:"before_delivery"})
    # 先过门再导出（不过门 blocked，不写盘）
    blender_op(op="gate_deliver", args={
      dir:"<项目交付目录>", spec_path:"gate.json", name:"model", fmt:"obj", verify:true
    })

deliver_export 也支持 require_gate=true；gate_deliver 是弱模型/交付流程的一键强制路径。degraded 要显式 allow_degraded 并说明，不能静默变绿。

## 修改检查规则后的回归

    blender_op(op="eval_run", args={
      suite:"assembly", out_json:"<项目交付目录>/eval.json"
    })

读数：capture_rate / missed / false_positive / baseline_pass；assembly/reference 绿、core 缺依赖时 degraded 是正常。capture_rate 只代表合成缺陷集，不等于真实项目通过率。

## 多人协作时的复核

依[协作约定](../methods/team-and-comparison.md)划分写入范围。交接单保留接口版本、模型清单与实测，不以任务完成消息判定主件合格。主作者先检查主形和参考，再合入独立件并复测装配。用户要求独立分件时，合并只用于另存的导出副本。

- 需要门禁的交付仅以规定的 pass 放行；degraded 要补证据，不许当通过。
- 按约定留存清单、计量单位、对象范围、文件摘要、回执和限制说明。
- 非合并的 asm_export 若 gate 非 pass：文件会写出但 verdict=fail + warnings，不可直接当出厂件；合并导出门不过不写盘。
- 拓扑改动前先 txn.snapshot / gate_checkpoint；对象级 mark/revert 不含拓扑。

---

[整机接合](assembly-inspection.md) · [验收覆盖](../methods/audit-coverage.md) · [阅读地图](../foundation/README.md)
