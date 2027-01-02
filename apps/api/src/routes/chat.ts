import express, { Router } from 'express';
import { z } from 'zod';
import { prisma, handle, auth, limiter, pagination } from '../context.js';
import { notify } from '../realtime.js';
import { safeType, showsInline, cleanName } from '../files.js';
import { visibleTo, unreadMessages, missedCalls } from '../visibility.js';
import { presenceOf, announce } from '../presence.js';

export const chat = Router();

const MAX_FILE_BYTES = 4 * 1024 * 1024;
const MAX_BYTES_PER_USER = 100 * 1024 * 1024;
/** What the browser receives: attachment details but never the file bytes, and never who hid a message. */
const messageFields = { id: true, conversationId: true, senderId: true, body: true, createdAt: true, deletedAt: true, attachment: { select: { id: true, name: true, mimeType: true, size: true } } };
const callFields = { id: true, conversationId: true, callerId: true, calleeId: true, video: true, startedAt: true, answeredAt: true, endedAt: true, declined: true };

const person = { select: { id: true, fullName: true, lastSeenAt: true, showLastSeen: true, roles: { select: { role: true } } } };
const toPerson = (u: { id: string; fullName: string; roles: { role: string }[] }) => ({ id: u.id, fullName: u.fullName, roles: u.roles.map(r => r.role) });
const mine = (me: string) => ({ OR: [{ userAId: me }, { userBId: me }] });
const shows = async (me: string) => (await prisma.user.findUniqueOrThrow({ where: { id: me }, select: { showLastSeen: true } })).showLastSeen;
const findMine = (id: string, me: string) => prisma.conversation.findFirst({ where: { id, ...mine(me) } });

// Directory of people to talk to. Emails and phone numbers are deliberately left out.
chat.get('/users', auth, handle(async (req, res) => {
  const { page, limit, q } = pagination.extend({ q: z.string().trim().max(100).default('') }).parse(req.query);
  const users = await prisma.user.findMany({
    where: { id: { not: req.user!.id }, fullName: { contains: q, mode: 'insensitive' } },
    orderBy: { fullName: 'asc' }, skip: (page - 1) * limit, take: limit, ...person,
  });
  res.json({ items: users.map(toPerson) });
}));

chat.get('/conversations', auth, handle(async (req, res) => {
  const { page, limit } = pagination.parse(req.query);
  const me = req.user!.id;
  const [rows, unread, missed, viewerShows] = await Promise.all([
    prisma.conversation.findMany({
      where: mine(me), orderBy: { lastMessageAt: 'desc' }, skip: (page - 1) * limit, take: limit,
      include: {
        userA: person, userB: person,
        messages: { where: visibleTo(me), orderBy: { createdAt: 'desc' }, take: 1, select: messageFields },
        calls: { where: visibleTo(me), orderBy: { startedAt: 'desc' }, take: 1, select: callFields },
      },
    }),
    prisma.message.groupBy({ by: ['conversationId'], where: unreadMessages(me), _count: { _all: true } }),
    prisma.call.groupBy({ by: ['conversationId'], where: missedCalls(me), _count: { _all: true } }),
    shows(me),
  ]);
  const counts = new Map(unread.map(u => [u.conversationId, u._count._all]));
  for (const m of missed) counts.set(m.conversationId, (counts.get(m.conversationId) ?? 0) + m._count._all);
  res.json({
    items: rows.map(c => {
      const other = c.userAId === me ? c.userB : c.userA;
      return { id: c.id, other: { ...toPerson(other), ...presenceOf(other, viewerShows) }, last: c.messages[0] ?? null, lastCall: c.calls[0] ?? null, unread: counts.get(c.id) ?? 0 };
    }),
  });
}));

// Open (or create) a conversation with a person, or with the owner of a published property.
chat.post('/conversations', auth, limiter(60, 60), handle(async (req, res) => {
  const body = z.object({ userId: z.string().uuid().optional(), propertyId: z.string().uuid().optional() }).parse(req.body);
  const me = req.user!.id;
  let otherId = body.userId;
  if (body.propertyId) otherId = (await prisma.property.findFirst({ where: { id: body.propertyId, status: 'PUBLISHED' }, select: { ownerId: true } }))?.ownerId;
  if (!otherId) return res.status(404).json({ error: 'Person not found' });
  if (otherId === me) return res.status(400).json({ error: 'This is your own listing' });
  const other = await prisma.user.findUnique({ where: { id: otherId }, ...person });
  if (!other) return res.status(404).json({ error: 'Person not found' });
  const [userAId, userBId] = [me, otherId].sort();
  const conversation = await prisma.conversation.upsert({ where: { userAId_userBId: { userAId, userBId } }, create: { userAId, userBId }, update: {} });
  res.json({ conversation: { id: conversation.id, other: { ...toPerson(other), ...presenceOf(other, await shows(me)) }, last: null, unread: 0 } });
}));

