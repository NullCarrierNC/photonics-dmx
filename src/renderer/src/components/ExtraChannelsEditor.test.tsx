/** @jest-environment jsdom */
/**
 * Tests for the "+ Add Channel" editor: adding/removing rows, the fixed-value flow, the empty→
 * undefined normalisation (never persist []), the collision warning, and the STROBE-only picker.
 */
import { describe, expect, it, jest } from '@jest/globals'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import { afterEach } from '@jest/globals'
import {
  customFixture,
  rgbFixture,
  singleChannelFixture,
  strobeFixture,
} from '../../../photonics-dmx/tests/helpers/testFixtures'
import ExtraChannelsEditor from './ExtraChannelsEditor'

afterEach(() => cleanup())

describe('ExtraChannelsEditor', () => {
  it("appends a white channel past the fixture's highest on Add Channel", () => {
    const onChange = jest.fn()
    render(<ExtraChannelsEditor light={rgbFixture()} onChange={onChange} />)
    fireEvent.click(screen.getByText('+ Add Channel'))
    expect(onChange).toHaveBeenCalledWith([{ type: 'white', channel: 5 }])
  })

  it('appends a channel at 0 when the fixture reaches the end of the universe', () => {
    const onChange = jest.fn()
    const full = rgbFixture({ extraChannels: [{ type: 'amber', channel: 512 }] })
    render(<ExtraChannelsEditor light={full} onChange={onChange} />)
    fireEvent.click(screen.getByText('+ Add Channel'))
    expect(onChange).toHaveBeenCalledWith([
      { type: 'amber', channel: 512 },
      { type: 'white', channel: 0 },
    ])
  })

  it('emits undefined (not []) when the last row is removed', () => {
    const onChange = jest.fn()
    render(
      <ExtraChannelsEditor
        light={rgbFixture({ extraChannels: [{ type: 'amber', channel: 5 }] })}
        onChange={onChange}
      />,
    )
    fireEvent.click(screen.getByLabelText('Remove Amber'))
    expect(onChange).toHaveBeenCalledWith(undefined)
  })

  it('seeds value: 0 when a row switches to Fixed value and drops it when switching away', () => {
    const onChange = jest.fn()
    render(
      <ExtraChannelsEditor
        light={rgbFixture({ extraChannels: [{ type: 'amber', channel: 5 }] })}
        onChange={onChange}
      />,
    )
    const select = screen.getByLabelText('Amber type')
    fireEvent.change(select, { target: { value: 'fixed' } })
    expect(onChange).toHaveBeenCalledWith([{ type: 'fixed', channel: 5, value: 0 }])

    onChange.mockClear()
    // Re-render as a fixed row, then switch back to a colour.
    cleanup()
    render(
      <ExtraChannelsEditor
        light={rgbFixture({ extraChannels: [{ type: 'fixed', channel: 5, value: 42 }] })}
        onChange={onChange}
      />,
    )
    fireEvent.change(screen.getByLabelText('Fixed value type'), { target: { value: 'red' } })
    expect(onChange).toHaveBeenCalledWith([{ type: 'red', channel: 5 }])
  })

  it('explains the held value box on hover', () => {
    render(
      <ExtraChannelsEditor
        light={rgbFixture({ extraChannels: [{ type: 'fixed', channel: 5, value: 42 }] })}
        onChange={jest.fn()}
      />,
    )

    expect(
      screen.getByTitle(/held on this channel whenever DMX output is running/),
    ).toContainElement(screen.getByLabelText('Fixed value held value'))
  })

  it('shows a collision warning when two channels share a DMX number', () => {
    render(
      <ExtraChannelsEditor
        light={rgbFixture({
          extraChannels: [
            { type: 'amber', channel: 2 }, // collides with base green (2)
          ],
        })}
        onChange={jest.fn()}
      />,
    )
    expect(screen.getByText(/assigned more than once/)).toBeInTheDocument()
  })

  it('offers only Dimmer and Fixed value on a dedicated strobe fixture', () => {
    render(
      <ExtraChannelsEditor
        light={strobeFixture({ extraChannels: [{ type: 'fixed', channel: 5, value: 10 }] })}
        onChange={jest.fn()}
      />,
    )
    const options = screen.getByLabelText('Fixed value type').querySelectorAll('option')
    expect(Array.from(options).map((o) => o.textContent)).toEqual(['Dimmer', 'Fixed value'])
  })

  it('offers only Dimmer and Fixed value on a single channel light', () => {
    render(
      <ExtraChannelsEditor
        light={singleChannelFixture({ extraChannels: [{ type: 'dimmer', channel: 2 }] })}
        onChange={jest.fn()}
      />,
    )
    const options = screen.getByLabelText('Dimmer type').querySelectorAll('option')
    expect(Array.from(options).map((o) => o.textContent)).toEqual(['Dimmer', 'Fixed value'])
  })

  it.each([
    ['a single channel light', singleChannelFixture(), { type: 'dimmer', channel: 2 }],
    ['a dedicated strobe', strobeFixture(), { type: 'fixed', channel: 3, value: 0 }],
  ] as const)('appends its usual channel on Add Channel for %s', (_label, light, seed) => {
    const onChange = jest.fn()
    render(<ExtraChannelsEditor light={light} onChange={onChange} />)
    fireEvent.click(screen.getByText('+ Add Channel'))
    expect(onChange).toHaveBeenCalledWith([seed])
  })

  it('offers Dimmer on a colour fixture', () => {
    render(
      <ExtraChannelsEditor
        light={rgbFixture({ extraChannels: [{ type: 'amber', channel: 5 }] })}
        onChange={jest.fn()}
      />,
    )
    const options = screen.getByLabelText('Amber type').querySelectorAll('option')
    expect(Array.from(options).map((o) => o.textContent)).toContain('Dimmer')
  })

  it('shows no held value box on a dimmer row', () => {
    render(
      <ExtraChannelsEditor
        light={rgbFixture({ extraChannels: [{ type: 'dimmer', channel: 5 }] })}
        onChange={jest.fn()}
      />,
    )
    expect(screen.getByLabelText('Dimmer DMX channel')).toBeInTheDocument()
    expect(screen.queryByLabelText('Dimmer held value')).toBeNull()
  })

  it.each([
    ['a trimmed colour row', { type: 'amber', channel: 5, scale: 40 }, 'Amber type'],
    ['a fixed row', { type: 'fixed', channel: 5, value: 42 }, 'Fixed value type'],
  ] as const)('drops the trim and held value when %s switches to Dimmer', (_label, row, select) => {
    const onChange = jest.fn()
    render(<ExtraChannelsEditor light={rgbFixture({ extraChannels: [row] })} onChange={onChange} />)
    fireEvent.change(screen.getByLabelText(select), { target: { value: 'dimmer' } })
    expect(onChange).toHaveBeenCalledWith([{ type: 'dimmer', channel: 5 }])
  })

  it('reports a channel number when the user leaves the field, not per keystroke', () => {
    const onChange = jest.fn()
    render(
      <ExtraChannelsEditor
        light={rgbFixture({ extraChannels: [{ type: 'amber', channel: 5 }] })}
        onChange={onChange}
      />,
    )
    const field = screen.getByLabelText('Amber DMX channel')

    fireEvent.change(field, { target: { value: '1' } })
    fireEvent.change(field, { target: { value: '12' } })
    expect(onChange).not.toHaveBeenCalled()

    fireEvent.blur(field)
    expect(onChange).toHaveBeenCalledWith([{ type: 'amber', channel: 12 }])
  })

  it('marks a channel at 0 as not used, with no error state', () => {
    render(
      <ExtraChannelsEditor
        light={rgbFixture({ extraChannels: [{ type: 'amber', channel: 0 }] })}
        onChange={jest.fn()}
      />,
    )
    expect(screen.getByLabelText('Amber DMX channel').className).not.toContain('text-red-500')
    expect(screen.getByText('Not used')).toBeTruthy()
  })

  it('shows no held value for a fixed channel at 0', () => {
    render(
      <ExtraChannelsEditor
        light={rgbFixture({ extraChannels: [{ type: 'fixed', channel: 0, value: 40 }] })}
        onChange={jest.fn()}
      />,
    )
    expect(screen.queryByLabelText('Fixed value held value')).toBeNull()
    expect(screen.getByText('Not used')).toBeTruthy()
  })

  it('accepts a channel number above 255 (the model allows 1–512)', () => {
    const onChange = jest.fn()
    render(
      <ExtraChannelsEditor
        light={rgbFixture({ extraChannels: [{ type: 'amber', channel: 5 }] })}
        onChange={onChange}
      />,
    )
    fireEvent.change(screen.getByLabelText('Amber DMX channel'), { target: { value: '400' } })
    fireEvent.blur(screen.getByLabelText('Amber DMX channel'))
    expect(onChange).toHaveBeenCalledWith([{ type: 'amber', channel: 400 }])
  })

  it('clamps a channel number above 512 down to 512', () => {
    const onChange = jest.fn()
    render(
      <ExtraChannelsEditor
        light={rgbFixture({ extraChannels: [{ type: 'amber', channel: 5 }] })}
        onChange={onChange}
      />,
    )
    fireEvent.change(screen.getByLabelText('Amber DMX channel'), { target: { value: '600' } })
    fireEvent.blur(screen.getByLabelText('Amber DMX channel'))
    expect(onChange).toHaveBeenCalledWith([{ type: 'amber', channel: 512 }])
  })
})

