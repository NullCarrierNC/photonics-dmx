import { randomBetween } from '../helpers/utils'
import { backLightBearingIsFlipped } from '../helpers/stageDirections'
import { getStrobeLightsInConfig } from '../helpers/strobeChannelRigInspection'
import { LightingConfiguration, TrackedLight, LocationGroup, LightTarget, DmxLight } from '../types'
import { createLogger } from '../../shared/logger'

const log = createLogger('DmxLightManager')

/** Targets whose result is a fresh random draw each call, so they must never be cached. */
const RANDOM_TARGETS: ReadonlySet<LightTarget> = new Set<LightTarget>([
  'random-1',
  'random-2',
  'random-3',
  'random-4',
])

/**
 * Requests lights based on groups and targets.
 * Groups: Locations like Front and Back.
 * Target: filter to a subset of lights in a group, like even, odd, half1 or half2, etc.
 */
export class DmxLightManager {
  private _frontLights: TrackedLight[] = []
  private _backLights: TrackedLight[] = []
  private _strobeLights: TrackedLight[] = []
  /** Ids of {@link _strobeLights} — a cheap membership test for the publish hot path. */
  private _strobeLightIds: Set<string> = new Set<string>()
  /** Ids of {@link _strobeLights} in no front or back row. */
  private _strobeOnlyLightIds: Set<string> = new Set<string>()

  private _dmxLights: Map<string, DmxLight> = new Map<string, DmxLight>()
  private _lightsCache: Map<string, TrackedLight[]> = new Map<string, TrackedLight[]>()

  /** Name of the rig this manager resolves lights for. Empty when there is no rig to name. */
  public readonly rigLabel: string
  /** Id of that rig. Unique across rigs, unlike the name, so it keys per-rig runtime state. */
  public readonly rigId: string

  constructor(
    private config: LightingConfiguration,
    rigLabel = '',
    rigId = '',
  ) {
    this.rigLabel = rigLabel
    this.rigId = rigId
    this.initializeLights()
    this.initializeDmxLights()
  }

  /**
   * Initializes the tracked light arrays based on the current configuration.
   */
  private initializeLights(): void {
    const layoutId = this.config.lightLayout?.id

    this._frontLights = this.config.frontLights
      .map((light) => ({
        id: light.id,
        position: light.position,
        config: light.config,
      }))
      .sort((a, b) => a.position - b.position)

    this._backLights = this.config.backLights
      .map((light) => ({
        id: light.id,
        position: light.position,
        config: light.config,
        bearingIsFlipped: backLightBearingIsFlipped(layoutId, 'back'),
      }))
      .sort((a, b) => a.position - b.position)

    // The strobe group holds every light that strobes on strobe cues in this rig's strobe mode,
    // from whichever row it sits in. The hardware strobe-channel chop in DmxPublisher follows the
    // same rule.
    this._strobeLights = getStrobeLightsInConfig(this.config)
      .map((light) => ({
        id: light.id,
        position: light.position,
        config: light.config,
      }))
      .sort((a, b) => a.position - b.position)

    this._strobeLightIds = new Set(this._strobeLights.map((light) => light.id))
    const rowIds = new Set([...this._frontLights, ...this._backLights].map((light) => light.id))
    this._strobeOnlyLightIds = new Set([...this._strobeLightIds].filter((id) => !rowIds.has(id)))
  }

  /**
   * Refills the _dmxLights map from the configuration, keyed by light ID. An `unplaced` light has
   * no place in the universe, so it has no fixture here and the publisher writes nothing for it.
   * Cues still target it.
   */
  private initializeDmxLights(): void {
    this._dmxLights.clear()
    const allDmxLights = [
      ...this.config.frontLights,
      ...this.config.backLights,
      ...this.config.strobeLights,
    ]

    allDmxLights.forEach((light) => {
      if (light.unplaced !== true) this._dmxLights.set(light.id, light)
    })
  }

  /**
   * Retrieves a DmxLight ID and returns the DmxLight object.
   * @param light  TrackedLight object
   * @returns Matching DmxLight object
   */
  public getDmxLight(id: string): DmxLight | undefined {
    const dmxLight = this._dmxLights.get(id)
    return dmxLight
  }

  /**
   * All fixtures this manager owns, keyed by light id. Used by the publisher to reach fixtures no
   * cue has addressed (so their pinned "fixed" channels still publish). Live map — do not mutate.
   */
  public getAllDmxLights(): ReadonlyMap<string, DmxLight> {
    return this._dmxLights
  }

  /**
   * Ids of the `strobe` group, matching {@link getLightsInGroup}. Empty when the rig's strobe mode
   * is `None`. A live set, never mutated.
   */
  public getStrobeLightIds(): ReadonlySet<string> {
    return this._strobeLightIds
  }

