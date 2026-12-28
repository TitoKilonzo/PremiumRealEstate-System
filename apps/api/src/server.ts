import 'dotenv/config';
import express, { Request, Response, NextFunction, RequestHandler } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import rateLimit from 'express-rate-limit';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { Prisma, PrismaClient, Role, PropertyStatus, PropertyType, ListingType } from '@prisma/client';
import { z } from 'zod';

// ---------- Configuration ----------
const isProduction = process.env.NODE_ENV === 'production';
const port = Number(process.env.PORT || 4000);
if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set. Copy apps/api/.env.example to apps/api/.env');
const secret = process.env.JWT_SECRET ?? '';
if (secret.length < 32) throw new Error('JWT_SECRET must contain at least 32 characters');
if (isProduction && secret.startsWith('replace-with')) throw new Error('Replace the example JWT_SECRET before running in production');
const origins = (process.env.CLIENT_ORIGIN || 'http://localhost:5173').split(',').map(x => x.trim().replace(/\/$/, ''));
const sameSite = z.enum(['lax', 'strict', 'none']).parse(process.env.COOKIE_SAMESITE || 'lax');
const SESSION_COOKIE = 'makazi_session';
const cookieOptions = { httpOnly: true, secure: isProduction || sameSite === 'none', sameSite, path: '/api' } as const;

const app = express();
const prisma = new PrismaClient();
app.set('trust proxy', Number(process.env.TRUST_PROXY || 0));

// ---------- Middleware ----------
app.use(helmet());
app.use(cors({ origin: origins, credentials: true }));
const limiter = (limit: number, windowMinutes: number, extra: { skipSuccessfulRequests?: boolean } = {}) =>
  rateLimit({ windowMs: windowMinutes * 60 * 1000, limit, standardHeaders: 'draft-7', legacyHeaders: false, message: { error: 'Too many attempts. Please try again later.' }, ...extra });
app.use('/api', limiter(300, 15));
app.use(express.json({ limit: '100kb' }));
app.use(cookieParser());

// CSRF protection: browsers will not send a custom header cross-origin without a CORS preflight,
// and the preflight only succeeds for the origins listed in CLIENT_ORIGIN.
app.use('/api', (req, res, next) => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const origin = req.get('origin');
  if (req.get('x-requested-with') !== 'makazi' || (origin && !origins.includes(origin))) return res.status(403).json({ error: 'Request blocked' });
  next();
});

// ---------- Helpers ----------
type AuthRequest = Request & { user?: { id: string; roles: Role[] } };

/** Express 4 does not catch rejected promises, so every async handler goes through this. */
const handle = (fn: (req: AuthRequest, res: Response, next: NextFunction) => Promise<unknown>): RequestHandler =>
  (req, res, next) => { fn(req as AuthRequest, res, next).catch(next); };

// Roles and tokenVersion are read from the database so logout and role changes apply immediately.
const auth = handle(async (req, res, next) => {
  const expired = () => res.status(401).json({ error: 'Please sign in' });
  let payload: { id: string; v: number };
  try { payload = jwt.verify(req.cookies?.[SESSION_COOKIE] ?? '', secret, { algorithms: ['HS256'] }) as typeof payload; }
  catch { return expired(); }
  const user = await prisma.user.findUnique({ where: { id: payload.id }, select: { id: true, tokenVersion: true, roles: { select: { role: true } } } });
  if (!user || user.tokenVersion !== payload.v) return expired();
  req.user = { id: user.id, roles: user.roles.map(r => r.role) };
  next();
});

const allow = (...roles: Role[]): RequestHandler => (req: AuthRequest, res, next) => {
  if (!req.user || !roles.some(r => req.user!.roles.includes(r))) return res.status(403).json({ error: 'Your account type cannot do this' });
  next();
};

