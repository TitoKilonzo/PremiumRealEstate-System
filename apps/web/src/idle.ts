import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { Socket } from 'socket.io-client';
import { api } from './api';

const LAST = 'makazi_last_active';
const read = (key: string) => Number(localStorage.getItem(key)) || 0;
export const markActive = () => localStorage.setItem(LAST, String(Date.now()));

/**
 * Signs the user out after a period without activity, warning them one minute before.
 * Activity is shared between tabs through localStorage. Being on a call counts as activity.
 */
export function useIdleLogout(userId: string | undefined, busy: boolean, socket: Socket | null) {
  const [secondsLeft, setSecondsLeft] = useState<number | null>(null);
  const navigate = useNavigate();
  const refreshed = useRef(0);
  const busyRef = useRef(busy);
  busyRef.current = busy;
  const socketRef = useRef(socket);
  socketRef.current = socket;
  const limit = () => (read('makazi_idle') || 15) * 60_000;

  const end = useCallback(async () => {
    setSecondsLeft(null);
    localStorage.removeItem('makazi_user');
    localStorage.removeItem(LAST);
    await api('/auth/end', { method: 'POST' }).catch(() => {});
    navigate('/login', { replace: true, state: { notice: 'You were signed out because you were inactive.' } });
  }, [navigate]);

  const active = useCallback(async () => {
    if (!localStorage.getItem('makazi_user')) return;
    // Returning after the limit (e.g. a sleeping laptop) must not revive the session.
    if (read(LAST) && Date.now() - read(LAST) >= limit()) return end();
    markActive();
    setSecondsLeft(null);
    if (Date.now() - refreshed.current < 60_000) return;
    refreshed.current = Date.now();
    try {
      await api('/auth/refresh', { method: 'POST' });
      const { ticket } = await api<{ ticket: string }>('/socket-ticket');
      socketRef.current?.emit('session:extend', ticket);
    } catch (e) {
      if ((e as Error).message === 'Please sign in') end();
      else refreshed.current = 0; // network problem: try again on the next activity
    }
  }, [end]);

  useEffect(() => {
    if (!userId) return;
    refreshed.current = 0;
    active();
    const events = ['pointerdown', 'pointermove', 'keydown', 'scroll', 'touchstart'];
    events.forEach(e => window.addEventListener(e, active, { passive: true, capture: true }));
    const timer = setInterval(() => {
      if (!localStorage.getItem('makazi_user')) return setSecondsLeft(null);
      if (busyRef.current) return void active();
      const left = limit() - (Date.now() - read(LAST));
      if (left <= 0) end();
      else setSecondsLeft(left <= 60_000 ? Math.ceil(left / 1000) : null);
    }, 1000);
    return () => { events.forEach(e => window.removeEventListener(e, active, { capture: true })); clearInterval(timer); setSecondsLeft(null); };
  }, [userId, active, end]);

  return { secondsLeft, stay: active };
}
