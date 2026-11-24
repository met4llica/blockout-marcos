import { expect, it } from 'vitest'
import { createEntity, createProject, parseProject, serializeProject } from '@engine/schema'
import { emptyReel, sceneCues, shotCues, shotReelBrief, toSrt, wordsPerSecond } from '@engine/reel'
import { sceneFrameTiming, shotFrameTiming } from '@engine/frame-timing'
import { packageReadme } from '@engine/package-readme'
it('exports timed captions, offsets shot cues and clips scene cues',()=>{
 const scene=createProject('reel').scenes[0]!, shot=scene.shots[0]!
 shot.duration=2; shot.reel={...emptyReel(),texts:[{start:0,end:1,text:'hola mundo'}]}
 scene.shots.push({...shot,id:'second',reel:{...emptyReel(),texts:[{start:0,end:2,text:'fin'}]}})
 scene.reel={...emptyReel(),texts:[{start:1,end:3,text:'escena'}]}
 expect(sceneCues(scene,'texts').at(-1)!.start).toBe(2)
 expect(shotCues(scene,shot,'texts')[1]!.end).toBe(2)
 expect(toSrt(sceneCues(scene,'texts'),4)).toContain('00:00:02,000 --> 00:00:04,000')
 expect(toSrt([{start:3,end:1,text:'bad'}],4)).toBe('')
 expect(wordsPerSecond({start:0,end:1,text:'uno dos tres cuatro'})).toBe(4)
 const doc=createProject('persist');doc.scenes[0]!.reel=scene.reel
 expect(parseProject(serializeProject(doc)).doc!.scenes[0]!.reel).toEqual(scene.reel)
})

it('assigns selected continuity references sequentially and preserves them',async()=>{
 const {continuityAssignments}=await import('@engine/reel')
 const doc=createProject('references'),scene=doc.scenes[0]!,shot=scene.shots[0]!
 scene.continuity=[{id:'face',role:'identity',notes:'Official face',images:['assets/face.png','assets/profile.png']},{id:'coat',role:'wardrobe',notes:'Matte',images:['assets/coat.png']}]
 shot.continuityIds=['coat']
 expect(continuityAssignments(scene,shot)).toEqual([{tag:'@Image1',path:'assets/coat.png',role:'wardrobe',target:'[EDIT: choose the subject for this continuity card]'}])
 const {generateMarcosPrompt}=await import('@engine/prompt-marcos')
 expect(generateMarcosPrompt(scene,shot)).toContain('@Image1 = assets/coat.png: wardrobe only for [EDIT: choose the subject for this continuity card]')
 expect(parseProject(serializeProject(doc)).doc!.scenes[0]!.continuity).toEqual(scene.continuity)
})

it('assigns each actor its own reference and preserves selected text-only instructions in both prompts', async () => {
  const {generateMarcosPrompt} = await import('@engine/prompt-marcos')
  const {imageGuidePrompt} = await import('@engine/reel')
  const doc = createProject('cast'), scene = doc.scenes[0]!, shot = scene.shots[0]!
  const alex = createEntity('person.man', 'Alex', { x: 0, y: 0, z: 0 })
  const ren = createEntity('person.man', 'Ren', { x: 1, y: 0, z: 0 })
  scene.entities.push(alex, ren)
  scene.continuity = [
    { id: 'alex', role: 'identity', entityId: alex.id, notes: '', images: ['assets/alex.png'] },
    { id: 'ren', role: 'identity', entityId: ren.id, notes: '', images: ['assets/ren.png'] },
    { id: 'posture', role: 'identity', entityId: alex.id, notes: 'Keep head level.', images: [] },
    { id: 'blank', role: 'location', notes: '', images: [] }
  ]
  shot.continuityIds = ['alex', 'ren', 'posture', 'missing-card', 'blank']
  const loaded = parseProject(serializeProject(doc)).doc!.scenes[0]!
  expect(loaded.continuity).toEqual(scene.continuity)
  for (const prompt of [generateMarcosPrompt, imageGuidePrompt].map(make => make(loaded, loaded.shots[0]!))) {
    expect(prompt).toContain('@Image1 = assets/alex.png: identity only for Alex.')
    expect(prompt).toContain('@Image2 = assets/ren.png: identity only for Ren.')
    expect(prompt).toContain('identity instructions for Alex: Keep head level.')
    expect(prompt).toContain('replace missing continuity card missing-card')
    expect(prompt).toContain('add instructions or an image to the location continuity card')
    expect(prompt).not.toContain('@Image3')
  }
})

