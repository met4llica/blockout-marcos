// Modified for cross-platform Windows support in 2026; see MODIFICATIONS.md.
/**
 * Document creation, validation, and git-friendly serialization.
 * Projects are folders; this module owns the JSON shape. Serialization is
 * pretty-printed with stable key order so diffs stay reviewable.
 */

import { newId } from './ids'
import type {
  ActorMark,
  BlockingTake,
  CameraMark,
  Entity,
  GaitId,
  ProjectDoc,
  Scene,
  ScanRef,
  Shot,
  ShotCamera,
  V3
} from './types'
import { normalizeProjectRelativePath } from '../shared/portable-paths'

export const SCHEMA_VERSION = 1 as const

export function createProject(name: string): ProjectDoc {
  const doc: ProjectDoc = {
    version: SCHEMA_VERSION,
    id: newId('proj'),
    name,
    settings: { defaultProfileId: 'seedance-2.5-marcos' },
    scenes: []
  }
  doc.scenes.push(createScene(1))
  return doc
}

export function createScene(number: number): Scene {
  const take: BlockingTake = { id: newId('take'), name: 'Master', tracks: [] }
  const scene: Scene = {
    id: newId('scene'),
    name: `Scene ${number}`,
    number,
    environment: { lighting: 'day', sunAzimuth: 0.8, sunElevation: 0.9, fog: 0 },
    entities: [],
    blocking: [take],
    shots: [],
    scans: []
  }
  scene.shots.push(createShot(scene, `${number}A`))
  return scene
}

export function createShot(scene: Scene, name: string): Shot {
  return {
    id: newId('shot'),
    name,
    duration: 5,
    fps: 24,
    aspect: '9:16',
    blockingTakeId: scene.blocking[0]!.id,
    camera: {
      sensorId: 'super35',
      rig: 'sticks',
      rigIntensity: 0.5,
      seed: Math.floor(Math.random() * 1e9),
      marks: []
    }
  }
}

export function createScan(name: string, file: string, position: V3): ScanRef {
  return {
    id: newId('scan'),
    name,
    file,
    position,
    rotationY: 0,
    scale: 1,
    visible: true
  }
}

export function createEntity(assetId: string, name: string, position: V3): Entity {
  return {
    id: newId('ent'),
    assetId,
    name,
    transform: { position, rotationY: 0, scale: 1 }
  }
}

export function entityForwardYawOffset(entity: Pick<Entity, 'forwardAxis'>): number {
  return entity.forwardAxis === '+Z' ? Math.PI : 0
}

/**
 * Atomically delete one or more entities from `scene` and clean every
 * intra-scene reference: bake world poses on widowed married children, strip
 * deleted tracks and boarding `mark.attachTo` pointers, clear `card.entityId`
 * on continuity cards (unassigning orphaned identity/wardrobe cards from shots
 * and drafts), and clear camera mounts, aim-lock tracking, and
 * `modelAnimationOffsets` across all shots, drafts, and `cameraBank` entries.
 */
export function deleteEntitiesFromScene(scene: Scene, entityIds: Iterable<string>): boolean {
  const requested = new Set(entityIds)
  if (requested.size === 0) return false
  const existingIds = new Set(scene.entities.filter((e) => requested.has(e.id)).map((e) => e.id))
  if (existingIds.size === 0) return false

  const worldOf = (id: string, depth = 0): { x: number; y: number; z: number; rotY: number } => {
    const e = scene.entities.find((x) => x.id === id)
    if (!e) return { x: 0, y: 0, z: 0, rotY: 0 }
    if (e.attachedTo && e.attachedLocal && depth < 8) {
      const p = worldOf(e.attachedTo, depth + 1)
      const cos = Math.cos(p.rotY)
      const sin = Math.sin(p.rotY)
      const l = e.attachedLocal
      return {
        x: p.x + l.x * cos + l.z * sin,
        y: p.y + l.y,
        z: p.z - l.x * sin + l.z * cos,
        rotY: p.rotY + l.rotY
      }
    }
    return { ...e.transform.position, rotY: e.transform.rotationY }
  }

  const widowedPoses = new Map<string, { x: number; y: number; z: number; rotY: number }>()
  for (const entity of scene.entities) {
    if (existingIds.has(entity.id)) continue
    if (entity.attachedTo && existingIds.has(entity.attachedTo)) {
      widowedPoses.set(entity.id, worldOf(entity.id))
    }
  }

  scene.entities = scene.entities.filter((e) => !existingIds.has(e.id))
  for (const entity of scene.entities) {
    const baked = widowedPoses.get(entity.id)
    if (baked) {
      entity.transform.position = { x: baked.x, y: baked.y, z: baked.z }
      entity.transform.rotationY = baked.rotY
      delete entity.attachedTo
      delete entity.attachedLocal
    }
  }

  for (const take of scene.blocking) {
    take.tracks = take.tracks.filter((t) => !existingIds.has(t.entityId))
    for (const track of take.tracks) {
      for (const mark of track.marks) {
        if (mark.attachTo && existingIds.has(mark.attachTo)) {
          delete mark.attachTo
        }
      }
    }
  }

  const orphanedSubjectCardIds = new Set<string>()
  for (const card of scene.continuity ?? []) {
    if (card.entityId && existingIds.has(card.entityId)) {
      delete card.entityId
      if (card.role === 'identity' || card.role === 'wardrobe') {
        orphanedSubjectCardIds.add(card.id)
      }
    }
  }

  const cleanCamera = (cam: ShotCamera): void => {
    if (cam.mountEntityId && existingIds.has(cam.mountEntityId)) {
      delete cam.mountEntityId
    }
    if (cam.trackEntityId && existingIds.has(cam.trackEntityId)) {
      delete cam.trackEntityId
      delete cam.trackHeight
    }
  }

  for (const shot of [...scene.shots, ...(scene.drafts ?? [])]) {
    cleanCamera(shot.camera)
    for (const banked of shot.cameraBank ?? []) {
      cleanCamera(banked.camera)
    }
    if (shot.modelAnimationOffsets) {
      for (const id of existingIds) {
        delete shot.modelAnimationOffsets[id]
      }
      if (Object.keys(shot.modelAnimationOffsets).length === 0) {
        delete shot.modelAnimationOffsets
      }
    }
    if (orphanedSubjectCardIds.size > 0 && shot.continuityIds) {
      shot.continuityIds = shot.continuityIds.filter((id) => !orphanedSubjectCardIds.has(id))
    }
  }

  return true
}