function startSession(res: Response, user: { id: string; tokenVersion: number }) {
  const token = jwt.sign({ id: user.id, v: user.tokenVersion }, secret, { algorithm: 'HS256', expiresIn: (process.env.JWT_EXPIRES_IN || '1d') as jwt.SignOptions['expiresIn'] });
  const { exp } = jwt.decode(token) as { exp: number };
  res.cookie(SESSION_COOKIE, token, { ...cookieOptions, expires: new Date(exp * 1000) });
}

const publicUser = (u: { id: string; fullName: string; email: string; roles: { role: Role }[] }) =>
  ({ id: u.id, fullName: u.fullName, email: u.email, roles: u.roles.map(r => r.role) });

const pagination = z.object({
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  limit: z.coerce.number().int().min(1).max(24).default(12),
});

// ---------- Health ----------
app.get('/api/health', handle(async (_req, res) => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    res.json({ status: 'ok', service: 'makazi-api', database: 'connected' });
  } catch (e) {
    console.error(e);
    res.status(503).json({ status: 'error', service: 'makazi-api', database: 'unreachable' });
  }
}));

// ---------- Auth ----------
const email = z.string().trim().toLowerCase().email().max(254);
const registerSchema = z.object({
  fullName: z.string().trim().min(2).max(100),
  email,
  // bcrypt ignores everything after 72 bytes
  password: z.string().min(10, 'Use at least 10 characters').refine(p => Buffer.byteLength(p) <= 72, 'Password is too long'),
  phone: z.string().trim().max(25).optional(),
  role: z.enum(['BUYER', 'TENANT', 'SELLER', 'LANDLORD', 'AGENT']).default('BUYER'),
});

app.post('/api/auth/register', limiter(10, 60), handle(async (req, res) => {
  const { password, role, ...data } = registerSchema.parse(req.body);
  if (await prisma.user.findUnique({ where: { email: data.email }, select: { id: true } }))
    return res.status(409).json({ error: 'An account with this email already exists' });
  const user = await prisma.user.create({
    data: { ...data, passwordHash: await bcrypt.hash(password, 12), roles: { create: [{ role }] } },
    include: { roles: true },
  });
  startSession(res, user);
  res.status(201).json({ user: publicUser(user) });
}));

// Compared against when the email is unknown, so response time does not reveal which emails exist.
const dummyHash = bcrypt.hashSync('not-a-real-password', 12);

app.post('/api/auth/login', limiter(10, 15, { skipSuccessfulRequests: true }), handle(async (req, res) => {
  const data = z.object({ email, password: z.string().min(1).max(200) }).parse(req.body);
  const user = await prisma.user.findUnique({ where: { email: data.email }, include: { roles: true } });
  const valid = await bcrypt.compare(data.password, user?.passwordHash ?? dummyHash);
  if (!user || !valid) return res.status(401).json({ error: 'Invalid email or password' });
  startSession(res, user);
  res.json({ user: publicUser(user) });
}));

// Signs the user out everywhere by invalidating every token issued so far.
app.post('/api/auth/logout', auth, handle(async (req, res) => {
  await prisma.user.update({ where: { id: req.user!.id }, data: { tokenVersion: { increment: 1 } } });
  res.clearCookie(SESSION_COOKIE, cookieOptions);
  res.status(204).end();
}));

app.get('/api/me', auth, handle(async (req, res) => {
  const user = await prisma.user.findUniqueOrThrow({ where: { id: req.user!.id }, include: { roles: true } });
  res.json({ user: { ...publicUser(user), phone: user.phone } });
}));

// ---------- Properties ----------
const listQuery = pagination.extend({
  q: z.string().max(100).optional(),
  county: z.string().max(80).optional(),
  type: z.string().max(20).optional(),
  listing: z.string().max(20).optional(),
  minPrice: z.coerce.number().nonnegative().optional(),
  maxPrice: z.coerce.number().nonnegative().optional(),
});

