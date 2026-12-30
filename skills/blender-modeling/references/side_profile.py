"""Compare two real axial sections separately from the full projected envelope.
No renderer, context changes or fitted camera. All reported lengths are pixels
unless named MM. For upright sections of a common closed profile only.
"""
import numpy as np
import math,hashlib


def _unit(v,dim):
    a=np.asarray(v,dtype=np.float64)
    if a.shape!=(dim,) or not np.isfinite(a).all():raise ValueError('Invalid direction')
    n=float(np.linalg.norm(a))
    if not math.isfinite(n) or n<1.e-9:raise ValueError('Invalid axis')
    return a/n


def _number(v):
    if type(v) not in (int,float) or not math.isfinite(v):raise ValueError('Finite number required')
    return float(v)


def _sections(points,triangles,axis,fractions):
    pts=np.asarray(points,dtype=float);ix=np.asarray(triangles);n=_unit(axis,3)
    if pts.ndim!=2 or pts.shape[1]!=3 or not len(pts) or not np.isfinite(pts).all():raise ValueError('Need finite points')
    if ix.ndim!=2 or ix.shape[1]!=3 or ix.dtype.kind not in 'iu' or not len(ix) or ix.min()<0 or ix.max()>=len(pts):raise ValueError('Invalid triangle indices')
    start,stop=map(_number,fractions)
    if not 0<=start<stop<=1:raise ValueError('Choose ordered axial fractions')
    used=np.unique(ix);projected=pts@n;lo=projected[used].min();hi=projected[used].max();height=hi-lo
    if height<1.e-7:raise ValueError('Flat or collapsed axial extent')
    result=[]
    for frac in (start,stop):
        level=lo+frac*height
        tri=projected[ix];crossing=ix[(tri.min(1)<=level)&(tri.max(1)>=level)]
        a=crossing.ravel();b=np.roll(crossing,-1,axis=1).ravel();delta=projected[b]-projected[a];valid=(delta>0)&(projected[a]<=level)&(projected[b]>=level)
        # Both windings, including boundary edges on open meshes.
        reverse=(delta<0)&(projected[b]<=level)&(projected[a]>=level);valid|=reverse
        t=((level-projected[a][valid])/delta[valid])[:,None];v=pts[a[valid]]+t*(pts[b[valid]]-pts[a[valid]])
        exact=pts[used[projected[used]==level]];v=np.unique(np.vstack((v,exact)),axis=0)
        if len(v)<3:raise ValueError('Section missing or collapses to a tip, choose an interior station')
        result.append(v)
    return pts[used],result,float(height)


def compare_projection(envelope,sections,*,screen_up=(0,-1),reference_width_px=None,reference_sides_px=(None,None),reference_error_px=0.):
    """Compare lateral silhouettes of lower and upper sections, never subtract bounding boxes.

    Points are XY on a single candidate canvas. The upward vector is expressed
    in screen coordinates. Left/right side lengths are measured along it.
    Supplied photo lengths must be measured along the corresponding directions.
    """
    up=_unit(screen_up,2);right=np.array([-up[1],up[0]])
    def projected(v):
        a=np.asarray(v,dtype=float)
        if a.ndim!=2 or a.shape[1]!=2 or len(a)<3 or not np.isfinite(a).all():raise ValueError('Invalid projection')
        return a,np.column_stack((a@right,a@up))
    _,allxy=projected(envelope);low,high=sections;rows=[]
    for obj in (low,high):
        xy,q=projected(obj);w=float(np.ptp(q[:,0]));pad=max(1.e-7,w*1.e-8)
        if w<1.e-5:raise ValueError('End-on view lacks a measurable span')
        sides=[]
        for sign in (-1.,1.):
            x=q[:,0]*sign;pick=np.flatnonzero(x>=x.max()-pad);v=q[pick,1];mid=float((v.min()+v.max())/2)
            sides.append(dict(xy=np.mean(xy[pick],axis=0).tolist(),level=mid,rangePx=[float(v.min()),float(v.max())],tieCount=len(pick)))
        rows.append(dict(widthPx=w,depthOnScreenPx=float(np.ptp(q[:,1])),sides=sides))
    span=float(np.ptp(allxy[:,0]));box_height=float(np.ptp(allxy[:,1]));issues=[]
    if span<1.e-5:raise ValueError('Degenerate silhouette')
    if max(r['widthPx'] for r in rows)>span+1.e-5:raise ValueError('Section outside supplied projection')
    error=_number(reference_error_px)
    if error<0 or len(reference_sides_px)!=2:raise ValueError('Specify nonnegative uncertainty and two side heights')
    if reference_width_px is not None:
        reference_width_px=_number(reference_width_px)
        if reference_width_px<=0:raise ValueError('Reference width must be positive')
    heights=[]
    for i,ref in enumerate(reference_sides_px):
        a,b=[v['sides'][i] for v in rows];left,right_edge=a['rangePx'];l2,r2=b['rangePx'];dist=b['level']-a['level'];interval=[l2-right_edge,r2-left]
        if interval[0]<=0:issues.append('profile_reversed_or_overlapping')
        if (right_edge-left)>1.e-4 or (r2-l2)>1.e-4:issues.append('ambiguous_tangent')
        v=dict(side=('left','right')[i],heightPx=dist,rangePx=interval,ratioToWidth=dist/span,referenceHeightPx=None,scaledResidualPx=None)
        if ref is not None:
            ref=_number(ref)
            if ref<=0 or reference_width_px is None:raise ValueError('Measured side needs a positive reference height and width')
            scale=reference_width_px/span;d=dist*scale-ref
            v.update(referenceHeightPx=ref,scaledResidualPx=d,scaledResidualRangePx=[interval[0]*scale-ref-error,interval[1]*scale-ref+error])
        else:issues.append('unmeasured_photo_side')
        heights.append(v)
    return dict(mode='side_profile_r52',automaticApproval=False,screenUp=up.tolist(),widthPx=span,fullHeightPx=box_height,fullHeightToWidth=box_height/span,lower=rows[0],upper=rows[1],lateral=heights,referenceWidthPx=reference_width_px,sideMeasurementErrorPx=error,review=sorted(set(issues)),
                scope='Projected geometry including hidden surfaces. Width-normalized residuals use the reference width as supplied and only the stated side uncertainty. Camera, silhouette, occlusion, width and correspondence can introduce other errors. A projected rim span is not wall thickness or proof of a circular cross-section.')


