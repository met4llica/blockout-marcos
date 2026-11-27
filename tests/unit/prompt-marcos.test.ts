import { describe, it, expect } from 'vitest'
import { createScene, createEntity, createActorMark, createCameraMark, serializeProject, parseProject, createProject } from '@engine/schema'
import { generatePrompt } from '@engine/prompt'
import { getProfile } from '@engine/profiles'
import { frameSubject, verticalFov } from '@engine/camera'
import { generateMarcosPrompt } from '@engine/prompt-marcos'
import { imageGuidePrompt } from '@engine/reel'
import { choreographMotion } from '@engine/sequences'
import { shotFrameTiming } from '@engine/frame-timing'
import { CAMERA_MOVE_PRESETS } from '@engine/camera-moves'
import { ShotEvaluator } from '@engine/evaluate'
import { createContinuationShot } from '@engine/shot-continuation'

describe('Marcos mark-derived prompt', () => {
  it('omits a labeled and tracked street and describes offscreen subjects grammatically', () => {
    const scene = createScene(1), shot = scene.shots[0]!
    const street = createEntity('env.residentialStreet', 'Residential Street', { x: 0, y: 0, z: 0 })
    street.label = { text: 'Residential Street', color: '#fff' }
    const actor = createEntity('person.man', 'Lead', { x: 2, y: 0, z: -3 })
    scene.entities.push(street, actor)
    shot.camera.marks = [createCameraMark({ x: 0, y: 1.5, z: 0 }, 0, 0, 0, 35)]
    scene.blocking[0]!.tracks.push({ entityId: street.id, marks: [createActorMark(street.transform.position, 0, 'stand')] })
    const prompt = generateMarcosPrompt(scene, shot)
    expect(prompt).toContain('Location: Residential Street')
    expect(prompt).not.toContain('reference file for Residential Street')
    expect(prompt).not.toContain('Residential Street is')
    expect(prompt).toContain(', partially outside the frame.')
    expect(prompt).not.toContain('at the partially')
  })

  it('merges timing noise from Lead the Subject while retaining the stop at four seconds', () => {
    const scene = createScene(1), shot = scene.shots[0]!
    const actor = createEntity('person.man', 'Lead', { x: 0, y: 0, z: -6 })
    actor.transform.rotationY = Math.PI
    scene.entities.push(actor)
    scene.blocking[0]!.tracks.push({ entityId: actor.id, marks: [
      createActorMark(actor.transform.position, 0, 'walk'),
      createActorMark({ x: 0, y: 0, z: -1.5 }, 4, 'stand')
    ] })
    const evaluator = new ShotEvaluator(scene, shot)
    const preset = CAMERA_MOVE_PRESETS.find(item => item.id === 'lead-the-subject')!
    shot.camera.movePresetId = preset.id
    shot.camera.marks = preset.generate({
      subjectAt: time => {
        const entity = evaluator.evaluate(time).entities[0]!
        return { ...entity.position, heading: entity.heading }
      },
      subjectHeight: 1.8, camera: { x: 0, y: 1.5, z: -3, pan: Math.PI, tilt: -.05, focalLength: 35 },
      duration: 5, preserveFraming: true
    }).map((mark, index) => ({ ...mark, id: String(index) }))
    const headings = generateMarcosPrompt(scene, shot).match(/^.+ s \|.+$/gm) ?? []
    expect(headings).toHaveLength(2)
    expect(headings[0]).toMatch(/^0.0-4.0 s .*Lead walks$/)
    expect(headings[1]).toMatch(/^4.0-5.0 s .*Lead pauses$/)
  })

  it('renders and describes the initial pivot before the exit walk', () => {
    const scene = createScene(1), source = scene.shots[0]!
    const actor = createEntity('person.man', 'Lead', { x: 0, y: 0, z: -1.5 })
    actor.transform.rotationY = Math.PI
    scene.entities.push(actor)
    const shot = createContinuationShot(scene, source, 'Exit')
    shot.duration = 4
    const track = scene.blocking.find(take => take.id === shot.blockingTakeId)!.tracks[0]!
    track.marks.push(
      createActorMark({ x: 0, y: 0, z: -1.6 }, 0.8, 'walk'),
      createActorMark({ x: 0, y: 0, z: -5.5 }, 4, 'walk')
    )
    const mid = new ShotEvaluator(scene, shot).evaluate(0.4).entities[0]!
    expect(mid.heading).toBeCloseTo(Math.PI / 2)
    expect(mid.gait).toBe('stand')
    expect(mid.position).toEqual(actor.transform.position)
    const prompt = generateMarcosPrompt(scene, shot)
    expect(prompt).toMatch(/0\.0-0\.8 s \| .+Lead turns in place/)
    expect(prompt).toMatch(/0\.8-4\.0 s \| .+Lead walks/)
  })

  it('leaves air beneath both feet and above the head in a full portrait shot', () => {
    const height = 1.78
    const frame = frameSubject('FS', height, 'super35', 35, '9:16')
    const half = (frame.distance - 0.25) * Math.tan(verticalFov('super35', 35, '9:16') / 2)
    expect(frame.targetHeight / half).toBeLessThan(0.96)
    expect((height * 1.08 - frame.targetHeight) / half).toBeLessThan(0.96)
  })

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


it('avoids duplicate "No no" when exclusions already begin with "no"', () => {
  const scene = createScene(1), shot = scene.shots[0]!
  shot.promptSettings = { exclusions: 'no extra people, no text.' }
  const prompt = generateMarcosPrompt(scene, shot)
  expect(prompt).toContain('No extra people, no text.')
  expect(prompt).not.toMatch(/\bNo\s+no\b/i)

  shot.promptSettings = { exclusions: 'No: crowd or subtitles.' }
  const promptColon = generateMarcosPrompt(scene, shot)
  expect(promptColon).toContain('No crowd or subtitles.')
  expect(promptColon).not.toMatch(/\bNo\s+no\b/i)
})

it('keeps authored voiceover when exclusions only ban crowd/background voices, and warns when dialogue is explicitly excluded', async () => {
  const { prepareShotExports } = await import('@renderer/export/preflight')
  const scene = createScene(1), shot = scene.shots[0]!
  shot.reel = { hook: '', texts: [], ambience: 'Wind', music: '', voice: [{ start: 0.5, end: 2.5, text: 'Nadie nos movió de acá.' }] }
  shot.promptSettings = { exclusions: 'no crowd voices, no background speech, no text.' }

  const kept = generateMarcosPrompt(scene, shot)
  expect(kept).toContain('Voiceover 0.5-2.5 s: Nadie nos movió de acá.')
  const [okPrepared] = await prepareShotExports(scene, [shot], getProfile('seedance-2.5-marcos'), true, '/proj')
  expect(okPrepared!.report.warnings.some(w => w.includes('locucion.srt'))).toBe(false)

  shot.promptSettings = { exclusions: 'dialogue, music, text.' }
  const suppressed = generateMarcosPrompt(scene, shot)
  expect(suppressed).not.toContain('Voiceover 0.5-2.5 s')
  const [warnPrepared] = await prepareShotExports(scene, [shot], getProfile('seedance-2.5-marcos'), true, '/proj')
  expect(warnPrepared!.report.warnings).toContain(
    'Voiceover cues exist in locucion.srt, but shot exclusions suppress voiceover/dialogue in prompt.txt.'
  )
})

it('computes MCP screenshot dimensions in the real shot aspect and 480p preview mode', async () => {
  const { screenshotDims } = await import('@renderer/export/exporter')
  const profile = getProfile('seedance-2.5-marcos')

  expect(screenshotDims(profile, '9:16')).toEqual({ width: 720, height: 1280 })
  expect(screenshotDims(profile, '9:16', { preview480p: true })).toEqual({ width: 270, height: 480 })
  expect(screenshotDims(profile, '9:16', { resolution: '1080p' })).toEqual({ width: 1080, height: 1920 })
  expect(screenshotDims(profile, '16:9')).toEqual({ width: 1280, height: 720 })
  expect(screenshotDims(profile, '16:9', { preview480p: true })).toEqual({ width: 854, height: 480 })
})

it('merges sub-350ms micro-beats on manual tracking cameras without movePresetId', () => {
  const scene = createScene(1), shot = scene.shots[0]!
  shot.duration = 5
  const actor = createEntity('person.man', 'Actor', { x: 0, y: 0, z: -6 })
  actor.label = { text: 'MARCOS', color: '#3b82f6' }
  actor.transform.rotationY = Math.PI
  scene.entities.push(actor)
  const m0 = createActorMark({ x: 0, y: 0, z: -6 }, 0, 'walk')
  const m1 = createActorMark({ x: 0, y: 0, z: -1.5 }, 3.9, 'stand')
  m0.easeOut = 0.25
  m1.easeIn = 0.45
  scene.blocking[0]!.tracks.push({ entityId: actor.id, marks: [m0, m1] })
  // Manual lead camera without movePresetId whose easeIn differs from the actor's,
  // briefly crossing paceRatio > 2.85 in the last ~80ms before stopping.
  const c0 = createCameraMark({ x: 0, y: 1.5, z: -3 }, 0, 0, -0.05, 35)
  const c1 = createCameraMark({ x: 0, y: 1.5, z: 1.5 }, 3.9, 0, -0.05, 35)
  c0.easeOut = 0.1
  c1.easeIn = 0.05
  shot.camera.marks = [c0, c1]

  const headings = generateMarcosPrompt(scene, shot).match(/^([0-9.]+)-([0-9.]+) s \| .+$/gm) ?? []
  expect(headings.length).toBe(2)
  for (const h of headings) {
    const [, a, b] = h.match(/^([0-9.]+)-([0-9.]+) s/)!
    expect(Number(b) - Number(a)).toBeGreaterThanOrEqual(0.35)
  }
})

it('describes standing people with natural breathing and weight shift unless explicit stillness is requested', () => {
  const scene = createScene(1), shot = scene.shots[0]!
  const actor = createEntity('person.man', 'Actor', { x: 0, y: 0, z: -3 })
  actor.label = { text: 'MARCOS', color: '#3b82f6' }
  const car = createEntity('vehicle.suv', 'Car', { x: 2, y: 0, z: -4 })
  car.label = { text: 'SUV', color: '#e5484d' }
  scene.entities.push(actor, car)
  shot.camera.marks = [createCameraMark({ x: 0, y: 1.5, z: 2 }, 0, 0, 0, 35)]

  const alive = generateMarcosPrompt(scene, shot)
  expect(alive).toContain('MARCOS stands with natural breathing and subtle weight shift')
  expect(alive).toContain('SUV holds')

  shot.notes = 'Freeze-frame tableau'
  const frozen = generateMarcosPrompt(scene, shot)
  expect(frozen).toContain('MARCOS holds')
})

it('guards @Video1 against grey-box placeholder appearance and maps silhouette colors only when 2+ characters share the shot', () => {
  const scene = createScene(1), shot = scene.shots[0]!
  const hero = createEntity('person.man', 'Hero', { x: -0.6, y: 0, z: -3 })
  hero.label = { text: 'MARCOS', color: '#3b82f6' }
  scene.entities.push(hero)

  const soloPrompt = generateMarcosPrompt(scene, shot)
  expect(soloPrompt).toContain(
    '@Video1 = reference.mp4: camera movement, framing, subject position and timing only. Do not copy its placeholder mannequin, grey-box buildings, flat surfaces or darkness.'
  )
  expect(soloPrompt).not.toContain('Silhouette color map in @Video1:')

  const rival = createEntity('person.man', 'Rival', { x: 0.6, y: 0, z: -3 })
  rival.label = { text: 'RIVAL', color: '#e5484d' }
  scene.entities.push(rival)

  const duoPrompt = generateMarcosPrompt(scene, shot)
  expect(duoPrompt).toContain(
    'Silhouette color map in @Video1: blue figure = MARCOS, red figure = RIVAL (for subject identification only; never copy those placeholder colors).'
  )
})

it('describes active walk pose at t=0 with easeOut and labels post-walk camera glide as Camera settle', () => {
  const scene = createScene(1), shot = scene.shots[0]!
  shot.duration = 5
  const actor = createEntity('person.man', 'Actor', { x: 0, y: 0, z: -6 })
  actor.label = { text: 'MARCOS', color: '#3b82f6' }
  actor.transform.rotationY = Math.PI
  scene.entities.push(actor)
  // First mark has gait 'stand' (default MCP first mark) and easeOut 0.25, departing immediately into a walk.
  const m0 = createActorMark({ x: 0, y: 0, z: -6 }, 0, 'stand')
  const m1 = createActorMark({ x: 0, y: 0, z: -2 }, 3.8, 'walk')
  scene.blocking[0]!.tracks.push({ entityId: actor.id, marks: [m0, m1] })
  // Camera leads from 0..3.8s and continues gliding until 4.6s to settle after actor stops.
  shot.camera.marks = [
    createCameraMark({ x: 0, y: 1.5, z: -3 }, 0, 0, -0.05, 35),
    createCameraMark({ x: 0, y: 1.5, z: 1 }, 3.8, 0, -0.05, 35),
    createCameraMark({ x: 0, y: 1.5, z: 1.35 }, 4.6, 0, -0.05, 35)
  ]

  const prompt = generateMarcosPrompt(scene, shot)
  // At t=0 Start on, MARCOS is already described as walking despite easeOut speed=0 at u=0.
  expect(prompt).toMatch(/Start on: [^\n]*MARCOS is walking/)
  // Post-walk glide 3.8-4.6 s is labeled Camera settle instead of generic Moving camera.
  expect(prompt).toContain('3.8-4.6 s | Camera settle / MARCOS pauses')
  expect(prompt).toContain('The camera gently glides to a settle.')
})

it('emits Start/End frame assignments, studio-background guard, acting/propsInHand notes, and closing identity lock lines', () => {
  const doc = createProject('ContinuityFull')
  const scene = doc.scenes[0]!, shot = scene.shots[0]!
  const ceo = createEntity('person.man', 'CEO', { x: 0, y: 0, z: -3 })
  ceo.label = { text: 'MARCOS', color: '#3b82f6' }
  ceo.acting = 'confident pace, calm expression'
  ceo.propsInHand = 'holding a fan of bills in right hand and a phone in left hand'
  scene.entities.push(ceo)

  const m0 = createActorMark({ x: 0, y: 0, z: -4 }, 0, 'stand')
  const m1 = createActorMark({ x: 0, y: 0, z: -2 }, 4, 'walk')
  m1.acting = 'confident stride'
  scene.blocking[0]!.tracks.push({ entityId: ceo.id, marks: [m0, m1] })
  shot.camera.marks = [createCameraMark({ x: 0, y: 1.5, z: 1 }, 0, 0, 0, 35)]

  scene.continuity = [
    { id: 'c_start', role: 'firstFrame', notes: '', images: ['assets/start.png'] },
    { id: 'c_face', role: 'identity', entityId: ceo.id, notes: '', images: ['assets/ceo_face.png'] },
    { id: 'c_end', role: 'lastFrame', notes: '', images: ['assets/end.png'] }
  ]
  shot.continuityIds = ['c_start', 'c_face', 'c_end']

  const reopened = parseProject(serializeProject(doc)).doc!.scenes[0]!
  const prompt = generateMarcosPrompt(reopened, reopened.shots[0]!)

  expect(prompt).toContain(
    'Start frame = @Image1 (assets/start.png): exact opening frame; match its composition, location, light and colors.'
  )
  expect(prompt).toContain(
    '@Image2 = assets/ceo_face.png: identity only for MARCOS. Ignore its studio background, panels, labels and repeated views; it shows one person.'
  )
  expect(prompt).toContain('Show exactly one MARCOS.')
  expect(prompt).toContain(
    'End frame = @Image3 (assets/end.png): exact ending frame; land smoothly on its composition, location, light and colors.'
  )
  expect(prompt).toContain('MARCOS walks (confident stride)')
  expect(prompt).toContain('holding a fan of bills in right hand and a phone in left hand')
  expect(prompt).toContain("Keep MARCOS's face, hair and wardrobe identical to @Image2 in every frame.")
})

it('adds camera fidelity only with a motion reference and treats several location views as one place', () => {
  const scene = createScene(1), shot = scene.shots[0]!
  const withVideo = generateMarcosPrompt(scene, shot)
  expect(withVideo).toContain('without adding extra moves or flourishes')
  expect(withVideo).toContain('briefly hide the subjects only where they do in @Video1')
  expect(withVideo.indexOf('Camera fidelity')).toBeLessThan(withVideo.indexOf('Physics and contact'))
  expect(generateMarcosPrompt(scene, shot, null)).not.toContain('Camera fidelity')

  scene.continuity = [{ id: 'c_loc', role: 'location', notes: '', images: ['assets/ground.png', 'assets/aerial.png'] }]
  shot.continuityIds = ['c_loc']
  expect(generateMarcosPrompt(scene, shot)).toContain(
    '@Image1 and @Image2 show the same location from different angles: use them for appearance only; the motion reference decides layout, geometry, proportions and framing.'
  )
  scene.continuity[0]!.images = ['assets/ground.png']
  expect(generateMarcosPrompt(scene, shot)).not.toContain('same location from different angles')
})

it('evaluates per-mark actor visibility and writes vanishes/appears instead of fake travel', () => {
  const scene = createScene(1), shot = scene.shots[0]!
  shot.duration = 5
  const spirit = createEntity('person.man', 'Spirit', { x: 0, y: 0, z: -4 })
  spirit.label = { text: 'SHOORT', color: '#e5484d' }
  scene.entities.push(spirit)
  const m0 = createActorMark({ x: 0, y: 0, z: -4 }, 0, 'stand')
  const m1 = { ...createActorMark({ x: 0, y: 0, z: -4 }, 2.0, 'stand'), visible: false }
  // Reposition 40m away while invisible, then reappear at 3.8s: zero speed warnings and zero fake run.
  const m2 = { ...createActorMark({ x: 40, y: 0, z: -4 }, 3.8, 'stand'), visible: true }
  scene.blocking[0]!.tracks.push({ entityId: spirit.id, marks: [m0, m1, m2] })
  shot.camera.marks = [createCameraMark({ x: 0, y: 1.5, z: 2 }, 0, 0, 0, 35)]

  const ev = new ShotEvaluator(scene, shot)
  expect(ev.evaluate(1.0).entities[0]!.visible).toBe(true)
  expect(ev.evaluate(2.5).entities[0]!.visible).toBe(false)
  expect(ev.evaluate(4.0).entities[0]!.visible).toBe(true)
  expect(ev.warnings()).toEqual([])

  const prompt = generateMarcosPrompt(scene, shot)
  expect(prompt).toContain('SHOORT vanishes from the frame')
  expect(prompt).toContain('SHOORT appears in the frame')
  expect(prompt).not.toMatch(/SHOORT (?:walks|runs|moves)/)
})

it('excludes entities with excludeFromExport from prompt.txt, locationLight, preflight, exportGlb and exposes it in MCP', async () => {
  const { promptSubjects, locationLight, cinematographyPreflightWarnings } = await import('@engine/cinematography')
  const { generatePrompt } = await import('@engine/prompt')
  const { prepareShotExports } = await import('@renderer/export/preflight')

  const scene = createScene(1), shot = scene.shots[0]!
  shot.duration = 4
  shot.camera.rig = 'steadicam'
  shot.camera.rigIntensity = 0.4

  const hero = createEntity('person.man', 'Hero', { x: 0, y: 0, z: -4 })
  hero.label = { text: 'MARCOS', color: '#3b82f6' }
  const dummy = createEntity('person.woman', 'StagingDummy', { x: 0, y: 0, z: -1.8 })
  dummy.label = { text: 'DUMMY_REF', color: '#e5484d' }
  dummy.excludeFromExport = true
  const hiddenEnv = createEntity('env.downtown', 'ExcludedSet', { x: 0, y: 0, z: 0 })
  hiddenEnv.label = { text: 'EXCLUDED_CITY', color: '#46a758' }
  hiddenEnv.excludeFromExport = true
  scene.entities.push(hero, dummy, hiddenEnv)

  // Give the excluded dummy an impossible walk speed and head-clipping distance: preflight must ignore it.
  scene.blocking[0]!.tracks.push({
    entityId: dummy.id,
    marks: [
      createActorMark({ x: 0, y: 0, z: -1.8 }, 0, 'walk'),
      createActorMark({ x: 12, y: 0, z: -1.8 }, 0.3, 'walk')
    ]
  })
  shot.camera.marks = [createCameraMark({ x: 0, y: 1.4, z: 0 }, 0, 0, -0.05, 35)]

  expect(promptSubjects(scene, shot).map(e => e.id)).toEqual([hero.id])
  expect(locationLight(scene)).not.toContain('EXCLUDED_CITY')

  const promptTxt = generateMarcosPrompt(scene, shot)
  const guideTxt = imageGuidePrompt(scene, shot)
  const genericTxt = generatePrompt(scene, shot, getProfile('seedance-2'))

  expect(promptTxt).toContain('MARCOS')
  expect(promptTxt).not.toContain('DUMMY_REF')
  expect(promptTxt).not.toContain('EXCLUDED_CITY')
  expect(promptTxt).not.toContain('Silhouette color map')
  expect(guideTxt).not.toContain('DUMMY_REF')
  expect(guideTxt).not.toContain('EXCLUDED_CITY')
  expect(genericTxt).not.toContain('DUMMY_REF')
  expect(genericTxt).not.toContain('EXCLUDED_CITY')

  expect(cinematographyPreflightWarnings(scene, shot).some(w => w.includes('DUMMY_REF'))).toBe(false)
  const [prepared] = await prepareShotExports(scene, [shot], getProfile('seedance-2.5-marcos'), true, '/proj')
  expect(prepared!.prompt).not.toContain('DUMMY_REF')
  expect(prepared!.report.warnings.some(w => w.includes('DUMMY_REF'))).toBe(false)

  // Verify exportGlb skips excluded entities, and MCP exposes excludeFromExport across add_entity, import_model, move_entity, get_state.
  const { readFileSync } = await import('node:fs')
  const { resolve } = await import('node:path')
  const mcpSource = readFileSync(resolve(process.cwd(), 'mcp/blockout-mcp.mjs'), 'utf8')
  expect(mcpSource.match(/excludeFromExport:/g)?.length).toBeGreaterThanOrEqual(3)

  const { useStore } = await import('@renderer/store')
  const { exportGlb } = await import('@renderer/export/gltf')
  const { runControlAction } = await import('@renderer/control/handler')

  const written = new Map<string, ArrayBuffer | string>()
  const prevWindow = (globalThis as { window?: unknown }).window
  ;(globalThis as { window?: unknown }).window = {
    blockout: {
      exportWriteFile: async (p: string, data: ArrayBuffer | string) => {
        written.set(p, data)
        return true
      },
      importAsset: async (_folder: string, src: string) => ({
        name: src.split(/[\\/]/).pop()!.replace(/\.[^.]+$/, ''),
        relativePath: 'assets/helper.glb'
      })
    }
  }
  try {
    const doc = createProject('ExcludedTest')
    doc.scenes[0] = scene
    useStore.getState().loadFromJson('/proj', serializeProject(doc))

    // GLTFExporter uses FileReader on Blob in Node if missing; polyfill minimally when absent.
    const prevFileReader = (globalThis as { FileReader?: unknown }).FileReader
    if (!prevFileReader) {
      ;(globalThis as { FileReader?: unknown }).FileReader = class {
        result: ArrayBuffer | null = null
        onloadend: (() => void) | null = null
        readAsArrayBuffer(blob: Blob): void {
          void blob.arrayBuffer().then((buf) => {
            this.result = buf
            this.onloadend?.()
          })
        }
      }
    }
    try {
      const glbRes = await exportGlb('seedance-2.5-marcos')
      expect(glbRes.ok).toBe(true)
      const glbBuf = written.get(glbRes.packagePath!) as ArrayBuffer
      const view = new DataView(glbBuf)
      const jsonLen = view.getUint32(12, true)
      const gltfJson = JSON.parse(new TextDecoder().decode(new Uint8Array(glbBuf, 20, jsonLen))) as {
        nodes?: { name?: string }[]
      }
      const nodeNames = (gltfJson.nodes ?? []).map(n => n.name ?? '')
      expect(nodeNames).toContain('MARCOS')
      expect(nodeNames).not.toContain('DUMMY_REF')
      expect(nodeNames).not.toContain('EXCLUDED_CITY')
    } finally {
      if (!prevFileReader) delete (globalThis as { FileReader?: unknown }).FileReader
    }

    // MCP: default add_entity keeps excludeFromExport false/omitted; explicit flag sets/toggles cleanly.
    const addedDefault = (await runControlAction('add_entity', {
      assetId: 'prop.bottle',
      x: 1,
      z: -2,
      label: 'BOTTLE'
    })) as { entityId: string }
    const addedHidden = (await runControlAction('add_entity', {
      assetId: 'person.man',
      x: 2,
      z: -2,
      label: 'STANDIN',
      excludeFromExport: true
    })) as { entityId: string }
    const importedHidden = (await runControlAction('import_model', {
      sourcePath: '/tmp/helper.glb',
      x: -2,
      z: -3,
      label: 'REF_RIG',
      excludeFromExport: true
    })) as { entityId: string }

    type StateSummary = { scene: { entities: { id: string; excludeFromExport: boolean }[] } }
    const state1 = (await runControlAction('get_state', {})) as StateSummary
    expect(state1.scene.entities.find(e => e.id === addedDefault.entityId)?.excludeFromExport).toBe(false)
    expect(useStore.getState().scene()?.entities.find(e => e.id === addedDefault.entityId)?.excludeFromExport).toBeUndefined()
    expect(state1.scene.entities.find(e => e.id === addedHidden.entityId)?.excludeFromExport).toBe(true)
    expect(state1.scene.entities.find(e => e.id === importedHidden.entityId)?.excludeFromExport).toBe(true)

    await runControlAction('move_entity', { entityId: addedHidden.entityId, excludeFromExport: false })
    await runControlAction('move_entity', { entityId: addedDefault.entityId, excludeFromExport: true })
    const state2 = (await runControlAction('get_state', {})) as StateSummary
    expect(state2.scene.entities.find(e => e.id === addedHidden.entityId)?.excludeFromExport).toBe(false)
    expect(useStore.getState().scene()?.entities.find(e => e.id === addedHidden.entityId)?.excludeFromExport).toBeUndefined()
    expect(state2.scene.entities.find(e => e.id === addedDefault.entityId)?.excludeFromExport).toBe(true)
  } finally {
    if (prevWindow === undefined) delete (globalThis as { window?: unknown }).window
    else (globalThis as { window?: unknown }).window = prevWindow
  }
})