it('offsets three fractional shots and their clipped SRT cues by encoded frame count', () => {
  const scene = createProject('montage').scenes[0]!, first = scene.shots[0]!
  scene.shots = [4.6, 1.4, 2.01].map((duration, i) => ({...first, id: String(i), fps: 24, duration,
    reel: {...emptyReel(), texts: [{ start: 0, end: duration + 1, text: String(i) }]}
  }))
  scene.reel = {...emptyReel(), texts: [{ start: 4.5, end: 4.7, text: 'scene' }]}
  const timing = sceneFrameTiming(scene.shots)
  expect(timing.shots.map(shot => shot.frameCount)).toEqual([110, 34, 48])
  expect(timing.shots.map(shot => shot.offset)).toEqual([0, 110 / 24, 144 / 24])
  expect(timing.duration).toBe(8)
  expect(toSrt(sceneCues(scene, 'texts'), timing.duration)).toContain('00:00:04,583 --> 00:00:06,000\n1')
  expect(toSrt(sceneCues(scene, 'texts'), timing.duration)).toContain('00:00:06,000 --> 00:00:08,000\n2')
  expect(shotCues(scene, scene.shots[1]!, 'texts')[1]!.start).toBe(0)
  expect(shotCues(scene, scene.shots[1]!, 'texts')[1]!.end).toBeCloseTo(4.7 - 110 / 24)
  expect(shotFrameTiming({ duration: 0.01, fps: 24 })).toEqual({ frameCount: 1, duration: 1 / 24, lastFrameTime: 0 })
})

it('lists the actual filenames and attachment roles in the package README', () => {
  const readme = packageReadme('Example', [
    { path: 'reference.mp4', purpose: 'Attach as @Video1 for timing.' },
    { path: 'guia_ultimo_cuadro.png', purpose: 'Last composition guide.' },
    { path: 'textos.srt', purpose: 'Timed on-screen text.' },
    { path: 'assets/alex.png', purpose: 'Attach as @Image1 for identity only for Alex.' }
  ])
  expect(readme).toContain('reference.mp4 — Attach as @Video1')
  expect(readme).toContain('guia_ultimo_cuadro.png — Last composition guide.')
  expect(readme).toContain('textos.srt — Timed on-screen text.')
  expect(readme).toContain('assets/alex.png — Attach as @Image1')
  expect(readme).not.toContain('*_reference.mp4')
})

it('clips a scene voiceover across the cut in the brief and both prompts', async () => {
  const { generateMarcosPrompt } = await import('@engine/prompt-marcos')
  const scene = createProject('reel').scenes[0]!, first = scene.shots[0]!
  const second = { ...first, id: 'second', name: 'Second' }
  scene.shots.push(second)
  scene.reel = { ...emptyReel(), hook: 'Watch the cut', music: 'Low drums', ambience: 'Rain',
    voice: [{ start: 4, end: 6, text: 'Keep moving.' }] }
  expect(shotReelBrief(scene, second)).toMatchObject({
    hook: 'Watch the cut', music: 'Low drums', ambience: 'Rain', voice: [{ start: 0, end: 1, text: 'Keep moving.' }]
  })
  expect(generateMarcosPrompt(scene, first)).toContain('Voiceover 4.0-5.0 s: Keep moving.')
  expect(generateMarcosPrompt(scene, second)).toContain('Voiceover 0.0-1.0 s: Keep moving.')
  expect(generateMarcosPrompt(scene, second)).toContain('Opening hook (creative direction): Watch the cut')
})

