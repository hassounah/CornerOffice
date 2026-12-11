import { z } from 'zod'
import { LEGACY_AGENT_ID, getDescriptor } from '../agents/descriptors'
import { AgentIdSchema } from '../agents/agent-id-schema'
import { hasGitSegment } from '../services/repo-path'
import { AllowlistEntrySchema } from '../services/sandbox-allowlist'
import { EXTRA_PACKAGE_RE, MAX_EXTRA_PACKAGES } from '../services/sandbox-packages'
import { SANDBOX_SLUG_RE } from '../services/sandbox-spec'
import { AbsPath, REALM_LOCATIONS, WorkspaceIdSchema } from '../services/stores'
import { OFFICE_PALETTE_IDS } from '../types/appearance'
import { DiscoveryExclusionSchema, WORKSPACE_NAME_RE, hasNameUnsafeChar, terminalSlug } from '../types/slugs'

// ---------------------------------------------------------------------------
// Workspace
// ---------------------------------------------------------------------------

export const WorkspaceGetDetailSchema = z.object({ slug: WorkspaceIdSchema }).strict()

export const WorkspaceReadReadmeSchema = z.object({ slug: z.string().min(1).max(100) })

// ---------------------------------------------------------------------------
// Workspace registry (#0039, TRD §3.7). All inputs are strict.
// ---------------------------------------------------------------------------

const RegistryDisplayName = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .refine((n) => !hasNameUnsafeChar(n), 'must not contain control, invisible or bidirectional characters')

const RegistrySlugInput = z.object({ slug: WorkspaceIdSchema }).strict()
const EmptyInput = z.object({}).strict()

export const WorkspacePickFolderSchema = z.object({ purpose: z.enum(['add', 'create-parent', 'docs-root']) }).strict()
export const WorkspaceAddSchema = z.object({ path: AbsPath }).strict()
export const WorkspaceAddManySchema = z.object({ paths: z.array(AbsPath).min(1).max(500) }).strict()
export const WorkspaceCreateSchema = z
  .object({
    parentPath: AbsPath,
    name: z
      .string()
      .regex(WORKSPACE_NAME_RE)
      .refine((n) => n !== '.' && n !== '..'),
    mode: z.enum(['plain', 'rix']),
  })
  .strict()
export const WorkspaceRemoveSchema = RegistrySlugInput
export const WorkspaceSetHiddenSchema = z.object({ slug: WorkspaceIdSchema, hidden: z.boolean() }).strict()
export const WorkspaceRenameSchema = z.object({ slug: WorkspaceIdSchema, displayName: RegistryDisplayName.nullable() }).strict()
export const WorkspaceSetDocsRootSchema = z.object({ slug: WorkspaceIdSchema, docsRoot: AbsPath.nullable() }).strict()
export const WorkspaceRecheckSchema = EmptyInput
export const WorkspaceDiscoverStreamSchema = EmptyInput
export const WorkspaceDiscoverCancelSchema = EmptyInput

export const RealmSetAssignmentSchema = z.object({ location: z.enum(REALM_LOCATIONS), slug: WorkspaceIdSchema.nullable() }).strict()
export const DiscoverySetExclusionsSchema = z.object({ exclusions: z.array(DiscoveryExclusionSchema).max(100) }).strict()

export const CONFIG_STORE_NAMES = ['settings', 'workspaces', 'sandbox', 'sessionDefaults'] as const
export const ConfigGetStoreHealthSchema = EmptyInput
export const ConfigRevealStoreFileSchema = z.object({ store: z.enum(CONFIG_STORE_NAMES) }).strict()

// ---------------------------------------------------------------------------
// Activity
// ---------------------------------------------------------------------------

export const ActivityGetFeedSchema = z.object({
  limit: z.number().int().min(1).max(500),
  beforeId: z.string().optional(),
})

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------

// STRICT ALLOWLIST — only these fields may be updated via IPC.
// Rejected: hooks, firstLaunchComplete, workspaces[].path, hookScriptPath
const NotificationTierToggleSchema = z.object({
  enabled: z.boolean(),
  osNotification: z.boolean(),
})

