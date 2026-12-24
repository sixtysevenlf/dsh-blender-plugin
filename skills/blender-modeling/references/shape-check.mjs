// DSH blender-modeling · R23. Offline measurement audit. No image, scene or network access.
// Usage: node shape-check.mjs --fidelity file.json | --fidelity-example | --primary file.json | --primary-example | --example | --self-test | --canvas REF_WxH CANDIDATE_WxH | report.json | -
import {readFileSync} from 'node:fs'
import {pathToFileURL} from 'node:url'
import assert from 'node:assert/strict'

const okName = v => typeof v === 'string' && v.trim().length > 0
const xy = p => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite)
const size = a => xy(a) && a.every(x => Number.isSafeInteger(x) && x > 0 && x <= 1e7)
const inFrame = (p,s) => xy(p) && p.every((x,i) => x>=0 && x<=s[i])
const round = x => Math.round(x*1e6)/1e6
const need = (v, why) => { if (!v) throw new Error(why) }
const unique = (rows, key) => Array.isArray(rows) && rows.every(r=>okName(r?.[key])) &&
  new Set(rows.map(r=>r[key].trim())).size === rows.length

// Accept integer rounding of a single scale only if the two rounding intervals intersect.
export function resizeInfo(from,to) {
  need(size(from) && size(to), 'resize requires positive integer [width,height]')
  const [w,h]=from, [W,H]=to
  const low=Math.max((W-0.5)/w,(H-0.5)/h), high=Math.min((W+0.5)/w,(H+0.5)/h)
  return {sx:round(W/w),sy:round(H/h),ratioErrorPct:round((W/w/(H/h)-1)*100),uniform:low<=high}
}

function registration(v) {
  const width=v.refSize[0]
  const reflect=([x,y])=>[v.mirrorRef ? width-x : x,y]
  const [p,q]=v.anchors
  const [x,y]=reflect(p.ref), [s,t]=reflect(q.ref)
  const dx=s-x, dy=t-y, du=q.model[0]-p.model[0], dv=q.model[1]-p.model[1]
  const d=dx*dx+dy*dy
  if (d<1 || Math.hypot(du,dv)<1) return null
  const a=(dx*du+dy*dv)/d, b=(dx*dv-dy*du)/d
  const tx=p.model[0]-a*x+b*y, ty=p.model[1]-b*x-a*y
  const sign=v.mirrorRef ? -1:1, c=v.mirrorRef ? width:0
  return {scale:Math.hypot(a,b),angleDeg:Math.atan2(b,a)*180/Math.PI,
    matrix:[[sign*a,-b,tx+a*c],[sign*b,a,ty+b*c]],
    spans:[Math.sqrt(d),Math.hypot(du,dv)]}
}

function inspectView(v) {
  const {id,refSize,modelSize}=v
  need(size(refSize)&&size(modelSize),id+': invalid canvas')
  need(['fixed','similarity'].includes(v.mode),id+': mode is fixed or similarity')
  need(typeof v.mirrorRef==='boolean' && Array.isArray(v.resizes),id+': declare mirrorRef and resizes')
  need(Array.isArray(v.anchors)&&Array.isArray(v.checks),id+': require anchors and checks')
  need(unique([...v.anchors,...v.checks],'key'),id+': duplicate or unnamed point')
  const missing=[], failed=[], rows=[], reasons=[]
  if(v.projection!=='matched') reasons.push('projection_unverified')
  if(v.stateMatched!==true) reasons.push('version_side_or_pose_unverified')
  if(!okName(v.evidence)) reasons.push('no_view_evidence')
  const resizes=v.resizes.map(r=>resizeInfo(r.from,r.to))
  if(resizes.some(r=>!r.uniform)) reasons.push('anisotropic_resize')
  let tr={scale:1,angleDeg:0,matrix:[[1,0,0],[0,1,0]]}
  if(v.mode==='fixed') {
    need(!v.anchors.length && !v.mirrorRef && refSize.every((x,i)=>x===modelSize[i]),id+': fixed needs the same canvas without fitting or mirroring')
  } else {
    need(v.anchors.length===2,id+': similarity needs two anchors')
    if(v.mirrorRef && v.anchors.some(r=>r.symmetric!==true)) reasons.push('asymmetric_or_unverified_anchors')
    if(v.anchors.some(r=>!inFrame(r.ref,refSize)||!inFrame(r.model,modelSize))) tr=null
    else tr=registration(v)
    if(!tr) reasons.push('unusable_baseline')
  }
  if(!v.checks.length) reasons.push('no_independent_checks')
  for(const p of v.checks){
    const key=p.key
    if(!tr || !inFrame(p.ref,refSize)||!inFrame(p.model,modelSize)) {missing.push(key+':missing_or_offscreen');continue}
    if(v.anchors.some(r=>[0,1].every(j=>p.ref[j]===r.ref[j]))) {
      missing.push(key+':fit_point_reused');continue
    }
    if(v.mirrorRef && p.symmetric!==true) {missing.push(key+':asymmetric_or_unverified');continue}
    const [x,y]=tr.matrix.map(([a,b,c])=>a*p.ref[0]+b*p.ref[1]+c)
    if(!inFrame([x,y],modelSize)){missing.push(key+':reference_outside_model');continue}
    const dx=p.model[0]-x,dy=p.model[1]-y,dist=Math.hypot(dx,dy)
    const row={key,targetPx:[round(x),round(y)],dx:round(dx),dy:round(dy),distancePx:round(dist),tolPx:p.tolPx??null}
    if(!Number.isFinite(p.tolPx)||p.tolPx<0) missing.push(key+':no_tolerance')
    else if(!reasons.length && dist>p.tolPx+1e-9) failed.push(key)
    rows.push(row)
  }
  rows.sort((a,b)=>b.distancePx-a.distancePx)
  return {id,mode:v.mode,mirrorRef:v.mirrorRef,transform:tr,resizes,diagnosticOnly:reasons.length>0,
    reasons,required:v.checks.length,measured:rows.length,missing,failed,worst:rows[0]??null,rows}
}

