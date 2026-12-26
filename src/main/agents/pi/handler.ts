import { defineAgent } from '../handler'
import { pluginDetectorService } from '../../services/plugin-detector'

// ---------------------------------------------------------------------------
// pi/handler.ts — the Pi coding agent's handler (#0043 TRD §4.3). Phase A: the host
// half only. Pi has no approval prompts, so `default` is its one mode; `--tui-mode
// regular` keeps the terminal's scrollback. No provider keys are passed through.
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
  plugin: { detect: () => pluginDetectorService.getPiStatus() },
})
