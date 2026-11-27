import { describe, expect, it } from 'vitest'
import {
  createProject,
  createScene,
  createEntity,
  serializeProject,
  parseProject,
  validateProject
} from '@engine/schema'
import { generatePrompt } from '@engine/prompt'
import { getProfile, BUILTIN_PROFILES } from '@engine/profiles'
import { createActorMark, createCameraMark } from '@engine/schema'

describe('schema round-trip', () => {
  it('serialize → parse reproduces the document exactly', () => {
    const doc = createProject('Roundtrip')
    const scene = doc.scenes[0]!
    const man = createEntity('person.man', 'Man', { x: 1, y: 0, z: -2 })
    man.label = { text: 'HERO', color: '#e5484d' }
    scene.entities.push(man)
    scene.blocking[0]!.tracks.push({
      entityId: man.id,
      marks: [createActorMark({ x: 1, y: 0, z: -2 }, 0), createActorMark({ x: 4, y: 0, z: -8 }, 3, 'run')]
    })
    scene.shots[0]!.camera.marks.push(createCameraMark({ x: 5, y: 1.6, z: 2 }, 0, 0.3, -0.05, 50))

    const json = serializeProject(doc)
    const { doc: parsed, issues } = parseProject(json)
    expect(issues).toEqual([])
    expect(parsed).toEqual(doc)
  })

  it('serialization is byte-stable regardless of key insertion order', () => {
    const doc = createProject('Stable')
    const a = serializeProject(doc)
    // Shuffle top-level keys by rebuilding the object in a different order.
    const shuffled = JSON.parse(JSON.stringify({ scenes: doc.scenes, version: doc.version, settings: doc.settings, name: doc.name, id: doc.id }))
    const b = serializeProject(shuffled)
    expect(a).toBe(b)
  })

  it('rejects invalid JSON and wrong versions', () => {
    expect(parseProject('not json').doc).toBeNull()
    expect(parseProject('{"version": 99, "name": "x", "scenes": []}').doc).toBeNull()
  })

  it('migrates scans: missing → [], malformed refs dropped, defaults filled', () => {
    const doc = createProject('Scans')
    const json = JSON.parse(serializeProject(doc)) as Record<string, unknown>
    const scene = (json.scenes as Record<string, unknown>[])[0]!
    // A v1 document has no scans key at all.
    delete scene.scans
    const v1 = parseProject(JSON.stringify(json))
    expect(v1.doc?.scenes[0]?.scans).toEqual([])

    // Malformed entries are dropped; partial entries get safe defaults.
    scene.scans = [
      null,
      42,
      { id: 'scan_x' }, // no file → dropped
      { file: 'scans/loft.splat', position: { x: 1 } } // partial → defaults
    ]
    const v2 = parseProject(JSON.stringify(json))
    const scans = v2.doc?.scenes[0]?.scans
    expect(scans).toHaveLength(1)
    expect(scans?.[0]).toMatchObject({
      file: 'scans/loft.splat',
      position: { x: 1, y: 0, z: 0 },
      rotationY: 0,
      scale: 1,
      visible: true
    })
  })

  it('flags a shot referencing a missing blocking take', () => {
    const doc = createProject('Bad')
    doc.scenes[0]!.shots[0]!.blockingTakeId = 'take_missing'
    const issues = validateProject(JSON.parse(serializeProject(doc)))
    expect(issues.some((i) => i.message.includes('blocking take'))).toBe(true)
  })

  it('new scenes come with a master take and one shot', () => {
    const scene = createScene(3)
    expect(scene.blocking.length).toBe(1)
    expect(scene.shots.length).toBe(1)
    expect(scene.shots[0]!.name).toBe('3A')
    expect(scene.shots[0]!.blockingTakeId).toBe(scene.blocking[0]!.id)
  })
})

