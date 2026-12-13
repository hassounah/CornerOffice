/**
 * Global type augmentation for the contextBridge API exposed by the preload.
 * Keep in sync with src/preload/index.ts.
 */

import type { IpcResponse } from '../main/types/ipc'
import type { DocTreeResponse, DocFileResponse, DocWriteResponse } from '../main/types/docs'
import type { PluginStatus } from '../main/types/channels'
import type { SessionDefaultsView } from '../main/services/session-defaults'
import type {
  CodeStatusResponse,
  CodeListDirResponse,
  CodeFileResponse,
  CodeBaselineResponse,
  CodeWriteResponse,
  CodeFileIndexResponse,
  CodeWatchResponse,
} from '../main/types/code'
import type {
  SandboxEnvironment,
  SandboxStatus,
  SandboxSummary,
  StartResult,
  HandOffResult,
  DeletePreview,
  DeleteResult,
  RecreateResult,
  BuildImageResult,
  SandboxSettingsView,
  BlockedEntry,
  PackageIndexInfo,
  PackageIndexRefreshResult,
  PackageLookupResult,
} from '../main/types/sandbox'

interface CornerOfficeAPI {
  windowControls: {
    minimize: () => Promise<void>
    maximize: () => Promise<void>
    close: () => Promise<void>
    isMaximized: () => Promise<boolean>
    resumeClose: () => Promise<void>
  }
  workspace: {
    getAll: () => Promise<unknown>
    getDetail: (slug: string) => Promise<unknown>
    readReadme: (slug: string) => Promise<IpcResponse<{ content: string | null }>>
    // Workspace registry (#0039): intents only. Main resolves every path itself.
    pickFolder: (purpose: 'add' | 'create-parent' | 'docs-root') => Promise<unknown>
    add: (path: string) => Promise<unknown>
    addMany: (paths: string[]) => Promise<unknown>
    create: (parentPath: string, name: string, mode: 'plain' | 'rix') => Promise<unknown>
    remove: (slug: string) => Promise<unknown>
    setHidden: (slug: string, hidden: boolean) => Promise<unknown>
    rename: (slug: string, displayName: string | null) => Promise<unknown>
    setDocsRoot: (slug: string, docsRoot: string | null) => Promise<unknown>
    recheck: () => Promise<unknown>
    discover: () => Promise<unknown>
    discoverCancel: () => Promise<unknown>
  }
  realm: {
    setAssignment: (location: string, slug: string | null) => Promise<unknown>
  }
  discovery: {
    setExclusions: (exclusions: string[]) => Promise<unknown>
  }
  homunculus: {
    getState: () => Promise<unknown>
  }
  gamification: {
    getState: () => Promise<unknown>
  }
  activity: {
    getFeed: (limit: number, beforeId?: string) => Promise<unknown>
  }
  config: {
    get: () => Promise<unknown>
    update: (partial: unknown) => Promise<unknown>
    getStoreHealth: () => Promise<unknown>
    revealStoreFile: (store: 'settings' | 'workspaces' | 'sandbox' | 'sessionDefaults') => Promise<unknown>
  }
  notifications: {
    getHistory: (limit: number) => Promise<unknown>
    dismiss: (id: string) => Promise<unknown>
  }
  docs: {
    listTree: (dirPath: string, workspaceSlug: string) => Promise<IpcResponse<DocTreeResponse>>
    readFile: (filePath: string, workspaceSlug: string) => Promise<IpcResponse<DocFileResponse>>
    writeFile: (filePath: string, workspaceSlug: string, content: string, expectedMtime: string) => Promise<IpcResponse<DocWriteResponse>>
  }
  channels: {
    getSessions: () => Promise<unknown>
    sendMessage: (sessionId: string, text: string) => Promise<unknown>
    getHistory: (sessionId: string) => Promise<unknown>
    sendPermissionVerdict: (shortId: string, requestId: string, behavior: 'allow' | 'deny') => Promise<unknown>
  }
  terminal: {
    spawn: (
      workspaceSlug: string,
      cols: number,
      rows: number,
      opts?: { agentId?: string; permissionMode?: string; fallbackFields?: readonly string[] },
    ) => Promise<IpcResponse<{ workspaceSlug: string }>>
    write: (workspaceSlug: string, data: string) => Promise<IpcResponse<{ written: true }>>
    resize: (workspaceSlug: string, cols: number, rows: number) => Promise<IpcResponse<{ resized: true }>>
    kill: (workspaceSlug: string) => Promise<IpcResponse<{ killed: true }>>
    getScrollback: (workspaceSlug: string) => Promise<IpcResponse<{ scrollback: string }>>
    spawnShell: (houseId: string, cols: number, rows: number) => Promise<IpcResponse<{ sessionKey: string }>>
    showContextMenu: (hasSelection: boolean, sessionKey: string) => Promise<IpcResponse<{ action: string | null; text?: string }>>
  }
  shell: {
    openExternal: (url: string, sessionKey: string) => Promise<IpcResponse<{ opened: true }>>
  }
  plugin: {
    /** One status per agent, keyed by agent id. */
    getStatus: () => Promise<IpcResponse<Record<string, PluginStatus>>>
    installHooks: () => Promise<IpcResponse<{ installed: true }>>
    uninstallHooks: () => Promise<IpcResponse<{ uninstalled: true }>>
  }
  code: {
    getStatus: (workspaceSlug: string, baseline: 'head' | 'branch', root?: 'workspace' | 'sandbox') => Promise<IpcResponse<CodeStatusResponse>>
    listDir: (workspaceSlug: string, relDir: string, includeIgnored: boolean, root?: 'workspace' | 'sandbox') => Promise<IpcResponse<CodeListDirResponse>>
    readFile: (workspaceSlug: string, relPath: string, reveal: boolean, root?: 'workspace' | 'sandbox') => Promise<IpcResponse<CodeFileResponse>>
    readBaseline: (
      workspaceSlug: string,
      relPath: string,
      baseline: 'head' | 'branch',
      reveal: boolean,
      oldPath?: string,
      root?: 'workspace' | 'sandbox',
    ) => Promise<IpcResponse<CodeBaselineResponse>>
    writeFile: (workspaceSlug: string, relPath: string, content: string, expectedMtime: string, root?: 'workspace' | 'sandbox') => Promise<IpcResponse<CodeWriteResponse>>
    getFileIndex: (workspaceSlug: string, includeIgnored: boolean, root?: 'workspace' | 'sandbox') => Promise<IpcResponse<CodeFileIndexResponse>>
    watch: (workspaceSlug: string, gen: number, openFile: string | null, expandedDirs: string[], root?: 'workspace' | 'sandbox') => Promise<IpcResponse<CodeWatchResponse>>
    unwatch: (workspaceSlug: string, gen: number, root?: 'workspace' | 'sandbox') => Promise<IpcResponse<{ ok: true }>>
  }
  agents: {
    getHostAvailability: () => Promise<IpcResponse<Record<string, string>>>
  }
  session: {
    getDefaults: (workspaceSlug: string) => Promise<IpcResponse<SessionDefaultsView>>
  }
  sandbox: {
    getEnvironment: (refresh: boolean) => Promise<IpcResponse<SandboxEnvironment>>
    getStatus: (workspaceSlug: string) => Promise<IpcResponse<SandboxStatus>>
    getSummaries: () => Promise<IpcResponse<Record<string, SandboxSummary>>>
    startSession: (
      workspaceSlug: string,
      cols: number,
      rows: number,
      permissionMode: 'skip' | 'auto',
      networkMode: 'allowlist' | 'open',
      opts?: { agentId?: string; fallbackFields?: readonly string[] },
    ) => Promise<IpcResponse<StartResult>>
    handOff: (workspaceSlug: string, allowDirty: boolean) => Promise<IpcResponse<HandOffResult>>
    previewDelete: (workspaceSlug: string) => Promise<IpcResponse<DeletePreview>>
    delete: (workspaceSlug: string, acknowledgeDirty: boolean) => Promise<IpcResponse<DeleteResult>>
    recreate: (workspaceSlug: string, newPort: boolean, confirmedSpecHash: string, agentId?: string) => Promise<IpcResponse<RecreateResult>>
    buildImage: (rebuild: boolean, requestedFor?: string) => Promise<IpcResponse<BuildImageResult>>
    cancelBuild: () => Promise<IpcResponse<{ ok: true }>>
    getSettings: () => Promise<IpcResponse<SandboxSettingsView>>
    updateSettings: (patch: unknown) => Promise<IpcResponse<SandboxSettingsView>>
    getBlocked: (workspaceSlug: string) => Promise<IpcResponse<BlockedEntry[]>>
    lookupPackage: (name: string) => Promise<IpcResponse<PackageLookupResult>>
    refreshPackageIndex: () => Promise<IpcResponse<PackageIndexRefreshResult>>
    getPackageIndexInfo: () => Promise<IpcResponse<PackageIndexInfo>>
  }
  on: (channel: string, listener: (...args: unknown[]) => void) => () => void
  off: (channel: string) => void
}

declare global {
  interface Window {
    cornerOffice: CornerOfficeAPI
  }
}

export {}