const NotificationConfigUpdateSchema = z.object({
  osNotificationsEnabled: z.boolean(),
  showMissedOnStartup: z.boolean(),
  tiers: z.object({
    requiresAction: z.object({ enabled: z.literal(true), sound: z.boolean() }),
    idle: NotificationTierToggleSchema,
    progress: NotificationTierToggleSchema,
    activity: z.object({ enabled: z.boolean() }),
  }),
  idleThresholdMinutes: z.number().min(1).max(60),
  quietHours: z.object({
    enabled: z.boolean(),
    start: z.string().regex(/^\d{2}:\d{2}$/, 'Must be HH:MM format'),
    end: z.string().regex(/^\d{2}:\d{2}$/, 'Must be HH:MM format'),
  }),
})

const AppearanceConfigUpdateSchema = z.object({
  compactView: z.boolean(),
  shipMomentStyle: z.enum(['full', 'compact', 'off']),
  palette: z.enum(OFFICE_PALETTE_IDS).optional(),
})

// No `mapping` (#0039 step 4.6): building assignments go through `realm:setAssignment`, which validates the id against
// the registry and unassigns it elsewhere. A `mapping` sent here is ignored (zod strips unknown keys), never applied.
const RealmConfigUpdateSchema = z.object({
  enabled: z.boolean(),
  shipCelebration: z.enum(['townSquare', 'off']),
  animationsEnabled: z.boolean().optional(),
  celebrationDurationMs: z.number().int().min(1000).max(30000).optional(),
  villagerDensity: z.enum(['low', 'medium', 'high']).optional(),
  agentDensity: z.enum(['low', 'medium', 'high']).optional(),
})

const TerminalWindowBoundsUpdateSchema = z.object({
  x: z.number().min(0).max(100),
  y: z.number().min(0).max(100),
  width: z.number().min(0).max(100),
  height: z.number().min(0).max(100),
})

const TerminalConfigUpdateSchema = z.object({
  fontSize: z.number().int().min(10).max(20).optional(),
  windowBounds: z.object({
    workspace: TerminalWindowBoundsUpdateSchema.optional(),
    shell: TerminalWindowBoundsUpdateSchema.optional(),
  }).optional(),
})

// Strict (#0039 X1): `workspaces`, `discoveryExclusions` and `terminalEmulator` are no longer settable here.
// Workspaces go through the workspace:* intents, exclusions through discovery:setExclusions.
export const ConfigUpdateSchema = z
  .object({
    companyName: z.string().min(0).max(200).optional(),
    appearance: AppearanceConfigUpdateSchema.optional(),
    notifications: NotificationConfigUpdateSchema.optional(),
    realm: RealmConfigUpdateSchema.optional(),
    terminal: TerminalConfigUpdateSchema.optional(),
    codeExplorer: z.object({ treeWidth: z.number().int().min(0).max(10000) }).optional(),
    legacyNoticeDismissed: z.boolean().optional(),
  })
  .strict()

// ---------------------------------------------------------------------------
// Notifications
// ---------------------------------------------------------------------------

export const NotificationDismissSchema = z.object({
  id: z.string().uuid(),
})

export const NotificationGetHistorySchema = z.object({
  limit: z.number().int().min(1).max(1000),
})

// ---------------------------------------------------------------------------
// Docs
// ---------------------------------------------------------------------------

export const DocsListTreeSchema = z.object({
  dirPath: z.string().min(1).max(4096),
  workspaceSlug: z.string().min(1).max(256),
})
export type DocsListTreeInput = z.infer<typeof DocsListTreeSchema>

export const DocsReadFileSchema = z.object({
  filePath: z.string().min(1).max(4096),
  workspaceSlug: z.string().min(1).max(256),
})
export type DocsReadFileInput = z.infer<typeof DocsReadFileSchema>

