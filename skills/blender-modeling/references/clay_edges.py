"""Geometry-guided readability of an opaque clay render. No rescaling or painting.
Use with a registered image on the same full frame. Metrics use encoded RGB8
code values, not scene-linear luminance. A weak edge is a review location only.
"""
import hashlib,math
import numpy as np


def _summary(x):
    if not x.size:return None
    lo,mid,hi=map(float,np.percentile(x,[5,50,95]))
    return dict(count=int(x.size),p05=round(lo,4),median=round(mid,4),p95=round(hi,4))


def measure_edges(rgb8,labels,*,step=2,weak=8.,region=None):
    """0 is background, -1 unknown, positive IDs are measured objects.

    Consecutive labels on each side must remain stable for step pixels. Count
    horizontal and vertical scanline transitions, not physical contour length.
    region=(left,top,right,bottom), zero-based with right and bottom excluded.
    """
    rgb=np.asarray(rgb8);ids=np.asarray(labels)
    if rgb.ndim!=3 or rgb.shape[2]!=3 or rgb.dtype!=np.uint8:raise ValueError('Expected opaque RGB uint8')
    if ids.shape!=rgb.shape[:2] or ids.dtype.kind not in 'iu' or ids.size==0 or ids.min() < -1 or ids.max()>2147483647:raise ValueError('Need matching integer object IDs, 0 background and -1 unknown')
    if type(step)!=int or not 1<=step<=32:raise ValueError('Invalid sample depth')
    if type(weak) not in (int,float) or not math.isfinite(weak) or not 0<=weak<=255:raise ValueError('Invalid review contrast')
    h,w=ids.shape;box=(0,0,w,h) if region is None else tuple(region)
    if len(box)!=4 or not all(type(n)==int for n in box) or not (0<=box[0]<box[2]<=w and 0<=box[1]<box[3]<=h):raise ValueError('Invalid crop, keep full-frame coordinates')
    x0,y0,x1,y1=box;ids=ids[y0:y1,x0:x1].astype(np.int32,copy=False);rgb=rgb[y0:y1,x0:x1]
    luma=rgb.astype(np.float32)@np.array([.2126,.7152,.0722],dtype=np.float32)
    white=(rgb.min(axis=2)>=254);black=(rgb.max(axis=2)<=1)
    def levels(mask):
        values=luma[mask];s=_summary(values)
        if s is not None:s.update(nearWhite=int(white[mask].sum()),nearBlack=int(black[mask].sum()))
        return s
    out={};edge_sets={'outer':[],'between':[]};counts={'outer':0,'between':0};clipped=0
    for axis in (0,1):
        m=ids if axis==0 else ids.T;z=luma if axis==0 else luma.T
        a=m[:,:-1];b=m[:,1:];hit=(a!=b)&(a>=0)&(b>=0)
        row,col=np.nonzero(hit);first=a[row,col];second=b[row,col];outside=(first==0)|(second==0)
        counts['outer']+=int(outside.sum());counts['between']+=int((~outside).sum())
        valid=(col>=step-1)&(col+step<m.shape[1]);clipped+=int((~valid).sum())
        for k in range(1,step):
            valid&=(m[row,(col-k).clip(0,m.shape[1]-1)]==first)&(m[row,(col+1+k).clip(0,m.shape[1]-1)]==second)
        for name,mask in [('outer',valid&outside),('between',valid&~outside)]:
            y,x=row[mask],col[mask];delta=np.abs(z[y,x-step+1]-z[y,x+step]);u,v=(x,y) if not axis else (y,x)
            edge_sets[name].append((delta,u+x0,v+y0,first[mask],second[mask],np.full(len(y),axis,dtype=np.int8)))
    for name,arrays in edge_sets.items():
        value,x,y,a,b,axes=[np.concatenate(v) for v in zip(*arrays)]
        low=np.flatnonzero(value<weak);examples=[]
        if len(low):
            picks=low[np.linspace(0,len(low)-1,min(len(low),10)).astype(int)]
            for k in picks:
                axis=int(axes[k]);offset=[1-axis,axis];pos=[int(x[k]),int(y[k])]
                samples=[[p+d*z for p,d in zip(pos,offset)] for z in (1-step,step)]
                examples.append(dict(edgeAt=pos,stepDirection=offset,ids=[int(a[k]),int(b[k])],samples=samples,contrast=round(float(value[k]),4)))
        out[name]=dict(transitions=counts[name],measured=int(len(value)),omitted=counts[name]-len(value),weakSamples=int(len(low)),weakFraction=round(len(low)/len(value),6) if len(value) else None,contrast=_summary(value),examples=examples)
    return dict(mode='clay_edges_r51',automaticApproval=False,size=[w,h],box=list(box),step=step,weakBelow=weak,objectLevels=levels(ids>0),backgroundLevels=levels(ids==0),unknownPixels=int((ids<0).sum()),borderOmissions=clipped,edges=out,
        imageRegionSHA256=hashlib.sha256(rgb.tobytes()).hexdigest(),labelRegionSHA256=hashlib.sha256(ids.tobytes()).hexdigest(),
        scope='Only stable two-sided transitions in a registered opaque clay image. Counts include both scan directions. Thin features may be omitted. No pose fitting, shape score, exposure verdict or automatic masking of weak samples.')


