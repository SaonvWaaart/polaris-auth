import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  createPrivateKey,
  createSign,
  generateKeyPairSync,
  randomBytes,
  timingSafeEqual
} from 'node:crypto';
import { readFile, writeFile, chmod } from 'node:fs/promises';
import { qrSvg } from './qr-svg.mjs';

export const IDENTITY_ISSUER = new URL(process.env.PUBLIC_ORIGIN || 'http://localhost:8787').origin;
const POLARIS_AUTH_CLIENT_ID = 'standalone-quota';
const DEFAULT_DAILY_LIMIT = 500;
const DEFAULT_MAX_APPS = 5;
const JWK_FILE = process.env.OIDC_JWK_FILE || './data/oidc-jwk.json';
const ALLOWED_SCOPES = new Set(['openid', 'profile', 'email', 'offline_access']);
const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

const nowSec = () => Math.floor(Date.now() / 1000);
const sha256Hex = (v) => createHash('sha256').update(String(v)).digest('hex');
const sha256B64Url = (v) => createHash('sha256').update(String(v)).digest('base64url');
const randToken = (bytes = 32) => randomBytes(bytes).toString('base64url');
const randHex = (bytes = 16) => randomBytes(bytes).toString('hex');

function safeEq(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

function hmacHex(secret, msg) {
  return createHmac('sha256', String(secret)).update(String(msg)).digest('hex');
}

function deriveAesKey(secret, purpose = 'polaris-2fa-v1') {
  return createHmac('sha256', String(secret)).update(purpose).digest();
}

function encryptText(secret, plaintext) {
  const key = deriveAesKey(secret);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('base64url')}.${tag.toString('base64url')}.${enc.toString('base64url')}`;
}

function decryptText(secret, payload) {
  const parts = String(payload || '').split('.');
  if (parts.length !== 3) throw new Error('Invalid encrypted payload');
  const [ivB, tagB, encB] = parts.map((p) => Buffer.from(p, 'base64url'));
  const key = deriveAesKey(secret);
  const decipher = createDecipheriv('aes-256-gcm', key, ivB);
  decipher.setAuthTag(tagB);
  return Buffer.concat([decipher.update(encB), decipher.final()]).toString('utf8');
}

// --- RFC 4648 Base32 & RFC 6238 TOTP ---
function base32Encode(buf) {
  let bits = 0, value = 0, out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

function base32Decode(str) {
  const clean = String(str || '').toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0, value = 0;
  const out = [];
  for (const ch of clean) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx === -1) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

function totpAt(secretBase32, counter) {
  const key = base32Decode(secretBase32);
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter));
  const digest = createHmac('sha1', key).update(buf).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  const code = ((digest[offset] & 0x7f) << 24) |
    ((digest[offset + 1] & 0xff) << 16) |
    ((digest[offset + 2] & 0xff) << 8) |
    (digest[offset + 3] & 0xff);
  return String(code % 1000000).padStart(6, '0');
}

function verifyTotp(secretBase32, inputCode, window = 1) {
  const code = String(inputCode || '').replace(/\s+/g, '');
  if (!/^\d{6}$/.test(code)) return false;
  const step = Math.floor(Date.now() / 30000);
  for (let delta = -window; delta <= window; delta++) {
    if (safeEq(totpAt(secretBase32, step + delta), code)) return true;
  }
  return false;
}

function generateBackupCodes(count = 8) {
  const codes = [];
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  for (let i = 0; i < count; i++) {
    const bytes = randomBytes(8);
    let raw = '';
    for (let j = 0; j < 8; j++) raw += alphabet[bytes[j] % alphabet.length];
    codes.push(raw.slice(0, 4) + '-' + raw.slice(4));
  }
  return codes;
}

// --- ES256 Signing Keypair (persisted JWK) ---
let cachedKeypair = null;
async function getSigningKeypair() {
  if (cachedKeypair) return cachedKeypair;
  try {
    const raw = JSON.parse(await readFile(JWK_FILE, 'utf8'));
    if (raw?.privateJwk && raw?.publicJwk && raw?.kid) {
      const privateKey = createPrivateKey({ key: raw.privateJwk, format: 'jwk' });
      cachedKeypair = { kid: raw.kid, privateKey, publicJwk: { ...raw.publicJwk, kid: raw.kid, use: 'sig', alg: 'ES256' } };
      return cachedKeypair;
    }
  } catch {}
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const privateJwk = privateKey.export({ format: 'jwk' });
  const publicJwk = publicKey.export({ format: 'jwk' });
  const kid = 'polaris-' + sha256Hex(publicJwk.x + '.' + publicJwk.y).slice(0, 16);
  const payload = { kid, privateJwk, publicJwk, created_at: nowSec() };
  await writeFile(JWK_FILE, JSON.stringify(payload, null, 2), { mode: 0o600 });
  await chmod(JWK_FILE, 0o600).catch(() => {});
  cachedKeypair = { kid, privateKey, publicJwk: { ...publicJwk, kid, use: 'sig', alg: 'ES256' } };
  return cachedKeypair;
}

async function signJwt(claims) {
  const { kid, privateKey } = await getSigningKeypair();
  const header = Buffer.from(JSON.stringify({ alg: 'ES256', typ: 'JWT', kid })).toString('base64url');
  const payload = Buffer.from(JSON.stringify(claims)).toString('base64url');
  const signingInput = `${header}.${payload}`;
  const signer = createSign('SHA256');
  signer.update(signingInput);
  signer.end();
  const sig = signer.sign({ key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url');
  return `${signingInput}.${sig}`;
}

// --- Schema initialization ---
let schemaPromise = null;
async function ensureSchema(env, run) {
  if (!schemaPromise) {
    schemaPromise = (async () => {
      await run(env, `CREATE TABLE IF NOT EXISTS polaris_user_2fa (
        user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        secret_enc TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 0,
        backup_hashes TEXT NOT NULL DEFAULT '[]',
        created_at INTEGER NOT NULL,
        enabled_at INTEGER
      )`);
      await run(env, `CREATE TABLE IF NOT EXISTS polaris_email_otps (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        email TEXT NOT NULL,
        code_hash TEXT NOT NULL,
        magic_hash TEXT NOT NULL,
        purpose TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        expires_at INTEGER NOT NULL,
        used_at INTEGER,
        created_at INTEGER NOT NULL
      )`);
      await run(env, `CREATE TABLE IF NOT EXISTS polaris_login_challenges (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        method TEXT NOT NULL,
        remember INTEGER NOT NULL DEFAULT 1,
        expires_at INTEGER NOT NULL,
        used_at INTEGER
      )`);
      await run(env, `CREATE TABLE IF NOT EXISTS polaris_oauth_apps (
        client_id TEXT PRIMARY KEY,
        owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        homepage_url TEXT NOT NULL DEFAULT '',
        logo_url TEXT NOT NULL DEFAULT '',
        redirect_uris TEXT NOT NULL DEFAULT '[]',
        allowed_origins TEXT NOT NULL DEFAULT '[]',
        app_type TEXT NOT NULL DEFAULT 'web',
        secret_hash TEXT,
        secret_prefix TEXT,
        scopes TEXT NOT NULL DEFAULT 'openid profile email',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )`);
      await run(env, `CREATE TABLE IF NOT EXISTS polaris_oauth_codes (
        code_hash TEXT PRIMARY KEY,
        client_id TEXT NOT NULL REFERENCES polaris_oauth_apps(client_id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        redirect_uri TEXT NOT NULL,
        scope TEXT NOT NULL,
        nonce TEXT,
        code_challenge TEXT,
        code_challenge_method TEXT,
        auth_methods TEXT NOT NULL DEFAULT '["pwd"]',
        expires_at INTEGER NOT NULL,
        used_at INTEGER
      )`);
      await run(env, `CREATE TABLE IF NOT EXISTS polaris_oauth_tokens (
        token_hash TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        client_id TEXT NOT NULL REFERENCES polaris_oauth_apps(client_id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        scope TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        revoked_at INTEGER,
        created_at INTEGER NOT NULL
      )`);
      await run(env, `CREATE TABLE IF NOT EXISTS polaris_oauth_consents (
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        client_id TEXT NOT NULL REFERENCES polaris_oauth_apps(client_id) ON DELETE CASCADE,
        scope TEXT NOT NULL,
        granted_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY(user_id, client_id)
      )`);
      await run(env, `CREATE TABLE IF NOT EXISTS polaris_auth_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        event_type TEXT NOT NULL,
        method TEXT NOT NULL,
        ip TEXT NOT NULL DEFAULT '',
        detail TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL
      )`);
      await run(env, `CREATE TABLE IF NOT EXISTS polaris_user_profiles (
        user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        avatar_base64 TEXT,
        avatar_mime TEXT,
        updated_at INTEGER NOT NULL
      )`);
      await run(env, `CREATE TABLE IF NOT EXISTS polaris_oauth_audit (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        client_id TEXT NOT NULL REFERENCES polaris_oauth_apps(client_id) ON DELETE CASCADE,
        user_id TEXT,
        stage TEXT NOT NULL,
        outcome TEXT NOT NULL,
        reason TEXT NOT NULL DEFAULT '',
        ip TEXT NOT NULL DEFAULT '',
        reputation_score INTEGER,
        created_at INTEGER NOT NULL
      )`);
      await run(env, `CREATE TABLE IF NOT EXISTS polaris_reputation (
        subject_key TEXT PRIMARY KEY,
        score INTEGER NOT NULL DEFAULT 80,
        trust_level TEXT NOT NULL DEFAULT 'good',
        success_count INTEGER NOT NULL DEFAULT 0,
        failure_count INTEGER NOT NULL DEFAULT 0,
        bot_pass_count INTEGER NOT NULL DEFAULT 0,
        bot_fail_count INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL
      )`);
      await run(env, `CREATE TABLE IF NOT EXISTS polaris_human_challenges (
        id TEXT PRIMARY KEY,
        salt TEXT NOT NULL,
        difficulty INTEGER NOT NULL,
        ip TEXT NOT NULL DEFAULT '',
        user_id TEXT,
        expires_at INTEGER NOT NULL,
        used_at INTEGER,
        created_at INTEGER NOT NULL
      )`);
      await run(env, `CREATE TABLE IF NOT EXISTS polaris_human_tokens (
        token_hash TEXT PRIMARY KEY,
        ip TEXT NOT NULL DEFAULT '',
        user_id TEXT,
        expires_at INTEGER NOT NULL,
        used_at INTEGER,
        created_at INTEGER NOT NULL
      )`);
      await run(env, `CREATE TABLE IF NOT EXISTS polaris_app_subscriptions (
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        client_id TEXT NOT NULL REFERENCES polaris_oauth_apps(client_id) ON DELETE CASCADE,
        tier TEXT NOT NULL DEFAULT 'Pro',
        daily_limit INTEGER NOT NULL DEFAULT 5000,
        max_apps INTEGER NOT NULL DEFAULT 20,
        expires_at INTEGER,
        granted_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY(user_id, client_id)
      )`);
      await run(env, `CREATE TABLE IF NOT EXISTS polaris_sub_links (
        code_hash TEXT PRIMARY KEY,
        code_preview TEXT NOT NULL,
        client_id TEXT NOT NULL REFERENCES polaris_oauth_apps(client_id) ON DELETE CASCADE,
        created_by TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        tier TEXT NOT NULL DEFAULT 'Pro',
        label TEXT NOT NULL DEFAULT '',
        daily_limit INTEGER NOT NULL DEFAULT 5000,
        max_apps INTEGER NOT NULL DEFAULT 20,
        duration_days INTEGER NOT NULL DEFAULT 30,
        max_uses INTEGER NOT NULL DEFAULT 1,
        used_count INTEGER NOT NULL DEFAULT 0,
        revoked_at INTEGER,
        created_at INTEGER NOT NULL
      )`);
      await run(env, `CREATE TABLE IF NOT EXISTS polaris_daily_quota (
        owner_id TEXT NOT NULL,
        day_key TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY(owner_id, day_key)
      )`);
      try { await run(env, `ALTER TABLE polaris_oauth_apps ADD COLUMN bot_protection TEXT NOT NULL DEFAULT 'auto'`); } catch {}
      try { await run(env, `ALTER TABLE polaris_oauth_apps ADD COLUMN min_reputation INTEGER NOT NULL DEFAULT 30`); } catch {}
      try { await run(env, `ALTER TABLE polaris_oauth_apps ADD COLUMN blocked_countries TEXT NOT NULL DEFAULT '[]'`); } catch {}
      try { await run(env, `ALTER TABLE polaris_oauth_apps ADD COLUMN blocked_ips TEXT NOT NULL DEFAULT '[]'`); } catch {}
      try { await run(env, `ALTER TABLE polaris_oauth_apps ADD COLUMN strict_env_check INTEGER NOT NULL DEFAULT 1`); } catch {}
      try { await run(env, `ALTER TABLE polaris_user_2fa ADD COLUMN pending_secret_enc TEXT`); } catch {}
      try { await run(env, `ALTER TABLE polaris_oauth_audit ADD COLUMN country TEXT NOT NULL DEFAULT ''`); } catch {}
      try { await run(env, `ALTER TABLE polaris_oauth_audit ADD COLUMN risk_flags TEXT NOT NULL DEFAULT '[]'`); } catch {}
    })().catch((e) => { schemaPromise = null; throw e; });
  }
  await schemaPromise;
}

function corsHeaders(request, allowAny = true) {
  const origin = request.headers.get('Origin');
  const h = {
    'Cache-Control': 'no-store',
    'Pragma': 'no-cache',
    'X-Content-Type-Options': 'nosniff'
  };
  if (allowAny && origin) {
    h['Access-Control-Allow-Origin'] = origin;
    h['Access-Control-Allow-Methods'] = 'GET, POST, OPTIONS';
    h['Access-Control-Allow-Headers'] = 'Authorization, Content-Type';
    h['Vary'] = 'Origin';
  }
  return h;
}

function jsonResp(data, status = 200, extra = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...extra }
  });
}

async function parseFormOrJson(request) {
  const ct = (request.headers.get('Content-Type') || '').toLowerCase();
  if (ct.includes('application/x-www-form-urlencoded')) {
    const text = await request.text();
    return Object.fromEntries(new URLSearchParams(text).entries());
  }
  if (ct.includes('application/json')) {
    return await request.json().catch(() => ({}));
  }
  const text = await request.text();
  if (!text.trim()) return {};
  try { return JSON.parse(text); } catch { return Object.fromEntries(new URLSearchParams(text).entries()); }
}

function normalizeScopes(raw, allowedStr = 'openid profile email offline_access') {
  const allowed = new Set(String(allowedStr || 'openid profile email').split(/\s+/).filter((s) => ALLOWED_SCOPES.has(s)));
  const req = String(raw || 'openid profile email').trim().split(/\s+/).filter(Boolean);
  const out = [];
  for (const s of req) {
    if (allowed.has(s) && !out.includes(s)) out.push(s);
  }
  if (!out.length) out.push('openid');
  return out;
}

function validHttpUrl(u, allowLocalhost = true) {
  try {
    const parsed = new URL(String(u).trim());
    if (parsed.protocol === 'https:') return true;
    if (allowLocalhost && parsed.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname)) return true;
    return false;
  } catch { return false; }
}

function parseRedirectList(raw) {
  const arr = Array.isArray(raw) ? raw : String(raw || '').split(/[\r\n,]+/);
  const out = [];
  for (const item of arr) {
    const trimmed = String(item || '').trim();
    if (!trimmed) continue;
    if (trimmed.length > 512 || !validHttpUrl(trimmed, true)) continue;
    if (!out.includes(trimmed)) out.push(trimmed);
    if (out.length >= 20) break;
  }
  return out;
}

async function logEvent(env, run, userId, eventType, method, request, detail = '') {
  const ip = request.headers.get('CF-Connecting-IP') || '';
  try {
    await run(
      env,
      'INSERT INTO polaris_auth_events(user_id, event_type, method, ip, detail, created_at) VALUES(?,?,?,?,?,?)',
      userId, eventType, method, ip, String(detail || '').slice(0, 240), nowSec()
    );
  } catch {}
}

async function sendOtpEmail(env, toEmail, username, code, magicUrl) {
  if (!env.RESEND_API_KEY) throw new Error('邮件服务未配置');
  const html = `<!doctype html><html lang="zh-CN"><body style="margin:0;padding:24px;background:#f4f7fb;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#111827;">
<div style="max-width:480px;margin:0 auto;background:#ffffff;border:1px solid #e5e7eb;border-radius:14px;padding:32px;">
  <div style="font-size:13px;font-weight:700;letter-spacing:0.08em;color:#2563eb;margin-bottom:8px;">POLARIS 验证服务</div>
  <h1 style="font-size:20px;margin:0 0 12px;color:#111827;">您的登录验证码</h1>
  <p style="font-size:14px;line-height:1.6;color:#4b5563;margin:0 0 20px;">您好 <strong>${username.replace(/[<>&"]/g, '')}</strong>，您正在通过邮箱验证登录 Polaris验证服务。请在 10 分钟内输入以下 6 位验证码：</p>
  <div style="font-size:32px;font-weight:700;letter-spacing:0.28em;text-align:center;background:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;padding:18px;color:#0f172a;margin-bottom:22px;">${code}</div>
  ${magicUrl ? `<div style="text-align:center;margin-bottom:22px;"><a href="${magicUrl}" style="display:inline-block;background:#2563eb;color:#ffffff;text-decoration:none;font-size:14px;font-weight:600;padding:12px 24px;border-radius:8px;">一键快捷登录 Polaris</a></div>` : ''}
  <p style="font-size:12px;line-height:1.6;color:#6b7280;margin:0;">如果这不是您本人的操作，请忽略此邮件。切勿将验证码或登录链接分享给他人。</p>
</div></body></html>`;
  const resp = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + env.RESEND_API_KEY,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      from: env.EMAIL_FROM,
      to: [toEmail],
      subject: `[Polaris验证服务] 登录验证码：${code}`,
      html,
      text: `Polaris验证服务登录验证码：${code}（10 分钟内有效）。\n${magicUrl ? '一键登录链接：' + magicUrl + '\n' : ''}如非本人操作请忽略。`
    })
  });
  if (!resp.ok) {
    const errText = await resp.text().catch(() => '');
    console.error('Resend email failed:', resp.status, errText.slice(0, 200));
    throw new Error('验证码邮件发送失败，请稍后重试');
  }
}

async function verifyUserPassword(env, user, password, dep) {
  return dep.recheck(env, user, password);
}

async function getAvatarUrl(env, one, userId) {
  const row = await one(env, 'SELECT avatar_mime, updated_at FROM polaris_user_profiles WHERE user_id=? AND avatar_base64 IS NOT NULL', userId);
  if (!row) return null;
  return `${IDENTITY_ISSUER}/api/id/avatar/${encodeURIComponent(userId)}?v=${row.updated_at}`;
}

function validateImageBytes(mime, buf) {
  if (!buf || buf.length < 16 || buf.length > 512 * 1024) return false;
  if (mime === 'image/png') return buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
  if (mime === 'image/jpeg') return buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  if (mime === 'image/webp') return buf.slice(0, 4).toString('ascii') === 'RIFF' && buf.slice(8, 12).toString('ascii') === 'WEBP';
  return false;
}

function trustLevelFor(score) {
  if (score >= 85) return 'excellent';
  if (score >= 65) return 'good';
  if (score >= 40) return 'watch';
  return 'restricted';
}

function trustLabelFor(level) {
  return { excellent: '极佳', good: '良好', watch: '观察', restricted: '受限' }[level] || '良好';
}

function clampScore(n) {
  return Math.max(0, Math.min(100, Math.round(Number(n) || 0)));
}

async function getReputation(env, one, run, subjectKey, defaultScore = 78) {
  const row = await one(env, 'SELECT * FROM polaris_reputation WHERE subject_key=?', subjectKey);
  if (row) return row;
  const score = clampScore(defaultScore);
  const level = trustLevelFor(score);
  const ts = nowSec();
  await run(
    env,
    'INSERT OR IGNORE INTO polaris_reputation(subject_key, score, trust_level, updated_at) VALUES(?,?,?,?)',
    subjectKey, score, level, ts
  );
  return { subject_key: subjectKey, score, trust_level: level, success_count: 0, failure_count: 0, bot_pass_count: 0, bot_fail_count: 0, updated_at: ts };
}

async function adjustReputation(env, one, run, subjectKey, delta, kind = 'success', defaultScore = 78) {
  const cur = await getReputation(env, one, run, subjectKey, defaultScore);
  const nextScore = clampScore(cur.score + delta);
  const nextLevel = trustLevelFor(nextScore);
  const succ = cur.success_count + (kind === 'success' ? 1 : 0);
  const failC = cur.failure_count + (kind === 'failure' ? 1 : 0);
  const botP = cur.bot_pass_count + (kind === 'bot_pass' ? 1 : 0);
  const botF = cur.bot_fail_count + (kind === 'bot_fail' ? 1 : 0);
  await run(
    env,
    'UPDATE polaris_reputation SET score=?, trust_level=?, success_count=?, failure_count=?, bot_pass_count=?, bot_fail_count=?, updated_at=? WHERE subject_key=?',
    nextScore, nextLevel, succ, failC, botP, botF, nowSec(), subjectKey
  );
  return { score: nextScore, trust_level: nextLevel };
}

async function computeEffectiveReputation(env, one, run, userId, ip) {
  const ipKey = 'ip:' + (ip || 'unknown');
  const ipRep = await getReputation(env, one, run, ipKey, 80);
  if (!userId) {
    return {
      score: ipRep.score,
      trust_level: ipRep.trust_level,
      trust_label: trustLabelFor(ipRep.trust_level),
      ip_score: ipRep.score,
      account_score: null,
      success_count: ipRep.success_count,
      failure_count: ipRep.failure_count,
      bot_pass_count: ipRep.bot_pass_count,
      bot_fail_count: ipRep.bot_fail_count
    };
  }
  const userKey = 'user:' + userId;
  const userRep = await getReputation(env, one, run, userKey, 75);
  const tfa = await one(env, 'SELECT enabled FROM polaris_user_2fa WHERE user_id=? AND enabled=1', userId);
  const pk = await one(env, 'SELECT COUNT(*) AS c FROM polaris_web_passkeys WHERE user_id=?', userId);
  const bonus = (tfa ? 10 : 0) + ((pk?.c || 0) > 0 ? 10 : 0);
  const accountScore = clampScore(userRep.score + bonus);
  const effective = clampScore(Math.round(accountScore * 0.75 + ipRep.score * 0.25));
  const level = trustLevelFor(effective);
  return {
    score: effective,
    trust_level: level,
    trust_label: trustLabelFor(level),
    account_score: accountScore,
    ip_score: ipRep.score,
    security_bonus: bonus,
    success_count: userRep.success_count,
    failure_count: userRep.failure_count,
    bot_pass_count: userRep.bot_pass_count,
    bot_fail_count: userRep.bot_fail_count
  };
}

async function recordAudit(env, run, clientId, userId, stage, outcome, reason, request, reputationScore = null, riskFlags = []) {
  const ip = request.headers.get('CF-Connecting-IP') || '';
  const country = extractCountry(request);
  try {
    await run(
      env,
      'INSERT INTO polaris_oauth_audit(client_id, user_id, stage, outcome, reason, ip, reputation_score, country, risk_flags, created_at) VALUES(?,?,?,?,?,?,?,?,?,?)',
      clientId, userId || null, stage, outcome, String(reason || '').slice(0, 200), ip, reputationScore, country, JSON.stringify(riskFlags || []), nowSec()
    );
  } catch {}
}

function extractCountry(request) {
  const raw = request.headers.get('CF-IPCountry') || request.headers.get('X-Country-Code') || '';
  const cc = String(raw).trim().toUpperCase();
  return /^[A-Z]{2}$/.test(cc) && cc !== 'XX' && cc !== 'T1' ? cc : (cc === 'T1' ? 'TOR' : '');
}

function parseCountryList(raw) {
  const arr = Array.isArray(raw) ? raw : String(raw || '').split(/[\s,;\r\n]+/);
  const out = [];
  for (const item of arr) {
    const cc = String(item || '').trim().toUpperCase();
    if ((/^[A-Z]{2}$/.test(cc) || cc === 'TOR') && !out.includes(cc)) out.push(cc);
    if (out.length >= 100) break;
  }
  return out;
}

function parseIpList(raw) {
  const arr = Array.isArray(raw) ? raw : String(raw || '').split(/[\s,;\r\n]+/);
  const out = [];
  for (const item of arr) {
    const s = String(item || '').trim();
    if (!s || s.length > 64) continue;
    if (/^(?:\d{1,3}\.){3}\d{1,3}(?:\/\d{1,2})?$/.test(s) || /^[0-9a-fA-F:]+(?:\/\d{1,3})?$/.test(s)) {
      if (!out.includes(s)) out.push(s);
    }
    if (out.length >= 200) break;
  }
  return out;
}

function ipv4ToInt(ip) {
  const parts = String(ip).split('.');
  if (parts.length !== 4) return null;
  let num = 0;
  for (const p of parts) {
    const n = Number(p);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    num = ((num << 8) | n) >>> 0;
  }
  return num;
}

function ipMatchesList(ip, list) {
  const target = String(ip || '').trim().replace(/^::ffff:/i, '');
  if (!target || !Array.isArray(list) || !list.length) return false;
  const targetV4 = ipv4ToInt(target);
  for (const entry of list) {
    if (entry === target) return true;
    if (entry.includes('/') && targetV4 !== null) {
      const [net, bitsStr] = entry.split('/');
      const bits = Number(bitsStr);
      const netV4 = ipv4ToInt(net);
      if (netV4 !== null && Number.isInteger(bits) && bits >= 0 && bits <= 32) {
        const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
        if ((targetV4 & mask) === (netV4 & mask)) return true;
      }
    }
  }
  return false;
}

const REGION_TZ_PREFIX = {
  CN: ['Asia/Shanghai', 'Asia/Chongqing', 'Asia/Harbin', 'Asia/Urumqi'],
  HK: ['Asia/Hong_Kong'],
  TW: ['Asia/Taipei'],
  JP: ['Asia/Tokyo'],
  KR: ['Asia/Seoul'],
  SG: ['Asia/Singapore'],
  US: ['America/', 'Pacific/Honolulu'],
  GB: ['Europe/London'],
  DE: ['Europe/Berlin'],
  FR: ['Europe/Paris'],
  RU: ['Europe/Moscow', 'Asia/'],
  AU: ['Australia/']
};

async function evaluateRiskSignals(request, env, one, userId, clientEnv = {}, rep = null) {
  const ip = String(request.headers.get('CF-Connecting-IP') || '').trim();
  const country = extractCountry(request);
  const ua = String(request.headers.get('User-Agent') || '');
  const acceptLang = String(request.headers.get('Accept-Language') || '');
  const flags = [];
  let risk = 0;

  if (country === 'TOR') { flags.push('tor_exit_node'); risk += 45; }
  if (/HeadlessChrome|PhantomJS|Playwright|Puppeteer|Selenium|curl\/|python-requests|Scrapy|bot|spider/i.test(ua)) {
    flags.push('automation_ua'); risk += 55;
  }
  if (!acceptLang) { flags.push('missing_accept_language'); risk += 15; }

  const ce = (clientEnv && typeof clientEnv === 'object') ? clientEnv : {};
  if (ce.webdriver === true) { flags.push('webdriver_detected'); risk += 60; }
  if (ce.headless === true) { flags.push('headless_env'); risk += 50; }
  if (typeof ce.webgl === 'string' && /SwiftShader|llvmpipe|Mesa OffScreen|Basic Render Driver/i.test(ce.webgl)) {
    flags.push('software_gpu_renderer'); risk += 25;
  }
  if (typeof ce.tz === 'string' && country && REGION_TZ_PREFIX[country]) {
    const okTz = REGION_TZ_PREFIX[country].some((prefix) => ce.tz.startsWith(prefix));
    if (!okTz) { flags.push('timezone_country_mismatch'); risk += 18; }
  }
  if (ce.zero_window === true) { flags.push('zero_viewport'); risk += 35; }

  // Velocity check: how many distinct users logged in from this IP in last 24h
  if (ip) {
    try {
      const vel = await one(
        env,
        'SELECT COUNT(DISTINCT user_id) AS c FROM polaris_auth_events WHERE ip=? AND created_at>?',
        ip, nowSec() - 86400
      );
      if ((vel?.c || 0) >= 6) { flags.push('high_ip_account_velocity'); risk += 25; }
    } catch {}
  }

  if (rep && rep.score < 40) { flags.push('low_reputation'); risk += 30; }
  else if (rep && rep.score < 65) { flags.push('watch_reputation'); risk += 12; }

  const deviceHash = sha256Hex([ua, ce.tz || '', ce.lang || '', ce.screen || '', ce.webgl || '', ce.cores || ''].join('|')).slice(0, 16);
  const riskScore = clampScore(risk);
  const riskLevel = riskScore >= 70 ? 'critical' : riskScore >= 45 ? 'high' : riskScore >= 20 ? 'medium' : 'low';
  return { risk_score: riskScore, risk_level: riskLevel, flags, country, ip, device_hash: deviceHash };
}

function hasLeadingZeroBits(buf, bits) {
  let rem = bits;
  for (let i = 0; i < buf.length && rem > 0; i++) {
    if (rem >= 8) {
      if (buf[i] !== 0) return false;
      rem -= 8;
    } else {
      const mask = 0xff << (8 - rem);
      return (buf[i] & mask) === 0;
    }
  }
  return true;
}

async function consumeHumanToken(env, one, run, token, ip) {
  if (typeof token !== 'string' || token.length < 20) return false;
  const hash = sha256Hex(token);
  const row = await one(env, 'SELECT * FROM polaris_human_tokens WHERE token_hash=? AND used_at IS NULL AND expires_at>?', hash, nowSec());
  if (!row) return false;
  if (row.ip && ip && row.ip !== ip) return false;
  const upd = await run(env, 'UPDATE polaris_human_tokens SET used_at=? WHERE token_hash=? AND used_at IS NULL', nowSec(), hash);
  return upd.meta.changes === 1;
}

function todayKey() {
  return new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

async function getAccountQuota(env, one, ownerId) {
  const day = todayKey();
  const sub = await one(
    env,
    'SELECT tier, daily_limit, max_apps, expires_at FROM polaris_app_subscriptions WHERE user_id=? AND client_id=? AND (expires_at IS NULL OR expires_at>?)',
    ownerId, POLARIS_AUTH_CLIENT_ID, nowSec()
  );
  const usedRow = await one(env, 'SELECT attempts FROM polaris_daily_quota WHERE owner_id=? AND day_key=?', ownerId, day);
  const appsRow = await one(env, 'SELECT COUNT(*) AS c FROM polaris_oauth_apps WHERE owner_id=?', ownerId);
  const dailyLimit = sub
    ? (Number(sub.daily_limit) === 0 ? 0 : Math.max(DEFAULT_DAILY_LIMIT, Number(sub.daily_limit || DEFAULT_DAILY_LIMIT)))
    : DEFAULT_DAILY_LIMIT;
  const maxApps = sub
    ? (Number(sub.max_apps) === 0 ? 0 : Math.max(DEFAULT_MAX_APPS, Number(sub.max_apps || DEFAULT_MAX_APPS)))
    : DEFAULT_MAX_APPS;
  return {
    tier: sub ? sub.tier : 'Free',
    is_subscribed: !!sub,
    daily_limit: dailyLimit,
    daily_used: Number(usedRow?.attempts || 0),
    max_apps: maxApps,
    apps_used: Number(appsRow?.c || 0),
    expires_at: sub?.expires_at || null,
    day_key: day
  };
}

async function consumeDailyQuota(env, one, run, ownerId) {
  const q = await getAccountQuota(env, one, ownerId);
  if (q.daily_limit > 0 && q.daily_used >= q.daily_limit) {
    return { allowed: false, quota: q };
  }
  await run(
    env,
    'INSERT INTO polaris_daily_quota(owner_id, day_key, attempts) VALUES(?,?,1) ON CONFLICT(owner_id, day_key) DO UPDATE SET attempts=attempts+1',
    ownerId, q.day_key
  );
  return { allowed: true, quota: { ...q, daily_used: q.daily_used + 1 } };
}

async function getAppSubscription(env, one, userId, clientId) {
  const sub = await one(
    env,
    'SELECT tier, expires_at, granted_at FROM polaris_app_subscriptions WHERE user_id=? AND client_id=? AND (expires_at IS NULL OR expires_at>?)',
    userId, clientId, nowSec()
  );
  return sub ? { active: true, tier: sub.tier, expires_at: sub.expires_at } : { active: false, tier: 'Free', expires_at: null };
}

function buildUserClaims(user, scopes, extra = {}) {
  const set = new Set(scopes);
  const claims = { sub: String(user.id), account_id: String(user.id) };
  if (set.has('profile')) {
    claims.preferred_username = user.username;
    claims.name = user.username;
    claims.created_at = user.created_at;
    if (extra.picture) claims.picture = extra.picture;
    if (extra.two_factor_enabled !== undefined) claims.two_factor_enabled = !!extra.two_factor_enabled;
    if (extra.passkey_count !== undefined) claims.passkey_count = Number(extra.passkey_count);
    if (extra.reputation_score !== undefined) claims.reputation_score = Number(extra.reputation_score);
    if (extra.trust_level) claims.trust_level = extra.trust_level;
    if (extra.subscription) claims.subscription = extra.subscription;
  }
  if (set.has('email')) {
    claims.email = user.email;
    claims.email_verified = !!user.email_verified_at;
  }
  return claims;
}

export async function handleIdentityApi(request, env, path, dep) {
  const { fail, body, one, many, run, rate, webUser, findUser, findUserByIdentifier, issue, preLogin, sameOrigin } = dep;

  // Handle CORS preflight for OAuth/OIDC endpoints
  if (request.method === 'OPTIONS' && (
    path === '/.well-known/openid-configuration' ||
    path === '/.well-known/jwks.json' ||
    path.startsWith('/oauth/')
  )) {
    return new Response(null, { status: 204, headers: corsHeaders(request, true) });
  }

  await ensureSchema(env, run);

  // =========================================================================
  // 1. OIDC Discovery & JWKS
  // =========================================================================
  if (path === '/.well-known/openid-configuration' && request.method === 'GET') {
    return jsonResp({
      issuer: IDENTITY_ISSUER,
      authorization_endpoint: `${IDENTITY_ISSUER}/oauth/authorize`,
      token_endpoint: `${IDENTITY_ISSUER}/oauth/token`,
      userinfo_endpoint: `${IDENTITY_ISSUER}/oauth/userinfo`,
      jwks_uri: `${IDENTITY_ISSUER}/.well-known/jwks.json`,
      revocation_endpoint: `${IDENTITY_ISSUER}/oauth/revoke`,
      introspection_endpoint: `${IDENTITY_ISSUER}/oauth/introspect`,
      response_types_supported: ['code'],
      subject_types_supported: ['public'],
      id_token_signing_alg_values_supported: ['ES256'],
      scopes_supported: ['openid', 'profile', 'email', 'offline_access'],
      token_endpoint_auth_methods_supported: ['client_secret_post', 'client_secret_basic', 'none'],
      code_challenge_methods_supported: ['S256'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      claims_supported: ['iss', 'sub', 'aud', 'exp', 'iat', 'nonce', 'preferred_username', 'name', 'email', 'email_verified', 'amr'],
      service_documentation: `${IDENTITY_ISSUER}/developers`
    }, 200, corsHeaders(request, true));
  }

  if (path === '/.well-known/jwks.json' && request.method === 'GET') {
    const { publicJwk } = await getSigningKeypair();
    return jsonResp({ keys: [publicJwk] }, 200, { ...corsHeaders(request, true), 'Cache-Control': 'public, max-age=3600' });
  }

  // =========================================================================
  // 2. OAuth 2.0 Token / UserInfo / Revoke / Introspect
  // =========================================================================
  if (path === '/oauth/token' && request.method === 'POST') {
    await rate(env, request, 'oauth-token', 60, 300);
    const params = await parseFormOrJson(request);
    let clientId = String(params.client_id || '').trim();
    let clientSecret = typeof params.client_secret === 'string' ? params.client_secret : '';

    const authHeader = request.headers.get('Authorization') || '';
    if (authHeader.startsWith('Basic ')) {
      try {
        const decoded = Buffer.from(authHeader.slice(6).trim(), 'base64').toString('utf8');
        const idx = decoded.indexOf(':');
        if (idx !== -1) {
          clientId = decodeURIComponent(decoded.slice(0, idx));
          clientSecret = decodeURIComponent(decoded.slice(idx + 1));
        }
      } catch {}
    }

    if (!clientId) return jsonResp({ error: 'invalid_client', error_description: 'Missing client_id' }, 401, corsHeaders(request, true));
    const app = await one(env, 'SELECT * FROM polaris_oauth_apps WHERE client_id=?', clientId);
    if (!app) return jsonResp({ error: 'invalid_client', error_description: 'Unknown client_id' }, 401, corsHeaders(request, true));

    const reqIp = request.headers.get('CF-Connecting-IP') || '';
    const reqCountry = extractCountry(request);
    let blkCountries = [], blkIps = [];
    try { blkCountries = JSON.parse(app.blocked_countries || '[]'); } catch {}
    try { blkIps = JSON.parse(app.blocked_ips || '[]'); } catch {}
    if (reqCountry && blkCountries.includes(reqCountry)) {
      await recordAudit(env, run, app.client_id, null, 'token', 'blocked', `地区在黑名单中 (${reqCountry})`, request, null, ['country_blocked']);
      return jsonResp({ error: 'access_denied', error_description: `Region ${reqCountry} is blocked by this application` }, 403, corsHeaders(request, true));
    }
    if (ipMatchesList(reqIp, blkIps)) {
      await recordAudit(env, run, app.client_id, null, 'token', 'blocked', `IP 在黑名单中 (${reqIp})`, request, null, ['ip_blocked']);
      return jsonResp({ error: 'access_denied', error_description: 'IP address is blocked by this application' }, 403, corsHeaders(request, true));
    }

    const verifySecretIfNeeded = (hasPkce) => {
      if (clientSecret) {
        if (!app.secret_hash || !safeEq(hmacHex(env.AUTH_SECRET, `oauth-secret|${app.client_id}|${clientSecret}`), app.secret_hash)) {
          return false;
        }
        return true;
      }
      if (app.app_type === 'spa' || app.app_type === 'native') return hasPkce;
      return false;
    };

    const grantType = String(params.grant_type || '');
    if (grantType === 'authorization_code') {
      const code = String(params.code || '').trim();
      const redirectUri = String(params.redirect_uri || '').trim();
      const codeVerifier = String(params.code_verifier || '').trim();
      if (!code) return jsonResp({ error: 'invalid_request', error_description: 'Missing code' }, 400, corsHeaders(request, true));

      const codeHash = sha256Hex(code);
      const record = await one(env, 'SELECT * FROM polaris_oauth_codes WHERE code_hash=?', codeHash);
      if (!record || record.client_id !== app.client_id || record.used_at || record.expires_at < nowSec()) {
        await recordAudit(env, run, app.client_id, record?.user_id, 'token', 'failure', '授权码无效或已过期', request);
        return jsonResp({ error: 'invalid_grant', error_description: 'Authorization code is invalid or expired' }, 400, corsHeaders(request, true));
      }
      if (!redirectUri || record.redirect_uri !== redirectUri) {
        await recordAudit(env, run, app.client_id, record.user_id, 'token', 'failure', 'redirect_uri 不匹配', request);
        return jsonResp({ error: 'invalid_grant', error_description: 'redirect_uri mismatch' }, 400, corsHeaders(request, true));
      }

      const hasPkce = !!record.code_challenge;
      if (hasPkce) {
        if (!/^[A-Za-z0-9._~-]{43,128}$/.test(codeVerifier) || record.code_challenge_method !== "S256") {
          await recordAudit(env, run, app.client_id, record.user_id, 'token', 'failure', '缺少或无效的 code_verifier', request);
          return jsonResp({ error: 'invalid_grant', error_description: 'Missing or invalid code_verifier' }, 400, corsHeaders(request, true));
        }
        const expectedChallenge = sha256B64Url(codeVerifier);
        if (!safeEq(expectedChallenge, record.code_challenge)) {
          await recordAudit(env, run, app.client_id, record.user_id, 'token', 'failure', 'PKCE 校验失败', request);
          return jsonResp({ error: 'invalid_grant', error_description: 'PKCE verification failed' }, 400, corsHeaders(request, true));
        }
      }
      if (!verifySecretIfNeeded(hasPkce)) {
        await recordAudit(env, run, app.client_id, record.user_id, 'token', 'failure', 'Client Secret 鉴权失败', request);
        return jsonResp({ error: 'invalid_client', error_description: 'Client authentication failed' }, 401, corsHeaders(request, true));
      }

      const claimed = await run(env, 'UPDATE polaris_oauth_codes SET used_at=? WHERE code_hash=? AND used_at IS NULL', nowSec(), codeHash);
      if (claimed.meta.changes !== 1) {
        await recordAudit(env, run, app.client_id, record.user_id, 'token', 'failure', '授权码重复使用', request);
        return jsonResp({ error: 'invalid_grant', error_description: 'Authorization code already used' }, 400, corsHeaders(request, true));
      }

      const user = await findUser(env, record.user_id);
      if (!user) return jsonResp({ error: 'invalid_grant', error_description: 'User not found' }, 400, corsHeaders(request, true));

      const scopes = normalizeScopes(record.scope, app.scopes);
      const issuedAt = nowSec();
      const accessToken = 'pl_at_' + randToken(32);
      const accessExp = issuedAt + 3600;
      await run(
        env,
        'INSERT INTO polaris_oauth_tokens(token_hash, kind, client_id, user_id, scope, expires_at, created_at) VALUES(?,?,?,?,?,?,?)',
        sha256Hex(accessToken), 'access', app.client_id, user.id, scopes.join(' '), accessExp, issuedAt
      );

      let refreshToken;
      if (scopes.includes('offline_access')) {
        refreshToken = 'pl_rt_' + randToken(32);
        await run(
          env,
          'INSERT INTO polaris_oauth_tokens(token_hash, kind, client_id, user_id, scope, expires_at, created_at) VALUES(?,?,?,?,?,?,?)',
          sha256Hex(refreshToken), 'refresh', app.client_id, user.id, scopes.join(' '), issuedAt + 86400 * 30, issuedAt
        );
      }

      const tfa = await one(env, 'SELECT enabled FROM polaris_user_2fa WHERE user_id=?', user.id);
      const pkCount = await one(env, 'SELECT COUNT(*) AS c FROM polaris_web_passkeys WHERE user_id=?', user.id);
      const picture = await getAvatarUrl(env, one, user.id);
      const rep = await computeEffectiveReputation(env, one, run, user.id, request.headers.get('CF-Connecting-IP') || '');
      const appSub = await getAppSubscription(env, one, user.id, app.client_id);
      const userClaims = buildUserClaims(user, scopes, { picture, two_factor_enabled: tfa?.enabled === 1, passkey_count: pkCount?.c || 0, reputation_score: rep.score, trust_level: rep.trust_level, subscription: appSub });
      await recordAudit(env, run, app.client_id, user.id, 'token', 'success', '令牌换取成功', request, rep.score);
      let amr = ['pwd'];
      try { amr = JSON.parse(record.auth_methods || '["pwd"]'); } catch {}

      const idToken = scopes.includes('openid') ? await signJwt({
        iss: IDENTITY_ISSUER,
        aud: app.client_id,
        iat: issuedAt,
        exp: issuedAt + 3600,
        auth_time: issuedAt,
        amr,
        ...(record.nonce ? { nonce: record.nonce } : {}),
        ...userClaims
      }) : undefined;

      return jsonResp({
        access_token: accessToken,
        token_type: 'Bearer',
        expires_in: 3600,
        scope: scopes.join(' '),
        ...(idToken ? { id_token: idToken } : {}),
        ...(refreshToken ? { refresh_token: refreshToken } : {})
      }, 200, corsHeaders(request, true));
    }

    if (grantType === 'refresh_token') {
      const rt = String(params.refresh_token || '').trim();
      if (!rt) return jsonResp({ error: 'invalid_request', error_description: 'Missing refresh_token' }, 400, corsHeaders(request, true));
      if (app.app_type === 'web' && !verifySecretIfNeeded(false)) {
        return jsonResp({ error: 'invalid_client', error_description: 'Client authentication failed' }, 401, corsHeaders(request, true));
      }
      const rtHash = sha256Hex(rt);
      const row = await one(env, 'SELECT * FROM polaris_oauth_tokens WHERE token_hash=? AND kind=?', rtHash, 'refresh');
      if (!row || row.client_id !== app.client_id || row.revoked_at || row.expires_at < nowSec()) {
        return jsonResp({ error: 'invalid_grant', error_description: 'Refresh token invalid or expired' }, 400, corsHeaders(request, true));
      }
      const user = await findUser(env, row.user_id);
      if (!user) return jsonResp({ error: 'invalid_grant', error_description: 'User not found' }, 400, corsHeaders(request, true));

      const issuedAt = nowSec();
      const accessToken = 'pl_at_' + randToken(32);
      await run(
        env,
        'INSERT INTO polaris_oauth_tokens(token_hash, kind, client_id, user_id, scope, expires_at, created_at) VALUES(?,?,?,?,?,?,?)',
        sha256Hex(accessToken), 'access', app.client_id, user.id, row.scope, issuedAt + 3600, issuedAt
      );
      const scopes = normalizeScopes(row.scope, app.scopes);
      const idToken = scopes.includes('openid') ? await signJwt({
        iss: IDENTITY_ISSUER,
        aud: app.client_id,
        iat: issuedAt,
        exp: issuedAt + 3600,
        ...buildUserClaims(user, scopes)
      }) : undefined;

      return jsonResp({
        access_token: accessToken,
        token_type: 'Bearer',
        expires_in: 3600,
        scope: row.scope,
        ...(idToken ? { id_token: idToken } : {})
      }, 200, corsHeaders(request, true));
    }

    return jsonResp({ error: 'unsupported_grant_type', error_description: 'Supported grant_types: authorization_code, refresh_token' }, 400, corsHeaders(request, true));
  }

  if (path === '/oauth/userinfo' && (request.method === 'GET' || request.method === 'POST')) {
    const authz = request.headers.get('Authorization') || '';
    const match = /^Bearer\s+([A-Za-z0-9_.-]+)$/.exec(authz);
    if (!match) return jsonResp({ error: 'invalid_token', error_description: 'Missing Bearer token' }, 401, corsHeaders(request, true));
    const tokenHash = sha256Hex(match[1]);
    const tok = await one(env, 'SELECT * FROM polaris_oauth_tokens WHERE token_hash=? AND kind=?', tokenHash, 'access');
    if (!tok || tok.revoked_at || tok.expires_at < nowSec()) {
      return jsonResp({ error: 'invalid_token', error_description: 'Token invalid or expired' }, 401, corsHeaders(request, true));
    }
    const user = await findUser(env, tok.user_id);
    if (!user) return jsonResp({ error: 'invalid_token', error_description: 'User not found' }, 401, corsHeaders(request, true));
    const tfa = await one(env, 'SELECT enabled FROM polaris_user_2fa WHERE user_id=?', user.id);
    const pkCount = await one(env, 'SELECT COUNT(*) AS c FROM polaris_web_passkeys WHERE user_id=?', user.id);
    const picture = await getAvatarUrl(env, one, user.id);
    const rep = await computeEffectiveReputation(env, one, run, user.id, request.headers.get('CF-Connecting-IP') || '');
    const appSub = await getAppSubscription(env, one, user.id, tok.client_id);
    const scopes = tok.scope.split(/\s+/).filter(Boolean);
    return jsonResp(buildUserClaims(user, scopes, { picture, two_factor_enabled: tfa?.enabled === 1, passkey_count: pkCount?.c || 0, reputation_score: rep.score, trust_level: rep.trust_level, subscription: appSub }), 200, corsHeaders(request, true));
  }

  if (path === '/oauth/revoke' && request.method === 'POST') {
    const params = await parseFormOrJson(request);
    const token = String(params.token || '').trim();
    if (token) {
      await run(env, 'UPDATE polaris_oauth_tokens SET revoked_at=? WHERE token_hash=? AND revoked_at IS NULL', nowSec(), sha256Hex(token));
    }
    return jsonResp({ ok: true }, 200, corsHeaders(request, true));
  }

  if (path === '/oauth/introspect' && request.method === 'POST') {
    const params = await parseFormOrJson(request);
    const token = String(params.token || '').trim();
    if (!token) return jsonResp({ active: false }, 200, corsHeaders(request, true));
    const tok = await one(env, 'SELECT * FROM polaris_oauth_tokens WHERE token_hash=?', sha256Hex(token));
    if (!tok || tok.revoked_at || tok.expires_at < nowSec()) return jsonResp({ active: false }, 200, corsHeaders(request, true));
    const user = await findUser(env, tok.user_id);
    return jsonResp({
      active: true,
      client_id: tok.client_id,
      sub: tok.user_id,
      username: user?.username,
      scope: tok.scope,
      token_type: tok.kind,
      exp: tok.expires_at,
      iat: tok.created_at,
      iss: IDENTITY_ISSUER
    }, 200, corsHeaders(request, true));
  }

  // =========================================================================
  // 2.5 Public Custom Avatar Serving & Profile Avatar Management
  // =========================================================================
  if (path.startsWith('/api/id/avatar/') && (request.method === 'GET' || request.method === 'HEAD')) {
    const uid = decodeURIComponent(path.slice('/api/id/avatar/'.length)).trim();
    if (!uid || uid.length > 128) return new Response('Not Found', { status: 404 });
    const row = await one(env, 'SELECT avatar_base64, avatar_mime FROM polaris_user_profiles WHERE user_id=? AND avatar_base64 IS NOT NULL', uid);
    if (!row) return new Response('Not Found', { status: 404 });
    const bytes = request.method === 'HEAD' ? null : Buffer.from(row.avatar_base64, 'base64');
    return new Response(bytes, {
      status: 200,
      headers: {
        'Content-Type': row.avatar_mime || 'image/webp',
        'Cache-Control': 'public, max-age=300',
        'Access-Control-Allow-Origin': '*',
        'X-Content-Type-Options': 'nosniff'
      }
    });
  }

  if (path === '/api/id/profile/avatar' && request.method === 'POST') {
    const user = await webUser(request, env, true, false, false);
    await rate(env, request, 'id-avatar-upload', 15, 600, user.id);
    const data = await body(request);
    const dataUrl = String(data.data_url || '');
    const m = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);
    if (!m) fail(400, '请上传 PNG、JPG 或 WebP 格式的图片。');
    const mime = m[1];
    const buf = Buffer.from(m[2], 'base64');
    if (!validateImageBytes(mime, buf)) fail(400, '图片无效或超过 512KB 大小限制。');
    const ts = nowSec();
    await run(
      env,
      `INSERT INTO polaris_user_profiles(user_id, avatar_base64, avatar_mime, updated_at) VALUES(?,?,?,?)
       ON CONFLICT(user_id) DO UPDATE SET avatar_base64=excluded.avatar_base64, avatar_mime=excluded.avatar_mime, updated_at=excluded.updated_at`,
      user.id, buf.toString('base64'), mime, ts
    );
    await logEvent(env, run, user.id, 'profile', 'avatar_update', request, '更新自定义头像');
    return jsonResp({ ok: true, avatar_url: `${IDENTITY_ISSUER}/api/id/avatar/${encodeURIComponent(user.id)}?v=${ts}` });
  }

  if (path === '/api/id/profile/avatar/delete' && request.method === 'POST') {
    const user = await webUser(request, env, true, false, false);
    await run(env, 'DELETE FROM polaris_user_profiles WHERE user_id=?', user.id);
    await logEvent(env, run, user.id, 'profile', 'avatar_reset', request, '恢复默认头像');
    return jsonResp({ ok: true });
  }

  // =========================================================================
  // 2.6 Human Verification (Polaris Shield PoW + Interaction) & Reputation API
  // =========================================================================
  if (path === '/api/id/challenge/create' && request.method === 'POST') {
    sameOrigin(request);
    await rate(env, request, 'id-challenge-create', 60, 300);
    const ip = request.headers.get('CF-Connecting-IP') || '';
    let userId = null;
    try { const u = await webUser(request, env, false, false, false); userId = u.id; } catch {}
    const rep = await computeEffectiveReputation(env, one, run, userId, ip);
    // Scale PoW difficulty dynamically by reputation score
    const difficulty = rep.score >= 85 ? 12 : rep.score >= 65 ? 14 : rep.score >= 40 ? 16 : 18;
    const interactive = rep.score < 75;
    const id = 'pl_ch_' + randToken(18);
    const salt = randHex(16);
    const now = nowSec();
    await run(
      env,
      'INSERT INTO polaris_human_challenges(id, salt, difficulty, ip, user_id, expires_at, created_at) VALUES(?,?,?,?,?,?,?)',
      id, salt, difficulty, ip, userId, now + 120, now
    );
    return jsonResp({
      ok: true,
      challenge_id: id,
      salt,
      difficulty,
      interactive,
      reputation: { score: rep.score, trust_level: rep.trust_level, trust_label: rep.trust_label },
      expires_in: 120
    });
  }

  if (path === '/api/id/challenge/verify' && request.method === 'POST') {
    sameOrigin(request);
    await rate(env, request, 'id-challenge-verify', 60, 300);
    const ip = request.headers.get('CF-Connecting-IP') || '';
    const data = await body(request);
    const challengeId = String(data.challenge_id || '').trim();
    const nonce = String(data.nonce ?? '').trim();
    const elapsedMs = Number(data.elapsed_ms || 0);
    if (!challengeId || !nonce || nonce.length > 64) fail(400, '人机验证参数无效。');

    const ch = await one(env, 'SELECT * FROM polaris_human_challenges WHERE id=? AND used_at IS NULL AND expires_at>?', challengeId, nowSec());
    if (!ch) fail(400, '人机验证已过期，请重新验证。');

    const digest = createHash('sha256').update(`${ch.salt}:${nonce}`).digest();
    const powOk = hasLeadingZeroBits(digest, ch.difficulty);
    const humanTimingOk = elapsedMs >= 80;
    const riskInfo = await evaluateRiskSignals(request, env, one, ch.user_id, data.env_signals);
    const hardBot = riskInfo.flags.includes('webdriver_detected') || riskInfo.flags.includes('automation_ua') || riskInfo.flags.includes('headless_env');
    if (!powOk || !humanTimingOk || hardBot) {
      await adjustReputation(env, one, run, 'ip:' + (ip || 'unknown'), hardBot ? -18 : -10, 'bot_fail', 80);
      if (ch.user_id) await adjustReputation(env, one, run, 'user:' + ch.user_id, hardBot ? -15 : -10, 'bot_fail', 75);
      fail(403, hardBot ? '检测到自动化或异常浏览器环境，人机验证未通过。' : '人机验证未通过，请重试。');
    }

    const claimed = await run(env, 'UPDATE polaris_human_challenges SET used_at=? WHERE id=? AND used_at IS NULL', nowSec(), challengeId);
    if (claimed.meta.changes !== 1) fail(400, '人机验证凭证已使用，请重试。');

    const humanToken = 'pl_ht_' + randToken(28);
    const now = nowSec();
    await run(
      env,
      'INSERT INTO polaris_human_tokens(token_hash, ip, user_id, expires_at, created_at) VALUES(?,?,?,?,?)',
      sha256Hex(humanToken), ip, ch.user_id, now + 180, now
    );
    await adjustReputation(env, one, run, 'ip:' + (ip || 'unknown'), 1, 'bot_pass', 80);
    if (ch.user_id) await adjustReputation(env, one, run, 'user:' + ch.user_id, 1, 'bot_pass', 75);
    const rep = await computeEffectiveReputation(env, one, run, ch.user_id, ip);
    return jsonResp({
      ok: true,
      human_token: humanToken,
      expires_in: 180,
      reputation: { score: rep.score, trust_level: rep.trust_level, trust_label: rep.trust_label }
    });
  }

  // =========================================================================
  // 3. Unified Identity & Multi-Method Login API (/api/id/...)
  // =========================================================================
  if (path === '/api/id/me' && request.method === 'GET') {
    let user;
    try {
      user = await webUser(request, env, false, false, false);
    } catch (e) {
      if (e.status === 401) return jsonResp({ ok: true, authenticated: false });
      throw e;
    }
    const avatarUrl = await getAvatarUrl(env, one, user.id);
    const reputation = await computeEffectiveReputation(env, one, run, user.id, request.headers.get('CF-Connecting-IP') || '');
    const quota = await getAccountQuota(env, one, user.id);
    const subscriptions = await many(
      env,
      `SELECT s.client_id, s.tier, s.daily_limit, s.max_apps, s.expires_at, s.granted_at, a.name AS app_name
       FROM polaris_app_subscriptions s JOIN polaris_oauth_apps a ON a.client_id = s.client_id
       WHERE s.user_id=? AND (s.expires_at IS NULL OR s.expires_at>?) ORDER BY s.updated_at DESC`,
      user.id, nowSec()
    );
    const tfa = await one(env, 'SELECT enabled, backup_hashes, enabled_at FROM polaris_user_2fa WHERE user_id=?', user.id);
    const passkeys = await many(env, 'SELECT credential_id, created_at FROM polaris_web_passkeys WHERE user_id=? ORDER BY created_at DESC', user.id);
    const consents = await many(
      env,
      `SELECT c.client_id, c.scope, c.granted_at, c.updated_at, a.name, a.homepage_url, a.description
       FROM polaris_oauth_consents c JOIN polaris_oauth_apps a ON a.client_id = c.client_id
       WHERE c.user_id=? ORDER BY c.updated_at DESC`,
      user.id
    );
    const events = await many(
      env,
      'SELECT event_type, method, ip, detail, created_at FROM polaris_auth_events WHERE user_id=? ORDER BY id DESC LIMIT 15',
      user.id
    );
    let backupRemaining = 0;
    try { backupRemaining = JSON.parse(tfa?.backup_hashes || '[]').length; } catch {}
    return jsonResp({
      ok: true,
      authenticated: true,
      csrf: user.csrf_token,
      user: {
        id: user.id,
        account_id: user.id,
        username: user.username,
        email: user.email,
        avatar_url: avatarUrl,
        email_verified: !!user.email_verified_at,
        created_at: user.created_at
      },
      security: {
        reputation,
        quota,
        subscriptions,
        two_factor_enabled: tfa?.enabled === 1,
        two_factor_enabled_at: tfa?.enabled_at || null,
        backup_codes_remaining: backupRemaining,
        passkeys,
        consents,
        events
      }
    });
  }

  if (path === '/api/id/logout' && request.method === 'POST') {
    sameOrigin(request);
    try {
      const user = await webUser(request, env, true, true, true);
      await run(env, 'DELETE FROM web_sessions WHERE token_hash=?', user.session_hash);
    } catch {}
    return jsonResp({ ok: true }, 200, {
      'Set-Cookie': '__Host-polaris_session=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0'
    });
  }

  // --- Password Login (with 2FA check) ---
  if (path === '/api/id/login/password' && request.method === 'POST') {
    sameOrigin(request);
    await rate(env, request, 'id-pwd-login', 30, 300);
    const data = await body(request);
    const identifier = String(data.identifier || data.username || data.email || '').trim().toLowerCase();
    const password = String(data.password || '');
    const remember = data.remember !== false;
    if (!identifier || !password || password.length > 256) fail(400, '请输入账号和密码。');

    const ip = request.headers.get('CF-Connecting-IP') || '';
    const ipRep = await getReputation(env, one, run, 'ip:' + (ip || 'unknown'), 80);
    if (ipRep.score < 70 || data.human_token) {
      const okHuman = await consumeHumanToken(env, one, run, data.human_token, ip);
      if (!okHuman) fail(403, '请先完成人机验证。');
    }

    const user = await findUserByIdentifier(env, identifier);
    await rate(env, request, 'id-pwd-user', 12, 300, user?.id || identifier);
    if (!user || !(await verifyUserPassword(env, user, password, dep))) {
      await adjustReputation(env, one, run, 'ip:' + (ip || 'unknown'), -5, 'failure', 80);
      if (user) await adjustReputation(env, one, run, 'user:' + user.id, -6, 'failure', 75);
      fail(401, '账号或密码不正确。');
    }
    if (!user.email_verified_at) fail(403, '请先完成账号邮箱验证。');
    await preLogin(env, user, request);

    const tfa = await one(env, 'SELECT enabled FROM polaris_user_2fa WHERE user_id=? AND enabled=1', user.id);
    if (tfa) {
      const challengeId = randToken(24);
      await run(
        env,
        'INSERT INTO polaris_login_challenges(id, user_id, method, remember, expires_at) VALUES(?,?,?,?,?)',
        challengeId, user.id, 'pwd', remember ? 1 : 0, nowSec() + 300
      );
      return jsonResp({
        ok: true,
        requires_2fa: true,
        challenge_id: challengeId,
        username: user.username,
        methods: ['totp', 'backup_code']
      });
    }

    await adjustReputation(env, one, run, 'ip:' + (ip || 'unknown'), 1, 'success', 80);
    await adjustReputation(env, one, run, 'user:' + user.id, 1, 'success', 75);
    await logEvent(env, run, user.id, 'login', 'password', request, '账号密码登录');
    return issue(env, user, remember);
  }

  // --- 2FA Verification Step ---
  if (path === '/api/id/login/2fa/verify' && request.method === 'POST') {
    sameOrigin(request);
    await rate(env, request, 'id-2fa-verify', 20, 300);
    const data = await body(request);
    const challengeId = String(data.challenge_id || '').trim();
    const code = String(data.code || '').trim();
    if (!challengeId || !code) fail(400, '请输入二步验证码。');

    const ch = await one(env, 'SELECT * FROM polaris_login_challenges WHERE id=?', challengeId);
    if (!ch || ch.used_at || ch.expires_at < nowSec()) fail(401, '验证会话已过期，请重新登录。');

    const user = await findUser(env, ch.user_id);
    if (!user) fail(401, '账号不存在。');
    const tfa = await one(env, 'SELECT * FROM polaris_user_2fa WHERE user_id=? AND enabled=1', user.id);
    if (!tfa) fail(400, '此账号未开启二步验证。');

    const secret = decryptText(env.AUTH_SECRET, tfa.secret_enc);
    let verified = false;
    let usedMethod = '2fa_totp';

    if (/^\d{6}$/.test(code.replace(/\s+/g, ''))) {
      verified = verifyTotp(secret, code, 1);
    } else {
      // Check backup recovery code
      const normalized = code.toUpperCase().replace(/[^A-Z0-9]/g, '');
      const formatted = normalized.length === 8 ? normalized.slice(0, 4) + '-' + normalized.slice(4) : code.toUpperCase();
      const targetHash = hmacHex(env.AUTH_SECRET, `backup|${user.id}|${formatted}`);
      let hashes = [];
      try { hashes = JSON.parse(tfa.backup_hashes || '[]'); } catch {}
      const idx = hashes.findIndex((h) => safeEq(h, targetHash));
      if (idx !== -1) {
        hashes.splice(idx, 1);
        await run(env, 'UPDATE polaris_user_2fa SET backup_hashes=? WHERE user_id=?', JSON.stringify(hashes), user.id);
        verified = true;
        usedMethod = '2fa_backup';
      }
    }

    if (!verified) fail(401, '验证码不正确或已失效。');
    await run(env, 'UPDATE polaris_login_challenges SET used_at=? WHERE id=?', nowSec(), challengeId);
    await logEvent(env, run, user.id, 'login', usedMethod, request, usedMethod === '2fa_backup' ? '2FA 备用恢复码登录' : '2FA 身份验证器登录');
    return issue(env, user, ch.remember === 1);
  }

  // --- Email OTP + Magic Link Login ---
  if (path === '/api/id/login/email-otp/send' && request.method === 'POST') {
    sameOrigin(request);
    await rate(env, request, 'id-email-otp-send', 10, 300);
    const data = await body(request);
    const identifier = String(data.email || data.identifier || '').trim().toLowerCase();
    if (!identifier) fail(400, '请输入邮箱地址或用户名。');

    const user = await findUserByIdentifier(env, identifier);
    if (!user || !user.email_verified_at) {
      // Avoid leaking user existence aggressively, but give clear helpful feedback on rate limit
      return jsonResp({ ok: true, sent: true, message: '如果该邮箱已注册 Polaris 账号，登录验证码已发送，请查收邮件。' });
    }

    const recent = await one(env, 'SELECT created_at FROM polaris_email_otps WHERE user_id=? ORDER BY created_at DESC LIMIT 1', user.id);
    if (recent && nowSec() - recent.created_at < 55) {
      fail(429, `请等待 ${55 - (nowSec() - recent.created_at)} 秒后重新发送。`);
    }

    const code = String(randomBytes(4).readUInt32BE(0) % 1000000).padStart(6, '0');
    const otpId = randToken(18);
    const magicToken = randToken(24);
    const expires = nowSec() + 600;
    const nextUrl = typeof data.continue === 'string' && data.continue.startsWith('/') && !data.continue.startsWith('//') && !data.continue.includes(String.fromCharCode(92)) ? data.continue : '';
    const magicUrl = `${IDENTITY_ISSUER}/api/id/login/magic?token=${encodeURIComponent(magicToken)}${nextUrl ? '&continue=' + encodeURIComponent(nextUrl) : ''}`;

    await run(
      env,
      'INSERT INTO polaris_email_otps(id, user_id, email, code_hash, magic_hash, purpose, expires_at, created_at) VALUES(?,?,?,?,?,?,?,?)',
      otpId, user.id, user.email, hmacHex(env.AUTH_SECRET, `email-otp|${otpId}|${code}`), sha256Hex(magicToken), 'login', expires, nowSec()
    );

    await sendOtpEmail(env, user.email, user.username, code, magicUrl);
    const masked = user.email.replace(/(^[^@]{1,2})[^@]*(@.*$)/, '$1***$2');
    return jsonResp({ ok: true, sent: true, otp_id: otpId, masked_email: masked, expires_in: 600 });
  }

  if (path === '/api/id/login/email-otp/verify' && request.method === 'POST') {
    sameOrigin(request);
    await rate(env, request, 'id-email-otp-verify', 20, 300);
    const data = await body(request);
    const otpId = String(data.otp_id || '').trim();
    const code = String(data.code || '').replace(/\s+/g, '');
    const remember = data.remember !== false;
    if (!otpId || !/^\d{6}$/.test(code)) fail(400, '请输入 6 位邮箱验证码。');

    const row = await one(
      env,
      'UPDATE polaris_email_otps SET attempts=attempts+1 WHERE id=? AND used_at IS NULL AND expires_at>? AND attempts<5 RETURNING *',
      otpId, nowSec()
    );
    if (!row) fail(401, '验证码已过期或尝试次数过多，请重新获取。');
    if (!safeEq(hmacHex(env.AUTH_SECRET, `email-otp|${row.id}|${code}`), row.code_hash)) {
      fail(401, '邮箱验证码不正确。');
    }
    if (!(await one(env, 'UPDATE polaris_email_otps SET used_at=? WHERE id=? AND used_at IS NULL RETURNING id', nowSec(), row.id))) fail(401, 'The login code was already used.');

    const user = await findUser(env, row.user_id);
    if (!user) fail(401, '账号不存在。');
    await preLogin(env, user, request);

    const tfa = await one(env, 'SELECT enabled FROM polaris_user_2fa WHERE user_id=? AND enabled=1', user.id);
    if (tfa) {
      const challengeId = randToken(24);
      await run(
        env,
        'INSERT INTO polaris_login_challenges(id, user_id, method, remember, expires_at) VALUES(?,?,?,?,?)',
        challengeId, user.id, 'email_otp', remember ? 1 : 0, nowSec() + 300
      );
      return jsonResp({
        ok: true,
        requires_2fa: true,
        challenge_id: challengeId,
        username: user.username,
        methods: ['totp', 'backup_code']
      });
    }

    await logEvent(env, run, user.id, 'login', 'email_otp', request, '邮箱验证码登录');
    return issue(env, user, remember);
  }

  if (path === '/api/id/login/magic' && request.method === 'GET') {
    const url = new URL(request.url);
    const token = String(url.searchParams.get('token') || '').trim();
    const cont = url.searchParams.get('continue') || '/security';
    const safeCont = cont.startsWith('/') && !cont.startsWith('//') && !cont.includes(String.fromCharCode(92)) ? cont : '/security';
    if (!token) return Response.redirect(`${IDENTITY_ISSUER}/signin?error=invalid_link`, 303);

    const row = await one(env, 'SELECT * FROM polaris_email_otps WHERE magic_hash=? AND used_at IS NULL AND expires_at>?', sha256Hex(token), nowSec());
    if (!row) return Response.redirect(`${IDENTITY_ISSUER}/signin?error=expired_link`, 303);
    if (!(await one(env, 'UPDATE polaris_email_otps SET used_at=? WHERE id=? AND used_at IS NULL RETURNING id', nowSec(), row.id))) fail(401, 'The login code was already used.');

    const user = await findUser(env, row.user_id);
    if (!user) return Response.redirect(`${IDENTITY_ISSUER}/signin?error=invalid_link`, 303);
    await preLogin(env, user, request);

    const tfa = await one(env, 'SELECT enabled FROM polaris_user_2fa WHERE user_id=? AND enabled=1', user.id);
    if (tfa) {
      const challengeId = randToken(24);
      await run(
        env,
        'INSERT INTO polaris_login_challenges(id, user_id, method, remember, expires_at) VALUES(?,?,?,?,?)',
        challengeId, user.id, 'magic_link', 1, nowSec() + 300
      );
      return Response.redirect(`${IDENTITY_ISSUER}/signin?challenge=${encodeURIComponent(challengeId)}&continue=${encodeURIComponent(safeCont)}`, 303);
    }

    await logEvent(env, run, user.id, 'login', 'magic_link', request, '邮箱一键魔法链接登录');
    const sessionResp = await issue(env, user, true);
    const setCookie = sessionResp.headers.get('Set-Cookie');
    const headers = new Headers({ Location: `${IDENTITY_ISSUER}${safeCont}`, 'Cache-Control': 'no-store' });
    if (setCookie) headers.set('Set-Cookie', setCookie);
    return new Response(null, { status: 303, headers });
  }

  // =========================================================================
  // 4. 2FA Management API (/api/id/2fa/...)
  // =========================================================================
  if (path.startsWith('/api/id/2fa/')) {
    const mutation = request.method === 'POST';
    const user = await webUser(request, env, mutation, false, false);

    if (path === '/api/id/2fa/status' && request.method === 'GET') {
      const tfa = await one(env, 'SELECT enabled, backup_hashes, enabled_at FROM polaris_user_2fa WHERE user_id=?', user.id);
      let remaining = 0;
      try { remaining = JSON.parse(tfa?.backup_hashes || '[]').length; } catch {}
      return jsonResp({ ok: true, enabled: tfa?.enabled === 1, enabled_at: tfa?.enabled_at || null, backup_codes_remaining: remaining });
    }

    if (path === '/api/id/2fa/setup' && mutation) {
      const secret = base32Encode(randomBytes(20));
      const enc = encryptText(env.AUTH_SECRET, secret);
      const existing = await one(env, 'SELECT enabled FROM polaris_user_2fa WHERE user_id=?', user.id);
      if (existing?.enabled === 1) fail(409, '二步验证已开启，如需重置请先关闭。');
      await run(
        env,
        `INSERT INTO polaris_user_2fa(user_id, secret_enc, enabled, backup_hashes, created_at)
         VALUES(?,?,0,'[]',?)
         ON CONFLICT(user_id) DO UPDATE SET secret_enc=excluded.secret_enc, enabled=0, created_at=excluded.created_at`,
        user.id, enc, nowSec()
      );
      const label = encodeURIComponent(`Polaris:${user.username}`);
      const otpauthUri = `otpauth://totp/${label}?secret=${secret}&issuer=Polaris&algorithm=SHA1&digits=6&period=30`;
      const svg = qrSvg(otpauthUri, 2);
      return jsonResp({ ok: true, secret, otpauth_uri: otpauthUri, qr_svg: svg });
    }

    if (path === '/api/id/2fa/enable' && mutation) {
      const data = await body(request);
      const code = String(data.code || '').replace(/\s+/g, '');
      const row = await one(env, 'SELECT * FROM polaris_user_2fa WHERE user_id=?', user.id);
      if (!row) fail(400, '请先点击生成二步验证密钥。');
      if (row.enabled === 1) fail(409, '二步验证已开启。');
      const secret = decryptText(env.AUTH_SECRET, row.secret_enc);
      if (!verifyTotp(secret, code, 1)) fail(401, '6 位动态验证码不正确，请检查设备时间或重试。');

      const backupCodes = generateBackupCodes(8);
      const hashes = backupCodes.map((c) => hmacHex(env.AUTH_SECRET, `backup|${user.id}|${c}`));
      await run(
        env,
        'UPDATE polaris_user_2fa SET enabled=1, backup_hashes=?, enabled_at=? WHERE user_id=?',
        JSON.stringify(hashes), nowSec(), user.id
      );
      await logEvent(env, run, user.id, 'security', '2fa_enable', request, '开启 TOTP 二步验证');
      return jsonResp({ ok: true, enabled: true, backup_codes: backupCodes });
    }

    if (path === '/api/id/2fa/disable' && mutation) {
      const data = await body(request);
      const password = String(data.password || '');
      const code = String(data.code || '').replace(/\s+/g, '');
      const row = await one(env, 'SELECT * FROM polaris_user_2fa WHERE user_id=? AND enabled=1', user.id);
      if (!row) fail(400, '当前未开启二步验证。');

      const pwdOk = password ? await verifyUserPassword(env, user, password, dep) : false;
      const totpOk = code ? verifyTotp(decryptText(env.AUTH_SECRET, row.secret_enc), code, 1) : false;
      if (!pwdOk && !totpOk) fail(401, '请提供正确的账号密码或 6 位动态验证码。');

      await run(env, 'DELETE FROM polaris_user_2fa WHERE user_id=?', user.id);
      await logEvent(env, run, user.id, 'security', '2fa_disable', request, '关闭二步验证');
      return jsonResp({ ok: true, enabled: false });
    }

    if (path === '/api/id/2fa/rebind' && mutation) {
      const data = await body(request);
      const password = String(data.password || '');
      const code = String(data.code || '').replace(/\s+/g, '');
      const row = await one(env, 'SELECT * FROM polaris_user_2fa WHERE user_id=? AND enabled=1', user.id);
      if (!row) fail(400, '当前未开启二步验证。');
      const curSecret = decryptText(env.AUTH_SECRET, row.secret_enc);
      const pwdOk = password ? await verifyUserPassword(env, user, password, dep) : false;
      const totpOk = code ? verifyTotp(curSecret, code, 1) : false;
      if (!pwdOk && !totpOk) fail(401, '请输入正确的账号密码或当前 6 位动态验证码。');
      const newSecret = base32Encode(randomBytes(20));
      const newEnc = encryptText(env.AUTH_SECRET, newSecret);
      await run(env, 'UPDATE polaris_user_2fa SET pending_secret_enc=? WHERE user_id=?', newEnc, user.id);
      const label = encodeURIComponent(`Polaris:${user.username}`);
      const otpauthUri = `otpauth://totp/${label}?secret=${newSecret}&issuer=Polaris&algorithm=SHA1&digits=6&period=30`;
      return jsonResp({ ok: true, secret: newSecret, otpauth_uri: otpauthUri, qr_svg: qrSvg(otpauthUri, 2) });
    }

    if (path === '/api/id/2fa/rebind-confirm' && mutation) {
      const data = await body(request);
      const code = String(data.code || '').replace(/\s+/g, '');
      const row = await one(env, 'SELECT * FROM polaris_user_2fa WHERE user_id=? AND enabled=1', user.id);
      if (!row || !row.pending_secret_enc) fail(400, '请先点击重新生成 2FA 密钥。');
      const newSecret = decryptText(env.AUTH_SECRET, row.pending_secret_enc);
      if (!verifyTotp(newSecret, code, 1)) fail(401, '新密钥生成的 6 位验证码不正确，请检查后重试。');
      await run(
        env,
        'UPDATE polaris_user_2fa SET secret_enc=?, pending_secret_enc=NULL, enabled_at=? WHERE user_id=?',
        row.pending_secret_enc, nowSec(), user.id
      );
      await logEvent(env, run, user.id, 'security', '2fa_rebind', request, '重新绑定并更换 2FA 密钥');
      return jsonResp({ ok: true, enabled: true });
    }

    if (path === '/api/id/2fa/backup-codes' && mutation) {
      const data = await body(request);
      const password = String(data.password || '');
      if (!password || !(await verifyUserPassword(env, user, password, dep))) fail(401, '当前密码不正确。');
      const row = await one(env, 'SELECT enabled FROM polaris_user_2fa WHERE user_id=? AND enabled=1', user.id);
      if (!row) fail(400, '请先开启二步验证。');
      const backupCodes = generateBackupCodes(8);
      const hashes = backupCodes.map((c) => hmacHex(env.AUTH_SECRET, `backup|${user.id}|${c}`));
      await run(env, 'UPDATE polaris_user_2fa SET backup_hashes=? WHERE user_id=?', JSON.stringify(hashes), user.id);
      await logEvent(env, run, user.id, 'security', '2fa_backup_regen', request, '重新生成 2FA 备用恢复码');
      return jsonResp({ ok: true, backup_codes: backupCodes });
    }
  }

  // =========================================================================
  // 5. OAuth Consent & Authorize API (/api/id/oauth/...)
  // =========================================================================
  if (path === '/api/id/oauth/app-info' && request.method === 'GET') {
    const url = new URL(request.url);
    const clientId = String(url.searchParams.get('client_id') || '').trim();
    const redirectUri = String(url.searchParams.get('redirect_uri') || '').trim();
    const scopeParam = String(url.searchParams.get('scope') || 'openid profile email');
    if (!clientId || !redirectUri) fail(400, '缺少 client_id 或 redirect_uri 参数。');

    const app = await one(env, 'SELECT client_id, owner_id, name, description, homepage_url, logo_url, redirect_uris, app_type, scopes, bot_protection, min_reputation, blocked_countries, blocked_ips, strict_env_check FROM polaris_oauth_apps WHERE client_id=?', clientId);
    if (!app) fail(404, '未找到对应的 OAuth 应用（client_id 无效）。');

    // Count every verification attempt against the app owner's daily quota (regardless of outcome)
    const quotaCheck = await consumeDailyQuota(env, one, run, app.owner_id);
    if (!quotaCheck.allowed) {
      await recordAudit(env, run, app.client_id, null, 'authorize', 'blocked', `已达每日验证上限 (${quotaCheck.quota.daily_limit}/天)`, request, null, ['daily_quota_exceeded']);
      fail(429, `该应用所属开发者今日验证配额（${quotaCheck.quota.daily_limit} 次/天）已用尽，请升级 PolarisAuth 订阅以提高上限。`);
    }

    let redirects = [], blkCountries = [], blkIps = [];
    try { redirects = JSON.parse(app.redirect_uris || '[]'); } catch {}
    try { blkCountries = JSON.parse(app.blocked_countries || '[]'); } catch {}
    try { blkIps = JSON.parse(app.blocked_ips || '[]'); } catch {}
    if (!redirects.includes(redirectUri)) fail(400, 'redirect_uri 未在该应用的白名单中注册。');

    const scopes = normalizeScopes(scopeParam, app.scopes);
    const ip = request.headers.get('CF-Connecting-IP') || '';
    const country = extractCountry(request);
    let alreadyConsented = false;
    let currentUser = null;
    try {
      const u = await webUser(request, env, false, false, false);
      const avatarUrl = await getAvatarUrl(env, one, u.id);
      currentUser = { id: u.id, account_id: u.id, username: u.username, email: u.email, avatar_url: avatarUrl, csrf: u.csrf_token };
      const c = await one(env, 'SELECT scope FROM polaris_oauth_consents WHERE user_id=? AND client_id=?', u.id, app.client_id);
      if (c) {
        const granted = new Set(c.scope.split(/\s+/));
        alreadyConsented = scopes.every((s) => granted.has(s));
      }
    } catch {}

    const rep = await computeEffectiveReputation(env, one, run, currentUser?.id || null, ip);
    const botMode = app.bot_protection || 'auto';
    const minRep = Number(app.min_reputation ?? 30);
    const requireHuman = botMode === 'always' || (botMode === 'auto' && rep.score < 75);
    let blockedReason = '';
    if (country && blkCountries.includes(country)) blockedReason = `你所在的地区（${country}）已被该应用限制访问。`;
    else if (ipMatchesList(ip, blkIps)) blockedReason = '你当前的网络 IP 已被该应用加入黑名单。';

    return jsonResp({
      ok: true,
      app: {
        client_id: app.client_id,
        name: app.name,
        description: app.description,
        homepage_url: app.homepage_url,
        app_type: app.app_type,
        bot_protection: botMode,
        min_reputation: minRep,
        strict_env_check: app.strict_env_check !== 0
      },
      redirect_uri: redirectUri,
      scopes,
      already_consented: alreadyConsented,
      require_human: requireHuman,
      blocked_reason: blockedReason || null,
      country: country || null,
      reputation: { score: rep.score, trust_level: rep.trust_level, trust_label: rep.trust_label },
      user: currentUser
    });
  }

  if (path === '/api/id/oauth/approve' && request.method === 'POST') {
    const user = await webUser(request, env, true, false, false);
    const data = await body(request);
    const clientId = String(data.client_id || '').trim();
    const redirectUri = String(data.redirect_uri || '').trim();
    const state = typeof data.state === 'string' ? data.state.slice(0, 512) : '';
    const nonce = typeof data.nonce === 'string' ? data.nonce.slice(0, 256) : '';
    const codeChallenge = typeof data.code_challenge === 'string' ? data.code_challenge.trim().slice(0, 128) : '';
    const codeChallengeMethod = String(data.code_challenge_method || "S256").toUpperCase();
    if (codeChallengeMethod !== "S256" || !/^[A-Za-z0-9_-]{43}$/.test(codeChallenge)) fail(400,"S256 PKCE is required.");
    const ip = request.headers.get('CF-Connecting-IP') || '';
    const country = extractCountry(request);

    const app = await one(env, 'SELECT * FROM polaris_oauth_apps WHERE client_id=?', clientId);
    if (!app) fail(404, '应用不存在。');
    let redirects = [], blkCountries = [], blkIps = [];
    try { redirects = JSON.parse(app.redirect_uris || '[]'); } catch {}
    try { blkCountries = JSON.parse(app.blocked_countries || '[]'); } catch {}
    try { blkIps = JSON.parse(app.blocked_ips || '[]'); } catch {}
    if (!redirects.includes(redirectUri)) {
      await recordAudit(env, run, app.client_id, user.id, 'authorize', 'failure', 'redirect_uri 不在白名单', request);
      fail(400, 'redirect_uri 不在允许列表中。');
    }

    const rep = await computeEffectiveReputation(env, one, run, user.id, ip);
    const riskInfo = await evaluateRiskSignals(request, env, one, user.id, data.env_signals, rep);

    if (country && blkCountries.includes(country)) {
      await recordAudit(env, run, app.client_id, user.id, 'authorize', 'blocked', `地区黑名单拦截 (${country})`, request, rep.score, [...riskInfo.flags, 'country_blocked']);
      fail(403, `当前地区（${country}）已被该应用限制访问。`);
    }
    if (ipMatchesList(ip, blkIps)) {
      await recordAudit(env, run, app.client_id, user.id, 'authorize', 'blocked', `IP 黑名单拦截 (${ip})`, request, rep.score, [...riskInfo.flags, 'ip_blocked']);
      fail(403, '当前 IP 地址已被该应用加入黑名单。');
    }

    const strictEnv = app.strict_env_check !== 0;
    const criticalAuto = riskInfo.flags.includes('webdriver_detected') || riskInfo.flags.includes('automation_ua') || riskInfo.flags.includes('headless_env');
    if (strictEnv && (criticalAuto || riskInfo.risk_level === 'critical')) {
      await adjustReputation(env, one, run, 'ip:' + (ip || 'unknown'), -12, 'bot_fail', 80);
      await recordAudit(env, run, app.client_id, user.id, 'env_check', 'blocked', `环境风控拦截 (${riskInfo.flags.join(',')})`, request, rep.score, riskInfo.flags);
      fail(403, '检测到高风险自动化或异常运行环境，授权已被安全风控拦截。');
    }

    const minRep = Number(app.min_reputation ?? 30);
    if (rep.score < minRep) {
      await recordAudit(env, run, app.client_id, user.id, 'authorize', 'blocked', `信誉分不足 (${rep.score} < ${minRep})`, request, rep.score, riskInfo.flags);
      fail(403, `当前账号信誉分（${rep.score}）低于该应用的最低要求（${minRep}），请开启 2FA 或绑定 Passkey 提升信誉分。`);
    }

    const botMode = app.bot_protection || 'auto';
    const requireHuman = botMode === 'always' || (botMode === 'auto' && (rep.score < 75 || riskInfo.risk_level === 'high'));
    if (requireHuman) {
      const okHuman = await consumeHumanToken(env, one, run, data.human_token, ip);
      if (!okHuman) {
        await recordAudit(env, run, app.client_id, user.id, 'bot_check', 'blocked', '未通过人机验证', request, rep.score, riskInfo.flags);
        fail(403, '请先完成人机验证后再授权。');
      }
    }

    const scopes = normalizeScopes(data.scope, app.scopes);
    const code = 'pl_code_' + randToken(32);
    const now = nowSec();
    await run(
      env,
      `INSERT INTO polaris_oauth_codes(code_hash, client_id, user_id, redirect_uri, scope, nonce, code_challenge, code_challenge_method, auth_methods, expires_at)
       VALUES(?,?,?,?,?,?,?,?,?,?)`,
      sha256Hex(code), app.client_id, user.id, redirectUri, scopes.join(' '),
      nonce || null, codeChallenge, "S256",
      JSON.stringify(['pwd']), now + 300
    );
    await run(
      env,
      `INSERT INTO polaris_oauth_consents(user_id, client_id, scope, granted_at, updated_at)
       VALUES(?,?,?,?,?)
       ON CONFLICT(user_id, client_id) DO UPDATE SET scope=excluded.scope, updated_at=excluded.updated_at`,
      user.id, app.client_id, scopes.join(' '), now, now
    );
    await adjustReputation(env, one, run, 'user:' + user.id, 1, 'success', 75);
    await recordAudit(env, run, app.client_id, user.id, 'authorize', 'success', `授权通过 (风险: ${riskInfo.risk_level})`, request, rep.score, riskInfo.flags);
    await logEvent(env, run, user.id, 'oauth_authorize', 'oauth2', request, `授权应用 ${app.name} (${app.client_id})`);

    const target = new URL(redirectUri);
    target.searchParams.set('code', code);
    if (state) target.searchParams.set('state', state);
    return jsonResp({
      ok: true,
      code,
      state,
      redirect_to: target.toString(),
      target_origin: target.origin
    });
  }

  if (path === '/api/id/oauth/consents/revoke' && request.method === 'POST') {
    const user = await webUser(request, env, true, false, false);
    const data = await body(request);
    const clientId = String(data.client_id || '').trim();
    if (!clientId) fail(400, '缺少 client_id。');
    await run(env, 'DELETE FROM polaris_oauth_consents WHERE user_id=? AND client_id=?', user.id, clientId);
    await run(env, 'UPDATE polaris_oauth_tokens SET revoked_at=? WHERE user_id=? AND client_id=? AND revoked_at IS NULL', nowSec(), user.id, clientId);
    await logEvent(env, run, user.id, 'oauth_revoke', 'oauth2', request, `撤销应用授权 ${clientId}`);
    return jsonResp({ ok: true });
  }

  // =========================================================================
  // 5.5 Subscription Activation Links (/api/id/subscribe/...)
  // =========================================================================
  // =========================================================================
  // 6. Developer Center API (/api/id/dev/...)
  // =========================================================================
  if (path.startsWith('/api/id/dev/')) {
    const mutation = request.method === 'POST';
    const user = await webUser(request, env, mutation, false, false);

    if (path === '/api/id/dev/apps' && request.method === 'GET') {
      const since24h = nowSec() - 86400;
      const rows = await many(
        env,
        `SELECT a.client_id, a.name, a.description, a.homepage_url, a.redirect_uris, a.allowed_origins,
                a.app_type, a.secret_prefix, a.scopes, a.bot_protection, a.min_reputation,
                a.blocked_countries, a.blocked_ips, a.strict_env_check, a.created_at, a.updated_at,
                (SELECT COUNT(*) FROM polaris_oauth_consents c WHERE c.client_id = a.client_id) AS authorized_users,
                (SELECT COUNT(*) FROM polaris_oauth_audit au WHERE au.client_id = a.client_id) AS total_verifications,
                (SELECT COUNT(*) FROM polaris_oauth_audit au WHERE au.client_id = a.client_id AND au.outcome = 'success') AS success_verifications,
                (SELECT COUNT(*) FROM polaris_oauth_audit au WHERE au.client_id = a.client_id AND au.outcome = 'failure') AS failure_verifications,
                (SELECT COUNT(*) FROM polaris_oauth_audit au WHERE au.client_id = a.client_id AND au.outcome = 'blocked') AS blocked_verifications,
                (SELECT COUNT(*) FROM polaris_oauth_audit au WHERE au.client_id = a.client_id AND au.created_at >= ?) AS last_24h_verifications
         FROM polaris_oauth_apps a WHERE a.owner_id=? ORDER BY a.created_at DESC`,
        since24h, user.id
      );
      const apps = rows.map((r) => {
        const total = Number(r.total_verifications || 0);
        const success = Number(r.success_verifications || 0);
        const failure = Number(r.failure_verifications || 0);
        const blocked = Number(r.blocked_verifications || 0);
        return {
          client_id: r.client_id,
          name: r.name,
          description: r.description,
          homepage_url: r.homepage_url,
          redirect_uris: JSON.parse(r.redirect_uris || '[]'),
          allowed_origins: JSON.parse(r.allowed_origins || '[]'),
          app_type: r.app_type,
          secret_prefix: r.secret_prefix,
          scopes: r.scopes.split(/\s+/).filter(Boolean),
          bot_protection: r.bot_protection || 'auto',
          min_reputation: Number(r.min_reputation ?? 30),
          blocked_countries: JSON.parse(r.blocked_countries || '[]'),
          blocked_ips: JSON.parse(r.blocked_ips || '[]'),
          strict_env_check: r.strict_env_check !== 0,
          authorized_users: Number(r.authorized_users || 0),
          created_at: r.created_at,
          updated_at: r.updated_at,
          stats: {
            total,
            success,
            failure,
            blocked,
            last_24h: Number(r.last_24h_verifications || 0),
            success_rate: total > 0 ? Math.round((success / total) * 100) : 100
          }
        };
      });
      const quota = await getAccountQuota(env, one, user.id);
      return jsonResp({ ok: true, quota, apps });
    }

    if (path === '/api/id/dev/apps/logs' && request.method === 'GET') {
      const url = new URL(request.url);
      const clientId = String(url.searchParams.get('client_id') || '').trim();
      const app = await one(env, 'SELECT client_id FROM polaris_oauth_apps WHERE client_id=? AND owner_id=?', clientId, user.id);
      if (!app) fail(404, '应用不存在或无权查看。');
      const logs = await many(
        env,
        `SELECT au.id, au.stage, au.outcome, au.reason, au.ip, au.country, au.risk_flags, au.reputation_score, au.created_at, u.username
         FROM polaris_oauth_audit au LEFT JOIN users u ON u.id = au.user_id
         WHERE au.client_id=? ORDER BY au.id DESC LIMIT 30`,
        clientId
      );
      return jsonResp({
        ok: true,
        logs: logs.map((l) => ({ ...l, risk_flags: (() => { try { return JSON.parse(l.risk_flags || '[]'); } catch { return []; } })() }))
      });
    }

    if (path === '/api/id/dev/apps/security' && mutation) {
      const data = await body(request);
      const clientId = String(data.client_id || '').trim();
      const app = await one(env, 'SELECT client_id FROM polaris_oauth_apps WHERE client_id=? AND owner_id=?', clientId, user.id);
      if (!app) fail(404, '应用不存在或无权操作。');
      const botProtection = ['auto', 'always', 'off'].includes(data.bot_protection) ? data.bot_protection : 'auto';
      const minReputation = clampScore(data.min_reputation ?? 30);
      const blockedCountries = parseCountryList(data.blocked_countries);
      const blockedIps = parseIpList(data.blocked_ips);
      const strictEnvCheck = data.strict_env_check !== false ? 1 : 0;
      await run(
        env,
        'UPDATE polaris_oauth_apps SET bot_protection=?, min_reputation=?, blocked_countries=?, blocked_ips=?, strict_env_check=?, updated_at=? WHERE client_id=? AND owner_id=?',
        botProtection, minReputation, JSON.stringify(blockedCountries), JSON.stringify(blockedIps), strictEnvCheck, nowSec(), clientId, user.id
      );
      return jsonResp({
        ok: true,
        bot_protection: botProtection,
        min_reputation: minReputation,
        blocked_countries: blockedCountries,
        blocked_ips: blockedIps,
        strict_env_check: strictEnvCheck === 1
      });
    }

    if (path === '/api/id/dev/apps' && mutation) {
      await rate(env, request, 'dev-app-create', 15, 3600, user.id);
      const quota = await getAccountQuota(env, one, user.id);
      if (quota.max_apps > 0 && quota.apps_used >= quota.max_apps) {
        fail(409, `当前订阅档位（${quota.tier}）最多可创建 ${quota.max_apps} 个应用，请通过 PolarisAuth 订阅激活链接提升配额上限。`);
      }

      const data = await body(request);
      const name = String(data.name || '').trim().slice(0, 64);
      const description = String(data.description || '').trim().slice(0, 240);
      const homepageUrl = String(data.homepage_url || '').trim().slice(0, 256);
      const appType = ['web', 'spa', 'native'].includes(data.app_type) ? data.app_type : 'web';
      const botProtection = ['auto', 'always', 'off'].includes(data.bot_protection) ? data.bot_protection : 'auto';
      const minReputation = clampScore(data.min_reputation ?? 30);
      const redirectUris = parseRedirectList(data.redirect_uris);
      if (!name || name.length < 2) fail(400, '应用名称至少 2 个字符。');
      if (homepageUrl && !validHttpUrl(homepageUrl, true)) fail(400, '主页 URL 格式无效（需 https:// 或 http://localhost）。');
      if (!redirectUris.length) fail(400, '请至少配置一个有效的回调地址（Redirect URI）。');

      const scopes = normalizeScopes(Array.isArray(data.scopes) ? data.scopes.join(' ') : data.scopes || 'openid profile email offline_access');
      const clientId = 'pl_app_' + randHex(12);
      const clientSecret = 'pl_sec_' + randToken(30);
      const secretHash = hmacHex(env.AUTH_SECRET, `oauth-secret|${clientId}|${clientSecret}`);
      const secretPrefix = clientSecret.slice(0, 12) + '••••';
      const now = nowSec();

      await run(
        env,
        `INSERT INTO polaris_oauth_apps(client_id, owner_id, name, description, homepage_url, redirect_uris, allowed_origins, app_type, secret_hash, secret_prefix, scopes, bot_protection, min_reputation, created_at, updated_at)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        clientId, user.id, name, description, homepageUrl,
        JSON.stringify(redirectUris), JSON.stringify(parseRedirectList(data.allowed_origins)),
        appType, secretHash, secretPrefix, scopes.join(' '), botProtection, minReputation, now, now
      );
      await logEvent(env, run, user.id, 'dev_app_create', 'developer', request, `创建 OAuth 应用 ${name} (${clientId})`);

      return jsonResp({
        ok: true,
        app: {
          client_id: clientId,
          client_secret: clientSecret,
          secret_prefix: secretPrefix,
          name, description, homepage_url: homepageUrl,
          redirect_uris: redirectUris,
          app_type: appType,
          bot_protection: botProtection,
          min_reputation: minReputation,
          scopes,
          created_at: now
        }
      }, 201);
    }

    if (path === '/api/id/dev/apps/update' && mutation) {
      const data = await body(request);
      const clientId = String(data.client_id || '').trim();
      const app = await one(env, 'SELECT * FROM polaris_oauth_apps WHERE client_id=? AND owner_id=?', clientId, user.id);
      if (!app) fail(404, '应用不存在或无权操作。');

      const name = String(data.name || app.name).trim().slice(0, 64);
      const description = String(data.description ?? app.description).trim().slice(0, 240);
      const homepageUrl = String(data.homepage_url ?? app.homepage_url).trim().slice(0, 256);
      const appType = ['web', 'spa', 'native'].includes(data.app_type) ? data.app_type : app.app_type;
      const redirectUris = parseRedirectList(data.redirect_uris);
      if (!name || name.length < 2) fail(400, '应用名称至少 2 个字符。');
      if (homepageUrl && !validHttpUrl(homepageUrl, true)) fail(400, '主页 URL 格式无效。');
      if (!redirectUris.length) fail(400, '请至少保留一个有效的回调地址。');
      const scopes = normalizeScopes(Array.isArray(data.scopes) ? data.scopes.join(' ') : data.scopes || app.scopes);

      await run(
        env,
        'UPDATE polaris_oauth_apps SET name=?, description=?, homepage_url=?, redirect_uris=?, app_type=?, scopes=?, updated_at=? WHERE client_id=? AND owner_id=?',
        name, description, homepageUrl, JSON.stringify(redirectUris), appType, scopes.join(' '), nowSec(), clientId, user.id
      );
      return jsonResp({ ok: true });
    }

    if (path === '/api/id/dev/apps/rotate-secret' && mutation) {
      const data = await body(request);
      const clientId = String(data.client_id || '').trim();
      const app = await one(env, 'SELECT * FROM polaris_oauth_apps WHERE client_id=? AND owner_id=?', clientId, user.id);
      if (!app) fail(404, '应用不存在或无权操作。');

      const clientSecret = 'pl_sec_' + randToken(30);
      const secretHash = hmacHex(env.AUTH_SECRET, `oauth-secret|${clientId}|${clientSecret}`);
      const secretPrefix = clientSecret.slice(0, 12) + '••••';
      await run(
        env,
        'UPDATE polaris_oauth_apps SET secret_hash=?, secret_prefix=?, updated_at=? WHERE client_id=? AND owner_id=?',
        secretHash, secretPrefix, nowSec(), clientId, user.id
      );
      await logEvent(env, run, user.id, 'dev_app_rotate', 'developer', request, `重置应用密钥 ${clientId}`);
      return jsonResp({ ok: true, client_id: clientId, client_secret: clientSecret, secret_prefix: secretPrefix });
    }

    if (path === '/api/id/dev/apps/delete' && mutation) {
      const data = await body(request);
      const clientId = String(data.client_id || '').trim();
      const res = await run(env, 'DELETE FROM polaris_oauth_apps WHERE client_id=? AND owner_id=?', clientId, user.id);
      if (res.meta.changes !== 1) fail(404, '应用不存在或无权删除。');
      await logEvent(env, run, user.id, 'dev_app_delete', 'developer', request, `删除 OAuth 应用 ${clientId}`);
      return jsonResp({ ok: true });
    }
  }

  return null;
}