describe('prompt generation', () => {
  function promptFixture() {
    const doc = createProject('Prompt')
    const scene = doc.scenes[0]!
    const shot = scene.shots[0]!
    const man = createEntity('person.man', 'Man', { x: 0, y: 0, z: 0 })
    man.label = { text: 'THIEF', color: '#e5484d' }
    scene.entities.push(man)
    scene.blocking[0]!.tracks.push({
      entityId: man.id,
      marks: [
        createActorMark({ x: 0, y: 0, z: 0 }, 0, 'walk'),
        createActorMark({ x: 0, y: 0, z: -8 }, 3, 'run')
      ]
    })
    shot.camera.marks.push(
      createCameraMark({ x: 4, y: 1.6, z: 4 }, 0, 0, 0, 35),
      createCameraMark({ x: 4, y: 1.6, z: -4 }, 5, 0, 0, 85)
    )
    return { scene, shot }
  }

  it('v5: short prompt with lens, label, and the motion-reference directive', () => {
    const { scene, shot } = promptFixture()
    const profile = getProfile('seedance-2')
    const prompt = generatePrompt(scene, shot, profile)
    expect(prompt).toContain('35mm')
    expect(prompt).toContain('THIEF')
    expect(prompt).toContain('strictly as a motion reference')
    // No choreography dump — the reference video carries the detail.
    expect(prompt).not.toContain('3s')
    expect(prompt.toLowerCase()).not.toContain('zooms in')
    expect(prompt.length).toBeLessThan(600)
  })

  it('every builtin profile produces a non-empty prompt', () => {
    const { scene, shot } = promptFixture()
    for (const p of BUILTIN_PROFILES) {
      const prompt = generatePrompt(scene, shot, p)
      expect(prompt.length).toBeGreaterThan(100)
    }
  })

  it('unknown profile ids fall back to the first builtin', () => {
    expect(getProfile('nope').id).toBe(BUILTIN_PROFILES[0]!.id)
  })
})

  it('defaults new projects to seedance-2.5-marcos without mojibake while preserving saved defaultProfileId', () => {
    expect(getProfile('seedance-2.5-marcos').name).toBe('Seedance 2.5 — Marcos')
    for (const p of BUILTIN_PROFILES) {
      expect(p.name).not.toContain('?')
    }
    const fresh = createProject('Fresh')
    expect(fresh.settings.defaultProfileId).toBe('seedance-2.5-marcos')

    const legacy = JSON.parse(serializeProject(fresh)) as Record<string, unknown>
    legacy.settings = { defaultProfileId: 'seedance-2' }
    expect(parseProject(JSON.stringify(legacy)).doc?.settings.defaultProfileId).toBe('seedance-2')
  })