describe('ExtraChannelsEditor on a custom light', () => {
  it('starts with a dimmer channel on 1', () => {
    const onChange = jest.fn()
    render(<ExtraChannelsEditor light={customFixture()} onChange={onChange} />)
    fireEvent.click(screen.getByText('+ Add Channel'))
    expect(onChange).toHaveBeenCalledWith([{ type: 'dimmer', channel: 1 }])
  })

  it('offers every channel type', () => {
    render(
      <ExtraChannelsEditor
        light={customFixture({ extraChannels: [{ type: 'dimmer', channel: 1 }] })}
        onChange={jest.fn()}
      />,
    )
    const options = screen.getByLabelText('Dimmer type').querySelectorAll('option')
    expect(Array.from(options).map((o) => o.textContent)).toEqual(
      expect.arrayContaining(['Red', 'Green', 'Blue', 'White', 'Dimmer', 'Fixed value']),
    )
  })

  it('marks its first channel as the address, which needs a channel number', () => {
    render(
      <ExtraChannelsEditor
        light={customFixture({
          extraChannels: [
            { type: 'red', channel: 0 },
            { type: 'green', channel: 0 },
          ],
        })}
        onChange={jest.fn()}
      />,
    )
    const first = screen.getByLabelText('Red DMX channel')
    expect(first.getAttribute('min')).toBe('1')
    expect(first.className).toContain('text-red-500')
    expect(screen.getByText('Address')).toBeTruthy()
    expect(screen.getByLabelText('Green DMX channel').getAttribute('min')).toBe('0')
    expect(screen.getAllByText('Not used')).toHaveLength(1)
  })

  it('heads the list as the channels of the light', () => {
    render(<ExtraChannelsEditor light={customFixture()} onChange={jest.fn()} />)
    expect(screen.getByRole('heading', { name: 'Channels' })).toBeTruthy()
  })
})