chat.get('/conversations/:id/messages', auth, handle(async (req, res) => {
  const { before } = z.object({ before: z.string().datetime().optional() }).parse(req.query);
  const me = req.user!.id;
  const conversation = await findMine(req.params.id, me);
  if (!conversation) return res.status(404).json({ error: 'Conversation not found' });
  const older = before ? { lt: new Date(before) } : undefined;
  const rows = await prisma.message.findMany({
    where: { conversationId: conversation.id, createdAt: older, ...visibleTo(me) },
    orderBy: { createdAt: 'desc' }, take: 31, select: messageFields,
  });
  const items = rows.slice(0, 30).reverse();
  const more = rows.length > 30;
  // Calls from the same stretch of time, so they sit between the messages.
  const calls = await prisma.call.findMany({
    where: { conversationId: conversation.id, startedAt: { lt: older?.lt, gte: more ? items[0].createdAt : undefined }, ...visibleTo(me) },
    orderBy: { startedAt: 'desc' }, take: 100, select: callFields,
  });
  const other = await prisma.user.findUniqueOrThrow({ where: { id: conversation.userAId === me ? conversation.userBId : conversation.userAId }, ...person });
  res.json({ items, calls: calls.reverse(), more, presence: presenceOf(other, await shows(me)) });
}));

chat.post('/conversations/:id/messages', auth, limiter(300, 15), handle(async (req, res) => {
  const { body } = z.object({ body: z.string().trim().min(1).max(2000) }).parse(req.body);
  const me = req.user!.id;
  const conversation = await findMine(req.params.id, me);
  if (!conversation) return res.status(404).json({ error: 'Conversation not found' });
  const [message] = await prisma.$transaction([
    prisma.message.create({ data: { conversationId: conversation.id, senderId: me, body }, select: messageFields }),
    prisma.conversation.update({ where: { id: conversation.id }, data: { lastMessageAt: new Date() } }),
  ]);
  notify([conversation.userAId, conversation.userBId], 'message:new', message);
  res.status(201).json({ message });
}));

chat.post('/conversations/:id/read', auth, handle(async (req, res) => {
  const me = req.user!.id;
  if (!(await findMine(req.params.id, me))) return res.status(404).json({ error: 'Conversation not found' });
  await prisma.$transaction([
    prisma.message.updateMany({ where: { conversationId: req.params.id, senderId: { not: me }, readAt: null }, data: { readAt: new Date() } }),
    prisma.call.updateMany({ where: { conversationId: req.params.id, calleeId: me, seenAt: null }, data: { seenAt: new Date() } }),
  ]);
  res.status(204).end();
}));

// The file is the raw request body; its name and caption travel in headers.
chat.post('/conversations/:id/attachments', auth, limiter(60, 15), express.raw({ type: 'application/octet-stream', limit: MAX_FILE_BYTES }), handle(async (req, res) => {
  const me = req.user!.id;
  const conversation = await findMine(req.params.id, me);
  if (!conversation) return res.status(404).json({ error: 'Conversation not found' });
  const data: unknown = req.body;
  if (!Buffer.isBuffer(data) || !data.length) return res.status(400).json({ error: 'Choose a file to send' });
  const header = (name: string) => { try { return decodeURIComponent(req.get(name) ?? ''); } catch { return ''; } };
  const used = await prisma.attachment.aggregate({ _sum: { size: true }, where: { message: { senderId: me } } });
  if ((used._sum.size ?? 0) + data.length > MAX_BYTES_PER_USER) return res.status(413).json({ error: 'You have reached your file storage limit' });
  const [message] = await prisma.$transaction([
    prisma.message.create({
      data: {
        conversationId: conversation.id, senderId: me, body: header('x-caption').trim().slice(0, 500),
        attachment: { create: { name: cleanName(header('x-file-name')), mimeType: safeType(data, header('x-file-type')), size: data.length, data: new Uint8Array(data) } },
      },
      select: messageFields,
    }),
    prisma.conversation.update({ where: { id: conversation.id }, data: { lastMessageAt: new Date() } }),
  ]);
  notify([conversation.userAId, conversation.userBId], 'message:new', message);
  res.status(201).json({ message });
}));

