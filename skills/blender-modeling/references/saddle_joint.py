"""Construct two editable hollow tubes, with a conforming external fishmouth.
All lengths and output vertices use world millimetres. No scene changes. Straight
centrelines intersect at origin_mm. The main tube remains unperforated.
"""
import math
import numpy as np


def _scalar(v):
    if type(v) not in (float,int) or not math.isfinite(v):raise ValueError('Finite dimensions required')
    return float(v)


def _vector(v,unit=False):
    a=np.asarray(v,dtype=np.float64)
    if a.shape!=(3,) or not np.isfinite(a).all():raise ValueError('Use finite world xyz')
    if not unit:return a
    m=float(np.linalg.norm(a))
    if not math.isfinite(m) or m<1.e-10:raise ValueError('Zero or invalid axis')
    return a/m


def saddle_joint(*,origin_mm,post_axis,branch_axis,post_radius_mm,post_wall_mm,branch_radius_mm,branch_wall_mm,post_half_mm,branch_end_mm,axial_gap_mm=0.,segments=64):
    """Return mesh arrays for one external joint. The axes are world directions.

    post_half_mm extends each way from the intersection of the axes. branch_end_mm
    measures from that intersection to the free end. The optional gap translates
    the cut surface along the branch axis, not along the post's normal. Generate
    the two pieces with a common station set. No global boolean or thin overlap.
    """
    O=_vector(origin_mm);u=_vector(post_axis,True);b=_vector(branch_axis,True)
    R,W,r,w,H,L,g=map(_scalar,(post_radius_mm,post_wall_mm,branch_radius_mm,branch_wall_mm,post_half_mm,branch_end_mm,axial_gap_mm))
    if not (0<W<R and 0<w<r<R and g>=0 and H>0 and L>0):raise ValueError('Require nonnegative clearance and two valid walls, with smaller branch')
    if type(segments)!=int or not 12<=segments<=256 or segments%4:raise ValueError('Use 12..256 samples divisible by four')
    cos=float(np.dot(u,b));sin=float(np.linalg.norm(np.cross(u,b)))
    if sin<.2:raise ValueError('Too close to a parallel joint')
    e=(b-cos*u)/sin;v=np.cross(u,e);z=np.cross(b,v)
    # A vertex of the actual faceted post at +e defines the phase of both meshes.
    scale=max(R,H,L,float(np.max(abs(O))),1.);eps=max(1.e-7,scale*2.e-7)
    if min(W,w,r-w,R-W,R-r)<eps*8:raise ValueError('Resolve units, size and origin before meshing')
    dtheta=math.tau/segments;quarter=segments//4
    c=np.cos(np.arange(segments)*dtheta);s=np.sin(np.arange(segments)*dtheta);c[abs(c)<1.e-14]=0;s[abs(s)<1.e-14]=0
    post=[];postfaces=[]
    for radius,h in [(R,-H),(R,H),(R-W,-H),(R-W,H)]:
        post.extend((O+h*u+radius*(c[:,None]*e+s[:,None]*v)).tolist())
    N=segments
    for i in range(N):
        j=(i+1)%N
        postfaces.extend([[i,j,N+j,N+i],[2*N+j,2*N+i,3*N+i,3*N+j],[N+i,N+j,3*N+j,3*N+i],[j,i,2*N+i,2*N+j]])
    # Split the annular cut at every edge of the carrier, both branch radii,
    # and the axes of symmetry, so a closing face never bridges a curved chord.
    angles=np.arange(-quarter,quarter+1)*dtheta;P=R*np.sin(angles);X=R*np.cos(angles);ri=r-w
    anchors=[-r,-ri,0.,ri,r]
    # A mathematically identical station can differ by a few ulps in sin().
    levels=sorted(anchors+[float(x) for x in P if -r<x<r and min(abs(x-q) for q in anchors)>32.*np.finfo(float).eps*R])
    for k in range(len(levels)-1):
        if levels[k+1]-levels[k]<eps:raise ValueError('Nearly coincident feature stations, adjust radial sampling')
    for radius in [r,ri]:
        for y in radius*np.sin(angles):
            if min(abs(y-t) for t in levels)>eps:levels.append(float(y))
    levels.sort();lookup={};coords=[];endpos=[];cut=[];edges={};face_area=0.;lengths=[]
    def vertex(y,height):
        key=(y,height)
        if key in lookup:return lookup[key]
        x=float(np.interp(y,P,X));along=(x+cos*height)/sin+g
        on=O+along*b+y*v+height*z;end=O+L*b+y*v+height*z
        if L-along<=eps or along<=eps:raise ValueError('Branch end or near-side assumption invalid')
        if abs(float(np.dot(on-O,u)))>=H-eps:raise ValueError('Cut extends past finite post')
        ix=len(coords);lookup[key]=ix;coords.append(on);endpos.append(end);lengths.append(L-along);return ix
    def patch(ids):
        nonlocal face_area
        q=list(dict.fromkeys(ids))
        if len(q)<3:raise ValueError('Collapsed annular patch')
        face_area+=sum(.5*float(np.linalg.norm(np.cross(coords[q[j]]-coords[q[0]],coords[q[j+1]]-coords[q[0]]))) for j in range(1,len(q)-1))
        cut.append(q)
        for i,j in zip(q,q[1:]+q[:1]):
            if (j,i) in edges:del edges[(j,i)]
            elif (i,j) in edges:raise ArithmeticError('Inconsistent winding')
            else:edges[i,j]=True
    def h(rad,y):return math.sqrt(max(0.,(rad-y)*(rad+y)))
    for a,d in zip(levels,levels[1:]):
        ra,rd=h(r,a),h(r,d);ia,id0=h(ri,a),h(ri,d)
        patch([vertex(a,ia),vertex(d,id0),vertex(d,rd),vertex(a,ra)])
        patch([vertex(a,-ra),vertex(d,-rd),vertex(d,-id0),vertex(a,-ia)])
    m=len(coords);branchfaces=[q[::-1] for q in cut]+[[m+i for i in q] for q in cut]+[[i,j,m+j,m+i] for i,j in edges]
    def build(vertices,faces):
        p=np.asarray(vertices,dtype=np.float64);counts=set();minimum=math.inf
        if not np.isfinite(p).all():raise ValueError('Non-finite vertices')
        for face in faces:
            for a,d in zip(face,face[1:]+face[:1]):
                if a==d or (a,d) in counts:raise ArithmeticError('Duplicate oriented edge')
                counts.add((a,d));minimum=min(minimum,float(np.linalg.norm(p[a]-p[d])))
        if minimum<eps or not all((d,a) in counts for a,d in counts):raise ArithmeticError('Small or open edge')
        return dict(verticesMM=p.tolist(),faces=faces,minEdgeMM=minimum)
    postdata=build(post,postfaces);branchdata=build(coords+endpos,branchfaces)
    return dict(mode='saddle_joint_r53',automaticApproval=False,post=postdata,branch=branchdata,cutFaceCount=len(cut),cutAreaMM2=face_area,axialGapMM=g,intersectionAngleDeg=math.degrees(math.acos(np.clip(cos,-1.,1.))),shortestBranchEdgeAlongAxisMM=min(lengths),carrierPhase=e.tolist(),
                scope='Two straight hollow tubes with intersecting axes. The post wall is intact. The analytic design uses their common polygonal cross-sections. Recheck after modifiers, transforms and assembly. No welding, clearance, strength or manufacturing approval.')


