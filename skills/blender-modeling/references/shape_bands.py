"""Review negative space on paired masks. No resizing, segmentation, or scene writes.
Input is a list or array of rows. Each pixel is 1 (inside), 0 (outside) or -1
(unknown). Use the same scale and camera. Angles increase clockwise from +X.
"""
import math
import numpy as np

def _mask(v):
    x=np.asarray(v)
    if x.ndim!=2 or min(x.shape)<2 or x.dtype.kind not in 'biuf' or not np.all(np.isin(x,[-1,0,1])):
        raise ValueError('Expected a rectangular 2D ternary mask, values -1,0,1')
    return x.astype(np.int8,copy=False)

def _runs(q,closed):
    v=np.asarray(q,dtype=bool);n=len(v)
    if not v.any():return []
    if v.all():return [(0,n)]
    starts=np.flatnonzero(v&~np.roll(v,1)) if closed else np.flatnonzero(v&~np.r_[False,v[:-1]])
    out=[]
    for st in starts:
        k=int(st);end=k+1
        while end<k+n and (closed or end<n) and v[end%n]:end+=1
        out.append((k,end-k))
    return sorted(out,key=lambda x:(-x[1],x[0]))

def _profile(ref,actual,x,y,closed):
    h,w=ref.shape;u=np.floor(x+.5).astype(np.int64);v=np.floor(y+.5).astype(np.int64)
    valid=(u>=0)&(u<w)&(v>=0)&(v<h)
    a=np.full(len(u),-1,dtype=np.int8);b=a.copy();a[valid]=ref[v[valid],u[valid]];b[valid]=actual[v[valid],u[valid]]
    shared=(a>=0)&(b>=0);n=len(x);scale=360/n if closed else float(np.hypot(x[-1]-x[0],y[-1]-y[0]))/(n-1)
    def spans(flag):
        rows=_runs(flag,closed)
        return [dict(first=i,count=m,start=round(i*scale,5),span=round((m if closed else m-1)*scale,5),wraps=bool(i+m>n),fromXY=[int(u[i]),int(v[i])],toXY=[int(u[(i+m-1)%n]),int(v[(i+m-1)%n])]) for i,m in rows]
    def pct(m):return round(100*int((m&shared).sum())/int(shared.sum()),4) if shared.any() else None
    return dict(samples=n,paired=int(shared.sum()),unknown=int((~shared).sum()),offCanvas=int((~valid).sum()),referencePct=pct(a==1),candidatePct=pct(b==1),missingPct=pct((a==1)&(b==0)),extraPct=pct((a==0)&(b==1)),
                referenceSpaces=spans(shared&(a==0)),candidateSpaces=spans(shared&(b==0)),missing=spans((a==1)&(b==0)),extra=spans((a==0)&(b==1)),unknownRuns=spans(~shared),units='degrees' if closed else 'px',uniquePixels=len(set(zip(u[valid].tolist(),v[valid].tolist()))))

def compare(reference, candidate, *, center=None, radii=(), segments=(), samples=720, alignment='unknown'):
    """Return sampled mismatch spans, never an acceptance verdict. Coordinates are pixel centres."""
    a,b=_mask(reference),_mask(candidate)
    if a.shape!=b.shape:raise ValueError('Provide paired masks on the same canvas, do not stretch')
    if alignment not in ('unknown','fixed_camera','registered'):raise ValueError('State the actual alignment method')
    if type(samples)!=int or not 16<=samples<=65536:raise ValueError('Invalid ring sampling count')
    def point(p):
        t=np.asarray(p,dtype=float)
        if t.shape!=(2,) or not np.isfinite(t).all() or np.abs(t).max()>1e8:raise ValueError('Use finite XY points')
        return t
    rr=list(radii);ss=list(segments)
    if not (rr or ss) or len(rr)+len(ss)>256:raise ValueError('Give 1 to 256 profiles')
    out=[];angles=np.arange(samples)*math.tau/samples
    if rr:
        cx,cy=point(center)
        for r in rr:
            if isinstance(r,bool) or not isinstance(r,(float,int)) or not math.isfinite(r) or not 0<r<=1e8:raise ValueError('Invalid radius')
            out.append(dict(radiusPx=r,center=[float(cx),float(cy)],**_profile(a,b,cx+r*np.cos(angles),cy+r*np.sin(angles),True)))
    for start,end in ss:
        p,q=point(start),point(end);distance=float(np.linalg.norm(p-q))
        if not 0<distance<=65535:raise ValueError('Invalid segment length')
        xy=np.linspace(p,q,math.ceil(distance)+1);out.append(dict(segment=[p.tolist(),q.tolist()],**_profile(a,b,*xy.T,False)))
    return dict(canvas=[a.shape[1],a.shape[0]],pixelOrigin='top-left centre (0,0). Clockwise from +X. Linear spans measure first to last sample centre.',alignment=alignment,automaticApproval=False,complete=all(o['unknown']==0 for o in out),diagnosticOnly=True,profiles=out)
