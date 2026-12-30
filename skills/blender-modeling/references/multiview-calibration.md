# 三视图标定（multiview calibration）

> 配套 `SKILL.md` **§0.6.1 三视图标定**；当前插件优先用 `img_calib`（多视图标定）与 `shapesolve_solve`（轮廓反推），本脚本作独立复算/盲测参考。用来回答三个很具体的问题：
> 1. **这张参考图能不能按"一个 px_per_mm"换算成毫米？**
> 2. 三张视图**能不能联立**（合并成一个比例）？
> 3. 跨深度的尺寸，误差到底有多大？
>
> 纯标准库（不需要 numpy / Blender），脚本自带 `--selftest`。

## 0. ★ 先纠正一个常见误解：正交 ⇏ 三视共享同一 px_per_mm

**正交只保证"每个视图内部"像素与毫米呈线性**（该视的 `s` 恒定、视内残差≈0）。
它**不推出**三视共享同一个 `px_per_mm` —— 三张图可以各自有不同的**出图比例 / 分辨率 / 裁剪**，
却都是严格正交。

**实测（本机 Blender 5.2.2，`world_to_camera_view` 直接量，无渲染）**：

| 视图 | ortho_scale | 1000mm 标尺的像素长 | px_per_mm | 视差探针（改深度 2m 引起的 x 位移） |
|---|---|---|---|---|
| front | 4.0 m | 480 px | 0.48 | **0.000 px** |
| side | 8.0 m | 240 px | 0.24 | **0.000 px** |
| top | 2.0 m | 960 px | 0.96 | **0.000 px** |

三个视差探针全为 **0 px** ⇒ 三视**都是严格正交**；而 `px_per_mm` 互差 **300%**。
⇒ **"三视必须共享同一 px_per_mm"是错的**。共享比例是一条**额外假设**（"三视出自同一张工程图 /
同一次渲染、同分辨率、同裁剪"），必须**单独声明并验证**，不能从正交性推出来。

**推论（直接决定怎么判）**：跨视互检要**换算成毫米再比**，不能直接比 `s`。
直接比 `s` 会把"三张图缩放不同"误判成"透视"，于是去改本来没问题的取点。

## 1. 什么时候用

| 场合 | 用不用 |
|---|---|
| 有正交多视图且能确认同一出图比例 | 先逐视校验，再用共享尺寸检查是否可合并 |
| 三视各来自不同来源（截屏 / 单独照片 / 缩放过的图） | ⚠ **逐视各自标定**，用共享尺寸互检；**不要**合并 |
| 只有一张图，或三张不是同一正交方向 | ⚠ 退回逐视标定（自有标尺 + 同深度同方向换算） |
| 透视照片或广角 | 先核实镜头畸变和透视。`img_rectify` 仅用于可标定的共面点。立体景物按 §9 的投影方法逐视核对 |

## 2. 怎么取点（每视 ≥3 个）

1. 每视在同一物理轴上取至少三个互异位置，尽量覆盖两端和中部。用有方向的已知横坐标 `u_mm` 与图上对应的像素列 `px` 配对。两者要同向。截过图仍须保持统一原点。只有已知线段长度时请改用插件 `img_calib` 的 `known_len`，别把长度和坐标混填。
2. 另取未参与拟合的真实尺寸，在至少两个能看清的视图量其像素跨度。例如正、侧共享高度，侧、顶共享长度。覆盖所有拟合视图。无共同依据的视图可以独立估计，不能硬合并。
3. 仅当来源能证明同一出图尺度时设 `same_scale_asserted` 为 `true`。脚本还会检查实测尺度与共享关系。下面是完整输入，三幅图的标尺均为 2 px/mm。JSON 属于本节脚本，插件的 `img_calib` 使用不同字段。

```json
{
  "views": {
    "front": {"image_width": 1200, "features": [
      {"u_mm": 0, "px": 100}, {"u_mm": 180, "px": 460}, {"u_mm": 400, "px": 900}]},
    "side": {"image_width": 1200, "features": [
      {"u_mm": 0, "px": 80}, {"u_mm": 120, "px": 320}, {"u_mm": 460, "px": 1000}]},
    "top": {"image_width": 1200, "features": [
      {"u_mm": 0, "px": 120}, {"u_mm": 210, "px": 540}, {"u_mm": 450, "px": 1020}]}
  },
  "shared": [
    {"name": "开口高度", "measure": {"front": {"px": 160}, "side": {"px": 160}}},
    {"name": "端点间距", "measure": {"side": {"px": 240}, "top": {"px": 240}}}
  ],
  "same_scale_asserted": true
}
```

## 3. 脚本