describe('ExtraChannelsEditor strobe speed channel', () => {
  const typesOffered = (label: string): Array<string | null> =>
    Array.from(screen.getByLabelText(label).querySelectorAll('option')).map((o) => o.textContent)

  it('is offered on a custom light', () => {
    render(
      <ExtraChannelsEditor
        light={customFixture({ extraChannels: [{ type: 'dimmer', channel: 1 }] })}
        onChange={jest.fn()}
      />,
    )
    expect(typesOffered('Dimmer type')).toContain('Strobe Speed')
  })

  it('is offered once, on the channel that holds it', () => {
    render(
      <ExtraChannelsEditor
        light={customFixture({
          extraChannels: [
            { type: 'dimmer', channel: 1 },
            { type: 'strobe', channel: 2 },
          ],
        })}
        onChange={jest.fn()}
      />,
    )
    expect(typesOffered('Dimmer type')).not.toContain('Strobe Speed')
    expect(typesOffered('Strobe Speed type')).toContain('Strobe Speed')
  })

  it('is not offered on an RGB fixture, which has the hardware strobe option', () => {
    render(
      <ExtraChannelsEditor
        light={rgbFixture({ extraChannels: [{ type: 'amber', channel: 5 }] })}
        onChange={jest.fn()}
      />,
    )
    expect(typesOffered('Amber type')).not.toContain('Strobe Speed')
  })

  it('holds no value and no trim', () => {
    const onChange = jest.fn()
    render(
      <ExtraChannelsEditor
        light={customFixture({ extraChannels: [{ type: 'red', channel: 3, scale: 80 }] })}
        onChange={onChange}
      />,
    )
    fireEvent.change(screen.getByLabelText('Red type'), { target: { value: 'strobe' } })
    expect(onChange).toHaveBeenCalledWith([{ type: 'strobe', channel: 3 }])
  })
})