def add_piece(piece,name,collection=None):
    """Create only the requested new mesh in the current scene. Never replace existing data."""
    import bpy
    sc=bpy.context.scene;mm=1000.*sc.unit_settings.scale_length
    if not isinstance(name,str) or not name.strip() or bpy.data.objects.get(name) is not None:raise ValueError('Choose a new object name')
    if not math.isfinite(mm) or mm<=0:raise ValueError('Check scene unit scale')
    pts=np.asarray(piece['verticesMM'],dtype=float)/mm;faces=piece['faces']
    if pts.ndim!=2 or pts.shape[1]!=3 or not np.isfinite(pts).all() or not len(faces):raise ValueError('Expected new mesh data')
    if any(len(f)<3 or any(type(i)!=int or not 0<=i<len(pts) for i in f) for f in faces):raise ValueError('Invalid polygon')
    me=bpy.data.meshes.new(name);ob=None
    try:
        me.from_pydata(pts.tolist(),[],faces);me.update()
        if me.validate(verbose=False):raise ValueError('Geometry could not be transferred unchanged')
        ob=bpy.data.objects.new(name,me);(collection if collection is not None else sc.collection).objects.link(ob);return ob
    except Exception:
        if ob is not None:bpy.data.objects.remove(ob,do_unlink=True)
        if not me.users:bpy.data.meshes.remove(me)
        raise
