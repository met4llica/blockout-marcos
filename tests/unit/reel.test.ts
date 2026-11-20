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
