"""DSH Alpha 2 / R47. Measurements only. Import in a Blender background job.

The plugin already provides evaluated-mesh, strict intersection and winding
primitives. No author code, object names or fixed dimensions are assumed here.
Lengths in this interface are millimetres. No scene is saved or modified.
"""
from collections import Counter
from itertools import combinations
import hashlib,math
import bpy
import numpy as np
from mathutils import Vector
from dsh_blender_runtime.assembly.vehicle.assembled import _Mesh
from dsh_blender_runtime.assembly.vehicle.interfaces import _scan
from dsh_blender_runtime.assembly.vehicle.wheel_contacts import _probes,_closed


def vec(p):
    x=np.asarray(p,dtype=np.float64)
    if x.shape!=(3,) or not np.isfinite(x).all():raise ValueError('Expected a finite world vector')
    return x


def unit(x):
    x=vec(x);length=float(np.linalg.norm(x))
    if length<1e-12:raise ValueError('Direction cannot be zero')
    return x/length


def number(v):
    if isinstance(v,bool) or not isinstance(v,(int,float)) or not math.isfinite(v):raise ValueError('Expected a finite length')
    return float(v)


def measure(*,exclude=(),opposites=(),paths=(),seats=(),clear=(),limit=6000):
    """Inspect all evaluated visible parts except explicitly excluded scenery.

    opposites: (positive part, negative part, plane point mm, normal[, required centre margin mm])
    paths: (id, start_mm, stop_mm, expected first object name or None for open space)
    seats: (id, supported part, support, centre of local test band mm, direction toward support, half span mm, acceptable signed gap [lo,hi] mm)
    clear: pairs intended to remain disjoint. Tangent or ambiguous pairs require review.
    limit: maximum number of overlapping world-bound pairs to process, never a success criterion.
    """
    if type(limit)!=int or not 0<limit<=100000:raise ValueError('Invalid pair budget')
    if isinstance(exclude,str):raise ValueError('Give an iterable of complete object names')
    bpy.context.view_layer.update();sc=bpy.context.scene;dg=bpy.context.evaluated_depsgraph_get()
    mmu=1000.*sc.unit_settings.scale_length
    if not math.isfinite(mmu) or mmu<=0:raise ValueError('Invalid scene scale')
    excluded=set(exclude);available={o.name for o in sc.objects}
    if not excluded<=available:raise ValueError('Unknown exclusion '+str(sorted(excluded-available)))
    opposites,paths,seats,clear=map(list,(opposites,paths,seats,clear))
    mesh={};orientation={};miss={};hidden=[];stack=[];other=[];sample=hashlib.sha256(repr((sc.frame_current,mmu)).encode())
    for obj in sorted(sc.objects,key=lambda ob:ob.name):
        name=obj.name
        if name in excluded or obj.type in {'CAMERA','LIGHT','EMPTY','ARMATURE','LATTICE','SPEAKER'}:continue
        if obj.hide_render or not obj.visible_camera:
            hidden.append(name);continue
        if obj.type not in {'MESH','CURVE','SURFACE','FONT'}:other.append(name);continue
        if not obj.visible_get() or any(c.hide_render for c in obj.users_collection) or any(m.show_viewport!=m.show_render or getattr(m,'levels',None)!=getattr(m,'render_levels',None) for m in obj.modifiers):stack.append(name)
        try:m=_Mesh(obj,dg)
        except (ValueError,RuntimeError,TypeError) as e:miss[name]=type(e).__name__;continue
        orientation[name]=-1 if obj.evaluated_get(dg).matrix_world.to_3x3().determinant()<0 else 1
        mesh[name]=m;sample.update(name.encode()+b'\0');sample.update(m.xyz.tobytes());sample.update(m.indices.tobytes())
    names=sorted(mesh);inst=sum(1 for x in dg.object_instances if x.is_instance)
    if not names:raise ValueError('No measured objects')
    def require(a,b):
        if a==b or a not in mesh or b not in mesh:raise ValueError('Expected two distinct, measured objects: '+str([a,b]))
    risks=[];incomplete=[];manual=[];rayrows=[];pairs=[];seatrows=[];mirrors=[];ids=set();declared=set()
    def mark(label):
        if not isinstance(label,str) or not label.strip() or label in ids:raise ValueError('Give every sample a unique id')
        ids.add(label)
    for a,b in clear:
        require(a,b);key=tuple(sorted([a,b]))
        if key in declared:raise ValueError('Duplicate disjoint pair')
        declared.add(key)
    for row in opposites:
        if len(row) not in (4,5):raise ValueError('Malformed opposite pair')
        a,b,center,normal=row[:4];require(a,b);axis=unit(normal);point=vec(center);margin=number(row[4]) if len(row)==5 else 0.
        if margin<0:raise ValueError('Mirror margin cannot be negative')
        ranges=[];mid=[]
        for part in [a,b]:
            dots=(mesh[part].xyz*mmu-point)@axis
            lo,hi=float(dots.min()),float(dots.max());ranges.append([lo,hi]);mid.append(.5*(lo+hi))
        located=mid[0]>margin and mid[1]<-margin
        mirrors.append(dict(parts=[a,b],signedRangesMM=ranges,midpointMM=mid,oppositeCentres=located,extentMismatchMM=max(abs(ranges[0][0]+ranges[1][1]),abs(ranges[0][1]+ranges[1][0]))))
        if not located:risks.append(['wrong_side',a,b])
    def cast(m,start,axis,length):
        loc,n,face,d=m.tree().ray_cast(Vector(start/mmu),Vector(axis),float(length/mmu))
        if loc is None:return None
        return dict(part=m.name,distanceMM=float(d*mmu),hitMM=(np.array(loc)*mmu).tolist(),triangle=int(face),normalDot=orientation[m.name]*float(Vector(axis).dot(n)))
    for label,start,end,want in paths:
        mark(label);start=vec(start);delta=vec(end)-start;axis=unit(delta);span=float(np.linalg.norm(delta))
        if want is not None and want not in mesh:raise ValueError('Unknown first-hit part '+str(want))
        hits=sorted((q for m in mesh.values() if (q:=cast(m,start,axis,span)) is not None),key=lambda h:h['distanceMM'])
        first=hits[0] if hits else None;got=first['part'] if first else None
        tied=bool(first and (first['distanceMM']<1e-4 or (len(hits)>1 and hits[1]['distanceMM']-first['distanceMM']<1e-4)))
        state='unresolved' if tied else ('sample_matched' if got==want else 'blocked' if want is None else 'exposed_or_missing')
        if tied:incomplete.append(['ambiguous_first_hit',label])
        elif got!=want:risks.append([state,label,want,got])
        rayrows.append(dict(id=label,fromMM=start.tolist(),toMM=vec(end).tolist(),expected=want,first=first,runnerUp=hits[1] if len(hits)>1 else None,state=state))
    closures={};ranges={}
    def closed(name):
        if name not in closures:closures[name]=bool(_closed(mesh[name]))
        return closures[name]
    def extent(name,axis):
        key=(name,tuple(axis))
        if key not in ranges:
            proj=mesh[name].xyz@axis*mmu
            ranges[key]=float(proj.min()),float(proj.max())
        return ranges[key]
    for label,a,b,center,direction,half,window in seats:
        mark(label);require(a,b);o=vec(center);axis=unit(direction);span=number(half);low,high=map(number,window)
        if span<=0 or low>high:raise ValueError('Invalid contact band')
        # Start inside each side of a local band so the nearest opposing faces are sampled.
        x=cast(mesh[a],o+axis*span,-axis,span*2);y=cast(mesh[b],o-axis*span,axis,span*2)
        gap=x['distanceMM']+y['distanceMM']-2*span if x and y else None
        forward=extent(b,axis)[0]-extent(a,axis)[1]
        scale=max(1.,*(abs(q) for name in (a,b) for q in extent(name,axis)))
        lower=max(0.,forward-max(1e-6,scale*8*np.finfo(np.float64).eps))
        reliable=bool(gap is not None and closed(a) and closed(b) and max(x['normalDot'],y['normalDot'])<=-.05 and min(x['distanceMM'],y['distanceMM'])>=1e-4)
        if not reliable:incomplete.append(['seat_not_bracketed',label])
        if lower>max(0.,high):state='gap';risks.append(['separated_by_projection',label,lower])
        elif not reliable:state='unresolved'
        elif gap>high:state='gap';risks.append(['unsupported_sample',label,gap])
        elif gap<low:state='penetration';risks.append(['penetrating_sample',label,gap])
        else:state='sample_matched'
        seatrows.append(dict(id=label,parts=[a,b],gapMM=gap,separationLowerMM=float(lower),localNormalsAndBandUsable=reliable,bandMM=[low,high],partHit=x,supportHit=y,state=state))
    count=Counter();cache={'points':{},'closed':{}};near=0;checks=0;missingPairs=[];unknowns=0
    for a,b in combinations(names,2):
        x,y=mesh[a],mesh[b];gap=float(x.separation(y)*mmu);must=(a,b) in declared
        if gap>1e-4:
            count['separated_bounds']+=1
            if must:pairs.append(dict(parts=[a,b],relation='separated_bounds',lowerMM=gap,declaredClear=True))
            continue
        near+=1
        if near>limit:
            count['skipped']+=1
            if len(missingPairs)<20:missingPairs.append([a,b])
            continue
        try:row=_scan(x,y,mmu,[600000,2000000])
        except OverflowError:
            count['skipped']+=1
            if len(missingPairs)<20:missingPairs.append([a,b])
            continue
        checks+=1;inside=[];uncertain=[]
        if row['strict_pairs']:kind='strict_crossing'
        else:
            for source,target in ((x,y),(y,x)):
                point,reason=_probes(source,target,mmu,cache,[6000000])
                if point is not None:inside.append(dict(surfaceOf=source.name,inside=target.name,pointMM=point.tolist()))
                if reason:uncertain.append(reason)
            kind='interior_sample' if inside else 'surface_or_uncertain' if uncertain or row['box_pairs'] else 'no_hit_sampled'
        count[kind]+=1
        if uncertain:
            unknowns+=1
            if 'winding_budget' in uncertain:incomplete.append(['winding_budget',a,b])
        if kind in ('strict_crossing','interior_sample'):
            (risks if must else manual).append([kind,a,b])
        elif must and kind!='no_hit_sampled':manual.append(['touch_or_unknown',a,b])
        if must or kind!='no_hit_sampled':
            pairs.append(dict(parts=[a,b],declaredClear=must,relation=kind,properTrianglePairs=row['strict_pairs'],examples=row['examples'][:1],interior=inside,uncertainty=uncertain))
    if count['skipped']:incomplete.append(['pair_budget',count['skipped']])
    if inst or stack or miss or other:incomplete.append(['evaluation_scope',inst,len(stack),len(miss),len(other)])
    if not (paths or seats or opposites or declared):incomplete.append(['no_targeted_probes'])
    total=len(names)*(len(names)-1)//2
    assert total==sum(count.values()) and checks+count['skipped']==near
    return dict(mode='object_fit_r47',status='rework' if risks else 'unresolved' if incomplete or manual or unknowns else 'review_samples',automaticApproval=False,
        geometrySHA256=sample.hexdigest(),mmPerBU=mmu,parts=names,excluded=sorted(excluded),hidden=hidden,instances=inst,unmeasured=miss,renderStackReview=stack,unhandledTypes=other,
        allPairs=total,nearPairs=near,measuredNearPairs=checks,counts=dict(count),skippedExamples=missingPairs,contacts=pairs,oppositeChecks=mirrors,paths=rayrows,seats=seatrows,
        risks=risks,unresolved=incomplete,manualPairs=manual,ambiguousProbes=unknowns,
        scope='Evaluated visible geometry and explicit sampled bands. No automatic approval. Strict crossing and interior sample are geometry observations. Touch, near-coplanarity, concealed contents, design fit, nominal clearance and image fidelity need independent review. Rays report geometry, not optical transmission.')
