// Modified for cross-platform Windows support in 2026; see MODIFICATIONS.md.
/**
 * Renderer side of the agent control server (see src/main/control.ts and
 * mcp/blockout-mcp.mjs). External agents — Claude Code, Codex, Hermes, any
 * MCP client — drive the app through a whitelist of actions executed here
 * against the same store/scene paths the UI uses, so everything an agent
 * does is undoable, autosaved, and visible live.
 */

import { currentProjectJson, useStore } from '../store'
import { ASSET_CATALOG, assetSpec } from '@engine/assets'
import { SENSORS } from '@engine/camera'
import { nextSubjectLabelColor } from '@engine/cinematography'
import { createActorMark, createCameraMark, createProject, deleteEntityFromScene, serializeProject } from '@engine/schema'
import { newId } from '@engine/ids'
import { getProfile } from '@engine/profiles'
import { renderStillPngForTest, screenshotDims, type ExportResolution } from '../export/exporter'
import { ShotEvaluator } from '@engine/evaluate'
import { GAITS } from '@engine/gaits'
import { CONTINUITY_ROLES, emptyReel } from '@engine/reel'
import { RIGS } from '@engine/rigs'
import { defaultVfxDuration } from '@engine/vfx'
import { getSceneManager } from '../export/scene-access'
import { getModelImportReport, importModel, type ModelAnimationSettings } from '../model-import'
import type { ActorMark, AspectId, CameraMark, ContinuityCard, ContinuityRole, ForwardAxis, GaitId, LightingPresetId, MarkBase, ReelLayer, RigId, Scene, SensorId, Shot, TimedReelText, VfxCue, VfxCueKind } from '@engine/types'
import type { ChoreoKind, FormationId, RoutineSpec } from '@engine/choreography'
import type { FramingKind } from '../bus'
import { cancelExportJob, exportBusy, exportStatus, listExportJobs, startExportJob } from './export-jobs'

type Params = Record<string, unknown>
type ControlResult = { ok: boolean; data?: unknown; error?: string }

const str = (p: Params, k: string): string | undefined =>
  typeof p[k] === 'string' ? (p[k] as string) : undefined
const flt = (p: Params, k: string): number | undefined =>
  typeof p[k] === 'number' && isFinite(p[k] as number) ? (p[k] as number) : undefined
const bool = (p: Params, k: string): boolean | undefined =>
  typeof p[k] === 'boolean' ? (p[k] as boolean) : undefined
const strList = (p: Params, k: string): string[] =>
  Array.isArray(p[k]) ? (p[k] as unknown[]).filter((v): v is string => typeof v === 'string') : []

const toRad = (deg: number): number => (deg * Math.PI) / 180
const toDeg = (rad: number): number => Math.round((rad * 180) / Math.PI)

function requireManager(): NonNullable<ReturnType<typeof getSceneManager>> {
  const m = getSceneManager()
  if (!m) throw new Error('Viewport not ready yet — try again in a moment.')
  return m
}

function requireDoc(): void {
  if (!useStore.getState().doc) {
    throw new Error('No project open. Call create_project or open_project.')
  }
}

function requireShot(): Shot {
  requireDoc()
  const shot = useStore.getState().shot()
  if (!shot) throw new Error('No active shot. Call list_shots and select_shot, or create a shot with new_shot.')
  return shot
}

function shotOrDraft(scene: Scene | undefined, shotId: string | null): Shot | undefined {
  return scene?.shots.find((item) => item.id === shotId) ?? scene?.drafts?.find((item) => item.id === shotId)
}

function numberParam(params: Params, key: string): number | undefined {
  const value = flt(params, key)
  if (value === undefined && params[key] !== undefined) throw new Error(`${key} must be a finite number.`)
  return value
}

function textParam(params: Params, key: string): string | undefined {
  const value = str(params, key)
  if (value === undefined && params[key] !== undefined) throw new Error(`${key} must be a string.`)
  return value
}

function boolParam(params: Params, key: string): boolean | undefined {
  const value = bool(params, key)
  if (value === undefined && params[key] !== undefined) throw new Error(`${key} must be a boolean.`)
  return value
}

function scaleParam(params: Params): number | undefined {
  const value = numberParam(params, 'scale')
  if (value !== undefined && value <= 0) throw new Error('scale must be greater than zero.')
  return value
}

function forwardAxisParam(params: Params, allowNull = false): ForwardAxis | null | undefined {
  if (allowNull && params.forwardAxis === null) return null
  const raw = textParam(params, 'forwardAxis')
  if (raw === undefined) return undefined
  const normalized = raw.trim().toUpperCase()
  if (normalized !== '-Z' && normalized !== '+Z') {
    throw new Error('forwardAxis must be "-Z" or "+Z".')
  }
  return normalized
}

function modelAnimationParams(params: Params): ModelAnimationSettings {
  const animationClip = textParam(params, 'animationClip')
  const animationOffset = numberParam(params, 'animationOffset')
  const animationSpeed = numberParam(params, 'animationSpeed')
  if (animationSpeed !== undefined && animationSpeed < 0) throw new Error('animationSpeed must be nonnegative.')
  return { animationClip, animationOffset, animationSpeed }
}

function markTime(params: Params, shot: Shot): number {
  const time = numberParam(params, 'time') ?? 0
  if (time < 0 || time > shot.duration) throw new Error(`time must be between 0 and the shot duration (${shot.duration} s).`)
  return time
}

function jointOffsets(value: unknown): Record<string, number> {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      !Object.values(value).every((offset) => typeof offset === 'number' && Number.isFinite(offset))) {
    throw new Error('joints must be an object mapping joint names to finite radians.')
  }
  return value as Record<string, number>
}

function markPatch(params: Params, shot: Shot, mark: MarkBase): Partial<MarkBase> {
  const hold = numberParam(params, 'hold') ?? mark.hold
  if (hold < 0) throw new Error('hold must be nonnegative.')
  return {
    time: params.time === undefined ? mark.time : markTime(params, shot),
    hold,
    position: {
      x: numberParam(params, 'x') ?? mark.position.x,
      y: numberParam(params, 'y') ?? mark.position.y,
      z: numberParam(params, 'z') ?? mark.position.z
    }
  }
}

function actorPatch(params: Params, shot: Shot, mark: ActorMark, scene: Scene, entityId: string): ActorMark {
  const gait = (textParam(params, 'gait') ?? mark.gait) as GaitId
  if (!Object.hasOwn(GAITS, gait)) throw new Error(`Unknown gait "${gait}".`)
  const heading = params.arriveHeadingDeg === null ? undefined : numberParam(params, 'arriveHeadingDeg')
  const attachTo = params.attachTo === null ? undefined : textParam(params, 'attachTo')
  if (attachTo !== undefined && (attachTo === entityId || !scene.entities.some((entity) => entity.id === attachTo))) {
    throw new Error('attachTo must be the ID of another entity in the active scene.')
  }
  const acting = params.acting === null ? undefined : textParam(params, 'acting')
  const propsInHand = params.propsInHand === null ? undefined : textParam(params, 'propsInHand')
  if (params.visible !== undefined && params.visible !== null && typeof params.visible !== 'boolean') {
    throw new Error('visible must be a boolean or null.')
  }
  const result = { ...mark, ...markPatch(params, shot, mark), gait }
  if (heading !== undefined) result.arriveHeading = toRad(heading)
  if (params.arriveHeadingDeg === null) delete result.arriveHeading
  if (attachTo !== undefined) result.attachTo = attachTo
  if (params.attachTo === null) delete result.attachTo
  if (params.joints === null) delete result.joints
  else if (params.joints !== undefined) result.joints = jointOffsets(params.joints)
  if (params.acting === null) delete result.acting
  else if (acting !== undefined) result.acting = acting.trim() || undefined
  if (params.propsInHand === null) delete result.propsInHand
  else if (propsInHand !== undefined) result.propsInHand = propsInHand.trim() || undefined
  if (params.visible === null || params.visible === true) delete result.visible
  else if (params.visible === false) result.visible = false
  if (gait !== mark.gait) delete result.poseSample
  return result
}

