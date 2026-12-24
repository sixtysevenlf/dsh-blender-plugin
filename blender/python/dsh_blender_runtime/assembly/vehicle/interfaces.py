"""Retain strict interface crossings and example locations for modeling diagnostics."""

import numpy as np

from .joints import _Boxes, _candidates
from .shell import _through


def _scan(a, b, mmu, budget):
    if max(len(a.indices), len(b.indices)) > 250000:
        raise OverflowError("interface triangle limit")
    x = _Boxes(a.xyz[a.indices] * mmu)
    y = _Boxes(b.xyz[b.indices] * mmu)
    batches = []
    pending = 0
    checked = 0
    count = 0
    examples = []
    bounds = None

    def flush():
        nonlocal checked, count, bounds, pending
        u, v = (np.concatenate(t) for t in zip(*batches))
        batches.clear()
        pending = 0
        left = x.tris[u]
        right = y.tris[v]
        checked += len(u)
        one, p = _through(left, right)
        two, q = _through(right, left)
        yes = np.flatnonzero(one | two)
        if len(yes):
            count += len(yes)
            points = np.where(one[yes, None], p[yes], q[yes])
            low = points.min(0)
            high = points.max(0)
            bounds = (low, high) if bounds is None else (np.minimum(bounds[0], low), np.maximum(bounds[1], high))
            for k, i in enumerate(yes[: max(0, 6 - len(examples))]):
                examples.append(dict(triangles=[int(u[i]), int(v[i])], point_mm=points[k].round(5).tolist()))

    for left, right in _candidates(x, y, 0.0, budget):
        batches.append((left, right))
        pending += len(left)
        if pending >= 4096:
            flush()
    if pending:
        flush()
    return dict(
        box_pairs=checked,
        strict_pairs=count,
        examples=examples,
        sample_bounds_mm=[p.round(5).tolist() for p in bounds] if bounds else None,
    )
