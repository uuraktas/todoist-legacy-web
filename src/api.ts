// The only module that talks to the network. The token is sent exclusively to API_ORIGIN and is
// never logged or included in error messages.
import type { Command, Item, SyncResponse } from './types.ts';

export const API_ORIGIN = 'https://api.todoist.com';
const SYNC_URL = API_ORIGIN + '/api/v1/sync';
const QUICK_ADD_URL = API_ORIGIN + '/api/v1/tasks/quick';
const TIMEOUT_MS = 30000;

export const RESOURCE_TYPES = ['items', 'projects', 'sections', 'labels'];

export type ApiErrorKind = 'auth' | 'rate' | 'http' | 'network' | 'timeout';

export class ApiError extends Error {
  kind: ApiErrorKind;
  status: number;
  constructor(kind: ApiErrorKind, status: number, message: string) {
    super(message);
    this.kind = kind;
    this.status = status;
    // Keep `instanceof` working after down-levelling.
    Object.setPrototypeOf(this, ApiError.prototype);
  }
}

function formEncode(params: Record<string, string>): string {
  const parts: string[] = [];
  for (const k in params) parts.push(encodeURIComponent(k) + '=' + encodeURIComponent(params[k]));
  return parts.join('&');
}

async function request(url: string, token: string, body: string, contentType: string): Promise<unknown> {
  if (url.indexOf(API_ORIGIN + '/') !== 0) throw new Error('refusing to send credentials to a foreign origin');
  // AbortController is missing in Safari 12.0, so use it only when present.
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  let timer = 0;
  const timeout = new Promise<never>((_, reject) => {
    timer = window.setTimeout(() => {
      if (controller) controller.abort();
      reject(new ApiError('timeout', 0, 'Request timed out'));
    }, TIMEOUT_MS);
  });
  let res: Response;
  try {
    res = await Promise.race([
      fetch(url, {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': contentType },
        body,
        mode: 'cors',
        credentials: 'omit',
        cache: 'no-store',
        referrerPolicy: 'no-referrer',
        signal: controller ? controller.signal : undefined,
      }),
      timeout,
    ]);
  } catch (e) {
    window.clearTimeout(timer);
    if (e instanceof ApiError) throw e;
    throw new ApiError('network', 0, 'Network error. Check your connection.');
  }
  window.clearTimeout(timer);

  if (res.status === 401 || res.status === 403) {
    throw new ApiError('auth', res.status, 'Todoist rejected the API token (HTTP ' + res.status + ').');
  }
  if (res.status === 429) throw new ApiError('rate', 429, 'Too many requests. Try again in a minute.');
  if (!res.ok) {
    let detail = '';
    try {
      const j = await res.json();
      if (j && typeof j.error === 'string') detail = ': ' + j.error;
    } catch {
      /* not JSON */
    }
    throw new ApiError('http', res.status, 'Todoist error ' + res.status + detail);
  }
  try {
    return await res.json();
  } catch {
    throw new ApiError('http', res.status, 'Invalid response from Todoist');
  }
}

/** POST /api/v1/sync: read (sync_token, resource_types) and optionally write (commands) in one call. */
export function sync(token: string, syncToken: string, commands?: Command[]): Promise<SyncResponse> {
  const params: Record<string, string> = {
    sync_token: syncToken,
    resource_types: JSON.stringify(RESOURCE_TYPES),
  };
  if (commands && commands.length) params.commands = JSON.stringify(commands);
  return request(SYNC_URL, token, formEncode(params), 'application/x-www-form-urlencoded') as Promise<SyncResponse>;
}

/** POST /api/v1/tasks/quick: Todoist parses dates, #project, @labels, p1-p4 from the text. */
export function quickAdd(token: string, text: string): Promise<Item> {
  return request(QUICK_ADD_URL, token, JSON.stringify({ text }), 'application/json') as Promise<Item>;
}

/** RFC 4122 v4 UUID. crypto.randomUUID is not in Safari 12, getRandomValues is. */
export function uuid(): string {
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  let h = '';
  for (let i = 0; i < 16; i++) h += (b[i] < 16 ? '0' : '') + b[i].toString(16);
  return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
}
