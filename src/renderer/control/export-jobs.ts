import { BUILTIN_PROFILES } from '@engine/profiles'
import { useStore } from '../store'
import { exportScene, exportShot, type ExportOptions, type ExportResult } from '../export/exporter'
import { getSceneManager } from '../export/scene-access'

type ExportAction = 'export_shot' | 'export_scene'
type JobStatus = 'running' | 'cancelling' | 'cancelled' | 'failed' | 'succeeded'

interface Job {
  jobId: string
  action: ExportAction
  signature: string
  projectId: string
  sceneId: string
  shotId: string | null
  status: JobStatus
  result?: ExportResult
  completion?: Promise<void>
}

const jobs = new Map<string, Job>()
let active: Job | undefined

export function exportBusy(): boolean {
  return !!active || useStore.getState().exportProgress.running
}

function describe(job: Job) {
  const progress = useStore.getState().exportProgress
  return {
    jobId: job.jobId,
    action: job.action,
    projectId: job.projectId,
    sceneId: job.sceneId,
    shotId: job.shotId,
    status: job.status,
    ...(active === job ? { progress: { frame: progress.frame, totalFrames: progress.totalFrames, label: progress.label } } : {}),
    ...(job.result ? { ...job.result, result: job.result } : {})
  }
}

const jobIdPattern = /^[A-Za-z0-9_.-]{1,128}$/

function existingJob(value: unknown): Job {
  if (typeof value !== 'string' || !jobIdPattern.test(value)) throw new Error('jobId is required and must be a valid job identifier.')
  const job = jobs.get(value)
  if (!job) throw new Error(`Unknown export jobId "${value}". Call list_export_jobs for recoverable jobs.`)
  return job
}

export function exportStatus(jobId: unknown) {
  return describe(existingJob(jobId))
}

export function listExportJobs() {
  return [...jobs.values()].reverse().map(describe)
}

export function cancelExportJob(jobId: unknown) {
  const job = existingJob(jobId)
  if (active === job && job.status === 'running') {
    job.status = 'cancelling'
    useStore.getState().setExportProgress({ cancelRequested: true })
  }
  return describe(job)
}

export async function startExportJob(action: ExportAction, params: Record<string, unknown>, mutationPending: boolean) {
  const { profileId = 'seedance-2.5-marcos', resolution = 'auto', passes: inputPasses, jobId, wait = false } = params
  if (typeof profileId !== 'string' || !BUILTIN_PROFILES.some((p) => p.id === profileId)) throw new Error('Unknown profileId.')
  if (resolution !== 'auto' && resolution !== '720p' && resolution !== '1080p') throw new Error('resolution must be auto, 720p, or 1080p.')
  if (typeof wait !== 'boolean') throw new Error('wait must be a boolean.')
  if (jobId !== undefined && (typeof jobId !== 'string' || !jobIdPattern.test(jobId))) throw new Error('jobId must contain 1–128 letters, digits, dots, underscores, or hyphens.')
  if (inputPasses !== undefined && (!inputPasses || typeof inputPasses !== 'object' || Array.isArray(inputPasses))) throw new Error('passes must be an object.')
  const raw = inputPasses as Record<string, unknown> | undefined
  for (const [key, value] of Object.entries(raw ?? {})) {
    if (!['clean', 'depth', 'normal'].includes(key) || typeof value !== 'boolean') throw new Error(`Invalid export pass setting: ${key}.`)
  }
  const passes = { clean: raw?.clean !== false, depth: raw?.depth === true, normal: raw?.normal === true }
  if (!Object.values(passes).some(Boolean)) throw new Error('Select at least one export pass.')
  if (action === 'export_scene' && !passes.clean) throw new Error('export_scene requires the clean pass for montage.')
  const options: ExportOptions = { profileId, resolution, passes, labels: 'off' }
  const signature = JSON.stringify([action, options])
  const existing = typeof jobId === 'string' ? jobs.get(jobId) : undefined
  if (existing) {
    if (existing.signature !== signature) throw new Error(`jobId "${jobId}" already belongs to a different export request.`)
    if (wait) await existing.completion
    return describe(existing)
  }
  if (mutationPending) throw new Error('A project edit is in progress. Retry the export after it completes.')
  if (exportBusy()) throw new Error('An export is already running. Call list_export_jobs to find it.')
  const s = useStore.getState(), scene = s.scene(), shot = s.shot()
  if (!s.doc || !s.projectFolder) throw new Error('No project open. Create or open a project before exporting.')
  if (!scene) throw new Error('No active scene to export.')
  if (action === 'export_shot' && !shot) throw new Error('No active shot to export.')
  if (action === 'export_scene') {
    if (!scene.shots.length) throw new Error('The active scene has no shots to export.')
    if (new Set(scene.shots.map((sh) => `${sh.aspect}@${sh.fps}`)).size !== 1) {
      throw new Error('All scene shots must have the same aspect and fps.')
    }
  }
  if (!getSceneManager()) throw new Error('Viewport not ready yet. Retry the export in a moment.')

  const job: Job = {
    jobId: typeof jobId === 'string' ? jobId : crypto.randomUUID(),
    action, signature, projectId: s.doc.id, sceneId: scene.id,
    shotId: action === 'export_shot' ? shot!.id : null,
    status: 'running'
  }
  jobs.set(job.jobId, job)
  active = job
  const finish = (result: ExportResult): void => {
    job.result = result
    job.status = result.ok ? 'succeeded' : result.error === 'cancelled' ? 'cancelled' : 'failed'
    active = undefined
  }
  job.completion = (action === 'export_scene' ? exportScene(options) : exportShot(options)).then(
    finish,
    (error: unknown) => finish({ ok: false, error: error instanceof Error ? error.message : String(error) })
  )
  if (wait) await job.completion
  return describe(job)
}
