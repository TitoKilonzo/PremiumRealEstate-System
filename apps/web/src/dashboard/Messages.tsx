import { FormEvent, Fragment, useCallback, useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { ArrowLeft, Ban, ChevronDown, Mic, Paperclip, Phone, PhoneIncoming, PhoneMissed, PhoneOutgoing, Send, Square, Video, X } from 'lucide-react';
import { api } from '../api';
import { useRealtime } from '../realtime';
import { label } from './shared';
import AttachmentView from '../Attachment';
import Spinner from '../Spinner';
import { MAX_FILE_BYTES, Message, fileSize, preview, sendFile } from '../files';
import { loadSettings } from '../sounds';
import { CallRecord, callLabel, isMissed } from '../calls';
import { dayLabel, lastSeen, timeOnly } from '../time';

type Presence = { online?: boolean; lastSeenAt?: string | null };
type Person = { id: string; fullName: string; roles: string[] } & Presence;
type Conversation = { id: string; other: Person; last: Message | null; lastCall?: CallRecord | null; unread: number };

const add = (list: Message[], m: Message) => list.some(x => x.id === m.id) ? list : [...list, m];
const merge = (a: CallRecord[], b: CallRecord[]) => [...new Map([...a, ...b].map(c => [c.id, c])).values()];

export default function Messages({ me, onRead }: { me: string; onRead: () => void }) {
  const { socket, startCall } = useRealtime();
  const start = useLocation().state as Conversation | null;
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [open, setOpen] = useState<Conversation | null>(start);
  const [messages, setMessages] = useState<Message[]>([]);
  const [calls, setCalls] = useState<CallRecord[]>([]);
  const [presence, setPresence] = useState<Record<string, Presence>>({});
  const [menu, setMenu] = useState('');
  const [more, setMore] = useState(false);
  const [text, setText] = useState('');
  const [search, setSearch] = useState('');
  const [people, setPeople] = useState<Person[]>([]);
  const [error, setError] = useState('');
  const [page, setPage] = useState(1);
  const [files, setFiles] = useState<File[]>([]);
  const [sending, setSending] = useState(false);
  const [recording, setRecording] = useState(false);
  const recorder = useRef<MediaRecorder | null>(null);
  const openId = useRef(open?.id);
  openId.current = open?.id;
  const end = useRef<HTMLDivElement>(null);

  const fail = (e: Error) => setError(e.message);
  const refresh = useCallback(() => api(`/conversations?limit=24&page=${page}`).then(d => {
    setConversations(d.items);
    setPresence(p => ({ ...p, ...Object.fromEntries(d.items.map((c: Conversation) => [c.other.id, c.other])) }));
  }).catch(fail), [page]);
  const markRead = useCallback((id: string) => api(`/conversations/${id}/read`, { method: 'POST' }).then(() => { refresh(); onRead(); }).catch(fail), [refresh, onRead]);

  useEffect(() => { refresh(); }, [refresh]);

  useEffect(() => {
    if (!open) return;
    setMessages([]); setCalls([]); setMenu(''); setError(''); setFiles([]); stopRecording(false);
    api(`/conversations/${open.id}/messages`).then(d => {
      if (openId.current !== open.id) return;
      setMessages(d.items); setCalls(d.calls); setMore(d.more); markRead(open.id);
      setPresence(p => ({ ...p, [open.other.id]: d.presence }));
    }).catch(fail);
  }, [open?.id]);

  useEffect(() => {
    if (!socket) return;
    const receive = (m: Message) => {
      if (m.conversationId === openId.current) { setMessages(list => add(list, m)); if (m.senderId !== me) markRead(m.conversationId); else refresh(); }
      else { refresh(); onRead(); }
    };
    // Fetch anything that arrived while the connection was down.
    const resync = () => {
      refresh();
      const id = openId.current;
      if (id) api(`/conversations/${id}/messages`).then(d => { if (openId.current === id) { setMessages(d.items); setCalls(d.calls); setMore(d.more); } }).catch(fail);
    };
    const seen = ({ userId, ...p }: Presence & { userId: string }) => setPresence(all => ({ ...all, [userId]: p }));
    const removed = ({ id, everyone }: { id: string; everyone: boolean }) => {
      setMessages(list => everyone ? list.map(m => m.id === id ? { ...m, body: '', attachment: null, deletedAt: new Date().toISOString() } : m) : list.filter(m => m.id !== id));
      refresh(); onRead();
    };
    const logged = () => {
      const id = openId.current;
      if (!id) { refresh(); onRead(); return; }
      api(`/conversations/${id}/messages`).then(d => { if (openId.current === id) { setCalls(list => merge(list, d.calls)); markRead(id); } }).catch(fail);
    };
    socket.on('presence', seen);
    socket.on('message:deleted', removed);
    socket.on('call:log', logged);
    socket.on('message:new', receive);
    socket.on('connect', resync);
    return () => { socket.off('message:new', receive); socket.off('connect', resync); socket.off('presence', seen); socket.off('message:deleted', removed); socket.off('call:log', logged); };
  }, [socket, me, markRead, refresh, onRead]);

  const timeline = [
    ...messages.map(m => ({ at: m.createdAt, id: m.id, message: m, call: undefined })),
    ...calls.map(c => ({ at: c.startedAt, id: c.id, message: undefined, call: c })),
  ].sort((a, b) => a.at.localeCompare(b.at));
  const newestId = timeline[timeline.length - 1]?.id;
  useEffect(() => { end.current?.scrollIntoView({ block: 'nearest' }); }, [newestId]);

  useEffect(() => {
    const t = setTimeout(() => api('/users?limit=24&q=' + encodeURIComponent(search)).then(d => setPeople(d.items)).catch(fail), 300);
    return () => clearTimeout(t);
  }, [search]);

  // A finished voice note is sent to the chat it was recorded in.
  function stopRecording(keep: boolean) {
    const current = recorder.current;
    if (!current) return;
    recorder.current = null;
    if (!keep) current.onstop = () => current.stream.getTracks().forEach(t => t.stop());
    current.stop();
    setRecording(false);
  }
  useEffect(() => () => stopRecording(false), []);

  async function record() {
    if (!open) return;
    const conversationId = open.id;
    setError('');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (openId.current !== conversationId) return stream.getTracks().forEach(t => t.stop());
      const current = new MediaRecorder(stream, { audioBitsPerSecond: 32_000 });
      const chunks: Blob[] = [];
      current.ondataavailable = e => chunks.push(e.data);
      current.onstop = async () => {
        stream.getTracks().forEach(t => t.stop());
        const type = current.mimeType.split(';')[0];
        const name = 'Voice note.' + (type.includes('mp4') ? 'm4a' : type.includes('ogg') ? 'ogg' : 'webm');
        try { const m = await sendFile(conversationId, new File(chunks, name, { type })); if (openId.current === conversationId) setMessages(list => add(list, m)); }
        catch (x) { fail(x as Error); }
      };
      current.start();
      recorder.current = current;
      setRecording(true);
      setTimeout(() => { if (recorder.current === current) stopRecording(true); }, 120_000);
    } catch { setError('Allow microphone access to record a voice note.'); }
  }

  function choose(list: FileList | null) {
    const picked = Array.from(list ?? []);
    const tooBig = picked.find(f => f.size > MAX_FILE_BYTES && !f.type.startsWith('image/'));
    setError(tooBig ? `${tooBig.name} is larger than 4 MB` : '');
    setFiles(current => [...current, ...picked.filter(f => f !== tooBig)].slice(0, 5));
  }

  async function send(e: FormEvent) {
    e.preventDefault();
    const body = text.trim();
    if ((!body && !files.length) || !open || sending) return;
    setError('');
    if (files.length) {
      const conversationId = open.id;
      let caption = body;
      setSending(true);
      try {
        for (const file of files) {
          const m = await sendFile(conversationId, file, caption.slice(0, 500));
          caption = '';
          setText('');
          setFiles(list => list.filter(f => f !== file)); // what is left can be retried
          if (openId.current === conversationId) setMessages(list => add(list, m));
        }
      } catch (x) { fail(x as Error); }
      setSending(false);
      return;
    }
    setText('');
    try { const d = await api(`/conversations/${open.id}/messages`, { method: 'POST', body: { body } }); setMessages(list => add(list, d.message)); }
    catch (x) { setText(body); fail(x as Error); }
  }

  const older = () => open && api(`/conversations/${open.id}/messages?before=${messages[0].createdAt}`).then(d => { setMessages(list => [...d.items, ...list]); setCalls(list => merge(d.calls, list)); setMore(d.more); }).catch(fail);
  function remove(id: string, scope: 'me' | 'everyone') {
    setMenu('');
    api(`/messages/${id}?for=${scope}`, { method: 'DELETE' }).catch(fail);
  }
  const summary = (c: Conversation) => c.lastCall && (!c.last || c.lastCall.startedAt > c.last.createdAt) ? '📞 ' + callLabel(c.lastCall, me) : preview(c.last);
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
            <span><b>{c.other.fullName}{presence[c.other.id]?.online && <i className="dot" title="online" />}</b><small>{summary(c)}</small></span>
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
              <div><b>{open.other.fullName}</b><small>{lastSeen(presence[open.other.id]) || open.other.roles.map(label).join(', ')}</small></div>
              <button className="icon" onClick={() => startCall(open.other, false)} aria-label="Voice call"><Phone /></button>
              <button className="icon" onClick={() => startCall(open.other, true)} aria-label="Video call"><Video /></button>
            </header>
            <div className={'bubbles wall-' + loadSettings(me).wallpaper}>
              {more && <button className="btn btn-outline" onClick={older}>Load older messages</button>}
              {timeline.map(({ at, id, message: m, call: c }, i) => (
                <Fragment key={id}>
                  {(i === 0 || dayLabel(timeline[i - 1].at) !== dayLabel(at)) && <div className="day">{dayLabel(at)}</div>}
                  {m && (
                    <div className={'bubble' + (m.senderId === me ? ' mine' : '') + (m.deletedAt ? ' gone' : '')}>
                      <button type="button" className="more" onClick={() => setMenu(menu === id ? '' : id)} aria-label="Message options" aria-expanded={menu === id}><ChevronDown size={16} /></button>
                      {m.deletedAt ? <span><Ban size={14} /> {m.senderId === me ? 'You deleted this message' : 'This message was deleted'}</span> : <>{m.attachment && <AttachmentView file={m.attachment} />}{m.body}</>}
                      <small>{timeOnly(at)}</small>
                      {menu === id && (
                        <div className="menu-pop">
                          <button type="button" onClick={() => remove(id, 'me')}>Delete for me</button>
                          {m.senderId === me && !m.deletedAt && <button type="button" onClick={() => remove(id, 'everyone')}>Delete for everyone</button>}
                          <button type="button" onClick={() => setMenu('')}>Cancel</button>
                        </div>
                      )}
                    </div>
                  )}
                  {c && (
                    <button type="button" className={'bubble call-log' + (c.callerId === me ? ' mine' : '') + (isMissed(c, me) ? ' missed' : '')} onClick={() => startCall(open.other, c.video)} title="Call again">
                      {isMissed(c, me) ? <PhoneMissed size={18} /> : c.callerId === me ? <PhoneOutgoing size={18} /> : <PhoneIncoming size={18} />}
                      <span>{callLabel(c, me)}<small>{timeOnly(at)}</small></span>
                    </button>
                  )}
                </Fragment>
              ))}
              <div ref={end} />
            </div>
            {files.length > 0 && (
              <div className="chips">
                {files.map((f, i) => <span key={i}>{f.name} · {fileSize(f.size)}<button type="button" onClick={() => setFiles(files.filter(x => x !== f))} aria-label={'Remove ' + f.name}><X size={14} /></button></span>)}
              </div>
            )}
            <form onSubmit={send}>
              <label className="icon" title="Attach photos, videos or documents"><Paperclip size={20} /><input type="file" multiple hidden aria-label="Attach files" onChange={e => { choose(e.target.files); e.target.value = ''; }} /></label>
              <input placeholder={recording ? 'Recording… tap stop to send' : files.length ? 'Add a caption' : 'Type a message'} value={text} maxLength={2000} disabled={recording} onChange={e => setText(e.target.value)} aria-label="Message" />
              {recording ? (
                <>
                  <button type="button" className="icon" onClick={() => stopRecording(false)} aria-label="Cancel recording"><X size={20} /></button>
                  <button type="button" className="btn btn-dark" onClick={() => stopRecording(true)} aria-label="Send voice note"><Square size={18} /></button>
                </>
              ) : text.trim() || files.length ? (
                <button className="btn btn-dark" aria-label="Send" disabled={sending}>{sending ? <Spinner size={18} /> : <Send size={18} />}</button>
              ) : (
                <button type="button" className="btn btn-dark" onClick={record} aria-label="Record voice note"><Mic size={18} /></button>
              )}
            </form>
          </>
        )}
        {error && <p className="form-error">{error}</p>}
      </section>
    </div>
  );
}
