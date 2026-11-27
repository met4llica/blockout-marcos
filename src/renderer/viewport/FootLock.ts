import * as THREE from 'three'
import { isValidMeasuredHeight } from '@engine/assets'
import { animationFootContact, footReleaseWeight, isSpinningInPlace, solveTwoBoneIK } from '@engine/foot-lock'

export interface ModelInspection {
  height?: number
  humanoid: boolean
}

/** Measure raw model bounds height and detect whether a bilateral humanoid leg rig is present. */
export function inspectLoadedModel(model: THREE.Object3D): ModelInspection {
  model.updateMatrixWorld(true)
  const bounds = new THREE.Box3().setFromObject(model)
  const raw = Number((bounds.max.y - bounds.min.y).toFixed(4))
  const height = isValidMeasuredHeight(raw) ? raw : undefined
  const humanoid = new FootLock(model).available
  return { height, humanoid }
}

type Leg = { hip: THREE.Bone; knee: THREE.Bone; foot: THREE.Bone }
type ContactSnapshot = { planted: boolean; released: number; target: THREE.Vector3 }
type MotionSample = {
  rootPos: THREE.Vector3
  rootQuat: THREE.Quaternion
  skelLocalPos: THREE.Vector3
  skelQuat: THREE.Quaternion
}
export interface FootSampleResult { attached?: boolean; groundY?: number }
export interface FootApplyOptions { clipFloor?: number; cacheKey?: string }

const point = (bone: THREE.Bone) => bone.getWorldPosition(new THREE.Vector3())
/** Signed yaw delta around world +Y (radians, in [-pi, pi]) from prev to curr world quaternion. */
const worldYawDelta = (prev: THREE.Quaternion, curr: THREE.Quaternion): number => {
  const dq = curr.clone().multiply(prev.clone().invert())
  const sign = dq.w < 0 ? -1 : 1
  return 2 * Math.atan2(sign * dq.y, sign * dq.w)
}
const findEntityRoot = (obj: THREE.Object3D): THREE.Object3D => {
  let cur = obj
  while (cur.parent && !(cur.parent instanceof THREE.Scene)) cur = cur.parent
  return cur
}
const findCommonBoneAncestor = (a: THREE.Bone, b: THREE.Bone): THREE.Bone | null => {
  const ancestors = new Set<THREE.Object3D>()
  let cur: THREE.Object3D | null = a
  while (cur) {
    if (cur instanceof THREE.Bone) ancestors.add(cur)
    cur = cur.parent
  }
  cur = b
  while (cur) {
    if (cur instanceof THREE.Bone && ancestors.has(cur)) return cur
    cur = cur.parent
  }
  return null
}
const cloneContacts = (list: readonly ContactSnapshot[]): ContactSnapshot[] =>
  list.map(c => ({ planted: c.planted, released: c.released, target: c.target.clone() }))
const cloneMotionSample = (m: MotionSample): MotionSample => ({
  rootPos: m.rootPos.clone(),
  rootQuat: m.rootQuat.clone(),
  skelLocalPos: m.skelLocalPos.clone(),
  skelQuat: m.skelQuat.clone()
})
const motionSpeeds = (a: MotionSample, b: MotionSample, dt: number): { linearSpeed: number; angularSpeed: number } => {
  const rootLinear = Math.hypot(b.rootPos.x - a.rootPos.x, b.rootPos.z - a.rootPos.z) / dt
  const skelLinear = Math.hypot(b.skelLocalPos.x - a.skelLocalPos.x, b.skelLocalPos.z - a.skelLocalPos.z) / dt
  const rootAngular = worldYawDelta(a.rootQuat, b.rootQuat) / dt
  const skelAngular = worldYawDelta(a.skelQuat, b.skelQuat) / dt
  return {
    linearSpeed: Math.max(rootLinear, skelLinear),
    angularSpeed: Math.abs(skelAngular) > Math.abs(rootAngular) ? skelAngular : rootAngular
  }
}

