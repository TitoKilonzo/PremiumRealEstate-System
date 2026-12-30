import { FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { ArrowLeft, Phone, Send, Video } from 'lucide-react';
import { api } from '../api';
import { useRealtime } from '../realtime';
import { label } from './shared';

type Person = { id: string; fullName: string; roles: string[] };
type Message = { id: string; conversationId: string; senderId: string; body: string; createdAt: string };
type Conversation = { id: string; other: Person; last: Message | null; unread: number };

const time = (v: string) => new Date(v).toLocaleString('en-KE', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const add = (list: Message[], m: Message) => list.some(x => x.id === m.id) ? list : [...list, m];

export default function Messages({ me, onRead }: { me: string; onRead: () => void }) {
  const { socket, startCall } = useRealtime();
  const start = useLocation().state as Conversation | null;
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [open, setOpen] = useState<Conversation | null>(start);
  const [messages, setMessages] = useState<Message[]>([]);
  const [more, setMore] = useState(false);
  const [text, setText] = useState('');
  const [search, setSearch] = useState('');
  const [people, setPeople] = useState<Person[]>([]);
  const [error, setError] = useState('');
  const [page, setPage] = useState(1);
  const openId = useRef(open?.id);
  openId.current = open?.id;
  const end = useRef<HTMLDivElement>(null);

  const fail = (e: Error) => setError(e.message);
  const refresh = useCallback(() => api(`/conversations?limit=24&page=${page}`).then(d => setConversations(d.items)).catch(fail), [page]);
  const markRead = useCallback((id: string) => api(`/conversations/${id}/read`, { method: 'POST' }).then(() => { refresh(); onRead(); }).catch(fail), [refresh, onRead]);

  useEffect(() => { refresh(); }, [refresh]);

  useEffect(() => {
    if (!open) return;
    setMessages([]); setError('');
    api(`/conversations/${open.id}/messages`).then(d => { if (openId.current === open.id) { setMessages(d.items); setMore(d.more); markRead(open.id); } }).catch(fail);
  }, [open?.id]);

  useEffect(() => {
    if (!socket) return;
    const receive = (m: Message) => {
      if (m.conversationId === openId.current) { setMessages(list => add(list, m)); if (m.senderId !== me) markRead(m.conversationId); else refresh(); }
      else { refresh(); onRead(); }
    };
    // Fetch anything that arrived while the connection was down.
    const resync = () => { refresh(); if (openId.current) api(`/conversations/${openId.current}/messages`).then(d => setMessages(d.items)).catch(fail); };
    socket.on('message:new', receive);
    socket.on('connect', resync);
    return () => { socket.off('message:new', receive); socket.off('connect', resync); };
  }, [socket, me, markRead, refresh, onRead]);

  const newestId = messages[messages.length - 1]?.id;
  useEffect(() => { end.current?.scrollIntoView({ block: 'nearest' }); }, [newestId]);

  useEffect(() => {
    const t = setTimeout(() => api('/users?limit=24&q=' + encodeURIComponent(search)).then(d => setPeople(d.items)).catch(fail), 300);
    return () => clearTimeout(t);
  }, [search]);

  async function send(e: FormEvent) {
    e.preventDefault();
    const body = text.trim();
    if (!body || !open) return;
    setText(''); setError('');
    try { const d = await api(`/conversations/${open.id}/messages`, { method: 'POST', body: { body } }); setMessages(list => add(list, d.message)); }
    catch (x) { setText(body); fail(x as Error); }
  }

  const older = () => open && api(`/conversations/${open.id}/messages?before=${messages[0].createdAt}`).then(d => { setMessages(list => [...d.items, ...list]); setMore(d.more); }).catch(fail);
  const startWith = (userId: string) => userId && api('/conversations', { method: 'POST', body: { userId } }).then(d => { setOpen(d.conversation); setSearch(''); }).catch(fail);

  return (
    <div className={open ? 'chat has-open' : 'chat'}>
      <aside className="chat-list">
        <input placeholder="Search people" value={search} onChange={e => setSearch(e.target.value)} aria-label="Search people" />
        <select value="" onChange={e => startWith(e.target.value)} aria-label="Start a new chat">
          <option value="">Start a new chat…</option>
          {people.map(p => <option key={p.id} value={p.id}>{p.fullName} ({p.roles.map(label).join(', ')})</option>)}
        </select>
        {conversations.map(c => (
          <button key={c.id} className={c.id === open?.id ? 'thread active' : 'thread'} onClick={() => setOpen(c)}>
            <span><b>{c.other.fullName}</b><small>{c.last?.body ?? 'No messages yet'}</small></span>
            {c.unread > 0 && <em>{c.unread}</em>}
          </button>
        ))}
        {!conversations.length && <p className="muted">No chats yet. Choose a person above.</p>}
        {(page > 1 || conversations.length === 24) && <div className="pager"><button className="btn btn-outline" disabled={page === 1} onClick={() => setPage(page - 1)}>Newer</button><button className="btn btn-outline" disabled={conversations.length < 24} onClick={() => setPage(page + 1)}>Older</button></div>}
      </aside>
      <section className="chat-thread">
        {!open ? <p className="muted pad">Select a chat to read and send messages.</p> : (
          <>
            <header>
              <button className="icon back" onClick={() => setOpen(null)} aria-label="Back to chats"><ArrowLeft /></button>
              <div><b>{open.other.fullName}</b><small>{open.other.roles.map(label).join(', ')}</small></div>
              <button className="icon" onClick={() => startCall(open.other, false)} aria-label="Voice call"><Phone /></button>
              <button className="icon" onClick={() => startCall(open.other, true)} aria-label="Video call"><Video /></button>
            </header>
            <div className="bubbles">
              {more && <button className="btn btn-outline" onClick={older}>Load older messages</button>}
              {messages.map(m => <div key={m.id} className={m.senderId === me ? 'bubble mine' : 'bubble'}>{m.body}<small>{time(m.createdAt)}</small></div>)}
              <div ref={end} />
            </div>
            <form onSubmit={send}>
              <input placeholder="Type a message" value={text} maxLength={2000} onChange={e => setText(e.target.value)} aria-label="Message" />
              <button className="btn btn-dark" aria-label="Send"><Send size={18} /></button>
            </form>
          </>
        )}
        {error && <p className="form-error">{error}</p>}
      </section>
    </div>
  );
}