function cameraPatch(params: Params, shot: Shot, mark: CameraMark): CameraMark {
  const focalLength = numberParam(params, 'focalLength') ?? mark.focalLength
  const angle = (key: string, previous: number): number => {
    const degrees = numberParam(params, key)
    return degrees === undefined ? previous : toRad(degrees)
  }
  if (focalLength <= 0) throw new Error('focalLength must be greater than zero.')
  return {
    ...mark, ...markPatch(params, shot, mark), focalLength,
    pan: angle('panDeg', mark.pan), tilt: angle('tiltDeg', mark.tilt), roll: angle('rollDeg', mark.roll)
  }
}

function reelPatch(params: Params): Partial<ReelLayer> {
  const patch: Partial<ReelLayer> = {}
  for (const key of ['hook', 'music', 'ambience'] as const) {
    const value = textParam(params, key)
    if (value !== undefined) patch[key] = value
  }
  for (const key of ['texts', 'voice'] as const) {
    const values = params[key]
    if (values === undefined) continue
    if (!Array.isArray(values)) throw new Error(`${key} must be an array of timed cues.`)
    patch[key] = values.map((value: unknown): TimedReelText => {
      if (!value || typeof value !== 'object') throw new Error(`Invalid ${key} cue.`)
      const cue = value as Params
      const start = numberParam(cue, 'start'), end = numberParam(cue, 'end'), text = textParam(cue, 'text')
      if (start === undefined || end === undefined || !text?.trim() || start < 0 || start >= end) {
        throw new Error(`Each ${key} cue needs text and 0 <= start < end.`)
      }
      return { start, end, text }
    })
  }
  return patch
}

const aspects: readonly AspectId[] = ['16:9', '9:16', '2.39:1', '4:3', '1:1']
const lightingPresets: readonly LightingPresetId[] = ['day', 'goldenHour', 'night', 'interiorWarm', 'interiorCool', 'club', 'middaySky', 'goldenHourSky', 'blueHourSky']
let projectOperation = false
let pendingEdits = 0

const projectActions = new Set(['create_project', 'open_project', 'save_project'])
const markActions = ['update_actor_mark', 'delete_actor_mark', 'update_camera_mark', 'delete_camera_mark']
const layerActions = ['import_continuity_reference', 'assign_continuity', 'set_reel', 'import_variant', 'select_variant', 'set_splice_notes']
const vfxActions = ['add_vfx_cue', 'clear_vfx_cues']
const editActions = new Set([
  'select_shot', 'reorder_shots', 'new_shot', 'set_shot', 'add_entity', 'move_entity', 'delete_entity',
  'import_model', 'set_model_animation',
  'add_actor_mark', 'add_camera_mark', 'clear_camera_marks', 'apply_framing', 'apply_camera_move',
  'set_track_subject', 'apply_action_preset', 'spawn_sequence', 'spawn_choreography', 'choreograph_entities',
  'import_scan', 'set_scan_transform', 'remove_scan', 'snap_to_ground', 'set_time', 'play', 'stop', 'set_reference',
  'save_preset', 'apply_preset', 'screenshot', 'undo', ...markActions, ...layerActions, ...vfxActions
])
const shotActions = new Set([
  'set_shot', 'add_actor_mark', 'add_camera_mark', 'clear_camera_marks', 'apply_framing', 'apply_camera_move',
  'set_track_subject', 'apply_action_preset', 'spawn_sequence', 'spawn_choreography', 'choreograph_entities',
  'set_time', 'play', 'set_reference', 'screenshot', ...markActions, ...layerActions, ...vfxActions
])

async function summary(): Promise<unknown> {
  const s = useStore.getState()
  const scene = s.scene()
  const shot = s.shot()
  const take = scene?.blocking.find((b) => b.id === shot?.blockingTakeId)
  return {
    project: s.doc?.name ?? null,
    projectId: s.doc?.id ?? null,
    projectPath: s.projectFolder,
    mode: s.mode,
    time: s.time,
    scene: scene
      ? {
          id: scene.id,
          name: scene.name,
          lighting: (shot?.environment ?? scene.environment).lighting,
          continuity: scene.continuity ?? [],
          reel: scene.reel,
          entities: await Promise.all(scene.entities.map(async (e) => ({
            id: e.id,
            name: e.name,
            assetId: e.assetId,
            x: e.transform.position.x,
            y: e.transform.position.y,
            z: e.transform.position.z,
            rotationDeg: toDeg(e.transform.rotationY),
            scale: e.transform.scale,
            footLock: e.footLock ?? false,
            forwardAxis: e.forwardAxis ?? '-Z',
            label: e.label?.text,
            excludeFromExport: e.excludeFromExport === true,
            ...(e.acting ? { acting: e.acting } : {}),
            ...(e.propsInHand ? { propsInHand: e.propsInHand } : {}),
            ...(e.sourceFile && {
              animationClip: e.animationClip,
              animationOffset: e.animationOffset,
              animationSpeed: e.animationSpeed,
              animationClips: (await getSceneManager()?.modelClips(e.id)) ?? []
            }),
            attachedTo: e.attachedTo,
            markCount: take?.tracks.find((t) => t.entityId === e.id)?.marks.length ?? 0
          }))),
          scans: (scene.scans ?? []).map((sc) => ({
            id: sc.id,
            name: sc.name,
            visible: sc.visible,
            x: sc.position.x,
            y: sc.position.y,
            z: sc.position.z,
            rotationDeg: toDeg(sc.rotationY),
            scale: sc.scale
          }))
        }
      : null,
    shot: shot
      ? {
          id: shot.id,
          name: shot.name,
          duration: shot.duration,
          fps: shot.fps,
          aspect: shot.aspect,
          blockingTakeId: shot.blockingTakeId,
          environment: shot.environment ?? scene?.environment,
          continuityIds: shot.continuityIds ?? [],
          reel: shot.reel,
          variants: shot.variants ?? [],
          activeVariantId: shot.activeVariantId ?? null,
          spliceNotes: shot.spliceNotes,
          vfxCues: shot.vfxCues ?? [],
          actorMarks: take?.tracks ?? [],
          evaluated: scene ? new ShotEvaluator(scene, shot).evaluate(s.time) : undefined,
          camera: shot.cameraName ?? 'A',
          rig: shot.camera.rig,
          rigIntensity: shot.camera.rigIntensity,
          sensorId: shot.camera.sensorId,
          trackEntityId: shot.camera.trackEntityId ?? null,
          trackHeight: shot.camera.trackHeight ?? null,
          cameraMarks: shot.camera.marks.map((m, i) => ({
            index: i + 1,
            id: m.id,
            time: m.time,
            hold: m.hold,
            x: m.position.x,
            y: m.position.y,
            z: m.position.z,
            panDeg: toDeg(m.pan),
            tiltDeg: toDeg(m.tilt),
            rollDeg: toDeg(m.roll),
            focalLength: m.focalLength
          }))
        }
      : null,
    allShots: scene?.shots.map((sh) => ({ id: sh.id, name: sh.name })) ?? [],
    conventions:
      'meters; +X right, -Z forward; heading/pan 0 faces -Z; rotationDeg/panDeg clockwise from above'
  }
}