  /**
   * Ids of the `strobe` group that sit in no front or back row, which only a strobe cue reaches.
   * A live set, never mutated.
   */
  public getStrobeOnlyLightIds(): ReadonlySet<string> {
    return this._strobeOnlyLightIds
  }

  /**
   * Retrieves lights based on group(s) and target(s).
   * Results are cached for performance optimization.
   * @param group Single or array of LocationGroup
   * @param target Single or array of LightTarget
   * @returns Array of TrackedLight
   */
  public getLights(
    group: LocationGroup | LocationGroup[],
    target: LightTarget | LightTarget[],
  ): TrackedLight[] {
    const groups = Array.isArray(group) ? group : [group]
    const targets = Array.isArray(target) ? target : [target]

    // random-* targets must re-roll on every call, so they bypass the cache entirely — caching a
    // random pick would freeze it for the rest of the session.
    const hasRandom = targets.some((t) => RANDOM_TARGETS.has(t))

    // Generate cache key by sorting groups and targets for consistency
    const cacheKey = `${[...groups].sort().join(',')}|${[...targets].sort().join(',')}`

    // Check cache first
    if (!hasRandom && this._lightsCache.has(cacheKey)) {
      return this._lightsCache.get(cacheKey)!
    }

    // Cache miss - perform calculation
    const lightsSet = new Set<TrackedLight>()

    groups.forEach((g) => {
      const groupLights = this.getLightsInGroup(g)
      targets.forEach((t) => {
        const targetedLights = this.getLightsByTarget(groupLights, t)
        targetedLights.forEach((light) => lightsSet.add(light))
      })
    })

    const result = Array.from(lightsSet).sort((a, b) => a.position - b.position)

    // Cache the result (never a random pick).
    if (!hasRandom) {
      this._lightsCache.set(cacheKey, result)
    }

    return result
  }

  /**
   * Picks up to `count` distinct lights at random (sample without replacement). Returns `[]` for an
   * empty pool and never yields duplicates or `undefined` entries.
   */
  private sampleRandomLights(lights: TrackedLight[], count: number): TrackedLight[] {
    if (lights.length === 0) {
      return []
    }
    const pool = [...lights]
    const take = Math.min(count, pool.length)
    const picked: TrackedLight[] = []
    for (let i = 0; i < take; i++) {
      const idx = randomBetween(0, pool.length - 1)
      picked.push(pool[idx])
      pool.splice(idx, 1)
    }
    return picked
  }

  /**
   * Retrieves lights based on group(s).
   * @param group Single or array of LocationGroup
   * @returns Array of TrackedLight
   */
  public getLightsInGroup(group: LocationGroup | LocationGroup[]): TrackedLight[] {
    const groups = Array.isArray(group) ? group : [group]
    let result: TrackedLight[] = []

    groups.forEach((g) => {
      switch (g) {
        case 'front':
          result = result.concat(this._frontLights)
          break
        case 'back':
          result = result.concat(this._backLights)
          break
        case 'strobe':
          result = result.concat(this._strobeLights)
          break
        default:
          // Optionally handle unknown groups
          log.warn(`Unknown group: ${g}`)
          break
      }
    })

    return result.sort((a, b) => a.position - b.position)
  }

  /**
   * Filters the provided lights based on the target criteria.
   * @param lights Array of TrackedLight to filter
   * @param target LightTarget criteria
   * @returns Array of TrackedLight matching the target
   */
  public getLightsByTarget(lights: TrackedLight[], target: LightTarget): TrackedLight[] {
    switch (target) {
      case 'all':
        return [...lights]
      case 'even':
        return lights.filter((light) => light.position % 2 === 0)
      case 'odd':
        return lights.filter((light) => light.position % 2 !== 0)
      case 'half-1':
        return this.getHalf1(lights)
      case 'half-2':
        return this.getHalf2(lights)
      case 'outter-half-major':
        return this.getOutterHalfMajor(lights)
      case 'outter-half-minor':
        return this.getOutterHalfMinor(lights)
      case 'inner-half-major':
        return this.getInnerHalfMajor(lights)
      case 'inner-half-minor':
        return this.getInnerHalfMinor(lights)
      case 'third-1':
        return this.getThird(lights, 1)
      case 'third-2':
        return this.getThird(lights, 2)
      case 'third-3':
        return this.getThird(lights, 3)
      case 'quarter-1':
        return this.getQuarter(lights, 1)
      case 'quarter-2':
        return this.getQuarter(lights, 2)
      case 'quarter-3':
        return this.getQuarter(lights, 3)
      case 'quarter-4':
        return this.getQuarter(lights, 4)
      case 'linear':
        return [...lights].sort((a, b) => a.position - b.position)
      case 'inverse-linear':
        return [...lights].sort((a, b) => b.position - a.position)
      case 'random-1':
        return this.sampleRandomLights(lights, 1)
      case 'random-2':
        return this.sampleRandomLights(lights, 2)
      case 'random-3':
        return this.sampleRandomLights(lights, 3)
      case 'random-4':
        return this.sampleRandomLights(lights, 4)
      default:
        log.warn(`Unknown target: ${target}`)
        return []
    }
  }

