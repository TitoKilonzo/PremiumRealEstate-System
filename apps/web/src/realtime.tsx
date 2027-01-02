import { createContext, ReactNode, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { io, Socket } from 'socket.io-client';
import { Mic, MicOff, Paperclip, Phone, PhoneOff, Video, VideoOff } from 'lucide-react';
import { API, SOCKET_URL, api, storedUser } from './api';
import { useIdleLogout } from './idle';
import AttachmentView from './Attachment';
import { Message, sendFile } from './files';
import { play, playRingback, unlockSound } from './sounds';

type Peer = { id: string; fullName: string };
type Call = { id: string; peer: Peer; video: boolean; stage: 'incoming' | 'outgoing' | 'connecting' | 'live'; offer?: RTCSessionDescriptionInit };
type Value = { socket: Socket | null; startCall: (peer: Peer, video: boolean) => void };

const Context = createContext<Value>({ socket: null, startCall: () => {} });
export const useRealtime = () => useContext(Context);

/** Keeps one socket open while signed in, so messages arrive and calls ring on every page. */
export function Realtime({ children }: { children: ReactNode }) {
  useLocation(); // re-check who is signed in after navigation
  const userId = storedUser()?.id;
  const [socket, setSocket] = useState<Socket | null>(null);
  const [call, setCall] = useState<Call | null>(null);
  const [notice, setNotice] = useState('');
  const [muted, setMuted] = useState(false);
  const [cameraOff, setCameraOff] = useState(false);
  const [local, setLocal] = useState<MediaStream | null>(null);
  const [remote, setRemote] = useState<MediaStream | null>(null);
  const callRef = useRef<Call | null>(null);
  const pc = useRef<RTCPeerConnection | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const pending = useRef<RTCIceCandidateInit[]>([]);

  const [shared, setShared] = useState<Message[]>([]);
  const idle = useIdleLogout(userId, !!call && call.stage !== 'incoming', socket);

  const update = (next: Call | null) => { callRef.current = next; setCall(next); };
  const finish = useCallback((message = '') => {
    pc.current?.close(); pc.current = null;
    stream.current?.getTracks().forEach(t => t.stop()); stream.current = null;
    pending.current = [];
    setLocal(null); setRemote(null); setMuted(false); setCameraOff(false); setShared([]);
    update(null);
    setNotice(message);
  }, []);

  useEffect(() => {
    if (!userId || !API) return;
    const s = io(SOCKET_URL, {
      path: '/api/socket.io',
      // A fresh ticket for every connection and reconnection.
      auth: done => { api<{ ticket: string }>('/socket-ticket').then(done).catch(() => done({})); },
    });
    let retry: ReturnType<typeof setTimeout>;
    // A refused connection is not retried automatically (e.g. the server was still waking up).
    s.on('connect_error', () => { if (!s.active && storedUser()) retry = setTimeout(() => s.connect(), 5000); });
    const isCurrent = (callId: string) => callRef.current?.id === callId;
    // "Online" follows whether the app is on screen, not just open in a background tab.
    const visibility = () => s.emit('presence:state', document.visibilityState === 'visible');
    document.addEventListener('visibilitychange', visibility);
    s.on('connect', visibility);
    s.on('call:start', ({ callId, from, video, offer }) => {
      if (callRef.current) { s.emit('call:end', { to: from.id, callId, busy: true }); return; }
      setNotice('');
      update({ id: callId, peer: from, video, offer, stage: 'incoming' });
    });
    s.on('call:answer', async ({ callId, answer }) => {
      if (!isCurrent(callId) || !pc.current) return;
      await pc.current.setRemoteDescription(answer);
      for (const c of pending.current.splice(0)) await pc.current.addIceCandidate(c).catch(() => {});
    });
    s.on('call:ice', async ({ callId, candidate }) => {
      if (!isCurrent(callId)) return;
      if (pc.current?.remoteDescription) await pc.current.addIceCandidate(candidate).catch(() => {});
      else pending.current.push(candidate);
    });
    s.on('call:end', ({ callId }) => { if (isCurrent(callId)) finish('Call ended'); });
    s.on('call:taken', ({ callId }) => { if (isCurrent(callId) && callRef.current?.stage === 'incoming') finish(); });
    s.on('message:new', (m: Message) => { if (m.senderId !== userId) play(userId, 'message'); });
    setSocket(s);
    return () => { clearTimeout(retry); document.removeEventListener('visibilitychange', visibility); s.disconnect(); setSocket(null); finish(); };
  }, [userId, finish]);

  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(''), 5000);
    return () => clearTimeout(t);
  }, [notice]);

  useEffect(() => {
    window.addEventListener('pointerdown', unlockSound);
    window.addEventListener('keydown', unlockSound);
    return () => { window.removeEventListener('pointerdown', unlockSound); window.removeEventListener('keydown', unlockSound); };
  }, []);

  // Ringtone for the person being called, ringback for the caller, and give up after 45 seconds.
  useEffect(() => {
    if (!userId || !call || (call.stage !== 'incoming' && call.stage !== 'outgoing')) return;
    const incoming = call.stage === 'incoming';
    const stop = incoming ? play(userId, 'call', true) : playRingback();
    const vibrate = incoming ? setInterval(() => navigator.vibrate?.([400, 200, 400]), 2000) : undefined;
    const timeout = setTimeout(() => {
      if (incoming) return finish('Missed call from ' + call.peer.fullName);
      hangUp();
      setNotice('No answer');
    }, incoming ? 50_000 : 45_000);
    return () => { stop(); clearInterval(vibrate); navigator.vibrate?.(0); clearTimeout(timeout); };
  }, [call?.id, call?.stage, userId]);

  // Files can be shared during a call; show the ones that arrive while it is open.
  useEffect(() => {
    if (!socket || !call) return;
    const peer = call.peer.id;
    let conversationId = '';
    api('/conversations', { method: 'POST', body: { userId: peer } }).then(d => { conversationId = d.conversation.id; }).catch(() => {});
    const receive = (m: Message) => { if (m.attachment && m.conversationId === conversationId) setShared(list => [...list, m]); };
    const removed = ({ id }: { id: string }) => setShared(list => list.filter(m => m.id !== id));
    socket.on('message:new', receive);
    socket.on('message:deleted', removed);
    return () => { socket.off('message:new', receive); socket.off('message:deleted', removed); };
  }, [socket, call?.id]);

  async function share(files: File[]) {
    if (!files.length || !callRef.current) return;
    try {
      const d = await api('/conversations', { method: 'POST', body: { userId: callRef.current.peer.id } });
      for (const file of files) await sendFile(d.conversation.id, file);
    } catch (e) { setNotice(e instanceof Error ? e.message : 'Could not send the file'); }
  }

  async function connect(current: Call) {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('Calls need HTTPS and a browser with microphone support.');
    const media = await navigator.mediaDevices.getUserMedia({ audio: true, video: current.video })
      .catch(() => { throw new Error('Allow microphone' + (current.video ? ' and camera' : '') + ' access to make calls.'); });
    if (callRef.current?.id !== current.id) { media.getTracks().forEach(t => t.stop()); return null; }
    stream.current = media; setLocal(media);
    const { iceServers } = await api<{ iceServers: RTCIceServer[] }>('/calls/ice');
    if (callRef.current?.id !== current.id) return null;
    const connection = new RTCPeerConnection({ iceServers });
    pc.current = connection;
    media.getTracks().forEach(t => connection.addTrack(t, media));
    connection.onicecandidate = e => { if (e.candidate) socket?.emit('call:ice', { to: current.peer.id, callId: current.id, candidate: e.candidate.toJSON() }); };
    connection.ontrack = e => setRemote(e.streams[0]);
    connection.onconnectionstatechange = () => {
      if (connection.connectionState === 'connected' && callRef.current) update({ ...callRef.current, stage: 'live' });
      if (connection.connectionState === 'failed') { socket?.emit('call:end', { to: current.peer.id, callId: current.id }); finish('Could not connect. This network may need a TURN server.'); }
    };
    return connection;
  }

  async function startCall(peer: Peer, video: boolean) {
    if (!socket?.connected) { setNotice('Still connecting. Try again in a moment.'); return; }
    if (callRef.current) return;
    const current: Call = { id: crypto.randomUUID(), peer, video, stage: 'outgoing' };
    setNotice(''); update(current);
    try {
      const connection = await connect(current);
      if (!connection) return;
      await connection.setLocalDescription(await connection.createOffer());
      socket.emit('call:start', { to: peer.id, callId: current.id, video, offer: connection.localDescription }, (r: { error?: string }) => { if (r.error && callRef.current?.id === current.id) finish(r.error); });
    } catch (e) { finish(e instanceof Error ? e.message : 'Call failed'); }
  }

  async function accept() {
    const current = callRef.current;
    if (!current?.offer) return;
    update({ ...current, stage: 'connecting' });
    try {
      const connection = await connect(current);
      if (!connection) return;
      await connection.setRemoteDescription(current.offer);
      for (const c of pending.current.splice(0)) await connection.addIceCandidate(c).catch(() => {});
      await connection.setLocalDescription(await connection.createAnswer());
      socket?.emit('call:answer', { to: current.peer.id, callId: current.id, answer: connection.localDescription });
    } catch (e) { hangUp(); setNotice(e instanceof Error ? e.message : 'Call failed'); }
  }

  function hangUp() {
    const current = callRef.current;
    if (current) socket?.emit('call:end', { to: current.peer.id, callId: current.id });
    finish();
  }

  const toggle = (kind: 'audio' | 'video', off: boolean) => stream.current?.getTracks().filter(t => t.kind === kind).forEach(t => { t.enabled = !off; });
  const attach = (media: MediaStream | null) => (el: HTMLVideoElement | null) => { if (el && el.srcObject !== media) el.srcObject = media; };

  return (
    <Context.Provider value={{ socket, startCall }}>
      {children}
      {idle.secondsLeft !== null && (
        <div className="idle-overlay" role="alertdialog" aria-label="Inactivity warning">
          <div>
            <h2>Are you still there?</h2>
            <p>You will be signed out in <strong>{idle.secondsLeft}</strong> seconds.</p>
            <button className="btn btn-dark" onClick={idle.stay} autoFocus>Stay signed in</button>
          </div>
        </div>
      )}
      {notice && <div className="toast" role="status">{notice}</div>}
      {call && (
        <div className="call-overlay" role="dialog" aria-label={`Call with ${call.peer.fullName}`}>
          <div className="call-box">
            <h2>{call.peer.fullName}</h2>
            <p>{{ incoming: `Incoming ${call.video ? 'video' : 'voice'} call`, outgoing: 'Calling…', connecting: 'Connecting…', live: 'On call' }[call.stage]}</p>
            <div className={call.video ? 'call-media' : 'call-media audio'}>
              <video className="remote" autoPlay playsInline ref={attach(remote)} />
              {call.video && <video className="local" autoPlay playsInline muted ref={attach(local)} />}
            </div>
            {shared.length > 0 && <div className="call-files">{shared.map(m => <div key={m.id}><small>{m.senderId === userId ? 'You' : call.peer.fullName} shared</small><AttachmentView file={m.attachment!} /></div>)}</div>}
            <div className="call-actions">
              {call.stage === 'incoming' ? (
                <>
                  <button className="round accept" onClick={accept} aria-label="Accept call"><Phone /></button>
                  <button className="round decline" onClick={hangUp} aria-label="Decline call"><PhoneOff /></button>
                </>
              ) : (
                <>
                  <button className="round" onClick={() => { toggle('audio', !muted); setMuted(!muted); }} aria-label={muted ? 'Unmute' : 'Mute'}>{muted ? <MicOff /> : <Mic />}</button>
                  {call.video && <button className="round" onClick={() => { toggle('video', !cameraOff); setCameraOff(!cameraOff); }} aria-label={cameraOff ? 'Turn camera on' : 'Turn camera off'}>{cameraOff ? <VideoOff /> : <Video />}</button>}
                  <label className="round" title="Share a file"><Paperclip /><input type="file" multiple hidden aria-label="Share a file" onChange={e => { share(Array.from(e.target.files ?? [])); e.target.value = ''; }} /></label>
                  <button className="round decline" onClick={hangUp} aria-label="Hang up"><PhoneOff /></button>
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </Context.Provider>
  );
}
