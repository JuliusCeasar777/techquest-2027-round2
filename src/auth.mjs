import crypto from 'node:crypto';

const AUTH_SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');

export function signToken(payload) {
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', AUTH_SECRET).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifyToken(token) {
  if (!token || typeof token !== 'string' || !token.includes('.')) return null;
  const [encoded, sig] = token.split('.');
  const expectedSig = crypto.createHmac('sha256', AUTH_SECRET).update(encoded).digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const data = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    if (data.exp && Date.now() > data.exp) return null;
    return data;
  } catch {
    return null;
  }
}

export function parseCookies(req) {
  const header = req.headers.cookie || '';
  const out = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    out[k] = decodeURIComponent(v);
  }
  return out;
}

export function makeSessionCookie(name, value, maxAgeSec = 60 * 60 * 6) {
  return `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}`;
}

export function clearSessionCookie(name) {
  return `${name}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
}

export function getParticipantAuth(req, db) {
  const cookies = parseCookies(req);
  const raw = cookies.tq27_participant || (req.headers.authorization?.startsWith('Bearer ') ? req.headers.authorization.slice(7) : null);
  const payload = verifyToken(raw);
  if (!payload || payload.role !== 'participant') return null;

  const participant = db.prepare('SELECT * FROM participants WHERE id = ?').get(payload.id);
  if (!participant) return null;
  if (participant.session_token && participant.session_token !== payload.nonce) {
    return { conflict: true, participant };
  }
  return { participant };
}

export function getAdminAuth(req, db) {
  const cookies = parseCookies(req);
  const raw = cookies.tq27_admin || (req.headers['x-admin-token'] ? String(req.headers['x-admin-token']) : null);
  const payload = verifyToken(raw);
  if (!payload || payload.role !== 'admin') return null;
  const admin = db.prepare('SELECT id, username, display_name FROM admins WHERE id = ?').get(payload.id);
  return admin || null;
}