```python
#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""三视图标定（front / side / top）：逐视最小二乘解 px_per_mm + 跨视一致性互检。

用法
    python3 multiview_calib.py calib.json      # 读标定输入，出报告
    python3 multiview_calib.py --selftest      # 合成数据自检（见文末四例）

口径（★ 这一版修掉的核心误解）
  u_mm = 该标记在物体横轴上的已知有向坐标（mm）
  px   = 标记在参考图上的像素列。shared 内的 px 单独表示跨度
  模型 px = cx + s * u（s = px_per_mm，cx = u=0 落在的像素列）
  两点拟合残差恒为零。每视至少三个不同位置才检查线性。低残差仍不能证明正交。
  ★ 正交只保证**各视内部** px 与 mm 呈线性（视内残差≈0）。它**不**保证三视共享
    同一个 px_per_mm —— 三张图可以各自有出图比例 / 分辨率 / 裁剪，却都是严格正交。
    因此跨视互检必须换算成**毫米**再比（见 shared_dimensions），不是直接比 s。
"""
import json
import sys
from math import isfinite

RESID_TOL_PCT = 2.0   # 视内残差上限：>2% -> 该视内部非线性（有透视，或特征点量错）
SHARED_TOL_PCT = 3.0  # 同一物理尺寸由两视各自换算出的毫米值互差上限：>3% -> 两视互不相容
SAME_SCALE_TOL_PCT = 1.0  # 三视 px_per_mm 互差 ≤1% 才可视为"同一出图尺度"


def fit_view(features, image_width=None):
    """最小二乘解 px = cx + s*u。features=[{name,u_mm,px}, ...]（>=2 点）。"""
    pts = [(float(f["u_mm"]), float(f["px"])) for f in features]
    if not all(isfinite(v) for point in pts for v in point):
        raise ValueError("坐标必须为有限数")
    n = len(pts)
    if n < 2:
        raise ValueError("至少 2 个特征点才能定比例（给了 %d 个）" % n)
    mx = sum(p[0] for p in pts) / n
    my = sum(p[1] for p in pts) / n
    sxx = sum((u - mx) ** 2 for u, _ in pts)
    if sxx <= 0:
        raise ValueError("所有特征点在 u 上重合（sxx=0），定不出比例")
    sxy = sum((u - mx) * (p - my) for u, p in pts)
    s = sxy / sxx
    if s <= 0:
        raise ValueError("解出的比例 s<=0（像素与毫米反号？检查 u_mm/px 是否对得上）")
    cx = my - s * mx
    resid = [abs(p - (cx + s * u)) for u, p in pts]
    span = max(u for u, _ in pts) - min(u for u, _ in pts)
    resid_px = max(resid)
    resid_pct = (resid_px / (s * span) * 100.0) if span > 0 else 0.0
    return {"n": n, "s": s, "cx": cx, "sxx": sxx, "span_mm": span,
            "resid_px": resid_px, "resid_pct": resid_pct,
            "pp_offset_px": (None if image_width is None else cx - float(image_width) / 2.0),
            "per_point_px": [round(r, 3) for r in resid]}


def same_scale(fits):
    """三视 px_per_mm 是否可视为同一出图尺度（这是**额外假设**，不是正交的推论）。"""
    ss = [f["s"] for f in fits.values()]
    if not ss or min(ss) <= 0:
        return None, None
    spread = (max(ss) - min(ss)) / min(ss) * 100.0
    return (spread <= SAME_SCALE_TOL_PCT), spread


def shared_check(fits, shared):
    """跨视互检：同一物理尺寸由各视**各自**的 s 换算成毫米，再看是否互相吻合。

    shared = [{"name": "全高", "measure": {"front": {"px": 812.0}, "side": {"px": 150.0}}}, ...]
    """
    rows, bad = [], []
    for item in (shared or []):
        name = item.get("name") or "?"
        vals = {}
        for vname, m in (item.get("measure") or {}).items():
            if vname not in fits:
                continue
            span = float(m["px"])
            if not isfinite(span) or span <= 0:
                raise ValueError("共享跨度必须为有限正数")
            vals[vname] = span / fits[vname]["s"]
        if len(vals) < 2:
            rows.append({"name": name, "mm": vals, "disagree_pct": None,
                         "note": "只在 1 个视里给了量测 -> 无法互检"})
            continue
        lo, hi = min(vals.values()), max(vals.values())
        d = (hi - lo) / lo * 100.0 if lo > 0 else float("inf")
        rows.append({"name": name, "mm": {k: round(v, 2) for k, v in vals.items()},
                     "disagree_pct": round(d, 3)})
        if d > SHARED_TOL_PCT:
            bad.append("共享尺寸「%s」两视换算互差 %.2f%% > %.1f%%（%s）"
                       % (name, d, SHARED_TOL_PCT,
                          "; ".join("%s=%.1fmm" % (k, v) for k, v in vals.items())))
    return rows, bad


def combine(fits):
    """各点像素噪声等方差的假设下，以 sxx 作为各视相对权重。"""
    wsum = sum(f["sxx"] for f in fits.values())
    if wsum <= 0:
        raise ValueError("合并权重为 0")
    return sum(f["s"] * f["sxx"] for f in fits.values()) / wsum


def report(data):
    views = data.get("views") or {}
    if not views:
        raise ValueError("输入里没有 views")
    fits, bad = {}, []
    for name, v in views.items():
        f = fit_view(v.get("features") or [], v.get("image_width"))
        fits[name] = f
        if len({float(p["u_mm"]) for p in v["features"]}) < 3:
            bad.append("%s 少于三个独立位置，只能初估比例" % name)
        if f["resid_pct"] > RESID_TOL_PCT:
            bad.append("%s 视内残差 %.2f%% > %.1f%%（该视图内部非线性：不是正交投影，"
                       "或特征点量错了）" % (name, f["resid_pct"], RESID_TOL_PCT))

    rows, shared_bad = shared_check(fits, data.get("shared"))
    bad += shared_bad

    is_same, spread = same_scale(fits)
    asserted = data.get("same_scale_asserted")

    L = ["=== 逐视最小二乘（px = cx + s*u）===",
         "view     n  px_per_mm   mm_per_px  零点偏移px   残差px   残差%    跨度mm"]
    for name in sorted(fits):
        f = fits[name]
        pp = "-" if f["pp_offset_px"] is None else ("%+.1f" % f["pp_offset_px"])
        L.append("%-8s %d  %9.6f  %9.4f  %10s  %7.3f  %6.3f%%  %8.1f"
                 % (name, f["n"], f["s"], 1.0 / f["s"], pp, f["resid_px"], f["resid_pct"], f["span_mm"]))
    L.append("")
    L.append("=== 三视 px_per_mm 一致性（注意：这是**额外假设**，不是正交的推论）===")
    L.append("  各视 px_per_mm: " + ", ".join("%s=%.6f" % (k, v["s"]) for k, v in sorted(fits.items())))
    L.append("  互差 = %s" % ("-" if spread is None else "%.2f%%" % spread))
    if is_same:
        L.append("  -> 三视 px_per_mm 互差 ≤ %.1f%%：**可以**视为同一出图尺度（如同一张工程图 / "
                 "同一次正交渲染）" % SAME_SCALE_TOL_PCT)
    else:
        L.append("  -> 三视 px_per_mm 互差 > %.1f%%：**不共享同一比例**。这**未必**是透视 ——"
                 % SAME_SCALE_TOL_PCT)
        L.append("     三张图可以各自有出图比例 / 分辨率 / 裁剪，却都严格正交（实测：三视视差全为 0px，"
                 "px_per_mm 却是 0.48 / 0.24 / 0.96，差 300%）。")
        L.append("     处置：**逐视各自标定、各自换算**，再用下面的共享尺寸互检 —— 不要用一个联合比例硬套三视。")
    L.append("")
    if rows:
        L.append("=== 跨视互检（换算成毫米再比，与出图比例无关）===")
        for r in rows:
            mm = r["mm"]
            L.append("  %-10s %s   互差 %s"
                     % (r["name"], ", ".join("%s=%.1fmm" % (k, v) for k, v in sorted(mm.items())),
                        "-" if r["disagree_pct"] is None else "%.2f%%" % r["disagree_pct"]))
    else:
        L.append("=== 跨视互检：输入里没给 `shared` ===")
        L.append("  没有共享尺寸就只能做视内自检 —— 三视之间**无法**互相证明。")
        L.append("  至少给一条在两个视图里都能量到的真实尺寸（如全高 / 总长），否则结论只能是 unresolved。")
    L.append("")

    links = [set(row["mm"]) for row in rows if row["disagree_pct"] is not None]
    covered = {next(iter(fits))}
    for _ in range(len(fits)):
        for group in links:
            if group & covered:
                covered.update(group)
    if bad:
        L.append("=== 结论：不通过，先复核取点、投影和标尺 ===")
        L.extend("  x " + reason for reason in bad)
    elif len(fits) < 2 or covered != set(fits):
        L.append("=== unresolved：共享尺寸不足以连接全部视图，保留逐视估计 ===")
    elif not is_same:
        L.append("=== 各视缩放不一致，仅逐视换算。同尺度声明不能覆盖测量冲突 ===")
    elif asserted is not True:
        L.append("=== unresolved：缺少同尺度来源确认，仅逐视换算 ===")
    else:
        s = combine(fits)
        L.append("=== 结论：所测特征满足联立条件，仍需核实投影 ===")
        L.append("  联合 px_per_mm = %.6f（1 px = %.4f mm），按各视 sxx 加权" % (s, 1.0 / s))
        L.append("  依据：比例、共享尺寸、视内残差均在本脚本阈值内，且已确认来源。")
    return "\n".join(L)


# ------------------------------------------------------------------ selftest
def _synth(base_s=0.15, cx=960.0, width=1920, us=(0.0, 4600.0, 9830.0),
           view_k=None, in_view_drift=0.0, drift_view="front",
           shared_mm=2000.0, shared_px_override=None):
    """合成标定输入。

    view_k      = {视名: 该视的**整体出图比例系数**}
    shared      = 一条在两个视图里都能量到的真实尺寸（默认 2000mm）
    shared_px_override = {视名: 覆盖该视里这条尺寸的像素值}（用来造"量错 / 不一致"）
    """
    view_k = view_k or {}
    out = {"views": {}, "shared": [], "same_scale_asserted": True}
    for name in ("front", "side", "top"):
        k = float(view_k.get(name, 1.0))
        feats = []
        for i, u in enumerate(us):
            drift = 1.0 + (in_view_drift * (u / float(us[-1])) if name == drift_view else 0.0)
            feats.append({"name": "f%d" % i, "u_mm": u, "px": round(cx + base_s * k * drift * u)})
        out["views"][name] = {"image_width": width, "features": feats}
    # 共享尺寸在 front / side 两视各量一次（各视按自己的出图比例画出来）
    meas = {}
    for name in ("front", "side"):
        k = float(view_k.get(name, 1.0))
        px = base_s * k * shared_mm
        if shared_px_override and name in shared_px_override:
            px = shared_px_override[name]
        meas[name] = {"px": round(px, 3)}
    # 用第二条独立跨度连接顶视，避免无证据地带入顶视比例。
    edge = {v: {"px": base_s * float(view_k.get(v, 1.0)) * 900.0} for v in ("side", "top")}
    out["shared"] = [{"name": "共享尺寸", "measure": meas}, {"name": "另一跨度", "measure": edge}]
    return out


def _selftest():
    cases = [
        ("A 三视同尺度（应通过并联立）",
         _synth(view_k={"side": 1.004, "top": 0.997}), "联立"),

        ("B 视内透视（front 比例随 u 漂移 15% -> 视内残差红）",
         _synth(in_view_drift=0.15), "视内残差"),

        ("C 三视出图比例不同但都是正交（side 0.5× 且它的标尺同步缩小）"
         " -> 应判「不共享比例，但逐视标定可用」，**不再**误判透视",
         _synth(view_k={"side": 0.5, "top": 0.75}), "逐视"),

        ("D 出图比例不同 + 共享尺寸互差 6%（真的对不上）-> 跨视互检红",
         _synth(view_k={"side": 0.5, "top": 0.75},
                shared_px_override={"side": 0.5 * 0.15 * 2000.0 * 1.06}), "互差"),
    ]
    got = {}
    for title, data, key in cases:
        r = report(data)
        print("######## " + title + " ########")
        print(r)
        print()
        got[title[0]] = (r, key)
    ok_a = "联合 px_per_mm" in got["A"][0]
    ok_b = ("视内残差" in got["B"][0]) and ("不通过" in got["B"][0])
    # C：三种可接受措辞之一，且必须**不**判"不通过"
    ok_c = (("逐视各自标定" in got["C"][0]) or ("逐视换算" in got["C"][0])) \
        and ("不通过" not in got["C"][0])
    ok_d = ("互差" in got["D"][0]) and ("不通过" in got["D"][0])
    partial = _synth()
    partial["shared"] = partial["shared"][:1]
    misuse = [dict(_synth(), shared=[]),
              dict(_synth(view_k={"side": 0.5, "top": 0.75}), same_scale_asserted=True),
              _synth(us=(0, 4000)), partial, dict(_synth(), same_scale_asserted=False),
              dict(_synth(), views={"front": _synth()["views"]["front"]})]
    guards = ["联合 px_per_mm =" not in report(case) for case in misuse]
    good = ok_a and ok_b and ok_c and ok_d and all(guards)
    print("联立误用防护", sum(guards), "/", len(guards))
    print("SELFTEST %s  (A 联立 / B 视内残差红 / C 分尺度逐视可用 / D 跨视互检红)  "
          "A=%s B=%s C=%s D=%s" % ("PASS" if good else "FAIL", ok_a, ok_b, ok_c, ok_d))
    return 0 if good else 1


def main(argv):
    if "--selftest" in argv:
        return _selftest()
    if len(argv) < 2:
        print(__doc__)
        return 2
    with open(argv[1], "r", encoding="utf-8") as fh:
        data = json.load(fh)
    print(report(data))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
```

