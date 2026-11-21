import { describe, it, expect } from 'vitest'
import { createScene, createEntity, createActorMark, createCameraMark, serializeProject, parseProject, createProject } from '@engine/schema'
import { generatePrompt } from '@engine/prompt'
import { getProfile } from '@engine/profiles'
import { frameSubject, verticalFov } from '@engine/camera'
import { generateMarcosPrompt } from '@engine/prompt-marcos'
import { imageGuidePrompt } from '@engine/reel'
import { choreographMotion } from '@engine/sequences'
import { shotFrameTiming } from '@engine/frame-timing'

describe('Marcos mark-derived prompt', () => {
  it('uses real segment times, preset names, actor verbs and final evaluated state', () => {
    const scene = createScene(1), shot = scene.shots[0]!
    const actor = createEntity('person.man', 'Actor', { x: 0, y: 0, z: 0 })
    actor.label = { text: 'MARCOS', color: '#c8181c' }; scene.entities.push(actor)
    scene.blocking[0]!.tracks.push({ entityId: actor.id, marks: [createActorMark({ x: 0, y: 0, z: 0 }, 0, 'walk'), createActorMark({ x: 0, y: 0, z: -3 }, 3, 'walk')].map(mark => ({ ...mark, easeIn: 0, easeOut: 0 })) })
    shot.camera.movePresetId = 'orbit-90-right'
    shot.camera.marks = [createCameraMark({ x: 0, y: 1.5, z: 3 }, 0, 0, 0, 35), createCameraMark({ x: 3, y: 1.5, z: -2 }, 2, 0, 0, 50)].map(mark => ({ ...mark, easeIn: 0, easeOut: 0 }))
    shot.promptSettings = { sound: 'Street ambience.', exclusions: 'dialogue or music.', references: '@Image1 = identity.png: face only.' }
    const prompt = generatePrompt(scene, shot, getProfile('seedance-2.5-marcos'))
    for (const text of ['0.0-2.0 s |', '2.0-3.0 s |', '3.0-5.0 s |', 'orbits', '35mm to 50mm', 'MARCOS', '@Video1 = reference.mp4', '@Image1 = identity.png', 'Street ambience.', 'No dialogue or music.']) expect(prompt).toContain(text)
    expect(prompt).not.toMatch(/Coordinates|meters|radians|pan [0-9]|\?/u)
    expect(prompt).not.toContain('Cinematic')
  })
  it('handles empty/static shots and persists editable settings through project roundtrip', () => {
    const doc = createProject('Test'), scene = doc.scenes[0]!, shot = scene.shots[0]!
    shot.promptSettings = { sound: 'Wind', exclusions: 'text' }
    const parsed = parseProject(serializeProject(doc))
    expect(parsed.doc!.scenes[0]!.shots[0]!.promptSettings).toEqual(shot.promptSettings)
    expect(shot.aspect).toBe('9:16')
    expect(generatePrompt(scene, shot, getProfile('seedance-2.5-marcos'))).toContain('0.0-5.0 s |')
  })
  it.each(['MS', 'CU'] as const)('%s fills the intended vertical frame fraction', (size) => {
    const result = frameSubject(size, 1.8, 'super35', 35, '9:16')
    const visible = 2 * result.distance * Math.tan(verticalFov('super35', 35, '9:16') / 2)
    expect(1.8 * (size === 'MS' ? 0.55 : 0.28) / visible).toBeCloseTo(size === 'MS' ? 0.86 : 0.84)
  })
})

