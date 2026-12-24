---
id: render-jobs
kind: recipe
title: "长作业、渲染排期和序列检查"
applies_to: "计划长渲染、保存中间帧和检查采样质量"
not_for: "承诺固定耗时或把插帧当成原始渲染帧交付"
stability: draft
tags: ["render","animation"]
source: "R54 · HANDBOOK 670–741"
---

# 长作业、渲染排期和序列检查

只在用户要求的媒体和交付范围内选择工作方式。先小样，保留源帧，标注估时依据和画质限制。下面沿用 R54 的案例，帧率及性能数据仅作当次参考。

## 中断后如何恢复

**实测**：10 分钟渲染期间后端重启 ⇒ `blender_run(action="wait")` 回 `Error: terminated`，
作业变 `stale：pid 已不存在`。恢复前先核对进程与已落盘的帧。

**保留可复查的进度**
1. 输出按**帧号命名**落到固定 `outdir`（`seq_0001.png`）；
2. 续跑前核对工程修订、相机、输出设置、帧号和图像可解码性，仅跳过同版本的完整帧。
3. 自有脚本可提供重新渲染选项。旧案例中，
   实测 301 帧的视频补渲 1 帧用 **6 秒**，而不是重跑 10 分钟；
4. 每 N 帧 print 进度 + **实测 s/帧 + ETA**；ETA 用**已渲帧数**算，不要用循环序号算（续跑时后者会骗你）；
5. **草稿与终稿必须分目录**：否则"存在即跳过"会把 480p 草稿当成 1080p 成品帧；
6. **作业句柄归属要认清**：`blender_run(action="submit")` 回 **job id**，用 `blender_run(action="wait"|"collect")` 收；
   拿它去 DSH 的 `job_output` 会回 `unknown job`（两套注册表）。

## 用代表帧估算排期

**实测模型**（Cycles/OptiX + 降噪，138 件 / 191k 面，全件每帧都在动，RTX 4060 Laptop）：

| 分辨率 | 采样 | 秒/帧 |
|---|---|---|
| 1920×1080 | 64 | 1.78 |
| 1920×1080 | 128 | 2.00 |
| 1920×1080 | 256 | 2.50 |
| 1920×1080 | 320 | 2.45 |
| 3840×2160 | 320 | 9.71 |

**关键结论：一帧里约 60% 是固定开销**（场景求值 + BVH 重建 + 降噪 + PNG 写盘）。
所以 **"降采样省钱"几乎无效**（320 → 64 只省 30%），**真正的杠杆是帧数 = 时长 × 帧率**；
分辨率接近像素数线性（4K ≈ 3.8 × 1080p）。**排期前先花 1 分钟渲 3 帧实测，不要套用别人的数字。**

⚠ **`use_persistent_data` 在 Blender 5.2 挂在 `scene.render`，不在 `scene.cycles`。**
包在 `try/except` 里会**静默失败**（我连续失败 **26 次**才发现）——
**任何 setter 都不许静默失败，必须回读校验**：

```python
sc.render.use_persistent_data = True
assert sc.render.use_persistent_data is True, "没生效：属性可能在别的对象上"
```

## 光流插值的适用边界

**判据不是"我觉得能动"，是"每帧位移多少像素"**：

```
px_per_frame = 单件总行程_mm / (时长_s × 渲染帧率) ÷ (画面宽_mm / 画面宽_px)
此式只估计近似匀速平移的平均值。转动、透视和非匀速运动按实际投影测量。
```

实测（1080p，画面宽 ≈1450 mm 映射 1920 px）：最猛的件 **17 px/帧** ⇒ 10 fps 渲、30 fps 出。该样例只代表当次镜头。

**必须做真值对照才算验收**：让渲染器把**"插值帧对应的真实时间轴帧"单独渲出来**当 ground truth，逐像素比。

| 对比 | PSNR |
|---|---|
| 源帧直通（验证链路无损） | **51.6 dB** |
| **插值帧 vs 真值** | **40.1 / 40.4 dB** |
| 编码后解码帧 vs 源 PNG | 43.0 dB |

残余误差集中在**高频边缘的亚像素混叠**（导轨齿、防滑纹）；**调大搜索窗口无改善**（40.13 → 40.20 dB）
⇒ **这是低帧率采样的固有代价，不是参数问题，别再去调参**。3× 放大目视不可辨。

```bash
# 单镜头连续运动用 scd=none，别让场景切换检测误判成剪辑点
ffmpeg -start_number 1 -framerate 10 -i seq_%04d.png \
  -vf "minterpolate=fps=30:mi_mode=mci:mc_mode=aobmc:me_mode=bidir:vsbmc=1:scd=none" \
  -fps_mode cfr -frames:v 900 -c:v libx264 -preset slow -crf 15 -pix_fmt yuv420p out.mp4
```
> ⚠ ffmpeg 7：`-vsync vfr` 与 `-r` 冲突（报 `One of -r/-fpsmax was specified together a non-CFR`），改 `-fps_mode cfr`。
> ⚠ 时间轴要多留 3 帧，否则 30 fps 输出差 2 帧凑不满 30.000 s。

---

[画面边界](../methods/render-framing.md) · [版本差异](../methods/animation-api.md) · [阅读地图](../foundation/README.md)