const AUX_TOKEN = /(?:^|[\s_.:-])(?:ik|fk|end|nub|tip|null|collider|holder|target|pole|helper|socket|ctrl|control)(?:$|[\s_.:-]|\d)/i
const AUX_CAMEL = /(?<=[a-z0-9])(?:IK|FK|End|Nub|Collider|Holder|Target|Pole|Ctrl)(?:$|[\s_.:-]|\d|[A-Z])/
const TWIST_BONE = /(?:^|[\s_.:-])(?:twist|roll|corrective)(?:$|[\s_.:-]|\d)|twist|roll/i
const FOOT_CI = /foot|ankle|tobillo|(?:^|[\s_.:-])pie(?:$|[\s_.:-]|\d)/i
const FOOT_CAMEL = /(?:^|[\s_.:-])Pie(?=[A-Z])/
const TOE_KEYWORD = /toe|dedo/i
const LEFT_CI = /left|(?:^|[\s_.:-])izq(?:uierd[ao])?(?:$|[\s_.:-]|\d)|(?:^|[\s_.:-])l(?:$|[\s_.:-]|\d)|(?:^|[:|/])l(?=(?:foot|ankle|pie|tobillo))|(?:foot|ankle|pie|tobillo)l(?:$|[\s_.:-]|\d)/i
const LEFT_CAMEL = /(?<=[a-z0-9])Izq(?:uierd[ao])?(?:$|[\s_.:-]|\d)/
const RIGHT_CI = /right|(?:^|[\s_.:-])der(?:ech[ao])?(?:$|[\s_.:-]|\d)|(?:^|[\s_.:-])r(?:$|[\s_.:-]|\d)|(?:^|[:|/])r(?=(?:foot|ankle|pie|tobillo))|(?:foot|ankle|pie|tobillo)r(?:$|[\s_.:-]|\d)/i
const RIGHT_CAMEL = /(?<=[a-z0-9])Der(?:ech[ao])?(?:$|[\s_.:-]|\d)/

const isSkippedBone = (name: string): boolean =>
  AUX_TOKEN.test(name) || AUX_CAMEL.test(name) || TWIST_BONE.test(name)

const isFootBone = (name: string): boolean =>
  FOOT_CI.test(name) || FOOT_CAMEL.test(name)

const boneSide = (name: string): 'left' | 'right' | null => {
  const isLeft = LEFT_CI.test(name) || LEFT_CAMEL.test(name)
  const isRight = RIGHT_CI.test(name) || RIGHT_CAMEL.test(name)
  if (isLeft && !isRight) return 'left'
  if (isRight && !isLeft) return 'right'
  return null
}

const nextStructuralParent = (bone: THREE.Bone | null): THREE.Bone | null => {
  let cur = bone?.parent ?? null
  while (cur instanceof THREE.Bone && isSkippedBone(cur.name)) cur = cur.parent
  return cur instanceof THREE.Bone ? cur : null
}

/** Samples absolute times so scrubbing, warm-up renders and exports share the same contacts. */
export class FootLock {
  private readonly legs: Leg[] = []
  private readonly skeletonRoot: THREE.Object3D
  private undo: (() => void) | undefined
  private cacheKey: string | null = null
  private cacheTicks: ContactSnapshot[][] = []
  private cacheLastMotion: MotionSample | null = null

  constructor(private readonly model: THREE.Object3D) {
    const bones: THREE.Bone[] = []
    model.traverse(node => { if (node instanceof THREE.Bone) bones.push(node) })
    const usedFeet = new Set<THREE.Bone>()
    for (const side of ['left', 'right'] as const) {
      const candidates = bones.filter(b =>
        !usedFeet.has(b) &&
        !isSkippedBone(b.name) &&
        !TOE_KEYWORD.test(b.name) &&
        isFootBone(b.name) &&
        boneSide(b.name) === side
      )
      for (const foot of candidates) {
        const knee = nextStructuralParent(foot)
        const hip = nextStructuralParent(knee)
        if (knee && hip) {
          usedFeet.add(foot)
          this.legs.push({ hip, knee, foot })
          break
        }
      }
    }
    this.skeletonRoot =
      this.legs.length >= 2
        ? (findCommonBoneAncestor(this.legs[0]!.hip, this.legs[1]!.hip) ?? model)
        : model
  }

