import * as THREE from 'three'
import { modelClipTime, selectModelClip } from '@engine/model-animation'
import type { Entity } from '@engine/types'

export class ModelAnimation {
  private readonly mixer: THREE.AnimationMixer
  private readonly motionRoot: THREE.Bone | undefined
  private readonly start = new THREE.Vector3()
  private readonly sample = new THREE.Vector3()
  private active?: THREE.AnimationClip

  constructor(
    private readonly stage: THREE.Group,
    private readonly model: THREE.Object3D,
    private readonly clips: readonly THREE.AnimationClip[]
  ) {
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

  names(): string[] {
    return this.clips.map(clip => clip.name)
  }

  seek(entity: Entity, shotTime: number, hasMarks: boolean): void {
    const clip = selectModelClip(this.clips, entity.animationClip)
    if (!clip) return
    this.stage.position.set(0, 0, 0)
    if (clip !== this.active) {
      this.mixer.stopAllAction()
      this.mixer.clipAction(clip).play()
      this.active = clip
      if (this.motionRoot) {
        this.mixer.setTime(0)
        this.stage.worldToLocal(this.motionRoot.getWorldPosition(this.start))
      }
    }
    this.mixer.setTime(modelClipTime(shotTime, clip.duration, entity.animationOffset, entity.animationSpeed))
    if (hasMarks && this.motionRoot) {
      // The blocking track owns travel. Keep the clip's vertical motion and
      // articulation, but cancel horizontal travel at the skeleton root.
      this.stage.worldToLocal(this.motionRoot.getWorldPosition(this.sample))
      this.stage.position.set(this.start.x - this.sample.x, 0, this.start.z - this.sample.z)
    }
  }

  dispose(): void {
    this.mixer.stopAllAction()
    this.mixer.uncacheRoot(this.model)
  }
}