def side_profile(part,*,axis=(0,0,1),fractions=(.02,.98),camera=None,canvas=None,screen_up=(0,-1),reference_width_px=None,reference_sides_px=(None,None),reference_error_px=0.):
    """Read evaluated Blender geometry. Choose world axis and lateral stations explicitly.

    Verify two representative outer walls, not a collection that includes contents,
    feet, rims at other elevations or multiple independent pieces.
    """
    import bpy
    sc=bpy.context.scene;bpy.context.view_layer.update();dg=bpy.context.evaluated_depsgraph_get();scale=1000.*sc.unit_settings.scale_length
    if not isinstance(part,str) or part not in sc.objects:raise ValueError('Select a scene object')
    ob=sc.objects[part];co=sc.camera if camera is None else sc.objects.get(camera)
    if co is None or co.type!='CAMERA' or co.data.type not in ('PERSP','ORTHO'):raise ValueError('Use a perspective or orthographic camera')
    if not ob.visible_get() or ob.hide_render or not ob.visible_camera or ob.type not in ('MESH','CURVE','FONT','SURFACE') or ob.is_instancer or (ob.users_collection and all(c.hide_render for c in ob.users_collection)):raise ValueError('Need a visible base object')
    if any(m.show_viewport!=m.show_render or (m.type=='SUBSURF' and m.render_levels!=m.levels) for m in ob.modifiers):raise ValueError('Different modifier stacks')
    render=sc.render;w,h=(render.resolution_x,render.resolution_y) if canvas is None else canvas
    if any(type(t)!=int or t<=0 for t in (w,h)) or render.use_border or w*render.resolution_y!=h*render.resolution_x or render.pixel_aspect_x!=render.pixel_aspect_y:raise ValueError('Use a full matching frame with square pixels')
    ev=ob.evaluated_get(dg);mesh=ev.to_mesh()
    try:
        if not mesh or not mesh.polygons:raise ValueError('No evaluated faces')
        mesh.calc_loop_triangles();m=np.asarray(ev.matrix_world,dtype=np.float64);p=np.empty(len(mesh.vertices)*3,np.float32);mesh.vertices.foreach_get('co',p)
        pts=p.reshape(-1,3)@m[:3,:3].T+m[:3,3];t=np.empty(len(mesh.loop_triangles)*3,np.int32);mesh.loop_triangles.foreach_get('vertices',t)
        used,cuts,axial=_sections(pts,t.reshape(-1,3),axis,fractions)
    finally:ev.to_mesh_clear()
    cam=co.evaluated_get(dg);frame=np.asarray([list(p) for p in cam.data.view_frame(scene=sc)]);left,bottom,z=frame.min(0);right,top,z1=frame.max(0);M=np.asarray(cam.matrix_world.normalized());rotation=M[:3,:3]
    if not np.allclose(rotation.T@rotation,np.eye(3),atol=2.e-5) or z>=0 or abs(z-z1)>1.e-6:raise ValueError('Unsupported camera transform')
    def project(v):
        q=(v-M[:3,3])@rotation;depth=-q[:,2]
        if depth.min()<=cam.data.clip_start or depth.max()>=cam.data.clip_end:raise ValueError('Geometry crosses near/far clip planes')
        xy=q[:,:2]*(-z/depth[:,None]) if cam.data.type=='PERSP' else q[:,:2]
        return np.column_stack(((xy[:,0]-left)*w/(right-left)-.5,(top-xy[:,1])*h/(top-bottom)-.5))
    points=project(used);legs=[project(section) for section in cuts]
    result=compare_projection(points,legs,screen_up=screen_up,reference_width_px=reference_width_px,reference_sides_px=reference_sides_px,reference_error_px=reference_error_px)
    if np.any(points<-.5) or np.any(points>[w-.5,h-.5]):result['review'].append('outside_frame')
    if cam.data.dof.use_dof:result['review'].append('pinhole_only')
    result.update(part=part,camera=cam.name,frame=sc.frame_current,canvas=[w,h],worldAxis=_unit(axis,3).tolist(),fractions=list(fractions),axialExtentMM=axial*scale,sectionSeparationMM=axial*scale*(fractions[1]-fractions[0]),projectionSHA256=hashlib.sha256(b''.join(v.tobytes() for v in [points,*legs])).hexdigest())
    return result