// Caller supplies the intended function. A dark opening is not proof of a blind pocket.
function assemblyChecks(p,gaps,defects){
  const bad=s=>defects.push(p.id+':'+s), missing=s=>gaps.push(p.id+':'+s)
  if(!p.opening && !p.kind && !p.assembly && !p.window)return
  if(!['through','recess','window','decorative'].includes(p.kind))missing('opening_kind_undetermined')
  if(p.opening!==true && ['through','recess','window'].includes(p.kind))missing('opening_scope_mismatch')
  if(p.kind==='through'||p.assembly!==undefined){
    const a=p.assembly
    if(!a||typeof a!=='object'||Array.isArray(a))missing('assembly_probe_absent')
    else {
      const counts=[a.required,a.free,a.blocked]
      if(!counts.every(n=>Number.isSafeInteger(n)&&n>=0)||a.required===0||a.free+a.blocked>a.required)
        missing('inconsistent_probe_counts')
      else {
        if(a.blocked>0)bad('assembly_blocked')
        if(a.free+a.blocked<a.required)missing('incomplete_probe_coverage')
        if(!okName(a.proof))missing('assembly_evidence_absent')
      }
    }
  }
  if(p.kind==='window'||p.window!==undefined){
    const w=p.window
    if(!w||typeof w!=='object'||Array.isArray(w))missing('window_probes_absent')
    else {
      for(const key of ['front','oblique']){
        if(w[key]==='fail')bad('window_leak_'+key)
        else if(w[key]!=='pass')missing('window_unverified_'+key)
      }
      if(!okName(w.proof))missing('window_evidence_absent')
    }
  }
}

// Scale entire frames uniformly into the requested canvas. Never infer camera or valid masks.
export function canvasPlan(ref,candidate){
  need(size(ref)&&size(candidate),'positive integer pixel dimensions required')
  const [w,h]=ref,[x,y]=candidate
  const scale=Math.min(w/x,h/y)
  const width=Math.max(1,Math.round(x*scale)),height=Math.max(1,Math.round(y*scale))
  const left=Math.floor((w-width)/2),top=Math.floor((h-height)/2)
  return {ref,candidate,nativeSizeMatch:w===x&&h===y,scale,content:[width,height],
    padLTRB:[left,top,w-width-left,h-height-top],
    maskRequired:width!==w||height!==h,
    note:'Plan only. Check camera, coverage and aspect before comparing. Retain the originals.'}
}

// Per-part evidence stays explicit. Limits are supplied for the current design, never learned from other models.
function featureChecks(p,gaps,defects){
  const missing=k=>gaps.push(p.id+':'+k), bad=k=>defects.push(p.id+':'+k)
  const count=x=>Number.isSafeInteger(x)&&x>=0
  const distance=x=>Number.isFinite(x)&&x>=0
  const groups=['visibility','mount','framing','profile','topology','contact','components']
  if(p.require!==undefined)need(Array.isArray(p.require)&&p.require.every(k=>groups.includes(k)),p.id+': unknown required check')
  for(const k of groups){
    const o=p[k]
    if(o===undefined && !(p.require||[]).includes(k))continue
    if(!o||typeof o!=='object'||Array.isArray(o)){missing(k+'_absent');continue}
    if(!okName(o.proof))missing(k+'_no_evidence')
    if(k==='visibility'){
      if(!count(o.tested)||o.tested===0||!count(o.counted)||o.counted>o.tested||!count(o.unexpected)||o.unexpected>o.counted){
        missing('invalid_visibility_coverage');continue
      }
      if(o.counted!==o.tested)missing('incomplete_visibility')
      if(o.unexpected>0)bad('unexpected_first_hit')
    }else if(k==='mount'){
      if(!count(o.required)||o.required===0||!Array.isArray(o.gapsMm)||!distance(o.maxMm)){
        missing('mount_inputs_incomplete');continue
      }
      if(o.gapsMm.length!==o.required||!o.gapsMm.every(distance))missing('mount_incomplete')
      if(o.gapsMm.some(v=>distance(v)&&v>o.maxMm))bad('mount_outside_tolerance')
    }else if(k==='framing'){
      if(!Array.isArray(o.marginsPx)||o.marginsPx.length!==4||!o.marginsPx.every(Number.isFinite)){
        missing('unknown_frame_bounds');continue
      }
      if(o.marginsPx.some(v=>v<0))bad('projection_outside_frame')
      if(o.clippedDepth===true)bad('near_or_far_clip')
      else if(o.clippedDepth!==false)missing('clip_planes_unchecked')
    }else if(k==='topology'){
      // Do not count a skipped check as a clean mesh. Grouping by island is diagnostic only.
      if(o.analyzed!==true || ![o.total,o.same,o.cross].every(count) || o.same+o.cross!==o.total){
        missing('topology_scope_or_counts');continue
      }
      if(o.same>0)bad('same_island_intersection')
      if(o.cross>0){
        if(o.crossDisposition==='unintended')bad('unintended_cross_island_intersection')
        else missing('cross_island_review_required')
      }
      if(o.nativeState==='fail')bad('native_mesh_failure')
      else if(o.nativeState!=='pass')missing('native_mesh_not_passed')
      if(o.filtered!==0)missing('topology_filter_unverified')
    }else if(k==='contact'){
      if(!okName(o.support)||!count(o.required)||o.required<1||!Array.isArray(o.signedGapsMm)||!distance(o.maxGapMm)||!distance(o.maxPenetrationMm)){
        missing('invalid_contact_measurement');continue
      }
      if(o.signedGapsMm.length!==o.required||!o.signedGapsMm.every(Number.isFinite))missing('incomplete_contact_samples')
      if(o.signedGapsMm.some(x=>Number.isFinite(x)&&x>o.maxGapMm))bad('support_gap')
      if(o.signedGapsMm.some(x=>Number.isFinite(x)&&x < -o.maxPenetrationMm))bad('support_penetration')
    }else if(k==='components'){
      if(!count(o.expected)||o.expected===0||!count(o.actual))missing('unknown_components')
      else if(o.expected!==o.actual)bad('unexpected_component_count')
    }else{
      if(o.tipsOnly!==false)missing('no_independent_profile')
      if(!unique(o.sections,'key')||!o.sections.length){missing('profile_empty');continue}
      for(const r of o.sections){
        if(![r.target,r.measured].every(Number.isFinite)||!distance(r.tol))missing('unknown_section:'+r.key)
        else if(Math.abs(r.measured-r.target)>r.tol)bad('profile_outside:'+r.key)
      }
    }
  }
}