  get available(): boolean { return this.legs.length >= 2 }

  invalidate(): void {
    this.cacheKey = null
    this.cacheTicks = []
    this.cacheLastMotion = null
  }

  /** Current vertical foot heights above the entity origin in world metres. */
  footHeights(): number[] {
    const baseY = (this.model.parent ?? this.model).getWorldPosition(new THREE.Vector3()).y
    return this.legs.map(leg => point(leg.foot).y - baseY)
  }

  private legLength(): number {
    if (this.legs.length === 0) return 0
    let sum = 0
    for (const leg of this.legs) {
      const h = point(leg.hip), k = point(leg.knee), f = point(leg.foot)
      sum += h.distanceTo(k) + k.distanceTo(f)
    }
    return sum / this.legs.length
  }

  restore(): void { this.undo?.(); this.undo = undefined }

  private sampleMotion(entityRoot: THREE.Object3D): MotionSample {
    const rootPos = entityRoot.getWorldPosition(new THREE.Vector3())
    const rootQuat = entityRoot.getWorldQuaternion(new THREE.Quaternion())
    // Measure skeleton travel in model space (world metres) before stage root-motion
    // cancellation so real walking clips don't trigger spin-in-place during blocking ease-in/out.
    const modelPos = this.model.getWorldPosition(new THREE.Vector3())
    const modelQuat = this.model.getWorldQuaternion(new THREE.Quaternion())
    const skelWorldPos = this.skeletonRoot.getWorldPosition(new THREE.Vector3())
    const skelLocalPos = skelWorldPos.sub(modelPos).applyQuaternion(modelQuat.invert())
    const skelQuat = this.skeletonRoot.getWorldQuaternion(new THREE.Quaternion())
    return { rootPos, rootQuat, skelLocalPos, skelQuat }
  }

  private evaluateRange(
    startTick: number,
    endTick: number,
    contacts: ContactSnapshot[],
    prevMotion: MotionSample | null,
    sample: (time: number) => FootSampleResult | void,
    opts?: FootApplyOptions,
    record?: ContactSnapshot[][]
  ): MotionSample | null {
    const dt = 1 / 60
    const entityRoot = findEntityRoot(this.model)
    let motion1: MotionSample | null = null
    if (startTick === 0) {
      // Measure initial motion over [0, dt] so an idle spin starting at t=0 never plants on tick 0.
      sample(dt)
      motion1 = this.sampleMotion(entityRoot)
    }
    for (let i = startTick; i <= endTick; i++) {
      const state = sample(i * dt)
      const currMotion = this.sampleMotion(entityRoot)
      const { linearSpeed, angularSpeed } = prevMotion
        ? motionSpeeds(prevMotion, currMotion, dt)
        : motionSpeeds(currMotion, motion1!, dt)
      prevMotion = currMotion

      const attached = Boolean(state?.attached)
      if (attached) {
        for (const contact of contacts) {
          contact.planted = false
          contact.released = -Infinity
        }
      } else if (isSpinningInPlace(linearSpeed, angularSpeed)) {
        for (const contact of contacts) {
          if (contact.planted) contact.released = i * dt
          contact.planted = false
        }
      } else {
        const positions = this.legs.map(leg => point(leg.foot))
        const groundY = typeof state?.groundY === 'number' && Number.isFinite(state.groundY) ? state.groundY : 0
        const heights = positions.map(p => p.y - groundY)
        const lowest = Math.min(...heights)
        const floor = opts?.clipFloor ?? lowest
        const maxGroundHeight = Math.max(0.05, this.legLength() * 0.25)
        contacts.forEach((contact, index) => {
          const planted = animationFootContact(heights[index]!, lowest, contact.planted, floor, maxGroundHeight)
          if (planted && !contact.planted) contact.target.copy(positions[index]!)
          if (!planted && contact.planted) contact.released = i * dt
          contact.planted = planted
        })
      }
      if (record) record[i] = cloneContacts(contacts)
    }
    return prevMotion
  }

