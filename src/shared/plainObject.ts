const objectSource = Function.prototype.toString.call(Object)

/**
 * A plain object: one made by an object literal, `JSON.parse` or a structured clone, whose prototype
 * is null or an `Object.prototype`, this realm's or another's. A date, a map or a class instance is
 * not one.
 */
export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) return false
  const prototype: object | null = Object.getPrototypeOf(value)
  if (prototype === Object.prototype || prototype === null) return true
  // Another realm's Object.prototype has no prototype of its own and that realm's Object as its
  // constructor.
  if (Object.getPrototypeOf(prototype) !== null) return false
  const constructor: unknown = Object.getOwnPropertyDescriptor(prototype, 'constructor')?.value
  return (
    typeof constructor === 'function' &&
    Function.prototype.toString.call(constructor) === objectSource
  )
}
