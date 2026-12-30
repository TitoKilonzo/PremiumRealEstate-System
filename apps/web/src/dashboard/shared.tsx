import { useCallback, useEffect, useState } from 'react';
import { api } from '../api';

export const label = (v: string) => v.charAt(0) + v.slice(1).toLowerCase().replace(/_/g, ' ');

/** Loads a paginated list and reloads when the path (page or filters) changes. */
export function useList<T>(path: string) {
  const [data, setData] = useState<{ items: T[]; pages: number } | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(() => {
    setError('');
    return api<{ items: T[]; pages: number }>(path).then(setData).catch(e => setError(e.message));
  }, [path]);
  useEffect(() => { load(); }, [load]);
  return { items: data?.items ?? [], pages: data?.pages ?? 1, loading: !data && !error, error, reload: load };
}

export function Status({ loading, error, empty, text }: { loading: boolean; error: string; empty: boolean; text: string }) {
  if (error) return <p className="form-error" role="alert">{error}</p>;
  if (loading) return <p className="muted">Loading…</p>;
  return empty ? <p className="muted">{text}</p> : null;
}

export function Pager({ page, pages, onChange }: { page: number; pages: number; onChange: (p: number) => void }) {
  if (pages <= 1 && page === 1) return null;
  return (
    <div className="pager">
      <button className="btn btn-outline" disabled={page <= 1} onClick={() => onChange(page - 1)}>Previous</button>
      <span>Page {page} of {pages}</span>
      <button className="btn btn-outline" disabled={page >= pages} onClick={() => onChange(page + 1)}>Next</button>
    </div>
  );
}

export function Select({ name, value, onChange, options }: { name: string; value: string; onChange: (v: string) => void; options: [string, string][] }) {
  return (
    <label className="filter">{name}
      <select value={value} onChange={e => onChange(e.target.value)}>{options.map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select>
    </label>
  );
}
