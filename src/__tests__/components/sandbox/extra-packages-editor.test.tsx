import React, { useState } from 'react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, act } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { PackageLookupResult, PackageIndexRefreshResult } from '@main/types/sandbox'
import { ExtraPackagesEditor } from '../../../renderer/components/sandbox/ExtraPackagesEditor'
import { useSandboxStore } from '../../../renderer/stores/sandbox-store'

// ---------------------------------------------------------------------------
// ExtraPackagesEditor (#0041, TRD §3.6, §7.3), with a mocked store.
// ---------------------------------------------------------------------------

const lookupPackage = vi.fn<(name: string) => Promise<PackageLookupResult>>()
const refreshPackageIndex = vi.fn<() => Promise<PackageIndexRefreshResult>>()
const CACHED = { fetchedAt: new Date(Date.now() - 3 * 60_000).toISOString(), packageCount: 14652 }

function setStore(packageIndex: typeof CACHED | { fetchedAt: null; packageCount: null } | null): void {
  useSandboxStore.setState({ lookupPackage, refreshPackageIndex, packageIndex })
}

function Controlled({
  initial = [],
  skin,
  onAddSpy,
  failSaves = false,
}: {
  initial?: string[]
  skin?: 'office' | 'realm'
  onAddSpy?: (n: string) => void
  failSaves?: boolean
}): React.ReactElement {
  const [entries, setEntries] = useState<string[]>(initial)
  return (
    <ExtraPackagesEditor
      entries={entries}
      onAdd={async (n) => {
        onAddSpy?.(n)
        if (failSaves) return false
        setEntries((prev) => [...prev, n])
        return true
      }}
      onRemove={async (n) => {
        if (failSaves) return false
        setEntries((prev) => prev.filter((e) => e !== n))
        return true
      }}
      skin={skin}
    />
  )
}

const input = (): HTMLElement => screen.getByLabelText('Add a system package')

beforeEach(() => {
  vi.clearAllMocks()
  setStore(CACHED)
})