export function deleteEntityFromScene(scene: Scene, entityId: string): boolean {
  return deleteEntitiesFromScene(scene, [entityId])
}

export function createActorMark(position: V3, time: number, gait: GaitId = 'walk'): ActorMark {
  return { id: newId('mark'), time, hold: 0, easeIn: 0.25, easeOut: 0.25, position, gait }
}

export function createCameraMark(
  position: V3,
  time: number,
  pan: number,
  tilt: number,
  focalLength: number
): CameraMark {
  return {
    id: newId('cmark'),
    time,
    hold: 0,
    easeIn: 0.3,
    easeOut: 0.3,
    position,
    pan,
    tilt,
    roll: 0,
    focalLength
  }
}

/* ------------------------------ validation ------------------------------ */

export interface ValidationIssue {
  path: string
  message: string
}

export function validateProject(doc: unknown): ValidationIssue[] {
  const issues: ValidationIssue[] = []
  const err = (path: string, message: string) => issues.push({ path, message })
  if (typeof doc !== 'object' || doc === null) {
    err('$', 'project is not an object')
    return issues
  }
  const p = doc as Record<string, unknown>
  if (p.version !== 1) err('version', `unsupported schema version ${String(p.version)}`)
  if (typeof p.name !== 'string') err('name', 'missing project name')
  if (!Array.isArray(p.scenes)) {
    err('scenes', 'missing scenes array')
    return issues
  }
  p.scenes.forEach((s: unknown, i: number) => {
    if (typeof s !== 'object' || s === null) return err(`scenes[${i}]`, 'scene is not an object')
    const scene = s as Record<string, unknown>
    if (typeof scene.id !== 'string') err(`scenes[${i}].id`, 'missing id')
    if (!Array.isArray(scene.entities)) err(`scenes[${i}].entities`, 'missing entities')
    else {
      ;(scene.entities as unknown[]).forEach((entity: unknown, j: number) => {
        if (typeof entity !== 'object' || entity === null) return
        const sourceFile = (entity as Record<string, unknown>).sourceFile
        if (sourceFile !== undefined &&
          (typeof sourceFile !== 'string' || normalizeProjectRelativePath(sourceFile) === null)) {
          err(`scenes[${i}].entities[${j}].sourceFile`, 'must be a relative path inside the project')
        }
        const { animationClip, animationOffset, animationSpeed } = entity as Record<string, unknown>
        const entityPath = `scenes[${i}].entities[${j}]`
        if (animationClip !== undefined && typeof animationClip !== 'string') {
          err(`${entityPath}.animationClip`, 'must be a string')
        }
        if (animationOffset !== undefined && !Number.isFinite(animationOffset)) {
          err(`${entityPath}.animationOffset`, 'must be a finite number')
        }
        if (animationSpeed !== undefined &&
          (typeof animationSpeed !== 'number' || !Number.isFinite(animationSpeed) || animationSpeed < 0)) {
          err(`${entityPath}.animationSpeed`, 'must be a finite nonnegative number')
        }
        const { footLock } = entity as Record<string, unknown>
        if (footLock !== undefined && typeof footLock !== 'boolean') {
          err(`${entityPath}.footLock`, 'must be a boolean')
        }
        const { acting, propsInHand, excludeFromExport, forwardAxis } = entity as Record<string, unknown>
        if (acting !== undefined && typeof acting !== 'string') {
          err(`${entityPath}.acting`, 'must be a string')
        }
        if (propsInHand !== undefined && typeof propsInHand !== 'string') {
          err(`${entityPath}.propsInHand`, 'must be a string')
        }
        if (excludeFromExport !== undefined && typeof excludeFromExport !== 'boolean') {
          err(`${entityPath}.excludeFromExport`, 'must be a boolean')
        }
        if (forwardAxis !== undefined && forwardAxis !== '-Z' && forwardAxis !== '+Z') {
          err(`${entityPath}.forwardAxis`, 'must be "-Z" or "+Z"')
        }
      })
    }
    if (!Array.isArray(scene.blocking) || (scene.blocking as unknown[]).length === 0)
      err(`scenes[${i}].blocking`, 'scene needs at least one blocking take')
    if (Array.isArray(scene.blocking)) {
      scene.blocking.forEach((take, j) => {
        if (!take || !Array.isArray(take.tracks)) return
        take.tracks.forEach((track: { modelRootMotion?: unknown }, k: number) => {
          if (track && track.modelRootMotion !== undefined &&
            track.modelRootMotion !== 'clip' && track.modelRootMotion !== 'blocking') {
            err(`scenes[${i}].blocking[${j}].tracks[${k}].modelRootMotion`, 'must be clip or blocking')
          }
        })
      })
    }
    if (!Array.isArray(scene.shots)) err(`scenes[${i}].shots`, 'missing shots')
    else {
      const takeIds = new Set(
        (Array.isArray(scene.blocking) ? (scene.blocking as { id?: unknown }[]) : [])
          .map((b) => b.id)
          .filter((x): x is string => typeof x === 'string')
      )
      ;(scene.shots as unknown[]).forEach((sh: unknown, j: number) => {
        if (typeof sh !== 'object' || sh === null) return err(`scenes[${i}].shots[${j}]`, 'not an object')
        const shot = sh as Record<string, unknown>
        if (typeof shot.duration !== 'number' || shot.duration <= 0)
          err(`scenes[${i}].shots[${j}].duration`, 'duration must be > 0')
        if (typeof shot.blockingTakeId !== 'string' || !takeIds.has(shot.blockingTakeId))
          err(`scenes[${i}].shots[${j}].blockingTakeId`, 'references a missing blocking take')
        const camera = shot.camera as Record<string, unknown> | undefined
        if (!camera || !Array.isArray(camera.marks)) err(`scenes[${i}].shots[${j}].camera`, 'missing camera')
        const reference = shot.referenceVideo as Record<string, unknown> | undefined
        if (reference &&
          (typeof reference.path !== 'string' || normalizeProjectRelativePath(reference.path) === null)) {
          err(`scenes[${i}].shots[${j}].referenceVideo.path`, 'must be a relative path inside the project')
        }
        const offsets = shot.modelAnimationOffsets
        if (offsets !== undefined && (
          typeof offsets !== 'object' || offsets === null || Array.isArray(offsets) ||
          !Object.values(offsets).every((v) => typeof v === 'number' && Number.isFinite(v))
        )) {
          err(`scenes[${i}].shots[${j}].modelAnimationOffsets`, 'must map entity ids to finite numbers')
        }
        if (shot.vfxCues !== undefined) {
          if (!Array.isArray(shot.vfxCues)) {
            err(`scenes[${i}].shots[${j}].vfxCues`, 'must be an array')
          } else {
            ;(shot.vfxCues as unknown[]).forEach((cue, k) => {
              if (!cue || typeof cue !== 'object') {
                err(`scenes[${i}].shots[${j}].vfxCues[${k}]`, 'must be an object')
                return
              }
              const c = cue as Record<string, unknown>
              if (!['flash', 'smoke', 'cameraJolt'].includes(String(c.kind))) {
                err(`scenes[${i}].shots[${j}].vfxCues[${k}].kind`, 'must be flash, smoke or cameraJolt')
              }
              if (typeof c.time !== 'number' || !Number.isFinite(c.time) || c.time < 0) {
                err(`scenes[${i}].shots[${j}].vfxCues[${k}].time`, 'must be a nonnegative number')
              }
              if (typeof c.duration !== 'number' || !Number.isFinite(c.duration) || c.duration <= 0) {
                err(`scenes[${i}].shots[${j}].vfxCues[${k}].duration`, 'must be > 0')
              }
            })
          }
        }
      })
    }
    if (Array.isArray(scene.drafts)) {
      ;(scene.drafts as unknown[]).forEach((draft: unknown, j: number) => {
        if (typeof draft !== 'object' || draft === null) return
        const reference = (draft as Record<string, unknown>).referenceVideo as
          | Record<string, unknown>
          | undefined
        if (reference &&
          (typeof reference.path !== 'string' || normalizeProjectRelativePath(reference.path) === null)) {
          err(`scenes[${i}].drafts[${j}].referenceVideo.path`, 'must be a relative path inside the project')
        }
      })
    }
  })
  return issues
}

