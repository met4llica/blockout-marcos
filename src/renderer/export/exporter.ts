// Modified for cross-platform Windows support in 2026; see MODIFICATIONS.md.
/**
 * The Deliver pipeline. Exports are deterministic: the timeline is stepped
 * at exactly the shot's fps and every frame is rendered from the same
 * ShotEvaluator state used in playback, then piped as PNG to ffmpeg in the
 * main process. Output never depends on playback performance.
 */

import * as THREE from 'three'
import { ASPECT_RATIOS } from '@engine/camera'
import { MARCOS_REFERENCE_PURPOSE } from '@engine/prompt-marcos'
import { sceneFrameTiming, shotFrameTiming } from '@engine/frame-timing'
import { packageReadme, type PackageFile } from '@engine/package-readme'
import { toSrt, sceneCues, emptyReel, shotReelBrief, continuityAssignments, continuityReferencePurpose, MARCOS_GUIDES, MARCOS_STRIP_GUIDE, stripCellDims, stripSampleTimes } from '@engine/reel'
import { getProfile, BUILTIN_PROFILES, type GeneratorProfile } from '@engine/profiles'
import { ShotEvaluator } from '@engine/evaluate'
import type { ProjectDoc, Scene, Shot } from '@engine/types'
import { useStore } from '../store'
import { getSceneManager, type SceneManager } from './scene-access'
import { buildComfyWorkflow } from './comfy'
import { VARIANT_REVIEW_NOTES, VARIANT_REVIEW_SHEET, writeVariantReview } from './variant-review'
import { prepareShotExports, preflightError, type PreparedShot, type ShotPreflight } from './preflight'

/** 'auto' = the profile's native size; 720p/1080p pin the SHORT edge. */
export type ExportResolution = 'auto' | '720p' | '1080p'

export interface ExportOptions {
  profileId: string
  passes: { clean: boolean; depth: boolean; normal: boolean }
  labels: 'on' | 'stillsOnly' | 'off'
  resolution?: ExportResolution
}

interface SceneShotExport {
  packagePath: string
  frameOffset: number
  totalFrames: number
  prepared: PreparedShot
}

export interface ExportResult {
  ok: boolean
  packagePath?: string
  error?: string
  preflight?: ShotPreflight[]
}

import { sanitizeName as sanitize } from '@engine/strings'

function evenDim(n: number): number {
  const r = Math.round(n)
  return r % 2 === 0 ? r : r + 1
}

export function exportDims(
  profile: GeneratorProfile,
  aspect: keyof typeof ASPECT_RATIOS,
  resolution: ExportResolution = 'auto'
): {
  width: number
  height: number
} {
  const ratio = ASPECT_RATIOS[aspect]
  if (resolution !== 'auto') {
    // Pin the short edge (720p → 1280×720 at 16:9, 720×1280 at 9:16) —
    // Seedance only accepts 720p reference files.
    const short = resolution === '720p' ? 720 : 1080
    if (ratio >= 1) return { width: evenDim(short * ratio), height: short }
    return { width: short, height: evenDim(short / ratio) }
  }
  if (ratio >= 1) {
    const width = evenDim(profile.exportWidth)
    return { width, height: evenDim(width / ratio) }
  }
  // Portrait: cap the LONG edge at exportWidth.
  const height = evenDim(profile.exportWidth)
  return { width: evenDim(height * ratio), height }
}

export function screenshotDims(
  profile: GeneratorProfile,
  aspect: keyof typeof ASPECT_RATIOS,
  opts?: { resolution?: ExportResolution; preview480p?: boolean }
): { width: number; height: number } {
  if (opts?.preview480p) {
    const ratio = ASPECT_RATIOS[aspect]
    return { width: evenDim(480 * ratio), height: 480 }
  }
  return exportDims(profile, aspect, opts?.resolution ?? '720p')
}


let exportCanvas: HTMLCanvasElement | null = null
let exportRenderer: THREE.WebGLRenderer | null = null

function getExportRenderer(): { canvas: HTMLCanvasElement; renderer: THREE.WebGLRenderer } {
  if (!exportCanvas || !exportRenderer) {
    exportCanvas = document.createElement('canvas')
    exportRenderer = new THREE.WebGLRenderer({
      canvas: exportCanvas,
      antialias: true,
      preserveDrawingBuffer: true
    })
    exportRenderer.shadowMap.enabled = true
    exportRenderer.shadowMap.type = THREE.PCFSoftShadowMap
    exportRenderer.setPixelRatio(1)
  }
  return { canvas: exportCanvas, renderer: exportRenderer }
}

