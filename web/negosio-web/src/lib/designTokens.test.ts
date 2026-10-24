/// <reference types="node" />
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { contrastRatio } from './contrast'

// The design tokens are checked where they are DEFINED (index.css), so a palette edit that breaks WCAG contrast fails here.
// This verifies colour pairs only. It is not a WCAG conformance claim: focus order, labels, zoom, target size and screen-reader
// behaviour are checked separately (browser scenes) and by people.

const css = readFileSync(new URL('../index.css', import.meta.url), 'utf8')
const block = (selector: string) => {
  const start = css.indexOf(selector)
  expect(start, `${selector} exists`).toBeGreaterThanOrEqual(0)
  return css.slice(start, css.indexOf('}', start))
}
const token = (src: string, name: string) => {
  const m = src.match(new RegExp(`${name}:\\s*(#[0-9a-fA-F]{6})`))
  expect(m, `${name} defined`).not.toBeNull()
  return m![1].toLowerCase()
}
const cr = contrastRatio
const AA = 4.5
const NON_TEXT = 3

const base = block('@theme {')
const resto = block('.theme-resto {')
const clinic = block('.theme-clinic {')
const dark = block(":root[data-mode='dark'] {")
const darkResto = block(":root[data-mode='dark'] .theme-resto {")
const darkClinic = block(":root[data-mode='dark'] .theme-clinic {")

describe('reference calculations from the design brief', () => {
  it('match the published values', () => {
    expect(cr('#ffffff', '#2563eb')).toBeCloseTo(5.17, 1)
    expect(cr('#ffffff', '#0f766e')).toBeCloseTo(5.47, 1)
    expect(cr('#ffffff', '#1769aa')).toBeCloseTo(5.77, 1)
    expect(cr('#ffffff', '#25b5ac')).toBeCloseTo(2.54, 1)
    expect(cr('#ffffff', '#217dbb')).toBeCloseTo(4.45, 1)
    expect(cr('#cbd5e1', '#ffffff')).toBeCloseTo(1.48, 1)
  })
})

describe('light neutrals', () => {
  const canvas = token(base, '--color-background')
  const surface = token(base, '--color-surface')
  const subtle = token(base, '--color-surface-subtle')

  it('uses the brief values', () => {
    expect([canvas, surface, subtle]).toEqual(['#f8fafc', '#ffffff', '#f1f5f9'])
    expect(token(base, '--color-text-primary')).toBe('#0f172a')
    expect(token(base, '--color-text-secondary')).toBe('#475569')
    // Deliberate deviation from the brief's #64748B, which is 4.34:1 on surface-subtle (fails AA); see index.css.
    expect(token(base, '--color-text-muted')).toBe('#617086')
    expect(cr('#64748b', '#f1f5f9')).toBeLessThan(AA)
    expect(token(base, '--color-border-subtle')).toBe('#cbd5e1')
    expect(token(base, '--color-border-control')).toBe('#64748b')
    // Existing controls use border-border-strong, so it IS the control boundary.
    expect(token(base, '--color-border-strong')).toBe(token(base, '--color-border-control'))
    expect(cr(token(base, '--color-border-strong'), surface)).toBeGreaterThanOrEqual(NON_TEXT)
    expect(token(base, '--color-focus-ring')).toBe('#2563eb')
  })

  it('every text level is readable on every surface', () => {
    for (const bg of [canvas, surface, subtle]) {
      for (const t of ['--color-text-primary', '--color-text-secondary', '--color-text-muted']) {
        expect(cr(token(base, t), bg), `${t} on ${bg}`).toBeGreaterThanOrEqual(AA)
      }
    }
  })

  it('the boundary of a control is visible (>= 3:1) while the subtle border is only for grouping', () => {
    expect(cr(token(base, '--color-border-control'), surface)).toBeGreaterThanOrEqual(NON_TEXT)
    expect(cr(token(base, '--color-border-control'), subtle)).toBeGreaterThanOrEqual(NON_TEXT)
    expect(cr(token(base, '--color-border-subtle'), surface)).toBeLessThan(NON_TEXT)
  })

  it('the focus ring is visible against white and the canvas', () => {
    expect(cr(token(base, '--color-focus-ring'), surface)).toBeGreaterThanOrEqual(NON_TEXT)
    expect(cr(token(base, '--color-focus-ring'), canvas)).toBeGreaterThanOrEqual(NON_TEXT)
  })
})

describe.each([
  ['Retail', base, { action: '#2563eb', selectedBg: '#eff6ff' }],
  ['Resto', resto, { action: '#0f766e', selectedBg: '#e6f7f5' }],
  ['Clinic', clinic, { action: '#1769aa', selectedBg: '#e7f3fc' }],
] as const)('%s module (light)', (_name, src, expected) => {
  const on = token(base, '--color-on-primary')

  it('uses the brief values', () => {
    expect(token(src, '--color-primary-600')).toBe(expected.action)
    expect(token(src, '--color-primary-50')).toBe(expected.selectedBg)
  })

  it('every action state keeps readable text: rest, hover and pressed', () => {
    for (const step of ['--color-primary-600', '--color-primary-700', '--color-primary-800']) {
      expect(cr(on, token(src, step)), step).toBeGreaterThanOrEqual(AA)
    }
  })

  it('the selected label and its indicator are visible on the selection background and on white', () => {
    expect(cr(token(src, '--color-primary-600'), token(src, '--color-primary-50'))).toBeGreaterThanOrEqual(AA)
    expect(cr(token(src, '--color-primary-600'), '#ffffff')).toBeGreaterThanOrEqual(NON_TEXT)
  })

  it('pressed is darker than hover, which is darker than rest (a visible state change)', () => {
    const l = (t: string) => cr('#000000', token(src, t))
    expect(l('--color-primary-700')).toBeLessThan(l('--color-primary-600'))
    expect(l('--color-primary-800')).toBeLessThan(l('--color-primary-700'))
  })

  it('the decorative accent is never a text or control colour (it fails on white)', () => {
    expect(cr(token(src, '--color-accent'), '#ffffff')).toBeLessThan(AA)
  })
})