/**
 * Build a validated `RoutineSpec` from control params (shared by
 * spawn_choreography and choreograph_entities). The engine stays pure — this
 * renderer side picks the default seed when none is supplied.
 */
function routineSpecFromParams(params: Params): RoutineSpec {
  const kind = str(params, 'kind') as ChoreoKind | undefined
  if (!kind || !['dance', 'fight', 'chase'].includes(kind)) {
    throw new Error("kind must be 'dance', 'fight', or 'chase'.")
  }
  const spec: RoutineSpec = {
    kind,
    performers: Math.round(flt(params, 'performers') ?? (kind === 'dance' ? 6 : 2)),
    durationS: flt(params, 'durationS') ?? useStore.getState().shot()?.duration ?? 8,
    seed: flt(params, 'seed') ?? Math.floor(Math.random() * 1e9)
  }
  const style = str(params, 'style')
  if (style) spec.style = style
  const bpm = flt(params, 'bpm')
  if (bpm !== undefined) spec.bpm = bpm
  const formation = str(params, 'formation')
  if (formation) spec.formation = formation as FormationId
  const ending = str(params, 'ending')
  if (ending) spec.ending = ending
  const canon = bool(params, 'canon')
  if (canon !== undefined) spec.canon = canon
  const mirror = bool(params, 'mirror')
  if (mirror !== undefined) spec.mirror = mirror
  const formationChange = bool(params, 'formationChange')
  if (formationChange !== undefined) spec.formationChange = formationChange
  return spec
}

