"""Strict triangle intersections and connected components for shape checks."""

import numpy as np


def _through(source, target):
    # Input in mm. Open segment through the interior of the other triangle.
    a = target[:, 0]
    u, v = target[:, 1] - a, target[:, 2] - a
    normal = np.cross(u, v)
    sq = np.sum(normal * normal, axis=1)
    signed = np.einsum("nck,nk->nc", source - a[:, None, :], normal)
    limit = 1.0e-4 * np.sqrt(sq)
    result = np.zeros(len(source), bool)
    point = np.zeros_like(a)
    for k in range(3):
        i, j = signed[:, k], signed[:, (k + 1) % 3]
        possible = (sq > 1.0e-16) & (np.minimum(i, j) < -limit) & (np.maximum(i, j) > limit)
        fraction = i / np.where(possible, i - j, 1.0)
        hit = source[:, k] + fraction[:, None] * (source[:, (k + 1) % 3] - source[:, k])
        delta = hit - a
        m = np.sum(np.cross(delta, v) * normal, axis=1)
        n = np.sum(np.cross(u, delta) * normal, axis=1)
        inside = possible & (np.minimum(np.minimum(m, n), sq - m - n) > sq * 1.0e-6)
        point[inside] = hit[inside]
        result |= inside
    return result, point


def _islands(indices):
    """Connectivity through actual vertex IDs. Spatially coincident seams stay distinct."""
    if not len(indices):
        return np.empty(0, dtype=int), 0
    parent = np.arange(int(indices.max()) + 1, dtype=np.int32)
    source, target = indices[:, 0], indices[:, 1:]
    while True:
        a = parent[source, None]
        b = parent[target]
        high, low = np.maximum(a, b), np.minimum(a, b)
        if np.array_equal(high, low):
            break
        np.minimum.at(parent, high.ravel(), low.ravel())
        while not np.array_equal(parent, parent[parent]):
            parent = parent[parent]
    labels, groups = np.unique(parent[source], return_inverse=True)
    return groups.ravel(), len(labels)
