/** Accepts the API address with or without "/api" or a trailing slash. */
export function apiBase(url: string | undefined): string {
  const base = (url ?? '').trim().replace(/\/+$/, '');
  if (!base) return '';
  return base.endsWith('/api') ? base : base + '/api';
}