跑法：

```bash
python3 multiview_calib.py calib.json     # 出报告
python3 multiview_calib.py --selftest     # 合成数据自检：A 联立 / B 视内残差红 / C 分尺度逐视可用 / D 跨视互检红
```

## 4. 标定脚本的默认诊断阈值（项目公差另记）

| 判据 | 阈值 | 含义 | 处置 |
|---|---|---|---|
| 视内残差 | **> 2%** | 所用点不满足单一线性比例，检查透视、畸变或误标 | 先逐视核实再量 |
| 共享尺寸互差（换算成 mm 后） | **> 3%** | 两视对**同一条真实尺寸**给出的毫米值对不上 ⇒ 两视互不相容（其中一视非正交 / 标尺取错 / 尺寸量错） | 不要联立；逐视换算并标 `unresolved` |
| 三视 px_per_mm 互差 | **> 1%** | 三视**不共享同一出图尺度** | **不等于透视** —— 逐视各自标定即可；只有当你另有"同尺度"依据时才合并 |
| 零点偏移 `cx − 图宽/2` | 参考 | 反映所选坐标零点与画面中心的差。不能据此推出相机主点位置 | 复查取点 |

⚠ **`s` 互差超限 ≠ 判透视**。这是本文件最重要的一条口径修正：
老写法把"三视 px_per_mm 不一致"直接读成"非正交/透视"，于是去怀疑取点、去重标定，
**而真正的原因是三张图缩放不同**。正确的分工是：
视内残差只检查采样点与线性尺度的一致性，无法证明整张照片正交。共享尺寸用于跨视互检，`s` 互差用于判断能否合并尺度。

各视均通过、共享尺寸相符且有相同出图尺度的证据时，才考虑联合比例。若各视缩放不同，即便人为声明同尺度也须先纠正冲突。保留每视原始标尺、像素坐标及诊断结果。

## 5. ★ 跨深度的误差**不是**固定 ±5%

老写法把"跨深度尺寸"的公差一律放宽到 **±5%**。这是没保证的 —— 透视下比例随深度按 `1/z` 变化：

```text
err ≈ Δz / (D + Δz)            # D = 相机到近处标尺的距离，Δz = 两点之间的深度差
```

**实测（本机 Blender 5.2.2，`world_to_camera_view` 直接量，D = 8 m）**：

| 深度差 Δz | 实测 px_per_mm | 相对近处比例误差 | 解析式 Δz/(D+Δz) |
|---|---|---|---|
| 0 m | 0.295139 | 0.00% | 0.00% |
| 0.25 m | 0.286195 | **−3.03%** | −3.03% |
| 0.5 m | 0.277778 | **−5.88%** | −5.88% |
| 1.0 m | 0.262346 | **−11.11%** | −11.11% |
| 2.0 m | 0.236111 | **−20.00%** | −20.00% |
| 3.0 m | 0.214646 | **−27.27%** | −27.27% |

⇒ 8 m 机位下**只跨 0.5 m 深度就已经超出 ±5%**；跨 3 m 时误差 **−27.3%**。
解析式与实测逐行吻合到小数点后两位，可以直接当公式用。

**纪律**：

1. 对平行于成像面、深度从 D 变为 D+Δz 的等长线段，`Δz/(D+Δz)` 估计相对缩短量。倾斜、畸变和取点误差另计。
2. 估不出 `D` 或 `Δz` ⇒ 该尺寸记 **`unresolved`**，不要顺手写个"±5% 应该够"；
3. 想要真按比例量 ⇒ 让被测特征与标尺**同深度**，或对参考图做**真正的相机标定**（内参 + 外参）；
4. 单应校正（`img_rectify`）只解决**一个平面**，见 §6。

## 6. ★ 单应（`img_rectify`）只校正"取点那个平面"

四点单应对**恰好落在取点那个物理平面**上的点严格成立；离开这个平面的点**误差随深度迅速放大**。

**实测（本机 Blender 5.2.2；在 z=0 平面上取 4 角点拟合单应，再用它去映射同一物体的其他点）**：

| 点离开 z=0 平面的距离 | 最大误差 | 折算到该机位（1 m ≈ 190 px） |
|---|---|---|
| 0 m | **0.000 px** | 0 mm |
| 0.05 m | 9.906 px | **52 mm** |
| 0.20 m | 40.194 px | **211 mm** |
| 0.50 m | 103.464 px | **543 mm** |

**纪律**：

1. **平面参考**（图纸翻拍、标定板、贴平的贴纸、平铺在地面的标定框）⇒ 单应完全正确，放心用；
2. **立体物**（车 / 人 / 建筑）⇒ 单应只保证**那个平面**（比如车侧面整体外框所在的平面）是对的；
   车身离这个平面越远的特征（轮眉外扩、翼子板弧度、A 柱前倾）误差越大；
3. 所以四点必须是**同一平面上的真实矩形**，并且**量测只取靠近那个平面的特征**；
4. 要整个立体物都准 ⇒ 走真正的相机标定（内参 + 外参）或多视几何，**不是**单应；
5. 强斜视会把取点误差放大（§6.3 的 543 mm 就是这么来的）—— 先用 `img_scan` 看清轮廓再取点。

## 7. 自证：怎么知道标定是对的

- **有真值时**：自己用正交相机渲的图，`px_per_mm = 渲染宽度px / ortho_scale_mm`
  （`bpy.context.scene.camera.data.ortho_scale`）—— 拿它对拍脚本给出的值，目标误差 **≤1%**。
  ★ 注意这条只在**同一个正交设置**下成立；换 `ortho_scale` 或换分辨率，`px_per_mm` 就变（§0 实测表）。