// feature #0027 — invoke-only write channel (do NOT add to PUSH_CHANNELS)
export const DocsWriteFileSchema = z.object({
  filePath: z.string().min(1).max(4096),
  workspaceSlug: z.string().min(1).max(256),
  // NOT a strict byte cap — Buffer.byteLength in the handler is authoritative (§17 R23)
  content: z.string().max(2 * 1024 * 1024),
  expectedMtime: z.string().min(1).max(64),
})
export type DocsWriteFileInput = z.infer<typeof DocsWriteFileSchema>

// ---------------------------------------------------------------------------
// Channels
// ---------------------------------------------------------------------------

export const ChannelSendMessageSchema = z.object({
  sessionId: z.string().min(1).max(100),
  text: z.string().min(1).max(10_000),
})

export const ChannelGetHistorySchema = z.object({
  sessionId: z.string().min(1).max(100),
})

export const ChannelSendPermissionVerdictSchema = z.object({
  shortId: z.string().min(1).max(64),
  requestId: z.string().regex(/^[a-km-z]{5}$/),
  behavior: z.enum(['allow', 'deny']),
})

// ---------------------------------------------------------------------------
// Terminal
// ---------------------------------------------------------------------------

const shellSessionKey = z.string().regex(/^shell:(house_[1-4]|office_shell)$/)
const terminalSessionKey = z.union([terminalSlug, shellSessionKey])

export const TerminalSpawnSchema = z
  .object({
    workspaceSlug: terminalSlug,
    cols: z.number().int().min(1).max(500),
    rows: z.number().int().min(1).max(500),
    agentId: AgentIdSchema.default(LEGACY_AGENT_ID),
    permissionMode: z.enum(['default', 'auto', 'skip']).default('default'),
    /** Fields the chooser's resolution replaced and the user didn't touch (TRD §5.5); recorded by B2. */
    fallbackFields: z.array(z.enum(['agentId', 'location', 'permissionMode'])).default([]),
  })
  .refine((v) => getDescriptor(v.agentId).permissionModes.host.some((m) => m.mode === v.permissionMode), {
    message: 'permissionMode is not a host mode of this agent',
    path: ['permissionMode'],
  })

export const TerminalSpawnShellSchema = z.object({
  houseId: z.enum(['house_1', 'house_2', 'house_3', 'house_4', 'office_shell']),
  cols: z.number().int().min(1).max(500),
  rows: z.number().int().min(1).max(500),
})
export type TerminalSpawnShellInput = z.infer<typeof TerminalSpawnShellSchema>

export const TerminalWriteSchema = z.object({
  workspaceSlug: terminalSessionKey,
  data: z.string().max(65_536),
})

export const TerminalResizeSchema = z.object({
  workspaceSlug: terminalSessionKey,
  cols: z.number().int().min(1).max(500),
  rows: z.number().int().min(1).max(500),
})

export const TerminalKillSchema = z.object({
  workspaceSlug: terminalSessionKey,
})

export const TerminalGetScrollbackSchema = z.object({
  workspaceSlug: terminalSessionKey,
})

export const TerminalShowContextMenuSchema = z.object({
  hasSelection: z.boolean(),
  sessionKey: terminalSessionKey,
})

export const ShellOpenExternalSchema = z.object({
  url: z.string().max(2048),
  sessionKey: terminalSessionKey,
})

// ---------------------------------------------------------------------------
// Code Explorer (#0028) — repo-relative path contract (TRD §3.3.1, H2)
// ---------------------------------------------------------------------------

const REL_PATH_MAX_LEN = 4096
// Windows reserved device names, with or without an extension (e.g. "CON", "con.txt").
const WIN32_RESERVED_NAME = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\..*)?$/i

/**
 * Validate a repo-relative path per §3.3.1. Returns an error message, or null
 * if valid. `platform` is injectable (mirrors `hasGitSegment`) so the win32
 * and POSIX branches are both unit-testable on any host.
 */
