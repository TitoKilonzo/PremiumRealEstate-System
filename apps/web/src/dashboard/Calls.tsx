import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { MessageCircle, Phone, PhoneIncoming, PhoneMissed, PhoneOutgoing, Trash2, Video } from 'lucide-react';
import { api } from '../api';
import { useRealtime } from '../realtime';
import { CallRecord, callLabel, isMissed } from '../calls';
import { dayAndTime } from '../time';

type Entry = CallRecord & { other: { id: string; fullName: string; roles: string[] } };

export default function Calls({ me, onSeen }: { me: string; onSeen: () => void }) {
  const { socket, startCall } = useRealtime();
  const navigate = useNavigate();
  const [items, setItems] = useState<Entry[]>([]);
  const [filter, setFilter] = useState('all');
  const [page, setPage] = useState(1);
  const [pages, setPages] = useState(1);
  const [error, setError] = useState('');

  const load = useCallback(() => {
    api(`/calls?filter=${filter}&page=${page}&limit=20`).then(d => { setItems(d.items); setPages(d.pages); }).catch(e => setError(e.message));
    api('/calls/seen', { method: 'POST' }).then(onSeen).catch(() => {});
  }, [filter, page, onSeen]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => { socket?.on('call:log', load); return () => { socket?.off('call:log', load); }; }, [socket, load]);

  const chat = (userId: string) => api('/conversations', { method: 'POST', body: { userId } }).then(d => navigate('/dashboard/messages', { state: d.conversation })).catch(e => setError(e.message));
  const remove = (id: string) => api(`/calls/${id}`, { method: 'DELETE' }).then(load).catch(e => setError(e.message));

  return (
    <>
      <div className="filters">
        <label className="filter">Show
          <select value={filter} onChange={e => { setFilter(e.target.value); setPage(1); }}>
            <option value="all">All calls</option>
            <option value="missed">Missed calls</option>
          </select>
        </label>
      </div>
      {error && <p className="form-error">{error}</p>}
      {items.map(c => {
        const Icon = isMissed(c, me) ? PhoneMissed : c.callerId === me ? PhoneOutgoing : PhoneIncoming;
        return (
          <div className="row call-row" key={c.id}>
            <Icon size={22} className={isMissed(c, me) ? 'missed' : ''} />
            <div><b>{c.other.fullName}</b><p className={isMissed(c, me) ? 'missed' : 'muted'}>{callLabel(c, me)} · {dayAndTime(c.startedAt)}</p></div>
            <span className="call-tools">
              <button className="icon" onClick={() => startCall(c.other, false)} aria-label={'Voice call ' + c.other.fullName}><Phone size={20} /></button>
              <button className="icon" onClick={() => startCall(c.other, true)} aria-label={'Video call ' + c.other.fullName}><Video size={20} /></button>
              <button className="icon" onClick={() => chat(c.other.id)} aria-label={'Message ' + c.other.fullName}><MessageCircle size={20} /></button>
              <button className="icon" onClick={() => remove(c.id)} aria-label="Remove from history"><Trash2 size={18} /></button>
            </span>
          </div>
        );
      })}
      {!items.length && !error && <p className="muted">{filter === 'missed' ? 'No missed calls.' : 'No calls yet.'}</p>}
      {pages > 1 && <div className="pager"><button className="btn btn-outline" disabled={page === 1} onClick={() => setPage(page - 1)}>Newer</button><button className="btn btn-outline" disabled={page >= pages} onClick={() => setPage(page + 1)}>Older</button></div>}
    </>
  );
}
