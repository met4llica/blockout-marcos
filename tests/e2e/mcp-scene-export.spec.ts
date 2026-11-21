import { _electron as electron, expect, test } from '@playwright/test'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { createProject, createShot, serializeProject } from '../../src/engine/schema'

interface Job {
  jobId: string
  status: string
  packagePath?: string
  result?: { ok: boolean; error?: string; preflight?: { shot: string; errors: string[]; warnings: string[] }[] }
  progress?: { frame: number; totalFrames: number }
}

interface ShotState {
  id: string
  blockingTakeId: string
  environment: unknown
  evaluated: {
    entities: { entityId: string; position: { x: number }; heading: number; joints?: Record<string, number> }[]
    camera: unknown
  }
}

function connect(configDir: string) {
  const child = spawn(process.execPath, ['mcp/blockout-mcp.mjs'], {
    env: { ...process.env, BLOCKOUT_CONFIG_DIR: configDir }, stdio: ['pipe', 'pipe', 'ignore']
  })
  const lines = createInterface({ input: child.stdout })
  let id = 0
  const outstanding = new Map<number, (result: { content: { text: string }[]; isError?: boolean }) => void>()
  lines.on('line', (line) => {
    const message = JSON.parse(line)
    outstanding.get(message.id)?.(message.result)
  })
  async function call<T = unknown>(name: string, args: object = {}, timeout = 15_000): Promise<T> {
    const requestId = ++id
    return await new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        outstanding.delete(requestId)
        reject(new Error(`MCP client timeout for ${name}`))
      }, timeout)
      outstanding.set(requestId, (result) => {
        clearTimeout(timer)
        outstanding.delete(requestId)
        const reply = JSON.parse(result.content[0]!.text)
        if (result.isError) reject(new Error(reply.error))
        else resolve(reply.data)
      })
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: requestId, method: 'tools/call', params: { name, arguments: args } }) + '\n')
    })
  }
  return { call, close: () => { lines.close(); child.kill() } }
}

function probe(path: string) {
  const json = execFileSync(process.env.BLOCKOUT_FFPROBE || 'ffprobe', [
    '-v', 'error', '-select_streams', 'v:0', '-count_frames',
    '-show_entries', 'stream=width,height,nb_read_frames,duration,r_frame_rate', '-of', 'json', path
  ], { encoding: 'utf8' })
  return JSON.parse(json).streams[0]
}

const read = (dir: string, name: string) => readFileSync(join(dir, name), 'utf8')
const digest = (dir: string, name: string) => createHash('sha256').update(readFileSync(join(dir, name))).digest('hex')