- **没真值时**：留一个已知尺寸**不参与**拟合，用它做盲测；盲测偏差 >2% 就说明这张图不能按比例量。
- **跨视自证**：给一条共享尺寸（§2 第 3 条），看两视换算出的毫米值互差是否 ≤3%。

## 8. 怎么验（一句话）

`--selftest` 同时复查六种不应联立的输入。四个合成用例分别给出 **A 联立 / B 视内残差红 / C 分尺度逐视可用 / D 跨视互检红**
（末行 `SELFTEST PASS`）；真图上：正交三视若同尺度则联合比例与渲染真值误差 ≤1%，
若各视缩放不同则保留逐视换算。

<a id="landmarks"></a>
## 9. 同一视图的关键点复核

当轮廓重合但把手、孔、灯角、窗框、五官或旋钮仍可能偏移时，记录对应的关键点。**先在原参考上定点，再看候选**。标志点应能通过形状唯一指认，例如铰链圆心、缝线交点、口沿与中心线的交点。不要把反光点当作固定的几何点。轮廓切点会随视角变化，必须重新在各自投影中取点。

每视一份 `view_key=(视图编号, 原图宽, 原图高, 投影与裁切记录编号)`。最后一项关联保存的投影类型、相机内外参、根变换基准、像素宽高比、渲染比例和裁切记录。先检验实际视图相符，再传相同编号。代码只比较记录，无法自行识别照片的镜头。原点为图像左上边界，右下边界为 (W,H)，第一个像素中心是 (0.5,0.5)。

以下为独立的标准库复算片段。输入已核对的对应点、各点容差及本视图的参考跨度。用图纸公差投影值或**事先记录**的像素定位误差设容差。设为 `None` 表示只量不判。不可见点保留在目标清单里并标空，不删除难点。每张参考各算一次，不把相机拟合点和留出点混在一起。

```python
from math import hypot, isfinite

def landmark_errors(view_key, candidate_key, reference, candidate, span_px, tolerance_px):
    if view_key != candidate_key or len(view_key) != 4:
        raise ValueError("视图、投影或裁切记录不一致")
    view, w, h, setup = view_key
    if not (view and setup and w > 0 and h > 0 and reference and
            isfinite(span_px) and span_px > 0):
        raise ValueError("缺画布、关键点或有效的参考跨度")
    def point(p):
        if p is None:
            return None
        x, y = map(float, p)
        if not (isfinite(x) and isfinite(y) and 0 <= x <= w and 0 <= y <= h):
            raise ValueError("坐标越界或非有限值，请先检查画布")
        return x, y
    rows, unknown, outside = [], [], []
    for name, p in reference.items():
        p, q = point(p), point(candidate.get(name))
        if p is None or q is None:
            unknown.append(name)
            continue
        dx, dy = q[0] - p[0], q[1] - p[1]
        distance = hypot(dx, dy)
        tol = tolerance_px.get(name)
        if tol is not None:
            if not isfinite(tol) or tol < 0:
                raise ValueError("无效容差")
            if distance > tol:
                outside.append(name)
        else:
            unknown.append(name)
        rows.append(dict(name=name, dx_px=dx, dy_px=dy, error_px=distance,
                         span_pct=100 * distance / span_px, tolerance_px=tol))
    rows.sort(key=lambda row: row["error_px"], reverse=True)
    return dict(view=view, measured=len(rows), required=len(reference), rows=rows,
                worst=rows[0] if rows else None, outside=outside, unresolved=unknown,
                state="outside" if outside else "unresolved" if unknown else "within")

# 同一相机的音箱正面，外壳和指示灯都未移动，偏差发生在旋钮。
key = ("speaker_front", 1000, 800, "ortho_01_full")
ref = {"knob": (720, 450), "led": (800, 300)}
obs = {"knob": (732, 445), "led": (800, 300)}
result = landmark_errors(key, key, ref, obs, 800, {"knob": 3, "led": 2})
assert result["outside"] == ["knob"] and result["worst"]["error_px"] == 13
```

例中旋钮右偏 12 px、上偏 5 px，误差长度为 13 px，占参考跨度的 1.625%。先核对模型里的旋钮轴线与前板安装孔，再把该组特征往图中左下修。只有已知同平面尺度时才换算毫米。`within` 仅表示列出的点在各自公差内。缺失的可见部件另判缺件，不能用 `None` 隐去。把 `outside`、`unresolved`、`measured/required` 与最差点同时报告。

### 9.1 从 Blender 获取候选点

适用于完整画布、方形像素、未经过镜头畸变或合成变换的透视与正交相机。下例读取世界坐标。局部点先用求值后的 `matrix_world` 变换。使用同一帧求值，点应来自实际成品网格、轴心或已绑定的特征标记。先用深度图、可见性检查或原位叠图剔除被挡点，投影函数本身不检测遮挡。

```python
from bpy_extras.object_utils import world_to_camera_view
from mathutils import Vector

def project_point(scene, camera, xyz, canvas):
    r = scene.render
    if (camera.data.type not in {"ORTHO", "PERSP"} or r.use_border or
            r.pixel_aspect_x != r.pixel_aspect_y or r.resolution_percentage != 100 or
            tuple(canvas) != (r.resolution_x, r.resolution_y)):
        raise ValueError("需同尺寸完整画布、方形像素和 100% 输出")
    q = world_to_camera_view(scene, camera, Vector(xyz))
    if not (camera.data.clip_start <= q.z <= camera.data.clip_end and
            0 <= q.x <= 1 and 0 <= q.y <= 1):
        return None
    return q.x * canvas[0], (1 - q.y) * canvas[1]
```

当几何位置正确而投影点在图外，记录越界与画布信息，先检查机位和裁切。使用留出点时避免再用这些点调相机。若已据此改形，须标记它已参与调整。

### 9.2 把偏差变成一次可核实的修改

沿用音箱例。假设前板位于 XY 平面，相机从 +Z 正交看向原点，画面向右对应 +X，向上对应 +Y，1000 像素宽正好覆盖 1000 mm。旋钮中心在 (232, −45) mm，测得 Δx=12 px、Δy=−5 px。保持机位和指示灯不动，旋钮组件在板面平移 (−12, −5) mm，中心变为 (220, −50) mm。复投影应落到 (720, 450) px。真实作品同时检查安装孔、背后轴线和面板余量。若轴线属于锁定尺寸，先恢复该约束再查视图。

上面的一步换算仅用于已标定、同向的正交平面。斜视或透视时把对应像素的视线与已知安装面求交，或联合不同机位求解。没有深度依据时保留不确定性，不能用图上的像素差直接平移三维物件。

<a id="registration"></a>
## 10. 照片叠图与独立分件复核

### 10.1 先判定这对图能不能量

- **同机位原图**。两图同一投影、像素画布和裁切时选 `fixed`，不移动、不缩放。相机参数变化、参考姿态不同或版本混杂时先记 `diagnostic`，不能宣布修形完成。
- **相同投影但画布不同**。选同一侧、相同物理平面的两个稳定点做等比对齐。车用同侧前后轮心，柜体用两个固定铰点，音箱可用两个安装孔中心。两点间距要明显大于标注不确定度。不要拿拟合的点证明尺寸已经准确。用独立点检查座舱、孔口或部件，标尺及实际尺寸另验。
- **不同投影**。镜像、旋转、平移、缩放不能把透视摄影变成正交视图。若拍摄角度不一致，先匹配相机。仍有视差时只把叠图用于定位，不能按叠图把相应部位压扁或拉长。车门开闭、前后版本、方向和配件状态也要逐项核实。
- **缩放检查**。记录裁切框与输出尺寸。裁切后 W×H 要适配 w×h 的显示框，按 `s=min(w/W,h/H)` 等比缩放，居中补边或按锚点平移，不能直接拉满。例如将 1770×490 压到 906×245 时，横纵比例相差约 2.37%。保持高度 245 时内容宽 885，剩余 21 px 分给两侧。若按 906 定宽，高度约 251，不能再强压到 245。原始图和诊断叠图都要保留。
- **实际落点**。所有点在声明的画布上量。优先存原图边界坐标。镜像在连续坐标中为 `x'=W−x`，像素数组索引才用 `W−1−i`。先镜像再裁切与先裁切再镜像的原点不同。记录变换顺序，禁止把文字、加油口或一侧专有装饰当成镜像共用特征。