async function canvasPng(canvas: HTMLCanvasElement): Promise<ArrayBuffer> {
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
  if (!blob) throw new Error('PNG encode failed')
  return blob.arrayBuffer()
}

/** Wait for an ffmpeg job to close; resolves with exit code. */
function waitForClose(jobId: string): Promise<{ code: number; log: string }> {
  return new Promise((resolve) => {
    const off = window.blockout.onExportClosed((id, code, log) => {
      if (id === jobId) {
        off()
        resolve({ code, log })
      }
    })
  })
}

async function renderPassToMp4(
  manager: SceneManager,
  outPath: string,
  pass: 'clean' | 'depth' | 'normal',
  shot: Shot,
  width: number,
  height: number,
  showLabels: boolean,
  progress: (frame: number) => void,
  isCancelled: () => boolean
): Promise<{ ok: boolean; error?: string }> {
  const { canvas, renderer } = getExportRenderer()
  canvas.width = width
  canvas.height = height
  const { frameCount, lastFrameTime } = shotFrameTiming(shot)
  const jobId = `job-${Date.now()}-${pass}`
  // Subscribe before spawning so an immediate ENOENT/encoder failure cannot
  // race past the renderer and leave the export waiting forever.
  const closed = waitForClose(jobId)
  await window.blockout.exportBegin(jobId, outPath, {
    fps: shot.fps,
    width,
    height,
    framesExpected: frameCount
  })
  const gl = renderer.getContext()
  const pixels = new Uint8Array(width * height * 4)
  // Depth normalization range is fixed across the whole shot so the
  // gradient doesn't pump as subjects approach the camera.
  const depthRange = pass === 'depth' ? manager.computeShotDepthRange(lastFrameTime) : undefined
  for (let i = 0; i < frameCount; i++) {
    if (isCancelled()) {
      await window.blockout.exportCancel(jobId)
      return { ok: false, error: 'cancelled' }
    }
    const t = i / shot.fps
    manager.renderFrameAt(renderer, t, width, height, pass, { showLabels, depthRange })
    // Raw RGBA straight from the framebuffer — deterministic bytes, no
    // canvas PNG encode in the hot loop. ffmpeg vflips (GL is bottom-up).
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels)
    await window.blockout.exportFrame(jobId, pixels.slice().buffer)
    progress(i + 1)
    // Yield so the progress UI paints.
    if (i % 4 === 0) await new Promise((r) => setTimeout(r, 0))
  }
  await window.blockout.exportEnd(jobId)
  const { code, log } = await closed
  if (code !== 0) return { ok: false, error: `ffmpeg exited ${code}: ${log.slice(-500)}` }
  return { ok: true }
}

function buildMetadata(scene: Scene, shot: Shot, profile: GeneratorProfile): string {
  const evaluator = new ShotEvaluator(scene, shot)
  const take = scene.blocking.find((b) => b.id === shot.blockingTakeId)
  const meta = {
    generator: { app: 'Blockout', schema: 1 },
    profile: { id: profile.id, name: profile.name },
    shot: {
      name: shot.name,
      requestedDuration: shot.duration,
      ...shotFrameTiming(shot),
      fps: shot.fps,
      aspect: shot.aspect,
      id: shot.id,
      blockingTakeId: shot.blockingTakeId,
      environment: shot.environment ?? scene.environment,
      sensor: shot.camera.sensorId,
      rig: shot.camera.rig,
      rigIntensity: shot.camera.rigIntensity,
      seed: shot.camera.seed
    },
    cameraMarks: [...shot.camera.marks]
      .sort((a, b) => a.time - b.time)
      .map((m, i) => ({
        index: i + 1,
        time: m.time,
        hold: m.hold,
        position: m.position,
        panDeg: (m.pan * 180) / Math.PI,
        tiltDeg: (m.tilt * 180) / Math.PI,
        focalLength: m.focalLength,
        focusDistance: m.focusDistance ?? null
      })),
    subjects: (take?.tracks ?? []).map((track) => {
      const entity = scene.entities.find((e) => e.id === track.entityId)
      return {
        name: entity?.label?.text || entity?.name || track.entityId,
        asset: entity?.assetId,
        labelColor: entity?.label?.color ?? null,
        marks: [...track.marks]
          .sort((a, b) => a.time - b.time)
          .map((m, i) => ({
            index: i + 1,
            time: m.time,
            hold: m.hold,
            position: m.position,
            gait: m.gait
          }))
      }
    }),
    warnings: evaluator.warnings().map((w) => ({
      subject: w.entityName,
      issue: w.verdict.kind,
      impliedSpeedMs: Math.round(w.verdict.impliedSpeed * 10) / 10,
      suggestion: w.verdict.suggestion
    }))
  }
  return JSON.stringify(meta, null, 2) + '\n'
}

