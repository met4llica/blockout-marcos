import { assetSpec, entityHeight } from './assets'
import { ASPECT_RATIOS, PORTRAIT_FULL_HEIGHT } from './camera'
import type { Entity, Scene, Shot, ShotState } from './types'

export function promptSubjects(scene: Scene, shot: Shot): Entity[] {
  const tracks = scene.blocking.find(b => b.id === shot.blockingTakeId)?.tracks ?? []
  const assigned = new Set(scene.continuity?.filter(c => shot.continuityIds?.includes(c.id)).map(c => c.entityId))
  return scene.entities.filter(e => {
    const category = assetSpec(e.assetId).category
    return category !== 'environment' && (category === 'people' || e.label || assigned.has(e.id) || tracks.some(t => t.entityId === e.id))
  })
}

export function subjectLabel(scene: Scene, entity: Entity): string {
  const label = entity.label?.text || entity.name
  const peers = scene.entities.filter(e => (e.label?.text || e.name) === label)
  return peers.length > 1 ? `${label} #${peers.indexOf(entity) + 1}` : label
}

const GAIT_POSES: Partial<Record<ShotState['entities'][number]['gait'], string>> = {
  sit: 'sitting', lie: 'lying down', crouch: 'crouched', gesture: 'gesturing', fall: 'falling'
}

const TRAVEL_POSES = { walk: 'walking', jog: 'jogging', run: 'running' } as const
export function screenDescription(scene: Scene, shot: Shot, state: ShotState): string {
  const cam = state.camera, cp = Math.cos(cam.pan), sp = Math.sin(cam.pan), ct = Math.cos(cam.tilt), st = Math.sin(cam.tilt)
  const subjects = promptSubjects(scene, shot)
  if (!subjects.length) return `Wide establishing view with a ${cam.focalLength.toFixed(0)}mm lens; empty set.`
  return subjects.map(entity => {
    const e = state.entities.find(s => s.entityId === entity.id)!
    const h = entityHeight(entity.assetId, entity.transform.scale, entity.params)
    const dx = e.position.x-cam.position.x, dz = e.position.z-cam.position.z, dy = e.position.y+h*0.8-cam.position.y
    const forward = -sp*dx-cp*dz, depth = forward*ct+dy*st
    const x = (cp*dx-sp*dz)/Math.max(0.01,depth)/Math.tan(cam.vfov/2)/ASPECT_RATIOS[shot.aspect]
    const y = (dy*ct-forward*st)/Math.max(0.01,depth)/Math.tan(cam.vfov/2)
    const scale = Math.tan(cam.vfov / 2)
    const visible = 2 * Math.max(0.01, depth) * scale / h
    const inVerticalFrame = (height: number): boolean => {
      const deltaY = e.position.y + height - cam.position.y
      const z = forward * ct + deltaY * st
      return z > 0 && Math.abs(deltaY * ct - forward * st) < z * scale * 0.98
    }
    const full = visible > 1.05 && inVerticalFrame(0) && inVerticalFrame(h * (shot.aspect === '9:16' ? PORTRAIT_FULL_HEIGHT : 1))
    const size = visible>1.5?'wide':full?'full':visible>0.48?'medium':visible>0.32?'medium close-up':visible>0.17?'close-up':'extreme close-up'
    const angle = cam.position.y-e.position.y<0.3?'ground-level':cam.tilt>0.18?'low-angle':cam.tilt< -0.18?'high-angle':'eye-level'
    const facing = facingDescription(cam, e)
    const placement = depth <= 0 ? 'outside the frame behind the camera'
      : Math.abs(x) > 1 || Math.abs(y) > 1 ? 'partially outside the frame'
        : `at the ${x < -0.33 ? 'left third' : x > 0.33 ? 'right third' : 'center'}${y < -0.33 ? ', lower third' : y > 0.33 ? ', upper third' : ''}`
    const gait = e.gait === 'walk' || e.gait === 'jog' || e.gait === 'run'
      ? e.speed > 0.01 && TRAVEL_POSES[e.gait]
      : GAIT_POSES[e.gait]
    const pose = Object.values(e.joints ?? {}).some(value => Math.abs(value) > 0.01) ? 'in the reference pose' : gait
    return `${size.charAt(0).toUpperCase()+size.slice(1)} ${angle} view with a ${cam.focalLength.toFixed(0)}mm lens. ${subjectLabel(scene, entity)} is ${[pose, facing, placement].filter(Boolean).join(', ')}.`
  }).join(' ')
}
/** Subject orientation relative to the lens, in words a video model can follow. */
export function facingDescription(cam: ShotState['camera'], e: ShotState['entities'][number]): string {
  const raw = Math.atan2(cam.position.x-e.position.x,cam.position.z-e.position.z)-e.heading-Math.PI
  const deg = Math.abs(Math.atan2(Math.sin(raw),Math.cos(raw)))*180/Math.PI
  // Subject forward is (-sin h, -cos h); camera right is (cos pan, -sin pan).
  const fx = -Math.sin(e.heading), fz = -Math.cos(e.heading)
  const side = Math.cos(cam.pan)*fx-Math.sin(cam.pan)*fz > 0 ? 'frame right' : 'frame left'
  if (deg < 20) return 'facing the camera'
  if (deg < 65) return `in a front three-quarter view, turned toward ${side}`
  if (deg < 115) return `in profile, facing ${side}`
  if (deg < 160) return `in a rear three-quarter view, turned toward ${side}`
  return 'seen from behind'
}
export function locationLight(scene: Scene, environment = scene.environment): string {
  const locations = scene.entities.filter(e => assetSpec(e.assetId).category === 'environment').map(e=>e.label?.text||e.name)
  const lighting = environment.lighting
  const time = lighting==='interiorWarm'?'warm practical interior lighting':lighting==='interiorCool'?'cool interior lighting':lighting==='club'?'colored nightclub lighting':/golden/i.test(lighting)?'warm late-afternoon golden-hour light':/blue/i.test(lighting)?'cool twilight':/night/i.test(lighting)?'night lighting':'natural daylight'
  return `Location: ${locations.join(', ') || 'the set in the assigned location reference'}. Lighting: ${time}${environment.fog>0?', with atmospheric haze':''}.`
}

export function shotLocationLight(scene: Scene, shot: Shot): string {
  return shot.promptSettings?.scene?.trim() || locationLight(scene, shot.environment)
}
