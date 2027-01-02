import { apiBase } from './apiBase';

export const API = apiBase(import.meta.env.VITE_API_URL);
// The live socket cannot go through the frontend host's proxy, so it needs the API's own address.
export const SOCKET_URL = (import.meta.env.VITE_SOCKET_URL || API).trim().replace(/\/+$/, '').replace(/\/api$/, '') || window.location.origin;
export type User = { id: string; fullName: string; email: string; roles: string[]; phone?: string | null };
export const money = (n: number) => 'KES ' + new Intl.NumberFormat('en-KE', { maximumFractionDigits: 0 }).format(n);
export const storedUser = (): User | null => { try { return JSON.parse(localStorage.getItem('makazi_user') || 'null'); } catch { return null; } };

// The session itself lives in an HttpOnly cookie that scripts cannot read; only display details are stored here.
export async function api<T = any>(path: string, options: { method?: string; body?: unknown; file?: Blob; headers?: Record<string, string> } = {}): Promise<T> {
  let r: Response;
  try {
    r = await fetch(API + path, { method: options.method || 'GET', credentials: 'include', headers: { 'Content-Type': options.file ? 'application/octet-stream' : 'application/json', 'X-Requested-With': 'makazi', ...options.headers }, body: options.file ?? (options.body ? JSON.stringify(options.body) : undefined) });
  } catch { throw new Error('Cannot reach the server. Check that the API is running.'); }
  if (r.status === 401 && !path.startsWith('/auth/')) localStorage.removeItem('makazi_user');
  const d = r.status === 204 ? null : await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d?.error || 'Something went wrong');
  return d as T;
}
