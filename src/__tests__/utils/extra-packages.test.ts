import { describe, it, expect } from 'vitest'
import { EXTRA_PACKAGE_RE, MAX_EXTRA_PACKAGES, checkPackageDraft, isPrivilegeToolPackage } from '../../renderer/utils/extra-packages'

describe('checkPackageDraft', () => {
  it('trims and lower-cases', () => {
    expect(checkPackageDraft('  RipGrep ', [])).toEqual({ normalized: 'ripgrep', problem: null })
  })

  it('has no problem for an empty or blank draft', () => {
    expect(checkPackageDraft('', [])).toEqual({ normalized: '', problem: null })
    expect(checkPackageDraft('   ', [])).toEqual({ normalized: '', problem: null })
  })

  it.each(['a b', '-x', 'a=1', '+x', 'a'.repeat(65), 'é'])('flags %j as a syntax problem', (draft) => {
    expect(checkPackageDraft(draft, []).problem).toBe('syntax')
  })

  it('accepts names with + . _ -', () => {
    expect(checkPackageDraft('libstdc++-dev', []).problem).toBeNull()
    expect(checkPackageDraft('python-3.12', []).problem).toBeNull()
  })

  it('flags a duplicate, case-insensitively', () => {
    expect(checkPackageDraft('Git', ['git'])).toEqual({ normalized: 'git', problem: 'duplicate' })
  })

  it('flags a full list, but a duplicate or syntax problem wins over full', () => {
    const full = Array.from({ length: MAX_EXTRA_PACKAGES }, (_, i) => `pkg${i}`)
    expect(checkPackageDraft('new', full).problem).toBe('full')
    expect(checkPackageDraft('pkg1', full).problem).toBe('duplicate')
    expect(checkPackageDraft('Bad Name', full).problem).toBe('syntax')
    expect(checkPackageDraft('new', full.slice(1)).problem).toBeNull()
  })
})

describe('re-exports', () => {
  it('exposes the shared grammar, limit and privilege check', () => {
    expect(EXTRA_PACKAGE_RE.test('xvfb')).toBe(true)
    expect(MAX_EXTRA_PACKAGES).toBe(64)
    expect(isPrivilegeToolPackage('sudo')).toBe(true)
    expect(isPrivilegeToolPackage('git')).toBe(false)
  })
})