function requirePortableProjectPath(value: string, location: string): string {
  const normalized = normalizeProjectRelativePath(value)
  if (!normalized) throw new Error(`${location}: must be a relative path inside the project`)
  return normalized
}

function normalizeProjectPaths(doc: ProjectDoc): ProjectDoc {
  for (const [sceneIndex, scene] of doc.scenes.entries()) {
    for (const [entityIndex, entity] of scene.entities.entries()) {
      if (entity.sourceFile !== undefined) {
        entity.sourceFile = requirePortableProjectPath(
          entity.sourceFile,
          `scenes[${sceneIndex}].entities[${entityIndex}].sourceFile`
        )
      }
    }
    for (const card of scene.continuity ?? []) card.images = card.images.map(path => requirePortableProjectPath(path, 'continuity.images'))
    for (const [shotIndex, shot] of [...scene.shots, ...(scene.drafts ?? [])].entries()) {
      for (const variant of shot.variants ?? []) variant.path = requirePortableProjectPath(variant.path, 'variants.path')
      if (shot.referenceVideo) {
        shot.referenceVideo.path = requirePortableProjectPath(
          shot.referenceVideo.path,
          `scenes[${sceneIndex}].shotsOrDrafts[${shotIndex}].referenceVideo.path`
        )
      }
    }
  }
  return doc
}