### 10.2 随包检查工具

`references/shape-check.mjs` 是本地只读 Node.js 辅助脚本，输入为人为确认过的点和检查记录。它不访问外网，不运行模型脚本，不修改工程。示例使用 Node.js 24。先把路径定位到本次加载的 Skill 资源目录，再在已授权的命令环境运行。下列路径相对于该目录。

```text
node references/shape-check.mjs --self-test
node references/shape-check.mjs --example
node references/shape-check.mjs <本次作业的量测记录.json>
```

没有 Node.js 时用 §9 逐视复算并人工核对下表。不要为了运行检查器更改用户系统环境。另存工作区 JSON 时用 UTF-8。文件名包含空格要加引号。工具也可用 `-` 从标准输入读 JSON。示例故意留了失败点，不能用它作验收证据。

| 字段 | 填写要求 |
|---|---|
| `example` | 真正完成本次实测并替换示例内容后设 `false`。先按需求列齐应检视图、部件与特征，不得删掉测不准的行 |
| `views[].id / evidence` | 唯一视图名，原参考、检查样和对应机位的标识或文件名。每个方向独立记一行 |
| `refSize / modelSize` | 两张输入画布的 [宽,高]，单位 px。按 §9 取左上边界为零点 |
| `projection / stateMatched` | 已核实投影可比才写 `matched`，未核实时写 `diagnostic`。只有版本、左右与姿态适合本组点时才能将 `stateMatched` 设为 `true` |
| `mode / mirrorRef / resizes` | `fixed` 时同画布、无镜像、`anchors:[]`。`similarity` 按两点等比对齐，允许显式镜像。`resizes` 逐项列出参考或候选经历的缩放，如 `[{"from":[1770,490],"to":[906,245]}]`。无缩放填 `[]`。该字段仅检查历史变形，分辨率变化要先换算点坐标，不能指望脚本二次换算 |
| `anchors / checks` | 两数组每行有唯一 `key` 和 `ref / model` 二维点。仅 `similarity` 需要恰好两个锚点。`checks` 为独立点，另给 `tolPx`，使用候选画布像素。无容差或未知点填 `null`。镜像时只把确认对称的锚点和检查点标为 `symmetric:true`，非对称件另用原图 |
| `parts[].id / objects / proof` | 分件表的部件名、终稿真实对象名数组、隐藏或剖面证据位置。一个独立件可有多个对象。两个独立部件复用同一对象名会被标出。清单还须和重开后的工程核对 |
| `separate / opening` | 是否要求独立编辑，是否需验证开口或凹陷。两项均为布尔值。按原物设置，不把实心部件强行打孔 |
| `shape / hide / depth` | `shape` 是去涂装后的结构核对。`separate:true` 时需要 `hide`。`opening:true` 时需要 `depth`。实际记录 `pass / fail / unknown`，不要根据名字、对象数量或图层存在推断通过 |

**读结果。** `transform.matrix` 将参考边界坐标映射到候选，`dx/dy` 为候选减目标。`fixed` 保留原位偏差。`similarity` 只能看锚点以外的相对位置。`diagnosticOnly` 时数值仅辅助排查，不作为几何返工依据。检查 `required / measured`、`worst`、`missing`、`failed` 和 `gaps`，切勿只看最高分或均值。

退出码 0 为 `reviewable`，仅说明已声明的记录可以继续做最终判断。2 为 `rework`，已声明的可比测点超差或结构有明确问题。3 为 `unresolved`，对照无效或证据缺失。1 表示输入格式错误。若同时有缺陷和未核项，两类都要处理。工具无法识别虚假输入、漏列部件、失效相机声明和伪造的证据路径。实际图、可编辑工程检查与插件验收仍须独立完成。

<a id="pixel-grid"></a>
### 10.3 Alpha 2 比较前的画布检查

`vision_compare` 先检查两张输入图的像素宽和高，随后才裁 ROI、运行 ECC 或 ORB。给 ROI、改对齐方法、只看长宽比都无法解决尺寸不同。先读两张原图实际宽高。若投影、取景和状态可比，另存独立的等比检查副本。保留原图和变换记录，绝不覆盖成品或拉伸轮廓。

- 例：参考 1000×812，主图 1600×1299，灰模 1400×1137。分别运行 `node references/shape-check.mjs --canvas 1000x812 1600x1299` 和 `node references/shape-check.mjs --canvas 1000x812 1400x1137`。`nativeSizeMatch=false` 时按 `scale` 统一缩放到 `content`，再按 `padLTRB` 左、上、右、下补边。脚本只计算尺寸，需实际生成副本并回读像素尺寸。两张示例按各自单一比例四舍五入都得到 1000×812。
- 检查副本必须保留原始构图。需要补边时只比较共同有效区域，排除补边像素。如果裁切或投影本身不匹配，先重取相机，无法匹配则仅给定性诊断。标尺和点位同步换算，使用各自原图记录保留精度。
- `tool_result` 成功不保证 `vision_compare` 成功。读业务的 `ok`、`verdict`、错误码、配准方法和变换。`vision_input_invalid` 应先检查原始宽高。留一份未配准结果，禁止将自动对齐后的高 IoU 当作整机还原率。
- 浅色白模加白底、透明玻璃、发光屏幕、反射及阴影都可能破坏阈值前景。先目视对照前景掩膜是否漏掉机壳、把手或孔洞。失效时改用同机位的透明轮廓或平面分件色图，分开比较外形、开口和印刷。如果参考没有可核实的掩膜，报告点位与截面偏差，不报假精度。

### 10.4 开口记录与功能要求

每个开口写清用途。`opening:true` 时 `kind` 填 `through`（必须贯穿的安装孔或通路）、`recess`（盲腔）、`window`（显示、玻璃或透明窗口）或 `decorative`（有依据的装饰）。不确定时用 `unknown`，保留未核实状态。旧记录缺用途时不要自动沿用通过结论。

- 贯穿件在 `depth` 记录零件本体检查，再给装配证据，例如 `"assembly":{"required":5,"free":4,"blocked":1,"proof":"局部剖面 B，记录第 3 条命中的对象"}`。它表示**同一条通路**的五个预定内部探针。仅在已知需要畅通的有效截面内取点，不把靠近孔缘的实体算作遮挡。探针不足为未核实，确证受阻时返工。不同孔分行，不能用几个畅通的孔抵消另一个被挡孔。
- 显示窗口给 `"window":{"front":"pass","oblique":"pass","proof":"正面四角和斜侧边界图"}`。按 `pass / fail / unknown` 报真实结果。开口和显示内容分层建时，既查框内漏空，也查框外溢出。装配中确有盖板、膜片或防尘塞时按实际状态查，切勿为了通过通孔测试拆掉原物本就有的结构。

### 10.5 按部件声明必测项

在每个 `parts[]` 的 `require` 里列出本件实际需要的字段，例如 `["visibility","mount"]`。先定适用范围再量。列入 `require` 却缺少记录会判未核实。以下各项均带非空 `proof` 引用实测记录，示例数字仅示范格式，按本次参考、结构容差和用户范围替换。工具检查记录的一致性，不读取 Blender 工程。

| 字段 | 示例字段内容（另附 proof） | 判定 |
|---|---|---|
| `visibility` | `{"tested":20,"counted":20,"unexpected":2}` | 计划覆盖、可判定、意外遮挡点数。目标单件未命中或无法确认透光不能计入可判定数。按各轮或各区分别填表，意外遮挡须返工 |
| `mount` | `{"required":3,"maxMm":2,"gapsMm":[0.2,0.4,3.1]}` | 按设计基准记录每个安装位到规定接触带的绝对偏差。漏项未核，超差返工。不同规格分开核 |
| `framing` | `{"marginsPx":[16,24,8,12],"clippedDepth":false}` | 每个完整视图一行，按左、右、上、下。负余量或深度裁切须返工。若同件多机位，把最差余量按边合并，另存逐机位记录 |
| `profile` | `{"tipsOnly":false,"sections":[{"key":"瓣中宽_px","target":60,"measured":58,"tol":4}]}` | 严格区分已用于塑形的端点和独立检查截面。只量尖端、缺容差或缺中间截面时不能宣布已通过 |

