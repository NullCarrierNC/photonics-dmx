import * as vm from 'vm'
import { isPlainObject } from '../plainObject'

describe('isPlainObject', () => {
  it.each([
    ['an object literal', { a: 1 }],
    ['a null-prototype object', Object.create(null)],
    ['a parsed object', JSON.parse('{"a":1}')],
    ['an object from another realm', vm.runInNewContext('({ a: 1 })')],
    ['a structured clone', structuredClone({ a: { b: [1] } })],
  ])('accepts %s', (_, value) => {
    expect(isPlainObject(value)).toBe(true)
  })

  it.each([
    ['null', null],
    ['a list', [1]],
    ['a date', new Date(0)],
    ['a map', new Map()],
    ['a class instance', new (class Thing {})()],
    ['a date from another realm', vm.runInNewContext('new Date(0)')],
    ['a list from another realm', vm.runInNewContext('[1]')],
    ['an object made from a null-prototype one', Object.create(Object.create(null))],
  ])('refuses %s', (_, value) => {
    expect(isPlainObject(value)).toBe(false)
  })
})