// The plan is frozen from the reference before reading the candidate. This validates submitted evidence, not a renderer.
// A fresh independent S7 has no dependency on an earlier author's production ledger.
function inspectionReceipt(raw){
  const p=raw.primary
  if(!p||typeof p!=='object'||Array.isArray(p))return {decision:'unresolved',defects:[],gaps:['inspection:no_native_primary'],diagnostics:[],intervals:[]}
  const result=primaryReview(p), missing=t=>result.gaps.push('inspection:'+t)
  if(raw.ok!==true||raw.unchanged!==true||raw.incomplete!==false)missing('unverified_execution')
  const digest=x=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x)
  if(!digest(raw.hash)||!digest(raw.specification_sha256)||!digest(p.measuredReference)||p.source!=='independent'||p.stage!=='S7'||p.revision!==raw.hash||p.sampledRevision!==raw.hash)missing('invalid_binding')
  if(p.proof!=='evaluated scene / '+raw.specification_sha256)missing('specification_unbound')
  if(!Array.isArray(raw.visibility_review)||raw.visibility_review.length)missing('visibility')
  if(!Number.isSafeInteger(raw.requested_interfaces)||raw.requested_interfaces!==raw.measured_interfaces||
    !Array.isArray(p.interfaces)||p.interfaces.length!==raw.requested_interfaces||p.plan?.interfaces?.length!==raw.requested_interfaces)missing('incomplete_pairs')
  if(raw.verdict==='fail')result.defects.push('inspection:native_failure')
  else if(raw.verdict!=='degraded')missing('invalid_native_state')
  if(!Array.isArray(raw.other_checks))missing('other_checks_unknown')
  else for(const item of raw.other_checks){
    if(item?.verdict==='fail')result.defects.push('inspection:landmark_failed')
    else if(item?.verdict!=='pass')missing('landmark_pending')
  }
  result.gaps=[...new Set(result.gaps)];result.defects=[...new Set(result.defects)]
  result.decision=result.defects.length?'rework':result.gaps.length?'unresolved':'reviewable'
  result.scope='Independent S7 on an existing asset. Only the supplied observations are covered. Source reference hash must be verified separately.'
  return result
}

// Shape acceptance requires observed evidence. Counts, success flags and IoU cannot cancel a mismatch.
export function fidelityReview(data){
  need(data&&typeof data==='object'&&!Array.isArray(data),'expected a visual evidence record')
  const fail=new Set(),missing=new Set(),evidence=[]
  const keys=(v,id)=>{
    if(!Array.isArray(v)||!v.length||!v.every(okName)||new Set(v.map(t=>t.trim())).size!==v.length){missing.add(id);return []}
    return v
  }
  const must=keys(data.required,'missing_reference_features')
  const digest=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v)
  if(!digest(data.revision)||data.example!==false)missing.add('no_verified_revision')
  const views=new Map(),findings=new Map()
  if(!unique(data.views,'id'))missing.add('invalid_views')
  else for(const v of data.views){
    if(!digest(v.reference)||!digest(v.render)||v.reference===v.render||!okName(v.angle)||v.revision!==data.revision||v.proportional!==true||v.sameState!==true){
      missing.add(v.id+':invalid_comparison');continue
    }
    views.set(v.id,v)
  }
  if(!views.size)missing.add('no_comparable_views')
  if(!unique(data.observations,'id'))missing.add('invalid_observations')
  else for(const row of data.observations){
    findings.set(row.id,row)
    const links=keys(row.views,row.id+':no_views')
    if(!links.length||links.some(v=>!views.has(v))){missing.add(row.id+':unbound_views');continue}
    if(!okName(row.reference)||!okName(row.observed)||!okName(row.region)){
      missing.add(row.id+':missing_observation');continue
    }
    if(row.state==='mismatch')fail.add(row.id)
    else if(row.state!=='consistent')missing.add(row.id+':unresolved')
    if(row.depthRequired!==false){
      const angles=new Set(links.map(id=>views.get(id).angle.trim()))
      if(angles.size<2&&!okName(row.sectionProof))missing.add(row.id+':depth_unverified')
    }
    evidence.push({id:row.id,region:row.region,views:links,state:row.state})
  }
  for(const id of must)if(!findings.has(id))missing.add(id+':not_examined')
  return {decision:fail.size?'rework':missing.size?'unresolved':'reviewable',defects:[...fail],gaps:[...missing],evidence,
    scope:'Checks evidence coverage only. A human or agent must actually compare the unaltered photos, matching renders and relevant geometry. No similarity percentage or automatic acceptance.'}
}

