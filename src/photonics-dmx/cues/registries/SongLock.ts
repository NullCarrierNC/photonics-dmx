/**
 * The Once Per Song lock one selection policy keeps for the live song: whether it holds, the
 * choice it holds the song to, and the pick playing now that a mid-song switch locks.
 */
export class SongLock<T> {
  private songLive = false
  private engaged = false
  private choice: T | null = null
  private playing: T | null = null

  /** Whether the lock holds the song, seeded or not. */
  public get holds(): boolean {
    return this.engaged
  }

  /** The choice the song is held to, or null until one is seeded. */
  public get held(): T | null {
    return this.choice
  }

  /** A song starts, held from its first pick when the mode is once per song. */
  public songStarted(oncePerSong: boolean): void {
    this.songLive = true
    this.engaged = oncePerSong
    this.choice = null
    this.playing = null
  }

  /** The song ends, or the policy resets, and nothing is held. */
  public songEnded(): void {
    this.songLive = false
    this.engaged = false
    this.choice = null
    this.playing = null
  }

  /** The mode leaves once per song. */
  public release(): void {
    this.engaged = false
    this.choice = null
  }

  /**
   * The mode switches to once per song. During a live song the lock holds at once, on the pick
   * playing now, and the next pick seeds it when the policy rolled none. Returns whether it
   * engaged.
   */
  public engageMidSong(): boolean {
    if (!this.songLive || this.engaged) return false
    this.engaged = true
    this.choice = this.playing
    return true
  }

  /** Hold the song to `choice` while the lock holds. */
  public seed(choice: T): void {
    if (this.engaged) this.choice = choice
  }

  /** What plays now, or null for nothing a mid-song switch should hold the song to. */
  public notePlaying(playing: T | null): void {
    this.playing = playing
  }

  /** Drop the held choice and the playing pick when they match, so neither can seed or hold. */
  public forget(matches: (value: T) => boolean): void {
    if (this.choice !== null && matches(this.choice)) this.choice = null
    if (this.playing !== null && matches(this.playing)) this.playing = null
  }
}
