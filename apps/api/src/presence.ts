import type { Server } from 'socket.io';
import { prisma } from './context.js';

let io: Server | undefined;
const online = new Set<string>();
export const room = (userId: string) => `user:${userId}`;
export const usePresenceServer = (server: Server) => { io = server; };

/** Online means at least one of their tabs is connected and on screen. */
function isOnline(userId: string) {
  const ids = io?.sockets.adapter.rooms.get(room(userId));
  return !!ids && [...ids].some(id => io!.sockets.sockets.get(id)?.data.visible);
}

export type Presence = { online: boolean; lastSeenAt: Date | null };
type Subject = { id: string; lastSeenAt: Date | null; showLastSeen: boolean };

/** As on WhatsApp: hiding your own last seen also hides everyone else's from you. */
export const presenceOf = (user: Subject, viewerShows: boolean): Presence =>
  viewerShows && user.showLastSeen ? { online: isOnline(user.id), lastSeenAt: user.lastSeenAt } : { online: false, lastSeenAt: null };

/** Tells the people this user has a chat with. Nobody else hears about it. */
export async function announce(userId: string) {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { id: true, lastSeenAt: true, showLastSeen: true } });
  if (!user) return;
  const chats = await prisma.conversation.findMany({
    where: { OR: [{ userAId: userId }, { userBId: userId }] },
    select: { userA: { select: { id: true, showLastSeen: true } }, userB: { select: { id: true, showLastSeen: true } } },
  });
  for (const chat of chats) {
    const other = chat.userA.id === userId ? chat.userB : chat.userA;
    io?.to(room(other.id)).emit('presence', { userId, ...presenceOf(user, other.showLastSeen) });
  }
}

/** Call after a tab connects, disconnects, or is hidden or shown. */
export async function presenceChanged(userId: string) {
  const now = isOnline(userId);
  if (now === online.has(userId)) return;
  if (now) online.add(userId); else online.delete(userId);
  await prisma.user.update({ where: { id: userId }, data: { lastSeenAt: new Date() } });
  await announce(userId);
}
