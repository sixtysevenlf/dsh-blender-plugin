"""Read evaluated Blender meshes in world coordinates without editing the scene."""

import numpy as np
from mathutils.bvhtree import BVHTree


class _BadMesh(ValueError):
    def __init__(self, stage, indices, reason):
        super().__init__(reason)
        self.stage = stage
        self.count = len(indices)
        self.indices = [int(i) for i in indices[:12]]


def _points(mesh, mw, stage):
    pts = np.empty(len(mesh.vertices) * 3, np.float32)
    mesh.vertices.foreach_get("co", pts)
    mat = np.array(mw, dtype=np.float64)
    xyz = pts.reshape(-1, 3).astype(np.float64) @ mat[:3, :3].T + mat[:3, 3]
    if not len(xyz):
        raise _BadMesh(stage, [], "missing vertices")
    invalid = np.flatnonzero(~np.isfinite(xyz).all(axis=1))
    if len(invalid):
        raise _BadMesh(stage, invalid, "nonfinite coordinates")
    return xyz


class _Mesh:
    def __init__(self, obj, dg):
        ob = obj.evaluated_get(dg)
        mesh = ob.to_mesh()
        self.name = obj.name
        try:
            if not np.isfinite(np.array(ob.matrix_world)).all():
                raise _BadMesh("transform", [], "nonfinite object transform")
            raw = _points(obj.data, ob.matrix_world, "base") if obj.type == "MESH" and obj.data.vertices else None
            if not mesh or not mesh.polygons:
                raise _BadMesh("evaluated", [], "no evaluated triangles")
            self.xyz = _points(mesh, ob.matrix_world, "evaluated")
            self.lo, self.hi = self.xyz.min(axis=0), self.xyz.max(axis=0)
            self.drift = None
            if raw is not None:
                self.drift = float(max(abs(self.lo - raw.min(axis=0)).max(), abs(self.hi - raw.max(axis=0)).max()))
            mesh.calc_loop_triangles()
            ix = np.empty(len(mesh.loop_triangles) * 3, np.int32)
            mesh.loop_triangles.foreach_get("vertices", ix)
            self.indices = ix.reshape(-1, 3)
            self._tree = None
        finally:
            ob.to_mesh_clear()

    def tree(self):
        if self._tree is None:
            self._tree = BVHTree.FromPolygons(self.xyz.tolist(), self.indices.tolist(), all_triangles=True)
        return self._tree

    def separation(self, other):
        return float(np.linalg.norm(np.maximum(0, np.maximum(self.lo - other.hi, other.lo - self.hi))))