test('three vertical continuation shots through the MCP stdio bridge', async () => {
  test.setTimeout(300_000)
  const parent = process.env.BLOCKOUT_E2E_ROOT || tmpdir()
  mkdirSync(parent, { recursive: true })
  const root = mkdtempSync(join(parent, 'blockout-mcp-scene-'))
  const config = join(root, 'config')
  const path = join(root, 'Vertical.blockout')
  const app = await electron.launch({ args: ['out/main/index.js'], env: { ...process.env, BLOCKOUT_CONFIG_DIR: config } })
  const bridge = connect(config)
  const { call } = bridge
  const shot = async () => (await call<{ shot: ShotState }>('get_state')).shot
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await expect.poll(() => existsSync(join(config, 'control.json'))).toBe(true)
    await expect(call('add_camera_mark')).rejects.toThrow('No project open')

    // A valid older project with an empty scene exercises missing-shot errors.
    const emptyPath = join(root, 'Empty.blockout')
    const empty = createProject('Empty')
    empty.scenes[0]!.shots = []
    mkdirSync(emptyPath)
    writeFileSync(join(emptyPath, 'project.json'), serializeProject(empty))
    await call('open_project', { path: emptyPath })
    await expect(call('add_camera_mark')).rejects.toThrow('No active shot')
    await expect(call('export_scene')).rejects.toThrow('no shots')
    await expect(call('create_project', { path: 'relative.blockout' })).rejects.toThrow('absolute .blockout')

    const invalidPath = join(root, 'Invalid.blockout')
    const invalidScene = createProject('Invalid')
    const scene = invalidScene.scenes[0]!
    Object.assign(scene.shots[0]!, { name: 'Too long', duration: 12, aspect: '1:1' })
    const missing = createShot(scene, 'Missing image')
    missing.aspect = '1:1'
    missing.continuityIds = ['card']
    scene.continuity = [{ id: 'card', role: 'location', notes: '', images: ['assets/missing.png'] }]
    scene.shots.push(missing)
    mkdirSync(invalidPath)
    writeFileSync(join(invalidPath, 'project.json'), serializeProject(invalidScene))
    await call('open_project', { path: invalidPath })
    const rejected = await call<Job>('export_scene', { profileId: 'veo-3.1', wait: true })
    expect(rejected.status).toBe('failed')
    expect(rejected.result?.preflight).toMatchObject([
      { shot: 'Too long', errors: expect.arrayContaining([expect.stringContaining('Aspect 1:1'), expect.stringContaining('8 s limit')]) },
      { shot: 'Missing image', errors: expect.arrayContaining([expect.stringContaining('assets/missing.png')]) }
    ])
    expect(existsSync(join(invalidPath, 'exports'))).toBe(false)

    await call('create_project', { path, name: 'Vertical' })
    const t1 = (await shot()).id
    await expect(call('create_project', { path })).rejects.toThrow('already exists')
    await call('set_shot', { name: 'Arrival', duration: 4.6, fps: 24, aspect: '9:16', lighting: 'goldenHour' })
    await expect(call('set_shot', { fps: 60 })).rejects.toThrow('fps must be')
    await expect(call('set_shot', { aspect: '5:7' })).rejects.toThrow('aspect must be')
    await expect(call('add_camera_mark', { time: 5 })).rejects.toThrow('shot duration')
    const { entityId: actor } = await call<{ entityId: string }>('add_entity', { assetId: 'person.man', x: 0, z: -2, label: 'Lead' })
    const { entityId: prop } = await call<{ entityId: string }>('add_entity', { assetId: 'prop.bottle', x: 0.7, z: -2, label: 'Bottle' })
    const { markId: cameraMark } = await call<{ markId: string }>('add_camera_mark', { time: 0, x: 0.25, y: 1.1, z: 2, panDeg: 0, tiltDeg: 0, focalLength: 35 })
    const { markId: actorMark } = await call<{ markId: string }>('add_actor_mark', { entityId: actor, time: 0, x: 0, z: -2, gait: 'gesture', joints: { headY: 0.2 } })
    await call('update_actor_mark', { entityId: actor, markId: actorMark, arriveHeadingDeg: 20, hold: 0.3, joints: { headY: 0.35 } })
    await call('update_camera_mark', { markId: cameraMark, rollDeg: 5, hold: 0.25 })
    await call('delete_actor_mark', { entityId: actor, markId: actorMark })
    expect(await call('undo')).toEqual({ undone: true })
    await call('delete_camera_mark', { markId: cameraMark })
    expect(await call('undo')).toEqual({ undone: true })
    const reference = join(root, 'identity.png')
    writeFileSync(reference, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/pfoAAAAASUVORK5CYII=', 'base64'))
    const { cardId } = await call<{ cardId: string }>('import_continuity_reference', {
      sourcePath: reference, role: 'identity', entityId: actor, assign: false
    })
    await call('assign_continuity', { cardId })
    await call('set_reel', { scope: 'scene', hook: 'Watch the lead', voice: [{ start: 4, end: 5, text: 'Across the cut.' }] })
    await call('save_project')
    await call('open_project', { path })
    expect(await shot()).toMatchObject({
      continuityIds: [cardId],
      actorMarks: [{ entityId: actor, marks: [{ id: actorMark, hold: 0.3, arriveHeading: Math.PI / 9, joints: { headY: 0.35 } }] }],
      cameraMarks: [{ id: cameraMark, hold: 0.25, rollDeg: 5 }]
    })
    await call('add_actor_mark', { entityId: actor, time: 4.6, x: 0.7, z: -2.4, gait: 'walk', joints: { headY: 0.55, elbowR: -0.6 } })
    await call('add_actor_mark', { entityId: prop, time: 0, x: 0.7, y: 0.9, z: -2 })
    await call('add_actor_mark', { entityId: prop, time: 4.6, x: 0.9, y: 0.7, z: -2.2 })
    const lastTime = 109 / 24
    await call('set_time', { t: lastTime })
    const last1 = await shot()
    expect(last1.evaluated.entities.find((e) => e.entityId === actor)!.position.x).toBeLessThan(0.7)
    const { shotId: t2 } = await call<{ shotId: string }>('new_shot', { name: 'Hold', mode: 'continuation' })
    const first2 = await shot()
    expect(first2.blockingTakeId).not.toBe(last1.blockingTakeId)
    expect(first2.environment).toEqual(last1.environment)
    expect(first2.evaluated.camera).toEqual(last1.evaluated.camera)
    for (const initial of first2.evaluated.entities) {
      expect(initial).toMatchObject(last1.evaluated.entities.find((end) => end.entityId === initial.entityId)!)
    }

    await call('set_shot', { duration: 1.17 })
    await call('set_splice_notes', { notes: 'Review the eyeline at the cut.' })
    await call('add_actor_mark', { entityId: actor, time: 1.17, x: -0.2, z: -2.4, gait: 'crouch', joints: { headY: -0.6 } })
    const { shotId: t3 } = await call<{ shotId: string }>('new_shot', { name: 'Exit', mode: 'continuation' })
    await call('set_shot', { duration: 0.74, fps: 25 })
    await expect(call('export_scene')).rejects.toThrow('same aspect and fps')
    await call('set_shot', { fps: 24 })
    await call('add_actor_mark', { entityId: actor, time: 0.74, x: 0.25, z: -2.85, gait: 'walk' })
    const first3 = await shot()
    await call('apply_camera_move', { presetId: 'follow-behind', entityId: actor })
    expect((await shot()).evaluated.camera).toEqual(first3.evaluated.camera)
    await call('set_time', { t: 0.65 })
    expect((await shot()).evaluated.camera).not.toEqual(first3.evaluated.camera)
    await expect(call('select_shot', { shotId: 'missing' })).rejects.toThrow('Unknown shotId')
    await expect(call('reorder_shots', { shotIds: [t1, t1, t3] })).rejects.toThrow('exactly once')
    await call('reorder_shots', { shotIds: [t3, t1, t2] })
    const ordered = async () => (await call<{ shots: { id: string }[] }>('list_shots')).shots.map((item) => item.id)
    expect(await ordered()).toEqual([t3, t1, t2])
    await call('reorder_shots', { shotIds: [t1, t2, t3] })
    await call('select_shot', { shotId: t1 })
    await call('set_time', { t: lastTime })
    expect((await shot()).evaluated).toEqual(last1.evaluated)
    await call('set_shot', { sound: 'Soft footsteps on concrete.' })
    const clip = join(root, 'selected.mp4')
    execFileSync(process.env.BLOCKOUT_FFMPEG || 'ffmpeg', [
      '-v', 'error', '-f', 'lavfi', '-i', 'color=red:s=64x96:r=4:d=0.5',
      '-f', 'lavfi', '-i', 'color=blue:s=64x96:r=4:d=0.5',
      '-filter_complex', '[0:v][1:v]concat=n=2:v=1:a=0', '-c:v', 'libx264', '-threads', '1', clip
    ])
    const { variant: first } = await call<{ variant: { id: string } }>('import_variant', { sourcePath: clip, name: 'Initial' })
    const { variant: chosen } = await call<{ variant: { id: string } }>('import_variant', { sourcePath: clip, name: 'Chosen', select: false })
    await call('select_variant', { variantId: chosen.id })
    expect(await call('undo')).toEqual({ undone: true })
    expect(await shot()).toMatchObject({ activeVariantId: first.id })
    await call('select_variant', { variantId: chosen.id })
    await expect(call('open_project', { path })).rejects.toThrow('unsaved edits')
    await call('save_project')
    await call('open_project', { path })
    expect(await ordered()).toEqual([t1, t2, t3])
    expect((await shot()).id).toBe(t1)
    expect(await shot()).toMatchObject({ activeVariantId: chosen.id, variants: [{ id: first.id }, { id: chosen.id }] })

    const clientThatTimesOut = connect(config)
    const cancelledId = 'cancel-interrupted-scene'
    const cancelOpts = { jobId: cancelledId, passes: { clean: true, depth: true, normal: true } }
    try {
      await expect(clientThatTimesOut.call('export_scene', { ...cancelOpts, wait: true }, 1_000)).rejects.toThrow('client timeout')
    } finally {
      clientThatTimesOut.close()
    }
    const interrupted = await call<Job>('export_status', { jobId: cancelledId })
    expect(interrupted.status).toBe('running')
    expect(interrupted.progress?.totalFrames).toBe(468)
    await expect(call('set_shot', { name: 'should fail' })).rejects.toThrow('export is running')
    await expect(call('add_camera_mark')).rejects.toThrow('export is running')
    await expect(call('export_scene')).rejects.toThrow('already running')
    expect((await call<Job>('export_scene', cancelOpts)).jobId).toBe(cancelledId)
    expect((await call<Job>('export_cancel', { jobId: cancelledId })).status).toBe('cancelling')
    await expect.poll(async () => (await call<Job>('export_status', { jobId: cancelledId })).status).toBe('cancelled')
    expect((await shot()).id).toBe(t1)

    const started = await call<Job>('export_scene', { resolution: '720p' })
    expect(started.jobId).toBeTruthy()
    const status = () => call<Job>('export_status', { jobId: started.jobId })
    await expect.poll(async () => (await status()).status, { timeout: 240_000, intervals: [250, 500, 1_000] }).toMatch(/succeeded|failed/)
    const completed = await status()
    expect(completed.result).toMatchObject({ ok: true })
    expect(await call<Job>('export_scene', { jobId: started.jobId, resolution: '720p' })).toEqual(completed)
    await expect(call('export_shot', { jobId: started.jobId })).rejects.toThrow('different export request')
    expect((await call<Job[]>('list_export_jobs')).map((job) => job.jobId)).toEqual([started.jobId, cancelledId, rejected.jobId])

    const packagePath = completed.packagePath!
    const manifest = JSON.parse(read(packagePath, 'manifest.json'))
    const diagnostics = JSON.parse(read(packagePath, 'preflight.json'))
    expect(diagnostics[0]).toMatchObject({ shot: 'Arrival', errors: [], warnings: expect.arrayContaining([expect.stringContaining('[EDIT:')]) })
    expect(manifest.shots.map((entry: { id: string }) => entry.id)).toEqual([t1, t2, t3])
    expect(manifest.shots.map((entry: { frameCount: number }) => entry.frameCount)).toEqual([110, 28, 18])
    expect(manifest.shots[0].lastFrameTime).toBe(lastTime)
    expect(manifest.shots[1].offset).toBeCloseTo(110 / 24)
    expect(manifest.shots[2].offset).toBeCloseTo(138 / 24)
    expect(manifest.reel).toEqual({ hook: 'Watch the lead', brief: 'reel-brief.json' })
    const brief = JSON.parse(read(packagePath, 'reel-brief.json'))
    expect(brief.voice).toEqual([{ start: 4, end: 5, text: 'Across the cut.' }])
    expect(brief.shots[1].voice[0].start).toBe(0)
    expect(brief.shots[1].voice[0].end).toBeCloseTo(5 - 110 / 24)
    const montage = probe(join(packagePath, 'montaje.mp4'))
    expect(montage).toMatchObject({ width: 720, height: 1280, nb_read_frames: '156', r_frame_rate: '24/1' })
    expect(Number(montage.duration)).toBeCloseTo(156 / 24, 3)
    expect(read(packagePath, 'README.txt')).toContain('empalmes.jpg')
    expect(existsSync(join(packagePath, 'empalmes.jpg'))).toBe(true)
    const variantReview = JSON.parse(read(packagePath, 'variant-review.json'))
    expect(variantReview.cuts[0]).toMatchObject({
      notes: 'Review the eyeline at the cut.',
      edges: [{ shotId: t1, edge: 'last', status: 'decoded', variant: { id: chosen.id, name: 'Chosen' } },
        { shotId: t2, edge: 'first', status: 'no-selection' }]
    })
    const pixel = execFileSync(process.env.BLOCKOUT_FFMPEG || 'ffmpeg', [
      '-v', 'error', '-i', join(packagePath, 'variant-review.jpg'), '-vf', 'format=rgb24,crop=1:1:270:1480',
      '-frames:v', '1', '-threads', '1', '-f', 'rawvideo', '-'
    ])
    expect(pixel[2]).toBeGreaterThan(200)
    expect(pixel[0]).toBeLessThan(50)
    const dirs = manifest.shots.map((entry: { folder: string }) => join(packagePath, entry.folder)) as string[]
    for (const [index, dir] of dirs.entries()) {
      const entry = manifest.shots[index]
      expect(probe(join(dir, 'reference.mp4'))).toMatchObject({ width: 720, height: 1280, nb_read_frames: String(entry.frameCount) })
      expect(read(dir, 'prompt.txt')).toContain('@Video1 = reference.mp4')
      expect(read(dir, 'README.txt')).toContain('guia_ultimo_cuadro.png')
      expect(read(dir, 'prompt_imagen.txt')).toContain('guia_primer_cuadro.png')
      expect(JSON.parse(read(dir, 'metadata.json')).shot).toMatchObject({ id: entry.id, lastFrameTime: entry.lastFrameTime })
      if (index > 0) expect(digest(dir, 'guia_primer_cuadro.png')).toBe(digest(dirs[index - 1]!, 'guia_ultimo_cuadro.png'))
    }
    expect(read(dirs[0]!, 'prompt.txt')).toContain('Soft footsteps on concrete.')
    const comparison = spawnSync(process.env.BLOCKOUT_FFMPEG || 'ffmpeg', [
      '-hide_banner', '-i', join(dirs[0]!, 'reference.mp4'), '-i', join(dirs[0]!, 'guia_ultimo_cuadro.png'),
      '-filter_complex', '[0:v]select=eq(n\\,109),setpts=PTS-STARTPTS[last];[1:v]format=yuv420p[guide];[last][guide]ssim',
      '-f', 'null', '-'
    ], { encoding: 'utf8', stdio: ['ignore', 'ignore', 'pipe'] })
    expect(comparison.status, comparison.stderr).toBe(0)
    expect(Number(comparison.stderr.match(/All:([\d.]+)/)?.[1])).toBeGreaterThan(0.96)

    await call('select_shot', { shotId: t2 })
    await call('new_shot', { mode: 'shared', name: 'Coverage' })
    expect((await shot()).blockingTakeId).toBe(first2.blockingTakeId)
  } finally {
    bridge.close()
    await app.close()
  }
})