const visualExample={example:true,revision:'1'.repeat(64),required:['outline'],
  views:[{id:'A',angle:'profile',reference:'2'.repeat(64),render:'3'.repeat(64),revision:'1'.repeat(64),sameState:true,proportional:true}],
  observations:[{id:'outline',region:'between fixed landmarks',views:['A'],reference:'one continuous edge',observed:'an extra notch in the middle',state:'mismatch',depthRequired:true}]}

export function primaryReview(p){
  if(p?.mode==='inspection')return inspectionReceipt(p)
  need(p && typeof p==='object' && !Array.isArray(p),'primary input must be an object')
  const defects=[], gaps=[], diagnostics=[], intervals=[]
  const plan=p.plan??{}, rev=p.revision
  const gap=s=>gaps.push(s), fail=s=>defects.push(s)
  if(!okName(rev)||p.sampledRevision!==rev)gap('stale_or_unbound_revision')
  if(!okName(plan.reference)||p.measuredReference!==plan.reference)gap('reference_not_bound')
  if(!['S2','S7'].includes(p.stage))gap('unknown_stage')
  if(p.example!==false)gap('example_or_unconfirmed_input')
  if(!okName(p.proof))gap('no_source_evidence')
  const index=(rows,kind)=>{
    if(!unique(rows,'id')){gap(kind+':missing_or_ambiguous');return new Map()}
    return new Map(rows.map(o=>[o.id,o]))
  }
  const curves=index(p.contours,'contours'),joins=index(p.interfaces,'interfaces'),obs=index(p.observations,'observations')
  const expected=index(plan.contours,'planned_contours'),pairs=index(plan.interfaces,'planned_interfaces')
  const labels=plan.observations
  if(!expected.size)gap('no_planned_primary_profile')
  if(!pairs.size&&!okName(plan.noInterfacesReason))gap('no_interface_scope')
  if(!Array.isArray(labels)||!labels.length||!labels.every(okName)||new Set(labels).size!==labels.length)gap('no_independent_observations')
  for(const [id,item] of expected){
    const c=curves.get(id)
    if(!c){gap(id+':missing_contour');continue}
    const rows=c.rows
    if(!Array.isArray(rows)||rows.length<3||rows.some(o=>!o||typeof o!=='object')){gap(id+':no_interior_observation');continue}
    if(!['top','bottom','left','right'].includes(item.side)||c.side!==item.side)gap(id+':wrong_edge')
    const valid=(c.matched===true && p.sampledRevision===rev && okName(rev) && p.measuredReference===plan.reference && okName(plan.reference))
    if(!valid)gap(id+':projection_or_binding_unverified')
    if(!Number.isFinite(item.tol_px)||item.tol_px<0||item.tol_px!==c.tol_px)gap(id+':missing_or_changed_tolerance')
    if(!Number.isInteger(item.max_step_px)||item.max_step_px<1||rows[0].at_px!==item.start||rows.at(-1).at_px!==item.end||
        c.stations!==rows.length||rows.some((o,i)=>!Number.isSafeInteger(o.at_px)||o.at_px<0||i&&(o.at_px<=rows[i-1].at_px||o.at_px-rows[i-1].at_px>item.max_step_px)))gap(id+':profile_coverage')
    let count=0,run=null,worst=null
    const flag=s=>{if(valid)fail(id+':'+s);else diagnostics.push(id+':'+s)}
    for(const o of rows){
      let kind='unknown'
      if(o.state==='forbidden_first'){
        if(!okName(o.first))gap(id+':no_hit_identity')
        else flag('forbidden_first:'+o.first)
        kind='forbidden_first'
      }else if(![o.measured_px,o.reference_px].every(Number.isFinite)||!okName(o.first)||!['in_band','recess','bulge','measured'].includes(o.state)){
        gap(id+':occluded_missing_or_clipped')
      }else{
        count++
        const signed=(o.measured_px-o.reference_px)*(['top','left'].includes(item.side)?1:-1)
        if(!Number.isFinite(o.error_px)||Math.abs(o.error_px-signed)>2e-6)gap(id+':inconsistent_residual')
        if(!worst||Math.abs(signed)>Math.abs(worst.error_px))worst={at_px:o.at_px,error_px:round(signed),first:o.first}
        if(Number.isFinite(item.tol_px)&&item.tol_px>=0){
          kind=Math.abs(signed)>item.tol_px+1e-6?(signed>0?'recess':'bulge'):'in_band'
          if(kind!=='in_band')flag(kind)
        }
      }
      if(kind==='in_band'){run=null;continue}
      if(!run||run.state!==kind){run={id,state:kind,start:o.at_px,end:o.at_px,count:0};intervals.push(run)}
      run.end=o.at_px;run.count++
    }
    if(c.measured!==count||c.unmeasured!==rows.length-count||!count)gap(id+':unverified_counts')
    if(c.verdict==='fail'&&valid)fail(id+':native_profile_failure')
    else if(c.verdict!=='pass')gap(id+':native_profile_needs_review')
    if(worst)diagnostics.push({id,worst})
  }
  for(const [id,item] of pairs){
    const row=joins.get(id)
    if(!row){gap(id+':missing_interface');continue}
    const pair=v=>Array.isArray(v)&&v.length===2&&v.every(okName)&&v[0]!==v[1]
    if(!pair(item.parts)||!pair(row.parts)||!item.parts.every(q=>row.parts.includes(q))||
      !['clear','review'].includes(item.policy)||item.policy!==row.policy){gap(id+':wrong_interface');continue}
    if(row.incomplete!==false||!Number.isSafeInteger(row.strict_pairs)||row.strict_pairs<0||!Array.isArray(row.interior))gap(id+':incomplete_interface')
    if(row.policy==='clear'&&(row.strict_pairs>0||row.interior?.length>0||row.verdict==='fail'||['strict_crossing','interior_sample'].includes(row.relation)))fail(id+':prohibited_intersection')
    else if(row.policy==='review'){
      if(!okName(row.designProof)||!['confirmed','wrong'].includes(row.disposition))gap(id+':joint_review')
      if(row.disposition==='wrong'||row.verdict==='fail')fail(id+':wrong_joint')
    }else if(row.verdict!=='pass'||row.relation!=='separated_bounds'||!(row.bounds_gap_mm>0))gap(id+':unknown_clearance')
  }
  for(const id of Array.isArray(labels)?labels:[]){
    const v=obs.get(id)
    if(!v||!okName(v.proof)||v.revision!==rev)gap(id+':missing_independent_evidence')
    if(v?.state==='fail')fail(id+':confirmed_form_error')
    else if(v?.state!=='pass')gap(id+':inspection_pending')
  }
  for(const [id,c] of curves)if(!expected.has(id)){
    gap(id+':unplanned_contour');if(c.verdict==='fail'&&c.matched===true)fail(id+':native_profile_failure')
  }
  for(const [id,row] of joins)if(!pairs.has(id)){
    gap(id+':unplanned_interface');if(row.verdict==='fail')fail(id+':native_interface_failure')
  }
  for(const [id,row] of obs)if(row.state==='fail')fail(id+':confirmed_form_error')
  const outcome=defects.length?'rework':gaps.length?'unresolved':'reviewable'
  return {decision:outcome,stage:p.stage,revision:rev,defects:[...new Set(defects)],gaps:[...new Set(gaps)],
    diagnostics:[...new Set(diagnostics)],intervals,scope:'Supplied primary-form evidence only. Review original images and independent sections before continuing.'}
}

