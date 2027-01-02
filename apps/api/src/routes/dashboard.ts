import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { InquiryStatus, PropertyStatus, Role } from '@prisma/client';
import { z } from 'zod';
import { prisma, handle, auth, allow, limiter, pagination, publicUser, startSession } from '../context.js';
import { disconnectUser } from '../realtime.js';
import { unreadMessages, missedCalls } from '../visibility.js';

export const dashboard = Router();

const card = { id: true, title: true, slug: true, status: true, price: true, county: true, town: true, propertyType: true, listingType: true, createdAt: true, images: { orderBy: { position: 'asc' as const }, take: 1, select: { imageUrl: true } } };
const paged = <T>(items: T[], total: number, page: number, limit: number) => ({ items, total, page, limit, pages: Math.max(1, Math.ceil(total / limit)) });

dashboard.get('/dashboard/summary', auth, handle(async (req, res) => {
  const me = req.user!.id;
  const [listings, published, saved, sent, received, unread, reviews, missed] = await prisma.$transaction([
    prisma.property.count({ where: { ownerId: me } }),
    prisma.property.count({ where: { ownerId: me, status: PropertyStatus.PUBLISHED } }),
    prisma.favorite.count({ where: { userId: me } }),
    prisma.inquiry.count({ where: { senderId: me } }),
    prisma.inquiry.count({ where: { property: { ownerId: me }, status: InquiryStatus.NEW } }),
    prisma.message.count({ where: unreadMessages(me) }),
    prisma.property.count({ where: { status: PropertyStatus.UNDER_REVIEW } }),
    prisma.call.count({ where: missedCalls(me) }),
  ]);
  res.json({ listings, published, saved, sent, received, unread: unread + missed, missed, reviews: req.user!.roles.includes(Role.ADMIN) ? reviews : 0 });
}));

dashboard.get('/my/favorites', auth, handle(async (req, res) => {
  const { page, limit } = pagination.parse(req.query);
  const where = { userId: req.user!.id };
  const [items, total] = await prisma.$transaction([
    prisma.favorite.findMany({ where, skip: (page - 1) * limit, take: limit, orderBy: { createdAt: 'desc' }, select: { id: true, property: { select: card } } }),
    prisma.favorite.count({ where }),
  ]);
  res.json(paged(items, total, page, limit));
}));

dashboard.get('/my/inquiries', auth, handle(async (req, res) => {
  const { page, limit, box, status } = pagination.extend({ box: z.enum(['sent', 'received']).default('sent'), status: z.nativeEnum(InquiryStatus).optional() }).parse(req.query);
  const me = req.user!.id;
  const where = { ...(box === 'sent' ? { senderId: me } : { property: { ownerId: me } }), status };
  const [items, total] = await prisma.$transaction([
    prisma.inquiry.findMany({ where, skip: (page - 1) * limit, take: limit, orderBy: { createdAt: 'desc' }, select: { id: true, message: true, status: true, createdAt: true, sender: { select: { id: true, fullName: true } }, property: { select: { id: true, title: true } } } }),
    prisma.inquiry.count({ where }),
  ]);
  res.json(paged(items, total, page, limit));
}));

// Only the owner of the property can move an inquiry along.
dashboard.patch('/inquiries/:id/status', auth, handle(async (req, res) => {
  const { status } = z.object({ status: z.nativeEnum(InquiryStatus) }).parse(req.body);
  const { count } = await prisma.inquiry.updateMany({ where: { id: req.params.id, property: { ownerId: req.user!.id } }, data: { status } });
  if (!count) return res.status(404).json({ error: 'Inquiry not found' });
  res.json({ status });
}));

dashboard.patch('/me', auth, handle(async (req, res) => {
  const data = z.object({ fullName: z.string().trim().min(2).max(100), phone: z.string().trim().max(25) }).parse(req.body);
  const user = await prisma.user.update({ where: { id: req.user!.id }, data, include: { roles: true } });
  res.json({ user: { ...publicUser(user), phone: user.phone } });
}));

dashboard.post('/me/password', auth, limiter(10, 60), handle(async (req, res) => {
  const { current, password } = z.object({
    current: z.string().min(1).max(200),
    password: z.string().min(10, 'Use at least 10 characters').refine(p => Buffer.byteLength(p) <= 72, 'Password is too long'),
  }).parse(req.body);
  const user = await prisma.user.findUniqueOrThrow({ where: { id: req.user!.id } });
  if (!(await bcrypt.compare(current, user.passwordHash))) return res.status(400).json({ error: 'Current password is wrong' });
  const updated = await prisma.user.update({ where: { id: user.id }, data: { passwordHash: await bcrypt.hash(password, 12), tokenVersion: { increment: 1 } } });
  disconnectUser(user.id);
  startSession(res, updated); // other devices are signed out, this one stays in
  res.status(204).end();
}));

dashboard.get('/admin/properties', auth, allow(Role.ADMIN), handle(async (req, res) => {
  const { page, limit, status } = pagination.extend({ status: z.nativeEnum(PropertyStatus).default(PropertyStatus.UNDER_REVIEW) }).parse(req.query);
  const [items, total] = await prisma.$transaction([
    prisma.property.findMany({ where: { status }, skip: (page - 1) * limit, take: limit, orderBy: { createdAt: 'asc' }, select: { ...card, description: true, owner: { select: { fullName: true } } } }),
    prisma.property.count({ where: { status } }),
  ]);
  res.json(paged(items, total, page, limit));
}));