绝对深度未标定时不要填虚构毫米阈值。颜色阈值推定的白花间隙只作筛查，图像与几何证据一致后才把对应边界作为正式检查项。完整视图的取景检查和局部的显示窗溢出是不同问题，两者都适用就都要查。

### 10.6 拓扑、支承与连通数量

每个要检查的 `parts[]` 在 `require` 中声明适用字段，所有字段均带非空 `proof`。这些是记录检查，不会自动打开工程。`nativeState` 须来自本件本次原生检查。下面数字是字段示例，不能直接当项目容差。

| 字段 | 除 proof 外的输入 | 判定 |
|---|---|---|
| `topology` | `{"analyzed":true,"total":4,"same":0,"cross":4,"filtered":0,"nativeState":"fail"}` | 取自零过滤的分岛自交检查。`same` 为同一连通岛，`cross` 为不同岛，须与 `total` 一致。原生失败不能被备注抹去。确认跨岛穿透时填 `crossDisposition:"unintended"`，不确定的保留复核 |
| `contact` | `{"support":"Deck","required":2,"signedGapsMm":[0.02,-0.05],"maxGapMm":0.1,"maxPenetrationMm":0.1}` | 按指定支承面法向量测，覆盖所有预定支点，分别核对允许的正间隙与负嵌入。装饰悬浮和拆解状态按设计审查，不套用落地判据 |
| `components` | `{"expected":1,"actual":5}` | 只有参考或结构明确要求连通块数量时才声明。按求值网格数岛，不能按对象数或材质槽数填报 |

对同一批输入，先声明必查范围，再看实际覆盖。`reviewable` 只表示声明过的检查记录没有拦截项，无法证明没有漏列部件。

### 10.7 从原始成图定位几何缺口

一辆跑车的十个车身截面窗口都没有漏点，但后斜视尾灯上方仍有黑口。按原相机回查，270 个采样中 180 个先碰到内衬，24 个先碰到座舱隔板，204 个点连成一片。前铲同样有暗块，首命中却是实际的端板。前者要补外皮，后者应重新塑形。先定位物体，再决定改哪一件。

1. **保留机位与画布。** 记录工程摘要、帧、实际成图相机和 PNG 最终尺寸。检查灯角、镜座、仪表开口或薄壁交界时，回到模型的原始整幅彩色图与灰模。放大裁片、照片或排版图上的坐标须先还原为原始渲染像素。外部照片标定另做。不要把反射高光或黑色像素直接判作缺面。
2. **把可疑小窗圈在预期外皮内。** 帮助有 `assembled.camera_checks` 时，在装配请求内增加窗口数组。每项给唯一 `id`、真实 `camera`、`size=[宽,高]`、`box_px=[左,上,右,下]`、首命中允许的 `objects` 和本次可容许的 `max_bad`。左上为零，右和下不计，采像素中心。`step_px` 默认 1。按需要给出采样格四连通失败上限 `max_cluster` 和沿相机光轴的 `depth_mm=[近,远]`。光轴深度不等于射线长度。目标应按结构选，透明罩仍会遮住内件。窗口若跨越设计开口、背景或轮廓，先拆分，保留负形。渲染排除的物件仍可能出现在几何射线中。检查按静态视口求值，不支持剪裁画布、非方形像素和全景相机。
3. **逐层查证。** 返回的 `first` 给出物体计数，`examples` 保留异常像素、世界点和深度，`failed_clusters` 记录最大连片范围。`max_reprojection_px` 是同一相机的回投偏差，不是实拍误差。把内衬首命中点当作透过缺口后的落点，沿相邻外皮边界找真正的补面位置。灰模、侧前与侧后再看一次，防止补片遮掉风道和灯。重开后复测同窗，并把跨距缩小或错开采样复核。一个采样点不等于一个像素面积。首命中正确也不证明面形与实物相符。

### 10.8 接合面与分块交叉

有一份轮组近看端部都在轮圈上，逐端核对后每轮只有五个外端测到相向贴合面。修回稿十个外端、五个内端都测到相向面。另一个局部问题是窗后沿缩短后，原本相邻的顶盖分区开始反向跨过同一条边。两类问题分别处理。

1. **确认实际接触。** 只给设计上应当贴合的界面设置零间隔。先按还原 SOP §10.12–10.13 查实体内埋、严格交叉、分叉数和间隙。帮助支持时在每条 `joint_checks` 里加 `contact_patch={plane_tol_mm,min_single_mm2}`。前者是近共面的数值带，须为正且不超过 0.01 毫米。后者为一对三角片在共面方向上的最小重合面积，至少 0.000001 平方毫米。数值取决于本件网格分辨率与单位，不代表载荷或制造公差。
2. **逐端看相向和同向。** 在整体和每个 `ends` 中查 `opposing`、`same_facing`、`largest_mm2`、`triangles` 与 `max_plane_residual_mm`。相向贴合是局部证据，重叠的同向面需要核查法线、重复外皮和实体互埋。最大单对面积会随剖分改变，`pair_sum_mm2` 可能重复计入同一片区域，不可当作净接触面积。多处分叉必须检查每一端，不可用全件的最近点或某一支的面积代替。不要为凑数字放松阈值或增减网格。无法判断时回到剖面看铺展和接合方式。
3. **按冲突分区修正。** `panel_checks` 有严格自交时查 `crossing_regions.groups`。按 `blocks` 和 `first_triangle` 定位冲突的两块面，结合 `sample_bounds_mm` 看毫米范围。块号从 1 按各块首个三角片编号排序，原面和求值网格的排序可能不同。范围只包住采样交点。若 `unlisted_pairs` 非零，需缩小范围复查。发生在不同块时先核对截面站序和共同边界的参数区间，特别是开口缩短后是否有反向铺面。只在加厚后出现时核对尖端宽度和偏移方向，按真实壁厚重构回边。修后重新执行完整清单和原相机检查。

<a id="perimeter-trim"></a>
### 10.9 回折灯框和其他环形开口

同一轮灯角返修中，侧视灯口的可见轮廓更接近实拍，灯框内角却出现折叠。将左右框的原始边界分别投影到各自最小二乘平面后，早期整圈在投影里交叉。按拐点拆片后，有的局部环线可以内收，有的在加大宽度时反折。投影重叠只能排除这条建模路径，三维自交另用实件三角面检查。

1. **先画开口再画包边。** 用主视和斜视确定外缝、灯尖、回折、内侧舌尖和下沿的顺序及三维深度。先沿拟定轴检查外环。如果某条射线会穿过同一条外边的两个不同深度，或投影边相交、回走、重合，先分开灯眉、外弯和下臂。开放段共用同一条三维截线，用对应的 `rows` 或四边 `edges` 铺面。不能强行把开放段各自闭合，也不要用钳位将两条边挤在一起。多片交界检查真实坐标、切向、重复边和彼此交线。
2. **仅对单一投影下无重叠的闭合边界用环框。** 查 `vehicle_help` 具备 `patch_mm.perimeter`。在 `vehicle_panels` 的 `patch_mm` 内给 `perimeter={guide,axis,width_mm}`。外边按周向给 3 至 1024 个三维毫米点，不重复首点。`axis` 指向开口外侧。沿投影平面每条相邻边的法向向内量宽，角点沿两条平移线的交点走。宽度可统一或按原点序逐点给值。`inset_depth_mm` 将内圈沿负轴后退，也可逐点给。它和外边深度、投影宽度、材料壁厚是四个不同的量。
3. **保留孔口。** 回边需要实体时，在 `patch_mm` 下另给 `return_offset_mm`，方向沿负轴，内外圈都封墙。只在明确对称时给同层的 `opposite_name` 和可选 `center_y_mm`，源件及回边都须位于中心面正 Y 侧。不要与 `rows`、`edges`、`mirror_y`、`steps` 或 `flip` 混用。尖角伸长比超过 `miter_limit`（默认 4）、框宽挤穿或内环反向时，按原照核实端点弧度、站距和真实宽度。不要只调大上限绕过错误。
4. **实件复查。** 对左右件分别留存 `grid_source`、`outer_reversed`、`max_miter_ratio` 和 `stored_opening_mm2`。最后一项仅为落盘精度下内环的投影面积。沿轴从框外向内发射三组射线，落在框带上应先中包边，落在孔内应越过边框，落在框外按设计命中邻板或留空。再连同灯腔、透明罩、漆面舌和周边板件复测，透明罩的首次命中与其后是否存在实体灯腔分开记。按 §10.7–10.8 比较正前、侧面、斜前原相机和彩色、灰模局部，核查加厚前后与接缝两侧。边框不会自动切开另一块钣金。

