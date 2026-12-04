/**
 * A `Map` with a size cap and least-recently-used eviction, usable anywhere a
 * plain `Map` is expected (the slide renderers take image caches as `Map`s).
 *
 * Recency is refreshed by `get` and `set`. Renderers fetch each image from the
 * cache every time they draw, so whatever is on screen is always at the fresh
 * end; anything not drawn for `max` newer insertions is dropped. Long sessions
 * used to keep every image of every deck/theme ever shown alive for the life of
 * the window. `has` does not refresh, so existence checks don't skew recency.
 *
 * `onEvict` lets callers release resources an entry holds. Pure.
 */
export class LruMap<K, V> extends Map<K, V> {
  readonly max: number
  private readonly onEvict?: (key: K, value: V) => void

  constructor(max: number, onEvict?: (key: K, value: V) => void) {
    super()
    this.max = max
    this.onEvict = onEvict
  }

  override get(key: K): V | undefined {
    if (!super.has(key)) return undefined
    const value = super.get(key) as V
    // Re-insert to move the key to the most-recent end of the iteration order.
    super.delete(key)
    super.set(key, value)
    return value
  }

  override set(key: K, value: V): this {
    if (super.has(key)) super.delete(key)
    super.set(key, value)
    // `max` is read via the field, which isn't assigned yet if a superclass
    // constructor ever calls set (Map(iterable)); nothing is evicted then.
    while (this.max !== undefined && this.size > this.max) {
      const oldest = super.keys().next().value as K
      const evicted = super.get(oldest) as V
      super.delete(oldest)
      this.onEvict?.(oldest, evicted)
    }
    return this
  }
}
