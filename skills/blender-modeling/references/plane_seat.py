"""Read-only check of a rigid object's lowest point against a finite, flat bearing face.
All coordinates, distances and tolerances are in world millimetres. The normal points
from the support toward the supported object. Never apply the plane offset blindly.
"""
import hashlib,math
import bpy
import numpy as np
from mathutils import Vector
from dsh_blender_runtime.assembly.vehicle.assembled import _Mesh
from dsh_blender_runtime.assembly.vehicle.wheel_contacts import _closed, _winding


def _vector(value):
    a=np.asarray(value,dtype=np.float64)
    if a.shape!=(3,) or not np.isfinite(a).all():raise ValueError('Expected finite world xyz')
    return a


def plane_seat(part,support,origin_mm,normal,*,half_mm,band_mm,limit=64):
    """Measure a plane offset and verify actual support at the extreme vertices.

    Works on one rigid component at a time. Use separately for each foot, each
    disconnected island, and each distinct bearing plane. A level at a single
    extreme does not establish balance, clearance, contact area or assembly fit.
    """
    o=_vector(origin_mm);n=_vector(normal);size=float(np.linalg.norm(n))
    if not math.isfinite(size) or size<1.e-12:raise ValueError('Zero or invalid normal')
    n=n/size
    if isinstance(band_mm,(str,bytes)) or len(band_mm)!=2:raise ValueError('Expected a signed gap interval')
    if any(isinstance(x,bool) or not isinstance(x,(int,float)) or not math.isfinite(x) for x in [half_mm,*band_mm]):raise ValueError('Non-finite length')
    low,high=band_mm
    if not (half_mm>0 and -half_mm<low<=0<=high<half_mm):raise ValueError('Interval must contain zero and fit in the probe span')
    if type(limit)!=int or not 1<=limit<=512:raise ValueError('Invalid extreme vertex budget')
    sc=bpy.context.scene;mmu=sc.unit_settings.scale_length*1000.
    if not math.isfinite(mmu) or mmu<=0:raise ValueError('Invalid world units')
    if part==support or any(not isinstance(k,str) or not k or k not in sc.objects for k in (part,support)):raise ValueError('Two distinct scene objects required')
    bpy.context.view_layer.update();dg=bpy.context.evaluated_depsgraph_get();objects=[sc.objects[k] for k in (part,support)]
    if any(q.type not in {'MESH','CURVE','SURFACE','FONT'} or q.hide_render or not q.visible_camera or not q.visible_get() or (q.users_collection and all(c.hide_render for c in q.users_collection)) for q in objects):raise ValueError('Both surfaces must be visible evaluated geometry')
    a,b=(_Mesh(q,dg) for q in objects);closed=[bool(_closed(x)) for x in (a,b)]
    delta=(a.xyz*mmu-o)@n;used=np.unique(a.indices);minimum=float(delta[used].min())
    err=max(1.e-4,8*np.finfo(np.float32).eps*float(max(np.max(np.abs(o)),np.max(np.abs(a.xyz[used]))*mmu)))
    # Keep the actual minimum first. Loose construction vertices cannot define a foot.
    ids=used[delta[used]<=minimum+err];ids=ids[np.argsort(delta[ids],kind='stable')]
    orient=-1 if objects[1].evaluated_get(dg).matrix_world.to_3x3().determinant()<0 else 1
    problems=[];witness=[];below=False;measured=[];trees=b.tree();budget=12000000
    if len(ids)>limit:problems.append('extreme_budget')
    if not all(closed):problems.append('open_or_inconsistent')
    if any(m.show_render!=m.show_viewport or (m.type=='SUBSURF' and m.levels!=m.render_levels) for q in objects for m in q.modifiers):problems.append('render_stack_differs')
    if any(q.is_instancer for q in objects):problems.append('instances_not_measured')
    if err>=half_mm/4:problems.append('resolution')
    for idx in ids[:limit]:
        x=a.xyz[idx]*mmu;foot=x-delta[idx]*n;start=(foot+n*half_mm)/mmu
        hit,h_normal,face,d=trees.ray_cast(Vector(start),Vector(-n),float(2*half_mm/mmu))
        row=dict(vertex=int(idx),worldMM=x.tolist(),projectedMM=foot.tolist(),gapMM=None,insideSupport=None);witness.append(row)
        if hit is None:problems.append('outside_or_missing_face');continue
        surface=np.asarray(hit,dtype=float)*mmu;axis=float(np.dot(n,np.array(h_normal))*orient);offset=float(np.dot(surface-foot,n))
        row.update(surfaceMM=surface.tolist(),normalAgreement=axis,datumErrorMM=offset,triangle=int(face))
        if axis<.99999 or abs(offset)>err or min(d*mmu,2*half_mm-d*mmu)<=err:problems.append('different_face_or_datum');continue
        gap=float(np.dot(x-surface,n));row['gapMM']=gap;measured.append(gap)
        if gap<low-err:
            if not all(closed) or budget<len(b.indices):problems.append('interior_untested');continue
            budget-=len(b.indices);inside=_winding(b,a.xyz[idx],mmu);row['insideSupport']=None if inside is None else bool(inside)
            if inside:below=True
            else:problems.append('below_plane_without_interior')
        elif gap<low+err or gap>high-err and gap<=high+err:problems.append('near_threshold')
    if below:state='vertex_inside_support'
    elif problems or not measured:state='unresolved'
    elif min(measured)>high+err:state='above_tested_plane'
    else:state='extreme_in_band'
    digest=hashlib.sha256(repr((sc.frame_current,mmu,part,support)).encode())
    for mesh in (a,b):digest.update(mesh.xyz.tobytes());digest.update(mesh.indices.tobytes())
    return dict(mode='plane_seat_r49',state=state,automaticApproval=False,geometrySHA256=digest.hexdigest(),parts=[part,support],closed=closed,planePointMM=o.tolist(),outward=n.tolist(),minimumPlaneGapMM=minimum,bandMM=list(band_mm),numericMarginMM=float(err),extremeCount=len(ids),examined=len(witness),observations=witness,unresolved=sorted(set(problems)),
        offsetToPlaneMM=(-minimum*n).tolist() if not problems and measured else None,
        scope='One plane on the evaluated base objects. A below-plane vertex requires a supporting face and an interior witness. Offset is a plane equation only. No motion, stability, area, whole-assembly clearance or automatic approval.')
