import { FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { ArrowLeft, Mic, Paperclip, Phone, Send, Square, Video, X } from 'lucide-react';
import { api } from '../api';
import { useRealtime } from '../realtime';
import { label } from './shared';
import AttachmentView from '../Attachment';
import Spinner from '../Spinner';
import { MAX_FILE_BYTES, Message, fileSize, preview, sendFile } from '../files';
import { loadSettings } from '../sounds';

type Person = { id: string; fullName: string; roles: string[] };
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
  const [files, setFiles] = useState<File[]>([]);
  const [sending, setSending] = useState(false);
  const [recording, setRecording] = useState(false);
  const recorder = useRef<MediaRecorder | null>(null);
  const openId = useRef(open?.id);
  openId.current = open?.id;
  const end = useRef<HTMLDivElement>(null);

  const fail = (e: Error) => setError(e.message);
  const refresh = useCallback(() => api(`/conversations?limit=24&page=${page}`).then(d => setConversations(d.items)).catch(fail), [page]);
  const markRead = useCallback((id: string) => api(`/conversations/${id}/read`, { method: 'POST' }).then(() => { refresh(); onRead(); }).catch(fail), [refresh, onRead]);

  useEffect(() => { refresh(); }, [refresh]);

  useEffect(() => {
    if (!open) return;
    setMessages([]); setError(''); setFiles([]); stopRecording(false);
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
            <span><b>{c.other.fullName}</b><small>{preview(c.last)}</small></span>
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
            <div className={'bubbles wall-' + loadSettings(me).wallpaper}>
              {more && <button className="btn btn-outline" onClick={older}>Load older messages</button>}
              {messages.map(m => <div key={m.id} className={m.senderId === me ? 'bubble mine' : 'bubble'}>{m.attachment && <AttachmentView file={m.attachment} />}{m.body}<small>{time(m.createdAt)}</small></div>)}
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
