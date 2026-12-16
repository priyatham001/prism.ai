import crypto from 'node:crypto';
import type { Auth as FirebaseAdminAuth, DecodedIdToken } from 'firebase-admin/auth';
import firebaseConfig from '../../firebase-applet-config.json';

export interface VerifiedFirebaseToken {
  uid: string;
  sub?: string;
  email?: string;
  email_verified?: boolean;
  name?: string;
  picture?: string;
  aud?: string;
  iss?: string;
  exp?: number;
  iat?: number;
  [key: string]: unknown;
}

const GOOGLE_SECURETOKEN_CERTS_URL =
  'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';

let adminAuthPromise: Promise<FirebaseAdminAuth | null> | null = null;
let cachedCerts: { certs: Record<string, string>; expiresAt: number } | null = null;

export function isFirebaseAdminConfigured(): boolean {
  return Boolean(
    firebaseConfig &&
      typeof firebaseConfig.projectId === 'string' &&
      firebaseConfig.projectId.trim().length > 0 &&
      firebaseConfig.projectId !== 'remixed-project-id',
  );
}

async function getLazyAdminAuth(): Promise<FirebaseAdminAuth | null> {
  if (!adminAuthPromise) {
    adminAuthPromise = (async () => {
      try {
        const [{ getApp, getApps, initializeApp }, { getAuth }] = await Promise.all([
          import('firebase-admin/app'),
          import('firebase-admin/auth'),
        ]);
        const adminApp = getApps().length
          ? getApp()
          : initializeApp({
              projectId: firebaseConfig.projectId,
            });
        return getAuth(adminApp);
      } catch (err) {
        console.warn('firebase-admin unavailable at runtime, using public cert verifier:', err);
        return null;
      }
    })();
  }
  return adminAuthPromise;
}

function parseCacheMaxAge(cacheControl: string | null): number {
  if (!cacheControl) return 3600;
  const match = /max-age=(\d+)/i.exec(cacheControl);
  if (!match) return 3600;
  const parsed = Number.parseInt(match[1], 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 3600;
}

async function fetchGooglePublicCerts(forceRefresh = false): Promise<Record<string, string>> {
  if (!forceRefresh && cachedCerts && cachedCerts.expiresAt > Date.now()) {
    return cachedCerts.certs;
  }
  const resp = await fetch(GOOGLE_SECURETOKEN_CERTS_URL);
  if (!resp.ok) {
    throw new Error(`Failed to fetch Firebase public certificates (HTTP ${resp.status}).`);
  }
  const certs = (await resp.json()) as Record<string, string>;
  const maxAgeSec = parseCacheMaxAge(resp.headers.get('cache-control'));
  cachedCerts = {
    certs,
    expiresAt: Date.now() + maxAgeSec * 1000,
  };
  return certs;
}

async function verifyFirebaseIdTokenWithPublicCerts(
  idToken: string,
): Promise<VerifiedFirebaseToken> {
  const parts = idToken.split('.');
  if (parts.length !== 3) {
    throw new Error('Malformed Firebase ID token.');
  }
  const [headerB64, payloadB64, sigB64] = parts;
  const header = JSON.parse(Buffer.from(headerB64, 'base64url').toString('utf8')) as {
    alg?: string;
    kid?: string;
  };
  if (header.alg !== 'RS256' || !header.kid) {
    throw new Error('Invalid Firebase ID token header.');
  }

  let certs = await fetchGooglePublicCerts(false);
  let pem = certs[header.kid];
  if (!pem) {
    certs = await fetchGooglePublicCerts(true);
    pem = certs[header.kid];
  }
  if (!pem) {
    throw new Error('Unknown Firebase signing key.');
  }

  const verifier = crypto.createVerify('RSA-SHA256');
  verifier.update(`${headerB64}.${payloadB64}`);
  verifier.end();
  const validSig = verifier.verify(pem, Buffer.from(sigB64, 'base64url'));
  if (!validSig) {
    throw new Error('Invalid Firebase ID token signature.');
  }

  const payload = JSON.parse(
    Buffer.from(payloadB64, 'base64url').toString('utf8'),
  ) as VerifiedFirebaseToken & { auth_time?: number };

  const projectId = firebaseConfig.projectId;
  const nowSec = Math.floor(Date.now() / 1000);
  if (payload.aud !== projectId) {
    throw new Error('Firebase ID token audience mismatch.');
  }
  if (payload.iss !== `https://securetoken.google.com/${projectId}`) {
    throw new Error('Firebase ID token issuer mismatch.');
  }
  if (typeof payload.exp !== 'number' || payload.exp <= nowSec) {
    throw new Error('Firebase ID token has expired.');
  }
  if (typeof payload.iat !== 'number' || payload.iat > nowSec + 300) {
    throw new Error('Firebase ID token issued-at timestamp is invalid.');
  }
  if (typeof payload.auth_time === 'number' && payload.auth_time > nowSec + 300) {
    throw new Error('Firebase ID token auth_time is invalid.');
  }
  if (typeof payload.sub !== 'string' || !payload.sub.trim() || payload.sub.length > 128) {
    throw new Error('Firebase ID token subject is invalid.');
  }

  return {
    ...payload,
    uid: payload.sub,
  };
}

export async function verifyFirebaseIdToken(
  idToken: string,
): Promise<DecodedIdToken | VerifiedFirebaseToken> {
  const adminAuth = await getLazyAdminAuth();
  if (adminAuth) {
    return adminAuth.verifyIdToken(idToken);
  }
  return verifyFirebaseIdTokenWithPublicCerts(idToken);
}
