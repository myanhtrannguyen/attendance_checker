import { createHmac, timingSafeEqual } from 'node:crypto';
import { UUID } from './config.js';

export const QR_PERIOD_MS = 60_000;
export const AUTH_MS = 8 * 60 * 60_000;
export const BROWSER_MS = 24 * 60 * 60_000;

export function createTokens(secret) {
  function signature(purpose, value) {
    return createHmac('sha256', secret).update(`${purpose}.${value}`).digest();
  }

  function seal(purpose, payload) {
    const value = Buffer.from(JSON.stringify(payload)).toString('base64url');
    return `${value}.${signature(purpose, value).toString('base64url')}`;
  }

  function read(purpose, token, now = Date.now()) {
    if (typeof token !== 'string' || token.length > 2048) return null;
    const parts = token.split('.');
    if (parts.length !== 2 || !/^[A-Za-z0-9_-]+$/.test(parts[0]) || !/^[A-Za-z0-9_-]{43}$/.test(parts[1])) {
      return null;
    }
    const provided = Buffer.from(parts[1], 'base64url');
    if (!timingSafeEqual(signature(purpose, parts[0]), provided)) return null;
    try {
      const payload = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
      return Number.isSafeInteger(payload?.exp) && now < payload.exp ? payload : null;
    } catch {
      return null;
    }
  }

  return { seal, read };
}

export function qrEpoch(session) {
  return (session.qr_resumed_at ?? session.created_at).getTime();
}

export function currentQr(tokens, session, now = Date.now()) {
  const epoch = qrEpoch(session);
  const elapsed = Math.max(0, now - epoch);
  const starts = epoch + Math.floor(elapsed / QR_PERIOD_MS) * QR_PERIOD_MS;
  const expires = starts + QR_PERIOD_MS;
  const payload = { id: session.id, exp: expires };
  if (session.microsoft_form_url) payload.microsoftForms = true;
  if (session.microsoft_form_url || session.qr_resumed_at) payload.epoch = epoch;
  const code = tokens.seal('qr', payload);
  return { code, epoch, starts, expires };
}

export function cookieNames(secure) {
  const prefix = secure ? '__Host-' : '';
  return {
    browser: `${prefix}attendance-browser`,
    admin: `${prefix}attendance-admin`,
    pending: id => `${prefix}attendance-pending-${id}`,
  };
}

export function isUuid(value) {
  return typeof value === 'string' && UUID.test(value);
}
