"""Bounded broad-phase search for pairs of triangles in a joint."""

import numpy as np


class _Boxes:
    """A lazy box tree using actual triangle extents. Triangles stay in their source order."""

    def __init__(self, xyz, ids=None, low=None, high=None):
        self.tris = xyz
        self.ids = np.arange(len(xyz)) if ids is None else ids
        self.low = xyz.min(axis=1) if low is None else low
        self.high = xyz.max(axis=1) if high is None else high
        self.lo = self.low[self.ids].min(axis=0)
        self.hi = self.high[self.ids].max(axis=0)
        self.children = None

    def split(self):
        if self.children is None:
            w = int(np.argmax(self.hi - self.lo))
            key = self.low[self.ids, w] + self.high[self.ids, w]
            k = len(key) // 2
            a = self.ids[np.argpartition(key, k)]
            self.children = [_Boxes(self.tris, i, self.low, self.high) for i in (a[:k], a[k:])]
        return self.children


def _candidates(x, y, margin, cost):
    stack = [(x, y)]
    while stack:
        a, b = stack.pop()
        cost[0] -= 1
        if cost[0] < 0:
            raise OverflowError("joint hierarchy budget")
        if np.any(np.maximum(a.lo - b.hi, b.lo - a.hi) > margin):
            continue
        if max(len(a.ids), len(b.ids)) > 48:
            if len(a.ids) >= len(b.ids):
                stack.extend((z, b) for z in a.split())
            else:
                stack.extend((a, z) for z in b.split())
            continue
        am = a.low[a.ids]
        ax = a.high[a.ids]
        bm = b.low[b.ids]
        bx = b.high[b.ids]
        test = np.maximum(am[:, None] - bx, bm - ax[:, None])
        i, j = np.nonzero(np.max(test, axis=2) <= margin)
        if len(i):
            cost[1] -= len(i)
            if cost[1] < 0:
                raise OverflowError("joint triangle budget")
            yield a.ids[i], b.ids[j]
