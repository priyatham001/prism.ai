/**
 * In-memory session token fallback for environments where third-party cookies
 * are blocked (e.g. strict iframe previews). Never persisted to localStorage.
 * Primary authentication remains the server-set HttpOnly session cookie.
 */

let inMemorySessionToken: string | null = null;

export function setInMemorySessionToken(token: string | null): void {
  inMemorySessionToken = token && token.trim() ? token.trim() : null;
}

export function getInMemorySessionToken(): string | null {
  return inMemorySessionToken;
}

export function clearInMemorySessionToken(): void {
  inMemorySessionToken = null;
}
