import * as THREE from 'three'
import { FootLock, type FootSampleResult } from './FootLock'
import { modelClipTime, selectModelClip } from '@engine/model-animation'
import type { Entity } from '@engine/types'

export class ModelAnimation {
  private readonly mixer: THREE.AnimationMixer
  private readonly motionRoot: THREE.Bone | undefined
  private readonly start = new THREE.Vector3()
  private readonly sample = new THREE.Vector3()
  private readonly feet: FootLock
  private readonly clipFloors = new WeakMap<THREE.AnimationClip, number>()
  private readonly worldAtIds = new WeakMap<object, number>()
  private nextWorldAtId = 1
  private warnedMissingFeet = false
  private active?: THREE.AnimationClip

  constructor(
    private readonly stage: THREE.Group,
    private readonly model: THREE.Object3D,
    private readonly clips: readonly THREE.AnimationClip[],
    private readonly worldAt?: (time: number) => FootSampleResult | void,
    private readonly warnMissingFeet: () => void = () => console.warn('Foot lock unavailable: requires two foot/ankle/toe leg chains.')
  ) {
    this.feet = new FootLock(model)
    this.mixer = new THREE.AnimationMixer(model)
    let motionRoot: THREE.Bone | undefined
    model.traverse((node) => {
      if (!motionRoot && node instanceof THREE.SkinnedMesh) {
        const bones = node.skeleton.bones
        motionRoot = bones.find((bone) => !bones.includes(bone.parent as THREE.Bone))
      }
    })
    this.motionRoot = motionRoot
  }

  get footLockAvailable(): boolean { return this.feet.available }

  names(): string[] {
    return this.clips.map(clip => clip.name)
  }

  private activate(clip: THREE.AnimationClip): void {
    if (clip !== this.active) {
      this.mixer.stopAllAction()
      this.mixer.clipAction(clip).play()
      this.active = clip
      if (this.motionRoot) {
        this.mixer.setTime(0)
        this.stage.worldToLocal(this.motionRoot.getWorldPosition(this.start))
      }
    }
  }

  private clipFloor(entity: Entity, offsetOverride?: number): number | undefined {
    if (!this.feet.available) return undefined
    const clip = selectModelClip(this.clips, entity.animationClip)
    if (!clip) return undefined
    const scaleY = Math.max(Math.abs(this.stage.getWorldScale(new THREE.Vector3()).y), 1e-6)
    if ((entity.animationSpeed ?? 1) === 0) {
      const previousClip = this.active, previousTime = this.mixer.time, previousPos = this.stage.position.clone()
      try {
        this.stage.position.set(0, 0, 0)
        this.activate(clip)
        this.mixer.setTime(modelClipTime(0, clip.duration, offsetOverride ?? entity.animationOffset, 0))
        return Math.min(...this.feet.footHeights())
      } finally {
        if (previousClip) { this.activate(previousClip); this.mixer.setTime(previousTime) }
        else { this.mixer.stopAllAction(); this.active = undefined; this.mixer.setTime(previousTime) }
        this.stage.position.copy(previousPos)
      }
    }
    let unscaled = this.clipFloors.get(clip)
    if (unscaled === undefined) {
      const previousClip = this.active, previousTime = this.mixer.time, previousPos = this.stage.position.clone()
      try {
        this.stage.position.set(0, 0, 0)
        this.activate(clip)
        const steps = clip.duration > 0 ? Math.max(1, Math.min(300, Math.ceil(clip.duration * 60))) : 0
        let minH = Infinity
        for (let i = 0; i <= steps; i++) {
          this.mixer.setTime(steps > 0 ? (i / steps) * clip.duration : 0)
          const heights = this.feet.footHeights()
          for (const h of heights) minH = Math.min(minH, h / scaleY)
        }
        unscaled = Number.isFinite(minH) ? minH : 0
        this.clipFloors.set(clip, unscaled)
      } finally {
        if (previousClip) { this.activate(previousClip); this.mixer.setTime(previousTime) }
        else { this.mixer.stopAllAction(); this.active = undefined; this.mixer.setTime(previousTime) }
        this.stage.position.copy(previousPos)
      }
    }
    return unscaled * scaleY
  }

  invalidateFootLock(): void {
    this.feet.invalidate()
  }

  private worldAtKey(fn?: (time: number) => FootSampleResult | void): number {
    if (!fn) return 0
    let id = this.worldAtIds.get(fn)
    if (id === undefined) {
      id = this.nextWorldAtId++
      this.worldAtIds.set(fn, id)
    }
    return id
  }