describe('atomic entity deletion cleanup', () => {
  it('cleans tracks, mark.attachTo, marriages (baking world pose), continuity cards, camera mounts/tracking in shots+drafts+cameraBank, and modelAnimationOffsets via delete_entity', async () => {
    const { useStore } = await import('@renderer/store')
    const { runControlAction } = await import('@renderer/control/handler')
    const { generateMarcosPrompt } = await import('@engine/prompt-marcos')

    const doc = createProject('AtomicDelete')
    const scene = doc.scenes[0]!
    const shot = scene.shots[0]!

    const hero = createEntity('person.man', 'Hero', { x: 4, y: 0, z: -6 })
    hero.label = { text: 'HERO', color: '#3b82f6' }
    hero.transform.rotationY = Math.PI / 2

    // Child married to hero at local offset (1, 0.8, 0), rotY 0.25 -> world pose should bake when hero is deleted
    const sword = createEntity('prop.bottle', 'PropChild', { x: 0, y: 0, z: 0 })
    sword.attachedTo = hero.id
    sword.attachedLocal = { x: 1, y: 0.8, z: 0, rotY: 0.25 }

    const rival = createEntity('person.woman', 'Rival', { x: -2, y: 0, z: -4 })
    rival.label = { text: 'RIVAL', color: '#e5484d' }
    scene.entities.push(hero, sword, rival)

    const rivalBoardMark = createActorMark({ x: -2, y: 0, z: -4 }, 1, 'walk')
    rivalBoardMark.attachTo = hero.id
    scene.blocking[0]!.tracks.push(
      { entityId: hero.id, marks: [createActorMark({ x: 4, y: 0, z: -6 }, 0, 'stand')] },
      { entityId: rival.id, marks: [rivalBoardMark] }
    )

    scene.continuity = [
      { id: 'card_hero_id', role: 'identity', entityId: hero.id, notes: '', images: ['assets/hero.png'] },
      { id: 'card_loc', role: 'location', entityId: hero.id, notes: 'stone courtyard', images: ['assets/courtyard.png'] },
      { id: 'card_rival_id', role: 'identity', entityId: rival.id, notes: '', images: ['assets/rival.png'] }
    ]
    shot.continuityIds = ['card_hero_id', 'card_loc', 'card_rival_id']
    shot.camera.trackEntityId = hero.id
    shot.camera.trackHeight = 1.65
    shot.camera.mountEntityId = hero.id
    shot.cameraBank = [{
      name: 'B',
      camera: {
        ...structuredClone(shot.camera),
        trackEntityId: hero.id,
        trackHeight: 1.5,
        mountEntityId: hero.id
      }
    }]
    shot.modelAnimationOffsets = { [hero.id]: 0.75, [rival.id]: 0.25 }

    const draft = structuredClone(shot)
    draft.id = 'draft_1'
    draft.draftOf = shot.id
    draft.modelAnimationOffsets = { [hero.id]: 1.1 }
    scene.drafts = [draft]

    useStore.getState().loadFromJson('/proj', serializeProject(doc))

    await runControlAction('delete_entity', { entityId: hero.id })

    const updated = useStore.getState().scene()!
    const updatedShot = updated.shots[0]!
    const updatedDraft = updated.drafts![0]!
    const updatedSword = updated.entities.find(e => e.id === sword.id)!

    // 1) Deleted entity + its track gone; surviving mark's attachTo cleared
    expect(updated.entities.map(e => e.id)).toEqual([sword.id, rival.id])
    expect(updated.blocking[0]!.tracks.map(t => t.entityId)).toEqual([rival.id])
    expect(updated.blocking[0]!.tracks[0]!.marks[0]!.attachTo).toBeUndefined()

    // 2) Married child keeps baked world pose and loses attachedTo / attachedLocal
    expect(updatedSword.attachedTo).toBeUndefined()
    expect(updatedSword.attachedLocal).toBeUndefined()
    expect(updatedSword.transform.position.x).toBeCloseTo(4, 6)
    expect(updatedSword.transform.position.y).toBeCloseTo(0.8, 6)
    expect(updatedSword.transform.position.z).toBeCloseTo(-7, 6)
    expect(updatedSword.transform.rotationY).toBeCloseTo(Math.PI / 2 + 0.25, 6)

    // 3) Continuity cards cleared of dangling entityId; orphaned identity card unassigned from shot/draft
    expect(updated.continuity!.every(c => c.entityId !== hero.id)).toBe(true)
    expect(updatedShot.continuityIds).toEqual(['card_loc', 'card_rival_id'])
    expect(updatedDraft.continuityIds).toEqual(['card_loc', 'card_rival_id'])

    // 4) Camera mount + trackEntityId/trackHeight + modelAnimationOffsets cleaned in shot, cameraBank and drafts
    expect(updatedShot.camera.mountEntityId).toBeUndefined()
    expect(updatedShot.camera.trackEntityId).toBeUndefined()
    expect(updatedShot.camera.trackHeight).toBeUndefined()
    expect(updatedShot.cameraBank![0]!.camera.mountEntityId).toBeUndefined()
    expect(updatedShot.cameraBank![0]!.camera.trackEntityId).toBeUndefined()
    expect(updatedShot.cameraBank![0]!.camera.trackHeight).toBeUndefined()
    expect(updatedShot.modelAnimationOffsets).toEqual({ [rival.id]: 0.25 })
    expect(updatedDraft.camera.mountEntityId).toBeUndefined()
    expect(updatedDraft.camera.trackEntityId).toBeUndefined()
    expect(updatedDraft.modelAnimationOffsets).toBeUndefined()

    // 5) Resulting prompt.txt has zero [EDIT: choose the subject...] contamination and keeps RIVAL identity lock
    const promptTxt = generateMarcosPrompt(updated, updatedShot)
    expect(promptTxt).not.toContain('choose the subject for this continuity card')
    expect(promptTxt).not.toContain('HERO')
    expect(promptTxt).toContain("Keep RIVAL's face, hair and wardrobe identical")
  })
})