const primarySample={example:true,stage:'S2',revision:'sample-1',sampledRevision:'sample-1',measuredReference:'view-A',proof:'sample only',
  plan:{reference:'view-A',contours:[{id:'outer',side:'top',start:10,end:30,max_step_px:10,tol_px:2}],
    interfaces:[{id:'shell_clear',parts:['Outer','Support'],policy:'clear'}],observations:['depth','partition']},
  contours:[{id:'outer',side:'top',matched:true,verdict:'pass',tol_px:2,stations:3,measured:3,unmeasured:0,
    rows:[10,20,30].map(at_px=>({at_px,reference_px:40,measured_px:40,error_px:0,first:'Outer',state:'in_band'}))}],
  interfaces:[{id:'shell_clear',parts:['Outer','Support'],policy:'clear',verdict:'pass',relation:'separated_bounds',bounds_gap_mm:1,incomplete:false,strict_pairs:0,interior:[]}],
  observations:['depth','partition'].map(id=>({id,proof:'sample only',state:'pass',revision:'sample-1'}))}

export function review(data){
  need(data && unique(data.views,'id') && unique(data.parts,'id'),'views and parts require unique ids')
  const views=data.views.map(inspectView), gaps=[], defects=[], owners=new Map()
  if(data.primaryRequired===true && !data.primary)gaps.push('primary_evidence_absent')
  if(data.primary){
    const primary=primaryReview(data.primary)
    defects.push(...primary.defects.map(s=>'primary:'+s));gaps.push(...primary.gaps.map(s=>'primary:'+s))
  }
  if(data.example!==false) gaps.push('example_or_unconfirmed_input')
  if(!views.length) gaps.push('no_views')
  if(!data.parts.length) gaps.push('no_part_checklist')
  for(const v of views){
    gaps.push(...[...v.reasons,...v.missing].map(s=>v.id+':'+s))
    defects.push(...v.failed.map(s=>v.id+':'+s+':outside'))
  }
  for(const p of data.parts){
    const names=p.objects
    if(!Array.isArray(names)||names.length===0||!names.every(okName)) gaps.push(p.id+':no_real_objects')
    if(!okName(p.proof)) gaps.push(p.id+':no_part_evidence')
    if(typeof p.separate!=='boolean'||typeof p.opening!=='boolean') gaps.push(p.id+':undeclared_scope')
    assemblyChecks(p,gaps,defects)
    featureChecks(p,gaps,defects)
    const fields=['shape',...(p.separate?['hide']:[]),...(p.opening?['depth']:[])]
    for(const k of fields){
      if(p[k]==='fail') defects.push(p.id+':'+k)
      else if(p[k]!=='pass') gaps.push(p.id+':'+k+':unverified')
    }
    if(Array.isArray(names))for(const o of names.filter(okName)){
      const name=o.trim(),old=owners.get(name)
      if(old && (p.separate || old.separate) && old.id!==p.id) defects.push(old.id+'+'+p.id+':shared_object:'+name)
      if(!old||p.separate)owners.set(name,p)
    }
  }
  return {decision:defects.length?'rework':gaps.length?'unresolved':'reviewable',
    scope:'Only declared measurements and part evidence. No automatic visual or delivery verdict.',
    defects,gaps,views}
}