  /**
   * Filters a light array a cue built, by each light's place in that array rather than its rig
   * position: even is the 2nd, 4th and so on, odd the 1st, 3rd and so on, linear keeps the array's
   * order and inverse-linear reverses it. Every other target splits the array in its own order, as
   * {@link getLightsByTarget} does.
   */
  public getArrayLightsByTarget(lights: TrackedLight[], target: LightTarget): TrackedLight[] {
    switch (target) {
      case 'even':
        return lights.filter((_, index) => index % 2 === 1)
      case 'odd':
        return lights.filter((_, index) => index % 2 === 0)
      case 'linear':
        return [...lights]
      case 'inverse-linear':
        return [...lights].reverse()
      default:
        return this.getLightsByTarget(lights, target)
    }
  }

  /**
   * Retrieves the first half of the lights.
   * @param lights Array of TrackedLight
   * @returns Array of TrackedLight
   */
  private getHalf1(lights: TrackedLight[]): TrackedLight[] {
    const len = lights.length
    const half = Math.floor(len / 2)
    return lights.slice(0, half)
  }

  /**
   * Retrieves the second half of the lights.
   * @param lights Array of TrackedLight
   * @returns Array of TrackedLight
   */
  private getHalf2(lights: TrackedLight[]): TrackedLight[] {
    const len = lights.length
    const half = Math.floor(len / 2)
    if (len % 2 === 0) {
      return lights.slice(half)
    } else {
      return lights.slice(half + 1)
    }
  }

  /**
   * Splits the lights, in order, into three runs that hold every light once. Each third takes
   * a third of the count rounded down. One spare light joins the middle third and a second spare
   * joins the first, so a single light is the middle third and two lights are first and middle.
   */
  private getThird(lights: TrackedLight[], thirdNumber: 1 | 2 | 3): TrackedLight[] {
    const base = Math.floor(lights.length / 3)
    const remainder = lights.length % 3
    const middleStart = base + (remainder === 2 ? 1 : 0)
    const lastStart = middleStart + base + (remainder > 0 ? 1 : 0)

    if (thirdNumber === 1) return lights.slice(0, middleStart)
    if (thirdNumber === 2) return lights.slice(middleStart, lastStart)
    return lights.slice(lastStart)
  }

  /**
   * Retrieves the specified quarter of the lights.
   * @param lights Array of TrackedLight
   * @param quarterNumber Which quarter to retrieve (1, 2, 3, or 4)
   * @returns Array of TrackedLight
   */
  private getQuarter(lights: TrackedLight[], quarterNumber: number): TrackedLight[] {
    const len = lights.length
    if (len < 4) {
      const quarterSize = Math.ceil(len / 4)
      const start = quarterSize * (quarterNumber - 1)
      const end = start + quarterSize
      return lights.slice(start, end)
    }

    const base = Math.floor(len / 4)
    const remainder = len % 4
    const quarters: [number, number][] = []
    let start = 0
    let end = 0

    for (let i = 1; i <= 4; i++) {
      end += base + (i <= remainder ? 1 : 0)
      quarters.push([start, end])
      start = end
    }

    const quarter = quarters.find((_, index) => index + 1 === quarterNumber)
    return quarter ? lights.slice(quarter[0], quarter[1]) : []
  }

  /**
   * Retrieves the outter half of lights. Major variant gives more lights to outter areas.
   *
   * Examples:
   * - 4 lights: outter = [1,4], inner = [2,3] (50% outter, 50% inner)
   * - 6 lights: outter = [1,2,5,6], inner = [3,4] (67% outter, 33% inner)
   * - 8 lights: outter = [1,2,7,8], inner = [3,4,5,6] (50% outter, 50% inner)
   *
   * Note: Major/minor only differs when lights don't divide evenly into halves.
   *
   * @param lights Array of TrackedLight
   * @returns Array of TrackedLight
   */
  private getOutterHalfMajor(lights: TrackedLight[]): TrackedLight[] {
    const len = lights.length
    if (len <= 2) return [...lights]

    // For even numbers that divide nicely into halves
    if (len % 4 === 0) {
      const outterPerSide = len / 4 // 25% on each side = 50% total outter

      const leftOutter = lights.slice(0, outterPerSide)
      const rightOutter = lights.slice(len - outterPerSide)
      return [...leftOutter, ...rightOutter]
    } else {
      // For odd numbers or numbers that don't divide evenly, major gives more to outter
      const outterPerSide = Math.ceil(len / 4)
      const middleIndex = Math.floor(len / 2)

      const leftOutter = lights.slice(0, outterPerSide)
      const rightOutter = lights.slice(len - outterPerSide)

      // Include middle light in outter for major variant
      if (len % 2 === 1) {
        const middle = [lights[middleIndex]]
        return [...leftOutter, ...middle, ...rightOutter]
      }

      return [...leftOutter, ...rightOutter]
    }
  }

