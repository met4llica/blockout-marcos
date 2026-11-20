import { expect, it } from 'vitest'
import { createProject, parseProject, serializeProject } from '@engine/schema'
import { emptyReel, sceneCues, shotCues, toSrt, wordsPerSecond } from '@engine/reel'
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
 expect(continuityAssignments(scene,shot)).toEqual([{tag:'@Image1',path:'assets/coat.png',role:'wardrobe',notes:'Matte'}])
 const {generateMarcosPrompt}=await import('@engine/prompt-marcos')
 expect(generateMarcosPrompt(scene,shot)).toContain('@Image1 = assets/coat.png: wardrobe only. Matte')
 expect(parseProject(serializeProject(doc)).doc!.scenes[0]!.continuity).toEqual(scene.continuity)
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