const example={example:true,views:[{id:'side',evidence:'ref_A / clay_A / camera_A',
  mode:'similarity',refSize:[1200,600],modelSize:[1000,500],projection:'matched',
  stateMatched:true,mirrorRef:false,resizes:[],anchors:[
    {key:'frontHub',ref:[200,400],model:[150,330]},
    {key:'rearHub',ref:[1000,400],model:[750,330]}],checks:[
    {key:'roof',ref:[580,100],model:[435,105],tolPx:3},
    {key:'lampCorner',ref:[120,250],model:[102,212.5],tolPx:4}]}],
  parts:[{id:'door',objects:['ExampleDoor'],separate:true,opening:false,shape:'pass',hide:'pass',proof:'isolation view D'},
         {id:'duct',objects:['ExampleDuct'],separate:true,opening:true,kind:'recess',shape:'pass',hide:'pass',depth:'unknown',proof:'need cross-section'}]}
function selfTest(){
  const valid=structuredClone(example);valid.example=false;valid.parts[1].depth='pass';valid.views[0].checks[1].model=[90,217.5]
  let count=0
  function test(edit,expected){const d=structuredClone(valid);edit(d,d.views[0]);const r=review(d);assert.equal(r.decision,expected);count++;return r}
  test(()=>{},'reviewable')
  const bad=review(example);assert.equal(bad.decision,'rework');assert.equal(bad.views[0].worst.distancePx,13);count++
  const warp=test((d,v)=>{v.resizes=[{from:[1770,490],to:[906,245]}];v.checks[0].model[1]+=20},'unresolved')
  assert.equal(warp.views[0].diagnosticOnly,true);assert.equal(warp.views[0].failed.length,0)
  test((d,v)=>{v.resizes=[{from:[1770,490],to:[906,251]}]},'reviewable')
  test((d,v)=>{v.projection='approximate'},'unresolved')
  test((d,v)=>{v.stateMatched=false},'unresolved')
  test((d,v)=>{v.checks=[]},'unresolved')
  test((d,v)=>{v.checks[0].model=null},'unresolved')
  test((d,v)=>{v.checks[0].ref=v.anchors[0].ref},'unresolved')
  test((d,v)=>{v.checks[0].model=v.anchors[0].model},'rework')
  test((d,v)=>{v.mirrorRef=true;for(const p of v.checks)p.symmetric=true},'unresolved')
  test((d,v)=>{v.anchors[0].model=v.anchors[1].model},'unresolved')
  test((d,v)=>{v.mirrorRef=true},'unresolved')
  test((d,v)=>{v.mirrorRef=true;for(const p of [...v.anchors,...v.checks]){p.ref[0]=1200-p.ref[0];p.symmetric=true}},'reviewable')
  test((d,v)=>{v.mode='fixed';v.refSize=v.modelSize;v.anchors=[];for(const p of v.checks)p.ref=p.model},'reviewable')
  test(d=>{d.parts[0].hide='fail'},'rework')
  test(d=>{d.parts[0].objects=d.parts[1].objects},'rework')
  test(d=>{delete d.parts[1].depth},'unresolved')
  test(d=>{d.parts[1].depth='fail'},'rework')
  test(d=>{d.parts=[]},'unresolved')
  test(d=>{d.views=[]},'unresolved')
  assert.throws(()=>review({...valid,views:[valid.views[0],valid.views[0]]}));count++
  const opening=(p,a)=>Object.assign(p,{kind:'through',assembly:a})
  const pathCheck={required:5,free:5,blocked:0,proof:'assembly probe'}
  test(d=>opening(d.parts[1],pathCheck),'reviewable')
  test(d=>opening(d.parts[1],{...pathCheck,free:0,blocked:5}),'rework')
  test(d=>opening(d.parts[1],{...pathCheck,free:4,blocked:1}),'rework')
  test(d=>opening(d.parts[1],{...pathCheck,free:3}),'unresolved')
  test(d=>opening(d.parts[1],{...pathCheck,free:6}),'unresolved')
  test(d=>opening(d.parts[1],{...pathCheck,proof:''}),'unresolved')
  test(d=>opening(d.parts[1],undefined),'unresolved')
  test(d=>{delete d.parts[1].kind},'unresolved')
  const windowCheck={kind:'window',window:{front:'pass',oblique:'pass',proof:'border crop pair'}}
  test(d=>Object.assign(d.parts[1],windowCheck),'reviewable')
  test(d=>Object.assign(d.parts[1],{...windowCheck,window:{...windowCheck.window,front:'fail'}}),'rework')
  test(d=>Object.assign(d.parts[1],{...windowCheck,window:{...windowCheck.window,oblique:'unknown'}}),'unresolved')
  for(const sz of [[1600,1299],[1400,1137]]){
    const c=canvasPlan([1000,812],sz);assert.equal(c.nativeSizeMatch,false);assert.deepEqual(c.content,[1000,812]);count++
  }
  assert.deepEqual(canvasPlan([906,245],[1770,490]).padLTRB,[10,0,11,0]);count++
  assert.equal(canvasPlan([1000,812],[1000,812]).nativeSizeMatch,true);count++
  assert.throws(()=>canvasPlan([0,1],[1,1]));count++
  const checkPart=(group,obj,verdict)=>test(d=>{const a=d.parts[0];a.require=[group];if(obj!==null)a[group]={proof:'controlled example',...obj}},verdict)
  checkPart('visibility',{tested:20,counted:20,unexpected:0},'reviewable')
  checkPart('visibility',{tested:20,counted:20,unexpected:1},'rework')
  checkPart('visibility',{tested:20,counted:19,unexpected:0},'unresolved')
  checkPart('visibility',{tested:0,counted:0,unexpected:0},'unresolved')
  checkPart('mount',{required:3,maxMm:2,gapsMm:[0,.8,1]},'reviewable')
  checkPart('mount',{required:3,maxMm:2,gapsMm:[0,160,1]},'rework')
  checkPart('mount',{required:3,maxMm:2,gapsMm:[0,1]},'unresolved')
  checkPart('mount',null,'unresolved')
  checkPart('framing',{marginsPx:[2,3,4,5],clippedDepth:false},'reviewable')
  checkPart('framing',{marginsPx:[2,-1,4,5],clippedDepth:false},'rework')
  checkPart('framing',{marginsPx:[2,3,4,5],clippedDepth:true},'rework')
  checkPart('framing',{marginsPx:[2,3,4,5]},'unresolved')
  checkPart('profile',{tipsOnly:true},'unresolved')
  const widthRow={key:'mid',target:60,measured:57,tol:4}
  checkPart('profile',{tipsOnly:false,sections:[widthRow]},'reviewable')
  checkPart('profile',{tipsOnly:false,sections:[{...widthRow,measured:44}]},'rework')
  checkPart('profile',{tipsOnly:false,sections:[{...widthRow,tol:null}]},'unresolved')
  const mesh={analyzed:true,total:0,same:0,cross:0,filtered:0,nativeState:'pass'}
  checkPart('topology',mesh,'reviewable')
  checkPart('topology',{...mesh,analyzed:false},'unresolved')
  checkPart('topology',{...mesh,total:112,same:112},'rework')
  checkPart('topology',{...mesh,total:174,cross:174},'unresolved')
  checkPart('topology',{...mesh,total:174,cross:174,crossDisposition:'intended',nativeState:'fail'},'rework')
  checkPart('topology',{...mesh,total:1,cross:1,crossDisposition:'unintended'},'rework')
  checkPart('topology',{...mesh,total:31,same:30},'unresolved')
  checkPart('topology',{...mesh,filtered:1},'unresolved')
  checkPart('topology',{...mesh,nativeState:'degraded'},'unresolved')
  checkPart('topology',null,'unresolved')
  const contact={support:'base',required:2,maxGapMm:0.1,maxPenetrationMm:0.2,signedGapsMm:[0,-0.1]}
  checkPart('contact',contact,'reviewable')
  checkPart('contact',{...contact,signedGapsMm:[0,0.5]},'rework')
  checkPart('contact',{...contact,signedGapsMm:[-0.5,0]},'rework')
  checkPart('contact',{...contact,signedGapsMm:[0]},'unresolved')
  checkPart('contact',{...contact,signedGapsMm:[0,null]},'unresolved')
  checkPart('components',{expected:1,actual:5},'rework')
  checkPart('components',{expected:5,actual:5},'reviewable')
  checkPart('components',{actual:5},'unresolved')
  const form=(edit,expected)=>{
    const p=structuredClone(primarySample);p.example=false;edit(p,p.contours[0],p.interfaces[0]);const r=primaryReview(p)
    assert.equal(r.decision,expected);count++;return r
  }
  form(()=>{},'reviewable')
  const notch=(_,c)=>Object.assign(c.rows[1],{measured_px:72,error_px:32,state:'recess'})
  const hole=form(notch,'rework');assert.deepEqual(hole.intervals[0],{id:'outer',start:20,end:20,state:'recess',count:1})
  form((p,c)=>{notch(p,c);c.matched=false},'unresolved')
  form((p,c)=>{notch(p,c);p.observations[0].state='fail';c.matched=false},'rework')
  form((p,c)=>{c.rows[1].state='cropped'},'unresolved')
  form((p,c)=>{c.rows[1].state='forbidden_first'},'rework')
  form((p,c)=>{c.rows.splice(1,1)},'unresolved')
  form((p,c)=>{c.rows[1].at_px=30},'unresolved')
  form((p,c)=>{c.tol_px=5},'unresolved')
  form((p,c)=>{c.measured=2},'unresolved')
  form((p,c)=>{c.rows[1].error_px=4},'unresolved')
  form((p,c)=>{p.sampledRevision='other'},'unresolved')
  form((p,c)=>{p.measuredReference='old'},'unresolved')
  form(p=>{p.contours=[]},'unresolved')
  form(p=>{p.interfaces=[]},'unresolved')
  form(p=>{p.observations=[]},'unresolved')
  form((p,c,i)=>{i.parts[1]='Elsewhere'},'unresolved')
  form((p,c,i)=>{i.strict_pairs=3},'rework')
  form((p,c,i)=>{i.interior=[{}]},'rework')
  form((p,c,i)=>{i.incomplete=true},'unresolved')
  form((p,c,i)=>{i.policy=p.plan.interfaces[0].policy='review';i.verdict='degraded'},'unresolved')
  form((p,c,i)=>{i.policy=p.plan.interfaces[0].policy='review';i.verdict='degraded';i.designProof='section';i.disposition='confirmed'},'reviewable')
  form((p,c,i)=>{i.policy=p.plan.interfaces[0].policy='review';i.disposition='wrong'},'rework')
  form(p=>{p.observations[0].state='fail'},'rework')
  form(p=>{p.observations[1].proof=''},'unresolved')
  form(p=>{p.plan.observations=[]},'unresolved')
  test(d=>{d.primaryRequired=true},'unresolved')
  test(d=>{d.primary=structuredClone(primarySample);notch(d.primary,d.primary.contours[0])},'rework')
  const saved='1'.repeat(64),source='2'.repeat(64),spec='3'.repeat(64)
  const independent=(edit,expected)=>{
    const p=structuredClone(primarySample)
    Object.assign(p,{stage:'S7',example:false,source:'independent',revision:saved,sampledRevision:saved,measuredReference:source,proof:'evaluated scene / '+spec})
    p.plan.reference=source;for(const item of p.observations)item.revision=saved
    const actual={mode:'inspection',primary:p,ok:true,unchanged:true,incomplete:false,visibility_review:[],hash:saved,specification_sha256:spec,
      requested_interfaces:1,measured_interfaces:1,other_checks:[],verdict:'degraded'}
    edit(actual,p);const check=primaryReview(actual);assert.equal(check.decision,expected,JSON.stringify(check));count++
  }
  independent(()=>{},'reviewable')
  independent(a=>{a.hash='0'.repeat(64)},'unresolved')
  independent(a=>{a.unchanged=false},'unresolved')
  independent(a=>{a.measured_interfaces=0},'unresolved')
  independent(a=>{a.incomplete=true},'unresolved')
  independent(a=>{a.verdict='fail'},'rework')
  independent((a,p)=>{p.observations[0].state='unknown'},'unresolved')
  independent((a,p)=>{p.interfaces[0].strict_pairs=1;p.observations[0].state='unknown'},'rework')
  independent(a=>{a.other_checks=[{verdict:'fail'}]},'rework')
  independent(a=>{a.other_checks=[{verdict:'degraded'}]},'unresolved')
  independent(a=>{a.specification_sha256=saved},'unresolved')
  independent(a=>{a.visibility_review=['hiddenPart']},'unresolved')
  independent(a=>{delete a.primary},'unresolved')
  independent((a,p)=>{p.source='original'},'unresolved')
  const visual=(edit,verdict)=>{
    const d=structuredClone(visualExample);d.example=false;const r=d.observations[0];r.sectionProof='section A'
    edit(d,r,d.views[0]);assert.equal(fidelityReview(d).decision,verdict);count++
  }
  visual(d=>{d.meshChecks=1000;d.iou=.999;d.toolCalls=200},'rework')
  visual((d,r)=>{r.state='consistent'},'reviewable')
  visual((d,r)=>{r.state='unknown'},'unresolved')
  visual((d,r)=>{r.state='consistent';r.sectionProof=null},'unresolved')
  visual((d,r,v)=>{r.state='consistent';r.sectionProof=null;d.views.push({...v,id:'B',angle:'rear',reference:'4'.repeat(64),render:'5'.repeat(64)});r.views.push('B')},'reviewable')
  visual((d,r,v)=>{v.sameState=false},'unresolved')
  visual((d,r,v)=>{v.proportional=false},'unresolved')
  visual((d,r,v)=>{v.revision='old'},'unresolved')
  visual((d,r,v)=>{v.render=v.reference},'unresolved')
  visual((d,r)=>{r.state='consistent';d.required.push('window')},'unresolved')
  visual((d,r)=>{r.observed=''},'unresolved')
  visual((d,r)=>{r.state='consistent';d.observations.push({...r,id:'missing_layer',state:'mismatch'})},'rework')
  return {checks:count,ok:true}
}

