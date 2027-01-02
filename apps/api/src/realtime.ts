import type { Server as HttpServer } from 'node:http';
import { Server, Socket } from 'socket.io';
import { z } from 'zod';
import { prisma, origins, userFromToken } from './context.js';
import { room, usePresenceServer, presenceChanged } from './presence.js';

let io: Server | undefined;

export const notify = (userIds: string[], event: string, data: unknown) => io?.to(userIds.map(room)).emit(event, data);
export const disconnectUser = (userId: string) => io?.in(room(userId)).disconnectSockets(true);

const base = z.object({ to: z.string().uuid(), callId: z.string().uuid() });
const description = z.object({ type: z.enum(['offer', 'answer']), sdp: z.string().max(100_000) });
const schemas = {
  'call:start': base.extend({ video: z.boolean(), offer: description }),
  'call:answer': base.extend({ answer: description }),
  'call:ice': base.extend({ candidate: z.object({ candidate: z.string().max(2000), sdpMid: z.string().max(50).nullish(), sdpMLineIndex: z.number().int().nullish(), usernameFragment: z.string().max(100).nullish() }) }),
  'call:end': base.extend({ busy: z.boolean().optional() }),
};

/** Chat delivery and WebRTC signalling. Audio and video go directly between browsers, never through this server. */
export function startRealtime(server: HttpServer) {
  io = new Server(server, {
    path: '/api/socket.io',
    cors: { origin: origins },
    maxHttpBufferSize: 200_000,
    allowRequest: (req, done) => done(null, !req.headers.origin || origins.includes(req.headers.origin)),
  });

  usePresenceServer(io);

  io.use(async (socket, next) => {
    try {
      const user = await userFromToken(String(socket.handshake.auth?.ticket ?? ''), 'socket');
      if (!user) return next(new Error('Please sign in'));
      socket.data.user = user;
      next();
    } catch { next(new Error('Server error')); }
  });

  io.on('connection', (socket: Socket) => {
    const me: { id: string; fullName: string; expiresAt: number } = socket.data.user;
    const calls = new Map<string, string>(); // callId -> other user
    const known = new Set<string>();
    let events = 0;
    let starts = 0;
    const resetEvents = setInterval(() => { events = 0; }, 10_000);
    const resetStarts = setInterval(() => { starts = 0; }, 60_000);
    let expiry = setTimeout(() => socket.disconnect(true), Math.max(0, me.expiresAt - Date.now()));
    socket.join(room(me.id));
    socket.data.visible = true;
    const presence = () => presenceChanged(me.id).catch(e => console.error(e));
    presence();
    socket.on('presence:state', (visible: unknown) => {
      if (socket.data.visible === !!visible || ++events > 300) return;
      socket.data.visible = !!visible;
      presence();
    });

    // Both people's screens refresh their call history.
    const logged = (other: string) => io!.to([room(me.id), room(other)]).emit('call:log', {});
    const startCallLog = async (id: string, to: string, video: boolean, missed: boolean) => {
      const [userAId, userBId] = [me.id, to].sort();
      const chat = await prisma.conversation.update({ where: { userAId_userBId: { userAId, userBId } }, data: { lastMessageAt: new Date() } });
      await prisma.call.create({ data: { id, conversationId: chat.id, callerId: me.id, calleeId: to, video, endedAt: missed ? new Date() : null } });
      logged(to);
    };
    const endCallLog = async (id: string, other: string, busy = false) => {
      const call = await prisma.call.findFirst({ where: { id, endedAt: null, OR: [{ callerId: me.id }, { calleeId: me.id }] } });
      if (!call) return;
      const declined = !call.answeredAt && call.calleeId === me.id && !busy;
      await prisma.call.update({ where: { id }, data: { endedAt: new Date(), declined, seenAt: declined ? new Date() : null } });
      logged(other);
    };

    // The browser sends a new ticket after renewing its session, so an active user stays connected.
    socket.on('session:extend', async (ticket: unknown) => {
      try {
        const user = await userFromToken(String(ticket), 'socket');
        if (user?.id !== me.id) return;
        clearTimeout(expiry);
        expiry = setTimeout(() => socket.disconnect(true), Math.max(0, user.expiresAt - Date.now()));
      } catch (e) { console.error(e); }
    });

    for (const [event, schema] of Object.entries(schemas)) {
      socket.on(event, async (payload: unknown, ack?: (r: { error?: string }) => void) => {
        const reply = (error?: string) => { if (typeof ack === 'function') ack(error ? { error } : {}); };
        try {
          const parsed = schema.safeParse(payload);
          if (!parsed.success || ++events > 300) return reply('Request rejected');
          const { to, ...data } = parsed.data as z.infer<typeof base> & Record<string, unknown>;
          // Signals only travel between people who already have a conversation.
          const [userAId, userBId] = [me.id, to].sort();
          if (to === me.id) return reply('Request rejected');
          if (!known.has(to)) {
            if (!(await prisma.conversation.findUnique({ where: { userAId_userBId: { userAId, userBId } }, select: { id: true } }))) return reply('Start a chat before calling');
            known.add(to);
          }
          if (event === 'call:start') {
            if (++starts > 10) return reply('Too many calls. Wait a minute.');
            const reachable = (await io!.in(room(to)).fetchSockets()).length > 0;
            await startCallLog(data.callId, to, data.video as boolean, !reachable);
            if (!reachable) return reply('They are offline. They will see a missed call.');
            calls.set(data.callId, to);
          } else if (event === 'call:answer') {
            calls.set(data.callId, to);
            await prisma.call.updateMany({ where: { id: data.callId, calleeId: me.id, callerId: to, answeredAt: null, endedAt: null }, data: { answeredAt: new Date() } });
            logged(to);
            socket.to(room(me.id)).emit('call:taken', { callId: data.callId }); // stop ringing my other tabs
          } else if (event === 'call:end') {
            calls.delete(data.callId);
            await endCallLog(data.callId, to, data.busy as boolean | undefined);
            socket.to(room(me.id)).emit('call:taken', { callId: data.callId });
          }
          io!.to(room(to)).emit(event, { ...data, from: { id: me.id, fullName: me.fullName } });
          reply();
        } catch (e) { console.error(e); reply('Server error'); }
      });
    }

    socket.on('disconnect', () => {
      clearInterval(resetEvents); clearInterval(resetStarts); clearTimeout(expiry);
      for (const [callId, other] of calls) {
        io!.to(room(other)).emit('call:end', { callId, from: { id: me.id, fullName: me.fullName } });
        endCallLog(callId, other).catch(e => console.error(e));
      }
      presence();
    });
  });

  return io;
}
