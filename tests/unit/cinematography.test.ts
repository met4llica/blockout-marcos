import { describe, expect, it } from 'vitest'
import { verticalFov } from '../../src/engine/camera'
import { screenDescription } from '../../src/engine/cinematography'
import { ShotEvaluator } from '../../src/engine/evaluate'
import { createCameraMark, createEntity, createScene } from '../../src/engine/schema'

function describePortrait(cameraY: number, distance: number) {
  const scene = createScene(1)
  const shot = scene.shots[0]!
  const subject = createEntity('person.man', 'MARCOS', { x: 0, y: 0, z: -6 })
  scene.entities.push(subject)
  // Match the 35mm lead shot: camera framed around the center of the standing figure.
  const tilt = Math.atan2(0.9612 - cameraY, distance)
  shot.camera.marks = [createCameraMark({ x: 0, y: cameraY, z: -6 + distance }, 0, 0, tilt, 35)]
  const state = new ShotEvaluator(scene, shot).evaluate(0)
  expect(state.camera.vfov).toBe(verticalFov('super35', 35, '9:16'))
  return screenDescription(scene, shot, state)
}

describe('screenDescription camera geometry', () => {
  it('describes the vertical test shoot as full and eye-level with centered blocking', () => {
    const description = describePortrait(1.8, 4)
    expect(description).toContain('Full eye-level view')
    expect(description).toContain('at the center.')
  })

  it('recognizes a raised camera tilted down toward the subject', () => {
    expect(describePortrait(3.5, 4)).toContain('high-angle')
  })

  it('recognizes a lowered camera tilted up toward the subject', () => {
    expect(describePortrait(0.35, 2.5)).toContain('low-angle')
  })
})

describe('exportEntityTint & nextSubjectLabelColor', () => {
  it('strips label tint on clean label-free renders when there is a single protagonist or non-person prop, and preserves distinct tints for 2+ actors', async () => {
    const { exportEntityTint, nextSubjectLabelColor } = await import('../../src/engine/cinematography')
    const scene = createScene(1), shot = scene.shots[0]!
    const hero = createEntity('person.man', 'Hero', { x: 0, y: 0, z: -3 })
    hero.label = { text: 'MARCOS', color: nextSubjectLabelColor(scene) }
    scene.entities.push(hero)

    const prop = createEntity('prop.bottle', 'Bottle', { x: 0.5, y: 0, z: -3 })
    prop.label = { text: 'BOTTLE', color: nextSubjectLabelColor(scene) }
    scene.entities.push(prop)

    expect(hero.label.color).not.toBe(prop.label.color)
    // Single person subject: neutral grey in reference.mp4 (showLabels=false), tinted when showLabels=true.
    expect(exportEntityTint(scene, shot, hero, false)).toBeNull()
    expect(exportEntityTint(scene, shot, prop, false)).toBeNull()
    expect(exportEntityTint(scene, shot, hero, true)).toBe(hero.label.color)

    // Add a second person subject: silhouettes keep their distinct colors, prop stays neutral.
    const rival = createEntity('person.woman', 'Rival', { x: 1, y: 0, z: -3 })
    rival.label = { text: 'RIVAL', color: nextSubjectLabelColor(scene) }
    scene.entities.push(rival)

    expect(exportEntityTint(scene, shot, hero, false)).toBe(hero.label.color)
    expect(exportEntityTint(scene, shot, rival, false)).toBe(rival.label.color)
    expect(exportEntityTint(scene, shot, prop, false)).toBeNull()
  })
})

describe('overhead top-down camera angle', () => {
  it('classifies steep bird-eye / zenith cameras as overhead top-down instead of high-angle', () => {
    expect(describePortrait(22, 0.2)).toContain('overhead top-down view')
  })
})

