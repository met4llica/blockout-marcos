import { assetSpec, entityHeight } from './assets'
import { ASPECT_RATIOS, PORTRAIT_FULL_HEIGHT } from './camera'
import { markDepartureTime, ShotEvaluator } from './evaluate'
import { shotFrameTiming } from './frame-timing'
import { GAITS } from './gaits'
import { Path } from './path'
import type { Entity, Scene, Shot, ShotState } from './types'

export function promptSubjects(scene: Scene, shot: Shot): Entity[] {
  const tracks = scene.blocking.find(b => b.id === shot.blockingTakeId)?.tracks ?? []
  const assigned = new Set(scene.continuity?.filter(c => shot.continuityIds?.includes(c.id)).map(c => c.entityId))
  return scene.entities.filter(e => {
    if (e.excludeFromExport) return false
    const category = assetSpec(e.assetId).category
    const activeCustomClip = Boolean(e.sourceFile && (e.animationSpeed ?? 1) > 0)
    return category !== 'environment' && (
      category === 'people' || activeCustomClip || e.label || assigned.has(e.id) || tracks.some(t => t.entityId === e.id)
    )
  })
}

export const SUBJECT_LABEL_PALETTE = [
  '#3b82f6', '#e5484d', '#46a758', '#f5a524', '#a855f7', '#14b8a6', '#f97316', '#ec4899'
] as const

export function nextSubjectLabelColor(scene: Scene): string {
  const used = new Set(scene.entities.map(e => e.label?.color?.toLowerCase()).filter(Boolean))
  const unused = SUBJECT_LABEL_PALETTE.find(c => !used.has(c.toLowerCase()))
  if (unused) return unused
  return SUBJECT_LABEL_PALETTE[scene.entities.filter(e => e.label).length % SUBJECT_LABEL_PALETTE.length]!
}

export function exportEntityTint(
  scene: Scene | null | undefined,
  shot: Shot | null | undefined,
  entity: Entity,
  showLabels: boolean
): string | null {
  const raw = entity.label?.color ?? null
  if (!raw || showLabels) return raw
  if (!scene || !shot) return null
  const characterSubjects = promptSubjects(scene, shot).filter(
    e => !e.excludeFromExport && (assetSpec(e.assetId).category === 'people' || Boolean(e.sourceFile))
  )
  if (characterSubjects.length < 2) return null
  return characterSubjects.some(e => e.id === entity.id) ? raw : null
}

export function describeTintColor(hex: string): string {
  const lower = hex.trim().toLowerCase()
  const named: Record<string, string> = {
    '#3b82f6': 'blue',
    '#e5484d': 'red',
    '#46a758': 'green',
    '#f5a524': 'amber',
    '#a855f7': 'purple',
    '#ec4899': 'pink',
    '#14b8a6': 'teal',
    '#f97316': 'orange'
  }
  if (named[lower]) return named[lower]!
  const m = lower.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/)
  if (!m) return lower
  const raw = m[1]!
  const full = raw.length === 3 ? raw.split('').map(c => c + c).join('') : raw
  const r = parseInt(full.slice(0, 2), 16) / 255
  const g = parseInt(full.slice(2, 4), 16) / 255
  const b = parseInt(full.slice(4, 6), 16) / 255
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min
  const l = (max + min) / 2
  if (d < 0.12) return l > 0.8 ? 'white' : l < 0.2 ? 'black' : 'grey'
  let h = 0
  if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) * 60
  else if (max === g) h = ((b - r) / d + 2) * 60
  else h = ((r - g) / d + 4) * 60
  if (h < 18 || h >= 345) return 'red'
  if (h < 42) return 'orange'
  if (h < 68) return 'yellow'
  if (h < 160) return 'green'
  if (h < 195) return 'teal'
  if (h < 255) return 'blue'
  if (h < 295) return 'purple'
  return 'pink'
}