<a id="face-copies"></a>
### 10.10 阵列与包边的坐标重面

一次实物复查中，某灯带已有七根斜条和一根下划线，正侧远看也有亮边。细查发现，程序在填充每一行时都追加了整张网格。下划线的 92 个三角面各存在 24 份，每侧多 2116 面。每层顶点编号各自独立，原先按编号查重为零。同件严格自交也为零。修正时让整条下划线只在各行填完后生成一次，随后实物仍保留八个连通块，每侧共 260 个三角面。数量仅描述这次案例。

1. **先核数量。** 阵列先列每个基本单元的角色、间隔及预期数量。检查网格累加位置是否在正确的循环层级。构造单行就追加单行，构造整体就填充完整再追加一次。检查网格副本、共用数据和实例在求值后是否重复出现。不要用隐藏、略微平移、单纯合并顶点或删掉完整灯带来消除重面。
2. **按三点坐标核查。** `vehicle_help` 声明 `exact_face_copies` 后，仍以 `assembled.panel_checks` 指定对象或 `"all"`。对照 `panel_summary.face_copy_scanned` 和实际应检件数，遗漏或超量不能当作零。检查每件的 `exact_face_copies`，按非退化三角面的三个未舍入世界坐标归组，次序由绕向分辨。只在该件实际完成检测后，空值才说明未检出这种精确重面。旧版可从同一存盘在只读后台独立按此规则复算。
3. **按用途处置。** `excess` 对每组保留一片后累计多余片数，等于 `indexed_excess` 加 `split_index_excess`。不要再加旧的 `duplicate_triangles`。`same_pairs` 和 `opposite_pairs` 统计成对组合，不能直接当作多余面数。`same_winding_excess` 大于零要回到生成器查同向叠面。只有反向双面时保留待核，查是否原本就要求内外双面。按 `multiplicity`、`examples` 及遗漏计数识别重复次数和实际位置。面积包含各重叠层，不当作净覆盖面积。
4. **修前修后对照。** 设 `panel_stages=true` 核对 `copies_in_base`、`copies_only_after_evaluation` 和 `copies_removed_on_evaluation`。按实际阵列方向、连通数、亮条间距及原相机近景重验。三点完全相同只覆盖一类错误。不同剖分的共面重叠、跨件搭接、轻微错位和真正的穿插仍分别检查。

<a id="primary-form"></a>
### 10.11 白模首检与复测

**在 S1 从参考独立建立检查表。** 先看全图，按真实对象划分连续面、硬折、开口、接头和遮挡。用户标注的区域排在首位，标记只用于定位，测量回到同版本未标注的原图。没有圈图也主动查跨件处。每条记录写下起止、内部检查站、方向、真实可见层、禁交的两件、标尺和不确定性。不要从成品挑选最有利的几段，或把对齐点、建模节点再次当作独立证据。

**白模停在 S2，先看最差区间。** 同一物件至少分开检查外轮廓和内部物体分界。外形的两端和总高相符仍可能在中间多一处峰谷。关掉装饰和强反射，保留全部装配件，按原位正投影或已匹配相机扫轮廓。另核斜视、分件色或剖面。先确认异常来自形体、遮挡还是拍摄条件。测得异常且有独立证据时，修主形后按原始检查表重测。只要关键段缺测或被挡，原记录保持待核。不要用全图平均、网格无自交或另一个部件的通过替代。

| 先辨别 | 取证 | 改动范围 |
|---|---|---|
| 连续线还是设计折角 | 沿交界前、中、后连续取站，标出每次斜率反转。用第二视角区分反光、附件轮廓和主体轮廓 | 连续线共享控制曲线及接缝截面。真实台阶、悬空翼片、窗洞、货斗或分离驾驶室按边界分段，禁止一律抹平 |
| 有无形体与层次 | 分别描外缘、开口内缘和遮挡边，用首命中对象、斜视与局部剖面对照。亮面相邻或颜色相同不能证明连体 | 缺少实体先补结构。独立面已存在且可见、分缝仍不可读时，检查实际缝宽、边缘回折、面法线和反射。勿重复叠片或仅画黑线 |
| 内外件穿插 | 对受影响壳件与相邻支架、内骨架、玻璃或盖板逐对测量。分开看实体内埋、严格交线、贴合和间隙 | 禁交件进入另一件内部应返工。设计接合需剖面和支承证据。开放面、临界面、预算不足不能作净空证明 |

车辆从车顶经后柱到后围，分别看中脊、左右外缘、窗带和肩线。立柱、饰板、玻璃和进气腔依照片判别，不能仅凭深色区域认定玻璃或通孔。比较移除玻璃的副本时另保留完整装配视图。检查侧盖板的投影范围、缝线、盖下开口和左右差异。对家电可用外壳转角、门缝和内胆，对家具可用靠背上边、扶手及连接杆执行同一方法。检查点和容差均取自当前资料，不移植其他案例的像素或造型。

#### 车辆接口

先读取本轮 `vehicle_help`。以下为可选的参数分支。仅装 Skill 或旧插件时按后面的独立路径复算，不能声称运行了缺失的算子。批处理按既有通道在独立作业中使用已预载的 `assembly.vehicle`。

1. **按整段放样。** `vehicle_loft` 的 `profiles_mm.rail_guides` 是数组，每项为 `{rail,component,knots_mm}`。用整段已解算的三维截面，轴向按毫米增序。每个 `knots_mm` 由至少两个 `[轴站,目标值]` 构成，须覆盖整张截面表。`component` 指定 `u` 或 `v`，X 放样对应 Y 或 Z，Y 对应 X 或 Z，Z 对应 X 或 Y。仅替代所选坐标，其他列沿原始整段插值。保留真实转折。不能把未标定照片像素直接输入毫米表。
2. **保留独立分件。** 沿同一组母线生成多件时，每次使用完整原表、同一单位、相同导线及对应顺序，另给不同的对象名和 `profiles_mm.span_mm=[起站,终站]`。分段时 `caps=false`，禁用自动壁厚和内层。邻件分界取同一位置。记录 `guided.guides` 的曲线摘要、端值和解析斜率。曲线一致只说明选定坐标共享参数。检查求值顶点、边界全长、切向与灰模高光。采样不足时加密共同站。需要缝隙的分件按实物留缝。任意三维回卷仍按 §10.9 拆片。
3. **量实际轮廓。** `vehicle_fit` 可在 `landmarks` 里单独传 `contours`，或同时保留 `checks`。每项给唯一 `id`、`side`、`guide_px`、`band_px`、`step_px` 和 `objects`。参考原点在左上，按像素索引提供至少三个 `[x,y]` 点。从上或下扫时按列递增，从左或右扫时按行递增。沿扫描方向从外向内在半开带内找首次命中。用整数步距覆盖两端、全部拐点与独立中间站。只将经核实的布景列入 `background`，把不应露出的实件列入 `forbidden`。其他前景按遮挡处理，不能穿过前件假装看见后件。
4. **解释结果。** 正误差代表内凹，负误差代表外鼓。`rows` 逐站记录首命中与有符号偏差。`intervals` 列连续异常，`interior_vs_chord` 对比扣除两端线性偏差后的中段。缺站或遮挡时该值可能为空。导线拐点之间按原图分段线性插值，曲率较大时须回到参考加点。同画布不保证机位相同。`projection_matched` 或 `state_matched` 未确认时只给诊断，不能给尺寸结论。无依据时省略 `tol_px`。核查 `verdict`，返回 `ok` 仅表明量测调用成功。
5. **查装配。** `vehicle_package` 保留既有 `assembled` 轮组与实际清单，另传 `interface_checks=[{id,parts:[A,B],policy}]`。`clear` 表示不允许相穿，严格交叉或闭合体内埋样点判失败。相交时看 `strict_pairs`、`examples` 和 `sample_bounds_mm`，三角片对数不等于穿透深度。包围盒重叠而缺乏确定证据时保留待核。`review` 保留设计搭接待判，查 §10.8 和实际剖面。不得通过改成 review 或排除目标件消除错误。零交线不能证明已贴合。

