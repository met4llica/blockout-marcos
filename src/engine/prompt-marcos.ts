import { continuityAssignments } from './reel'
import { ShotEvaluator } from './evaluate'
import { CAMERA_MOVE_PRESETS } from './camera-moves'
import { locationLight, promptSubjects, screenDescription } from './cinematography'
import type { Scene, Shot, ShotState } from './types'

export function generateMarcosPrompt(scene: Scene, shot: Shot): string {
  const take = scene.blocking.find(b => b.id === shot.blockingTakeId), evaluator = new ShotEvaluator(scene, shot)
  const subjects = promptSubjects(scene, shot), preset = CAMERA_MOVE_PRESETS.find(p => p.id === shot.camera.movePresetId)
  const times = new Set([0,shot.duration])
  for (const m of [...shot.camera.marks,...(take?.tracks.flatMap(t=>t.marks)??[])]) {
    for (const t of [m.time,m.time+m.hold]) if(t>0&&t<shot.duration)times.add(t)
  }
  const boundaries = [...times].sort((a,b)=>a-b)
  const signature = (a:ShotState,b:ShotState):string => {
    const c=a.camera,d=b.camera
    const moving=Math.hypot(c.position.x-d.position.x,c.position.y-d.position.y,c.position.z-d.position.z)>0.005
    const turn=Math.abs(c.pan-d.pan)+Math.abs(c.tilt-d.tilt)>0.005
    return [moving?'travel':turn?'pan':'hold',Math.abs(c.focalLength-d.focalLength)>0.1?'zoom':'fixed',...subjects.map(e=>{
      const x=a.entities.find(s=>s.entityId===e.id)!,y=b.entities.find(s=>s.entityId===e.id)!
      return `${x.gait}:${Math.hypot(x.position.x-y.position.x,x.position.z-y.position.z)>0.005?'move':'hold'}:${JSON.stringify(x.joints??{})}`
    })].join('|')
  }
  const segments:{start:number;end:number;key:string}[]=[]
  for(let i=1;i<boundaries.length;i++){
    const start=boundaries[i-1]!,end=boundaries[i]!,key=signature(evaluator.evaluate(start+(end-start)*0.1),evaluator.evaluate(end-(end-start)*0.1))
    const last=segments.at(-1);if(last?.key===key)last.end=end;else segments.push({start,end,key})
  }
  const title=shot.notes?.trim().split('\n')[0] || `${subjects[0]?.label?.text || subjects[0]?.name || 'Scene'} - ${preset?.name || 'Camera study'}`
  const lines=[title,`Target output: one ${shot.duration.toFixed(1)}-second live-action reel, ${shot.aspect}, one continuous shot.`,
    'Reference assignments','@Video1 = reference.mp4: camera movement, framing, subject blocking and timing only. Do not copy placeholder appearance.',
    continuityAssignments(scene,shot).map(r=>`${r.tag} = ${r.path}: ${r.role} only. ${r.notes}`).join('\n') || shot.promptSettings?.references || subjects.map((e,i)=>`@Image${i+1} = [EDIT: reference file for ${e.label?.text||e.name}]; defines identity, wardrobe and appearance only.`).join('\n') || '@Image1 = [EDIT: scene appearance reference].',
    'Scene',shot.promptSettings?.scene?.trim()||locationLight(scene)]
  for(const {start,end,key} of segments){
    const a=evaluator.evaluate(start),b=evaluator.evaluate(end)
    const moving=key.startsWith('travel'),turn=key.startsWith('pan')
    let movement:string=moving?'The camera travels smoothly along the reference path':turn?'The camera pans to follow the action':'Locked-off camera'
    if(moving&&preset?.category==='orbit & arc'&&subjects[0]){
      const id=subjects[0].id,ea=a.entities.find(e=>e.entityId===id)!,eb=b.entities.find(e=>e.entityId===id)!
      const samples=Array.from({length:25},(_,i)=>{const s=evaluator.evaluate(start+(end-start)*i/24),e=s.entities.find(e=>e.entityId===id)!;return Math.atan2(s.camera.position.x-e.position.x,s.camera.position.z-e.position.z)})
      let sweep=0;for(let i=1;i<samples.length;i++)sweep+=Math.atan2(Math.sin(samples[i]!-samples[i-1]!),Math.cos(samples[i]!-samples[i-1]!))
      movement=`The camera orbits ${Math.round(Math.abs(sweep)*180/Math.PI)}\u00b0 ${sweep<0?'right':'left'} around ${subjects[0].label?.text||subjects[0].name}${Math.hypot(ea.position.x-eb.position.x,ea.position.z-eb.position.z)>0.01?', following the walking subject':''}`
    }
    const lead=subjects[0], leadState=lead&&a.entities.find(e=>e.entityId===lead.id), leadEnd=lead&&b.entities.find(e=>e.entityId===lead.id)
    const leadMoves=!!(leadState&&leadEnd&&Math.hypot(leadState.position.x-leadEnd.position.x,leadState.position.z-leadEnd.position.z)>0.01)
    const beat=[moving&&preset?preset.name:moving?'Moving camera':turn?'Reframe':'Locked-off',lead?`${lead.label?.text||lead.name} ${leadMoves?(leadState!.gait==='run'?'runs':'walks'):'holds'}`:''].filter(Boolean).join(' / ')
    const startText=screenDescription(scene,shot,a), endText=screenDescription(scene,shot,b)
    if(moving&&leadMoves&&endText===startText&&!(preset?.category==='orbit & arc')){
      const name=lead!.label?.text||lead!.name, pull=/facing the camera/.test(startText)
      movement=pull?`The camera pulls back ahead of ${name} at the same pace, a tracking shot that keeps the framing constant`:`The camera tracks alongside ${name} at the same pace, keeping the framing constant`
    }
    const ending=endText===startText?'The framing and the screen position of the subject stay the same until the end.':`End on: ${endText}`
    lines.push(`${start.toFixed(1)}-${end.toFixed(1)} s | ${beat}`,`Start on: ${startText} ${movement}${Math.abs(a.camera.focalLength-b.camera.focalLength)>0.1?`, changing from ${a.camera.focalLength.toFixed(0)}mm to ${b.camera.focalLength.toFixed(0)}mm`:''}. ${ending}`)
  }
  const exclusions=shot.promptSettings?.exclusions||'[EDIT: unwanted people, objects, text and effects].'
  const sound=shot.promptSettings?.sound?.trim() || shot.reel?.ambience || scene.reel?.ambience || '[EDIT: ambient sound.]'
  const music=/\bmusic\b/i.test(exclusions)?'':shot.reel?.music||scene.reel?.music
  const voice=/\b(dialogue|voice|speech)\b/i.test(exclusions)?'':(shot.reel?.voice??[]).map(c=>`${c.start.toFixed(1)}-${c.end.toFixed(1)} s: ${c.text}`).join(' ')
  lines.push('Sound',[sound,music,voice].filter(Boolean).join('\n'),`No ${exclusions}`)
  return lines.join('\n\n')
}
