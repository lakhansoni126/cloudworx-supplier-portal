import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { ObjectId } from 'mongodb';
import { config } from './config';
import { ApiError } from './errors';
import type { AuthUser, Role, UserDoc } from './types';

declare module 'express-serve-static-core' {
  interface Request { user?: AuthUser }
}

export const signToken = (u: UserDoc) =>
  jwt.sign({ sub: u._id.toHexString(), role: u.role, name: u.name, ...(u.supplierId ? { supplierId: u.supplierId.toHexString() } : {}) }, config.jwtSecret, {
    algorithm: 'HS256', expiresIn: config.jwtTtl as jwt.SignOptions['expiresIn'],
  });

export function verifyToken(token: string): AuthUser | null {
  try {
    const p = jwt.verify(token, config.jwtSecret, { algorithms: ['HS256'] });
    if (typeof p === 'string' || typeof p.sub !== 'string' || !['buyer', 'manager', 'supplier'].includes(p.role)) return null;
    return { id: p.sub, role: p.role as Role, name: String(p.name ?? ''), ...(p.supplierId ? { supplierId: String(p.supplierId) } : {}) };
  } catch {
    return null;
  }
}

export function authenticate(req: Request, _res: Response, next: NextFunction) {
  const m = /^Bearer (.+)$/.exec(req.headers.authorization ?? '');
  const user = m ? verifyToken(m[1]) : null;
  if (!user) return next(new ApiError(401, 'UNAUTHENTICATED', 'Missing or invalid token'));
  req.user = user;
  next();
}

export const requireRole = (...roles: Role[]) => (req: Request, _res: Response, next: NextFunction) =>
  req.user && roles.includes(req.user.role) ? next() : next(new ApiError(403, 'FORBIDDEN', 'Your role may not use this route'));

export const INTERNAL: Role[] = ['buyer', 'manager'];
export const isSupplier = (req: Request) => req.user?.role === 'supplier';
export const me = (req: Request): AuthUser => {
  if (!req.user) throw new ApiError(401, 'UNAUTHENTICATED', 'Not signed in');
  return req.user;
};
/** supplierId only ever comes from the token. */
export const mySupplierId = (req: Request): ObjectId => {
  const s = me(req).supplierId;
  if (!s) throw new ApiError(403, 'FORBIDDEN', 'Supplier account required');
  return new ObjectId(s);
};
/** The scoped-query helper: spread into every supplier-reachable filter. Empty for internal users. */
export const scoped = (req: Request): { supplierId?: ObjectId } => (isSupplier(req) ? { supplierId: mySupplierId(req) } : {});