/**
 * Test hook: render one clean frame at time t and return the PNG bytes.
 * The smoke test calls this twice and asserts byte-identical output — the
 * cheap, strong check that state(t) rendering is deterministic.
 */
export async function renderStillPngForTest(
  t: number,
  width = 320,
  height = 180,
  showLabels = true
): Promise<ArrayBuffer> {
  const manager = getSceneManager()
  if (!manager) throw new Error('no scene manager')
  await manager.waitForModels()
  const { canvas, renderer } = getExportRenderer()
  canvas.width = width
  canvas.height = height
  manager.renderFrameAt(renderer, t, width, height, 'clean', { showLabels })
  return canvasPng(canvas)
}

/** Raw-pixel variant for the determinism diagnostic. */
export function renderRawForTest(t: number, width = 320, height = 180, doubleRender = false): number[] {
  const manager = getSceneManager()
  if (!manager) throw new Error('no scene manager')
  const { canvas, renderer } = getExportRenderer()
  canvas.width = width
  canvas.height = height
  manager.renderFrameAt(renderer, t, width, height, 'clean', { showLabels: true })
  if (doubleRender) manager.renderFrameAt(renderer, t, width, height, 'clean', { showLabels: true })
  const gl = renderer.getContext()
  const px = new Uint8Array(width * height * 4)
  gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, px)
  return Array.from(px)
}

export async function exportShot(opts: ExportOptions): Promise<ExportResult> {
  return exportShotPackage(opts)
}

