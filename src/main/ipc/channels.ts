// IPC channel constants — single source of truth for all channel names.
// Grouped by domain. Both main process and preload reference these.

// ---------------------------------------------------------------------------
// Workspace
// ---------------------------------------------------------------------------
export const WORKSPACE_CHANNELS = {
  GET_ALL: 'workspace:getAll',
  GET_DETAIL: 'workspace:getDetail',
  READ_README: 'workspace:readReadme',
  // Registry (#0039). The old `workspace:discover` and `workspace:updateConfig` are gone.
  PICK_FOLDER: 'workspace:pickFolder',
  ADD: 'workspace:add',
  ADD_MANY: 'workspace:addMany',
  CREATE: 'workspace:create',
  REMOVE: 'workspace:remove',
  SET_HIDDEN: 'workspace:setHidden',
  RENAME: 'workspace:rename',
  SET_DOCS_ROOT: 'workspace:setDocsRoot',
  RECHECK: 'workspace:recheck',
  DISCOVER_STREAM: 'workspace:discoverStream',
  DISCOVER_CANCEL: 'workspace:discoverCancel',
  // Push channels
  UPDATED: 'workspace:updated',
  STATUS_CHANGED: 'workspace:statusChanged',
  README_CHANGED: 'workspace:readmeChanged',
  LIST_CHANGED: 'workspace:listChanged',
  DISCOVER_PROGRESS: 'workspace:discoverProgress',
} as const

// ---------------------------------------------------------------------------
// Realm assignment and discovery exclusions (#0039)
// ---------------------------------------------------------------------------
export const REGISTRY_SETTINGS_CHANNELS = {
  REALM_SET_ASSIGNMENT: 'realm:setAssignment',
  DISCOVERY_SET_EXCLUSIONS: 'discovery:setExclusions',
} as const

// ---------------------------------------------------------------------------
// Homunculus
// ---------------------------------------------------------------------------
export const HOMUNCULUS_CHANNELS = {
  GET_STATE: 'homunculus:getState',
  // Push channels
  INSTINCT_ADDED: 'homunculus:instinctAdded',
  EVOLVED: 'homunculus:evolved',
} as const

// ---------------------------------------------------------------------------
// Gamification
// ---------------------------------------------------------------------------
export const GAMIFICATION_CHANNELS = {
  GET_STATE: 'gamification:getState',
  // Push channel
  UPDATED: 'gamification:updated',
} as const

// ---------------------------------------------------------------------------
// Activity
// ---------------------------------------------------------------------------
export const ACTIVITY_CHANNELS = {
  GET_FEED: 'activity:getFeed',
  // Push channel
  NEW_ITEM: 'activity:newItem',
} as const

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------
export const CONFIG_CHANNELS = {
  GET: 'config:get',
  UPDATE: 'config:update',
  GET_STORE_HEALTH: 'config:getStoreHealth',
  REVEAL_STORE_FILE: 'config:revealStoreFile',
} as const

// ---------------------------------------------------------------------------
// Notifications
// ---------------------------------------------------------------------------
export const NOTIFICATION_CHANNELS = {
  GET_HISTORY: 'notifications:getHistory',
  DISMISS: 'notifications:dismiss',
  // Push channels
  NEW: 'notification:new',
  CLICKED: 'notification:clicked',
} as const

// ---------------------------------------------------------------------------
// Window Controls (frameless window)
// ---------------------------------------------------------------------------
export const WINDOW_CHANNELS = {
  MINIMIZE: 'window:minimize',
  MAXIMIZE: 'window:maximize',
  CLOSE: 'window:close',
  IS_MAXIMIZED: 'window:isMaximized',
  RESUME_CLOSE: 'window:resumeClose', // §D-10 — resumes a close/quit deferred by an unsaved-changes guard
} as const

// ---------------------------------------------------------------------------
// Main (lifecycle)
// ---------------------------------------------------------------------------
export const MAIN_CHANNELS = {
  READY: 'main:ready',
} as const

// ---------------------------------------------------------------------------
// Docs
// ---------------------------------------------------------------------------
export const DOCS_CHANNELS = {
  LIST_TREE: 'docs:listTree',
  READ_FILE: 'docs:readFile',
  WRITE_FILE: 'docs:writeFile',   // NEW (feature #0027) — invoke only, not in PUSH_CHANNELS
} as const

// ---------------------------------------------------------------------------
// Channels (Claude Code session discovery + messaging)
// ---------------------------------------------------------------------------
export const CHANNEL_IPC = {
  GET_SESSIONS: 'channels:getSessions',
  SEND_MESSAGE: 'channels:sendMessage',
  GET_HISTORY: 'channels:getHistory',
  SEND_PERMISSION_VERDICT: 'channels:sendPermissionVerdict',
  // Push channels
  SESSION_UPDATED: 'channels:session:updated',
  MESSAGE_ADDED: 'channels:message:added',
  PERMISSION_REQUEST: 'channels:permission:request',
} as const