export function relPathError(
  rel: string,
  opts: { platform?: NodeJS.Platform; allowEmpty?: boolean } = {},
): string | null {
  const platform = opts.platform ?? process.platform
  const allowEmpty = opts.allowEmpty ?? false

  if (rel.length > REL_PATH_MAX_LEN) return 'Path is too long'
  if (rel === '') return allowEmpty ? null : 'Path must not be empty'
  if (rel.startsWith('/')) return 'Path must be relative'
  if (rel.includes('\\')) return 'Path must use forward slashes'
  if (rel.includes('\u0000')) return 'Path contains a NUL byte'

  const segments = rel.split('/')
  for (const seg of segments) {
    if (seg === '') return 'Path contains an empty segment'
    if (seg === '.' || seg === '..') return 'Path must not contain . or .. segments'
    if (platform === 'win32') {
      if (seg.includes(':')) return 'Path contains a reserved character'
      const base = seg.replace(/[. ]+$/, '') // NTFS trailing dot/space aliasing
      if (WIN32_RESERVED_NAME.test(base)) return 'Path uses a reserved device name'
      // Fix #132: a segment like '.. ' or '. ' is a disguised navigation
      // token, not caught above — the raw check above only matches an EXACT
      // '.' / '..' string, and `base` (stripped of trailing dots AND spaces)
      // can never equal '.' or '..' either: any trailing run of dots/spaces
      // is greedily consumed in full by that same regex, so a dot-only
      // string always strips to '' (confirmed empirically; `base` exists
      // only to normalize e.g. 'CON.' / 'CON ' down to 'CON' for the
      // reserved-name check above, a different quirk). What Windows path
      // resolution actually does with '.. ' is strip the trailing SPACE
      // only, revealing '..' underneath, which is then read as a real
      // parent-directory reference — so this needs its own, narrower strip.
      const spaceStripped = seg.replace(/ +$/, '')
      if (spaceStripped === '.' || spaceStripped === '..') return 'Path must not contain . or .. segments'
    }
  }

  if (hasGitSegment(rel, platform)) return 'Path must not reference .git'
  return null
}

function relPathRefine(rel: string, ctx: z.RefinementCtx, allowEmpty: boolean): void {
  const message = relPathError(rel, { allowEmpty })
  if (message) ctx.addIssue({ code: z.ZodIssueCode.custom, message })
}

// Shared by every code:* input. '' is allowed only via RelDirSchema (listDir.relDir).
export const RelPathSchema = z.string().superRefine((rel, ctx) => relPathRefine(rel, ctx, false))
export const RelDirSchema = z.string().superRefine((rel, ctx) => relPathRefine(rel, ctx, true))

/** Which tree a code:* call reads (#0029, TRD §3.10). Defaults to the workspace, so every #0028 caller is unchanged. */
const CodeRootSchema = z.enum(['workspace', 'sandbox']).default('workspace')

export const CodeGetStatusSchema = z.object({
  workspaceSlug: terminalSlug,
  root: CodeRootSchema,
  baseline: z.enum(['head', 'branch']),
})

export const CodeListDirSchema = z.object({
  workspaceSlug: terminalSlug,
  root: CodeRootSchema,
  relDir: RelDirSchema,
  includeIgnored: z.boolean(),
})

export const CodeReadFileSchema = z.object({
  workspaceSlug: terminalSlug,
  root: CodeRootSchema,
  relPath: RelPathSchema,
  reveal: z.boolean(),
})

export const CodeReadBaselineSchema = z.object({
  workspaceSlug: terminalSlug,
  root: CodeRootSchema,
  relPath: RelPathSchema,
  oldPath: RelPathSchema.optional(),
  baseline: z.enum(['head', 'branch']),
  reveal: z.boolean(),
})

export const CodeWriteFileSchema = z.object({
  workspaceSlug: terminalSlug,
  root: CodeRootSchema,
  relPath: RelPathSchema,
  // NOT a strict byte cap — Buffer.byteLength in the handler is authoritative (§17 R23)
  content: z.string().max(2 * 1024 * 1024),
  expectedMtime: z.string().min(1).max(64),
})

