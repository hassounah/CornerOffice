import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { AgentPluginRow } from '../../../renderer/components/settings/PluginStatus'
import { CODEX_DESCRIPTOR } from '../../../main/agents/codex/descriptor'
import type { AgentDescriptor } from '../../../main/agents/types'
import type { PluginStatus } from '../../../main/types/channels'
import { expectNoAxeViolations } from '../../helpers/a11y'

// ---------------------------------------------------------------------------
// AgentPluginRow with a fake descriptor: grouped install commands (A1, UX M-1/L-6).
// ---------------------------------------------------------------------------

const NOT_INSTALLED: PluginStatus = { installed: false, meetsMinimumVersion: false, eventsEnabled: false }
const INSTALLED: PluginStatus = { installed: true, meetsMinimumVersion: true, eventsEnabled: false, version: '1.2.3' }

const grouped = {
  ...CODEX_DESCRIPTOR,
  id: 'fake',
  displayName: 'Fake',
  plugin: {
    minimumVersion: null,
    installCommands: [],
    nextStep: 'Install it one of two ways.',
    note: 'Baked into the sandbox image.',
    installGroups: [
      { label: 'In a terminal', commands: ['pi install a', 'pi install b', 'pi install c', 'pi install d'] },
      { label: 'Inside Pi', commands: ['/claude:plugin marketplace add x', '/claude:plugin install y'] },
    ],
  },
} as unknown as AgentDescriptor

const writeText = vi.fn()

beforeEach(() => {
  writeText.mockReset().mockResolvedValue(undefined)
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
})

describe('AgentPluginRow with installGroups', () => {
  it('renders each group as one labelled pre with its lines joined by newlines', () => {
    render(<AgentPluginRow descriptor={grouped} status={NOT_INSTALLED} />)
    const row = screen.getByTestId('plugin-row-fake')
    const [terminal, inside] = Array.from(row.querySelectorAll('pre'))
    expect(row.querySelectorAll('pre')).toHaveLength(2)
    expect(terminal.textContent).toBe('pi install a\npi install b\npi install c\npi install d')
    expect(terminal.hasAttribute('aria-label')).toBe(false)
    // The visible group label sits directly before each block.
    expect(terminal.previousElementSibling?.textContent).toBe('In a terminal')
    expect(inside.previousElementSibling?.textContent).toBe('Inside Pi')
    expect(inside.textContent).toBe('/claude:plugin marketplace add x\n/claude:plugin install y')
    // No per-command code elements are left behind.
    expect(screen.getByTestId('plugin-row-fake').querySelectorAll('code')).toHaveLength(0)
  })

  it('gives each group a copy button that copies the joined text', async () => {
    render(<AgentPluginRow descriptor={grouped} status={NOT_INSTALLED} />)
    fireEvent.click(screen.getByRole('button', { name: 'Copy Inside Pi commands' }))
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('/claude:plugin marketplace add x\n/claude:plugin install y'))
    expect(screen.getByRole('button', { name: 'Copy In a terminal commands' })).toBeInTheDocument()
  })

  it('shows the note in both states and drops "and idle alerts" from the not-installed sentence', () => {
    const { rerender } = render(<AgentPluginRow descriptor={grouped} status={NOT_INSTALLED} />)
    const row = screen.getByTestId('plugin-row-fake')
    expect(within(row).getByText('Baked into the sandbox image.')).toBeInTheDocument()
    expect(row).toHaveTextContent('Sessions work, but activity tracking is off for Fake.')
    expect(row).not.toHaveTextContent('idle alerts')
    expect(screen.getByLabelText('Fake plugin status: Not installed')).toBeInTheDocument()

    rerender(<AgentPluginRow descriptor={grouped} status={INSTALLED} />)
    expect(screen.getByText('Baked into the sandbox image.')).toBeInTheDocument()
    expect(screen.getByTestId('plugin-row-fake').querySelector('pre')).toBeNull()
  })

  it('has no axe violations', async () => {
    const { container } = render(<AgentPluginRow descriptor={grouped} status={NOT_INSTALLED} />)
    await expectNoAxeViolations(container)
  })
})

describe('AgentPluginRow without groups or a note', () => {
  it('renders Codex exactly as before', () => {
    render(<AgentPluginRow descriptor={CODEX_DESCRIPTOR as unknown as AgentDescriptor} status={NOT_INSTALLED} />)
    const row = screen.getByTestId('plugin-row-codex')
    expect(row).toHaveTextContent('No Corner Office plugin for Codex found. Sessions work, but activity tracking and idle alerts are off for Codex.')
    expect(screen.getByLabelText('Codex plugin status: Not available yet')).toBeInTheDocument()
    expect(row.querySelector('button')).toBeNull()
    expect(row.querySelector('pre')).toBeNull()
  })

  it('still renders a per-command code block for plain installCommands', () => {
    const plain = { ...CODEX_DESCRIPTOR, plugin: { minimumVersion: null, installCommands: ['do one', 'do two'], nextStep: 'Run:' } } as unknown as AgentDescriptor
    render(<AgentPluginRow descriptor={plain} status={NOT_INSTALLED} />)
    const codes = screen.getByTestId('plugin-row-codex').querySelectorAll('code')
    expect([...codes].map((c) => c.textContent)).toEqual(['do one', 'do two'])
    expect(screen.getByLabelText('Codex plugin status: Not installed')).toBeInTheDocument()
  })
})