/* ---------------------------- serialization ----------------------------- */

/** Recursively sort object keys so serialization is byte-stable. */
function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stable)
  if (typeof value === 'object' && value !== null) {
    const out: Record<string, unknown> = {}
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const v = (value as Record<string, unknown>)[key]
      if (v !== undefined) out[key] = stable(v)
    }
    return out
  }
  return value
}

export function serializeProject(doc: ProjectDoc): string {
  const copy = JSON.parse(JSON.stringify(doc)) as ProjectDoc
  return JSON.stringify(stable(normalizeProjectPaths(copy)), null, 2) + '\n'
}

/**
 * Forward-migrate a validated document in place. Additive fields introduced
 * after v1 (like scene.scans) are normalized here so the rest of the app can
 * rely on their shape without version-gating. Never throws — an unrecognized
 * value is replaced with its safe default rather than rejected.
 */
function migrateProject(doc: ProjectDoc): ProjectDoc {
  for (const scene of doc.scenes) {
    const raw = (scene as { scans?: unknown }).scans
    if (!Array.isArray(raw)) {
      scene.scans = []
      continue
    }
    // Keep only well-formed scan refs; fill missing transform fields.
    scene.scans = raw
      .filter((s): s is Record<string, unknown> => typeof s === 'object' && s !== null)
      .map((s): ScanRef => {
        const pos = (s.position ?? {}) as Partial<V3>
        // Normalize to a portable project-relative path (Windows docs may
        // carry backslashes); a scan that can't normalize is dropped below.
        const file = typeof s.file === 'string' ? (normalizeProjectRelativePath(s.file) ?? '') : ''
        return {
          id: typeof s.id === 'string' ? s.id : newId('scan'),
          name: typeof s.name === 'string' ? s.name : 'Scan',
          file,
          position: {
            x: typeof pos.x === 'number' ? pos.x : 0,
            y: typeof pos.y === 'number' ? pos.y : 0,
            z: typeof pos.z === 'number' ? pos.z : 0
          },
          rotationY: typeof s.rotationY === 'number' ? s.rotationY : 0,
          ...(s.flipped === true ? { flipped: true } : {}),
          scale: typeof s.scale === 'number' && s.scale > 0 ? s.scale : 1,
          visible: s.visible !== false,
          ...(s.holdout === true ? { holdout: true } : {})
        }
      })
      .filter((s) => s.file !== '')
  }
  return doc
}

export function parseProject(json: string): { doc: ProjectDoc | null; issues: ValidationIssue[] } {
  let raw: unknown
  try {
    raw = JSON.parse(json)
  } catch (e) {
    return { doc: null, issues: [{ path: '$', message: `invalid JSON: ${(e as Error).message}` }] }
  }
  const issues = validateProject(raw)
  if (issues.length > 0) return { doc: null, issues }
  // Order matters only by convention: migrate fills additive fields (scans),
  // then path normalization enforces portable project-relative paths.
  return { doc: normalizeProjectPaths(migrateProject(raw as ProjectDoc)), issues: [] }
}