// Only the two people in the conversation can open a file.
chat.get('/attachments/:id', auth, handle(async (req, res) => {
  const file = await prisma.attachment.findFirst({ where: { id: req.params.id, message: { conversation: mine(req.user!.id) } } });
  if (!file) return res.status(404).json({ error: 'File not found' });
  const data = Buffer.from(file.data);
  res.set({
    'Content-Type': file.mimeType === 'application/pdf' ? 'application/octet-stream' : file.mimeType,
    'Content-Disposition': `${showsInline(file.mimeType) ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(file.name)}`,
    // Checked with the server every time, so a deleted file stops opening at once.
    'Cache-Control': 'private, no-cache',
    ETag: `"${file.id}"`,
    'Cross-Origin-Resource-Policy': 'same-site',
    'Accept-Ranges': 'bytes',
  });
  if (req.fresh) return res.status(304).end();
  // Safari will not play audio or video without range support.
  const range = req.range(data.length);
  if (Array.isArray(range) && range.type === 'bytes') {
    const { start, end } = range[0];
    return res.status(206).set('Content-Range', `bytes ${start}-${end}/${data.length}`).end(data.subarray(start, end + 1));
  }
  res.end(data);
}));

// "For me" hides it from your side only. "For everyone" is for the sender and removes the text and the file.
chat.delete('/messages/:id', auth, limiter(300, 15), handle(async (req, res) => {
  const scope = z.enum(['me', 'everyone']).parse(req.query.for);
  const me = req.user!.id;
  const message = await prisma.message.findFirst({ where: { id: req.params.id, conversation: mine(me), ...visibleTo(me) }, include: { conversation: true } });
  if (!message) return res.status(404).json({ error: 'Message not found' });
  const { conversationId } = message;
  if (scope === 'me') {
    await prisma.message.update({ where: { id: message.id }, data: { hiddenFor: { push: me } } });
    notify([me], 'message:deleted', { id: message.id, conversationId, everyone: false });
  } else {
    if (message.senderId !== me) return res.status(403).json({ error: 'You can only delete your own messages for everyone' });
    await prisma.$transaction([
      prisma.attachment.deleteMany({ where: { messageId: message.id } }),
      prisma.message.update({ where: { id: message.id }, data: { body: '', deletedAt: new Date() } }),
    ]);
    notify([message.conversation.userAId, message.conversation.userBId], 'message:deleted', { id: message.id, conversationId, everyone: true });
  }
  res.status(204).end();
}));

chat.get('/calls', auth, handle(async (req, res) => {
  const { page, limit, filter } = pagination.extend({ filter: z.enum(['all', 'missed']).default('all') }).parse(req.query);
  const me = req.user!.id;
  const where = filter === 'missed'
    ? { calleeId: me, answeredAt: null, declined: false, endedAt: { not: null }, ...visibleTo(me) }
    : { OR: [{ callerId: me }, { calleeId: me }], ...visibleTo(me) };
  const [rows, total] = await prisma.$transaction([
    prisma.call.findMany({ where, orderBy: { startedAt: 'desc' }, skip: (page - 1) * limit, take: limit, select: { ...callFields, caller: person, callee: person } }),
    prisma.call.count({ where }),
  ]);
  res.json({ items: rows.map(({ caller, callee, ...call }) => ({ ...call, other: toPerson(call.callerId === me ? callee : caller) })), pages: Math.ceil(total / limit) });
}));

chat.post('/calls/seen', auth, handle(async (req, res) => {
  await prisma.call.updateMany({ where: { calleeId: req.user!.id, seenAt: null }, data: { seenAt: new Date() } });
  res.status(204).end();
}));

// Removes a call from your own history only.
chat.delete('/calls/:id', auth, handle(async (req, res) => {
  const me = req.user!.id;
  const { count } = await prisma.call.updateMany({ where: { id: req.params.id, OR: [{ callerId: me }, { calleeId: me }], ...visibleTo(me) }, data: { hiddenFor: { push: me } } });
  if (!count) return res.status(404).json({ error: 'Call not found' });
  res.status(204).end();
}));

chat.get('/privacy', auth, handle(async (req, res) => {
  res.json({ showLastSeen: await shows(req.user!.id) });
}));

chat.patch('/privacy', auth, handle(async (req, res) => {
  const data = z.object({ showLastSeen: z.boolean() }).parse(req.body);
  await prisma.user.update({ where: { id: req.user!.id }, data });
  await announce(req.user!.id);
  res.json(data);
}));

// STUN is enough on most home networks. Mobile and office networks often need a TURN relay as well.
chat.get('/calls/ice', auth, (_req, res) => {
  const iceServers: { urls: string | string[]; username?: string; credential?: string }[] = [{ urls: 'stun:stun.l.google.com:19302' }];
  const { TURN_URL, TURN_USERNAME, TURN_CREDENTIAL } = process.env;
  if (TURN_URL) iceServers.push({ urls: TURN_URL.split(','), username: TURN_USERNAME, credential: TURN_CREDENTIAL });
  res.json({ iceServers });
});