#### 证据与离线核对

无新接口时，在实际 Blender 只读重开中取求值网格。使用同一相机逆投影逐站发射像素中心射线，保留所有遮挡。将结果按下列格式记录。分别用另一种三角面检测、截面或独立灰模复查。若缺乏可用机位或计算通路，保留缺项。

运行 `node references/shape-check.mjs --primary-example` 查看最小格式，`node references/shape-check.mjs --primary evidence.json` 核验本轮记录。示例仅供格式参考。主形记录也可放在通用报告的 `primary` 字段，按任务设 `primaryRequired=true`。

- `plan` 先于白模从资料建立，含原始参考标识、各段方向与站位范围、最大步距和项目容差、所有待测件对和独立观察项。无相关装配接口时给 `noInterfacesReason`。未设容差只能作诊断。禁止为了过检事后删段或改阈值。
- `stage` 用 S2 或 S7。当前工程的 `revision`、实测的 `sampledRevision` 和各项观察的版本须相同。核对 `plan.reference` 与 `measuredReference`。用实际存盘和原图摘要绑定证据。输入 `contours` 取自 fit 的同名数组，`interfaces` 取自装配返回的 `interface_checks`。保留原生回执，勿按期望重写。
- `observations` 按计划逐项填 `id,revision,state,proof`，至少包括独立角度或剖面、内外分层及边界可读性。明确失败写 fail，证据不足写 unknown。设计接头复核后在报告副本附 `disposition` 和 `designProof`，不能覆盖原始记录。
- 结果为 `rework` 时按失败处回到 S2。结果为 `unresolved` 时补齐对应证据。只有 `reviewable` 才进入人工核对，脚本无法验证图片真伪、遗漏的特征或错误的设计前提。S7 重新打开实际成品复查同一计划及受影响接口，不能沿用旧稿结论。

<a id="existing-inspection"></a>
### 10.12 没有制作方记录的独立验收

已有工程可从当前存盘直接开始独立 S7。制作方没有提供初检时，历史过程保留未知，不补造 S2，也不跳过本次实测。验收者从原图与工程独立建立计划。圈图只定位，量测用同版未标注原片。

1. **固定输入。** 核实静态或动态范围，分开不同状态与辅助视图。记下当前工程和主参考的摘要。只读重开，不移动正式相机，不改对象，不保存场景。
2. **从原片选段。** 先查主体跨件的连续边、接缝、轮廓转折和内部层次。量交界前、中、后，独立留点，记录最差区间、偏差方向和第一命中。区分主体、前景附件与内部骨架。设计折角要保留。不要用包围盒顶点代替中段，也不要把另一姿态的照片当成新增交付要求。
3. **分清透光与穿出。** 透明壳体下能看到骨架不代表正常透光。先查装配后的第一命中，再查内外件交线和内埋样点。首个几何面是内部零件时，按该位置剖切检查。第一面是玻璃时也要检查有无局部穿过内壁。不能用涂黑或降低透光来替代几何复测。把禁止相穿的两组实际对象列为 `clear_groups`，展开全部组合。设计接合另列 `interface_checks`，与 §10.11 使用同一判据。一次最多 128 对，多批按原清单核销。
4. **生成本次原生回执。** 查 `vehicle_help` 的 `inspection`，在同一已重开的存盘上直接用 `vehicle_package` 的独立分支。它与 `spec` 和 `assembled` 分开，不要求轮组或原作者记录。仅检查列出的区间和件对，不能因此跳过完整装配复核。每个视图单独建档。输入 `contour_plan` 按 §10.11 填写，包含相机、画幅、标定状态和 `contours`。先依据真实参考决定哪些层应当可见。无可靠成对图片时仍可单独跑接口检查，轮廓保持待核。

下例变量由验收者在本次工作区取得。`v` 为后台作业已预载的 `assembly.vehicle`。只把证据另存到新文件。需要的原照和工程路径均来自当前委托。

```python
import hashlib, json
from pathlib import Path

def file_digest(path):
    with Path(path).open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()

spec = dict(reference_sha256=file_digest(reference_path),
            expected_sha256=file_digest(candidate_path),
            landmarks=contour_plan,
            clear_groups=[dict(id='clearance', first=outer_names, second=inner_names)])
check = v('package', {'inspection': spec})
if not check.get('ok') or check.get('mode') != 'inspection':
    raise RuntimeError(check.get('error', 'Missing independent receipt'))
with Path(review_path).open('x', encoding='utf8') as stream:
    json.dump(check, stream, ensure_ascii=False, allow_nan=False)
```

5. **核对结论。** 原始返回直接交给 `node references/shape-check.mjs --primary 本次回执.json`。实际读 `verdict`、`primary.contours` 和 `primary.interfaces`。`ok` 表示调用完成。独立观察项初始均为 unknown。原始返回保留不动，在副本的 `primary.observations` 中补充新测剖面、层次、边界可读性和对应摘要，再复核一次。已确认的禁交穿插判返工，证据空白不能消掉失败。未知镜头不得报告绝对尺寸。无装配关系时写 `no_interfaces_reason`。
6. **旧实现回退。** 没有 `inspection` 时按 §10.11 用当前工程摘要自建 S7。实际运行支持的接口或独立剖切。保留待核项并说明缺失的能力。只获验收授权时到此报告，不改模。

<a id="vehicle-route"></a>
### 10.13 算子与后台脚本的实物核对

只在定位原因时查看工具路径。先用实拍判断外观。不要用算子使用次数、代码行数、可见点比例替代整车或部件的还原度。

1. 先辨别通道。已连接 GUI 可用 `blender_op` 的执行型算子，`blender_py` 用于获准的 GUI 局部操作。全新或长作业走 `blender_run` 的 headless。后者内部可调原生算子。预载、提交、查询、收件和实际建件不能混计。
2. 后台入口为 `from dsh_blender_runtime.kernel import kit` 及 `v = kit.api('assembly.vehicle')`。用 `v('help', {})`、`v('loft', args)`、`v('panels', args)` 等形式。不要把返回对象当成具有 `v.help()` 或 `v.loft()` 方法的模块。调用异常时先核实预载地址、当前版本、分发名称与输入。GUI 不可用不是后台算子的几何缺陷。
3. 同一后台进程中可在准备好场景后执行 `v('package', {'usage': {'action':'begin'}})`。建完并完成该批修改后将 `v('package', {'usage': {'action':'end'}})` 返回值写入本次独立作业回执。中途只读用 snapshot，主动放弃用 discard。此功能默认不启用，不写磁盘，不跨作业、不跨场景。重开时使用先前保存的回执和实际网格交叉核对。
4. `calls` 与 `outcomes` 统计分发后的调用和结果。`creation_calls` 包含尝试失败的建件调用。区分 `matched_new`、`base_mesh_changed`、缺失物体和 `unattributed_new`。最后一类也可能来自导入、复制、其他专用算子或直接建网，必须查实际来源。初始网格摘要只覆盖坐标和拓扑，另查修改器、材质、父级和求值外观。记录异常、数量截断和未覆盖部分。
5. 合适的标准操作先走已验证接口。确实不适用或失败，记录哪项要求无法表示、实际错误和回退后的实物复查结果。补充自定义建网时仅处理缺口。不要为了增加覆盖率而新建不出现在作品里的对象，或对照图不够像时把问题归咎于调用通道。 对称半截面可用 `profiles_mm.half_section`，单块外皮的多片共边可用 `patch_mm.tiles`。取舍依据是原物的分界和形态。