async function exportShotPackage(opts: ExportOptions, sceneJob?: SceneShotExport): Promise<ExportResult> {
  const s = useStore.getState()
  const doc = s.doc
  const scene = s.scene()
  const shot = s.shot()
  const folder = s.projectFolder
  const manager = getSceneManager()
  if (!doc || !scene || !shot || !folder || !manager) {
    const missing = !doc
      ? 'no project open'
      : !scene || !shot
        ? 'no shot selected'
        : !folder
          ? 'project has no folder'
          : 'viewport not ready'
    return { ok: false, error: `Cannot export: ${missing}.` }
  }
  if (s.exportProgress.running && !sceneJob) {
    return { ok: false, error: 'An export is already running.' }
  }
  const profile = getProfile(opts.profileId)
  const marcos = profile.id === 'seedance-2.5-marcos'
  const timing = shotFrameTiming(shot)
  const { width, height } = exportDims(profile, shot.aspect, opts.resolution ?? 'auto')

  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const pkg = sceneJob?.packagePath ?? `${folder}/exports/${sanitize(scene.name)}/Shot-${sanitize(shot.name)}/export-${stamp}`

  const passes: ('clean' | 'depth' | 'normal')[] = []
  if (opts.passes.clean) passes.push('clean')
  if (opts.passes.depth) passes.push('depth')
  if (opts.passes.normal) passes.push('normal')
  const totalFrames = timing.frameCount * passes.length
  const files: PackageFile[] = []
  const write = async (path: string, data: ArrayBuffer | string, purpose: string): Promise<void> => {
    await window.blockout.exportWriteFile(`${pkg}/${path}`, data)
    files.push({ path, purpose })
  }

  s.setExportProgress({
    running: true,
    label: `Checking ${shot.name}…`,
    frame: sceneJob?.frameOffset ?? 0,
    totalFrames: sceneJob?.totalFrames ?? totalFrames,
    ...(sceneJob ? {} : { cancelRequested: false }),
    error: undefined
  })
  const isCancelled = (): boolean => useStore.getState().exportProgress.cancelRequested
  const setProgress = (error?: string): void => {
    if (!sceneJob) s.setExportProgress({ running: false, error, lastPackagePath: error ? undefined : pkg })
  }

  manager.suspendLive = true
  try {
    await manager.waitForModels()
    const prepared = sceneJob?.prepared ?? (await prepareShotExports(scene, [shot], profile, opts.passes.clean, folder))[0]!
    const preflight = [prepared.report]
    if (isCancelled()) return { ok: false, error: 'cancelled', preflight }
    const invalid = preflightError(preflight)
    if (invalid) {
      setProgress(invalid)
      return { ok: false, error: invalid, preflight }
    }
    await write('preflight.json', JSON.stringify(prepared.report, null, 2), 'Profile and reference checks, including editable placeholders.')
    let done = 0
    let depthVideo: string | undefined
    for (const pass of passes) {
      const suffix = pass === 'clean' ? 'reference' : pass
      const path = pass === 'clean' ? prepared.cleanVideo! : `${sanitize(shot.name)}_${suffix}.mp4`
      const result = await renderPassToMp4(
        manager,
        `${pkg}/${path}`,
        pass,
        shot,
        width,
        height,
        opts.labels === 'on',
        (f) => {
          s.setExportProgress({ frame: (sceneJob?.frameOffset ?? 0) + done + f, label: `Rendering ${shot.name} / ${suffix}…` })
        },
        isCancelled
      )
      if (!result.ok) {
        setProgress(result.error)
        return { ok: false, error: result.error }
      }
      if (pass === 'depth') depthVideo = path
      const purpose = pass === 'clean' ? marcos ? `Attach as @Video1 for ${MARCOS_REFERENCE_PURPOSE}.` : 'Clean motion reference.' : `${pass === 'depth' ? 'Depth' : 'Surface normal'} pass for structural conditioning.`
      files.push({ path, purpose })
      done += timing.frameCount
    }

    // --- Stills: every camera mark + first/last frame
    s.setExportProgress({ label: 'Rendering stills…' })
    const { canvas, renderer } = getExportRenderer()
    canvas.width = width
    canvas.height = height
    const stillLabels = opts.labels !== 'off'
    const stillTimes: { name: string; t: number }[] = [
      { name: 'first', t: 0 },
      { name: 'last', t: timing.lastFrameTime },
      ...[...shot.camera.marks]
        .sort((a, b) => a.time - b.time)
        .map((m, i) => ({ name: `mark-${i + 1}`, t: m.time }))
    ]
    for (const { name, t } of stillTimes) {
      if (isCancelled()) return { ok: false, error: 'cancelled' }
      const edge = name === 'first' || name === 'last' ? name : undefined
      manager.renderFrameAt(renderer, t, width, height, 'clean', { showLabels: marcos && edge ? opts.labels === 'on' : stillLabels })
      const png = await canvasPng(canvas)
      if (marcos && edge) await write(MARCOS_GUIDES[edge], png, `${edge === 'first' ? 'First' : 'Last'} frame guide for composition and subject placement.`)
      await write(`stills/${sanitize(shot.name)}_${name}.png`, png, `Composition at ${edge ? `the ${edge} exported frame` : `camera ${name.replace('-', ' ')}`}.`)
    }

    // --- Top-down blocking diagram
    manager.renderTopDown(renderer, 1600, 1600)
    await write(`stills/${sanitize(shot.name)}_topdown.png`, await canvasPng(canvas), 'Top-down blocking diagram.')

    if (marcos) {
      const stripTimes = stripSampleTimes(scene, shot, 6)
      const cell = stripCellDims(shot.aspect)
      const pad = 6, captionH = 34
      const stripCanvas = document.createElement('canvas')
      stripCanvas.width = stripTimes.length * cell.width + (stripTimes.length - 1) * pad
      stripCanvas.height = cell.height + captionH
      const stripCtx = stripCanvas.getContext('2d')!
      stripCtx.fillStyle = '#141416'
      stripCtx.fillRect(0, 0, stripCanvas.width, stripCanvas.height)
      canvas.width = cell.width
      canvas.height = cell.height
      for (const [col, t] of stripTimes.entries()) {
        if (isCancelled()) return { ok: false, error: 'cancelled' }
        manager.renderFrameAt(renderer, t, cell.width, cell.height, 'clean', { showLabels: opts.labels === 'on' })
        const x = col * (cell.width + pad)
        stripCtx.drawImage(canvas, x, 0, cell.width, cell.height)
        stripCtx.fillStyle = '#ececf1'
        stripCtx.font = '600 14px sans-serif'
        stripCtx.fillText(`${t.toFixed(2)}s · f${Math.round(t * shot.fps)}`, x + 8, cell.height + 22)
      }
      const stripBlob = await new Promise<Blob | null>(r => stripCanvas.toBlob(r, 'image/jpeg', 0.92))
      if (!stripBlob) throw new Error('480p strip guide encoding failed.')
      await write(
        MARCOS_STRIP_GUIDE,
        await stripBlob.arrayBuffer(),
        `6-frame 480p temporal control strip (${cell.width}x${cell.height} per cell) with timestamps.`
      )

      const reel = shotReelBrief(scene, shot)
      await write('textos.srt', toSrt(reel.texts, timing.duration), 'Timed on-screen text.')
      await write('locucion.srt', toSrt(reel.voice, timing.duration), 'Timed voiceover text.')
      await write('reel-brief.json', JSON.stringify({ shot: shot.name, duration: timing.duration, ...reel }, null, 2), 'Reel hook, text and audio with shot-relative timing.')
      const copied = new Map<string, PackageFile>()
      for (const ref of continuityAssignments(scene, shot)) {
        const purpose = `Attach as ${ref.tag} for ${continuityReferencePurpose(ref)}.`
        const existing = copied.get(ref.path)
        if (existing) {
          existing.purpose += ` ${purpose}`
          continue
        }
        let data: ArrayBuffer
        try {
          data = await window.blockout.readProjectFile(folder, ref.path)
        } catch {
          throw new Error(`Cannot read continuity reference ${ref.path} (${ref.tag}). Reattach the image and retry the export.`)
        }
        await write(ref.path, data, purpose)
        copied.set(ref.path, files.at(-1)!)
      }
      await write('prompt_imagen.txt', prepared.imagePrompt!, 'Prompt for the first and last frame guides.')
    }
    // --- Prompt, metadata, ComfyUI workflow
    const { prompt } = prepared
    await write('prompt.txt', prompt + '\n', `Video prompt for ${profile.name}.`)
    await write('metadata.json', buildMetadata(scene, shot, profile), 'Machine-readable marks, lenses and exported frame timing.')
    if (depthVideo && (profile.refModes.includes('depthVideo') || profile.id.startsWith('wan') || profile.id.startsWith('ltx'))) {
      await write('comfyui-workflow.json', buildComfyWorkflow(profile, shot, depthVideo, prompt), `ComfyUI workflow using ${depthVideo}.`)
    }
    await window.blockout.exportWriteFile(
      `${pkg}/README.txt`,
      packageReadme(`Blockout export — ${scene.name} / Shot ${shot.name}\nTarget: ${profile.name} (${profile.vendor})`, files)
    )

    const cancelled = isCancelled()
    setProgress(cancelled ? 'cancelled' : undefined)
    if (cancelled) return { ok: false, error: 'cancelled' }
    return { ok: true, packagePath: pkg, preflight }
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e)
    setProgress(error)
    return { ok: false, error }
  } finally {
    if (isCancelled()) setProgress('cancelled')
    manager.suspendLive = false
  }
}