describe('cinematographyPreflightWarnings — 9:16 & Seedance preflight checks', () => {
  it('flags >2s frozen sticks+stand shots, gait speed mismatches, 9:16 head clipping, and UI dead-zone intrusion', async () => {
    const { cinematographyPreflightWarnings } = await import('../../src/engine/cinematography')
    const { createActorMark } = await import('../../src/engine/schema')

    // 1) Frozen sticks + standing actor > 2s
    const scene1 = createScene(1), shot1 = scene1.shots[0]!
    shot1.duration = 4
    const hero1 = createEntity('person.man', 'Hero', { x: 0, y: 0, z: -4 })
    hero1.label = { text: 'MARCOS', color: '#3b82f6' }
    scene1.entities.push(hero1)
    shot1.camera.marks = [createCameraMark({ x: 0, y: 1.4, z: 0 }, 0, 0, -0.1, 35)]
    expect(cinematographyPreflightWarnings(scene1, shot1).some(w => w.includes('Static-shot risk'))).toBe(true)

    // Adding steadicam clears static-shot risk
    shot1.camera.rig = 'steadicam'
    shot1.camera.rigIntensity = 0.5
    expect(cinematographyPreflightWarnings(scene1, shot1).some(w => w.includes('Static-shot risk'))).toBe(false)

    // 2) Head clipping + too-fast walk speed + right UI dead-zone
    const scene2 = createScene(1), shot2 = scene2.shots[0]!
    shot2.duration = 2
    const hero2 = createEntity('person.man', 'Hero', { x: 0, y: 0, z: -2 })
    hero2.label = { text: 'MARCOS', color: '#3b82f6' }
    scene2.entities.push(hero2)
    // Camera tilted too low at 2m so chest is inside frame (anchor.y ~ 0.8) while crown clips > 1.02
    shot2.camera.marks = [createCameraMark({ x: 0, y: 0.9, z: 0 }, 0, 0, 0, 35)]
    scene2.blocking[0]!.tracks.push({
      entityId: hero2.id,
      marks: [
        createActorMark({ x: 0, y: 0, z: -2 }, 0, 'walk'),
        // Sprinting 16m in 2s (8 m/s) with 'walk' gait + ending near right/bottom UI edge
        createActorMark({ x: 0.75, y: 0, z: -2 }, 0.2, 'walk')
      ]
    })
    const w2 = cinematographyPreflightWarnings(scene2, shot2)
    expect(w2.some(w => w.includes('top of head clips'))).toBe(true)
    expect(w2.some(w => w.includes('Speed ('))).toBe(true)

    // 3) UI overlay dead-zone check (subject chest placed deep in bottom UI zone y < -0.65)
    const scene3 = createScene(1), shot3 = scene3.shots[0]!
    const hero3 = createEntity('person.man', 'Hero', { x: 0, y: 0, z: -4 })
    hero3.label = { text: 'MARCOS', color: '#3b82f6' }
    scene3.entities.push(hero3)
    shot3.camera.marks = [createCameraMark({ x: 0, y: 2.35, z: 0 }, 0, 0, 0, 35)]
    expect(cinematographyPreflightWarnings(scene3, shot3).some(w => w.includes('Reels/TikTok safe-zone'))).toBe(true)
  })
})

