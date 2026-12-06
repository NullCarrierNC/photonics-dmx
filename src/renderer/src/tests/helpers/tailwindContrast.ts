/**
 * WCAG contrast of rendered elements, from the Tailwind colour classes on them and their
 * ancestors, in either theme. Colours come from the theme Tailwind builds the app with.
 */
import { readFileSync } from 'fs'
import { dirname, join } from 'path'

export type Theme = 'light' | 'dark'

/** Gamma-encoded sRGB, each channel 0 to 1. */
interface Rgb {
  r: number
  g: number
  b: number
}

interface ClassColour {
  rgb: Rgb
  alpha: number
}

const WHITE: Rgb = { r: 1, g: 1, b: 1 }

const clamp01 = (v: number): number => Math.min(1, Math.max(0, v))

const encode = (linear: number): number =>
  linear <= 0.0031308 ? 12.92 * linear : 1.055 * Math.pow(linear, 1 / 2.4) - 0.055

const decode = (channel: number): number =>
  channel <= 0.04045 ? channel / 12.92 : Math.pow((channel + 0.055) / 1.055, 2.4)

/** OKLCH to gamma-encoded sRGB, clipped to the sRGB gamut. */
function oklchToRgb(lightness: number, chroma: number, hueDeg: number): Rgb {
  const h = (hueDeg * Math.PI) / 180
  const a = chroma * Math.cos(h)
  const b = chroma * Math.sin(h)
  const l = Math.pow(lightness + 0.3963377774 * a + 0.2158037573 * b, 3)
  const m = Math.pow(lightness - 0.1055613458 * a - 0.0638541728 * b, 3)
  const s = Math.pow(lightness - 0.0894841775 * a - 1.291485548 * b, 3)
  return {
    r: encode(clamp01(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s)),
    g: encode(clamp01(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s)),
    b: encode(clamp01(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s)),
  }
}

function parseColour(value: string): Rgb {
  const oklch = /^oklch\(([\d.]+)% ([\d.]+) ([\d.]+)\)$/.exec(value)
  if (oklch) return oklchToRgb(Number(oklch[1]) / 100, Number(oklch[2]), Number(oklch[3]))
  const hex = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(value)
  if (hex) {
    const [r, g, b] = hex.slice(1).map((d) => parseInt(d + d, 16) / 255)
    return { r, g, b }
  }
  throw new Error(`Unsupported colour value ${value}`)
}

const THEME_CSS = readFileSync(
  join(dirname(require.resolve('tailwindcss/package.json')), 'theme.css'),
  'utf8',
)

/** A palette name such as `gray-800` or `white`, or null for a non-colour suffix like `sm`. */
function paletteColour(name: string): Rgb | null {
  const value = new RegExp(`--color-${name}: ([^;]+);`).exec(THEME_CSS)?.[1]
  if (!value) return null
  return parseColour(value)
}

/**
 * The `text-` or `bg-` colour a class list gives in a theme, a `dark:` class winning in dark mode.
 * Classes under any other variant (hover, focus, disabled) are ignored.
 */
function classColour(className: string, prefix: 'text' | 'bg', theme: Theme): ClassColour | null {
  let base: ClassColour | null = null
  let dark: ClassColour | null = null
  for (const token of className.split(/\s+/)) {
    const isDark = token.startsWith('dark:')
    const utility = isDark ? token.slice('dark:'.length) : token
    const match = new RegExp(`^${prefix}-([a-z]+(?:-\\d+)?)(?:/(\\d+))?$`).exec(utility)
    if (!match) continue
    const rgb = paletteColour(match[1])
    if (!rgb) continue
    const colour = { rgb, alpha: match[2] ? Number(match[2]) / 100 : 1 }
    if (isDark) dark = colour
    else base = colour
  }
  return theme === 'dark' ? dark ?? base : base
}

function composite(top: ClassColour, under: Rgb): Rgb {
  const mix = (t: number, u: number): number => t * top.alpha + u * (1 - top.alpha)
  return { r: mix(top.rgb.r, under.r), g: mix(top.rgb.g, under.g), b: mix(top.rgb.b, under.b) }
}

const luminance = ({ r, g, b }: Rgb): number =>
  0.2126 * decode(r) + 0.7152 * decode(g) + 0.0722 * decode(b)

function ratio(a: Rgb, b: Rgb): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

function ancestry(element: Element): Element[] {
  const chain: Element[] = []
  for (let node: Element | null = element; node; node = node.parentElement) chain.unshift(node)
  return chain
}

/** The colour painted behind an element: its own and its ancestors' backgrounds over white. */
function backgroundOf(element: Element, theme: Theme): Rgb {
  return ancestry(element).reduce((under, node) => {
    const bg = classColour(node.getAttribute('class') ?? '', 'bg', theme)
    return bg ? composite(bg, under) : under
  }, WHITE)
}

/** The contrast of an element's text against what is painted behind it, in a theme. */
export function textContrast(element: Element, theme: Theme): number {
  const background = backgroundOf(element, theme)
  const owner = ancestry(element)
    .reverse()
    .map((node) => classColour(node.getAttribute('class') ?? '', 'text', theme))
    .find((colour) => colour !== null)
  if (!owner) throw new Error('No text colour class on the element or its ancestors')
  return ratio(composite(owner, background), background)
}