export const CodeGetFileIndexSchema = z.object({
  workspaceSlug: terminalSlug,
  root: CodeRootSchema,
  includeIgnored: z.boolean(),
})

export const CodeWatchSchema = z.object({
  workspaceSlug: terminalSlug,
  root: CodeRootSchema,
  gen: z.number().int().nonnegative(),
  openFile: RelPathSchema.nullable(),
  expandedDirs: z.array(RelPathSchema).max(512),
})

export const CodeUnwatchSchema = z.object({
  workspaceSlug: terminalSlug,
  root: CodeRootSchema,
  gen: z.number().int().nonnegative(),
})

// ---------------------------------------------------------------------------
// Type exports (inferred from schemas)
// ---------------------------------------------------------------------------

export type WorkspaceGetDetailInput = z.infer<typeof WorkspaceGetDetailSchema>
export type WorkspaceReadReadmeInput = z.infer<typeof WorkspaceReadReadmeSchema>
export type ActivityGetFeedInput = z.infer<typeof ActivityGetFeedSchema>
export type ConfigUpdateInput = z.infer<typeof ConfigUpdateSchema>
export type NotificationDismissInput = z.infer<typeof NotificationDismissSchema>
export type NotificationGetHistoryInput = z.infer<typeof NotificationGetHistorySchema>
export type ChannelSendMessageInput = z.infer<typeof ChannelSendMessageSchema>
export type ChannelGetHistoryInput = z.infer<typeof ChannelGetHistorySchema>
export type ChannelSendPermissionVerdictInput = z.infer<typeof ChannelSendPermissionVerdictSchema>
export type TerminalSpawnInput = z.infer<typeof TerminalSpawnSchema>
export type TerminalWriteInput = z.infer<typeof TerminalWriteSchema>
export type TerminalResizeInput = z.infer<typeof TerminalResizeSchema>
export type TerminalKillInput = z.infer<typeof TerminalKillSchema>
export type TerminalGetScrollbackInput = z.infer<typeof TerminalGetScrollbackSchema>
export type TerminalShowContextMenuInput = z.infer<typeof TerminalShowContextMenuSchema>
// ---------------------------------------------------------------------------
// Sandbox sessions (#0029, TRD §3.13.2) — every schema is strict: an extra key is a validation error.
// ---------------------------------------------------------------------------

export const SandboxSlugSchema = z.string().regex(SANDBOX_SLUG_RE)
const SandboxSlugOnly = z.object({ workspaceSlug: SandboxSlugSchema }).strict()
const SandboxNoInput = z.object({}).strict()

export const SandboxGetEnvironmentSchema = z.object({ refresh: z.boolean() }).strict()
export const SandboxGetStatusSchema = SandboxSlugOnly
/** `session:getDefaults` (#0037 TRD §6): the remembered chooser options for one workspace. */
export const SessionGetDefaultsSchema = SandboxSlugOnly
/** `agents:getHostAvailability`: no input. Every call scans the PATH afresh, so there is no cache to bypass. */
export const AgentsGetHostAvailabilitySchema = z.object({}).strict()
export const SandboxGetSummariesSchema = SandboxNoInput
export const SandboxStartSessionSchema = z
  .object({
    workspaceSlug: SandboxSlugSchema,
    cols: z.number().int().min(1).max(1000),
    rows: z.number().int().min(1).max(1000),
    permissionMode: z.enum(['skip', 'auto']),
    networkMode: z.enum(['allowlist', 'open']),
    agentId: AgentIdSchema.default(LEGACY_AGENT_ID),
    /** Fields the chooser's resolution replaced and the user didn't touch (TRD §5.5); recorded by B2. */
    fallbackFields: z.array(z.enum(['agentId', 'location', 'permissionMode'])).default([]),
  })
  .strict()
  .refine((v) => getDescriptor(v.agentId).permissionModes.sandbox.some((m) => m.mode === v.permissionMode), {
    message: 'permissionMode is not a sandbox mode of this agent',
    path: ['permissionMode'],
  })
