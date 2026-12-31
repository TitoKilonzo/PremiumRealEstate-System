import { createContext, ReactNode, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { io, Socket } from 'socket.io-client';
import { Mic, MicOff, Phone, PhoneOff, Video, VideoOff } from 'lucide-react';
import { API, SOCKET_URL, api, storedUser } from './api';
import { useIdleLogout } from './idle';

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

  const idle = useIdleLogout(userId, !!call && call.stage !== 'incoming', socket);

  const update = (next: Call | null) => { callRef.current = next; setCall(next); };
  const finish = useCallback((message = '') => {
    pc.current?.close(); pc.current = null;
    stream.current?.getTracks().forEach(t => t.stop()); stream.current = null;
    pending.current = [];
    setLocal(null); setRemote(null); setMuted(false); setCameraOff(false);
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
    s.on('call:start', ({ callId, from, video, offer }) => {
      if (callRef.current) { s.emit('call:end', { to: from.id, callId }); return; } // busy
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
    setSocket(s);
    return () => { clearTimeout(retry); s.disconnect(); setSocket(null); finish(); };
  }, [userId, finish]);

  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(''), 5000);
    return () => clearTimeout(t);
  }, [notice]);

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