it('merges sampled orbit marks while retaining holds, label, audio and image composition', async () => {
 const { generateMarcosPrompt } = await import('@engine/prompt-marcos')
 const { imageGuidePrompt } = await import('@engine/reel')
 const { CAMERA_MOVE_PRESETS } = await import('@engine/camera-moves')
 const scene=createScene(1),shot=scene.shots[0]!,actor=createEntity('person.man','Actor',{x:0,y:0,z:0})
 actor.label={text:'HERO',color:'#fff'};scene.entities.push(actor);shot.duration=3
 shot.camera.movePresetId='orbit-90-right'
 shot.camera.marks=CAMERA_MOVE_PRESETS.find(p=>p.id==='orbit-90-right')!.generate({subjectAt:()=>({x:0,y:0,z:0,heading:Math.PI}),subjectHeight:1.8,camera:{x:0,y:1.4,z:2,pan:0,tilt:0,focalLength:35},duration:3}).map((m,i)=>({...m,id:String(i)}))
 shot.promptSettings={sound:'Quiet street ambience.',exclusions:'dialogue, music, text.'}
 scene.reel={hook:'',texts:[],voice:[],ambience:'Quiet street',music:'Soft rhythm'}
 const prompt=generateMarcosPrompt(scene,shot)
 expect(prompt.match(/ s \|/gu)).toHaveLength(1)
 expect(prompt).toContain('orbits 90');expect(prompt).toContain('HERO');expect(prompt).toContain('center')
 expect(prompt).not.toContain('Soft rhythm');expect(prompt.match(/Quiet street/gu)).toHaveLength(1)
 expect(prompt).not.toMatch(/meters|radians|Coordinates|\?/u)
 const image=imageGuidePrompt(scene,shot)
 expect(image).toContain('35mm lens');expect(image).toContain('HERO');expect(image).not.toMatch(/meters|radians|degrees/u)
})
it('preserves a portrait orbit radius and explicit tracked framing through save/open', async () => {
 const {CAMERA_MOVE_PRESETS}=await import('@engine/camera-moves')
 const {ShotEvaluator}=await import('@engine/evaluate')
 const preset=CAMERA_MOVE_PRESETS.find(p=>p.id==='orbit-90-right')!
 const doc=createProject('portrait'),scene=doc.scenes[0]!,shot=scene.shots[0]!,actor=createEntity('person.man','Face',{x:0,y:0,z:0})
 scene.entities.push(actor)
 const framed=frameSubject('CU',1.8,'super35',35,'9:16')
 const ctx={subjectAt:()=>({x:0,y:0,z:0,heading:Math.PI}),subjectHeight:1.8,camera:{x:0,y:framed.targetHeight,z:framed.distance,pan:0,tilt:0,focalLength:35},duration:3}
 const marks=preset.generate({...ctx,preserveFraming:true})
 expect(marks[0]!.position.z).toBeCloseTo(framed.distance)
 expect(preset.generate(ctx)[0]!.position.z).toBeCloseTo(2)
 shot.camera.marks=marks.map((m,i)=>({...m,id:String(i)}));shot.camera.trackEntityId=actor.id;shot.camera.trackHeight=framed.targetHeight
 const loaded=parseProject(serializeProject(doc)).doc!.scenes[0]!
 expect(new ShotEvaluator(loaded,loaded.shots[0]!).evaluate(0).camera.tilt).toBeCloseTo(0)
})

it('keeps the actual procedural head top within portrait framing at the nearer head surface', () => {
 for (const size of ['MS','CU'] as const) {
   const h=1.78,frame=frameSubject(size,h,'super35',35,'9:16')
   const half=(frame.distance-0.12)*Math.tan(verticalFov('super35',35,'9:16')/2)
   expect((h*1.08-frame.targetHeight)/half).toBeLessThan(1)
 }
})

it('uses the hand-written scene/light text instead of the 3D lighting preset', () => {
  const scene = createScene(1), shot = scene.shots[0]!
  shot.promptSettings = { scene: 'Rain-soaked Vice City street at dusk, pink and teal neon reflections.' }
  for (const prompt of [generateMarcosPrompt(scene, shot), imageGuidePrompt(scene, shot)]) {
    expect(prompt).toContain(shot.promptSettings.scene)
    expect(prompt).not.toContain('natural daylight')
  }
})

