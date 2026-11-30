// Shapes of the Todoist API v1 Sync resources we use (https://developer.todoist.com/api/v1/).
// Only the fields the app reads are listed; the cache stores trimmed copies (see store.ts).

export interface Due {
  /** "YYYY-MM-DD" (all-day), "YYYY-MM-DDTHH:MM:SS[.ffffff]" (floating) or "...Z" (fixed, UTC). */
  date: string;
  timezone?: string | null;
  string?: string;
  is_recurring?: boolean;
}

export interface Item {
  id: string;
  project_id: string;
  section_id: string | null;
  parent_id: string | null;
  content: string;
  description: string;
  /** 4 = p1 (urgent) ... 1 = p4 (normal). */
  priority: number;
  due: Due | null;
  labels: string[];
  child_order: number;
  day_order: number;
  checked: boolean;
  is_deleted: boolean;
}

export interface Project {
  id: string;
  name: string;
  color: string;
  parent_id: string | null;
  child_order: number;
  inbox_project?: boolean;
  is_deleted: boolean;
  is_archived: boolean;
}

export interface Section {
  id: string;
  name: string;
  project_id: string;
  section_order: number;
  is_deleted: boolean;
  is_archived: boolean;
}

export interface Label {
  id: string;
  name: string;
  color: string;
  item_order: number;
  is_deleted: boolean;
}

export interface CommandError {
  error_tag?: string;
  error_code?: number;
  error?: string;
  http_code?: number;
}

export interface SyncResponse {
  sync_token: string;
  full_sync: boolean;
  full_sync_date_utc?: string;
  items?: Item[];
  projects?: Project[];
  sections?: Section[];
  labels?: Label[];
  sync_status?: Record<string, 'ok' | CommandError>;
  temp_id_mapping?: Record<string, string>;
}

export interface Command {
  type: string;
  uuid: string;
  args: Record<string, unknown>;
  temp_id?: string;
}

/** The cached data model persisted to localStorage. */
export interface CacheState {
  syncToken: string;
  /** ms timestamp of the last successful sync, 0 if never. */
  lastSync: number;
  items: Record<string, Item>;
  projects: Record<string, Project>;
  sections: Record<string, Section>;
  labels: Record<string, Label>;
}
