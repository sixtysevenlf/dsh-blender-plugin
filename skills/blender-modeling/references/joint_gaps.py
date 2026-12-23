"""Read-only R50 surface proximity audit for rigid assemblies in Blender.
Uses world millimetres and evaluated geometry. A possible connection is never a
fit verdict. Containment, fasteners, intentional clearance and load need review.
"""
from itertools import combinations
import hashlib,math
import numpy as np

def _bounds(block_a,block_b):
    """Upper bound from witnessed points. Lower bound from projection onto their direction."""
    n=len(block_a);ds=np.full(n,np.inf);x=np.zeros((n,3));y=x.copy()
    dot=lambda u,v:np.einsum('ij,ij->i',u,v)
    def keep(a,b,mask=None):
        v=b-a;d=dot(v,v);better=d<ds
        if mask is not None:better&=mask
        ds[better]=d[better];x[better]=a[better];y[better]=b[better]
    def divide(a,b):return np.divide(a,b,out=np.zeros_like(a),where=abs(b)>1.e-27)
    def vertex(p,t,flip):
        a,b,c=t.transpose(1,0,2);u=b-a;v=c-a;w=p-a;nn=np.cross(u,v);den=dot(nn,nn)
        r=divide(dot(np.cross(w,v),nn),den);s=divide(dot(np.cross(u,w),nn),den)
        q=a+r[:,None]*u+s[:,None]*v;valid=(r>=0)&(s>=0)&(r+s<=1)&(den>1e-27)
        keep(q,p,valid) if flip else keep(p,q,valid)
        for a,b in [(a,b),(b,c),(c,a)]:
            u=b-a;t=divide(dot(p-a,u),dot(u,u)).clip(0,1);q=a+t[:,None]*u
            keep(q,p) if flip else keep(p,q)
    for i in range(3):
        vertex(block_a[:,i],block_b,False);vertex(block_b[:,i],block_a,True)
    for i in range(3):
        a=block_a[:,i];u=block_a[:,(i+1)%3]-a
        for j in range(3):
            b=block_b[:,j];v=block_b[:,(j+1)%3]-b;nn=np.cross(u,v);den=dot(nn,nn);w=b-a
            s=divide(dot(np.cross(w,v),nn),den);t=divide(dot(np.cross(w,u),nn),den)
            keep(a+s[:,None]*u,b+t[:,None]*v,(s>=0)&(s<=1)&(t>=0)&(t<=1)&(den>1.e-27))
    lengths=np.sqrt(ds);axis=(y-x)/np.maximum(lengths,1.e-18)[:,None]
    low=np.maximum(0.,np.einsum('ijk,ik->ij',block_b,axis).min(axis=1)-np.einsum('ijk,ik->ij',block_a,axis).max(axis=1))
    if not np.isfinite(lengths).all() or not np.isfinite(low).all():raise ArithmeticError('Unreliable projection')
    low=np.minimum(lengths,low)
    return low,lengths,x,y

class _Index:
    def __init__(self,tri):
        self.tri=np.asarray(tri,dtype=float);self.lo=self.tri.min(axis=1);self.hi=self.tri.max(axis=1);self.mid=(self.lo+self.hi)*.5
        if self.tri.ndim!=3 or self.tri.shape[1:]!=(3,3) or len(self.tri)==0 or not np.isfinite(self.tri).all():raise ValueError('Expected a finite triangle array')
        self.root=self.build(np.arange(len(self.tri)))
    def build(self,ids):
        lo=self.lo[ids].min(axis=0);hi=self.hi[ids].max(axis=0);kids=None
        if len(ids)>48:
            points=self.mid[ids];cut=len(ids)//2;axis=np.ptp(points,axis=0).argmax();idx=np.argpartition(points[:,axis],cut);kids=(self.build(ids[idx[:cut]]),self.build(ids[idx[cut:]]))
        return lo,hi,ids,kids


def _gap(a,b):
    return float(np.linalg.norm(np.maximum(0.,np.maximum(a[0]-b[1],b[0]-a[1]))))