describe.each(['office', 'realm'] as const)('ExtraPackagesEditor (skin=%s)', (skin) => {
  it('renders the helper copy, sorted chips and removes one', async () => {
    const user = userEvent.setup()
    render(<Controlled initial={['zlib-dev', 'git']} skin={skin} />)
    expect(screen.getByText(/Wolfi \(apk\) package names, installed into the image/)).toBeInTheDocument()
    const chips = screen.getAllByRole('listitem').map((li) => li.textContent)
    expect(chips).toEqual(['git×', 'zlib-dev×'])
    await user.click(screen.getByRole('button', { name: 'Remove git' }))
    expect(screen.queryByText('git')).toBeNull()
  })

  it('adds the normalized name on Enter when the lookup finds it, and clears the draft', async () => {
    const user = userEvent.setup()
    lookupPackage.mockResolvedValue({ status: 'found', name: 'ripgrep' })
    const onAdd = vi.fn()
    render(<Controlled skin={skin} onAddSpy={onAdd} />)
    await user.type(input(), '  RipGrep {Enter}')
    expect(lookupPackage).toHaveBeenCalledWith('ripgrep')
    expect(onAdd).toHaveBeenCalledWith('ripgrep')
    expect(input()).toHaveValue('')
    expect(screen.getByText('ripgrep')).toBeInTheDocument()
  })

  it('announces the add with a rebuild reminder, and the remove too', async () => {
    const user = userEvent.setup()
    lookupPackage.mockResolvedValue({ status: 'found', name: 'vim' })
    render(<Controlled skin={skin} />)
    await user.type(input(), 'vim{Enter}')
    expect(await screen.findByText('Added vim. Rebuild the image (Image section above) to install it.')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Remove vim' }))
    expect(await screen.findByText('Removed vim. Rebuild the image (Image section above) to apply the change.')).toBeInTheDocument()
  })

  it('keeps the draft and names the package when the save fails', async () => {
    const user = userEvent.setup()
    lookupPackage.mockResolvedValue({ status: 'found', name: 'vim' })
    render(<Controlled skin={skin} failSaves />)
    await user.type(input(), 'vim{Enter}')
    expect(await screen.findByText("Couldn't save the change to vim. Try again.")).toBeInTheDocument()
    expect(input()).toHaveValue('vim')
    expect(screen.queryByRole('listitem')).toBeNull()
  })

  it('announces the privilege-tool warning in a live region', async () => {
    render(<Controlled initial={['sudo']} skin={skin} />)
    const warning = screen.getByText(/sudo won't work in the sandbox/)
    expect(warning.closest('[role="status"]')).not.toBeNull()
  })

  it('shows bad-index copy that does not blame the connection', async () => {
    const user = userEvent.setup()
    lookupPackage.mockResolvedValue({ status: 'unavailable', reason: 'bad-index' })
    render(<Controlled skin={skin} />)
    await user.type(input(), 'vim{Enter}')
    const alert = await screen.findByText(/downloaded but couldn't be read/)
    expect(alert.textContent).not.toMatch(/connection/)
  })

  it('announces a successful refresh with the package count', async () => {
    const user = userEvent.setup()
    refreshPackageIndex.mockResolvedValue({ ok: true, fetchedAt: new Date().toISOString(), packageCount: 14687 })
    render(<Controlled skin={skin} />)
    await user.click(screen.getByRole('button', { name: 'Refresh package list' }))
    expect(await screen.findByText('Package list refreshed (14,687 packages).')).toBeInTheDocument()
  })

  it('adds through the Add button', async () => {
    const user = userEvent.setup()
    lookupPackage.mockResolvedValue({ status: 'found', name: 'jq' })
    const onAdd = vi.fn()
    render(<Controlled skin={skin} onAddSpy={onAdd} />)
    await user.type(input(), 'jq')
    await user.click(screen.getByRole('button', { name: 'Add' }))
    expect(onAdd).toHaveBeenCalledWith('jq')
  })

  it('never natively disables Add, and explains why it does nothing', async () => {
    const user = userEvent.setup()
    render(<Controlled skin={skin} />)
    const add = screen.getByRole('button', { name: 'Add' })
    expect(add).not.toBeDisabled()
    expect(add).toHaveAttribute('aria-disabled', 'true')
    await user.click(add)
    expect(screen.getByText('Type a package name first.')).toBeInTheDocument()
    expect(lookupPackage).not.toHaveBeenCalled()
  })

  it('shows live syntax, duplicate and full problems with aria-invalid and aria-describedby', async () => {
    const user = userEvent.setup()
    const { unmount } = render(<Controlled initial={['git']} skin={skin} />)
    await user.type(input(), 'Bad Name')
    expect(input()).toHaveAttribute('aria-invalid', 'true')
    const alert = screen.getByRole('alert')
    expect(alert).toHaveTextContent('Not a valid package name: lowercase letters, digits and + . _ - only.')
    expect(input().getAttribute('aria-describedby')).toBe(alert.id)
    await user.keyboard('{Enter}')
    expect(lookupPackage).not.toHaveBeenCalled()

    await user.clear(input())
    await user.type(input(), 'git')
    expect(screen.getByRole('alert')).toHaveTextContent('Already in the list.')
    unmount()

    const full = Array.from({ length: 64 }, (_, i) => `pkg${i}`)
    render(<Controlled initial={full} skin={skin} />)
    await user.type(input(), 'extra')
    expect(screen.getByRole('alert')).toHaveTextContent('The list is full (64 packages).')
    await user.clear(input())
    expect(screen.queryByRole('alert')).toBeNull()
    expect(input()).toHaveAttribute('aria-invalid', 'false')
  })

  it('renders suggestions with "provides <command>" and adds the picked one', async () => {
    const user = userEvent.setup()
    lookupPackage.mockResolvedValue({
      status: 'suggestions',
      suggestions: [
        { name: 'ripgrep', command: 'rg' },
        { name: 'rg-extra', command: null },
      ],
    })
    const onAdd = vi.fn()
    render(<Controlled skin={skin} onAddSpy={onAdd} />)
    await user.type(input(), 'rg{Enter}')
    expect(await screen.findByText('No package named "rg". Did you mean:')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /ripgrep provides rg/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'rg-extra' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /ripgrep provides rg/ }))
    expect(onAdd).toHaveBeenCalledWith('ripgrep')
    expect(input()).toHaveValue('')
    expect(screen.queryByText(/Did you mean/)).toBeNull()
  })

  it('shows the live problem instead of adding a picked duplicate', async () => {
    const user = userEvent.setup()
    lookupPackage.mockResolvedValue({ status: 'suggestions', suggestions: [{ name: 'git', command: null }] })
    const onAdd = vi.fn()
    render(<Controlled initial={['git']} skin={skin} onAddSpy={onAdd} />)
    await user.type(input(), 'gi{Enter}')
    await user.click(await screen.findByRole('button', { name: 'git' }))
    expect(onAdd).not.toHaveBeenCalled()
    expect(screen.getByRole('status', { name: 'Package lookup' })).toHaveTextContent('Already in the list.')
  })

  it('announces suggestions and the empty result through a status region', async () => {
    const user = userEvent.setup()
    lookupPackage.mockResolvedValueOnce({ status: 'suggestions', suggestions: [{ name: 'ripgrep', command: 'rg' }] })
    render(<Controlled skin={skin} />)
    expect(screen.getByRole('status', { name: 'Package lookup' })).toBeEmptyDOMElement()
    await user.type(input(), 'rg{Enter}')
    expect(await screen.findByRole('status', { name: 'Package lookup' })).toHaveTextContent('Did you mean:')
    await user.clear(input())
    lookupPackage.mockResolvedValueOnce({ status: 'suggestions', suggestions: [] })
    await user.type(input(), 'qqqq{Enter}')
    expect(await screen.findByText(/No Wolfi package named "qqqq"/)).toBeInTheDocument()
    expect(screen.getByRole('status', { name: 'Package lookup' })).toHaveTextContent('No Wolfi package named "qqqq"')
  })

  it('keeps focus in the editor after picking a suggestion and after removing a chip', async () => {
    const user = userEvent.setup()
    lookupPackage.mockResolvedValue({ status: 'suggestions', suggestions: [{ name: 'ripgrep', command: 'rg' }] })
    render(<Controlled initial={['git']} skin={skin} />)
    await user.type(input(), 'rg{Enter}')
    await user.click(await screen.findByRole('button', { name: /ripgrep provides rg/ }))
    expect(input()).toHaveFocus()

    await user.click(screen.getByRole('button', { name: 'Remove git' }))
    expect(input()).toHaveFocus()
  })

  it('rechecks duplicate and full after a found lookup, using the latest entries', async () => {
    const user = userEvent.setup()
    let resolve: (r: PackageLookupResult) => void = () => undefined
    lookupPackage.mockReturnValue(new Promise<PackageLookupResult>((r) => (resolve = r)))
    const onAdd = vi.fn()
    const view = (entries: string[]): React.ReactElement => <ExtraPackagesEditor entries={entries} onAdd={onAdd} onRemove={vi.fn()} skin={skin} />
    const { rerender } = render(view([]))
    await user.type(input(), 'jq{Enter}')
    rerender(view(['jq'])) // the list changed while the lookup was running
    await act(async () => resolve({ status: 'found', name: 'jq' }))
    expect(onAdd).not.toHaveBeenCalled()
    expect(screen.getByRole('status', { name: 'Package lookup' })).toHaveTextContent('Already in the list.')
    expect(input()).toHaveValue('jq')

    // Same race for a full list: 'a' only at lookup time, 64 entries when the answer arrives.
    await user.clear(input())
    rerender(view(['a']))
    await user.type(input(), 'jq2')
    let resolveFull: (r: PackageLookupResult) => void = () => undefined
    lookupPackage.mockReturnValue(new Promise<PackageLookupResult>((r) => (resolveFull = r)))
    await user.keyboard('{Enter}')
    rerender(view(Array.from({ length: 64 }, (_, i) => `pkg${i}`)))
    await act(async () => resolveFull({ status: 'found', name: 'jq2' }))
    expect(onAdd).not.toHaveBeenCalled()
    expect(screen.getByRole('status', { name: 'Package lookup' })).toHaveTextContent('The list is full (64 packages).')
  })

  it('treats a package list that has not been fetched yet as unknown, not as missing', async () => {
    const user = userEvent.setup()
    setStore(null)
    lookupPackage.mockReturnValue(new Promise<PackageLookupResult>(() => undefined))
    render(<Controlled skin={skin} />)
    expect(screen.queryByText('Package list not downloaded yet')).toBeNull()
    await user.type(input(), 'rg{Enter}')
    expect(screen.getAllByText('Looking up…').length).toBeGreaterThan(0)
    expect(screen.queryByText(/Downloading the Wolfi package list/)).toBeNull()
  })

  it('says so when there are no suggestions, and clears the message when the draft changes', async () => {
    const user = userEvent.setup()
    lookupPackage.mockResolvedValue({ status: 'suggestions', suggestions: [] })
    render(<Controlled skin={skin} />)
    await user.type(input(), 'qqqq{Enter}')
    expect(await screen.findByText('No Wolfi package named "qqqq". Check the spelling, or refresh the package list.')).toBeInTheDocument()
    await user.type(input(), 'x')
    expect(screen.queryByText(/No Wolfi package named/)).toBeNull()
  })

  it.each([
    ['fetch-failed', /Couldn't download the Wolfi package list, so the name can't be checked and wasn't added/],
    ['unsupported-arch', /isn't available on this computer's architecture/],
  ] as const)('refuses with an alert when the lookup is unavailable (%s)', async (reason, text) => {
    const user = userEvent.setup()
    lookupPackage.mockResolvedValue({ status: 'unavailable', reason })
    const onAdd = vi.fn()
    render(<Controlled skin={skin} onAddSpy={onAdd} />)
    await user.type(input(), 'ripgrep{Enter}')
    expect(await screen.findByRole('alert')).toHaveTextContent(text)
    expect(onAdd).not.toHaveBeenCalled()
    expect(input()).toHaveValue('ripgrep')
  })

  it('refuses with an alert when main is unreachable (the lookup throws)', async () => {
    const user = userEvent.setup()
    lookupPackage.mockRejectedValue(new Error('not ready'))
    const onAdd = vi.fn()
    render(<Controlled skin={skin} onAddSpy={onAdd} />)
    await user.type(input(), 'ripgrep{Enter}')
    expect(await screen.findByRole('alert')).toHaveTextContent(/isn't available right now/)
    expect(onAdd).not.toHaveBeenCalled()
  })

  it('ignores a stale response after the draft changed', async () => {
    const user = userEvent.setup()
    let resolve: (r: PackageLookupResult) => void = () => undefined
    lookupPackage.mockReturnValue(new Promise<PackageLookupResult>((r) => (resolve = r)))
    const onAdd = vi.fn()
    render(<Controlled skin={skin} onAddSpy={onAdd} />)
    await user.type(input(), 'rg{Enter}')
    await user.type(input(), 'x')
    await act(async () => resolve({ status: 'found', name: 'rg' }))
    expect(onAdd).not.toHaveBeenCalled()
    expect(input()).toHaveValue('rgx')
    expect(screen.queryByText(/Looking up/)).toBeNull()
  })

  it('shows "Looking up…" with a cache and blocks a second lookup meanwhile', async () => {
    const user = userEvent.setup()
    lookupPackage.mockReturnValue(new Promise<PackageLookupResult>(() => undefined))
    render(<Controlled skin={skin} />)
    await user.type(input(), 'rg{Enter}')
    expect(screen.getAllByText('Looking up…').length).toBeGreaterThan(0)
    await user.keyboard('{Enter}')
    expect(lookupPackage).toHaveBeenCalledTimes(1)
  })

  it('shows the download message only when there is no cache', async () => {
    const user = userEvent.setup()
    setStore({ fetchedAt: null, packageCount: null })
    lookupPackage.mockReturnValue(new Promise<PackageLookupResult>(() => undefined))
    render(<Controlled skin={skin} />)
    await user.type(input(), 'rg{Enter}')
    expect(screen.getByText('Downloading the Wolfi package list (about 7 MB)…')).toBeInTheDocument()
  })

  it('warns about privilege tools while one is in the list, and only then', async () => {
    const user = userEvent.setup()
    render(<Controlled initial={['git', 'sudo', 'opendoas']} skin={skin} />)
    expect(screen.getByText(/sudo, opendoas won't work in the sandbox: setuid bits are removed/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Remove sudo' }))
    await user.click(screen.getByRole('button', { name: 'Remove opendoas' }))
    expect(screen.queryByText(/won't work in the sandbox/)).toBeNull()
  })

  it('shows the cache age, or that nothing is downloaded yet', () => {
    const { unmount } = render(<Controlled skin={skin} />)
    expect(screen.getByText(/Package list updated 3 minutes ago/)).toBeInTheDocument()
    unmount()
    setStore({ fetchedAt: null, packageCount: null })
    render(<Controlled skin={skin} />)
    expect(screen.getByText('Package list not downloaded yet')).toBeInTheDocument()
  })

  it('refreshes the list, with a pending state that blocks a second click', async () => {
    const user = userEvent.setup()
    let resolve: (r: PackageIndexRefreshResult) => void = () => undefined
    refreshPackageIndex.mockReturnValue(new Promise<PackageIndexRefreshResult>((r) => (resolve = r)))
    render(<Controlled skin={skin} />)
    const button = screen.getByRole('button', { name: 'Refresh package list' })
    await user.click(button)
    expect(screen.getByText('Refreshing the package list…')).toBeInTheDocument()
    expect(button).toHaveAttribute('aria-disabled', 'true')
    await user.click(button)
    expect(refreshPackageIndex).toHaveBeenCalledTimes(1)
    await act(async () => resolve({ ok: true, ...CACHED }))
    expect(screen.queryByText('Refreshing the package list…')).toBeNull()
    expect(screen.queryByText(/Couldn't refresh/)).toBeNull()
  })

  it('keeps the old list and says so when a refresh fails', async () => {
    const user = userEvent.setup()
    refreshPackageIndex.mockResolvedValue({ ok: false, reason: 'fetch-failed' })
    render(<Controlled skin={skin} />)
    await user.click(screen.getByRole('button', { name: 'Refresh package list' }))
    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't refresh the package list. The previous list is still used.")
  })

  it('says to try again later when a refresh fails with no list, and when the call throws', async () => {
    const user = userEvent.setup()
    setStore({ fetchedAt: null, packageCount: null })
    refreshPackageIndex.mockRejectedValue(new Error('gone'))
    render(<Controlled skin={skin} />)
    await user.click(screen.getByRole('button', { name: 'Refresh package list' }))
    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't refresh the package list. Try again later.")
  })
})
