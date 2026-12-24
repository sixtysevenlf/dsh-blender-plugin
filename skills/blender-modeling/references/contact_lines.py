"""Sample disjoint interfaces of two evaluated closed solids, in world mm.
No writes to the scene. Directed gaps and local intersection lengths are different.
An empty line is unknown. No sample authorizes assembly or manufacturing.
"""
import math
import hashlib
import numpy as np


def _v(v):
    a=np.asarray(v)
    if a.dtype.kind not in 'iuf' or a.shape!=(3,) or not np.isfinite(a).all():
        raise ValueError('Expected a finite numeric 3-vector')
    return a.astype(float)


def _solid(xyz,faces):
    p=np.asarray(xyz,dtype=float); t=np.asarray(faces)
    if p.ndim!=2 or p.shape[1]!=3 or t.ndim!=2 or t.shape[1]!=3 or not len(t) or t.dtype.kind not in 'iu':
        raise ValueError('Expected indexed triangles')
    if t.min()<0 or t.max()>=len(p) or not np.isfinite(p).all():raise ValueError('Invalid vertices')
    edges=np.concatenate([t[:,(0,1)],t[:,(1,2)],t[:,(2,0)]]).astype(np.int64)
    keys=edges.min(1)*len(p)+edges.max(1);_,idx,counts=np.unique(keys,return_inverse=True,return_counts=True)
    signs=np.where(edges[:,0]<edges[:,1],1.,-1.)
    if np.any(counts!=2) or np.any(np.bincount(idx.reshape(-1),weights=signs)!=0):return None
    v=p[t];a=v[:,0];e=v[:,1]-a;f=v[:,2]-a;w=np.cross(e,f);s=np.linalg.norm(w,axis=1)
    if np.any(s<1.e-12):return None
    return a,e,f,w/s[:,None],s


def _inside(solid,origin,n,eps):
    if solid is None:return [],'open_inconsistent_or_degenerate'
    a,e,f,w,area=solid;d=w@n;r=origin-a
    # A finite line segment containing the projection of every triangle. Only
    # triangles whose projected box includes this line can affect the result.
    u=np.cross(n,np.eye(3)[np.argmin(abs(n))]);u/=np.linalg.norm(u);v=np.cross(n,u)
    keep=np.ones(len(a),bool)
    for axis in (u,v):
        x=-r@axis;y=x+e@axis;z=x+f@axis
        keep&=(np.minimum(np.minimum(x,y),z)<=eps)&(np.maximum(np.maximum(x,y),z)>=-eps)
    dot=lambda a,b:np.einsum('ij,ij->i',a,b)
    plane=dot(r,w);parallel=abs(d)<1.e-9
    if np.any(keep&parallel&(abs(plane)<=eps)):return [],'coplanar_or_tangent'
    sel=np.flatnonzero(keep&~parallel)
    if not len(sel):return [],'miss'
    q=-plane[sel]/d[sel];rel=r[sel]+q[:,None]*n
    b=dot(np.cross(rel,f[sel]),w[sel])/area[sel];c=dot(np.cross(e[sel],rel),w[sel])/area[sel]
    bc=np.column_stack((1.-b-c,b,c))
    lengths=np.column_stack([np.linalg.norm(x,axis=1) for x in (e[sel]-f[sel],f[sel],e[sel])])
    edge=(bc*area[sel,None]/lengths).min(axis=1);hit=edge>=-eps
    if not np.any(hit):return [],'miss'
    if np.any(edge[hit]<=eps):return [],'edge_ambiguity'
    order=np.argsort(q[hit]);dist=q[hit][order];normal=d[sel][hit][order]
    if not np.isfinite(dist).all() or np.any(abs(normal)<.05):return [],'grazing_or_nonfinite'
    if len(dist)%2 or np.any(normal[::2]>=0) or np.any(normal[1::2]<=0) or np.any(np.diff(dist)<=2*eps):
        return [],'winding_or_close_layers'
    return [(float(x),float(y),float(i),float(j)) for x,y,i,j in zip(dist[::2],dist[1::2],normal[::2],normal[1::2])],None