def _range(A,B,radius,budget):
    # Every skipped pair contributes a proved box lower bound or forces unknown.
    # An actual pair of surface points only provides an upper bound. At an
    # intersection the two projection intervals overlap, so the lower bound is 0.
    low=radius;high=math.inf;witness=None;tested=dropped=0;stash=[];count=0
    total=len(A.tri)*len(B.tri);stack=[(A.root,B.root)];complete=True
    def flush():
        nonlocal low,high,witness,tested,count
        if not count:return
        i,j=np.vstack(stash).T;small,large,x,y=_bounds(A.tri[i],B.tri[j]);k=int(large.argmin())
        low=min(low,float(small.min()));tested+=len(i)
        if large[k]<high:
            high=float(large[k]);witness=dict(indices=[int(i[k]),int(j[k])],onPartMM=x[k].tolist(),onOtherMM=y[k].tolist())
        stash.clear();count=0
    while stack:
        if budget[1]<=0:complete=False;break
        budget[1]-=1;u,v=stack.pop();na,nb=len(u[2]),len(v[2])
        if _gap(u,v)>radius:dropped+=na*nb;continue
        if u[3] and (not v[3] or na>=nb):stack.extend((kid,v) for kid in u[3]);continue
        if v[3]:stack.extend((u,kid) for kid in v[3]);continue
        i,j=u[2],v[2]
        d=np.maximum(0.,np.maximum(A.lo[i,None,:]-B.hi[j][None,:,:],B.lo[j][None,:,:]-A.hi[i,None,:]))
        r,s=np.where((d*d).sum(axis=-1)<=radius*radius);dropped+=na*nb-len(r)
        if not len(r):continue
        if len(r)>budget[0]:complete=False;break
        budget[0]-=len(r);stash.append(np.column_stack((i[r],j[s])));count+=len(r)
        if count>=8192:flush()
    flush();rest=total-tested-dropped
    if rest<0 or (complete and rest):raise ArithmeticError('Missing triangle pairs')
    return dict(tested=tested,boxPruned=dropped,notTested=rest,trianglePairs=total,lower=low if complete else 0.,upper=high if witness else None,witness=witness)


def _names(values,allowed):
    if isinstance(values,(str,bytes)):raise ValueError('Provide a sequence of object names')
    rows=list(values)
    if any(not isinstance(x,str) or not x or x not in allowed for x in rows) or len(set(rows))!=len(rows):raise ValueError('Unknown, missing, or duplicate object name')
    return rows