if(process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url){
  try{
    const arg=process.argv[2]
    need(arg && process.argv.length===(arg==='--canvas'?5:['--primary','--fidelity'].includes(arg)?4:3),'Usage: node shape-check.mjs --fidelity file.json | --fidelity-example | --primary file.json | --primary-example | --example | --self-test | --canvas REF_WxH CANDIDATE_WxH | report.json | -')
    if(arg==='--canvas'){
      const parse=s=>{need(/^\d+[xX×]\d+$/.test(s),'expected widthxheight');return s.split(/[xX×]/).map(Number)}
      console.log(JSON.stringify(canvasPlan(parse(process.argv[3]),parse(process.argv[4])),null,2))
    }else if(arg==='--example') console.log(JSON.stringify(example,null,2))
    else if(arg==='--primary-example') console.log(JSON.stringify(primarySample,null,2))
    else if(arg==='--fidelity-example') console.log(JSON.stringify(visualExample,null,2))
    else if(arg==='--self-test') console.log(JSON.stringify(selfTest()))
    else {
      const name=['--primary','--fidelity'].includes(arg)?process.argv[3]:arg
      const result=(arg==='--fidelity'?fidelityReview:arg==='--primary'?primaryReview:review)(JSON.parse(readFileSync(name==='-'?0:name,'utf8').replace(/^\uFEFF/,'')))
      console.log(JSON.stringify(result,null,2))
      process.exitCode={reviewable:0,rework:2,unresolved:3}[result.decision]
    }
  }catch(error){console.error(error instanceof SyntaxError?'Invalid JSON':error.message);process.exitCode=1}
}