  apply(time: number, sample: (time: number) => FootSampleResult | void, opts?: FootApplyOptions): void {
    this.restore()
    if (!this.available || time < 0) { sample(time); return }
    const dt = 1 / 60, tick = Math.floor(time / dt)
    let contacts: ContactSnapshot[]
    if (opts?.cacheKey !== undefined) {
      if (opts.cacheKey !== this.cacheKey) {
        this.cacheKey = opts.cacheKey
        this.cacheTicks = []
        this.cacheLastMotion = null
      }
      if (tick >= this.cacheTicks.length) {
        const start = this.cacheTicks.length
        const working = start > 0
          ? cloneContacts(this.cacheTicks[start - 1]!)
          : this.legs.map(() => ({ planted: false, released: -Infinity, target: new THREE.Vector3() }))
        const lastMotion = this.evaluateRange(
          start,
          tick,
          working,
          this.cacheLastMotion,
          sample,
          opts,
          this.cacheTicks
        )
        this.cacheLastMotion = lastMotion ? cloneMotionSample(lastMotion) : null
      }
      contacts = this.cacheTicks[tick]!
    } else {
      contacts = this.legs.map(() => ({ planted: false, released: -Infinity, target: new THREE.Vector3() }))
      this.evaluateRange(0, tick, contacts, null, sample, opts)
    }
    const now = sample(time)
    if (now?.attached) return
    const entityRoot = findEntityRoot(this.model)
    const forwardVec = new THREE.Vector3(0, 0, -1).applyQuaternion(entityRoot.getWorldQuaternion(new THREE.Quaternion()))
    const forwardHint = { x: forwardVec.x, y: forwardVec.y, z: forwardVec.z }
    const saved = this.legs.map(leg => ({ leg, hip: leg.hip.quaternion.clone(), knee: leg.knee.quaternion.clone(), foot: leg.foot.quaternion.clone() }))
    this.undo = () => { for (const s of saved) { s.leg.hip.quaternion.copy(s.hip); s.leg.knee.quaternion.copy(s.knee); s.leg.foot.quaternion.copy(s.foot) } }
    for (const [index, leg] of this.legs.entries()) {
      const contact = contacts[index]!
      const weight = contact.planted ? 1 : footReleaseWeight(time - contact.released)
      if (weight <= 0) continue
      const target = point(leg.foot).lerp(contact.target, weight)
      const orientation = leg.foot.getWorldQuaternion(new THREE.Quaternion())
      const solution = solveTwoBoneIK(point(leg.hip), point(leg.knee), point(leg.foot), target, forwardHint)
      this.aim(leg.hip, leg.knee, new THREE.Vector3(solution.knee.x, solution.knee.y, solution.knee.z))
      this.aim(leg.knee, leg.foot, new THREE.Vector3(solution.foot.x, solution.foot.y, solution.foot.z))
      const parent = leg.foot.parent!.getWorldQuaternion(new THREE.Quaternion())
      leg.foot.quaternion.copy(parent.invert().multiply(orientation))
    }
  }

  private aim(bone: THREE.Bone, child: THREE.Bone, target: THREE.Vector3): void {
    const origin = point(bone)
    const rotation = new THREE.Quaternion().setFromUnitVectors(point(child).sub(origin).normalize(), target.sub(origin).normalize())
    const world = bone.getWorldQuaternion(new THREE.Quaternion()).premultiply(rotation)
    const parent = bone.parent!.getWorldQuaternion(new THREE.Quaternion())
    bone.quaternion.copy(parent.invert().multiply(world))
  }
}
