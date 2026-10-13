/** @jest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it } from '@jest/globals'
import { act, render } from '@testing-library/react'
import { useRef } from 'react'
import {
  GROUP_LABEL_WIDTH_VAR,
  SWITCH_SLOT_WIDTH_VAR,
  useWrapAlignedColumns,
} from './useWrapAlignedColumns'

/** jsdom has no layout, so each group reports its line's top from here. */
let groupTops: [number, number] = [0, 0]
let observed: (() => void) | null = null

class FakeResizeObserver {
  constructor(private readonly callback: () => void) {}
  observe(): void {
    observed = this.callback
  }
  disconnect(): void {
    observed = null
  }
}

const offsetTop = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetTop')
const getRect = HTMLElement.prototype.getBoundingClientRect

beforeEach(() => {
  groupTops = [0, 0]
  ;(globalThis as { ResizeObserver?: unknown }).ResizeObserver = FakeResizeObserver
  Object.defineProperty(HTMLElement.prototype, 'offsetTop', {
    configurable: true,
    get(this: HTMLElement) {
      const index = this.dataset.groupIndex
      return index === undefined ? 0 : groupTops[Number(index)]
    },
  })
  // Each element reports the width in its `data-width`.
  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    return { width: Number(this.dataset.width ?? 0) } as DOMRect
  }
})

afterEach(() => {
  delete (globalThis as { ResizeObserver?: unknown }).ResizeObserver
  if (offsetTop) Object.defineProperty(HTMLElement.prototype, 'offsetTop', offsetTop)
  HTMLElement.prototype.getBoundingClientRect = getRect
})

function Bar() {
  const ref = useRef<HTMLDivElement>(null)
  useWrapAlignedColumns(ref)
  return (
    <div ref={ref} data-testid="bar">
      <div role="group" data-group-index="0">
        <span data-group-label data-width="40">
          Mode:
        </span>
        <span data-switch-slot data-width="80.4" />
        <span data-switch-slot data-width="116" />
      </div>
      <div role="group" data-group-index="1">
        <span data-group-label data-width="56">
          DMX Out:
        </span>
        <span data-switch-slot data-width="112.2" />
      </div>
    </div>
  )
}

const widths = (bar: HTMLElement) => [
  bar.style.getPropertyValue(GROUP_LABEL_WIDTH_VAR),
  bar.style.getPropertyValue(SWITCH_SLOT_WIDTH_VAR),
]

describe('useWrapAlignedColumns', () => {
  it('leaves every label and slot at its natural width while the groups share a line', () => {
    const { getByTestId } = render(<Bar />)

    expect(widths(getByTestId('bar'))).toEqual(['', ''])
  })

  it('gives the labels the widest label and the slots the widest slot once the groups wrap', () => {
    groupTops = [0, 30]
    const { getByTestId } = render(<Bar />)

    expect(widths(getByTestId('bar'))).toEqual(['56px', '116px'])
  })

  it('follows the bar as it widens back onto one line and narrows again', () => {
    groupTops = [0, 30]
    const { getByTestId } = render(<Bar />)
    const bar = getByTestId('bar')

    groupTops = [0, 0]
    act(() => observed?.())
    expect(widths(bar)).toEqual(['', ''])

    groupTops = [0, 30]
    act(() => observed?.())
    expect(widths(bar)).toEqual(['56px', '116px'])
  })
})
