import type { NextFunction, Request, Response } from 'express';
import { verifyFirebaseIdToken, type VerifiedFirebaseToken } from '../lib/firebase-admin.ts';

export interface AuthRequest extends Request {
  user?: VerifiedFirebaseToken;
}

export async function verifyFirebaseBearerToken(
  token: string,
): Promise<VerifiedFirebaseToken | null> {
  const trimmed = token.trim();
  if (!trimmed || trimmed.split('.').length !== 3) {
    return null;
  }
  try {
    return (await verifyFirebaseIdToken(trimmed)) as VerifiedFirebaseToken;
  } catch {
    return null;
  }
}

export const requireFirebaseAuth = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Unauthorized: Missing token' });
    return;
  }

  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) {
    res.status(401).json({ error: 'Unauthorized: Empty token' });
    return;
  }

  try {
    req.user = (await verifyFirebaseIdToken(token)) as VerifiedFirebaseToken;
    next();
    return;
  } catch (error) {
    console.error('Error verifying Firebase ID token:', error);
    res.status(401).json({ error: 'Unauthorized: Invalid token' });
    return;
  }
};
