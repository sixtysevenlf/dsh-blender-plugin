"""Closed-shell and winding probes on the evaluated meshes of the two parts."""

import math

import numpy as np
from mathutils import Vector

from .shell import _islands


def _closed(mesh):
    # A closed, consistently wound triangle set is required for winding probes.
    q = mesh.indices.astype(np.int64)
    edges = np.concatenate((q[:, [0, 1]], q[:, [1, 2]], q[:, [2, 0]]))
    if np.any(edges[:, 0] == edges[:, 1]):
        return False
    m = len(mesh.xyz)
    a = edges[:, 0] * m + edges[:, 1]
    b = edges[:, 1] * m + edges[:, 0]
    return len(np.unique(a)) == len(a) and np.array_equal(np.sort(a), np.sort(b))


def _winding(target, at, mmu):
    """Use oriented solid angles. Ambiguous or near-surface probes never imply penetration."""
    nearest = target.tree().find_nearest(Vector(at))[3]
    err = max(0.0001, 8.0 * np.finfo(np.float32).eps * float(np.max(abs(at))) * mmu)
    if nearest is None or float(nearest) * mmu <= err:
        return None
    angle = 0.0
    for k in range(0, len(target.indices), 4096):
        tri = target.xyz[target.indices[k : k + 4096]] - at
        lengths = np.linalg.norm(tri, axis=2)
        if np.min(lengths) * mmu <= err:
            return None
        a, b, c = np.transpose(tri / lengths[:, :, None], (1, 0, 2))
        num = np.einsum("ij,ij->i", a, np.cross(b, c))
        den = 1.0 + np.sum(a * b + b * c + c * a, axis=1)
        angle += float(np.arctan2(num, den).sum())
    value = abs(angle) / math.tau
    if value < 1.0e-6:
        return False
    if abs(value - 1.0) < 1.0e-6:
        return True
    return None


def _probes(source, target, mmu, cache, budget):
    """One surface point per connected source component in a no-crossing pair."""
    if source.name not in cache["points"]:
        islands, total = _islands(source.indices)
        _, ids = np.unique(islands, return_index=True)
        assert len(ids) == total
        cache["points"][source.name] = source.xyz[source.indices[ids]].mean(axis=1)
    marks = cache["points"][source.name]
    inside = marks[((marks > target.lo) & (marks < target.hi)).all(axis=1)]
    if not len(inside):
        return None, None
    if target.name not in cache["closed"]:
        cache["closed"][target.name] = _closed(target)
    if not cache["closed"][target.name]:
        return None, "open_or_inconsistent_target"
    reason = None
    for point in inside:
        if budget[0] < len(target.indices):
            return None, "winding_budget"
        budget[0] -= len(target.indices)
        winding = _winding(target, point, mmu)
        if winding is True:
            return point * mmu, None
        if winding is None:
            reason = "boundary_or_ambiguous"
    return None, reason