async function execute(action: string, params: Params): Promise<unknown> {
  const s = useStore.getState()
  switch (action) {
    case 'get_state':
      return summary()

    case 'create_project':
    case 'open_project': {
      const path = textParam(params, 'path')?.trim()
      if (!path) throw new Error('path is required and must be an absolute project folder path.')
      const discard = params.discardUnsaved ?? false
      if (typeof discard !== 'boolean') throw new Error('discardUnsaved must be a boolean.')
      if (s.dirty && !discard) throw new Error('The current project has unsaved edits. Call save_project or explicitly set discardUnsaved.')
      let json: string
      if (action === 'create_project') {
        const name = textParam(params, 'name')?.trim() ?? path.split(/[\\/]/).at(-1)?.replace(/\.blockout$/i, '')
        if (!name) throw new Error('Project name must not be empty.')
        json = serializeProject(createProject(name))
        await window.blockout.createProjectAtPath(path, json)
      } else {
        const loaded = await window.blockout.loadProject(path)
        if (!loaded.json) throw new Error(`No project.json found at ${path}.`)
        json = loaded.json
      }
      const current = useStore.getState()
      if (current.doc !== s.doc && current.dirty && !discard) throw new Error('The current project was edited during the request. Save it before switching projects.')
      if (!s.loadFromJson(path, json)) throw new Error(`Invalid project.json at ${path}.`)
      return summary()
    }

    case 'save_project': {
      requireDoc()
      const json = currentProjectJson()
      if (!s.projectFolder || !json) throw new Error('No project folder to save.')
      if (!await window.blockout.saveProject(s.projectFolder, json)) throw new Error('Could not save project.json.')
      if (useStore.getState().doc === s.doc) s.markSaved()
      return { path: s.projectFolder, projectId: s.doc?.id }
    }

    case 'list_shots': {
      requireDoc()
      const scene = s.scene()
      if (!scene) throw new Error('No active scene.')
      return {
        sceneId: scene.id,
        activeShotId: s.shotId,
        shots: scene.shots.map(({ id, name, duration, fps, aspect, blockingTakeId }) => ({ id, name, duration, fps, aspect, blockingTakeId }))
      }
    }

    case 'select_shot': {
      requireDoc()
      const shotId = textParam(params, 'shotId')
      if (!shotId) throw new Error('shotId is required.')
      if (!s.scene()?.shots.some((shot) => shot.id === shotId)) throw new Error(`Unknown shotId "${shotId}" in the active scene.`)
      s.selectShot(shotId)
      s.setSelection(null)
      return { shotId }
    }

    case 'reorder_shots': {
      requireDoc()
      const scene = s.scene()
      if (!scene) throw new Error('No active scene.')
      const { shotIds } = params
      const shots = new Map(scene.shots.map((shot) => [shot.id, shot]))
      if (!Array.isArray(shotIds) || shotIds.length !== shots.size || new Set(shotIds).size !== shots.size || shotIds.some((id) => !shots.has(id))) {
        throw new Error('shotIds must contain every shot ID in the active scene exactly once.')
      }
      s.mutate('agent: reorder shots', (doc) => {
        const target = doc.scenes.find((item) => item.id === scene.id)!
        const byId = new Map(target.shots.map((shot) => [shot.id, shot]))
        target.shots = shotIds.map((id) => byId.get(id)!)
      })
      return { shotIds }
    }

    case 'list_assets': {
      const cat = str(params, 'category')
      return ASSET_CATALOG.filter((a) => !cat || a.category === cat).map((a) => ({
        id: a.id,
        name: a.name,
        category: a.category
      }))
    }

    case 'add_entity': {
      requireDoc()
      if (!s.scene()) throw new Error('No active scene.')
      const assetId = str(params, 'assetId') ?? ''
      if (!ASSET_CATALOG.some((a) => a.id === assetId)) {
        throw new Error(`Unknown assetId "${assetId}" — call list_assets for valid ids.`)
      }
      const x = flt(params, 'x') ?? 0
      const z = flt(params, 'z') ?? 0
      const rotationDeg = numberParam(params, 'rotationDeg')
      const scale = scaleParam(params)
      const forwardAxis = forwardAxisParam(params)
      const label = str(params, 'label')
      const acting = textParam(params, 'acting')?.trim()
      const propsInHand = textParam(params, 'propsInHand')?.trim()
      const footLock = boolParam(params, 'footLock')
      const excludeFromExport = boolParam(params, 'excludeFromExport')
      const entityId = s.addEntity(assetId, { x, y: 0, z })
      if (
        rotationDeg !== undefined ||
        scale !== undefined ||
        forwardAxis !== undefined ||
        label ||
        acting !== undefined ||
        propsInHand !== undefined ||
        excludeFromExport || footLock !== undefined
      ) {
        s.mutate('agent: place entity', (doc) => {
          for (const scene of doc.scenes) {
            const e = scene.entities.find((en) => en.id === entityId)
            if (!e) continue
            if (rotationDeg !== undefined) e.transform.rotationY = toRad(rotationDeg)
            if (scale !== undefined) e.transform.scale = scale
            if (forwardAxis === '+Z') e.forwardAxis = '+Z'
            else if (forwardAxis === '-Z') delete e.forwardAxis
            if (label) e.label = { text: label, color: e.label?.color ?? nextSubjectLabelColor(scene) }
            if (acting) e.acting = acting
            if (propsInHand) e.propsInHand = propsInHand
            if (footLock !== undefined) e.footLock = footLock
            if (excludeFromExport) e.excludeFromExport = true
          }
        })
      }
      return { entityId, name: assetSpec(assetId)?.name }
    }

    case 'import_model': {
      requireDoc()
      const sourcePath = textParam(params, 'sourcePath')
      if (!sourcePath) throw new Error('sourcePath is required.')
      const label = textParam(params, 'label')?.trim()
      const rotationDeg = numberParam(params, 'rotationDeg')
      const scale = scaleParam(params)
      const forwardAxis = forwardAxisParam(params)
      const acting = textParam(params, 'acting')?.trim()
      const propsInHand = textParam(params, 'propsInHand')?.trim()
      const footLock = boolParam(params, 'footLock')
      const excludeFromExport = boolParam(params, 'excludeFromExport')
      const entityId = await importModel(sourcePath, {
        x: numberParam(params, 'x') ?? 0,
        y: 0,
        z: numberParam(params, 'z') ?? 0
      }, modelAnimationParams(params), {
        scale, forwardAxis: forwardAxis ?? undefined, excludeFromExport, footLock,
        ...(label ? { label } : {}),
        ...(rotationDeg !== undefined ? { rotationY: toRad(rotationDeg) } : {}),
        ...(acting ? { acting } : {}),
        ...(propsInHand ? { propsInHand } : {})
      })
      const imported = useStore.getState().scene()?.entities.find(e => e.id === entityId)
      const report = getModelImportReport(entityId)
      return {
        entityId,
        animationClips: (await getSceneManager()?.modelClips(entityId)) ?? [],
        scale: imported?.transform.scale,
        measuredHeight: imported?.params?.measuredHeight,
        scaleNormalized: imported?.params?.autoNormalizedScale !== undefined,
        humanoidSkeleton: report?.humanoidSkeleton ?? false,
        ...(report?.normalizationNote ? { normalizationNote: report.normalizationNote } : {})
      }
    }

    case 'set_model_animation': {
      requireDoc()
      const entityId = textParam(params, 'entityId')
      const scene = s.scene()
      if (!scene?.entities.some(e => e.id === entityId && e.sourceFile)) {
        throw new Error('entityId must identify an imported model in the current scene.')
      }
      const settings = modelAnimationParams(params)
      s.mutate('agent: model animation', (doc) => {
        const entity = doc.scenes.find(item => item.id === scene.id)?.entities.find(e => e.id === entityId)
        if (!entity) return
        if (settings.animationClip !== undefined) entity.animationClip = settings.animationClip
        if (settings.animationOffset !== undefined) entity.animationOffset = settings.animationOffset
        if (settings.animationSpeed !== undefined) entity.animationSpeed = settings.animationSpeed
      })
      return { entityId }
    }

    case 'move_entity': {
      requireDoc()
      const entityId = str(params, 'entityId') ?? ''
      const x = numberParam(params, 'x')
      const y = numberParam(params, 'y')
      const z = numberParam(params, 'z')
      const rotationDeg = numberParam(params, 'rotationDeg')
      const scale = scaleParam(params)
      const forwardAxis = forwardAxisParam(params, true)
      const acting = params.acting === null ? null : textParam(params, 'acting')
      const propsInHand = params.propsInHand === null ? null : textParam(params, 'propsInHand')
      const footLock = boolParam(params, 'footLock')
      const excludeFromExport = params.excludeFromExport === null ? false : boolParam(params, 'excludeFromExport')
      let found = false
      s.mutate('agent: move entity', (doc) => {
        for (const scene of doc.scenes) {
          const e = scene.entities.find((en) => en.id === entityId)
          if (!e) continue
          found = true
          if (x !== undefined) e.transform.position.x = x
          if (y !== undefined) e.transform.position.y = y
          if (z !== undefined) e.transform.position.z = z
          if (rotationDeg !== undefined) e.transform.rotationY = toRad(rotationDeg)
          if (scale !== undefined) e.transform.scale = scale
          if (forwardAxis === '+Z') e.forwardAxis = '+Z'
          else if (forwardAxis === '-Z' || forwardAxis === null) delete e.forwardAxis
          if (acting === null) delete e.acting
          else if (acting !== undefined) e.acting = acting.trim() || undefined
          if (propsInHand === null) delete e.propsInHand
          else if (propsInHand !== undefined) e.propsInHand = propsInHand.trim() || undefined
          if (footLock !== undefined) e.footLock = footLock
          if (excludeFromExport === true) e.excludeFromExport = true
          else if (excludeFromExport === false) delete e.excludeFromExport
        }
      })
      if (!found) throw new Error(`No entity "${entityId}" — call get_state for ids.`)
      return { moved: entityId }
    }

    case 'delete_entity': {
      requireDoc()
      const entityId = str(params, 'entityId') ?? ''
      let found = false
      s.mutate('agent: delete entity', (doc) => {
        for (const scene of doc.scenes) {
          if (deleteEntityFromScene(scene, entityId)) found = true
        }
      })
      if (!found) throw new Error(`No entity "${entityId}".`)
      const sel = useStore.getState().selection
      if (
        (sel?.kind === 'entity' && sel.entityId === entityId) ||
        ((sel?.kind === 'mark' || sel?.kind === 'marks') && sel.entityId === entityId)
      ) {
        s.setSelection(null)
      } else if (sel?.kind === 'entities' && sel.entityIds.includes(entityId)) {
        const remaining = sel.entityIds.filter((id) => id !== entityId)
        s.setSelection(
          remaining.length === 0
            ? null
            : remaining.length === 1
              ? { kind: 'entity', entityId: remaining[0]! }
              : { kind: 'entities', entityIds: remaining }
        )
      }
      return { deleted: entityId }
    }

    case 'add_actor_mark': {
      const shot = requireShot()
      const scene = s.scene()!
      const entityId = textParam(params, 'entityId')
      if (!entityId || !scene.entities.some((e) => e.id === entityId)) throw new Error(`No entity "${entityId ?? ''}" in the current scene.`)
      const take = scene.blocking.find((item) => item.id === shot.blockingTakeId)
      if (!take) throw new Error('The active shot has no blocking take.')
      const time = markTime(params, shot)
      const x = numberParam(params, 'x') ?? 0
      const y = numberParam(params, 'y') ?? 0
      const z = numberParam(params, 'z') ?? 0
      const gait = textParam(params, 'gait') as GaitId | undefined
      if (gait !== undefined && !Object.hasOwn(GAITS, gait)) throw new Error(`Unknown gait "${gait}".`)
      const heading = numberParam(params, 'arriveHeadingDeg')
      const attachTo = textParam(params, 'attachTo')
      if (attachTo !== undefined && (attachTo === entityId || !scene.entities.some((entity) => entity.id === attachTo))) {
        throw new Error('attachTo must be the ID of another entity in the active scene.')
      }
      const { joints } = params
      const offsets = joints === undefined ? undefined : jointOffsets(joints)
      const acting = textParam(params, 'acting')?.trim()
      const propsInHand = textParam(params, 'propsInHand')?.trim()
      if (params.visible !== undefined && typeof params.visible !== 'boolean') {
        throw new Error('visible must be a boolean.')
      }
      const visible = bool(params, 'visible')
      let markId = ''
      s.mutate('agent: actor mark', (doc) => {
        const target = doc.scenes.find((item) => item.id === scene.id)!.blocking.find((item) => item.id === take.id)!
        let track = target.tracks.find((t) => t.entityId === entityId)
        if (!track) {
          track = { entityId, marks: [] }
          target.tracks.push(track)
        }
        const inherited = track.marks.find(mark => mark.time === time && mark.poseSample &&
          mark.position.x === x && mark.position.y === y && mark.position.z === z)
        const mark = inherited ?? createActorMark({ x, y, z }, time, gait ?? (track.marks.length === 0 ? 'stand' : 'walk'))
        if (gait && gait !== mark.gait) {
          mark.gait = gait
          delete mark.poseSample
        }
        if (heading !== undefined) mark.arriveHeading = toRad(heading)
        if (offsets !== undefined) mark.joints = offsets
        if (attachTo !== undefined) mark.attachTo = attachTo
        if (acting) mark.acting = acting
        if (propsInHand) mark.propsInHand = propsInHand
        if (visible === false) mark.visible = false
        else if (visible === true) delete mark.visible
        if (!inherited) track.marks.push(mark)
        markId = mark.id
      })
      return { added: true, markId }
    }

    case 'add_camera_mark': {
      const shot = requireShot()
      const focal = numberParam(params, 'focalLength') ?? 35
      if (focal <= 0) throw new Error('focalLength must be greater than zero.')
      const mark = createCameraMark(
        { x: numberParam(params, 'x') ?? 0, y: numberParam(params, 'y') ?? 1.6, z: numberParam(params, 'z') ?? 4 },
        markTime(params, shot),
        toRad(numberParam(params, 'panDeg') ?? 0),
        toRad(numberParam(params, 'tiltDeg') ?? 0),
        focal
      )
      s.mutate('agent: camera mark', (doc) => {
        const active = doc.scenes.find((scene) => scene.id === s.sceneId)!
        shotOrDraft(active, shot.id)!.camera.marks.push(mark)
      })
      return { added: true, markId: mark.id }
    }

    case 'clear_camera_marks':
      requireShot()
      s.clearCameraMarks()
      return { cleared: true }

    case 'add_vfx_cue': {
      const shot = requireShot()
      const kind = textParam(params, 'kind') as VfxCueKind | undefined
      if (!kind || !['flash', 'smoke', 'cameraJolt'].includes(kind)) {
        throw new Error('kind must be flash, smoke, or cameraJolt.')
      }
      const time = markTime(params, shot)
      const duration = numberParam(params, 'duration') ?? defaultVfxDuration(kind)
      if (duration <= 0 || duration > 60) throw new Error('duration must be between 0 and 60 seconds.')
      const intensity = numberParam(params, 'intensity')
      if (intensity !== undefined && (intensity <= 0 || intensity > 3)) {
        throw new Error('intensity must be between 0 and 3.')
      }
      const seed = Math.trunc(numberParam(params, 'seed') ?? ((shot.camera.seed + Math.round(time * 1000)) >>> 0))
      const windX = numberParam(params, 'windX')
      const windZ = numberParam(params, 'windZ')
      const label = textParam(params, 'label')?.trim()
      const cue: VfxCue = {
        id: newId('vfx'),
        kind,
        time,
        duration,
        position: {
          x: numberParam(params, 'x') ?? 0,
          y: numberParam(params, 'y') ?? 1.2,
          z: numberParam(params, 'z') ?? -3
        },
        ...(intensity !== undefined ? { intensity } : {}),
        seed,
        ...(windX !== undefined || windZ !== undefined ? { wind: { x: windX ?? 0.95, z: windZ ?? -0.25 } } : {}),
        ...(label ? { label } : {})
      }
      s.mutate('agent: add vfx cue', (doc) => {
        const target = shotOrDraft(doc.scenes.find(item => item.id === s.sceneId), shot.id)!
        target.vfxCues = [...(target.vfxCues ?? []), cue]
      })
      return { cueId: cue.id, cue }
    }

    case 'clear_vfx_cues': {
      const shot = requireShot()
      const cueId = textParam(params, 'cueId')
      s.mutate('agent: clear vfx cues', (doc) => {
        const target = shotOrDraft(doc.scenes.find(item => item.id === s.sceneId), shot.id)!
        if (cueId) {
          target.vfxCues = (target.vfxCues ?? []).filter(c => c.id !== cueId)
          if (!target.vfxCues.length) delete target.vfxCues
        } else {
          delete target.vfxCues
        }
      })
      return { cleared: cueId ?? 'all' }
    }

    case 'update_actor_mark':
    case 'delete_actor_mark':
    case 'update_camera_mark':
    case 'delete_camera_mark': {
      const shot = requireShot(), scene = s.scene()!
      const markId = textParam(params, 'markId')
      const deleting = action.startsWith('delete_')
      if (action.endsWith('actor_mark')) {
        const entityId = textParam(params, 'entityId')
        const track = scene.blocking.find(take => take.id === shot.blockingTakeId)?.tracks.find(item => item.entityId === entityId)
        const mark = track?.marks.find(item => item.id === markId)
        if (!entityId || !mark) throw new Error('Unknown actor mark in the active blocking take.')
        const updated = deleting ? undefined : actorPatch(params, shot, mark, scene, entityId)
        s.mutate(`agent: ${action}`, (doc) => {
          const take = doc.scenes.find(item => item.id === scene.id)!.blocking.find(item => item.id === shot.blockingTakeId)!
          const target = take.tracks.find(item => item.entityId === entityId)!
          target.marks = target.marks.flatMap(item => item.id === markId ? (updated ? [updated] : []) : [item])
          if (!target.marks.length) take.tracks = take.tracks.filter(item => item !== target)
        })
      } else {
        const mark = shot.camera.marks.find(item => item.id === markId)
        if (!mark) throw new Error('Unknown mark in the active camera.')
        const updated = deleting ? undefined : cameraPatch(params, shot, mark)
        s.mutate(`agent: ${action}`, (doc) => {
          const target = shotOrDraft(doc.scenes.find(item => item.id === scene.id), shot.id)!
          target.camera.marks = target.camera.marks.flatMap(item => item.id === markId ? (updated ? [updated] : []) : [item])
          if (deleting && target.camera.marks.length < 2) delete target.camera.movePresetId
        })
      }
      return { markId, deleted: deleting }
    }

    case 'import_continuity_reference': {
      const shot = requireShot(), scene = s.scene()!
      const path = textParam(params, 'sourcePath')
      const cardId = textParam(params, 'cardId')
      const role = textParam(params, 'role') as ContinuityRole | undefined
      const entityId = textParam(params, 'entityId')
      const notes = textParam(params, 'notes')
      const assigned = bool(params, 'assign') ?? true
      if (!path || !/\.(png|jpe?g|webp)$/i.test(path)) throw new Error('sourcePath must point to a PNG, JPEG or WebP image.')
      if (cardId ? !scene.continuity?.some(card => card.id === cardId)
        : !role || !CONTINUITY_ROLES.includes(role)) {
        throw new Error('Provide an existing cardId or a valid continuity role.')
      }
      if (entityId && !scene.entities.some(entity => entity.id === entityId)) throw new Error('Unknown continuity entity.')
      if (!s.projectFolder) throw new Error('No project folder. Save the project first.')
      const imported = await window.blockout.importAsset(s.projectFolder, path)
      const id = cardId ?? newId('continuity')
      s.mutate('agent: import continuity reference', (doc) => {
        const target = doc.scenes.find(item => item.id === scene.id)!
        const active = shotOrDraft(target, shot.id)!
        target.continuity ??= []
        const card: ContinuityCard | undefined = cardId
          ? target.continuity.find(item => item.id === cardId)
          : { id, role: role!, notes: '', images: [] }
        if (!card) throw new Error('Continuity card was removed during import.')
        if (entityId !== undefined) card.entityId = entityId || undefined
        if (notes !== undefined) card.notes = notes
        card.images.push(imported.relativePath)
        if (!cardId) target.continuity.push(card)
        if (assigned) active.continuityIds = [...new Set([...(active.continuityIds ?? []), id])]
      })
      return { cardId: id, path: imported.relativePath, assigned }
    }

    case 'assign_continuity': {
      const shot = requireShot(), scene = s.scene()!
      const cardId = textParam(params, 'cardId')
      const assigned = bool(params, 'assigned') ?? true
      if (!cardId || !scene.continuity?.some(card => card.id === cardId)) throw new Error('Unknown continuity card.')
      s.mutate('agent: assign continuity', (doc) => {
        const target = shotOrDraft(doc.scenes.find(item => item.id === scene.id), shot.id)!
        target.continuityIds = (target.continuityIds ?? []).filter(id => id !== cardId)
        if (assigned) target.continuityIds.push(cardId)
      })
      return { cardId, assigned }
    }

    case 'set_reel': {
      const shot = requireShot(), scene = s.scene()!
      const scope = textParam(params, 'scope') ?? 'shot'
      if (scope !== 'shot' && scope !== 'scene') throw new Error('scope must be shot or scene.')
      const patch = reelPatch(params)
      s.mutate('agent: set reel', (doc) => {
        const active = doc.scenes.find(item => item.id === scene.id)!
        const target = scope === 'scene' ? active : shotOrDraft(active, shot.id)!
        target.reel = { ...(target.reel ?? emptyReel()), ...patch }
      })
      return { scope }
    }

    case 'import_variant': {
      const shot = requireShot(), sceneId = s.sceneId
      const path = textParam(params, 'sourcePath'), name = textParam(params, 'name')
      const selected = bool(params, 'select') ?? true
      if (!path || !/\.(mp4|webm|mov)$/i.test(path)) throw new Error('sourcePath must point to an MP4, WebM or MOV video.')
      if (!s.projectFolder) throw new Error('No project folder. Save the project first.')
      const imported = await window.blockout.importAsset(s.projectFolder, path)
      const variant = { id: newId('variant'), name: name?.trim() || imported.name, path: imported.relativePath }
      s.mutate('agent: import variant', (doc) => {
        const active = shotOrDraft(doc.scenes.find(item => item.id === sceneId), shot.id)
        if (!active) throw new Error('Shot was removed during import.')
        active.variants = [...(active.variants ?? []), variant]
        if (selected) active.activeVariantId = variant.id
      })
      return { variant, selected }
    }

    case 'select_variant':
    case 'set_splice_notes': {
      const shot = requireShot(), sceneId = s.sceneId
      const variantId = params.variantId === null ? null : textParam(params, 'variantId')
      const notes = textParam(params, 'notes')
      if (action === 'select_variant' && variantId !== null && !shot.variants?.some(item => item.id === variantId)) {
        throw new Error('Unknown shot variant. Use null to clear the selection.')
      }
      if (action === 'set_splice_notes' && notes === undefined) throw new Error('notes is required.')
      s.mutate(`agent: ${action}`, (doc) => {
        const target = shotOrDraft(doc.scenes.find(item => item.id === sceneId), shot.id)!
        if (action === 'select_variant') target.activeVariantId = variantId ?? undefined
        else target.spliceNotes = notes
      })
      return { variantId, notes }
    }

    case 'undo': {
      if (!s.undoStack.length) return { undone: false }
      s.undo()
      return { undone: true }
    }

    case 'export_status':
      return exportStatus(params.jobId)

    case 'export_cancel':
      return cancelExportJob(params.jobId)

    case 'list_export_jobs':
      return listExportJobs()

    case 'export_shot':
    case 'export_scene':
      return startExportJob(action, params, pendingEdits > 0 || projectOperation)

    case 'set_shot': {
      const shot = requireShot()
      const name = textParam(params, 'name')?.trim()
      if (name === '') throw new Error('name must not be empty.')
      const duration = numberParam(params, 'duration')
      if (duration !== undefined && (duration < 0.5 || duration > 600)) throw new Error('duration must be between 0.5 and 600 seconds.')
      const fps = numberParam(params, 'fps')
      if (fps !== undefined && fps !== 24 && fps !== 25 && fps !== 30) throw new Error('fps must be 24, 25, or 30.')
      const aspect = textParam(params, 'aspect') as AspectId | undefined
      if (aspect !== undefined && !aspects.includes(aspect)) throw new Error(`aspect must be one of ${aspects.join(', ')}.`)
      const lighting = textParam(params, 'lighting') as LightingPresetId | undefined
      if (lighting !== undefined && !lightingPresets.includes(lighting)) throw new Error(`lighting must be one of ${lightingPresets.join(', ')}.`)
      const rig = textParam(params, 'rig') as RigId | undefined
      if (rig !== undefined && !Object.hasOwn(RIGS, rig)) throw new Error(`rig must be one of ${Object.keys(RIGS).join(', ')}.`)
      const rigIntensity = numberParam(params, 'rigIntensity')
      if (rigIntensity !== undefined && (rigIntensity < 0 || rigIntensity > 1)) throw new Error('rigIntensity must be between 0 and 1.')
      const sensorId = textParam(params, 'sensorId') as SensorId | undefined
      if (sensorId !== undefined && !Object.hasOwn(SENSORS, sensorId)) throw new Error(`sensorId must be one of ${Object.keys(SENSORS).join(', ')}.`)
      const prompt = Object.fromEntries(['references', 'sound', 'exclusions', 'scene'].flatMap((key) => {
        const value = textParam(params, key)
        return value === undefined ? [] : [[key, value]]
      }))
      if ([name, duration, fps, aspect, lighting, rig, rigIntensity, sensorId].every((value) => value === undefined) && !Object.keys(prompt).length) {
        throw new Error('Supply at least one shot setting to change.')
      }
      s.mutate('agent: set shot', (doc) => {
        const scene = doc.scenes.find((item) => item.id === s.sceneId)!
        const target = shotOrDraft(scene, shot.id)!
        if (name !== undefined) target.name = name
        // Do not clamp marks on duration change: other shots can share blocking.
        if (duration !== undefined) target.duration = duration
        if (fps !== undefined) target.fps = fps
        if (aspect !== undefined) target.aspect = aspect
        if (lighting !== undefined) target.environment = { ...(target.environment ?? scene.environment), lighting }
        if (rig !== undefined) target.camera.rig = rig
        if (rigIntensity !== undefined) target.camera.rigIntensity = rigIntensity
        if (sensorId !== undefined) target.camera.sensorId = sensorId
        if (Object.keys(prompt).length) target.promptSettings = { ...target.promptSettings, ...prompt }
      })
      return { shotId: shot.id }
    }

    case 'new_shot': {
      requireDoc()
      const scene = s.scene()
      if (!scene) throw new Error('No active scene.')
      const mode = textParam(params, 'mode') ?? 'shared'
      if (mode !== 'shared' && mode !== 'continuation') throw new Error('mode must be shared or continuation.')
      if (mode === 'continuation') requireShot()
      const name = textParam(params, 'name')?.trim()
      if (name === '') throw new Error('name must not be empty.')
      const shotId = s.addShotToScene(scene.id, { name, mode })
      if (!shotId) throw new Error('Could not create a shot in the active scene.')
      return { shotId, mode }
    }

    case 'apply_framing': {
      requireDoc()
      const kind = str(params, 'kind') as FramingKind | undefined
      const sizes = ['EWS', 'WS', 'FS', 'MS', 'MCU', 'CU', 'ECU'] as const
      if (sizes.includes(kind as (typeof sizes)[number])) {
        requireManager().autoFrame(kind as (typeof sizes)[number])
        return { applied: kind }
      }
      if (!kind || !['2S', 'OTS', 'REV', 'TOP', 'LOW', 'DUTCH'].includes(kind)) {
        throw new Error('kind must be one of EWS, WS, FS, MS, MCU, CU, ECU, 2S, OTS, REV, TOP, LOW, DUTCH.')
      }
      requireManager().applyFraming(kind)
      return { applied: kind }
    }

    case 'apply_camera_move': {
      requireDoc()
      const presetId = str(params, 'presetId') ?? ''
      const subjectId = str(params, 'entityId')
      if (subjectId) {
        if (!s.scene()?.entities.some((e) => e.id === subjectId)) {
          throw new Error(`No entity "${subjectId}".`)
        }
        s.setSelection({ kind: 'entity', entityId: subjectId })
      }
      const { CAMERA_MOVE_PRESETS } = await import('@engine/camera-moves')
      if (!CAMERA_MOVE_PRESETS.some((p) => p.id === presetId)) {
        throw new Error(
          `Unknown presetId "${presetId}". Valid: ${CAMERA_MOVE_PRESETS.map((p) => p.id).join(', ')}`
        )
      }
      if (!requireManager().applyCameraMove(presetId)) throw new Error('The camera move needs a subject and active shot.')
      return { applied: presetId }
    }

    case 'list_camera_moves': {
      const { CAMERA_MOVE_PRESETS } = await import('@engine/camera-moves')
      return CAMERA_MOVE_PRESETS.map((p) => ({
        id: p.id,
        name: p.name,
        category: p.category,
        description: p.description,
        track: p.track
      }))
    }

    case 'set_track_subject': {
      requireDoc()
      const entityId = str(params, 'entityId') // empty/undefined = off
      if (entityId && !s.scene()?.entities.some((e) => e.id === entityId)) {
        throw new Error(`No entity "${entityId}".`)
      }
      const trackHeight = params.trackHeight === null ? null : numberParam(params, 'trackHeight')
      if (typeof trackHeight === 'number' && trackHeight < 0) {
        throw new Error('trackHeight must be nonnegative.')
      }
      s.mutate('agent: track subject', (doc) => {
        const scene = doc.scenes.find((sc) => sc.id === useStore.getState().sceneId)
        const shot = shotOrDraft(scene, useStore.getState().shotId)
        if (!shot) return
        if (entityId) shot.camera.trackEntityId = entityId
        else if (params.entityId !== undefined || trackHeight === undefined) delete shot.camera.trackEntityId
        if (trackHeight === null || (!entityId && params.entityId !== undefined)) delete shot.camera.trackHeight
        else if (trackHeight !== undefined) shot.camera.trackHeight = trackHeight
      })
      return { tracking: entityId ?? useStore.getState().shot()?.camera.trackEntityId ?? null, trackHeight: useStore.getState().shot()?.camera.trackHeight ?? null }
    }

    case 'list_action_presets': {
      const { ACTION_PRESETS } = await import('@engine/action-presets')
      return ACTION_PRESETS.map((p) => ({
        id: p.id,
        name: p.name,
        category: p.category,
        description: p.description,
        suggestedAssets: p.suggestedAssets
      }))
    }

    case 'apply_action_preset': {
      requireDoc()
      const entityId = str(params, 'entityId') ?? ''
      const presetId = str(params, 'presetId') ?? ''
      const { ACTION_PRESETS } = await import('@engine/action-presets')
      const preset = ACTION_PRESETS.find((p) => p.id === presetId)
      if (!preset) {
        throw new Error(
          `Unknown presetId "${presetId}". Valid: ${ACTION_PRESETS.map((p) => p.id).join(', ')}`
        )
      }
      const scene = s.scene()
      const shot = s.shot()
      const entity = scene?.entities.find((e) => e.id === entityId)
      if (!scene || !shot || !entity) throw new Error(`No entity "${entityId}".`)
      const specs = preset.generate({
        start: {
          x: entity.transform.position.x,
          y: entity.transform.position.y,
          z: entity.transform.position.z,
          heading: entity.transform.rotationY
        },
        duration: shot.duration
      })
      s.mutate('agent: action preset', (doc) => {
        const sc = doc.scenes.find((x) => x.id === scene.id)
        const sh = shotOrDraft(sc, shot.id)
        const take = sc?.blocking.find((b) => b.id === sh?.blockingTakeId)
        if (!take) return
        let track = take.tracks.find((t) => t.entityId === entityId)
        if (!track) {
          track = { entityId, marks: [] }
          take.tracks.push(track)
        }
        track.marks = specs.map((spec) => ({
          id: newId('mark'),
          time: spec.time,
          hold: spec.hold,
          easeIn: spec.easeIn,
          easeOut: spec.easeOut,
          position: { ...spec.position },
          gait: spec.gait
        }))
      })
      return { applied: presetId, marks: specs.length }
    }

    case 'list_sequence_styles': {
      const { sequenceStyles } = await import('@engine/sequences')
      return {
        dance: sequenceStyles('dance'),
        fight: sequenceStyles('fight'),
        footChase: sequenceStyles('footChase'),
        carChase: sequenceStyles('carChase')
      }
    }

    case 'spawn_sequence': {
      requireDoc()
      const type = str(params, 'type') as
        | import('@engine/sequences').SequenceType
        | undefined
      if (!type || !['dance', 'fight', 'footChase', 'carChase'].includes(type)) {
        throw new Error('type must be dance | fight | footChase | carChase.')
      }
      const count = flt(params, 'count') ?? 10
      const style = str(params, 'style') ?? (type === 'dance' ? 'mixed' : type === 'fight' ? 'paired' : 'straight')
      const x = flt(params, 'x') ?? 0
      const z = flt(params, 'z') ?? 0
      const headingDeg = flt(params, 'headingDeg') ?? 0
      s.spawnSequence({ type, count, style, origin: { x, z, heading: toRad(headingDeg) } })
      const after = useStore.getState()
      const sel = after.selection
      return {
        staged: sel?.kind === 'entities' ? sel.entityIds.length : 0,
        entityIds: sel?.kind === 'entities' ? sel.entityIds : []
      }
    }

    case 'list_choreography_options': {
      const { choreoStyles, choreoFormations, choreoEndings } = await import('@engine/choreography')
      const kinds: ChoreoKind[] = ['dance', 'fight', 'chase']
      return {
        kinds,
        styles: Object.fromEntries(kinds.map((k) => [k, choreoStyles(k)])),
        formations: choreoFormations(),
        endings: Object.fromEntries(kinds.map((k) => [k, choreoEndings(k)]))
      }
    }

    case 'spawn_choreography': {
      requireDoc()
      const spec = routineSpecFromParams(params)
      const x = flt(params, 'x') ?? 0
      const z = flt(params, 'z') ?? 0
      const headingDeg = flt(params, 'headingDeg') ?? 0
      s.spawnChoreography(spec, { x, z, heading: toRad(headingDeg) })
      const sel = useStore.getState().selection
      return {
        kind: spec.kind,
        staged: sel?.kind === 'entities' ? sel.entityIds.length : 0,
        entityIds: sel?.kind === 'entities' ? sel.entityIds : []
      }
    }

    case 'choreograph_entities': {
      requireDoc()
      const entityIds = strList(params, 'entityIds')
      if (entityIds.length === 0) {
        throw new Error('entityIds must be a non-empty array of person entity ids.')
      }
      const spec = routineSpecFromParams(params)
      const applied = s.choreographEntities(entityIds, spec)
      if (applied === 0) {
        throw new Error('No matching performers — choreography applies to people (person.* entities).')
      }
      return { kind: spec.kind, choreographed: applied }
    }

    case 'list_motion_presets': {
      const { MOTION_PRESETS } = await import('@engine/motions')
      const category = str(params, 'category')
      return MOTION_PRESETS.filter((m) => !category || m.category === category).map((m) => ({
        id: m.id,
        name: m.name,
        category: m.category,
        duration: m.duration
      }))
    }

    case 'import_scan': {
      requireDoc()
      const sourcePath = str(params, 'sourcePath') ?? str(params, 'path') ?? ''
      if (!sourcePath) {
        throw new Error('sourcePath is required — an absolute path to a .ply/.splat/.spz/.ksplat file.')
      }
      const before = new Set((s.scene()?.scans ?? []).map((sc) => sc.id))
      await s.importScan(sourcePath)
      const scan = (useStore.getState().scene()?.scans ?? []).find((sc) => !before.has(sc.id))
      if (!scan) {
        throw new Error('Scan import failed — check the file path and that the project has been saved.')
      }
      return { scan }
    }

    case 'set_scan_transform': {
      requireDoc()
      const scanId = str(params, 'scanId') ?? ''
      const scan = s.scene()?.scans?.find((sc) => sc.id === scanId)
      if (!scan) throw new Error(`No scan "${scanId}" — call get_state or import_scan.`)
      const patch: { position?: { x: number; y: number; z: number }; rotationY?: number; scale?: number } = {}
      const pos = params.position
      if (pos && typeof pos === 'object') {
        const pp = pos as Params
        patch.position = {
          x: flt(pp, 'x') ?? scan.position.x,
          y: flt(pp, 'y') ?? scan.position.y,
          z: flt(pp, 'z') ?? scan.position.z
        }
      }
      const rotationDeg = flt(params, 'rotationDeg')
      if (rotationDeg !== undefined) patch.rotationY = toRad(rotationDeg)
      const scale = flt(params, 'scale')
      if (scale !== undefined) patch.scale = scale
      const flipped = bool(params, 'flipped')
      if (flipped !== undefined) (patch as { flipped?: boolean }).flipped = flipped
      if (patch.position || patch.rotationY !== undefined || patch.scale !== undefined || flipped !== undefined) {
        s.updateScanTransform(scanId, patch)
      }
      const visible = bool(params, 'visible')
      if (visible !== undefined) s.setScanVisible(scanId, visible)
      const updated = useStore.getState().scene()?.scans?.find((sc) => sc.id === scanId)
      return { scan: updated }
    }

    case 'remove_scan': {
      requireDoc()
      const scanId = str(params, 'scanId') ?? ''
      if (!s.scene()?.scans?.some((sc) => sc.id === scanId)) {
        throw new Error(`No scan "${scanId}" — call get_state for scan ids.`)
      }
      s.removeScan(scanId)
      return { removed: scanId }
    }

    case 'snap_to_ground': {
      requireDoc()
      const entityId = str(params, 'entityId') ?? ''
      const scene = s.scene()
      if (!scene?.entities.some((e) => e.id === entityId)) {
        throw new Error(`No entity "${entityId}".`)
      }
      s.setSelection({ kind: 'entity', entityId })
      requireManager().snapSelectionToGround()
      return { snapped: entityId }
    }

    case 'set_time':
      requireDoc()
      s.setTime(Math.max(0, flt(params, 't') ?? 0))
      return { time: useStore.getState().time }

    case 'play':
      requireDoc()
      s.setTime(0)
      s.setPlaying(true)
      return { playing: true }

    case 'stop':
      s.setPlaying(false)
      return { playing: false }

    case 'screenshot': {
      requireDoc()
      if (params.preview480p !== undefined && typeof params.preview480p !== 'boolean') {
        throw new Error('preview480p must be a boolean.')
      }
      if (params.showLabels !== undefined && typeof params.showLabels !== 'boolean') {
        throw new Error('showLabels must be a boolean.')
      }
      const resolution = textParam(params, 'resolution') as ExportResolution | undefined
      if (resolution !== undefined && resolution !== 'auto' && resolution !== '720p' && resolution !== '1080p') {
        throw new Error('resolution must be auto, 720p, or 1080p.')
      }
      const activeShot = s.shot()
      const profile = getProfile(s.doc?.settings.defaultProfileId ?? 'seedance-2.5-marcos')
      const { width, height } = activeShot
        ? screenshotDims(profile, activeShot.aspect, {
            resolution,
            preview480p: bool(params, 'preview480p')
          })
        : { width: 960, height: 540 }
      const showLabels = bool(params, 'showLabels') ?? false
      // Rendered through the SHOT camera at the playhead in the shot's real aspect.
      const png = await renderStillPngForTest(s.time, width, height, showLabels)
      let binary = ''
      const bytes = new Uint8Array(png)
      for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]!)
      return { imageBase64: btoa(binary), width, height }
    }

    case 'set_reference': {
      requireDoc()
      const handoffVersion = flt(params, 'handoffVersion')
      if (handoffVersion !== undefined && handoffVersion !== 1) {
        throw new Error(`Unsupported Motion Previs handoffVersion ${handoffVersion}; Blockout supports version 1.`)
      }
      const videoPath = str(params, 'videoPath') ?? str(params, 'path') ?? ''
      if (!videoPath) throw new Error('videoPath is required.')
      const folder = useStore.getState().projectFolder
      if (!folder) throw new Error('No project folder — save the project first.')
      const mode = str(params, 'mode') === 'pip' ? 'pip' : 'ghost'
      const rawOpacity = flt(params, 'opacity')
      const opacity = rawOpacity === undefined ? 0.5 : Math.min(1, Math.max(0, rawOpacity))
      // Copy the external clip into the project's refs/ folder so it travels
      // with the project and can be served by relative path.
      const imported = await window.blockout.importReference(folder, videoPath)
      let attached = false
      s.mutate('agent: set reference', (doc) => {
        const scene = doc.scenes.find((sc) => sc.id === useStore.getState().sceneId)
        const shot = shotOrDraft(scene, useStore.getState().shotId)
        if (!shot) return
        shot.referenceVideo = { path: imported.relativePath, opacity, mode, timeOffset: 0 }
        attached = true
      })
      if (!attached) throw new Error('No active shot to attach the reference to.')
      return { attached: true, handoffVersion: 1, path: imported.relativePath, mode, opacity }
    }

    case 'list_presets':
      return await window.blockout.presetsList()

    case 'save_preset': {
      requireDoc()
      const name = str(params, 'name')
      if (!name) throw new Error('name is required.')
      await s.saveStagePreset(name)
      return { saved: name }
    }

    case 'apply_preset': {
      requireDoc()
      const id = str(params, 'id')
      if (!id) throw new Error('id is required — call list_presets.')
      await s.applyStagePreset(id)
      return { applied: id }
    }

    default:
      throw new Error(`Unknown action "${action}".`)
  }
}