export const SandboxHandOffSchema = z.object({ workspaceSlug: SandboxSlugSchema, allowDirty: z.boolean() }).strict()
export const SandboxPreviewDeleteSchema = SandboxSlugOnly
export const SandboxDeleteSchema = z.object({ workspaceSlug: SandboxSlugSchema, acknowledgeDirty: z.boolean() }).strict()
export const SandboxRecreateSchema = z
  .object({
    workspaceSlug: SandboxSlugSchema,
    newPort: z.boolean(),
    confirmedSpecHash: z.string().regex(/^[a-f0-9]{64}$/),
    /** The agent whose container is recreated; absent means the legacy agent. */
    agentId: AgentIdSchema.default(LEGACY_AGENT_ID),
  })
  .strict()
export const SandboxBuildImageSchema = z.object({ rebuild: z.boolean(), requestedFor: SandboxSlugSchema.optional() }).strict()
export const SandboxCancelBuildSchema = SandboxNoInput
export const SandboxGetSettingsSchema = SandboxNoInput
export const SandboxUpdateSettingsSchema = z
  .object({
    toolchains: z.object({ node: z.boolean(), go: z.boolean(), buildBase: z.boolean() }).strict().optional(),
    globalAllowlist: z.array(AllowlistEntrySchema).max(200).optional(),
    workspaceAllowlist: z
      .object({ workspaceSlug: SandboxSlugSchema, entries: z.array(AllowlistEntrySchema).max(200) })
      .strict()
      .optional(),
    extraPackages: z.array(z.string().regex(EXTRA_PACKAGE_RE)).max(MAX_EXTRA_PACKAGES).optional(),
  })
  .strict()
export const SandboxGetBlockedSchema = SandboxSlugOnly
export const SandboxLookupPackageSchema = z.object({ name: z.string().regex(EXTRA_PACKAGE_RE) }).strict()
export const SandboxRefreshPackageIndexSchema = SandboxNoInput
export const SandboxGetPackageIndexInfoSchema = SandboxNoInput

export type ShellOpenExternalInput = z.infer<typeof ShellOpenExternalSchema>
export type CodeGetStatusInput = z.infer<typeof CodeGetStatusSchema>
export type CodeListDirInput = z.infer<typeof CodeListDirSchema>
export type CodeReadFileInput = z.infer<typeof CodeReadFileSchema>
export type CodeReadBaselineInput = z.infer<typeof CodeReadBaselineSchema>
export type CodeWriteFileInput = z.infer<typeof CodeWriteFileSchema>
export type CodeGetFileIndexInput = z.infer<typeof CodeGetFileIndexSchema>
export type CodeWatchInput = z.infer<typeof CodeWatchSchema>
export type CodeUnwatchInput = z.infer<typeof CodeUnwatchSchema>
export type SandboxGetEnvironmentInput = z.infer<typeof SandboxGetEnvironmentSchema>
export type SandboxGetStatusInput = z.infer<typeof SandboxGetStatusSchema>
export type SandboxStartSessionInput = z.infer<typeof SandboxStartSessionSchema>
export type SandboxHandOffInput = z.infer<typeof SandboxHandOffSchema>
export type SandboxPreviewDeleteInput = z.infer<typeof SandboxPreviewDeleteSchema>
export type SandboxDeleteInput = z.infer<typeof SandboxDeleteSchema>
export type SandboxRecreateInput = z.infer<typeof SandboxRecreateSchema>
export type SandboxBuildImageInput = z.infer<typeof SandboxBuildImageSchema>
export type SandboxUpdateSettingsInput = z.infer<typeof SandboxUpdateSettingsSchema>
export type SandboxGetBlockedInput = z.infer<typeof SandboxGetBlockedSchema>
export type SandboxLookupPackageInput = z.infer<typeof SandboxLookupPackageSchema>
