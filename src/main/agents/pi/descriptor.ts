import type { AgentDescriptor } from '../types'

// ---------------------------------------------------------------------------
// pi/descriptor.ts — the Pi coding agent's pure data (#0043 TRD §4.2). Phase A:
// host sessions only, so the sandbox mode list and `homeEntries` are empty (Phase C
// fills them in). Descriptor files may import only ../types: the renderer loads them
// at startup. The product is written "Pi"; `pi` is the binary and the id.
// ---------------------------------------------------------------------------

const PI_INSTALL_GROUPS = [
  {
    label: 'In a terminal',
    commands: [
      'pi install npm:pi-subagents',
      'pi install npm:pi-mcp-adapter',
      'pi install npm:@quintinshaw/pi-dynamic-workflows',
      'pi install npm:pi-claude-marketplace',
    ],
  },
  {
    label: 'Inside Pi',
    commands: ['/claude:plugin marketplace add hassounah/amerh', '/claude:plugin install --partial corner-office@amerh'],
  },
] as const

export const PI_DESCRIPTOR = {
  id: 'pi',
  displayName: 'Pi',
  binaryName: 'pi',
  capabilities: { channels: false, plugin: true },
  permissionModes: {
    host: [{ mode: 'default', label: 'No approvals', note: 'Pi has no approval prompts: it runs tools without asking.' }],
    sandbox: [],
  },
  homeEntries: [],
  copy: {
    notFound:
      '`pi` may not be installed. Install it with `curl -fsSL https://pi.dev/install.sh | sh`, or with `pnpm add -g @earendil-works/pi-coding-agent` to keep it out of folders sandbox sessions can change. If it is installed, make sure ~/.local/bin is on your PATH in your shell startup files.',
    reinstallCommand: 'pnpm add -g @earendil-works/pi-coding-agent',
    readiness: {
      'never-run': { message: 'Run Pi on this computer once first.', command: 'pi' },
      'not-signed-in': {
        message:
          "Sign in to Pi on this computer first: run Pi, then type /login. Or add your models to ~/.pi/agent/models.json. Keys that come from a command or your shell environment aren't passed to the sandbox.",
        command: 'pi',
      },
      'config-invalid': {
        message: 'An entry in ~/.pi is a symbolic link or the wrong type. Replace it with a real file or folder, then Start again.',
        command: null,
      },
    },
    configInvalid: '{file} {problem}. Fix or remove it, then Start again.',
    hostFirstRunNote:
      'Pi has no approval prompts: it runs tools without asking. It asks whether to trust a project folder that has its own Pi settings, and remembers your answer. Corner Office starts Pi in regular mode so you can scroll back.',
    sandboxFirstRunNote:
      "The sandbox agent can use and replace your Pi sign-in. Sign in on this computer first: keys from a command or your shell aren't passed in. Pi settings, models and extensions are read-only here. For a model on your network, use its hostname, not localhost or an IP. Pi runs offline here, so new models arrive when you rebuild the image.",
    noActivity: 'Activity tracking off. Pi activity needs the Corner Office plugin installed in Pi.',
  },
  plugin: {
    minimumVersion: null,
    inSandboxImage: true,
    installGroups: PI_INSTALL_GROUPS,
    installCommands: PI_INSTALL_GROUPS.flatMap((g) => g.commands),
    nextStep: 'Run the first block in a terminal, then the second block inside Pi.',
    note: "Attention alerts aren't available for Pi, because Pi never asks for approval.",
  },
} as const satisfies AgentDescriptor