  /**
   * Retrieves the outter half of lights. Minor variant gives fewer lights to outter areas.
   *
   * Examples:
   * - 4 lights: outter = [1,4], inner = [2,3] (50% outter, 50% inner)
   * - 6 lights: outter = [1,6], inner = [2,3,4,5] (33% outter, 67% inner)
   * - 8 lights: outter = [1,2,7,8], inner = [3,4,5,6] (50% outter, 50% inner)
   *
   * Note: Major/minor only differs when lights don't divide evenly into halves.
   *
   * @param lights Array of TrackedLight
   * @returns Array of TrackedLight
   */
  private getOutterHalfMinor(lights: TrackedLight[]): TrackedLight[] {
    const len = lights.length
    if (len <= 2) return [...lights]

    // For even numbers that divide nicely into halves
    if (len % 4 === 0) {
      const outterPerSide = len / 4 // 25% on each side = 50% total outter

      const leftOutter = lights.slice(0, outterPerSide)
      const rightOutter = lights.slice(len - outterPerSide)
      return [...leftOutter, ...rightOutter]
    } else {
      // For odd numbers or numbers that don't divide evenly, minor gives less to outter
      const outterPerSide = Math.floor(len / 4)

      const leftOutter = lights.slice(0, outterPerSide)
      const rightOutter = lights.slice(len - outterPerSide)

      return [...leftOutter, ...rightOutter]
    }
  }

  /**
   * Retrieves the inner half of lights with more lights in inner area.
   *
   * Examples:
   * - 4 lights: inner = [2,3], outter = [1,4] (50% inner, 50% outter)
   * - 6 lights: inner = [3,4], outter = [1,2,5,6] (33% inner, 67% outter)
   * - 8 lights: inner = [3,4,5,6], outter = [1,2,7,8] (50% inner, 50% outter)
   *
   * @param lights Array of TrackedLight
   * @returns Array of TrackedLight
   */
  private getInnerHalfMajor(lights: TrackedLight[]): TrackedLight[] {
    const len = lights.length
    if (len <= 2) return [...lights]

    const outterLights = this.getOutterHalfMinor(lights)
    const outterIds = new Set(outterLights.map((l) => l.id))
    return lights.filter((light) => !outterIds.has(light.id))
  }

  /**
   * Retrieves the inner half of lights with fewer lights in inner area.
   *
   * Examples:
   * - 4 lights: inner = [2,3], outter = [1,4] (50% inner, 50% outter)
   * - 6 lights: inner = [2,3,4,5], outter = [1,6] (67% inner, 33% outter)
   * - 8 lights: inner = [3,4,5,6], outter = [1,2,7,8] (50% inner, 50% outter)
   *
   * Note: Major/minor only differs when lights don't divide evenly into halves.
   *
   * @param lights Array of TrackedLight
   * @returns Array of TrackedLight
   */
  private getInnerHalfMinor(lights: TrackedLight[]): TrackedLight[] {
    const len = lights.length
    if (len <= 2) return [...lights]

    const outterLights = this.getOutterHalfMajor(lights)
    const outterIds = new Set(outterLights.map((l) => l.id))
    return lights.filter((light) => !outterIds.has(light.id))
  }

  /**
   * Get the total number of DMX lights in the configuration
   */
  public getTotalDmxLightCount(): number {
    return this.config.numLights
  }

  /**
   * Sets a new lighting configuration.
   * Erases all existing data and initializes with the new configuration.
   * @param config New LightingConfiguration
   */
  public setConfiguration(config: LightingConfiguration): void {
    this.config = config
    this.initializeLights()
    this.initializeDmxLights() // Re-initialize the _dmxLights map with the new configuration
    this._lightsCache.clear() // Clear cache when configuration changes
  }

  /**
   * Shuts down the LightController by clearing all local tracking data.
   */
  public shutdown(): void {
    this._frontLights = []
    this._backLights = []
    this._strobeLights = []
    this._strobeLightIds.clear()
    this._dmxLights.clear()
    this._lightsCache.clear() // Clear cache during shutdown
    this.config = {} as LightingConfiguration
  }
}
