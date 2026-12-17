/*! Polaris验证服务 Quick Sign-In SDK v1.0 (http://localhost:8787) */
(function (global) {
  'use strict';

  const DEFAULT_ISSUER = 'http://localhost:8787';
  const STORAGE_KEY = 'polaris_oauth_pkce_v1';

  function base64url(bytes) {
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function randomString(byteLen) {
    const arr = new Uint8Array(byteLen || 32);
    global.crypto.getRandomValues(arr);
    return base64url(arr);
  }

  // Pure-JS SHA-256 fallback when window.crypto.subtle is unavailable (e.g. non-HTTPS origins)
  function sha256Fallback(bytes) {
    const K = [
      0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
      0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
      0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
      0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
      0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
      0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
      0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
      0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2
    ];
    let H = [0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19];
    const len = bytes.length;
    const bitLen = len * 8;
    const paddedLen = Math.ceil((len + 9) / 64) * 64;
    const msg = new Uint8Array(paddedLen);
    msg.set(bytes);
    msg[len] = 0x80;
    const dv = new DataView(msg.buffer);
    dv.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
    dv.setUint32(paddedLen - 4, bitLen >>> 0, false);
    const W = new Uint32Array(64);
    const rotr = (x, n) => (x >>> n) | (x << (32 - n));
    for (let off = 0; off < paddedLen; off += 64) {
      for (let i = 0; i < 16; i++) W[i] = dv.getUint32(off + i * 4, false);
      for (let i = 16; i < 64; i++) {
        const s0 = rotr(W[i - 15], 7) ^ rotr(W[i - 15], 18) ^ (W[i - 15] >>> 3);
        const s1 = rotr(W[i - 2], 17) ^ rotr(W[i - 2], 19) ^ (W[i - 2] >>> 10);
        W[i] = (W[i - 16] + s0 + W[i - 7] + s1) >>> 0;
      }
      let [a, b, c, d, e, f, g, h] = H;
      for (let i = 0; i < 64; i++) {
        const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
        const ch = (e & f) ^ (~e & g);
        const t1 = (h + S1 + ch + K[i] + W[i]) >>> 0;
        const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
        const maj = (a & b) ^ (a & c) ^ (b & c);
        const t2 = (S0 + maj) >>> 0;
        h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
      }
      H = [(H[0]+a)>>>0,(H[1]+b)>>>0,(H[2]+c)>>>0,(H[3]+d)>>>0,(H[4]+e)>>>0,(H[5]+f)>>>0,(H[6]+g)>>>0,(H[7]+h)>>>0];
    }
    const out = new Uint8Array(32);
    const odv = new DataView(out.buffer);
    for (let i = 0; i < 8; i++) odv.setUint32(i * 4, H[i], false);
    return out;
  }

  async function sha256B64Url(input) {
    const data = new TextEncoder().encode(input);
    if (global.crypto && global.crypto.subtle && typeof global.crypto.subtle.digest === 'function') {
      const hash = await global.crypto.subtle.digest('SHA-256', data);
      return base64url(new Uint8Array(hash));
    }
    return base64url(sha256Fallback(data));
  }

  function decodeJwtPayload(jwt) {
    try {
      const part = String(jwt || '').split('.')[1];
      if (!part) return null;
      const b64 = part.replace(/-/g, '+').replace(/_/g, '/');
      const json = decodeURIComponent(atob(b64).split('').map((c) => '%' + ('00' + c.charCodeAt(0).toString(16)).slice(-2)).join(''));
      return JSON.parse(json);
    } catch { return null; }
  }


  // --- Storage / sandbox helpers -------------------------------------------------
  // Pages such as Polaris Pages run inside a CSP sandbox without allow-same-origin:
  // sessionStorage throws SecurityError and window.open popups are blocked.
  const BRIDGE_PATH = '/sdk/sandbox-bridge';
  const BRIDGE_STORE = 'polaris_oauth_bridge_v1';
  const RESULT_KEY = 'polaris_auth_result';
  const FORWARD_KEY = 'polaris_auth_bridge';

  function safeSession() {
    try {
      const st = global.sessionStorage;
      const probe = '__polaris_probe__';
      st.setItem(probe, '1');
      st.removeItem(probe);
      return st;
    } catch { return null; }
  }

  function b64urlEncodeText(text) {
    return base64url(new TextEncoder().encode(text));
  }

  function b64urlDecodeText(str) {
    const b64 = String(str).replace(/-/g, '+').replace(/_/g, '/');
    const bin = atob(b64 + '==='.slice((b64.length + 3) % 4));
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    return new TextDecoder().decode(bytes);
  }

  function randomState() {
    return randomString(18);
  }

  async function buildAuthorizeUrl(opts) {
    const issuer = (opts.issuer || DEFAULT_ISSUER).replace(/\/$/, '');
    if (!opts.clientId) throw new Error('PolarisAuth: clientId is required');
    const redirectUri = opts.redirectUri || (global.location.origin + global.location.pathname);
    const scope = opts.scope || 'openid profile email';
    const state = opts.state || randomState();
    const nonce = opts.nonce || randomString(18);
    const verifier = randomString(32);
    const challenge = await sha256B64Url(verifier);

    const url = new URL(issuer + '/oauth/authorize');
    url.searchParams.set('client_id', opts.clientId);
    url.searchParams.set('redirect_uri', redirectUri);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('scope', scope);
    url.searchParams.set('state', state);
    url.searchParams.set('nonce', nonce);
    url.searchParams.set('code_challenge', challenge);
    url.searchParams.set('code_challenge_method', 'S256');
    if (opts.prompt) url.searchParams.set('prompt', opts.prompt);
    if (opts.loginHint) url.searchParams.set('login_hint', opts.loginHint);
    if (opts.display) url.searchParams.set('display', opts.display);

    return { url: url.toString(), state, nonce, verifier, redirectUri, issuer };
  }

  async function exchangeCode(opts) {
    const issuer = (opts.issuer || DEFAULT_ISSUER).replace(/\/$/, '');
    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: opts.clientId,
      code: opts.code,
      redirect_uri: opts.redirectUri,
      code_verifier: opts.verifier
    });
    const resp = await fetch(issuer + '/oauth/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString()
    });
    const tokens = await resp.json();
    if (!resp.ok) throw new Error(tokens.error_description || tokens.error || 'Token exchange failed');
    let user = decodeJwtPayload(tokens.id_token);
    if (tokens.access_token) {
      try {
        const ui = await fetch(issuer + '/oauth/userinfo', {
          headers: { Authorization: 'Bearer ' + tokens.access_token }
        });
        if (ui.ok) user = await ui.json();
      } catch {}
    }
    return { ...tokens, user, id_token_claims: decodeJwtPayload(tokens.id_token) };
  }


  function bridgeStartUrl(opts, built, returnTo) {
    const u = new URL(built.issuer + BRIDGE_PATH);
    u.searchParams.set('client_id', opts.clientId);
    u.searchParams.set('redirect_uri', built.redirectUri);
    u.searchParams.set('scope', opts.scope || 'openid profile email');
    u.searchParams.set('return_to', returnTo);
    if (opts.prompt) u.searchParams.set('prompt', opts.prompt);
    if (opts.loginHint) u.searchParams.set('login_hint', opts.loginHint);
    return u.toString();
  }

  function currentPageUrl() {
    const u = new URL(global.location.href);
    u.hash = '';
    return u.toString();
  }

  async function signIn(opts) {
    const store = safeSession();
    if (!store) {
      // Sandboxed document without storage: delegate PKCE/state handling to the issuer bridge.
      if (!opts.clientId) throw new Error('PolarisAuth: clientId is required');
      const issuer = (opts.issuer || DEFAULT_ISSUER).replace(/\/$/, '');
      const redirectUri = opts.redirectUri || (global.location.origin + global.location.pathname);
      global.location.assign(bridgeStartUrl(opts, { issuer, redirectUri }, currentPageUrl()));
      return;
    }
    const built = await buildAuthorizeUrl({ ...opts, display: 'page' });
    store.setItem(STORAGE_KEY, JSON.stringify({
      clientId: opts.clientId,
      redirectUri: built.redirectUri,
      state: built.state,
      verifier: built.verifier,
      issuer: built.issuer
    }));
    global.location.assign(built.url);
  }

  function stripCallbackParams() {
    try {
      const u = new URL(global.location.href);
      ['code', 'state', 'error', 'error_description'].forEach((k) => u.searchParams.delete(k));
      const hp = new URLSearchParams(u.hash.replace(/^#/, ''));
      hp.delete(RESULT_KEY);
      const rest = hp.toString();
      global.history.replaceState(global.history.state, '', u.pathname + u.search + (rest ? '#' + rest : ''));
    } catch {}
  }


  async function handleCallback() {
    const params = new URLSearchParams(global.location.search);
    const hashParams = new URLSearchParams(String(global.location.hash || '').replace(/^#/, ''));
    const store = safeSession();

    if (!store) {
      // Sandboxed document: the issuer bridge hands the result back in the URL fragment.
      const packed = hashParams.get(RESULT_KEY);
      if (packed) {
        let payload;
        try { payload = JSON.parse(b64urlDecodeText(packed)); } catch { throw new Error('Invalid Polaris login result'); }
        stripCallbackParams();
        if (payload.error) throw new Error(payload.error_description || payload.error);
        return payload.result || null;
      }
      const error = params.get('error');
      const code = params.get('code');
      if (!code && !error) return null;
      // Returned from the authorization server: forward code + state to the bridge,
      // which holds the PKCE verifier and the expected state.
      const issuer = DEFAULT_ISSUER;
      const fwd = new URLSearchParams();
      fwd.set('forward', currentPageUrl());
      if (code) fwd.set('code', code);
      if (params.get('state')) fwd.set('state', params.get('state'));
      if (error) fwd.set('error', error);
      if (params.get('error_description')) fwd.set('error_description', params.get('error_description'));
      global.location.replace(issuer + BRIDGE_PATH + '#' + FORWARD_KEY + '=' + b64urlEncodeText(fwd.toString()));
      return new Promise(() => {});
    }

    const error = params.get('error');
    if (error) throw new Error(params.get('error_description') || error);
    const code = params.get('code');
    const state = params.get('state');
    if (!code) return null;
    const savedRaw = store.getItem(STORAGE_KEY);
    if (!savedRaw) throw new Error('Missing PKCE session state');
    const saved = JSON.parse(savedRaw);
    store.removeItem(STORAGE_KEY);
    if (saved.state && state !== saved.state) throw new Error('OAuth state mismatch');
    return exchangeCode({
      issuer: saved.issuer,
      clientId: saved.clientId,
      redirectUri: saved.redirectUri,
      code,
      verifier: saved.verifier
    });
  }

  async function signInPopup(opts) {
    const built = await buildAuthorizeUrl({ ...opts, display: 'popup' });
    const w = 460, h = 680;
    const left = Math.max(0, Math.round(global.screenX + (global.outerWidth - w) / 2));
    const top = Math.max(0, Math.round(global.screenY + (global.outerHeight - h) / 2));
    const popup = global.open(built.url, 'polaris_oauth_popup', `width=${w},height=${h},left=${left},top=${top},resizable=yes,scrollbars=yes`);
    if (!popup) {
      // Popup blocked (e.g. sandboxed Pages without allow-popups): fall back to redirect login.
      return signIn(opts);
    }

    return new Promise((resolve, reject) => {
      const issuerOrigin = new URL(built.issuer).origin;
      let settled = false;
      const cleanup = () => {
        global.removeEventListener('message', onMessage);
        clearInterval(timer);
      };
      const onMessage = async (ev) => {
        if (ev.origin !== issuerOrigin) return;
        const msg = ev.data;
        if (!msg || msg.type !== 'polaris-oauth-result') return;
        settled = true;
        cleanup();
        try { popup.close(); } catch {}
        if (msg.error) return reject(new Error(msg.error_description || msg.error));
        if (msg.state && msg.state !== built.state) return reject(new Error('OAuth state mismatch'));
        if (opts.exchangeToken === false) return resolve({ code: msg.code, state: msg.state, code_verifier: built.verifier });
        try {
          const result = await exchangeCode({
            issuer: built.issuer,
            clientId: opts.clientId,
            redirectUri: built.redirectUri,
            code: msg.code,
            verifier: built.verifier
          });
          resolve(result);
        } catch (err) { reject(err); }
      };
      global.addEventListener('message', onMessage);
      const timer = setInterval(() => {
        if (!settled && popup.closed) {
          settled = true;
          cleanup();
          reject(new Error('用户取消了登录'));
        }
      }, 400);
    });
  }


  // --- Issuer-side bridge for sandboxed apps (/sdk/sandbox-bridge on auth.polarise.lol) -----
  // The bridge page is a normal first-party page on the issuer, so it can keep the PKCE
  // verifier and state in sessionStorage on behalf of a sandboxed app.
  function isHttpUrl(value) {
    try {
      const u = new URL(value);
      return u.protocol === 'https:' || u.protocol === 'http:';
    } catch { return false; }
  }

  function sameTarget(a, b) {
    try {
      const ua = new URL(a), ub = new URL(b);
      ua.hash = ''; ub.hash = '';
      ['code', 'state', 'error', 'error_description'].forEach((k) => { ua.searchParams.delete(k); ub.searchParams.delete(k); });
      return ua.toString() === ub.toString();
    } catch { return false; }
  }

  function bridgeStatus(text, isError) {
    const el = document.getElementById('bridge-status');
    if (el) { el.textContent = text; if (isError) el.style.color = '#c0392b'; }
  }

  function bridgeReturn(target, payload) {
    const u = new URL(target);
    const hp = new URLSearchParams(u.hash.replace(/^#/, ''));
    hp.set(RESULT_KEY, b64urlEncodeText(JSON.stringify(payload)));
    u.hash = hp.toString();
    global.location.replace(u.toString());
  }

  async function runSandboxBridge() {
    const q = new URLSearchParams(global.location.search);
    const hashParams = new URLSearchParams(String(global.location.hash || '').replace(/^#/, ''));
    const issuer = global.location.origin;
    let store;
    try { store = global.sessionStorage; } catch { store = null; }
    if (!store) return bridgeStatus('浏览器无法保存登录状态，请允许本站存储后重试。', true);

    const fwdPacked = hashParams.get(FORWARD_KEY);
    if (fwdPacked) {
      let f;
      try { f = new URLSearchParams(b64urlDecodeText(fwdPacked)); } catch { return bridgeStatus('登录回调数据无效，请返回应用重新登录。', true); }
      const forward = f.get('forward') || '';
      let saved = null;
      try { saved = JSON.parse(store.getItem(BRIDGE_STORE) || 'null'); } catch {}
      store.removeItem(BRIDGE_STORE);
      if (!isHttpUrl(forward)) return bridgeStatus('登录回调地址无效。', true);
      if (!saved || !saved.verifier || !saved.state) return bridgeReturn(forward, { error: 'missing_session', error_description: '登录会话已失效，请重新登录。' });
      if (!sameTarget(forward, saved.returnTo)) return bridgeReturn(saved.returnTo, { error: 'invalid_return', error_description: '登录回调地址与发起登录的页面不一致。' });
      if (f.get('error')) return bridgeReturn(saved.returnTo, { error: f.get('error'), error_description: f.get('error_description') || f.get('error'), state: f.get('state') || '' });
      if (f.get('state') !== saved.state) return bridgeReturn(saved.returnTo, { error: 'state_mismatch', error_description: 'OAuth state mismatch' });
      const code = f.get('code');
      if (!code) return bridgeReturn(saved.returnTo, { error: 'missing_code', error_description: '缺少授权码。' });
      try {
        bridgeStatus('正在完成登录…');
        const result = await exchangeCode({ issuer, clientId: saved.clientId, redirectUri: saved.redirectUri, code, verifier: saved.verifier });
        return bridgeReturn(saved.returnTo, { result, state: saved.state });
      } catch (err) {
        return bridgeReturn(saved.returnTo, { error: 'token_exchange_failed', error_description: err.message || 'Token exchange failed' });
      }
    }

    const clientId = q.get('client_id') || '';
    const redirectUri = q.get('redirect_uri') || '';
    const returnTo = q.get('return_to') || '';
    if (!clientId || !isHttpUrl(redirectUri) || !isHttpUrl(returnTo) || !sameTarget(returnTo, redirectUri)) {
      return bridgeStatus('登录请求参数无效（client_id / redirect_uri / return_to）。', true);
    }
    const built = await buildAuthorizeUrl({
      issuer,
      clientId,
      redirectUri,
      scope: q.get('scope') || undefined,
      prompt: q.get('prompt') || undefined,
      loginHint: q.get('login_hint') || undefined,
      display: 'page'
    });
    store.setItem(BRIDGE_STORE, JSON.stringify({
      clientId,
      redirectUri: built.redirectUri,
      returnTo,
      state: built.state,
      verifier: built.verifier,
      created: Date.now()
    }));
    bridgeStatus('正在跳转到 Polaris 登录…');
    global.location.replace(built.url);
  }

  function renderButton(container, opts) {
    const el = typeof container === 'string' ? document.querySelector(container) : container;
    if (!el) return null;
    const theme = opts.theme || 'light';
    const text = opts.text || '使用 Polaris 账号登录';
    const mode = opts.mode || 'popup';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.style.cssText = [
      'display:inline-flex;align-items:center;justify-content:center;gap:10px;',
      'height:42px;padding:0 18px;border-radius:8px;cursor:pointer;',
      'font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;',
      'font-size:14px;font-weight:600;transition:all .15s ease;',
      theme === 'dark'
        ? 'background:#0f172a;color:#f8fafc;border:1px solid #334155;'
        : 'background:#ffffff;color:#0f172a;border:1px solid #cbd5e1;box-shadow:0 1px 2px rgba(15,23,42,.06);'
    ].join('');
    btn.textContent = text;
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      try {
        if (mode === 'redirect') {
          await signIn(opts);
        } else {
          const res = await signInPopup(opts);
          if (typeof opts.onSuccess === 'function') opts.onSuccess(res);
        }
      } catch (err) {
        if (typeof opts.onError === 'function') opts.onError(err);
      } finally {
        btn.disabled = false;
      }
    });
    el.innerHTML = '';
    el.appendChild(btn);
    return btn;
  }

  function autoInit() {
    const nodes = document.querySelectorAll('.polaris-signin-btn[data-client-id]');
    nodes.forEach((node) => {
      if (node.dataset.polarisMounted) return;
      node.dataset.polarisMounted = '1';
      renderButton(node, {
        clientId: node.dataset.clientId,
        redirectUri: node.dataset.redirectUri,
        scope: node.dataset.scope,
        theme: node.dataset.theme,
        text: node.dataset.text,
        mode: node.dataset.mode || 'popup',
        onSuccess: (res) => {
          const fn = node.dataset.onSuccess && global[node.dataset.onSuccess];
          if (typeof fn === 'function') fn(res);
          node.dispatchEvent(new CustomEvent('polaris:signin', { detail: res, bubbles: true }));
        },
        onError: (err) => {
          const fn = node.dataset.onError && global[node.dataset.onError];
          if (typeof fn === 'function') fn(err);
          node.dispatchEvent(new CustomEvent('polaris:error', { detail: err, bubbles: true }));
        }
      });
    });
  }

  if (typeof document !== 'undefined' && global.location && global.location.pathname === BRIDGE_PATH && global.location.origin === new URL(DEFAULT_ISSUER).origin) {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => { runSandboxBridge().catch((e) => bridgeStatus('登录失败：' + e.message, true)); });
    else runSandboxBridge().catch((e) => bridgeStatus('登录失败：' + e.message, true));
  } else if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', autoInit);
    else autoInit();
  }

  global.PolarisAuth = {
    version: '1.0.0',
    issuer: DEFAULT_ISSUER,
    signIn,
    signInPopup,
    handleCallback,
    renderButton,
    decodeJwtPayload
  };
})(window);
