import * as THREE from 'three'
import { FootLock } from './FootLock'
import { modelClipTime, selectModelClip } from '@engine/model-animation'
import type { Entity } from '@engine/types'

export class ModelAnimation {
  private readonly mixer: THREE.AnimationMixer
  private readonly motionRoot: THREE.Bone | undefined
  private readonly start = new THREE.Vector3()
  private readonly sample = new THREE.Vector3()
  private readonly feet: FootLock
  private warnedMissingFeet = false
  private active?: THREE.AnimationClip

  constructor(
    private readonly stage: THREE.Group,
    private readonly model: THREE.Object3D,
    private readonly clips: readonly THREE.AnimationClip[],
    private readonly worldAt?: (time: number) => void,
    private readonly warnMissingFeet: () => void = () => console.warn('Foot lock unavailable: no foot/ankle/toe leg chains found.')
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

  seek(entity: Entity, shotTime: number, hasMarks: boolean, offsetOverride?: number, worldAt?: (time: number) => void): void {
    this.feet.restore()
    if (entity.footLock && !this.feet.available && !this.warnedMissingFeet) {
      this.warnedMissingFeet = true
      this.warnMissingFeet()
    }
    if (entity.footLock) {
      this.feet.apply(shotTime, time => {
        ;(worldAt ?? this.worldAt)?.(time)
        this.samplePose(entity, time, hasMarks, offsetOverride)
      })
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