/**
 * Export ONE frame — the playhead — as a full-quality still PNG. For pulling
 * specific reference frames (a key pose, the moment of impact) without
 * rendering the whole shot.
 */
export async function exportStillAtPlayhead(
  profileId: string,
  resolution: ExportResolution = 'auto',
  showLabels = true
): Promise<ExportResult> {
  const s = useStore.getState()
  const scene = s.scene()
  const shot = s.shot()
  const folder = s.projectFolder
  const manager = getSceneManager()
  if (!scene || !shot || !folder || !manager) {
    return { ok: false, error: 'Open a project and select a shot first.' }
  }
  const t = s.time
  const { width, height } = exportDims(getProfile(profileId), shot.aspect, resolution)
  const { canvas, renderer } = getExportRenderer()
  canvas.width = width
  canvas.height = height
  manager.suspendLive = true
  try {
    await manager.waitForModels()
    manager.renderFrameAt(renderer, t, width, height, 'clean', { showLabels })
    const png = await canvasPng(canvas)
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')
    const out = `${folder}/exports/${sanitize(scene.name)}/Shot-${sanitize(shot.name)}/frames/${sanitize(shot.name)}_${t.toFixed(2)}s_${stamp}.png`
    await window.blockout.exportWriteFile(out, png)
    s.setExportProgress({ lastPackagePath: out })
    return { ok: true, packagePath: out }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  } finally {
    manager.suspendLive = false
  }
}