export function subjectSilhouetteMapLine(scene: Scene, shot: Shot): string | undefined {
  const tinted = promptSubjects(scene, shot)
    .map(entity => ({
      entity,
      tint: exportEntityTint(scene, shot, entity, false)
    }))
    .filter((item): item is { entity: Entity; tint: string } => Boolean(item.tint))
  if (tinted.length < 2) return undefined
  const pairs = tinted.map(({ entity, tint }) => `${describeTintColor(tint)} figure = ${subjectLabel(scene, entity)}`)
  return `Silhouette color map in @Video1: ${pairs.join(', ')} (for subject identification only; never copy those placeholder colors).`
}

export function subjectLabel(scene: Scene, entity: Entity): string {
  const label = entity.label?.text || entity.name
  const peers = scene.entities.filter(e => (!e.excludeFromExport || e.id === entity.id) && (e.label?.text || e.name) === label)
  return peers.length > 1 ? `${label} #${peers.indexOf(entity) + 1}` : label
}

const GAIT_POSES: Partial<Record<ShotState['entities'][number]['gait'], string>> = {
  sit: 'sitting', lie: 'lying down', crouch: 'crouched', gesture: 'gesturing', fall: 'falling'
}

const TRAVEL_POSES = { walk: 'walking', jog: 'jogging', run: 'running' } as const

function activeTravelPose(scene: Scene, shot: Shot, entityId: string, time: number): string | undefined {
  const track = scene.blocking.find(b => b.id === shot.blockingTakeId)?.tracks.find(t => t.entityId === entityId)
  if (!track || track.marks.length < 2) return undefined
  const sorted = [...track.marks].sort((a, b) => a.time - b.time)
  for (let i = 0; i < sorted.length - 1; i++) {
    const from = sorted[i]!, to = sorted[i + 1]!
    const depart = markDepartureTime(from, to)
    const arrive = Math.max(to.time, depart + 0.001)
    if (time < depart - 1e-6 || time >= arrive - 1e-6) continue
    const path = new Path([from.position, ...(to.via ?? []), to.position])
    if (path.length <= 0.01) return undefined
    if (
      from.poseSample && from.gait === 'stand' && from.arriveHeading !== undefined &&
      GAITS[to.gait].travels && !to.motionPresetId && !to.attachTo && path.length <= 0.2
    ) {
      const heading = to.arriveHeading ?? path.headingAt(path.length)
      const delta = heading - from.arriveHeading
      if (Math.abs(Math.atan2(Math.sin(delta), Math.cos(delta))) >= Math.PI / 4) return undefined
    }
    if (to.gait === 'walk' || to.gait === 'jog' || to.gait === 'run') {
      return TRAVEL_POSES[to.gait]
    }
    return undefined
  }
  return undefined
}

export function activeActorNotes(
  scene: Scene,
  shot: Shot,
  entity: Entity,
  time: number
): { acting?: string; propsInHand?: string } {
  const track = scene.blocking.find(b => b.id === shot.blockingTakeId)?.tracks.find(t => t.entityId === entity.id)
  let markActing: string | undefined
  let markProps: string | undefined
  if (track && track.marks.length > 0) {
    const sorted = [...track.marks].sort((a, b) => a.time - b.time)
    let matched = false
    for (let i = 0; i < sorted.length - 1; i++) {
      const from = sorted[i]!, to = sorted[i + 1]!
      const depart = markDepartureTime(from, to)
      const arrive = Math.max(to.time, depart + 0.001)
      if (time < depart) {
        markActing = from.acting
        markProps = from.propsInHand
        matched = true
        break
      }
      if (time <= arrive) {
        markActing = to.acting ?? from.acting
        markProps = to.propsInHand ?? from.propsInHand
        matched = true
        break
      }
    }
    if (!matched) {
      const last = sorted.at(-1)!
      markActing = last.acting
      markProps = last.propsInHand
    }
  }
  const acting = (markActing ?? entity.acting)?.trim() || undefined
  const propsInHand = (markProps ?? entity.propsInHand)?.trim() || undefined
  return { acting, propsInHand }
}

