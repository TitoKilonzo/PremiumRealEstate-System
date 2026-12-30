import 'dotenv/config';
import { Request, Response, NextFunction, RequestHandler } from 'express';
import rateLimit from 'express-rate-limit';
import jwt from 'jsonwebtoken';
import { PrismaClient, Role } from '@prisma/client';
import { z } from 'zod';

// ---------- Configuration ----------
export const isProduction = process.env.NODE_ENV === 'production';
export const port = Number(process.env.PORT || 4000);
if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is not set. Copy apps/api/.env.example to apps/api/.env');
export const secret = process.env.JWT_SECRET ?? '';
if (secret.length < 32) throw new Error('JWT_SECRET must contain at least 32 characters');
if (isProduction && secret.startsWith('replace-with')) throw new Error('Replace the example JWT_SECRET before running in production');
export const origins = (process.env.CLIENT_ORIGIN || 'http://localhost:5173').split(',').map(x => x.trim().replace(/\/$/, ''));
export const sameSite = z.enum(['lax', 'strict', 'none']).parse(process.env.COOKIE_SAMESITE || 'lax');
export const SESSION_COOKIE = 'makazi_session';
export const cookieOptions = { httpOnly: true, secure: isProduction || sameSite === 'none', sameSite, path: '/api' } as const;

export const prisma = new PrismaClient();

export const limiter = (limit: number, windowMinutes: number, extra: { skipSuccessfulRequests?: boolean; keyGenerator?: (req: Request) => string } = {}) =>
  rateLimit({ windowMs: windowMinutes * 60 * 1000, limit, standardHeaders: 'draft-7', legacyHeaders: false, message: { error: 'Too many attempts. Please try again later.' }, ...extra });
// ---------- Helpers ----------
export type AuthRequest = Request & { user?: { id: string; roles: Role[] } };

/** Express 4 does not catch rejected promises, so every async handler goes through this. */
export const handle = (fn: (req: AuthRequest, res: Response, next: NextFunction) => Promise<unknown>): RequestHandler =>
  (req, res, next) => { fn(req as AuthRequest, res, next).catch(next); };

/** Returns the signed-in user for a session token, or null. Used by HTTP requests and sockets. */
export async function userFromToken(token: string, use?: 'socket') {
  let payload: { id: string; v: number; exp: number; use?: string; sx?: number };
  try { payload = jwt.verify(token, secret, { algorithms: ['HS256'] }) as typeof payload; }
  catch { return null; }
  if (payload.use !== use) return null; // a socket ticket is not a session, and the reverse
  // Roles and tokenVersion are read from the database so logout and role changes apply immediately.
  const user = await prisma.user.findUnique({ where: { id: payload.id }, select: { id: true, fullName: true, tokenVersion: true, roles: { select: { role: true } } } });
  if (!user || user.tokenVersion !== payload.v) return null;
  return { id: user.id, fullName: user.fullName, roles: user.roles.map(r => r.role), expiresAt: (payload.sx ?? payload.exp) * 1000 };
}

export const auth = handle(async (req, res, next) => {
  const user = await userFromToken(req.cookies?.[SESSION_COOKIE] ?? '');
  if (!user) return res.status(401).json({ error: 'Please sign in' });
  req.user = user;
  next();
});

export const allow = (...roles: Role[]): RequestHandler => (req: AuthRequest, res, next) => {
  if (!req.user || !roles.some(r => req.user!.roles.includes(r))) return res.status(403).json({ error: 'Your account type cannot do this' });
  next();
};

/**
 * One-minute pass for opening the live socket. The socket connects straight to the API's own domain,
 * where the browser may not send the session cookie.
 */
export function socketTicket(sessionToken: string) {
  const { id, v, exp } = jwt.decode(sessionToken) as { id: string; v: number; exp: number };
  return jwt.sign({ id, v, use: 'socket', sx: exp }, secret, { algorithm: 'HS256', expiresIn: 60 });
}

export function startSession(res: Response, user: { id: string; tokenVersion: number }) {
  const token = jwt.sign({ id: user.id, v: user.tokenVersion }, secret, { algorithm: 'HS256', expiresIn: (process.env.JWT_EXPIRES_IN || '1d') as jwt.SignOptions['expiresIn'] });
  const { exp } = jwt.decode(token) as { exp: number };
  res.cookie(SESSION_COOKIE, token, { ...cookieOptions, expires: new Date(exp * 1000) });
}

export const publicUser = (u: { id: string; fullName: string; email: string; roles: { role: Role }[] }) =>
  ({ id: u.id, fullName: u.fullName, email: u.email, roles: u.roles.map(r => r.role) });

export const pagination = z.object({
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  limit: z.coerce.number().int().min(1).max(24).default(12),
});