/** Export every shot in the scene in order and stitch an animatic. */
export async function exportAnimatic(
  profileId: string,
  resolution: ExportResolution = 'auto'
): Promise<ExportResult> {
  const s = useStore.getState()
  const scene = s.scene()
  const folder = s.projectFolder
  const manager = getSceneManager()
  if (!scene || !folder || !manager) return { ok: false, error: 'No scene.' }
  // Stream-copy concat requires uniform codec parameters — mixed aspects or
  // frame rates would produce a file most players choke on.
  const formats = new Set(scene.shots.map((sh) => `${sh.aspect}@${sh.fps}`))
  if (formats.size > 1) {
    return {
      ok: false,
      error: `Shots mix formats (${[...formats].join(', ')}) — set every shot in the scene to the same aspect and fps before exporting an animatic.`
    }
  }
  const originalShot = s.shotId

  const clips: string[] = []
  for (const shot of scene.shots) {
    s.selectShot(shot.id)
    await manager.syncNow()
    const res = await exportShot({
      profileId,
      passes: { clean: true, depth: false, normal: false },
      labels: 'off',
      resolution
    })
    if (!res.ok || !res.packagePath) {
      if (originalShot) {
        s.selectShot(originalShot)
        await manager.syncNow()
      }
      return { ok: false, error: res.error ?? 'shot export failed' }
    }
    clips.push(`${res.packagePath}/${profileId === 'seedance-2.5-marcos' ? 'reference' : `${sanitize(shot.name)}_reference`}.mp4`)
  }
  if (originalShot) {
    s.selectShot(originalShot)
    await manager.syncNow()
  }

  const out = `${folder}/exports/${sanitize(scene.name)}/animatic.mp4`
  const concat = await window.blockout.exportConcat(out, clips)
  if (!concat.ok) return { ok: false, error: concat.error }
  s.setExportProgress({ running: false, lastPackagePath: out })
  return { ok: true, packagePath: out }
}