app.get('/api/properties', handle(async (req, res) => {
  const { page, limit, q, county, type, listing, minPrice, maxPrice } = listQuery.parse(req.query);
  const where: Prisma.PropertyWhereInput = { status: PropertyStatus.PUBLISHED };
  if (q) where.OR = (['title', 'town', 'county'] as const).map(field => ({ [field]: { contains: q, mode: 'insensitive' } }));
  if (county) where.county = { equals: county, mode: 'insensitive' };
  const propertyType = type?.toUpperCase() as PropertyType;
  if (Object.values(PropertyType).includes(propertyType)) where.propertyType = propertyType;
  const listingType = listing?.toUpperCase() as ListingType;
  if (Object.values(ListingType).includes(listingType)) where.listingType = listingType;
  if (minPrice !== undefined || maxPrice !== undefined) where.price = { gte: minPrice, lte: maxPrice };
  const [items, total] = await prisma.$transaction([
    prisma.property.findMany({
      where, skip: (page - 1) * limit, take: limit, orderBy: { createdAt: 'desc' },
      select: { id: true, title: true, slug: true, description: true, propertyType: true, listingType: true, price: true, bedrooms: true, bathrooms: true, areaSqm: true, county: true, town: true, images: { orderBy: { position: 'asc' }, take: 1 }, owner: { select: { fullName: true } } },
    }),
    prisma.property.count({ where }),
  ]);
  res.json({ items, total, page, limit, pages: Math.ceil(total / limit) });
}));

app.get('/api/properties/:slug', handle(async (req, res) => {
  const item = await prisma.property.findUnique({
    where: { slug: req.params.slug },
    // No owner id or phone number here: this endpoint is public and easy to scrape.
    include: { images: { orderBy: { position: 'asc' } }, amenities: { include: { amenity: true } }, owner: { select: { fullName: true } } },
  });
  if (!item || item.status !== PropertyStatus.PUBLISHED) return res.status(404).json({ error: 'Property not found' });
  const { ownerId: _ownerId, ...publicItem } = item;
  res.json({ item: publicItem });
}));

const imageUrl = z.string().url().max(2000).refine(u => u.startsWith('https://'), 'Image links must start with https://');
const propertyFields = z.object({
  title: z.string().trim().min(8).max(140),
  description: z.string().trim().min(30).max(8000),
  propertyType: z.nativeEnum(PropertyType),
  listingType: z.nativeEnum(ListingType),
  price: z.number().positive().max(999_999_999_999),
  bedrooms: z.number().int().min(0).max(30).optional(),
  bathrooms: z.number().int().min(0).max(30).optional(),
  areaSqm: z.number().positive().max(99_999_999).optional(),
  county: z.string().trim().min(2).max(80),
  town: z.string().trim().min(2).max(100),
  address: z.string().trim().max(200).optional(),
  images: z.array(imageUrl).max(15),
});
const toImages = (urls: string[]) => urls.map((url, position) => ({ imageUrl: url, position }));

app.post('/api/properties', auth, allow(Role.SELLER, Role.LANDLORD, Role.AGENT, Role.ADMIN), handle(async (req, res) => {
  const { images, ...data } = propertyFields.extend({ images: propertyFields.shape.images.default([]) }).parse(req.body);
  const slug = data.title.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') + '-' + Math.random().toString(36).slice(2, 7);
  const item = await prisma.property.create({
    data: { ...data, ownerId: req.user!.id, slug, status: PropertyStatus.UNDER_REVIEW, images: { create: toImages(images) } },
    include: { images: true },
  });
  res.status(201).json({ item });
}));