async function runAction(action: string, params: unknown): Promise<unknown> {
  if (params !== undefined && (params === null || typeof params !== 'object' || Array.isArray(params))) {
    throw new Error('Tool arguments must be an object.')
  }
  const args = (params ?? {}) as Params
  const project = projectActions.has(action)
  const edit = editActions.has(action)
  if (project || edit) {
    if (exportBusy()) throw new Error('Editing is locked while an export is running.')
    if (projectOperation || (project && pendingEdits > 0)) throw new Error('Another project operation is in progress.')
  }
  if (shotActions.has(action)) requireShot()
  if (project) projectOperation = true
  if (edit) pendingEdits++
  try {
    return await execute(action, args)
  } finally {
    if (project) projectOperation = false
    if (edit) pendingEdits--
  }
}

export async function runControlAction(action: string, params: unknown): Promise<unknown> {
  return runAction(action, params)
}

/** Wire up control-invoke handling. Returns an unsubscribe for teardown. */
export function registerControlHandler(): () => void {
  return window.blockout.onControlInvoke((id, action, params) => {
    void (async () => {
      let result: ControlResult
      try {
        const data = await runAction(action, params)
        result = { ok: true, data }
      } catch (e) {
        result = { ok: false, error: (e as Error).message }
      }
      window.blockout.controlResult(id, result)
    })()
  })
}
