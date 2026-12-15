import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const FIREBASE_CERTS_URL =
  'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';

interface FirebaseAppletConfig {
  projectId?: string;
}

export interface VerifiedFirebaseUser {
  uid: string;
  email: string;
  emailVerified: boolean;
  name: string;
  avatarUrl: string | null;
}

let cachedProjectId: string | null | undefined;
let cachedCerts: Record<string, string> | null = null;
let cachedCertsExpiresAt = 0;

function readFirebaseProjectId(): string | null {
  if (cachedProjectId !== undefined) return cachedProjectId;

  const envId = (process.env['FIREBASE_PROJECT_ID'] || '').trim();
  if (envId) {
    cachedProjectId = envId;
    return cachedProjectId;
  }

  const candidatePaths = [
    path.resolve(process.cwd(), 'firebase-applet-config.json'),
    path.resolve(process.cwd(), '..', 'firebase-applet-config.json'),
  ];

  for (const filePath of candidatePaths) {
    try {
      if (fs.existsSync(filePath)) {
        const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as FirebaseAppletConfig;
        if (typeof parsed.projectId === 'string' && parsed.projectId.trim()) {
          cachedProjectId = parsed.projectId.trim();
          return cachedProjectId;
        }
      }
    } catch {
      // Ignore unreadable file and continue checking fallbacks
    }
  }

  cachedProjectId = null;
  return null;
}

export function isFirebaseAuthConfigured(): boolean {
  return Boolean(readFirebaseProjectId());
}

async function fetchFirebasePublicCerts(forceRefresh = false): Promise<Record<string, string>> {
  const now = Date.now();
  if (!forceRefresh && cachedCerts && now < cachedCertsExpiresAt) {
    return cachedCerts;
  }

  const resp = await fetch(FIREBASE_CERTS_URL, {
    headers: { Accept: 'application/json' },
  });
  if (!resp.ok) {
    throw new Error(`Unable to fetch Firebase public keys (HTTP ${resp.status}).`);
  }

  const certs = (await resp.json()) as Record<string, string>;
  const cacheControl = resp.headers.get('cache-control') || '';
  const maxAgeMatch = /max-age=(\d+)/i.exec(cacheControl);
  const ttlSec = maxAgeMatch ? Math.max(60, Math.min(86400, Number(maxAgeMatch[1]))) : 3600;

  cachedCerts = certs;
  cachedCertsExpiresAt = now + ttlSec * 1000;
  return certs;
}

function decodeBase64UrlJson<T>(segment: string): T {
  const padded = segment.replace(/-/g, '+').replace(/_/g, '/');
  const buf = Buffer.from(padded, 'base64');
  return JSON.parse(buf.toString('utf8')) as T;
}

function decodeBase64UrlBuffer(segment: string): Buffer {
  const padded = segment.replace(/-/g, '+').replace(/_/g, '/');
  return Buffer.from(padded, 'base64');
}

/**
 * Cryptographically verifies a Firebase Auth ID token (RS256 JWT) using Google's
 * official Secure Token X.509 public certificates without requiring firebase-admin.
 */
export async function verifyFirebaseIdToken(idToken: string): Promise<VerifiedFirebaseUser> {
  const projectId = readFirebaseProjectId();
  if (!projectId) {
    throw new Error('Firebase project configuration is missing on the server.');
  }

  const trimmed = idToken.trim();
  const parts = trimmed.split('.');
  if (parts.length !== 3) {
    throw new Error('Invalid Firebase ID token format.');
  }

  const [headerSeg, payloadSeg, sigSeg] = parts;
  let header: { alg?: string; kid?: string; typ?: string };
  let payload: Record<string, unknown>;
  try {
    header = decodeBase64UrlJson(headerSeg);
    payload = decodeBase64UrlJson(payloadSeg);
  } catch {
    throw new Error('Malformed Firebase ID token encoding.');
  }

  if (header.alg !== 'RS256' || typeof header.kid !== 'string' || !header.kid.trim()) {
    throw new Error('Unsupported Firebase ID token algorithm or missing key ID.');
  }

  let certs = await fetchFirebasePublicCerts(false);
  let pem = certs[header.kid];
  if (!pem) {
    certs = await fetchFirebasePublicCerts(true);
    pem = certs[header.kid];
  }
  if (!pem) {
    throw new Error('Firebase signing key not recognized.');
  }

  const verifier = crypto.createVerify('RSA-SHA256');
  verifier.update(`${headerSeg}.${payloadSeg}`);
  verifier.end();
  const signature = decodeBase64UrlBuffer(sigSeg);
  const validSignature = verifier.verify(pem, signature);
  if (!validSignature) {
    throw new Error('Invalid Firebase ID token signature.');
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const expectedIssuer = `https://securetoken.google.com/${projectId}`;

  const aud = payload['aud'];
  const iss = payload['iss'];
  const sub = payload['sub'];
  const exp = payload['exp'];
  const iat = payload['iat'];
  const authTime = payload['auth_time'];
  const email = payload['email'];
  const emailVerified = payload['email_verified'];

  if (aud !== projectId) {
    throw new Error('Firebase ID token audience mismatch.');
  }
  if (iss !== expectedIssuer) {
    throw new Error('Firebase ID token issuer mismatch.');
  }
  if (typeof sub !== 'string' || sub.length < 1 || sub.length > 128) {
    throw new Error('Firebase ID token subject is invalid.');
  }
  if (typeof exp !== 'number' || exp <= nowSec) {
    throw new Error('Firebase ID token has expired.');
  }
  if (typeof iat !== 'number' || iat > nowSec + 300) {
    throw new Error('Firebase ID token issued-at time is invalid.');
  }
  if (typeof authTime === 'number' && authTime > nowSec + 300) {
    throw new Error('Firebase ID token auth time is invalid.');
  }
  if (typeof email !== 'string' || !email.includes('@')) {
    throw new Error('Firebase account did not provide a valid email address.');
  }
  if (emailVerified !== true) {
    throw new Error('Please use a verified Google account to sign in.');
  }

  const rawName = typeof payload['name'] === 'string' ? payload['name'].trim() : '';
  const name = rawName.slice(0, 80) || email.split('@')[0] || 'Prism User';
  const avatarUrl =
    typeof payload['picture'] === 'string' && payload['picture'].startsWith('https://')
      ? payload['picture']
      : null;

  return {
    uid: sub,
    email,
    emailVerified: true,
    name,
    avatarUrl,
  };
}