def first_ids(width,height,*,exclude=(),camera=None,max_pixels=2400000):
    """Ray cast evaluated camera-visible meshes. For a full, undistorted frame only.

    The returned image must be paired with the exact same camera, pose and crop.
    Unsupported camera/render conditions require a separate object-index pass.
    """
    import bpy
    from mathutils import Vector
    from mathutils.bvhtree import BVHTree
    if any(type(v)!=int or v<1 for v in (width,height,max_pixels)) or width*height>max_pixels:raise ValueError('Image outside the explicit ray budget')
    sc=bpy.context.scene;render=sc.render;bpy.context.view_layer.update();dg=bpy.context.evaluated_depsgraph_get()
    if render.use_border or render.use_motion_blur or width*render.resolution_y!=height*render.resolution_x:raise ValueError('Full frame and matching aspect required')
    if isinstance(exclude,str):raise ValueError('List the actual background objects')
    excluded=set(exclude)
    if not excluded.issubset(sc.objects.keys()):raise ValueError('Unknown excluded object')
    obj=sc.camera if camera is None else sc.objects.get(camera)
    if obj is None or obj.type!='CAMERA':raise ValueError('Choose a scene camera')
    cam=obj.evaluated_get(dg);M=np.array(cam.matrix_world.normalized());typ=cam.data.type
    if typ not in ('PERSP','ORTHO') or cam.data.dof.use_dof or not np.allclose(M[:3,:3].T@M[:3,:3],np.eye(3),atol=2.e-5):raise ValueError('Need undistorted pinhole or orthographic camera without DOF')
    if any(it.is_instance for it in dg.object_instances):raise ValueError('Provide a render ID pass for instances')
    frame=np.asarray([list(p) for p in cam.data.view_frame(scene=sc)]);x0,y0,z=frame.min(0);x1,y1,z1=frame.max(0)
    if z>=0 or abs(z-z1)>1.e-7:raise ValueError('Unsupported camera frame')
    names=['background'];P=[];T=[];parts=[];n=0
    for ob in sorted(sc.objects,key=lambda x:x.name):
        if ob.name in excluded or ob.hide_render or not ob.visible_camera or ob.type in ('EMPTY','CAMERA','LIGHT','SPEAKER','ARMATURE','LATTICE'):continue
        if ob.users_collection and all(g.hide_render for g in ob.users_collection):continue
        if ob.type not in ('MESH','CURVE','FONT','SURFACE') or not ob.visible_get() or any(m.show_render!=m.show_viewport or (m.type=='SUBSURF' and m.levels!=m.render_levels) for m in ob.modifiers):raise ValueError('Unsupported stack, visibility or type, use actual render IDs')
        ev=ob.evaluated_get(dg);me=ev.to_mesh()
        try:
            if not me:raise ValueError('No evaluated mesh')
            me.calc_loop_triangles();v=np.empty(len(me.vertices)*3,np.float32);me.vertices.foreach_get('co',v)
            t=np.empty(len(me.loop_triangles)*3,np.int32);me.loop_triangles.foreach_get('vertices',t)
            if not len(t):continue
            tr=np.asarray(ev.matrix_world);pts=v.reshape(-1,3)@tr[:3,:3].T+tr[:3,3]
            if not np.isfinite(pts).all():raise ValueError('Nonfinite geometry')
            P.append(pts);T.append(t.reshape(-1,3)+n);n+=len(pts);parts.append(np.full(len(t)//3,len(names),np.int32));names.append(ob.name)
        finally:ev.to_mesh_clear()
    if not P:raise ValueError('No measured geometry')
    tree=BVHTree.FromPolygons(np.concatenate(P).tolist(),np.concatenate(T).tolist(),all_triangles=True);table=np.concatenate(parts);del P,T,parts
    per=typ=='PERSP';right=Vector(M[:3,0]);up=Vector(M[:3,1]);back=Vector(M[:3,2]);eye=Vector(M[:3,3]);a=cam.data.clip_start;b=cam.data.clip_end
    xs=[right*u for u in x0+(x1-x0)*(np.arange(width)+.5)/width];ids=np.zeros((height,width),np.int32)
    for i,v in enumerate(y1-(y1-y0)*(np.arange(height)+.5)/height):
        base=up*v+(back*z if per else eye)
        for j,u in enumerate(xs):
            ray=(base+u)/(-z) if per else -back;origin=eye if per else base+u
            tri=tree.ray_cast(origin+ray*a,ray,float((b-a)*ray.length))[2]
            if tri is not None:ids[i,j]=table[tri]
    return ids,dict(camera=cam.name,frame=sc.frame_current,size=[width,height],names=names,excluded=sorted(excluded),projection=typ,rayCount=width*height,source='Opaque evaluated geometry without optical effects or anti-aliasing')


def read_rgb8(filename):
    """Read encoded values of an opaque 8-bit RGB PNG. Do not touch existing images."""
    from pathlib import Path
    import bpy
    path=Path(filename).resolve(strict=True)
    with path.open('rb') as f:head=f.read(26)
    if head[:8]!=b'\x89PNG\r\n\x1a\n' or head[24:26] not in (bytes((8,2)),bytes((8,6))):raise ValueError('Use an 8-bit RGB PNG with opaque pixels')
    im=bpy.data.images.load(str(path),check_existing=False)
    try:
        im.colorspace_settings.name='Non-Color';w,h=im.size
        if (w,h)!=(int.from_bytes(head[16:20],'big'),int.from_bytes(head[20:24],'big')) or im.channels!=4:raise ValueError('Unexpected image layout')
        a=np.empty(w*h*4,np.float32);im.pixels.foreach_get(a);a=a.reshape(h,w,4)
        if not np.isfinite(a).all() or np.any(a[:,:,3]<.9999):raise ValueError('Use the actual opaque plate, no alpha background')
        return np.rint(a[::-1,:,:3].clip(0,1)*255).astype(np.uint8)
    finally:bpy.data.images.remove(im)