it('keeps the outbound walk, reversal, pause and stationary turn in order', () => {
  const scene = createScene(1), shot = scene.shots[0]!
  const actor = createEntity('person.man', 'Actor', { x: 0, y: 0, z: 0 })
  scene.entities.push(actor)
  const mark = (time: number, z: number) => createActorMark({ x: 0, y: 0, z }, time)
  scene.blocking[0]!.tracks.push({ entityId: actor.id, marks: [
    mark(0, 0), mark(1, -2), { ...mark(2, 0), hold: 1 }, { ...mark(4, 0), arriveHeading: Math.PI / 2 }
  ] })
  const prompt = generateMarcosPrompt(scene, shot)
  expect(prompt.match(/^.+ s \|.+$/gm)).toEqual([
    '0.0-1.0 s | Locked-off / Actor walks',
    '1.0-2.0 s | Locked-off / Actor reverses direction and walks',
    '2.0-3.0 s | Locked-off / Actor pauses',
    '3.0-4.0 s | Locked-off / Actor turns in place',
    '4.0-5.0 s | Locked-off / Actor pauses'
  ])
})

it('keeps the names and timing of wave and punch presets after saving and opening', () => {
  const doc = createProject('actions'), scene = doc.scenes[0]!
  const pos = { x: 0, y: 0, z: 0 }, actor = createEntity('person.man', 'Actor', pos)
  scene.entities.push(actor)
  const marks = [...choreographMotion('wave', pos, 0, 1.2)!, ...choreographMotion('hook-punch', pos, 0, 3.9, 3)!]
  scene.blocking[0]!.tracks.push({ entityId: actor.id, marks: marks.map((mark, i) => ({ id: String(i), ...mark })) })
  const loaded = parseProject(serializeProject(doc)).doc!.scenes[0]!
  const prompt = generateMarcosPrompt(loaded, loaded.shots[0]!)
  expect(prompt).toContain('0.0-1.2 s | Locked-off / Actor performs Wave')
  expect(prompt).toContain('3.0-3.9 s | Locked-off / Actor performs Hook Punch')
})

it('describes a change from frontal to lateral to rear tracking from the camera path', () => {
  const scene = createScene(1), shot = scene.shots[0]!
  const actor = createEntity('person.man', 'Actor', { x: 0, y: 0, z: 0 })
  scene.entities.push(actor)
  shot.duration = 6
  shot.camera.trackEntityId = actor.id
  scene.blocking[0]!.tracks.push({ entityId: actor.id, marks: [
    createActorMark(actor.transform.position, 0), createActorMark({ x: 0, y: 0, z: -30 }, 6)
  ].map(mark => ({ ...mark, easeIn: 0, easeOut: 0 })) })
  shot.camera.marks = [[0, 0, -3], [1, 0, -3], [2, 3, 0], [3, 3, 0], [4, 0, 3], [6, 0, 3]].map(([t, x, z]) => ({
    ...createCameraMark({ x: x!, y: 1.5, z: -5 * t! + z! }, t!, 0, 0, 35), easeIn: 0, easeOut: 0
  }))
  const prompt = generateMarcosPrompt(scene, shot)
  const text = ['leads Actor from the front', 'tracks alongside Actor', 'tracks from behind Actor']
  text.forEach(phrase => expect(prompt).toContain(phrase))
  const positions = text.map(phrase => prompt.indexOf(phrase))
  expect(positions).toEqual([...positions].sort((a, b) => a - b))
})

it('uses the encoded duration and the last rendered camera state for both prompts', () => {
  const scene = createScene(1), shot = scene.shots[0]!
  shot.duration = 4.6
  shot.fps = 24
  const timing = shotFrameTiming(shot)
  expect(timing).toEqual({ frameCount: 110, duration: 110 / 24, lastFrameTime: 109 / 24 })
  const pos = { x: 0, y: 1.5, z: 3 }
  shot.camera.marks = [createCameraMark(pos, timing.lastFrameTime, 0, 0, 35), createCameraMark(pos, shot.duration, 0, 0, 85)]
  const video = generateMarcosPrompt(scene, shot), still = imageGuidePrompt(scene, shot)
  expect(video).toContain('one 4.583-second')
  expect(video).toContain('Final exported frame at 4.542 s: Wide establishing view with a 35mm lens')
  expect(still).toContain('At 4.542 s: 9:16 frame. Wide establishing view with a 35mm lens')
  expect(video + still).not.toContain('85mm')
})
