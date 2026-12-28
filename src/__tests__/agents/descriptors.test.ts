import { describe, it, expect } from 'vitest'
import { AGENT_DESCRIPTORS, AGENT_IDS, LEGACY_AGENT_ID, getDescriptor, sandboxAgents } from '@main/agents/descriptors'
import { PI_DESCRIPTOR } from '@main/agents/pi/descriptor'
import { AgentIdSchema } from '@main/agents/agent-id-schema'
import { CLAUDE_DESCRIPTOR, TRUST_PROMPT_COPY } from '@main/agents/claude/descriptor'
import { CODEX_DESCRIPTOR } from '@main/agents/codex/descriptor'
import { MINIMUM_PLUGIN_VERSION } from '@main/types/channels'
import { TRUST_PROMPT_COPY as REEXPORTED_TRUST_COPY } from '../../renderer/utils/sandbox-copy'

describe('agent descriptors', () => {
  it('registers claude, codex and pi and derives the ids', () => {
    expect(AGENT_DESCRIPTORS).toEqual([CLAUDE_DESCRIPTOR, CODEX_DESCRIPTOR, PI_DESCRIPTOR])
    expect(AGENT_IDS).toEqual(['claude', 'codex', 'pi'])
    expect(LEGACY_AGENT_ID).toBe('claude')
  })

  it('validates ids with AgentIdSchema', () => {
    expect(AgentIdSchema.parse('claude')).toBe('claude')
    expect(AgentIdSchema.safeParse('nope').success).toBe(false)
  })

  it('getDescriptor returns the descriptor and throws on an unknown id', () => {
    expect(getDescriptor('claude')).toBe(CLAUDE_DESCRIPTOR)
    expect(() => getDescriptor('nope' as never)).toThrow(/Unknown agent id/)
  })

  it('pins the Claude descriptor data', () => {
    expect(CLAUDE_DESCRIPTOR.homeEntries).toEqual(['.claude', '.claude.json'])
    expect(CLAUDE_DESCRIPTOR.capabilities).toEqual({ channels: true, plugin: true })
    expect(CLAUDE_DESCRIPTOR.permissionModes.host.map((m) => m.mode)).toEqual(['default', 'auto'])
    expect(CLAUDE_DESCRIPTOR.permissionModes.sandbox.map((m) => m.mode)).toEqual(['skip', 'auto'])
    expect(CLAUDE_DESCRIPTOR.plugin.minimumVersion).toBe(MINIMUM_PLUGIN_VERSION)
    expect(CLAUDE_DESCRIPTOR.copy.notFound).toBe('claude command not found. Is Claude Code installed?')
    expect(Object.keys(CLAUDE_DESCRIPTOR.copy.readiness)).toEqual(['home-missing', 'config-invalid'])
  })

  it('pins the Codex descriptor data', () => {
    expect(CODEX_DESCRIPTOR.capabilities).toEqual({ channels: false, plugin: true })
    expect(CODEX_DESCRIPTOR.permissionModes.host.map((m) => m.mode)).toEqual(['default', 'auto'])
    expect(CODEX_DESCRIPTOR.permissionModes.sandbox.map((m) => m.mode)).toEqual(['skip'])
    expect(CODEX_DESCRIPTOR.homeEntries).toEqual(['.codex'])
    expect(Object.keys(CODEX_DESCRIPTOR.copy.readiness)).toEqual(['never-run', 'keyring', 'not-signed-in', 'config-invalid'])
    expect(CODEX_DESCRIPTOR.copy.readiness['never-run']).toEqual({ message: 'Run Codex on this computer once first.', command: 'codex' })
    expect(CODEX_DESCRIPTOR.copy.readiness.keyring.command).toBe('codex login')
    expect(CODEX_DESCRIPTOR.copy.readiness['not-signed-in'].command).toBe('codex login')
    expect(CODEX_DESCRIPTOR.copy.sandboxFirstRunNote).toContain('can use and replace your Codex sign-in')
    expect(CODEX_DESCRIPTOR.copy.notFound).toContain('may not be installed')
    expect(CODEX_DESCRIPTOR.copy.hostFirstRunNote).toContain('trust this folder')
    expect(CODEX_DESCRIPTOR.copy.noActivity).toContain('Activity tracking off')
  })

  describe('Pi', () => {
    const copyStrings = (): string[] => {
      const { copy, plugin } = PI_DESCRIPTOR
      return [
        copy.notFound,
        copy.configInvalid,
        copy.hostFirstRunNote,
        copy.sandboxFirstRunNote,
        copy.noActivity,
        ...Object.values(copy.readiness).map((r) => r.message),
        plugin.nextStep,
        plugin.note,
        ...PI_DESCRIPTOR.permissionModes.host.flatMap((m) => [m.label, m.note]),
      ]
    }

    it('pins the data: one host mode, one sandbox mode (skip), home entry .pi', () => {
      expect(PI_DESCRIPTOR.capabilities).toEqual({ channels: false, plugin: true })
      expect(PI_DESCRIPTOR.permissionModes.host.map((m) => m.mode)).toEqual(['default'])
      expect(PI_DESCRIPTOR.permissionModes.sandbox).toEqual([
        { mode: 'skip', label: 'No approvals', note: 'Pi runs tools without asking, inside the sandbox.' },
      ])
      expect(PI_DESCRIPTOR.homeEntries).toEqual(['.pi'])
      expect(Object.keys(PI_DESCRIPTOR.copy.readiness)).toEqual(['never-run', 'not-signed-in', 'config-invalid'])
      expect(PI_DESCRIPTOR.copy.reinstallCommand).toBe('pnpm add -g @earendil-works/pi-coding-agent')
    })

    it('names both install routes in notFound', () => {
      expect(PI_DESCRIPTOR.copy.notFound).toContain('curl -fsSL https://pi.dev/install.sh | sh')
      expect(PI_DESCRIPTOR.copy.notFound).toContain('pnpm add -g @earendil-works/pi-coding-agent')
    })

    it('installCommands is the flattened installGroups', () => {
      expect(PI_DESCRIPTOR.plugin.installCommands).toEqual(PI_DESCRIPTOR.plugin.installGroups.flatMap((g) => g.commands))
      expect(PI_DESCRIPTOR.plugin.installGroups.map((g) => [g.label, g.commands.length])).toEqual([
        ['In a terminal', 4],
        ['Inside Pi', 2],
      ])
    })

    it('never writes the product as lowercase "pi " outside a command', () => {
      for (const text of copyStrings()) {
        const prose = text.replace(/`[^`]*`/g, '')
        expect(prose).not.toMatch(/(?<![\w./])pi /)
      }
    })

    it('uses no internal words: guard, overlay, or quarantine', () => {
      for (const text of copyStrings()) expect(text).not.toMatch(/guard|overlay|quarantine/i)
    })

    it('is in sandboxAgents() now that it has a sandbox mode', () => {
      expect(sandboxAgents().map((d) => d.id)).toEqual(['claude', 'codex', 'pi'])
    })
  })

  it('sandbox-copy re-exports the trust prompt copy from the descriptor', () => {
    expect(REEXPORTED_TRUST_COPY).toBe(TRUST_PROMPT_COPY)
    expect(CLAUDE_DESCRIPTOR.copy.sandboxFirstRunNote).toBe(TRUST_PROMPT_COPY)
  })
})