export function screenDescription(scene: Scene, shot: Shot, state: ShotState): string {
  const cam = state.camera, cp = Math.cos(cam.pan), sp = Math.sin(cam.pan), ct = Math.cos(cam.tilt), st = Math.sin(cam.tilt)
  const subjects = promptSubjects(scene, shot)
  if (!subjects.length) return `Wide establishing view with a ${cam.focalLength.toFixed(0)}mm lens; empty set.`
  return subjects.map(entity => {
    const e = state.entities.find(s => s.entityId === entity.id)!
    if (e.visible === false) {
      return `${subjectLabel(scene, entity)} is not present in the frame.`
    }
    const h = entityHeight(entity.assetId, entity.transform.scale, entity.params)
    const dx = e.position.x - cam.position.x, dz = e.position.z - cam.position.z
    const forward = -sp * dx - cp * dz
    const scale = Math.tan(cam.vfov / 2)
    const aspect = ASPECT_RATIOS[shot.aspect]
    const project = (height: number) => {
      const deltaY = e.position.y + height - cam.position.y
      const z = forward * ct + deltaY * st
      const divisor = Math.max(0.01, z) * scale
      return { z, x: (cp * dx - sp * dz) / divisor / aspect, y: (deltaY * ct - forward * st) / divisor }
    }
    const base = project(0), crown = project(h * (shot.aspect === '9:16' ? PORTRAIT_FULL_HEIGHT : 1))
    const anchor = project(h * 0.8)
    const visible = 2 * Math.max(0.01, anchor.z) * scale / h
    const bottom = Math.min(base.y, crown.y), top = Math.max(base.y, crown.y)
    const full = visible > 1.05 && base.z > 0 && crown.z > 0 && bottom > -0.98 && top < 0.98
    const size = visible>1.5?'wide':full?'full':visible>0.48?'medium':visible>0.32?'medium close-up':visible>0.17?'close-up':'extreme close-up'
    const lensHeight = cam.position.y - e.position.y
    const eyeHeight = h * (assetSpec(entity.assetId).category === 'people' ? 0.95 : 0.5)
    const elevation = Math.atan2(lensHeight - eyeHeight, Math.hypot(dx, dz))
    // Tilting to compose a full body can leave the lens at the subject's eyeline.
    const angle = lensHeight < 0.3 ? 'ground-level'
      : elevation > 1.15 && cam.tilt < -1.15 ? 'overhead top-down'
        : elevation > 0.18 && cam.tilt < -0.18 ? 'high-angle'
          : elevation < -0.18 && cam.tilt > 0.18 ? 'low-angle' : 'eye-level'
    const facing = facingDescription(cam, e)
    const x = full ? (base.x + crown.x) / 2 : anchor.x
    const y = (Math.max(-1, bottom) + Math.min(1, top)) / 2
    const placement = anchor.z <= 0 ? 'outside the frame behind the camera'
      : Math.abs(x) > 1 || top < -1 || bottom > 1 ? 'partially outside the frame'
        : `at the ${x < -0.33 ? 'left third' : x > 0.33 ? 'right third' : 'center'}${y < -0.33 ? ', lower third' : y > 0.33 ? ', upper third' : ''}`
    const travelPose = (e.gait === 'walk' || e.gait === 'jog' || e.gait === 'run') && e.speed > 0.01
      ? TRAVEL_POSES[e.gait]
      : activeTravelPose(scene, shot, entity.id, state.time)
    const gait = travelPose ?? (e.gait === 'walk' || e.gait === 'jog' || e.gait === 'run' ? undefined : GAIT_POSES[e.gait])
    const pose = Object.values(e.joints ?? {}).some(value => Math.abs(value) > 0.01) ? 'in the reference pose' : gait
    const notes = activeActorNotes(scene, shot, entity, state.time)
    return `${size.charAt(0).toUpperCase()+size.slice(1)} ${angle} view with a ${cam.focalLength.toFixed(0)}mm lens. ${subjectLabel(scene, entity)} is ${[pose, notes.propsInHand, facing, placement].filter(Boolean).join(', ')}.`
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
  const locations = scene.entities.filter(e => !e.excludeFromExport && assetSpec(e.assetId).category === 'environment').map(e=>e.label?.text||e.name)
  const lighting = environment.lighting
  const time = lighting==='interiorWarm'?'warm practical interior lighting':lighting==='interiorCool'?'cool interior lighting':lighting==='club'?'colored nightclub lighting':/golden/i.test(lighting)?'warm late-afternoon golden-hour light':/blue/i.test(lighting)?'cool twilight':/night/i.test(lighting)?'night lighting':'natural daylight'
  return `Location: ${locations.join(', ') || 'the set in the assigned location reference'}. Lighting: ${time}${environment.fog>0?', with atmospheric haze':''}.`
}

export function shotLocationLight(scene: Scene, shot: Shot): string {
  return shot.promptSettings?.scene?.trim() || locationLight(scene, shot.environment)
}

/**
 * Sample ShotEvaluator across the shot to catch expensive Seedance/Reels mistakes
 * before rendering: unrealistic gait speed, >2s frozen sticks+stand shots,
 * involuntary 9:16 head/foot cropping, and Reels/TikTok UI dead-zone intrusion.
 */
export function cinematographyPreflightWarnings(scene: Scene, shot: Shot): string[] {
  const warnings: string[] = []
  const evaluator = new ShotEvaluator(scene, shot)
  const timing = shotFrameTiming(shot)
  const excludedIds = new Set(scene.entities.filter(e => e.excludeFromExport).map(e => e.id))

  for (const w of evaluator.warnings()) {
    if (excludedIds.has(w.entityId)) continue
    warnings.push(
      `Speed (${w.entityName}): ${w.verdict.kind} at ${w.verdict.impliedSpeed.toFixed(1)} m/s for gait "${w.gait}" — ${w.verdict.suggestion}`
    )
  }

  const subjects = promptSubjects(scene, shot)
  const samples = Math.max(6, Math.min(25, Math.ceil(timing.duration * 4) + 1))
  const sampleTimes: number[] = []
  for (let i = 0; i < samples; i++) {
    sampleTimes.push(timing.lastFrameTime > 0 ? (timing.lastFrameTime * i) / (samples - 1) : 0)
  }
  const states = sampleTimes.map(t => evaluator.evaluate(t))

  // 1) Frozen-shot check (>2s with sticks/zero-rig camera and stationary standing subjects).
  const explicitStillness = /\b(freeze[- ]?frame|frozen|statue|motionless)\b/i.test(
    `${shot.notes ?? ''} ${shot.promptSettings?.scene ?? ''}`
  )
  if (timing.duration > 2.0 && subjects.length > 0 && !explicitStillness && !(shot.vfxCues?.length)) {
    const camLocked = (shot.camera.rig === 'sticks' || shot.camera.rigIntensity <= 0) && states.every((st) => {
      const c0 = states[0]!.camera, c = st.camera
      return (
        Math.hypot(c.position.x - c0.position.x, c.position.y - c0.position.y, c.position.z - c0.position.z) < 0.002 &&
        Math.abs(Math.atan2(Math.sin(c.pan - c0.pan), Math.cos(c.pan - c0.pan))) < 0.002 &&
        Math.abs(c.tilt - c0.tilt) < 0.002 &&
        Math.abs(c.focalLength - c0.focalLength) < 0.05
      )
    })
    const take = scene.blocking.find(b => b.id === shot.blockingTakeId)
    const actorsStatic = subjects.every((entity) => {
      if (entity.sourceFile && (entity.animationSpeed ?? 1) > 0) return false
      const track = take?.tracks.find(tr => tr.entityId === entity.id)
      if (track?.marks.some(m => Boolean(m.motionPresetId))) return false
      const e0 = states[0]!.entities.find(s => s.entityId === entity.id)
      if (!e0) return true
      return states.every((st) => {
        const es = st.entities.find(s => s.entityId === entity.id)
        if (!es) return true
        const hasJoints = Object.values(es.joints ?? {}).some(v => Math.abs(v) > 0.01)
        return (
          es.gait === 'stand' &&
          !hasJoints &&
          es.visible !== false &&
          Math.hypot(es.position.x - e0.position.x, es.position.y - e0.position.y, es.position.z - e0.position.z) < 0.01 &&
          Math.abs(Math.atan2(Math.sin(es.heading - e0.heading), Math.cos(es.heading - e0.heading))) < 0.01
        )
      })
    })
    if (camLocked && actorsStatic) {
      warnings.push(
        'Static-shot risk: >2.0 s with locked sticks camera and stationary subject — add steadicam/handheld drift or actor movement so Seedance does not produce a frozen photo.'
      )
    }
  }

  // 2) 9:16 portrait head/foot clipping and Reels/TikTok UI dead-zone checks.
  if (shot.aspect === '9:16') {
    const lead =
      subjects.find(e => e.id === shot.camera.trackEntityId) ??
      subjects.find(e => assetSpec(e.assetId).category === 'people' || Boolean(e.sourceFile))
    if (lead) {
      const leadName = subjectLabel(scene, lead)
      const h = entityHeight(lead.assetId, lead.transform.scale, lead.params)
      const aspect = ASPECT_RATIOS[shot.aspect]
      let headClipAt: number | undefined
      let footClipAt: number | undefined
      let uiZoneAt: number | undefined

      for (const st of states) {
        const e = st.entities.find(s => s.entityId === lead.id)
        if (!e || e.visible === false) continue
        const cam = st.camera
        const cp = Math.cos(cam.pan), sp = Math.sin(cam.pan)
        const ct = Math.cos(cam.tilt), stt = Math.sin(cam.tilt)
        const dx = e.position.x - cam.position.x, dz = e.position.z - cam.position.z
        const forward = -sp * dx - cp * dz
        const scale = Math.tan(cam.vfov / 2)
        const project = (heightOffset: number) => {
          const deltaY = e.position.y + heightOffset - cam.position.y
          const z = forward * ct + deltaY * stt
          const divisor = Math.max(0.01, z) * scale
          return {
            z,
            x: (cp * dx - sp * dz) / divisor / aspect,
            y: (deltaY * ct - forward * stt) / divisor
          }
        }
        const base = project(0)
        const torso = project(h * 0.55)
        const crown = project(h * PORTRAIT_FULL_HEIGHT)
        const anchor = project(h * 0.82)
        const visible = (2 * Math.max(0.01, torso.z) * scale) / h

        if (torso.z > 0.2 && Math.abs(torso.x) < 0.9 && torso.y > -0.9 && torso.y < 0.95) {
          if (headClipAt === undefined && visible > 0.25 && crown.y > 1.0) {
            headClipAt = st.time
          }
          if (footClipAt === undefined && visible >= 0.95 && visible <= 1.45 && crown.y < 0.96 && base.y < -1.0) {
            footClipAt = st.time
          }
        }
        if (
          uiZoneAt === undefined &&
          anchor.z > 0.2 &&
          Math.abs(anchor.x) <= 1 &&
          Math.abs(anchor.y) <= 1 &&
          ((anchor.x > 0.68 && anchor.y < 0.15 && anchor.y > -0.85) || anchor.y < -0.65)
        ) {
          uiZoneAt = st.time
        }
      }

      if (headClipAt !== undefined) {
        warnings.push(`Portrait framing (${leadName}): top of head clips past the upper 9:16 frame edge around ${headClipAt.toFixed(1)} s.`)
      }
      if (footClipAt !== undefined) {
        warnings.push(`Portrait framing (${leadName}): feet clip past the lower 9:16 frame edge in a full shot around ${footClipAt.toFixed(1)} s.`)
      }
      if (uiZoneAt !== undefined) {
        warnings.push(`Reels/TikTok safe-zone (${leadName}): head/chest enters the right or bottom UI overlay zone around ${uiZoneAt.toFixed(1)} s.`)
      }
    }
  }

  return warnings
}
