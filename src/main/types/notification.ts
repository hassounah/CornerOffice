// Notification item type (used across notification-related types)
export interface NotificationItem {
  id: string;                      // UUID
  tier: 'requiresAction' | 'idle' | 'progress' | 'activity';
  workspace: string;               // Workspace slug
  title: string;
  body: string;
  timestamp: string;               // ISO 8601
  dismissed: boolean;
  actionLabel: string | null;
  /** Provenance (#0029, §3.17), decided in main. Absent means host. The renderer never re-derives it. */
  source?: 'host' | 'sandbox';
  /** Where a click should land (e.g. 'sandbox-network', 'sandbox-chooser'); handled by the renderer. */
  target?: string;
  /** A command the user may copy and run themselves; decided in main from checked names. Never run by the app. */
  command?: string;
}