describe('status colours (same meaning in every module)', () => {
  const kinds = [
    ['success', '#15803d'],
    ['warning', '#b45309'],
    ['danger', '#b91c1c'],
    ['info', '#1d4ed8'],
  ] as const

  it.each(kinds)('%s uses the brief foreground and is readable on white', (kind, hex) => {
    expect(token(base, `--color-${kind}`)).toBe(hex)
    expect(cr(hex, '#ffffff')).toBeGreaterThanOrEqual(AA)
  })

  it.each(kinds)('%s text is readable on its own tint, in every surface it is used on', (kind) => {
    const tint = token(base, `--color-${kind}-light`)
    const strong = token(base, `--color-${kind}-strong`)
    expect(cr(strong, tint), `${kind}-strong on tint`).toBeGreaterThanOrEqual(AA)
    expect(cr(strong, '#ffffff')).toBeGreaterThanOrEqual(AA)
    expect(cr(token(base, `--color-${kind}`), tint), `${kind} on tint`).toBeGreaterThanOrEqual(AA)
  })

  it('a white label on the destructive button passes (it was white on #EF4444, 3.76:1)', () => {
    expect(cr('#ffffff', token(base, '--color-danger'))).toBeGreaterThanOrEqual(AA)
    expect(cr('#ffffff', token(base, '--color-danger-strong'))).toBeGreaterThanOrEqual(AA)
  })
})

describe('dark mode (PREPARED architecture only - not exposed, not visually verified)', () => {
  const surface = token(dark, '--color-surface')
  const canvas = token(dark, '--color-background')
  const subtle = token(dark, '--color-surface-subtle')

  it('uses the brief neutrals', () => {
    expect([canvas, surface, subtle]).toEqual(['#0f172a', '#1e293b', '#172033'])
    expect(token(dark, '--color-text-primary')).toBe('#f1f5f9')
    expect(token(dark, '--color-text-secondary')).toBe('#cbd5e1')
    expect(token(dark, '--color-text-muted')).toBe('#94a3b8')
    expect(token(dark, '--color-focus-ring')).toBe('#7dd3fc')
  })

  it('text is readable on every dark surface', () => {
    for (const bg of [canvas, surface, subtle]) {
      for (const t of ['--color-text-primary', '--color-text-secondary', '--color-text-muted']) {
        expect(cr(token(dark, t), bg), `${t} on ${bg}`).toBeGreaterThanOrEqual(AA)
      }
    }
  })

  it('control boundary and focus ring stay visible', () => {
    expect(cr(token(dark, '--color-border-control'), surface)).toBeGreaterThanOrEqual(NON_TEXT)
    expect(cr(token(dark, '--color-focus-ring'), surface)).toBeGreaterThanOrEqual(NON_TEXT)
    expect(cr(token(dark, '--color-focus-ring'), canvas)).toBeGreaterThanOrEqual(NON_TEXT)
  })

  it.each([
    ['Retail', dark, '#60a5fa'],
    ['Resto', darkResto, '#5eead4'],
    ['Clinic', darkClinic, '#7dd3fc'],
  ] as const)('%s: dark action uses dark text, and selection text is readable on the dark selection background', (_n, src, accent) => {
    expect(token(src, '--color-primary-600')).toBe(accent)
    expect(token(src, '--color-primary-50')).toBe('#1e293b')
    expect(cr(token(dark, '--color-on-primary'), accent)).toBeGreaterThanOrEqual(AA)
    expect(cr(accent, token(src, '--color-primary-50'))).toBeGreaterThanOrEqual(AA)
  })

  it.each(['success', 'warning', 'danger', 'info'])('%s keeps its foreground readable on the dark surface and on its tint', (kind) => {
    expect(cr(token(dark, `--color-${kind}`), surface)).toBeGreaterThanOrEqual(AA)
    expect(cr(token(dark, `--color-${kind}-strong`), token(dark, `--color-${kind}-light`))).toBeGreaterThanOrEqual(AA)
    expect(cr(token(dark, `--color-${kind}`), token(dark, `--color-${kind}-light`))).toBeGreaterThanOrEqual(AA)
  })
})

describe('prepared KDS type scale', () => {
  it('ticket text is at least 24px (the real distance-readability test needs hardware)', () => {
    const m = base.match(/--text-kds:\s*([\d.]+)rem/)
    expect(m).not.toBeNull()
    expect(parseFloat(m![1]) * 16).toBeGreaterThanOrEqual(24)
  })
})

describe('source guard: the decorative accent is never a text-bearing background', () => {
  const files: string[] = []
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name)
      if (statSync(full).isDirectory()) walk(full)
      else if (/\.tsx$/.test(name)) files.push(full)
    }
  }
  walk(new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))

  it('no element combines bg-accent with white text', () => {
    const offenders: string[] = []
    for (const f of files) {
      const text = readFileSync(f, 'utf8')
      for (const m of text.matchAll(/className=(?:"([^"]*)"|\{`([^`]*)`\})/g)) {
        const cls = m[1] ?? m[2] ?? ''
        if (/\bbg-accent\b/.test(cls) && /\btext-(white|on-primary)\b/.test(cls)) offenders.push(`${f}: ${cls}`)
      }
    }
    expect(offenders).toEqual([])
  })
})