describe('custom model tinting and MCP scale / forwardAxis (+Z/-Z)', () => {
  it('tints custom GLB/FBX meshes independently per instance, restores base colors on null, and exposes scale + forwardAxis in MCP', async () => {
    const THREE = await import('three')
    const builders = await import('@renderer/viewport/builders') as unknown as {
      createObjectTintController?: (root: import('three').Object3D) => (color: string | null) => void
    }
    const schema = await import('@engine/schema') as typeof import('@engine/schema') & {
      entityForwardYawOffset?: (entity: { forwardAxis?: '-Z' | '+Z' }) => number
    }
    const { useStore } = await import('@renderer/store')
    const { runControlAction } = await import('@renderer/control/handler')

    expect(typeof builders.createObjectTintController).toBe('function')
    expect(typeof schema.entityForwardYawOffset).toBe('function')

    // Two instances sharing a source MeshStandardMaterial (like two imports of the same GLB)
    const sharedMat = new THREE.MeshStandardMaterial({ color: 0x808080 })
    const accentMat = new THREE.MeshStandardMaterial({ color: 0xffffff })
    const modelA = new THREE.Group()
    modelA.add(
      new THREE.Mesh(new THREE.BoxGeometry(0.4, 1.7, 0.3), sharedMat),
      new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.2, 0.2), [sharedMat, accentMat])
    )
    const modelB = modelA.clone(true)

    const tintA = builders.createObjectTintController!(modelA)
    const tintB = builders.createObjectTintController!(modelB)
    tintA('#3b82f6')
    tintB('#e5484d')

    const meshA = modelA.children[0] as import('three').Mesh<import('three').BoxGeometry, import('three').MeshStandardMaterial>
    const meshB = modelB.children[0] as import('three').Mesh<import('three').BoxGeometry, import('three').MeshStandardMaterial>
    // Blue silhouette vs red silhouette must diverge strongly and leave sharedMat untouched
    expect(meshA.material.color.b).toBeGreaterThan(meshA.material.color.r)
    expect(meshB.material.color.r).toBeGreaterThan(meshB.material.color.b)
    expect(sharedMat.color.getHex()).toBe(0x808080)

    // Restoring null returns exact authored colors
    tintA(null)
    expect(meshA.material.color.getHex()).toBe(0x808080)

    // Forward axis yaw offset rotates +Z-authored models 180° so local +Z faces world -Z at heading 0
    expect(schema.entityForwardYawOffset!({})).toBe(0)
    expect(schema.entityForwardYawOffset!({ forwardAxis: '-Z' })).toBe(0)
    expect(schema.entityForwardYawOffset!({ forwardAxis: '+Z' })).toBeCloseTo(Math.PI, 8)
    const orient = new THREE.Group()
    orient.rotation.y = schema.entityForwardYawOffset!({ forwardAxis: '+Z' })
    orient.updateMatrixWorld(true)
    const nose = new THREE.Vector3(0, 0, 1).applyMatrix4(orient.matrixWorld)
    expect(nose.x).toBeCloseTo(0, 6)
    expect(nose.z).toBeCloseTo(-1, 6)

    // MCP integration: import_model, add_entity, move_entity, get_state
    const prevWindow = (globalThis as { window?: unknown }).window
    ;(globalThis as { window?: unknown }).window = {
      blockout: {
        importAsset: async (_folder: string, src: string) => ({
          name: src.split(/[\\/]/).pop()!.replace(/\.[^.]+$/, ''),
          relativePath: 'assets/knight.glb'
        })
      }
    }
    try {
      const doc = schema.createProject('ModelControls')
      useStore.getState().loadFromJson('/proj', schema.serializeProject(doc))

      const defaultEnt = (await runControlAction('add_entity', {
        assetId: 'person.man',
        x: 0,
        z: -3,
        label: 'DEFAULT_MAN'
      })) as { entityId: string }

      const imported = (await runControlAction('import_model', {
        sourcePath: '/tmp/knight.glb',
        x: 1,
        z: -4,
        label: 'KNIGHT',
        scale: 0.01,
        forwardAxis: '+Z'
      })) as { entityId: string }

      type EntitySummary = { id: string; scale: number; forwardAxis: string }
      type StateSummary = { scene: { entities: EntitySummary[] } }
      const st1 = (await runControlAction('get_state', {})) as StateSummary
      expect(st1.scene.entities.find(e => e.id === defaultEnt.entityId)).toMatchObject({
        scale: 1,
        forwardAxis: '-Z'
      })
      // Default projects omit forwardAxis in serialized JSON
      expect(useStore.getState().scene()?.entities.find(e => e.id === defaultEnt.entityId)).not.toHaveProperty('forwardAxis')

      expect(st1.scene.entities.find(e => e.id === imported.entityId)).toMatchObject({
        scale: 0.01,
        forwardAxis: '+Z'
      })

      // Round-trip schema validation & serialization
      const serialized = schema.serializeProject(useStore.getState().doc!)
      const parsed = schema.parseProject(serialized)
      expect(parsed.issues).toEqual([])
      expect(parsed.doc?.scenes[0]?.entities.find(e => e.id === imported.entityId)?.forwardAxis).toBe('+Z')

      // move_entity updates scale and flips forwardAxis back to '-Z' (cleaning property)
      await runControlAction('move_entity', {
        entityId: imported.entityId,
        scale: 1.25,
        forwardAxis: '-Z'
      })
      const st2 = (await runControlAction('get_state', {})) as StateSummary
      expect(st2.scene.entities.find(e => e.id === imported.entityId)).toMatchObject({
        scale: 1.25,
        forwardAxis: '-Z'
      })
      expect(useStore.getState().scene()?.entities.find(e => e.id === imported.entityId)).not.toHaveProperty('forwardAxis')

      await expect(runControlAction('move_entity', { entityId: imported.entityId, scale: 0 })).rejects.toThrow(/scale/i)
      await expect(runControlAction('move_entity', { entityId: imported.entityId, forwardAxis: '+X' })).rejects.toThrow(/forwardAxis/i)
    } finally {
      if (prevWindow === undefined) delete (globalThis as { window?: unknown }).window
      else (globalThis as { window?: unknown }).window = prevWindow
    }
  })
})