it('roundtrips active variants and pairs only adjacent shots',async()=>{
 const {activeVariant,splicePair}=await import('@engine/reel')
 const doc=createProject('variants'),scene=doc.scenes[0]!,first=scene.shots[0]!
 const second={...first,id:'second',variants:[{id:'v1',name:'Generated',path:'assets\\clip.mp4'}],activeVariantId:'v1',spliceNotes:'Match hands'}
 scene.shots.push(second)
 expect(splicePair(scene,first)).toBeNull()
 expect(splicePair(scene,second)).toEqual([first,second])
 expect(activeVariant(second)?.path).toBe('assets\\clip.mp4')
 expect(activeVariant({...second,activeVariantId:'missing'})).toBeUndefined()
 expect(parseProject(serializeProject(doc)).doc!.scenes[0]!.shots[1]).toEqual({...second,variants:[{...second.variants[0],path:'assets/clip.mp4'}]})
})

it('describes both actual frame times, subjects, lens and lighting for still guides',async()=>{
 const {imageGuidePrompt}=await import('@engine/reel')
 const scene=createProject('guides').scenes[0]!,shot=scene.shots[0]!
 shot.duration=2;shot.fps=24
 const prompt=imageGuidePrompt(scene,shot)
 expect(prompt).toContain('FIRST FRAME - guia_primer_cuadro.png')
 expect(prompt).toContain('LAST FRAME - guia_ultimo_cuadro.png')
 expect(prompt).toContain('At 1.958 s: 9:16 frame')
 expect(prompt).toContain('35mm lens')
 expect(prompt).toContain('Lighting: natural daylight')
 expect(prompt).toContain('empty set')
})

it('resolves active shots and drafts without crashing in findShotOrDraft and splicePair', async () => {
  const { findShotOrDraft, splicePair } = await import('@engine/reel')
  const doc = createProject('drafts'), scene = doc.scenes[0]!, first = scene.shots[0]!
  const second = { ...first, id: 'shot_2', name: 'Second' }
  const draftFirst = { ...first, id: 'draft_1', name: 'First draft', draftOf: first.id }
  const draftSecond = { ...second, id: 'draft_2', name: 'Second draft', draftOf: second.id }
  scene.shots.push(second)
  scene.drafts = [draftFirst, draftSecond]

  expect(findShotOrDraft(scene, first.id)).toBe(first)
  expect(findShotOrDraft(scene, draftSecond.id)).toBe(draftSecond)
  expect(findShotOrDraft(scene, 'missing')).toBeUndefined()
  expect(findShotOrDraft(undefined, first.id)).toBeUndefined()

  expect(splicePair(scene, draftFirst)).toBeNull()
  expect(splicePair(scene, draftSecond)).toEqual([first, draftSecond])
})

it('computes even-dimensioned variantEdgeDims for FFmpeg edge decoding across aspects', async () => {
  const { variantEdgeDims } = await import('@engine/reel')
  expect(variantEdgeDims('9:16', 540)).toEqual({ width: 540, height: 960 })
  expect(variantEdgeDims('16:9', 540)).toEqual({ width: 540, height: 304 })
  expect(variantEdgeDims('2.39:1', 541)).toEqual({ width: 542, height: 226 })
})

it('builds 6-cell 270x480 temporal strip dimensions and snaps interior slots to critical cues', async () => {
  const { MARCOS_STRIP_GUIDE, stripCellDims, stripSampleTimes } = await import('@engine/reel')
  expect(MARCOS_STRIP_GUIDE).toBe('guia_tira_480p.jpg')
  expect(stripCellDims('9:16')).toEqual({ width: 270, height: 480 })
  expect(stripCellDims('16:9')).toEqual({ width: 854, height: 480 })

  const scene = createProject('strip').scenes[0]!, shot = scene.shots[0]!
  shot.duration = 5
  shot.fps = 24
  shot.vfxCues = [
    { id: 'hit', kind: 'flash', time: 2.0, duration: 0.16, position: { x: 0, y: 1.2, z: -3 }, seed: 1 }
  ]
  const times = stripSampleTimes(scene, shot, 6)
  expect(times).toHaveLength(6)
  expect(times[0]).toBe(0)
  expect(times[5]).toBeCloseTo(119 / 24, 6)
  expect(times).toContain(2.0)
  expect(times).toEqual([...times].sort((a, b) => a - b))
})