/** Export a self-contained ordered scene package, preserving editor selection. */
export async function exportScene(opts: ExportOptions): Promise<ExportResult> {
  const s = useStore.getState(), scene = s.scene(), manager = getSceneManager()
  if (!scene?.shots.length || !s.projectFolder || !manager) return { ok: false, error: 'No scene or viewport.' }
  if (s.exportProgress.running) return { ok: false, error: 'An export is already running.' }
  if (!opts.passes.clean) return { ok: false, error: 'Scene montage requires clean video.' }
  if (new Set(scene.shots.map((sh) => `${sh.aspect}@${sh.fps}`)).size !== 1) return { ok: false, error: 'All scene shots must have the same aspect and fps.' }
  const root = `${s.projectFolder}/exports/${sanitize(scene.name)}/scene-${new Date().toISOString().replace(/[:.]/g, '-')}`
  const originalShot = s.shotId, originalTime = s.time, originalPlaying = s.playing
  const clips: string[] = []
  const timeline = sceneFrameTiming(scene.shots)
  const entries = timeline.shots.map(({ shot, ...timing }, i) => ({
    id: shot.id,
    name: shot.name,
    folder: `${String(i + 1).padStart(2, '0')}-${sanitize(shot.name)}`,
    ...timing
  }))
  const sheet = document.createElement('canvas')
  const cellW = 540, cellH = Math.round(cellW / ASPECT_RATIOS[scene.shots[0]!.aspect]), captionH = 40
  sheet.width = cellW * 2
  sheet.height = Math.max(1, scene.shots.length - 1) * (cellH + captionH)
  const ctx = sheet.getContext('2d')!
  ctx.fillStyle = '#171717'; ctx.fillRect(0, 0, sheet.width, sheet.height)
  const passCount = Object.values(opts.passes).filter(Boolean).length
  const totalFrames = entries.reduce((sum, entry) => sum + entry.frameCount, 0) * passCount
  let frameOffset = 0
  let error: string | undefined
  const checkCancelled = (): void => {
    if (useStore.getState().exportProgress.cancelRequested) throw new Error('cancelled')
  }
  s.setExportProgress({ running: true, cancelRequested: false, frame: 0, totalFrames, label: 'Checking scene…', error: undefined })
  try {
    const profile = getProfile(opts.profileId)
    const prepared = await prepareShotExports(scene, scene.shots, profile, opts.passes.clean, s.projectFolder)
    const preflight = prepared.map(shot => shot.report)
    checkCancelled()
    const invalid = preflightError(preflight)
    if (invalid) {
      error = invalid
      return { ok: false, error, preflight }
    }
    await window.blockout.exportWriteFile(`${root}/preflight.json`, JSON.stringify(preflight, null, 2))
    for (let i = 0; i < scene.shots.length; i++) {
      const shot = scene.shots[i]!, entry = entries[i]!
      const { folder, lastFrameTime } = entry
      useStore.setState({ shotId: shot.id, time: 0, playing: false })
      await manager.syncNow()
      checkCancelled()
      const res = await exportShotPackage(opts, { packagePath: `${root}/${folder}`, totalFrames, frameOffset, prepared: prepared[i]! })
      if (!res.ok) throw new Error(res.error)
      frameOffset += entry.frameCount * passCount
      checkCancelled()
      const video = prepared[i]!.cleanVideo!
      clips.push(`${root}/${folder}/${video}`)
      const { canvas, renderer } = getExportRenderer()
      for (const edge of ['first', 'last'] as const) {
        if ((edge === 'first' && i === 0) || (edge === 'last' && i === scene.shots.length - 1)) continue
        const row = edge === 'last' ? i : i - 1, col = edge === 'last' ? 0 : 1
        const t = edge === 'last' ? lastFrameTime : 0
        manager.renderFrameAt(renderer, t, cellW, cellH, 'clean', { showLabels: opts.labels === 'on' })
        ctx.drawImage(canvas, col * cellW, row * (cellH + captionH), cellW, cellH)
        ctx.fillStyle = '#ffffff'; ctx.font = '22px sans-serif'
        ctx.fillText(`${shot.name} / ${edge} / ${t.toFixed(2)} s`, col * cellW + 12, row * (cellH + captionH) + cellH + 28)
      }
    }
    s.setExportProgress({ label: 'Writing montage…' })
    const concat = await window.blockout.exportConcat(`${root}/montaje.mp4`, clips, entries.map(entry => entry.duration))
    checkCancelled()
    if (!concat.ok) throw new Error(concat.error)
    if (scene.shots.length === 1) {
      ctx.fillStyle = '#ffffff'; ctx.font = '22px sans-serif'; ctx.fillText('One shot: no cuts.', 20, 40)
    }
    const blob = await new Promise<Blob | null>((r) => sheet.toBlob(r, 'image/jpeg', 0.93))
    if (!blob) throw new Error('Cut sheet encoding failed.')
    await window.blockout.exportWriteFile(`${root}/empalmes.jpg`, await blob.arrayBuffer())
    s.setExportProgress({ label: 'Reviewing selected variants…' })
    await writeVariantReview(root, s.projectFolder, scene.shots, sheet, cellW, cellH, captionH, checkCancelled)
    const { duration } = timeline
    const texts = sceneCues(scene, 'texts'), voice = sceneCues(scene, 'voice')
    const reel = { ...(scene.reel ?? emptyReel()), texts, voice }
    const brief = {
      scene: scene.name, duration, ...reel,
      shots: timeline.shots.map(({ shot, offset, duration }) => ({ id: shot.id, name: shot.name, offset, duration, ...shotReelBrief(scene, shot) }))
    }
    await window.blockout.exportWriteFile(`${root}/textos.srt`, toSrt(texts, duration))
    await window.blockout.exportWriteFile(`${root}/locucion.srt`, toSrt(voice, duration))
    await window.blockout.exportWriteFile(`${root}/reel-brief.json`, JSON.stringify(brief, null, 2))
    await window.blockout.exportWriteFile(`${root}/manifest.json`, JSON.stringify({
      scene: scene.name, duration, fps: scene.shots[0]!.fps, shots: entries,
      reel: { hook: reel.hook, brief: 'reel-brief.json' },
      variantReview: { sheet: VARIANT_REVIEW_SHEET, notes: VARIANT_REVIEW_NOTES },
      preflight: 'preflight.json'
    }, null, 2))
    await window.blockout.exportWriteFile(`${root}/README.txt`, packageReadme(`Blockout scene export — ${scene.name}`, [
      { path: 'montaje.mp4', purpose: 'Ordered montage of exported shot references.' },
      { path: 'empalmes.jpg', purpose: 'Adjacent last and first frames at each cut.' },
      { path: VARIANT_REVIEW_SHEET, purpose: 'Sketch and selected generated clip frames at each cut.' },
      { path: VARIANT_REVIEW_NOTES, purpose: 'Selected variants, unavailable edges and notes for each cut.' },
      { path: 'textos.srt', purpose: 'Timed on-screen text for the montage.' },
      { path: 'locucion.srt', purpose: 'Timed voiceover text for the montage.' },
      { path: 'reel-brief.json', purpose: 'Reel hook, on-screen text and audio direction for the scene and each shot.' },
      { path: 'preflight.json', purpose: 'Profile, project reference and prompt placeholder checks for every shot.' },
      { path: 'manifest.json', purpose: 'Shot order, frame timing and offsets in the montage.' },
      ...entries.map(entry => ({ path: `${entry.folder}/README.txt`, purpose: `Package contents and attachment roles for ${entry.name}.` }))
    ]))
    checkCancelled()
    s.setExportProgress({ lastPackagePath: root })
    return { ok: true, packagePath: root, preflight }
  } catch (e) {
    error = e instanceof Error ? e.message : String(e)
    return { ok: false, packagePath: root, error }
  } finally {
    useStore.setState({ shotId: originalShot, time: originalTime, playing: originalPlaying })
    s.setExportProgress({ running: false, error })
  }
}

