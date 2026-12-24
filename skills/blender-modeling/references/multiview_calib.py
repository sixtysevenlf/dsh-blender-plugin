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
