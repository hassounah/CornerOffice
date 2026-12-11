import { ipcRenderer } from 'electron'

// Whitelisted push channels — only these may be subscribed to via window.cornerOffice.on()
export const ALLOWED_PUSH_CHANNELS = [
  'workspace:updated',
  'workspace:statusChanged',
  'workspace:readmeChanged',
  'workspace:listChanged',
  'workspace:discoverProgress',
  'activity:newItem',
  'feature:shipped',
  'homunculus:instinctAdded',
  'homunculus:evolved',
  'gamification:updated',
  'notification:new',
  'notification:clicked',
  'main:ready',
  'channels:session:updated',
  'channels:message:added',
  'channels:permission:request',
  'terminal:data',
  'terminal:exited',
  'code:changed',
  'sandbox:changed',
  'sandbox:buildProgress',
  'sandbox:blocked',
] as const

export type AllowedPushChannel = (typeof ALLOWED_PUSH_CHANNELS)[number]

export function isAllowedChannel(channel: string): channel is AllowedPushChannel {
  return (ALLOWED_PUSH_CHANNELS as readonly string[]).includes(channel)
}

export const api = {
  windowControls: {
    minimize: () => ipcRenderer.invoke('window:minimize'),
    maximize: () => ipcRenderer.invoke('window:maximize'),
    close: () => ipcRenderer.invoke('window:close'),
    isMaximized: () => ipcRenderer.invoke('window:isMaximized') as Promise<boolean>,
    resumeClose: () => ipcRenderer.invoke('window:resumeClose'),
  },

  workspace: {
    getAll: () => ipcRenderer.invoke('workspace:getAll'),
    getDetail: (slug: string) => ipcRenderer.invoke('workspace:getDetail', { slug }),
    readReadme: (slug: string) => ipcRenderer.invoke('workspace:readReadme', { slug }),
    // Workspace registry (#0039). Main resolves every path itself; the renderer sends intents.
    pickFolder: (purpose: 'add' | 'create-parent' | 'docs-root') => ipcRenderer.invoke('workspace:pickFolder', { purpose }),
    add: (path: string) => ipcRenderer.invoke('workspace:add', { path }),
    addMany: (paths: string[]) => ipcRenderer.invoke('workspace:addMany', { paths }),
    create: (parentPath: string, name: string, mode: 'plain' | 'rix') =>
      ipcRenderer.invoke('workspace:create', { parentPath, name, mode }),
    remove: (slug: string) => ipcRenderer.invoke('workspace:remove', { slug }),
    setHidden: (slug: string, hidden: boolean) => ipcRenderer.invoke('workspace:setHidden', { slug, hidden }),
    rename: (slug: string, displayName: string | null) => ipcRenderer.invoke('workspace:rename', { slug, displayName }),
    setDocsRoot: (slug: string, docsRoot: string | null) => ipcRenderer.invoke('workspace:setDocsRoot', { slug, docsRoot }),
    recheck: () => ipcRenderer.invoke('workspace:recheck', {}),
    discover: () => ipcRenderer.invoke('workspace:discoverStream', {}),
    discoverCancel: () => ipcRenderer.invoke('workspace:discoverCancel', {}),
  },

  realm: {
    setAssignment: (location: string, slug: string | null) => ipcRenderer.invoke('realm:setAssignment', { location, slug }),
  },

  discovery: {
    setExclusions: (exclusions: string[]) => ipcRenderer.invoke('discovery:setExclusions', { exclusions }),
  },

  homunculus: {
    getState: () => ipcRenderer.invoke('homunculus:getState'),
  },

  gamification: {
    getState: () => ipcRenderer.invoke('gamification:getState'),
  },

  activity: {
    getFeed: (limit: number, beforeId?: string) =>
      ipcRenderer.invoke('activity:getFeed', { limit, beforeId }),
  },

  config: {
    get: () => ipcRenderer.invoke('config:get'),
    update: (partial: unknown) => ipcRenderer.invoke('config:update', partial),
    getStoreHealth: () => ipcRenderer.invoke('config:getStoreHealth', {}),
    revealStoreFile: (store: 'settings' | 'workspaces' | 'sandbox' | 'sessionDefaults') =>
      ipcRenderer.invoke('config:revealStoreFile', { store }),
  },

  notifications: {
    getHistory: (limit: number) => ipcRenderer.invoke('notifications:getHistory', { limit }),
    dismiss: (id: string) => ipcRenderer.invoke('notifications:dismiss', { id }),
  },

  docs: {
    listTree: (dirPath: string, workspaceSlug: string) =>
      ipcRenderer.invoke('docs:listTree', { dirPath, workspaceSlug }),
    readFile: (filePath: string, workspaceSlug: string) =>
      ipcRenderer.invoke('docs:readFile', { filePath, workspaceSlug }),
    writeFile: (filePath: string, workspaceSlug: string, content: string, expectedMtime: string) =>
      ipcRenderer.invoke('docs:writeFile', { filePath, workspaceSlug, content, expectedMtime }),
  },

  channels: {
    getSessions: () => ipcRenderer.invoke('channels:getSessions'),
    sendMessage: (sessionId: string, text: string) =>
      ipcRenderer.invoke('channels:sendMessage', { sessionId, text }),
    getHistory: (sessionId: string) =>
      ipcRenderer.invoke('channels:getHistory', { sessionId }),
    sendPermissionVerdict: (shortId: string, requestId: string, behavior: 'allow' | 'deny') =>
      ipcRenderer.invoke('channels:sendPermissionVerdict', { shortId, requestId, behavior }),
  },

  terminal: {
    spawn: (
      workspaceSlug: string,
      cols: number,
      rows: number,
      opts?: { agentId?: string; permissionMode?: string; fallbackFields?: readonly string[] },
    ) => ipcRenderer.invoke('terminal:spawn', { workspaceSlug, cols, rows, ...opts }),
    write: (workspaceSlug: string, data: string) =>
      ipcRenderer.invoke('terminal:write', { workspaceSlug, data }),
    resize: (workspaceSlug: string, cols: number, rows: number) =>
      ipcRenderer.invoke('terminal:resize', { workspaceSlug, cols, rows }),
    kill: (workspaceSlug: string) =>
      ipcRenderer.invoke('terminal:kill', { workspaceSlug }),
    getScrollback: (workspaceSlug: string) =>
      ipcRenderer.invoke('terminal:getScrollback', { workspaceSlug }),
    spawnShell: (houseId: string, cols: number, rows: number) =>
      ipcRenderer.invoke('terminal:spawnShell', { houseId, cols, rows }),
    showContextMenu: (hasSelection: boolean, sessionKey: string) =>
      ipcRenderer.invoke('terminal:showContextMenu', { hasSelection, sessionKey }),
  },

  shell: {
    openExternal: (url: string, sessionKey: string) =>
      ipcRenderer.invoke('shell:openExternal', { url, sessionKey }),
  },

  plugin: {
    getStatus: () => ipcRenderer.invoke('plugin:getStatus'),
    installHooks: () => ipcRenderer.invoke('plugin:installHooks'),
    uninstallHooks: () => ipcRenderer.invoke('plugin:uninstallHooks'),
  },

  code: {
    getStatus: (workspaceSlug: string, baseline: 'head' | 'branch', root?: 'workspace' | 'sandbox') =>
      ipcRenderer.invoke('code:getStatus', { workspaceSlug, baseline, root }),
    listDir: (workspaceSlug: string, relDir: string, includeIgnored: boolean, root?: 'workspace' | 'sandbox') =>
      ipcRenderer.invoke('code:listDir', { workspaceSlug, relDir, includeIgnored, root }),
    readFile: (workspaceSlug: string, relPath: string, reveal: boolean, root?: 'workspace' | 'sandbox') =>
      ipcRenderer.invoke('code:readFile', { workspaceSlug, relPath, reveal, root }),
    readBaseline: (
      workspaceSlug: string,
      relPath: string,
      baseline: 'head' | 'branch',
      reveal: boolean,
      oldPath?: string,
      root?: 'workspace' | 'sandbox',
    ) => ipcRenderer.invoke('code:readBaseline', { workspaceSlug, relPath, oldPath, baseline, reveal, root }),
    writeFile: (workspaceSlug: string, relPath: string, content: string, expectedMtime: string, root?: 'workspace' | 'sandbox') =>
      ipcRenderer.invoke('code:writeFile', { workspaceSlug, relPath, content, expectedMtime, root }),
    getFileIndex: (workspaceSlug: string, includeIgnored: boolean, root?: 'workspace' | 'sandbox') =>
      ipcRenderer.invoke('code:getFileIndex', { workspaceSlug, includeIgnored, root }),
    watch: (workspaceSlug: string, gen: number, openFile: string | null, expandedDirs: string[], root?: 'workspace' | 'sandbox') =>
      ipcRenderer.invoke('code:watch', { workspaceSlug, gen, openFile, expandedDirs, root }),
    unwatch: (workspaceSlug: string, gen: number, root?: 'workspace' | 'sandbox') =>
      ipcRenderer.invoke('code:unwatch', { workspaceSlug, gen, root }),
  },

  agents: {
    getHostAvailability: () => ipcRenderer.invoke('agents:getHostAvailability', {}),
  },

  session: {
    getDefaults: (workspaceSlug: string) => ipcRenderer.invoke('session:getDefaults', { workspaceSlug }),
  },

  sandbox: {
    getEnvironment: (refresh: boolean) => ipcRenderer.invoke('sandbox:getEnvironment', { refresh }),
    getStatus: (workspaceSlug: string) => ipcRenderer.invoke('sandbox:getStatus', { workspaceSlug }),
    getSummaries: () => ipcRenderer.invoke('sandbox:getSummaries', {}),
    startSession: (
      workspaceSlug: string,
      cols: number,
      rows: number,
      permissionMode: 'skip' | 'auto',
      networkMode: 'allowlist' | 'open',
      opts?: { agentId?: string; fallbackFields?: readonly string[] },
    ) => ipcRenderer.invoke('sandbox:startSession', { workspaceSlug, cols, rows, permissionMode, networkMode, ...opts }),
    handOff: (workspaceSlug: string, allowDirty: boolean) =>
      ipcRenderer.invoke('sandbox:handOff', { workspaceSlug, allowDirty }),
    previewDelete: (workspaceSlug: string) => ipcRenderer.invoke('sandbox:previewDelete', { workspaceSlug }),
    delete: (workspaceSlug: string, acknowledgeDirty: boolean) =>
      ipcRenderer.invoke('sandbox:delete', { workspaceSlug, acknowledgeDirty }),
    recreate: (workspaceSlug: string, newPort: boolean, confirmedSpecHash: string, agentId?: string) =>
      ipcRenderer.invoke('sandbox:recreate', { workspaceSlug, newPort, confirmedSpecHash, ...(agentId === undefined ? {} : { agentId }) }),
    buildImage: (rebuild: boolean, requestedFor?: string) =>
      ipcRenderer.invoke('sandbox:buildImage', requestedFor === undefined ? { rebuild } : { rebuild, requestedFor }),
    cancelBuild: () => ipcRenderer.invoke('sandbox:cancelBuild', {}),
    getSettings: () => ipcRenderer.invoke('sandbox:getSettings', {}),
    updateSettings: (patch: unknown) => ipcRenderer.invoke('sandbox:updateSettings', patch),
    getBlocked: (workspaceSlug: string) => ipcRenderer.invoke('sandbox:getBlocked', { workspaceSlug }),
    lookupPackage: (name: string) => ipcRenderer.invoke('sandbox:lookupPackage', { name }),
    refreshPackageIndex: () => ipcRenderer.invoke('sandbox:refreshPackageIndex', {}),
    getPackageIndexInfo: () => ipcRenderer.invoke('sandbox:getPackageIndexInfo', {}),
  },

  /**
   * Subscribe to a whitelisted push channel.
   * Throws if channel is not in ALLOWED_PUSH_CHANNELS.
   * Returns an unsubscribe function.
   */
  on: (channel: string, listener: (...args: unknown[]) => void): (() => void) => {
    if (!isAllowedChannel(channel)) {
      throw new Error(
        `[cornerOffice] Blocked subscription to non-whitelisted channel: "${channel}"`
      )
    }
    const wrappedListener = (_event: Electron.IpcRendererEvent, ...args: unknown[]) => {
      listener(...args)
    }
    ipcRenderer.on(channel, wrappedListener)
    return () => {
      ipcRenderer.removeListener(channel, wrappedListener)
    }
  },

  /**
   * Unsubscribe a specific listener from a whitelisted push channel.
   * Note: pass the unsubscribe function returned by `on()` for precise removal.
   * Throws if channel is not in ALLOWED_PUSH_CHANNELS.
   */
  off: (channel: string): void => {
    if (!isAllowedChannel(channel)) {
      throw new Error(
        `[cornerOffice] Blocked unsubscription from non-whitelisted channel: "${channel}"`
      )
    }
    ipcRenderer.removeAllListeners(channel)
  },
}
