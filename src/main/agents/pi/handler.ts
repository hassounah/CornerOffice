import { defineAgent } from '../handler'
import type { AgentMountSpec, SandboxCtx } from '../handler'
import { pluginDetectorService } from '../../services/plugin-detector'
import { piLaunch, piMounts, piQuarantineFolder, piReadiness } from './sandbox-config'
import { cleanupPiSession, closePiGuard, piGuardIsOpen, preparePiSession } from './guard'

// ---------------------------------------------------------------------------
// pi/handler.ts — the Pi coding agent's handler (#0043 TRD §4.3, §4.5). Pi has no
// approval prompts, so `default` is its one host mode and `skip` its one sandbox
// mode; `--tui-mode regular` keeps the terminal's scrollback. No provider keys are
// passed through. The sandbox half composes pi/sandbox-config.ts (what the container
// is given of ~/.pi) and pi/guard.ts (what the session left behind).
// ---------------------------------------------------------------------------

const PI_TOKENS: readonly string[] = ['pi', '--tui-mode', 'regular']

export const PI_HANDLER = defineAgent('pi', {
  host: {
    argv: ({ permissionMode }) => {
      if (permissionMode === 'default') return PI_TOKENS
      throw new Error(`pi: the host has no ${permissionMode} permission mode; use default`)
    },
    envAllow: new Set(),
  },
  sandbox: {
    readiness: (paths) => piReadiness(paths),
    // 'plan' precreates, writes the config and opens the guard last, so its baseline includes what precreate added.
    prepare: (ctx, phase) => (phase === 'plan' ? preparePiSession(ctx.paths, ctx.slug, { deferFileCheck: ctx.deferSignInCheck }) : { ok: true }),
    mounts: ({ paths, slug }: SandboxCtx): readonly AgentMountSpec[] => piMounts(paths, slug),
    launch: ({ paths, slug }, { permissionMode }) => {
      if (permissionMode !== 'skip') throw new Error('pi: the sandbox only offers skip permissions')
      return piLaunch(paths, slug)
    },
    cleanup: ({ paths, slug }, opts) => cleanupPiSession(paths, slug, opts?.containerAbsent ?? true, { deferFileCheck: opts?.deferSignInCheck }),
    // The sign-in file is shared by every Pi sandbox: while another one runs, its check waits (the baseline stays open).
    defersSignInCheck: true,
    afterStop: ({ paths, slug, deferSignInCheck }) => closePiGuard(paths, slug, Date.now(), { deferFileCheck: deferSignInCheck }),
    quarantineFolder: ({ paths, slug }) => piQuarantineFolder(paths, slug),
    sweepPending: ({ paths, slug }) => piGuardIsOpen(paths, slug),
  },
  plugin: { detect: () => pluginDetectorService.getPiStatus() },
})