  private footLockCacheKey(
    entity: Entity,
    hasMarks: boolean,
    offsetOverride: number | undefined,
    worldAt: ((time: number) => FootSampleResult | void) | undefined,
    floor: number | undefined,
    cacheVersion: string | number | undefined
  ): string {
    const clip = selectModelClip(this.clips, entity.animationClip)
    const t = entity.transform
    const al = entity.attachedLocal
    return [
      cacheVersion ?? '',
      clip?.name ?? '',
      offsetOverride ?? entity.animationOffset ?? 0,
      entity.animationSpeed ?? 1,
      hasMarks ? 1 : 0,
      t.position.x, t.position.y, t.position.z, t.rotationY, t.scale,
      entity.forwardAxis ?? '-Z',
      entity.attachedTo ?? '',
      al ? `${al.x},${al.y},${al.z},${al.rotY}` : '',
      floor ?? '',
      this.worldAtKey(worldAt ?? this.worldAt)
    ].join('|')
  }

  seek(
    entity: Entity,
    shotTime: number,
    hasMarks: boolean,
    offsetOverride?: number,
    worldAt?: (time: number) => FootSampleResult | void,
    cacheVersion?: string | number
  ): void {
    this.feet.restore()
    if (entity.footLock && !this.feet.available && !this.warnedMissingFeet) {
      this.warnedMissingFeet = true
      this.warnMissingFeet()
    }
    if (entity.footLock) {
      const floor = this.clipFloor(entity, offsetOverride)
      const cacheKey = this.footLockCacheKey(entity, hasMarks, offsetOverride, worldAt, floor, cacheVersion)
      this.feet.apply(shotTime, time => {
        const pose = (worldAt ?? this.worldAt)?.(time)
        this.samplePose(entity, time, hasMarks, offsetOverride)
        const attached = pose?.attached ?? (Boolean(entity.attachedTo) && !hasMarks)
        return { attached, groundY: pose?.groundY }
      }, { clipFloor: floor, cacheKey })
    } else this.samplePose(entity, shotTime, hasMarks, offsetOverride)
  }

  private samplePose(entity: Entity, shotTime: number, hasMarks: boolean, offsetOverride?: number): void {
    const clip = selectModelClip(this.clips, entity.animationClip)
    if (!clip) return
    this.stage.position.set(0, 0, 0)
    this.activate(clip)
    const offset = offsetOverride ?? entity.animationOffset
    this.mixer.setTime(modelClipTime(shotTime, clip.duration, offset, entity.animationSpeed))
    if (hasMarks && this.motionRoot) {
      // The blocking track owns travel. Keep the clip's vertical motion and
      // articulation, but cancel horizontal travel at the skeleton root.
      this.stage.worldToLocal(this.motionRoot.getWorldPosition(this.sample))
      this.stage.position.set(this.start.x - this.sample.x, 0, this.start.z - this.sample.z)
    }
  }

  rootMotion(entity: Entity): { clipName: string; rootSpeed: number } | undefined {
    this.feet.restore()
    const clip = selectModelClip(this.clips, entity.animationClip)
    const speed = entity.animationSpeed ?? 1
    if (!clip || !this.motionRoot || !(clip.duration > 0.01) || speed <= 0) return undefined
    const previousClip = this.active
    const previousTime = this.mixer.time
    const previousPosition = this.stage.position.clone()
    try {
      this.stage.position.set(0, 0, 0)
      this.activate(clip)
      const p0 = new THREE.Vector3()
      const p1 = new THREE.Vector3()
      this.mixer.setTime(0)
      this.model.updateMatrixWorld(true)
      this.stage.worldToLocal(this.motionRoot.getWorldPosition(p0))
      this.mixer.setTime(Math.max(0, clip.duration - 1e-4))
      this.model.updateMatrixWorld(true)
      this.stage.worldToLocal(this.motionRoot.getWorldPosition(p1))
      const dist = Math.hypot(p1.x - p0.x, p1.z - p0.z) * Math.max(entity.transform.scale, 0.01)
      return { clipName: clip.name, rootSpeed: (dist / clip.duration) * speed }
    } finally {
      if (previousClip) {
        this.activate(previousClip)
        this.mixer.setTime(previousTime)
      } else {
        this.mixer.stopAllAction()
        this.active = undefined
        this.mixer.setTime(previousTime)
      }
      this.stage.position.copy(previousPosition)
    }
  }

  dispose(): void {
    this.mixer.stopAllAction()
    this.mixer.uncacheRoot(this.model)
  }
}