def joint_gaps(*,max_gap_mm,roots=(),required=(),exclude=(),search_mm=None,limit=2000000,node_limit=500000,pair_limit=20000):
    """Find parts that cannot reach any chosen root through close surface pairs.

    max_gap_mm is a diagnostic distance in world mm. Pick it from the design.
    roots are known bases, required lists specific (part, other) surface joints.
    search_mm controls the extent of the distance measurement, not tolerance.
    All pairs are considered, with budget exhaustion kept as possible edges.
    Only evaluated surfaces are tested, not common solid volume or load paths.
    """
    import bpy
    from dsh_blender_runtime.assembly.vehicle.assembled import _Mesh
    if type(max_gap_mm) not in (int,float) or not math.isfinite(max_gap_mm) or max_gap_mm<0:raise ValueError('A nonnegative gap in mm is required')
    if search_mm is None:search_mm=max(.5,2.*max_gap_mm)
    if type(search_mm) not in (int,float) or not math.isfinite(search_mm) or search_mm<=max_gap_mm:raise ValueError('Search radius must exceed tolerance')
    for n,cap in [(limit,20000000),(node_limit,5000000),(pair_limit,100000)]:
        if type(n)!=int or n<1 or n>cap:raise ValueError('Invalid work budget')
    sc=bpy.context.scene;mm=1000.*sc.unit_settings.scale_length
    if not math.isfinite(mm) or mm<=0:raise ValueError('Check world units')
    bpy.context.view_layer.update();dg=bpy.context.evaluated_depsgraph_get();all_names={o.name for o in sc.objects};excluded=set(_names(exclude,all_names))
    data={};boxes={};indices={};skipped={};stack=[];hidden=[];guard={};h=hashlib.sha256(repr((sc.frame_current,mm)).encode())
    for obj in sorted(sc.objects,key=lambda x:x.name):
        name=obj.name
        if name in excluded or obj.type in {'CAMERA','LIGHT','EMPTY','ARMATURE','LATTICE','SPEAKER'}:continue
        if obj.hide_render or not obj.visible_camera or (obj.users_collection and all(g.hide_render for g in obj.users_collection)):
            hidden.append(name);continue
        if obj.type not in {'MESH','CURVE','SURFACE','FONT'}:skipped[name]=obj.type;continue
        if not obj.visible_get() or obj.is_instancer or any(m.show_render!=m.show_viewport or (m.type=='SUBSURF' and m.render_levels!=m.levels) for m in obj.modifiers):stack.append(name)
        try:mesh=_Mesh(obj,dg)
        except (ValueError,RuntimeError,TypeError) as e:skipped[name]=type(e).__name__;continue
        xyz=mesh.xyz*mm;tri=mesh.indices
        if not len(tri) or not np.isfinite(xyz).all():skipped[name]='invalid_geometry';continue
        used=xyz[np.unique(tri)];boxes[name]=(used.min(0),used.max(0));data[name]=(xyz,tri)
        guard[name]=max(1.e-4,float(np.max(np.abs(used)))*8.*float(np.finfo(np.float32).eps))
        h.update(name.encode()+b'\0');h.update(xyz.tobytes());h.update(tri.tobytes())
    if not data:raise ValueError('No measurable parts')
    names=sorted(data);base=_names(roots,data);inst=sum(int(v.is_instance) for v in dg.object_instances)
    need=set()
    for row in required:
        pair=_names(row,data)
        if len(pair)!=2 or tuple(sorted(pair)) in need:raise ValueError('Two distinct parts per unique interface')
        need.add(tuple(sorted(pair)))
    def index(name):
        if name not in indices:
            xyz,tri=data[name];indices[name]=_Index(xyz[tri])
        return indices[name]
    total=len(names)*(len(names)-1)//2
    if total>pair_limit:raise ValueError('Too many object pairs for this budget. Split explicitly and review cross-group joints.')
    budget=[limit,node_limit];links={n:set() for n in names};details=[];unresolved=[];failed=[];separated=0;nearest={x:math.inf for x in names};rows=[]
    for a,b in combinations(names,2):
        req=(a,b) in need;err=guard[a]+guard[b];box=max(0.,_gap(boxes[a],boxes[b])-err)
        rows.append((not req,box,a,b,err))
    for optional,box,a,b,err in sorted(rows):
        result=dict(parts=[a,b],required=not optional,marginMM=err,boxLowerMM=box,lowerMM=box,upperMM=None);reason=None
        if box<=max_gap_mm or (not optional and box<=search_mm):
            try:
                info=_range(index(a),index(b),search_mm+err,budget);lo,hi=info.pop('lower'),info.pop('upper')
                result.update(info,lowerMM=max(box,lo-err),upperMM=None if hi is None else hi+err)
                if info['notTested']:reason='budget'
            except (ArithmeticError,FloatingPointError):reason='precision'
        lower=result['lowerMM'];upper=result['upperMM'];nearest[a]=min(nearest[a],lower);nearest[b]=min(nearest[b],lower)
        if reason:
            state='unknown';unresolved.append([a,b,reason])
        elif lower>max_gap_mm:
            state='separated';separated+=1
            if not optional:failed.append([a,b,lower])
        elif upper is not None and upper<=max_gap_mm:state='surface_near'
        else:state='unknown';unresolved.append([a,b,'touch_intersection_or_threshold'])
        if state!='separated':links[a].add(b);links[b].add(a)
        result['state']=state
        if not optional or state!='separated' or 'tested' in result:details.append(result)
    groups=[];seen=set();seeds=set(base)
    for name in names:
        if name in seen:continue
        pending=[name];component=set()
        while pending:
            v=pending.pop()
            if v not in component:component.add(v);pending.extend(links[v]-component)
        seen.update(component);groups.append(sorted(component))
    unknown_scope=bool(skipped or inst or stack)
    detached=[grp for grp in groups if seeds.isdisjoint(grp)] if seeds and not unknown_scope else None
    return dict(mode='joint_gaps_r50',automaticApproval=False,geometrySHA256=h.hexdigest(),maxGapMM=max_gap_mm,searchMM=search_mm,mmPerBU=mm,roots=sorted(seeds),parts=names,excluded=sorted(excluded),hidden=hidden,unmeasured=skipped,renderStackReview=stack,instances=inst,
        totalPairs=total,separatedPairs=separated,possibleEdges=total-separated,groups=groups,disconnectedFromRoots=detached,requiredCount=len(need),requiredSurfaceGaps=failed,unresolved=unresolved,details=details,
        nearestLowerMM={k:v if math.isfinite(v) else None for k,v in nearest.items()},triangleBudgetUsed=limit-budget[0],nodeBudgetUsed=node_limit-budget[1],
        scope='Visible evaluated object surfaces in the declared scope. Each object is one graph node, which can hide disconnected islands. Only proved gaps remove edges. Possible edges include interpenetration, threshold ambiguity, or incomplete work. Surface separation does not rule out containment. No support, joint, stability or clearance approval.')
