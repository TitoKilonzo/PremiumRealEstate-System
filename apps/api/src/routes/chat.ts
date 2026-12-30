import { Router } from 'express';
import { z } from 'zod';
import { prisma, handle, auth, limiter, pagination } from '../context.js';
import { notify } from '../realtime.js';

export const chat = Router();

const person = { select: { id: true, fullName: true, roles: { select: { role: true } } } };
const toPerson = (u: { id: string; fullName: string; roles: { role: string }[] }) => ({ id: u.id, fullName: u.fullName, roles: u.roles.map(r => r.role) });
const mine = (me: string) => ({ OR: [{ userAId: me }, { userBId: me }] });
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
  const [rows, unread] = await Promise.all([
    prisma.conversation.findMany({
      where: mine(me), orderBy: { lastMessageAt: 'desc' }, skip: (page - 1) * limit, take: limit,
      include: { userA: person, userB: person, messages: { orderBy: { createdAt: 'desc' }, take: 1 } },
    }),
    prisma.message.groupBy({ by: ['conversationId'], where: { readAt: null, senderId: { not: me }, conversation: mine(me) }, _count: { _all: true } }),
  ]);
  const counts = new Map(unread.map(u => [u.conversationId, u._count._all]));
  res.json({ items: rows.map(c => ({ id: c.id, other: toPerson(c.userAId === me ? c.userB : c.userA), last: c.messages[0] ?? null, unread: counts.get(c.id) ?? 0 })) });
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
  res.json({ conversation: { id: conversation.id, other: toPerson(other), last: null, unread: 0 } });
}));

chat.get('/conversations/:id/messages', auth, handle(async (req, res) => {
  const { before } = z.object({ before: z.string().datetime().optional() }).parse(req.query);
  if (!(await findMine(req.params.id, req.user!.id))) return res.status(404).json({ error: 'Conversation not found' });
  const rows = await prisma.message.findMany({
    where: { conversationId: req.params.id, ...(before ? { createdAt: { lt: new Date(before) } } : {}) },
    orderBy: { createdAt: 'desc' }, take: 31,
  });
  res.json({ items: rows.slice(0, 30).reverse(), more: rows.length > 30 });
}));

chat.post('/conversations/:id/messages', auth, limiter(300, 15), handle(async (req, res) => {
  const { body } = z.object({ body: z.string().trim().min(1).max(2000) }).parse(req.body);
  const me = req.user!.id;
  const conversation = await findMine(req.params.id, me);
  if (!conversation) return res.status(404).json({ error: 'Conversation not found' });
  const [message] = await prisma.$transaction([
    prisma.message.create({ data: { conversationId: conversation.id, senderId: me, body } }),
    prisma.conversation.update({ where: { id: conversation.id }, data: { lastMessageAt: new Date() } }),
  ]);
  notify([conversation.userAId, conversation.userBId], 'message:new', message);
  res.status(201).json({ message });
}));

chat.post('/conversations/:id/read', auth, handle(async (req, res) => {
  const me = req.user!.id;
  if (!(await findMine(req.params.id, me))) return res.status(404).json({ error: 'Conversation not found' });
  await prisma.message.updateMany({ where: { conversationId: req.params.id, senderId: { not: me }, readAt: null }, data: { readAt: new Date() } });
  res.status(204).end();
}));

// STUN is enough on most home networks. Mobile and office networks often need a TURN relay as well.
chat.get('/calls/ice', auth, (_req, res) => {
  const iceServers: { urls: string | string[]; username?: string; credential?: string }[] = [{ urls: 'stun:stun.l.google.com:19302' }];
  const { TURN_URL, TURN_USERNAME, TURN_CREDENTIAL } = process.env;
  if (TURN_URL) iceServers.push({ urls: TURN_URL.split(','), username: TURN_USERNAME, credential: TURN_CREDENTIAL });
  res.json({ iceServers });
});