def _measure(A,B,rows,half_mm,band_mm,budget):
    rows=list(rows)
    if not 1<=len(rows)<=512 or type(budget)!=int or budget<=0:raise ValueError('Invalid line count or budget')
    if band_mm is not None and (not isinstance(band_mm,(list,tuple)) or len(band_mm)!=2):raise ValueError('Invalid band')
    nums=[half_mm]+([] if band_mm is None else list(band_mm))
    if any(type(x) not in (int,float) or not math.isfinite(x) for x in nums) or half_mm<=0:raise ValueError('Invalid length')
    if band_mm is not None and not -2*half_mm<band_mm[0]<=band_mm[1]<2*half_mm:raise ValueError('Out of range band')
    solids=[_solid(*m) for m in (A,B)]
    scale=max(1.,*(float(np.max(np.abs(m[0]))) for m in (A,B)));unit=8.*float(np.finfo(np.float32).eps)
    cost=len(A[1])+len(B[1]);seen=set();out=[]
    for label,center,direction in rows:
        if not isinstance(label,str) or not label.strip() or label in seen:raise ValueError('Unique line names required')
        seen.add(label);o=_v(center);n=_v(direction);l=float(np.linalg.norm(n))
        if not math.isfinite(l) or l<1.e-12:raise ValueError('Invalid direction')
        n/=l;eps=max(1.e-5,unit*max(scale,float(np.max(np.abs(o)))))
        rec=dict(id=label,originMM=o.tolist(),axis=n.tolist(),gapMM=None,overlapMM=None,state='unknown',reason=None)
        out.append(rec)
        if cost>budget:rec['reason']='budget';continue
        budget-=cost
        aa,xa=_inside(solids[0],o,n,eps);bb,xb=_inside(solids[1],o,n,eps)
        if xa or xb:rec['reason']=[xa,xb];continue
        inside=[[max(-half_mm,x,a),min(half_mm,y,b)] for x,y,_,_ in aa for a,b,_,_ in bb if max(-half_mm,x,a)<min(half_mm,y,b)]
        rec['commonIntervalsMM']=inside;rec['overlapMM']=sum(y-x for x,y in inside)
        ends=[(y,j) for x,y,i,j in aa if abs(y)<=half_mm+eps];starts=[(x,i) for x,y,i,j in bb if abs(x)<=half_mm+eps]
        if len(ends)!=1 or len(starts)!=1:rec['reason']='multiple_or_missing_faces';continue
        (x,dx),(y,dy)=ends[0],starts[0];unc=eps*(1/abs(dx)+1/abs(dy))
        if max(abs(x),abs(y))+unc>=half_mm:rec['reason']='span_boundary';continue
        gap=y-x;rec.update(gapMM=gap,marginMM=unc,exitMM=(o+x*n).tolist(),entryMM=(o+y*n).tolist())
        if gap < -unc and not any(b-a>unc and a<=x and b>=y for a,b in inside):rec['reason']='inverted_or_unrelated_faces';continue
        if rec['overlapMM']>max(0.,-gap)+unc:rec['reason']='other_overlap';continue
        if band_mm is None:rec['state']='measured'
        elif gap-unc>band_mm[1]:rec['state']='gap'
        elif gap+unc<band_mm[0]:rec['state']='below_band'
        elif gap-unc>=band_mm[0] and gap+unc<=band_mm[1]:rec['state']='sample_in_band'
        else:rec['reason']='threshold'
    return dict(rows=out,unknown=[r['id'] for r in out if r['state']=='unknown'],halfMM=half_mm,bandMM=band_mm,automaticApproval=False,scope='Sampled axial intervals only. No global fit, weld, load or clearance verdict.')


def contact_lines(part,support,rows,*,half_mm,band_mm=None,budget=8000000):
    """Rows are (id, world centre mm, direction from part toward support)."""
    import bpy
    if part==support:raise ValueError('Use different parts')
    sc=bpy.context.scene;scale=1000.*sc.unit_settings.scale_length
    if not math.isfinite(scale) or scale<=0:raise ValueError('Invalid scene units')
    bpy.context.view_layer.update();dg=bpy.context.evaluated_depsgraph_get();data=[];h=hashlib.sha256()
    for name in (part,support):
        obj=sc.objects.get(name)
        if not obj or obj.type not in {'MESH','CURVE','SURFACE','FONT'} or obj.hide_render or not obj.visible_get() or not obj.visible_camera or any(c.hide_render for c in obj.users_collection):raise ValueError('Expected two visible parts')
        if any(m.show_render!=m.show_viewport or getattr(m,'levels',None)!=getattr(m,'render_levels',None) for m in obj.modifiers):raise ValueError('Resolve differing render stacks first')
        ev=obj.evaluated_get(dg);mesh=ev.to_mesh()
        try:
            mesh.calc_loop_triangles();p=np.empty(3*len(mesh.vertices),np.float32);t=np.empty(3*len(mesh.loop_triangles),np.int32)
            mesh.vertices.foreach_get('co',p);mesh.loop_triangles.foreach_get('vertices',t)
            M=np.asarray(ev.matrix_world,dtype=float);p=(p.reshape(-1,3)@M[:3,:3].T+M[:3,3])*scale;t=t.reshape(-1,3)
            if np.linalg.det(M[:3,:3])<0:t=t[:,::-1].copy()
            data.append((p,t));h.update(p.tobytes());h.update(t.tobytes())
        finally:ev.to_mesh_clear()
    report=_measure(*data,rows,half_mm,band_mm,budget)
    report.update(parts=[part,support],mmPerBU=scale,geometrySHA256=h.hexdigest(),frame=sc.frame_current,instancesExcluded=sum(int(x.is_instance) for x in dg.object_instances))
    return report
