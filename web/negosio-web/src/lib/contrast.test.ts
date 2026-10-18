/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { contrastRatio } from './contrast'

// Read from disk: Vitest replaces CSS imports (even `?raw`) with an empty string.
const css = readFileSync(new URL('../index.css', import.meta.url), 'utf8')

// Returns '' when the block is missing (no assertion at collection time); every test then fails on its token lookup.
const block = (selector: string) => {
  const start = css.indexOf(selector)
  return start === -1 ? '' : css.slice(start, css.indexOf('}', start))
}
const token = (src: string, name: string) => {
  const m = src.match(new RegExp(`${name}:\\s*(#[0-9a-fA-F]{6})`))
  expect(m, `${name} defined`).not.toBeNull()
  return m![1].toLowerCase()
}

describe('contrastRatio', () => {
  it('matches known WCAG values', () => {
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 1)
    expect(contrastRatio('#0f766e', '#ffffff')).toBeCloseTo(5.47, 1)
  })
})

describe('Resto theme tokens (scoped under .theme-resto)', () => {
  const resto = block('.theme-resto {')

  it('uses the approved palette', () => {
    expect(token(resto, '--color-primary-50')).toBe('#e6f7f5')
    expect(token(resto, '--color-primary-400')).toBe('#25b5ac')
    expect(token(resto, '--color-primary-600')).toBe('#0f766e')
  })

  it('button fill, focus ring and hover meet WCAG AA with white', () => {
    expect(contrastRatio('#ffffff', token(resto, '--color-primary-600'))).toBeGreaterThanOrEqual(4.5)
    expect(contrastRatio('#ffffff', token(resto, '--color-primary-500'))).toBeGreaterThanOrEqual(4.5) // focus ring uses 500
    expect(contrastRatio('#ffffff', token(resto, '--color-primary-700'))).toBeGreaterThanOrEqual(7)
  })

  it('keeps small text readable on mint selections', () => {
    expect(contrastRatio(token(resto, '--color-primary-700'), token(resto, '--color-primary-50'))).toBeGreaterThanOrEqual(4.5)
  })

  it('never relies on the turquoise accent for text or focus (it fails on white)', () => {
    expect(contrastRatio(token(resto, '--color-primary-400'), '#ffffff')).toBeLessThan(3)
  })
})

describe('Retail tokens are untouched', () => {
  const theme = block('@theme {')
  it('keeps the blue brand scale', () => {
    expect(token(theme, '--color-primary-600')).toBe('#2563eb')
    expect(token(theme, '--color-primary-50')).toBe('#eff6ff')
  })
})