app.patch('/api/properties/:id', auth, handle(async (req, res) => {
  const item = await prisma.property.findUnique({ where: { id: req.params.id } });
  if (!item) return res.status(404).json({ error: 'Property not found' });
  const isAdmin = req.user!.roles.includes(Role.ADMIN);
  if (item.ownerId !== req.user!.id && !isAdmin) return res.status(403).json({ error: 'Not your listing' });
  const { images, ...fields } = propertyFields.partial().parse(req.body);
  const updated = await prisma.property.update({
    where: { id: item.id },
    data: {
      ...fields,
      // An owner's edit goes back to moderation so approved listings cannot be swapped for something else.
      ...(isAdmin ? {} : { status: PropertyStatus.UNDER_REVIEW }),
      ...(images ? { images: { deleteMany: {}, create: toImages(images) } } : {}),
    },
  });
  res.json({ item: updated });
}));

app.patch('/api/admin/properties/:id/review', auth, allow(Role.ADMIN), handle(async (req, res) => {
  const { status } = z.object({ status: z.enum(['PUBLISHED', 'REJECTED']) }).parse(req.body);
  const [item] = await prisma.$transaction([
    prisma.property.update({ where: { id: req.params.id }, data: { status } }),
    prisma.auditLog.create({ data: { userId: req.user!.id, action: 'PROPERTY_REVIEW_' + status, entity: 'Property', entityId: req.params.id } }),
  ]);
  res.json({ item });
}));

app.get('/api/my/properties', auth, handle(async (req, res) => {
  const { page, limit } = pagination.parse(req.query);
  const where = { ownerId: req.user!.id };
  const [items, total] = await prisma.$transaction([
    prisma.property.findMany({ where, skip: (page - 1) * limit, take: limit, orderBy: { createdAt: 'desc' }, select: { id: true, title: true, slug: true, status: true, price: true, county: true, town: true, createdAt: true } }),
    prisma.property.count({ where }),
  ]);
  res.json({ items, total, page, limit, pages: Math.ceil(total / limit) });
}));

// ---------- Favorites and inquiries ----------
const isPublished = (id: string) => prisma.property.findFirst({ where: { id, status: PropertyStatus.PUBLISHED }, select: { id: true } });

app.post('/api/favorites/:propertyId', auth, handle(async (req, res) => {
  const { propertyId } = req.params;
  if (!(await isPublished(propertyId))) return res.status(404).json({ error: 'Property not found' });
  const userId = req.user!.id;
  const favorite = await prisma.favorite.upsert({ where: { userId_propertyId: { userId, propertyId } }, create: { userId, propertyId }, update: {} });
  res.status(201).json({ favorite });
}));

app.delete('/api/favorites/:propertyId', auth, handle(async (req, res) => {
  await prisma.favorite.deleteMany({ where: { userId: req.user!.id, propertyId: req.params.propertyId } });
  res.status(204).end();
}));

app.post('/api/inquiries', auth, limiter(20, 60), handle(async (req, res) => {
  const data = z.object({ propertyId: z.string().uuid(), message: z.string().trim().min(10).max(2000) }).parse(req.body);
  if (!(await isPublished(data.propertyId))) return res.status(404).json({ error: 'Property not found' });
  const item = await prisma.inquiry.create({ data: { ...data, senderId: req.user!.id } });
  res.status(201).json({ item });
}));

// ---------- Errors ----------
app.use('/api', (_req, res) => res.status(404).json({ error: 'Not found' }));

app.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof z.ZodError) return res.status(400).json({ error: err.issues.map(i => `${i.path.join('.') || 'input'}: ${i.message}`).join('; ') });
  if (err?.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON' });
  if (err?.type === 'entity.too.large') return res.status(413).json({ error: 'Request is too large' });
  if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') return res.status(409).json({ error: 'That record already exists' });
  if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2025') return res.status(404).json({ error: 'Not found' });
  // Details go to the server log only; database errors can expose table and host names.
  console.error(err);
  res.status(500).json({ error: 'An unexpected error occurred' });
});

const server = app.listen(port, () => console.log(`Makazi API listening on ${port}`));
for (const signal of ['SIGINT', 'SIGTERM'] as const)
  process.on(signal, () => server.close(() => { prisma.$disconnect().finally(() => process.exit(0)); }));
