import { EXTRA_PACKAGE_RE, MAX_EXTRA_PACKAGES, isPrivilegeToolPackage } from '../../main/services/sandbox-packages'

// ---------------------------------------------------------------------------
// extra-packages.ts — renderer-safe wrapper around sandbox-packages.ts (#0041),
// the same pattern as allowlist-validate.ts.
//
// sandbox-packages.ts has no runtime imports (enforced by its own test), so
// importing it here pulls no Node-only module into the renderer bundle.
// ---------------------------------------------------------------------------

export type DraftProblem = 'syntax' | 'duplicate' | 'full' | null

export interface PackageDraftCheck {
  /** Trimmed and lower-cased. */
  normalized: string
  /** `null` for an empty draft: the editor shows no live problem until something is typed. */
  problem: DraftProblem
}

export function checkPackageDraft(draft: string, entries: readonly string[]): PackageDraftCheck {
  const normalized = draft.trim().toLowerCase()
  if (normalized === '') return { normalized, problem: null }
  if (!EXTRA_PACKAGE_RE.test(normalized)) return { normalized, problem: 'syntax' }
  if (entries.includes(normalized)) return { normalized, problem: 'duplicate' }
  if (entries.length >= MAX_EXTRA_PACKAGES) return { normalized, problem: 'full' }
  return { normalized, problem: null }
}

export { isPrivilegeToolPackage, EXTRA_PACKAGE_RE, MAX_EXTRA_PACKAGES }