/** Contact sheet: first frame of every shot in a grid PNG. */
export async function exportContactSheet(): Promise<ExportResult> {
  const s = useStore.getState()
  const scene = s.scene()
  const folder = s.projectFolder
  const manager = getSceneManager()
  if (!scene || !folder || !manager) return { ok: false, error: 'No scene.' }
  await manager.waitForModels()
  const originalShot = s.shotId

  const cell = { w: 640, h: 360 }
  const cols = Math.min(3, Math.max(1, scene.shots.length))
  const rows = Math.ceil(scene.shots.length / cols)
  const pad = 24
  const captionH = 44
  const sheet = document.createElement('canvas')
  sheet.width = cols * cell.w + (cols + 1) * pad
  sheet.height = rows * (cell.h + captionH) + (rows + 1) * pad + 60
  const ctx = sheet.getContext('2d')!
  ctx.fillStyle = '#111113'
  ctx.fillRect(0, 0, sheet.width, sheet.height)
  ctx.fillStyle = '#ececf1'
  ctx.font = 'bold 28px -apple-system, sans-serif'
  ctx.fillText(`${scene.name} — contact sheet`, pad, 42)

  const { canvas, renderer } = getExportRenderer()
  canvas.width = cell.w
  canvas.height = cell.h

  for (let i = 0; i < scene.shots.length; i++) {
    const shot = scene.shots[i]!
    s.selectShot(shot.id)
    await manager.syncNow()
    // Render at the shot's own aspect, contain-fit into the cell — a 9:16
    // shot must show its real framing, not a 16:9 crop of it.
    const ratio = ASPECT_RATIOS[shot.aspect]
    let tw = cell.w
    let th = Math.round(cell.w / ratio)
    if (th > cell.h) {
      th = cell.h
      tw = Math.round(cell.h * ratio)
    }
    canvas.width = tw
    canvas.height = th
    manager.renderFrameAt(renderer, 0, tw, th, 'clean', { showLabels: true })
    const col = i % cols
    const row = Math.floor(i / cols)
    const cellX = pad + col * (cell.w + pad)
    const cellY = 60 + pad + row * (cell.h + captionH + pad)
    ctx.drawImage(canvas, cellX + Math.floor((cell.w - tw) / 2), cellY + Math.floor((cell.h - th) / 2))
    ctx.fillStyle = '#9b9ba6'
    ctx.font = '600 16px -apple-system, sans-serif'
    const lens = [...shot.camera.marks].sort((a, b) => a.time - b.time)[0]?.focalLength ?? 35
    ctx.fillText(
      `${shot.name} · ${Math.round(lens)}mm · ${shot.duration.toFixed(1)}s · ${shot.aspect}`,
      cellX,
      cellY + cell.h + 26
    )
  }
  if (originalShot) {
    s.selectShot(originalShot)
    await manager.syncNow()
  }

  const blob = await new Promise<Blob | null>((r) => sheet.toBlob(r, 'image/png'))
  if (!blob) return { ok: false, error: 'PNG encode failed' }
  const out = `${folder}/exports/${sanitize(scene.name)}/contact-sheet.png`
  await window.blockout.exportWriteFile(out, await blob.arrayBuffer())
  return { ok: true, packagePath: out }
}

export { BUILTIN_PROFILES }
export type { ProjectDoc }