// ---------------------------------------------------------------------------
// Terminal
// ---------------------------------------------------------------------------
export const TERMINAL_IPC = {
  SPAWN: 'terminal:spawn',
  SPAWN_SHELL: 'terminal:spawnShell',
  WRITE: 'terminal:write',
  RESIZE: 'terminal:resize',
  KILL: 'terminal:kill',
  GET_SCROLLBACK: 'terminal:getScrollback',
  SHOW_CONTEXT_MENU: 'terminal:showContextMenu',
  // Push channels
  DATA: 'terminal:data',
  EXITED: 'terminal:exited',
} as const

// ---------------------------------------------------------------------------
// Shell
// ---------------------------------------------------------------------------
export const SHELL_IPC = {
  OPEN_EXTERNAL: 'shell:openExternal',
} as const

// ---------------------------------------------------------------------------
// Plugin
// ---------------------------------------------------------------------------
export const PLUGIN_IPC = {
  GET_STATUS: 'plugin:getStatus',
  INSTALL_HOOKS: 'plugin:installHooks',
  UNINSTALL_HOOKS: 'plugin:uninstallHooks',
} as const

// ---------------------------------------------------------------------------
// Code Explorer (#0028)
// ---------------------------------------------------------------------------
export const CODE_CHANNELS = {
  GET_STATUS: 'code:getStatus',
  LIST_DIR: 'code:listDir',
  READ_FILE: 'code:readFile',
  READ_BASELINE: 'code:readBaseline',
  WRITE_FILE: 'code:writeFile',
  GET_FILE_INDEX: 'code:getFileIndex',
  WATCH: 'code:watch',
  UNWATCH: 'code:unwatch',
  // Push channel
  CHANGED: 'code:changed',
} as const

// ---------------------------------------------------------------------------
// Sandbox sessions (#0029, TRD §3.13.1)
// ---------------------------------------------------------------------------
export const SANDBOX_CHANNELS = {
  GET_ENVIRONMENT: 'sandbox:getEnvironment',
  GET_STATUS: 'sandbox:getStatus',
  GET_SUMMARIES: 'sandbox:getSummaries',
  START_SESSION: 'sandbox:startSession',
  HAND_OFF: 'sandbox:handOff',
  PREVIEW_DELETE: 'sandbox:previewDelete',
  DELETE: 'sandbox:delete',
  RECREATE: 'sandbox:recreate',
  BUILD_IMAGE: 'sandbox:buildImage',
  CANCEL_BUILD: 'sandbox:cancelBuild',
  GET_SETTINGS: 'sandbox:getSettings',
  UPDATE_SETTINGS: 'sandbox:updateSettings',
  GET_BLOCKED: 'sandbox:getBlocked',
  LOOKUP_PACKAGE: 'sandbox:lookupPackage',
  REFRESH_PACKAGE_INDEX: 'sandbox:refreshPackageIndex',
  GET_PACKAGE_INDEX_INFO: 'sandbox:getPackageIndexInfo',
  // Push channels
  CHANGED: 'sandbox:changed',
  BUILD_PROGRESS: 'sandbox:buildProgress',
  BLOCKED: 'sandbox:blocked',
} as const

// ---------------------------------------------------------------------------
// Remembered Start Session options (#0037 TRD §6)
// ---------------------------------------------------------------------------
export const SESSION_IPC = {
  GET_DEFAULTS: 'session:getDefaults',
} as const

// ---------------------------------------------------------------------------
// Agents (#0037 TRD §6)
// ---------------------------------------------------------------------------
export const AGENTS_IPC = {
  GET_HOST_AVAILABILITY: 'agents:getHostAvailability',
} as const

// ---------------------------------------------------------------------------
// Aggregated push channels (subset consumed by preload whitelist)
// ---------------------------------------------------------------------------
export const PUSH_CHANNELS = [
  WORKSPACE_CHANNELS.UPDATED,
  WORKSPACE_CHANNELS.STATUS_CHANGED,
  WORKSPACE_CHANNELS.README_CHANGED,
  WORKSPACE_CHANNELS.LIST_CHANGED,
  WORKSPACE_CHANNELS.DISCOVER_PROGRESS,
  ACTIVITY_CHANNELS.NEW_ITEM,
  NOTIFICATION_CHANNELS.NEW,
  NOTIFICATION_CHANNELS.CLICKED,
  HOMUNCULUS_CHANNELS.INSTINCT_ADDED,
  HOMUNCULUS_CHANNELS.EVOLVED,
  GAMIFICATION_CHANNELS.UPDATED,
  MAIN_CHANNELS.READY,
  // feature:shipped is a synthetic push from the gamification service
  'feature:shipped',
  CHANNEL_IPC.SESSION_UPDATED,
  CHANNEL_IPC.MESSAGE_ADDED,
  CHANNEL_IPC.PERMISSION_REQUEST,
  TERMINAL_IPC.DATA,
  TERMINAL_IPC.EXITED,
  CODE_CHANNELS.CHANGED,
  SANDBOX_CHANNELS.CHANGED,
  SANDBOX_CHANNELS.BUILD_PROGRESS,
  SANDBOX_CHANNELS.BLOCKED,
] as const

export type PushChannel = (typeof PUSH_CHANNELS)[number]
