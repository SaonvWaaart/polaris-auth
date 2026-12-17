(() => {
  'use strict';

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
  const fmtTime = (ts) => ts ? new Date(ts * 1000).toLocaleString('zh-CN', { hour12: false }) : '—';

  // Automatic Sky & Light/Dark Theme Engine (based on local time, browser prefers-color-scheme, and URL params)
  function initAutoSkyTheme() {
    const mqDark = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
    const validSkies = new Set(['dawn', 'morning', 'noon', 'afternoon', 'dusk', 'night']);

    function skyForHour(h) {
      if (h >= 5 && h < 8) return 'dawn';       // 凌晨：日出
      if (h >= 8 && h < 11) return 'morning';   // 上午：蓝天
      if (h >= 11 && h < 15) return 'noon';     // 中午：大太阳
      if (h >= 15 && h < 18) return 'afternoon';// 下午：黄昏
      if (h >= 18 && h < 21) return 'dusk';     // 傍晚：蓝粉 (#FAEBEF + #8BBEE8)
      return 'night';                           // 夜晚：紫色
    }

    function apply() {
      const q = new URLSearchParams(location.search);
      const paramSky = (q.get('sky') || '').toLowerCase();
      const paramHour = q.has('hour') ? Number(q.get('hour')) : NaN;
      const paramMode = (q.get('color_scheme') || q.get('theme') || '').toLowerCase();

      const hour = Number.isFinite(paramHour) && paramHour >= 0 && paramHour <= 23
        ? Math.floor(paramHour)
        : new Date().getHours();
      const sky = validSkies.has(paramSky) ? paramSky : skyForHour(hour);

      let mode = 'light';
      if (paramMode === 'dark' || paramMode === 'light') {
        mode = paramMode;
      } else if (mqDark && mqDark.matches) {
        mode = 'dark';
      } else {
        mode = 'light';
      }

      document.documentElement.setAttribute('data-sky', sky);
      document.documentElement.setAttribute('data-mode', mode);
    }

    apply();
    if (mqDark) {
      if (mqDark.addEventListener) mqDark.addEventListener('change', apply);
      else if (mqDark.addListener) mqDark.addListener(apply);
    }
    setInterval(apply, 60000);
  }
  initAutoSkyTheme();

  let inflightCount = 0;
  let progressBar = null;
  function setGlobalLoading(delta) {
    inflightCount = Math.max(0, inflightCount + delta);
    if (!progressBar) {
      progressBar = document.createElement('div');
      progressBar.className = 'pl-top-progress';
      document.body.appendChild(progressBar);
    }
    progressBar.classList.toggle('active', inflightCount > 0);
  }

  function loaderHtml(text = '正在加载…', inline = false) {
    return `<div class="loader-wrap${inline ? ' inline' : ''}"><span class="spinner${inline ? ' spinner-sm' : ''}" aria-hidden="true"></span><span>${esc(text)}</span></div>`;
  }

  function enhanceSelects(root = document) {
    $$('select', root).forEach((sel) => {
      if (sel.dataset.plEnhanced) return;
      sel.dataset.plEnhanced = '1';
      const compact = sel.hasAttribute('data-sec-bot');
      const wrap = document.createElement('div');
      wrap.className = 'pl-select' + (compact ? ' compact' : '');
      sel.style.display = 'none';
      sel.parentNode.insertBefore(wrap, sel);
      wrap.appendChild(sel);

      const trigger = document.createElement('button');
      trigger.type = 'button';
      trigger.className = 'pl-select-trigger';
      trigger.setAttribute('aria-haspopup', 'listbox');
      trigger.setAttribute('aria-expanded', 'false');

      const menu = document.createElement('div');
      menu.className = 'pl-select-menu';
      menu.setAttribute('role', 'listbox');
      menu.hidden = true;

      const sync = () => {
        const current = sel.options[sel.selectedIndex];
        trigger.textContent = current ? current.textContent : '';
        menu.innerHTML = '';
        Array.from(sel.options).forEach((opt, idx) => {
          const item = document.createElement('button');
          item.type = 'button';
          item.className = 'pl-select-option';
          item.setAttribute('role', 'option');
          item.setAttribute('aria-selected', idx === sel.selectedIndex ? 'true' : 'false');
          item.textContent = opt.textContent;
          item.addEventListener('click', () => {
            sel.selectedIndex = idx;
            sel.dispatchEvent(new Event('change', { bubbles: true }));
            close();
            sync();
          });
          menu.appendChild(item);
        });
      };

      const close = () => {
        wrap.classList.remove('open');
        menu.hidden = true;
        trigger.setAttribute('aria-expanded', 'false');
      };
      const open = () => {
        $$('.pl-select.open').forEach((other) => {
          if (other !== wrap) {
            other.classList.remove('open');
            const m = other.querySelector('.pl-select-menu');
            if (m) m.hidden = true;
          }
        });
        wrap.classList.add('open');
        menu.hidden = false;
        trigger.setAttribute('aria-expanded', 'true');
      };

      trigger.addEventListener('click', (e) => {
        e.stopPropagation();
        if (menu.hidden) open(); else close();
      });
      document.addEventListener('click', (e) => { if (!wrap.contains(e.target)) close(); });
      document.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });

      wrap.appendChild(trigger);
      wrap.appendChild(menu);
      sync();
    });
  }

  async function api(url, opts = {}) {
    const headers = { ...(opts.headers || {}) };
    if (opts.body && typeof opts.body === 'object' && !(opts.body instanceof FormData)) {
      headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(opts.body);
    }
    setGlobalLoading(1);
    try {
      const resp = await fetch(url, { credentials: 'same-origin', ...opts, headers });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) throw new Error(data.error || data.error_description || data.message || `请求失败 (${resp.status})`);
      return data;
    } finally {
      setGlobalLoading(-1);
    }
  }

  function showNotice(el, msg, type = '') {
    if (!el) return;
    if (!msg) { el.hidden = true; el.textContent = ''; el.className = 'notice'; return; }
    el.hidden = false;
    el.textContent = msg;
    el.className = 'notice' + (type ? ' ' + type : '');
  }

  async function copyText(text, btn) {
    try {
      await navigator.clipboard.writeText(text);
      if (btn) {
        const old = btn.textContent;
        btn.textContent = '已复制';
        setTimeout(() => { btn.textContent = old; }, 1400);
      }
    } catch {}
  }


  // Site-styled modal dialogs replacing native window.confirm / window.prompt
  function uiDialog(opts) {
    return new Promise((resolve) => {
      const prevFocus = document.activeElement;
      const overlay = document.createElement('div');
      overlay.className = 'pl-dialog-overlay';
      const wantInput = !!opts.input;
      overlay.innerHTML = `
        <div class="pl-dialog" role="dialog" aria-modal="true" aria-labelledby="pl-dialog-title">
          <h2 id="pl-dialog-title" class="pl-dialog-title">${esc(opts.title || '请确认')}</h2>
          ${opts.message ? `<p class="pl-dialog-msg">${esc(opts.message)}</p>` : ''}
          ${wantInput ? `<div class="field pl-dialog-field"><label for="pl-dialog-input">${esc(opts.inputLabel || '')}</label><input id="pl-dialog-input" type="${opts.inputType || 'text'}" autocomplete="${opts.autocomplete || 'off'}"></div>` : ''}
          <div class="pl-dialog-error notice error" hidden></div>
          <div class="pl-dialog-actions">
            <button type="button" class="btn" data-pl-cancel>${esc(opts.cancelText || '取消')}</button>
            <button type="button" class="btn ${opts.danger ? 'btn-danger-solid' : 'btn-primary'}" data-pl-ok>${esc(opts.confirmText || '确认')}</button>
          </div>
        </div>`;
      document.body.appendChild(overlay);
      document.body.classList.add('pl-dialog-open');
      const input = overlay.querySelector('#pl-dialog-input');
      const errBox = overlay.querySelector('.pl-dialog-error');
      const okBtn = overlay.querySelector('[data-pl-ok]');
      const cancelBtn = overlay.querySelector('[data-pl-cancel]');
      let done = false;
      const close = (value) => {
        if (done) return;
        done = true;
        document.removeEventListener('keydown', onKey, true);
        overlay.remove();
        document.body.classList.remove('pl-dialog-open');
        try { prevFocus && prevFocus.focus && prevFocus.focus(); } catch {}
        resolve(value);
      };
      const cancelValue = wantInput ? null : false;
      const submit = () => {
        if (!wantInput) return close(true);
        const v = input.value;
        if (!v) { errBox.hidden = false; errBox.textContent = opts.inputRequiredMsg || '请填写后再确认。'; input.focus(); return; }
        close(v);
      };
      const onKey = (ev) => {
        if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); close(cancelValue); }
        else if (ev.key === 'Enter' && (wantInput || ev.target === okBtn)) { ev.preventDefault(); submit(); }
        else if (ev.key === 'Tab') {
          const f = [input, cancelBtn, okBtn].filter(Boolean);
          const i = f.indexOf(document.activeElement);
          ev.preventDefault();
          const next = ev.shiftKey ? (i <= 0 ? f.length - 1 : i - 1) : (i === f.length - 1 ? 0 : i + 1);
          f[next].focus();
        }
      };
      document.addEventListener('keydown', onKey, true);
      okBtn.addEventListener('click', submit);
      cancelBtn.addEventListener('click', () => close(cancelValue));
      overlay.addEventListener('mousedown', (ev) => { if (ev.target === overlay) close(cancelValue); });
      setTimeout(() => (input || (opts.danger ? cancelBtn : okBtn)).focus(), 0);
    });
  }
  const uiConfirm = (message, opts = {}) => uiDialog({ message, ...opts });
  const uiPrompt = (message, opts = {}) => uiDialog({ message, input: true, ...opts });

  function renderAvatar(user, large = false) {
    const cls = large ? 'avatar avatar-lg' : 'avatar';
    if (user?.avatar_url) {
      return `<div class="${cls}"><img src="${esc(user.avatar_url)}" alt="${esc(user.username || '头像')}"></div>`;
    }
    return `<div class="${cls}">${esc((user?.username || 'P')[0].toUpperCase())}</div>`;
  }

  function cropImageToDataUrl(file, size = 256) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('读取图片失败'));
      reader.onload = () => {
        const img = new Image();
        img.onerror = () => reject(new Error('无法解析该图片文件'));
        img.onload = () => {
          const side = Math.min(img.width, img.height);
          const sx = Math.floor((img.width - side) / 2);
          const sy = Math.floor((img.height - side) / 2);
          const canvas = document.createElement('canvas');
          canvas.width = size;
          canvas.height = size;
          const ctx = canvas.getContext('2d');
          ctx.drawImage(img, sx, sy, side, side, 0, 0, size, size);
          let out = canvas.toDataURL('image/webp', 0.88);
          if (!out.startsWith('data:image/webp')) out = canvas.toDataURL('image/png');
          resolve(out);
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }

  const SCOPE_LABELS = {
    openid: '验证你的 Polaris 唯一身份标识 (openid)',
    profile: '读取你的用户名与基础个人资料 (profile)',
    email: '读取你的电子邮箱地址与验证状态 (email)',
    offline_access: '在离线时保持登录授权 (refresh_token)'
  };

  function collectEnvSignals() {
    let webgl = '';
    try {
      const c = document.createElement('canvas');
      const gl = c.getContext('webgl') || c.getContext('experimental-webgl');
      if (gl) {
        const ext = gl.getExtension('WEBGL_debug_renderer_info');
        webgl = ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) || '') : String(gl.getParameter(gl.RENDERER) || '');
      }
    } catch {}
    let tz = '';
    try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch {}
    const headless = !!(window._phantom || window.__nightmare || window.callPhantom || (Array.isArray(navigator.languages) && navigator.languages.length === 0));
    return {
      webdriver: !!navigator.webdriver,
      headless,
      zero_window: window.outerWidth === 0 && window.outerHeight === 0,
      webgl: webgl.slice(0, 120),
      tz: tz.slice(0, 64),
      lang: String(navigator.language || '').slice(0, 32),
      screen: `${screen.width || 0}x${screen.height || 0}`,
      cores: Number(navigator.hardwareConcurrency || 0)
    };
  }

  function hasLeadingZeroBits(bytes, bits) {
    let rem = bits;
    for (let i = 0; i < bytes.length && rem > 0; i++) {
      if (rem >= 8) {
        if (bytes[i] !== 0) return false;
        rem -= 8;
      } else {
        const mask = (0xff << (8 - rem)) & 0xff;
        return (bytes[i] & mask) === 0;
      }
    }
    return true;
  }

  async function solvePow(salt, difficulty) {
    const enc = new TextEncoder();
    for (let nonce = 0; nonce < 2000000; nonce++) {
      const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(`${salt}:${nonce}`)));
      if (hasLeadingZeroBits(hash, difficulty)) return String(nonce);
      if (nonce % 500 === 499) await new Promise((r) => setTimeout(r, 0));
    }
    throw new Error('人机计算超时，请重试');
  }

  function mountHumanWidget(container, { autoVerify = false } = {}) {
    let token = '';
    let busy = false;
    container.innerHTML = `
      <div class="human-box" id="hw-box">
        <div class="human-left">
          <button type="button" class="human-check" id="hw-btn" aria-label="点击完成人机验证"></button>
          <span id="hw-label">点击进行 Polaris 人机验证</span>
        </div>
        <div class="human-meta" id="hw-meta">Polaris Shield</div>
      </div>
    `;
    const box = $('#hw-box', container);
    const btn = $('#hw-btn', container);
    const label = $('#hw-label', container);
    const meta = $('#hw-meta', container);

    const runCheck = async () => {
      if (busy || token) return;
      busy = true;
      btn.disabled = true;
      label.textContent = '正在进行人机安全校验…';
      const t0 = performance.now();
      try {
        const ch = await api('/api/id/challenge/create', { method: 'POST', body: {} });
        const nonce = await solvePow(ch.salt, ch.difficulty);
        const minWait = Math.max(0, 140 - (performance.now() - t0));
        if (minWait > 0) await new Promise((r) => setTimeout(r, minWait));
        const res = await api('/api/id/challenge/verify', {
          method: 'POST',
          body: { challenge_id: ch.challenge_id, nonce, elapsed_ms: Math.round(performance.now() - t0), env_signals: collectEnvSignals() }
        });
        token = res.human_token;
        box.classList.add('verified');
        btn.textContent = '✓';
        label.textContent = '人机验证已通过';
        if (res.reputation) meta.textContent = `信誉 ${res.reputation.score} (${res.reputation.trust_label})`;
      } catch (err) {
        label.textContent = err.message || '人机验证失败，请点击重试';
        btn.disabled = false;
      } finally { busy = false; }
    };

    btn.addEventListener('click', runCheck);
    if (autoVerify) runCheck();

    return {
      getToken: () => token,
      reset: () => {
        token = '';
        busy = false;
        box.classList.remove('verified');
        btn.textContent = '';
        btn.disabled = false;
        label.textContent = '点击进行 Polaris 人机验证';
      }
    };
  }

  // =========================================================================
  // Reusable Multi-Method Sign-In & Register Widget
  // =========================================================================
  function mountLoginWidget(container, { onAuthenticated, continueUrl = '/security', initialChallenge = '', initialTab = 'password' }) {
    let activeChallenge = initialChallenge || '';
    let otpId = '';
    let otpCountdown = null;
    let regChallenge = '';

    container.innerHTML = `
      <div id="lw-notice" class="notice" hidden></div>
      <div id="lw-main">
        <div class="tabs" role="tablist">
          <button type="button" class="tab-btn" data-tab="password" aria-selected="true">账号密码</button>
          <button type="button" class="tab-btn" data-tab="email" aria-selected="false">邮箱验证</button>
          <button type="button" class="tab-btn" data-tab="passkey" aria-selected="false">Passkey</button>
          <button type="button" class="tab-btn" data-tab="register" aria-selected="false">注册账号</button>
        </div>

        <form id="lw-pwd-form" data-panel="password">
          <div class="field">
            <label for="lw-id">用户名或邮箱</label>
            <input id="lw-id" name="identifier" type="text" autocomplete="username" maxlength="254" placeholder="输入用户名或邮箱" required>
          </div>
          <div class="field">
            <label for="lw-pw">密码</label>
            <input id="lw-pw" name="password" type="password" autocomplete="current-password" maxlength="256" placeholder="输入账号密码" required>
          </div>
          <label class="check-row"><input type="checkbox" name="remember" checked> 保持登录状态</label>
          <div id="lw-human-host"></div>
          <button type="submit" class="btn btn-primary btn-wide">登录</button>
        </form>

        <div id="lw-email-panel" data-panel="email" hidden>
          <form id="lw-otp-send">
            <div class="field">
              <label for="lw-email">注册邮箱或用户名</label>
              <input id="lw-email" name="email" type="text" autocomplete="email" maxlength="254" placeholder="you@example.com" required>
            </div>
            <button type="submit" id="lw-send-btn" class="btn btn-primary btn-wide">发送登录验证码 / 一键链接</button>
          </form>
          <form id="lw-otp-verify" hidden style="margin-top:16px">
            <div class="field">
              <label for="lw-otp-code">6 位邮箱验证码</label>
              <input id="lw-otp-code" name="code" type="text" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" placeholder="输入邮件中的 6 位数字" required>
            </div>
            <button type="submit" class="btn btn-primary btn-wide">验证并登录</button>
          </form>
        </div>

        <div id="lw-passkey-panel" data-panel="passkey" hidden>
          <p class="muted" style="margin-bottom:16px">使用设备上已绑定的 Face ID、Touch ID、Windows Hello 或安全密钥（FIDO2 / WebAuthn）一键无密码登录。</p>
          <button type="button" id="lw-passkey-btn" class="btn btn-primary btn-wide">使用 Passkey 通行密钥登录</button>
        </div>

        <div id="lw-register-panel" data-panel="register" hidden>
          <form id="lw-reg-form">
            <div class="field">
              <label for="lw-reg-user">用户名</label>
              <input id="lw-reg-user" name="username" type="text" maxlength="32" placeholder="3-32 位字母、数字、_ . -" required>
            </div>
            <div class="field">
              <label for="lw-reg-email">电子邮箱</label>
              <input id="lw-reg-email" name="email" type="email" maxlength="254" placeholder="you@example.com" required>
            </div>
            <div class="field">
              <label for="lw-reg-pw">设置密码</label>
              <input id="lw-reg-pw" name="password" type="password" autocomplete="new-password" minlength="8" maxlength="256" placeholder="至少 8 位密码" required>
            </div>
            <button type="submit" class="btn btn-primary btn-wide">发送注册验证码</button>
          </form>
          <form id="lw-reg-verify" hidden style="margin-top:16px">
            <div class="field">
              <label for="lw-reg-code">8 位邮箱验证码</label>
              <input id="lw-reg-code" name="code" type="text" inputmode="numeric" maxlength="8" placeholder="输入邮件中的 8 位验证码" required>
            </div>
            <button type="submit" class="btn btn-primary btn-wide">完成注册并登录</button>
          </form>
        </div>

        <div class="divider">快捷方式</div>
        <button type="button" id="lw-quick-passkey" class="btn btn-wide">使用 Passkey 一键登录</button>
      </div>

      <form id="lw-2fa-form" hidden>
        <h2 style="margin-bottom:6px">二步验证 (2FA)</h2>
        <p class="muted" style="margin-bottom:16px">此账号已开启二步验证。请输入身份验证器中的 6 位动态码，或输入 8 位备用恢复码。</p>
        <div class="field">
          <label for="lw-2fa-code">动态验证码 / 备用恢复码</label>
          <input id="lw-2fa-code" name="code" type="text" autocomplete="one-time-code" maxlength="16" placeholder="000000 或 XXXX-XXXX" required>
        </div>
        <button type="submit" class="btn btn-primary btn-wide">完成二步验证</button>
        <button type="button" id="lw-2fa-back" class="btn btn-wide" style="margin-top:10px">返回其他登录方式</button>
      </form>
    `;

    const notice = $('#lw-notice', container);
    const mainBox = $('#lw-main', container);
    const tfaForm = $('#lw-2fa-form', container);

    const switchTab = (name) => {
      $$('.tab-btn', container).forEach((b) => b.setAttribute('aria-selected', b.dataset.tab === name ? 'true' : 'false'));
      $$('[data-panel]', container).forEach((p) => { p.hidden = p.dataset.panel !== name; });
      showNotice(notice, '');
    };
    $$('.tab-btn', container).forEach((b) => b.addEventListener('click', () => switchTab(b.dataset.tab)));
    if (initialTab && initialTab !== 'password') switchTab(initialTab);

    const enter2fa = (challengeId) => {
      activeChallenge = challengeId;
      mainBox.hidden = true;
      tfaForm.hidden = false;
      showNotice(notice, '请完成二步验证以继续登录。');
      $('#lw-2fa-code', container)?.focus();
    };
    if (activeChallenge) enter2fa(activeChallenge);

    $('#lw-2fa-back', container).addEventListener('click', () => {
      activeChallenge = '';
      tfaForm.hidden = true;
      mainBox.hidden = false;
      showNotice(notice, '');
    });

    // 1. Password Login
    const pwdHuman = mountHumanWidget($('#lw-human-host', container), { autoVerify: true });
    $('#lw-pwd-form', container).addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const btn = ev.target.querySelector('button[type="submit"]');
      btn.disabled = true;
      showNotice(notice, '');
      try {
        const fd = new FormData(ev.target);
        const res = await api('/api/id/login/password', {
          method: 'POST',
          body: {
            identifier: fd.get('identifier'),
            password: fd.get('password'),
            remember: !!fd.get('remember'),
            human_token: pwdHuman.getToken()
          }
        });
        if (res.requires_2fa) {
          enter2fa(res.challenge_id);
        } else {
          await onAuthenticated(res);
        }
      } catch (err) {
        pwdHuman.reset();
        showNotice(notice, err.message, 'error');
      } finally { btn.disabled = false; }
    });

    // 2. 2FA Verify
    tfaForm.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const btn = ev.target.querySelector('button[type="submit"]');
      btn.disabled = true;
      showNotice(notice, '');
      try {
        const code = $('#lw-2fa-code', container).value.trim();
        const res = await api('/api/id/login/2fa/verify', {
          method: 'POST',
          body: { challenge_id: activeChallenge, code }
        });
        await onAuthenticated(res);
      } catch (err) {
        showNotice(notice, err.message, 'error');
      } finally { btn.disabled = false; }
    });

    // 3. Email OTP Send & Verify
    $('#lw-otp-send', container).addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const btn = $('#lw-send-btn', container);
      btn.disabled = true;
      showNotice(notice, '');
      try {
        const email = $('#lw-email', container).value.trim();
        const res = await api('/api/id/login/email-otp/send', {
          method: 'POST',
          body: { email, continue: continueUrl }
        });
        if (res.otp_id) {
          otpId = res.otp_id;
          $('#lw-otp-verify', container).hidden = false;
          showNotice(notice, `验证码与一键登录链接已发送至 ${res.masked_email}，请在 10 分钟内查收。`, 'success');
          $('#lw-otp-code', container).focus();
        } else {
          showNotice(notice, res.message || '验证码已发送，请查收邮件。', 'success');
        }
        let left = 60;
        if (otpCountdown) clearInterval(otpCountdown);
        otpCountdown = setInterval(() => {
          left--;
          if (left <= 0) {
            clearInterval(otpCountdown);
            btn.disabled = false;
            btn.textContent = '重新发送验证码';
          } else {
            btn.textContent = `重新发送 (${left}s)`;
          }
        }, 1000);
      } catch (err) {
        showNotice(notice, err.message, 'error');
        btn.disabled = false;
      }
    });

    $('#lw-otp-verify', container).addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const btn = ev.target.querySelector('button[type="submit"]');
      btn.disabled = true;
      showNotice(notice, '');
      try {
        const code = $('#lw-otp-code', container).value.trim();
        const res = await api('/api/id/login/email-otp/verify', {
          method: 'POST',
          body: { otp_id: otpId, code, remember: true }
        });
        if (res.requires_2fa) {
          enter2fa(res.challenge_id);
        } else {
          await onAuthenticated(res);
        }
      } catch (err) {
        showNotice(notice, err.message, 'error');
      } finally { btn.disabled = false; }
    });

    // 4. Passkey Login
    const doPasskeyLogin = async (btn) => {
      const w = window.SimpleWebAuthnBrowser;
      if (!w || !w.browserSupportsWebAuthn()) {
        showNotice(notice, '当前浏览器不支持 WebAuthn / Passkey 通行密钥。', 'error');
        return;
      }
      btn.disabled = true;
      showNotice(notice, '');
      try {
        const { options, ticket } = await api('/api/web/passkey/authenticate', { method: 'POST', body: {} });
        const response = await w.startAuthentication({ optionsJSON: options });
        const res = await api('/api/web/passkey/authenticate-finish', {
          method: 'POST',
          body: { ticket, response, remember: true }
        });
        await onAuthenticated(res);
      } catch (err) {
        showNotice(notice, err.name === 'NotAllowedError' ? '已取消 Passkey 验证。' : err.message, 'error');
      } finally { btn.disabled = false; }
    };

    $('#lw-passkey-btn', container).addEventListener('click', (e) => doPasskeyLogin(e.currentTarget));
    $('#lw-quick-passkey', container).addEventListener('click', (e) => doPasskeyLogin(e.currentTarget));

    // 5. Register & Verify Email
    $('#lw-reg-form', container).addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const btn = ev.target.querySelector('button[type="submit"]');
      btn.disabled = true;
      showNotice(notice, '');
      try {
        const fd = new FormData(ev.target);
        const res = await api('/api/web/register', {
          method: 'POST',
          body: { username: fd.get('username'), email: fd.get('email'), password: fd.get('password') }
        });
        regChallenge = res.challenge || '';
        $('#lw-reg-verify', container).hidden = false;
        showNotice(notice, `注册验证码已发送至 ${res.email || fd.get('email')}，请查收邮件。`, 'success');
        $('#lw-reg-code', container)?.focus();
      } catch (err) {
        showNotice(notice, err.message, 'error');
      } finally { btn.disabled = false; }
    });

    $('#lw-reg-verify', container).addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const btn = ev.target.querySelector('button[type="submit"]');
      btn.disabled = true;
      showNotice(notice, '');
      try {
        const code = $('#lw-reg-code', container).value.trim();
        const res = await api('/api/web/verify', {
          method: 'POST',
          body: { challenge: regChallenge, code }
        });
        await onAuthenticated(res);
      } catch (err) {
        showNotice(notice, err.message, 'error');
      } finally { btn.disabled = false; }
    });
  }

  // =========================================================================
  // Page Controllers
  // =========================================================================
  async function initHome() {
    const statusBox = $('#home-account-status');
    if (!statusBox) return;
    try {
      const me = await api('/api/id/me');
      if (me.authenticated) {
        statusBox.innerHTML = `
          <div class="account-pill">
            ${renderAvatar(me.user)}
            <div style="flex:1;min-width:0">
              <div style="font-weight:600">${esc(me.user.username)}</div>
              <div class="muted" style="font-size:12.5px">${esc(me.user.email)}</div>
              <div class="uid-row"><span>账号 ID</span><span class="uid-chip">${esc(me.user.account_id || me.user.id)}</span></div>
            </div>
            <span class="pill ok">已登录</span>
          </div>
          <div class="hero-actions" style="margin-top:14px">
            <a class="btn btn-primary" href="/security">个人与安全</a>
            <a class="btn" href="/developers">开发者中心</a>
          </div>
        `;
      } else {
        statusBox.innerHTML = `
          <p class="muted" style="margin-bottom:14px">当前未登录。登录 Polaris 账号即可管理个人头像、二步验证、通行密钥与开发者 OAuth 应用。</p>
          <div class="hero-actions" style="margin-top:0">
            <a class="btn btn-primary" href="/signin">立即登录</a>
            <a class="btn" href="/register">创建账号</a>
          </div>
        `;
      }
    } catch {}
  }

  async function initSignin() {
    const q = new URLSearchParams(location.search);
    const vaultState = q.get('continueVault') || '';
    const isVaultSso = /^[A-Za-z0-9_-]{43}$/.test(vaultState);
    const cont = isVaultSso ? `/api/web/vault-sso?state=${encodeURIComponent(vaultState)}` : (q.get('continue') || '/security');
    const safeCont = cont.startsWith('/') && !cont.startsWith('//') ? cont : '/security';
    const initialChallenge = q.get('challenge') || '';
    const errParam = q.get('error');
    const initialTab = (location.pathname.startsWith('/register') || location.hash === '#register') ? 'register' : 'password';
    const host = $('#signin-widget');

    if (!initialChallenge) {
      try {
        const me = await api('/api/id/me');
        if (me.authenticated && q.get('prompt') !== 'login') {
          location.replace(safeCont);
          return;
        }
      } catch {}
    }

    mountLoginWidget(host, {
      continueUrl: safeCont,
      initialChallenge,
      initialTab,
      onAuthenticated: async () => {
        location.assign(safeCont);
      }
    });
    if (errParam) {
      showNotice($('#lw-notice', host), errParam === 'expired_link' ? '一键登录链接已过期或已使用，请重新发送。' : '登录链接无效。', 'error');
    }
  }

  async function initAuthorize() {
    const q = new URLSearchParams(location.search);
    const clientId = q.get('client_id') || '';
    const redirectUri = q.get('redirect_uri') || '';
    const scope = q.get('scope') || 'openid profile email';
    const state = q.get('state') || '';
    const nonce = q.get('nonce') || '';
    const codeChallenge = q.get('code_challenge') || '';
    const codeChallengeMethod = q.get('code_challenge_method') || 'S256';
    const display = q.get('display') || 'page';
    const prompt = q.get('prompt') || '';

    const box = $('#authorize-box');
    const finishError = (msg) => {
      box.innerHTML = `<h1>授权请求无效</h1><div class="notice error">${esc(msg)}</div><a class="btn" href="/">返回 Polaris验证服务</a>`;
    };

    if (!clientId || !redirectUri) {
      return finishError('缺少必要的 OAuth 参数（client_id 或 redirect_uri）。');
    }

    let info;
    try {
      info = await api(`/api/id/oauth/app-info?client_id=${encodeURIComponent(clientId)}&redirect_uri=${encodeURIComponent(redirectUri)}&scope=${encodeURIComponent(scope)}`);
    } catch (err) {
      return finishError(err.message);
    }

    if (info.blocked_reason) {
      return finishError(info.blocked_reason);
    }

    const renderConsent = (user) => {
      const scopesHtml = info.scopes.map((s) => `<li>${esc(SCOPE_LABELS[s] || s)}</li>`).join('');
      box.innerHTML = `
        <div style="text-align:center;margin-bottom:16px">
          <span class="eyebrow">Polaris验证服务 · 快捷登录</span>
          <h1>使用 Polaris 登录 ${esc(info.app.name)}</h1>
          ${info.app.description ? `<p class="muted">${esc(info.app.description)}</p>` : ''}
        </div>
        <div class="account-pill">
          ${renderAvatar(user)}
          <div style="flex:1;min-width:0">
            <div style="font-weight:600">${esc(user.username)}</div>
            <div class="muted" style="font-size:12.5px">${esc(user.email)}</div>
            <div class="uid-row"><span>ID</span><span class="uid-chip">${esc(user.account_id || user.id)}</span></div>
          </div>
          <button type="button" id="authz-switch" class="btn btn-sm">切换账号</button>
        </div>
        <p class="muted" style="margin-top:12px"><strong>${esc(info.app.name)}</strong> 请求获得以下权限：</p>
        <ul class="scope-list">${scopesHtml}</ul>
        ${info.reputation ? `<p class="muted" style="font-size:12px">当前账号信誉评分：<strong>${info.reputation.score}</strong> / 100（${esc(info.reputation.trust_label)}）</p>` : ''}
        <div id="authz-human-host"></div>
        <div id="authz-notice" class="notice" hidden></div>
        <div style="display:flex;gap:10px;margin-top:18px">
          <button type="button" id="authz-cancel" class="btn" style="flex:1">取消</button>
          <button type="button" id="authz-approve" class="btn btn-primary" style="flex:1.6">继续并授权</button>
        </div>
        <p class="muted" style="font-size:12px;margin-top:14px;text-align:center">授权后将跳转至 <span class="inline-code">${esc(new URL(redirectUri).origin)}</span></p>
      `;

      const authzHuman = info.require_human ? mountHumanWidget($('#authz-human-host', box), { autoVerify: false }) : null;

      $('#authz-switch', box).addEventListener('click', async () => {
        try {
          await api('/api/id/logout', { method: 'POST', headers: { 'X-CSRF-Token': user.csrf } });
        } catch {}
        renderLogin();
      });

      $('#authz-cancel', box).addEventListener('click', () => {
        if (display === 'popup' && window.opener) {
          window.opener.postMessage({ type: 'polaris-oauth-result', error: 'access_denied', error_description: '用户取消了授权', state }, new URL(redirectUri).origin);
          window.close();
          return;
        }
        const t = new URL(redirectUri);
        t.searchParams.set('error', 'access_denied');
        if (state) t.searchParams.set('state', state);
        location.assign(t.toString());
      });

      $('#authz-approve', box).addEventListener('click', async (e) => {
        const btn = e.currentTarget;
        btn.disabled = true;
        const n = $('#authz-notice', box);
        showNotice(n, '');
        if (authzHuman && !authzHuman.getToken()) {
          showNotice(n, '请先完成上方人机验证后再授权。', 'error');
          btn.disabled = false;
          return;
        }
        try {
          const res = await api('/api/id/oauth/approve', {
            method: 'POST',
            headers: { 'X-CSRF-Token': user.csrf },
            body: {
              client_id: clientId,
              redirect_uri: redirectUri,
              scope: info.scopes.join(' '),
              state,
              nonce,
              code_challenge: codeChallenge,
              code_challenge_method: codeChallengeMethod,
              human_token: authzHuman ? authzHuman.getToken() : '',
              env_signals: collectEnvSignals()
            }
          });
          if (display === 'popup' && window.opener) {
            window.opener.postMessage({ type: 'polaris-oauth-result', code: res.code, state: res.state }, res.target_origin);
            window.close();
            return;
          }
          location.assign(res.redirect_to);
        } catch (err) {
          showNotice(n, err.message, 'error');
          btn.disabled = false;
        }
      });
    };

    const renderLogin = () => {
      box.innerHTML = `
        <div style="text-align:center;margin-bottom:14px">
          <span class="eyebrow">Polaris验证服务 · 快捷登录</span>
          <h1>登录以继续访问 ${esc(info.app.name)}</h1>
          <p class="muted">支持账号密码、邮箱验证码、2FA 及 Passkey 通行密钥</p>
        </div>
        <div id="authz-login-host"></div>
      `;
      mountLoginWidget($('#authz-login-host', box), {
        continueUrl: location.pathname + location.search,
        onAuthenticated: async () => {
          const refreshed = await api(`/api/id/oauth/app-info?client_id=${encodeURIComponent(clientId)}&redirect_uri=${encodeURIComponent(redirectUri)}&scope=${encodeURIComponent(scope)}`);
          if (refreshed.user) renderConsent(refreshed.user);
        }
      });
    };

    if (info.user && prompt !== 'login') {
      renderConsent(info.user);
    } else {
      renderLogin();
    }
  }

  async function initSecurity() {
    const root = $('#security-root');
    if (!root) return;
    let activeTab = 'overview';

    const load = async () => {
      const me = await api('/api/id/me');
      if (!me.authenticated) {
        location.replace('/signin?continue=' + encodeURIComponent('/security'));
        return;
      }
      const { user, csrf, security } = me;
      const rep = security.reputation;

      const passkeyRows = security.passkeys.length
        ? security.passkeys.map((p) => `
            <tr>
              <td><span class="inline-code">${esc(p.credential_id.slice(0, 22))}…</span></td>
              <td>${esc(fmtTime(p.created_at))}</td>
              <td><button type="button" class="btn btn-sm btn-danger" data-del-pk="${esc(p.credential_id)}">移除</button></td>
            </tr>`).join('')
        : '<tr><td colspan="3" class="muted">尚未绑定任何 Passkey 通行密钥。</td></tr>';

      const consentRows = security.consents.length
        ? security.consents.map((c) => `
            <tr>
              <td><strong>${esc(c.name)}</strong><div class="muted" style="font-size:12px">${esc(c.client_id)}</div></td>
              <td><span class="inline-code">${esc(c.scope)}</span></td>
              <td>${esc(fmtTime(c.updated_at))}</td>
              <td><button type="button" class="btn btn-sm btn-danger" data-revoke-app="${esc(c.client_id)}">撤销</button></td>
            </tr>`).join('')
        : '<tr><td colspan="4" class="muted">尚未授权任何第三方应用。</td></tr>';

      const eventRows = security.events.length
        ? security.events.map((e) => `
            <tr>
              <td>${esc(fmtTime(e.created_at))}</td>
              <td><span class="pill">${esc(e.method)}</span></td>
              <td>${esc(e.detail || e.event_type)}</td>
              <td><span class="inline-code">${esc(e.ip || '—')}</span></td>
            </tr>`).join('')
        : '<tr><td colspan="4" class="muted">暂无安全活动记录。</td></tr>';

      root.innerHTML = `
        <div class="card" style="margin-bottom:20px">
          <div class="card-head" style="margin-bottom:0;align-items:center">
            <div style="display:flex;align-items:center;gap:16px;flex-wrap:wrap">
              ${renderAvatar(user, true)}
              <div>
                <h1 style="margin:0 0 2px">${esc(user.username)}</h1>
                <p class="muted">${esc(user.email)} · ${user.email_verified ? '<span class="pill ok">邮箱已验证</span>' : '<span class="pill warn">未验证</span>'}${rep ? ` · <span class="pill ${rep.score >= 65 ? 'ok' : 'warn'}">信誉 ${rep.score} (${esc(rep.trust_label)})</span>` : ''}</p>
                <div class="uid-row">
                  <span>账号 ID</span>
                  <span class="uid-chip">${esc(user.account_id || user.id)}</span>
                  <button type="button" id="copy-uid-btn" class="btn btn-sm">复制 ID</button>
                  <label class="btn btn-sm file-pick-label" id="avatar-upload-label" for="avatar-file-input">更换头像<input type="file" id="avatar-file-input" accept="image/png,image/jpeg,image/webp" class="file-pick-input"></label>
                  ${user.avatar_url ? '<button type="button" id="avatar-reset-btn" class="btn btn-sm">恢复默认</button>' : ''}
                </div>
              </div>
            </div>
            <div style="display:flex;gap:8px;flex-wrap:wrap">
              <a class="btn" href="/developers">开发者中心</a>
              <button type="button" id="sec-logout" class="btn btn-danger">退出登录</button>
            </div>
          </div>
        </div>

        <div id="sec-notice" class="notice" hidden></div>

        <div class="ws-layout">
          <aside class="ws-sidebar" aria-label="安全中心导航">
            <button type="button" class="ws-nav-btn" data-ws-tab="overview" aria-current="${activeTab === 'overview' ? 'true' : 'false'}"><span>概览与信誉</span><span class="pill ${rep && rep.score >= 65 ? 'ok' : ''}">${rep ? rep.score : '—'}</span></button>
            <button type="button" class="ws-nav-btn" data-ws-tab="2fa" aria-current="${activeTab === '2fa' ? 'true' : 'false'}"><span>二步验证 (2FA)</span><span class="pill ${security.two_factor_enabled ? 'ok' : ''}">${security.two_factor_enabled ? '已开' : '未开'}</span></button>
            <button type="button" class="ws-nav-btn" data-ws-tab="passkey" aria-current="${activeTab === 'passkey' ? 'true' : 'false'}"><span>Passkey 密钥</span><span class="pill">${security.passkeys.length}</span></button>
            <button type="button" class="ws-nav-btn" data-ws-tab="apps" aria-current="${activeTab === 'apps' ? 'true' : 'false'}"><span>授权与活动</span><span class="pill">${security.consents.length}</span></button>
          </aside>

          <div class="ws-content">
            <div data-ws-panel="overview" ${activeTab !== 'overview' ? 'hidden' : ''}>
              ${rep ? `
                <section class="card">
                  <div class="card-head" style="margin-bottom:8px">
                    <div>
                      <h2>账号信誉评分 (Polaris Trust)</h2>
                      <p class="muted">综合账号安全配置、历史验证记录与网络环境实时评估。开启 2FA 与绑定 Passkey 各可获得 +10 安全加分。</p>
                    </div>
                    <span class="pill ${rep.score >= 65 ? 'ok' : 'warn'}">${rep.score} / 100 · ${esc(rep.trust_label)}</span>
                  </div>
                  <div class="rep-bar-track"><div class="rep-bar-fill ${rep.score >= 65 ? 'ok' : (rep.score < 40 ? 'bad' : '')}" style="width:${rep.score}%"></div></div>
                  <div class="stat-grid">
                    <div class="stat-box"><div class="stat-label">账号基础分</div><div class="stat-val">${rep.account_score ?? rep.score}</div></div>
                    <div class="stat-box"><div class="stat-label">网络 IP 信誉</div><div class="stat-val">${rep.ip_score ?? '—'}</div></div>
                    <div class="stat-box"><div class="stat-label">安全加分</div><div class="stat-val ok">+${rep.security_bonus ?? 0}</div></div>
                    <div class="stat-box"><div class="stat-label">人机通过 / 异常</div><div class="stat-val">${rep.bot_pass_count || 0} / ${rep.bot_fail_count || 0}</div></div>
                  </div>
                </section>
              ` : ''}
              <section class="card">
                <div class="card-head"><div><h2>最近安全与登录活动</h2></div></div>
                <div class="table-wrap">
                  <table><thead><tr><th>时间</th><th>方式</th><th>事件详情</th><th>IP</th></tr></thead><tbody>${eventRows}</tbody></table>
                </div>
              </section>
            </div>

            <div data-ws-panel="2fa" ${activeTab !== '2fa' ? 'hidden' : ''}>
              <section class="card">
                <div class="card-head">
                  <div>
                    <h2>二步验证 (2FA / TOTP)</h2>
                    <p class="muted">支持 Google Authenticator、Microsoft Authenticator、1Password 等标准验证器。</p>
                  </div>
                  <span class="pill ${security.two_factor_enabled ? 'ok' : ''}">${security.two_factor_enabled ? '已开启' : '未开启'}</span>
                </div>

                ${security.two_factor_enabled ? `
                  <p class="muted" style="margin-bottom:14px">开启时间：${esc(fmtTime(security.two_factor_enabled_at))} · 剩余备用恢复码：<strong>${security.backup_codes_remaining}</strong> 个</p>
                  <div id="tfa-backup-out" hidden></div>

                  <details class="fold" open>
                    <summary>多设备扫码绑定 / 更换并重新绑定</summary>
                    <div class="fold-body">
                      <p class="muted" style="font-size:12.5px;margin-bottom:12px">「查看当前二维码」可让多台手机/平板同时使用同一 2FA；「更换新密钥」会在新设备确认后再替换旧密钥。</p>
                      <form id="tfa-multi-form">
                        <div class="grid-2" style="margin-bottom:12px">
                          <div class="field" style="margin:0"><label>当前账号密码（二选一）</label><input type="password" name="password" placeholder="输入账号密码"></div>
                          <div class="field" style="margin:0"><label>或当前 6 位动态码</label><input type="text" name="code" placeholder="000000" maxlength="6"></div>
                        </div>
                        <div style="display:flex;gap:8px;flex-wrap:wrap">
                          <button type="button" id="tfa-reveal-btn" class="btn btn-sm btn-primary">查看当前二维码（多设备添加）</button>
                          <button type="button" id="tfa-rebind-btn" class="btn btn-sm">更换新密钥并重新绑定</button>
                        </div>
                      </form>
                      <div id="tfa-multi-notice" class="notice" hidden></div>
                      <div id="tfa-multi-qr-box" hidden style="margin-top:14px">
                        <p id="tfa-multi-hint" class="muted" style="margin-bottom:10px"></p>
                        <div style="display:flex;gap:14px;align-items:center;flex-wrap:wrap;margin-bottom:12px">
                          <div id="tfa-multi-qr" class="qr-box"></div>
                          <div style="flex:1;min-width:170px">
                            <div class="muted" style="font-size:12px;margin-bottom:4px">手动配置密钥 (Base32)</div>
                            <div id="tfa-multi-secret" class="inline-code" style="word-break:break-all;display:block;padding:8px"></div>
                          </div>
                        </div>
                        <form id="tfa-rebind-confirm-form" hidden>
                          <div class="field">
                            <label>输入新密钥生成的 6 位动态码以完成更换</label>
                            <input type="text" name="new_code" inputmode="numeric" maxlength="6" placeholder="000000" required>
                          </div>
                          <button type="submit" class="btn btn-sm btn-primary">确认更换 2FA 密钥</button>
                        </form>
                      </div>
                    </div>
                  </details>

                  <details class="fold">
                    <summary>重新生成备用恢复码</summary>
                    <div class="fold-body">
                      <form id="tfa-regen-form">
                        <div class="field">
                          <label>输入当前密码以重新生成 8 个一次性恢复码</label>
                          <input type="password" name="password" placeholder="当前账号密码" required>
                        </div>
                        <button type="submit" class="btn btn-sm">生成新的备用恢复码</button>
                      </form>
                    </div>
                  </details>

                  <details class="fold">
                    <summary>关闭二步验证</summary>
                    <div class="fold-body">
                      <form id="tfa-disable-form">
                        <div class="grid-2" style="margin-bottom:12px">
                          <div class="field" style="margin:0"><label>账号密码（二选一）</label><input type="password" name="password" placeholder="账号密码"></div>
                          <div class="field" style="margin:0"><label>或 6 位动态码</label><input type="text" name="code" placeholder="000000" maxlength="6"></div>
                        </div>
                        <button type="submit" class="btn btn-sm btn-danger">确认关闭二步验证</button>
                      </form>
                    </div>
                  </details>
                ` : `
                  <button type="button" id="tfa-start-btn" class="btn btn-primary">开启二步验证 (2FA)</button>
                  <div id="tfa-setup-box" hidden style="margin-top:16px">
                    <p class="muted" style="margin-bottom:10px">1. 使用身份验证器 App 扫描下方二维码，或手动输入密钥：</p>
                    <div style="display:flex;gap:16px;align-items:center;flex-wrap:wrap;margin-bottom:12px">
                      <div id="tfa-qr" class="qr-box"></div>
                      <div style="flex:1;min-width:180px">
                        <div class="muted" style="font-size:12px;margin-bottom:4px">手动配置密钥 (Base32)</div>
                        <div id="tfa-secret" class="inline-code" style="word-break:break-all;display:block;padding:8px"></div>
                      </div>
                    </div>
                    <form id="tfa-confirm-form">
                      <div class="field">
                        <label>2. 输入验证器生成的 6 位动态码以激活</label>
                        <input type="text" name="code" inputmode="numeric" maxlength="6" placeholder="000000" required>
                      </div>
                      <button type="submit" class="btn btn-primary">确认并开启 2FA</button>
                    </form>
                  </div>
                  <div id="tfa-backup-out" hidden></div>
                `}
              </section>
            </div>

            <div data-ws-panel="passkey" ${activeTab !== 'passkey' ? 'hidden' : ''}>
              <section class="card">
                <div class="card-head">
                  <div>
                    <h2>Passkey 通行密钥</h2>
                    <p class="muted">使用生物识别（Face ID / Touch ID / Windows Hello）或安全密钥无密码登录。</p>
                  </div>
                  <span class="pill ${security.passkeys.length ? 'ok' : ''}">已绑定 ${security.passkeys.length} 把</span>
                </div>
                <form id="pk-add-form" style="margin-bottom:18px;display:flex;gap:10px;flex-wrap:wrap;align-items:end">
                  <div class="field" style="flex:1;min-width:220px;margin:0">
                    <label>确认账号密码以添加新通行密钥</label>
                    <input type="password" name="password" placeholder="输入当前账号密码" required>
                  </div>
                  <button type="submit" class="btn btn-primary">添加 Passkey 通行密钥</button>
                </form>
                <div class="table-wrap">
                  <table><thead><tr><th>密钥 ID</th><th>绑定时间</th><th>操作</th></tr></thead><tbody>${passkeyRows}</tbody></table>
                </div>
              </section>
            </div>

            <div data-ws-panel="apps" ${activeTab !== 'apps' ? 'hidden' : ''}>
              <section class="card">
                <div class="card-head">
                  <div><h2>已授权的第三方应用 (OAuth)</h2><p class="muted">管理使用「Polaris 快捷登录」访问过你账号的应用。</p></div>
                </div>
                <div class="table-wrap">
                  <table><thead><tr><th>应用</th><th>已授予权限</th><th>授权时间</th><th>操作</th></tr></thead><tbody>${consentRows}</tbody></table>
                </div>
              </section>
            </div>
          </div>
        </div>
      `;

      $$('[data-ws-tab]', root).forEach((btn) => btn.addEventListener('click', () => {
        activeTab = btn.dataset.wsTab;
        $$('[data-ws-tab]', root).forEach((b) => b.setAttribute('aria-current', b.dataset.wsTab === activeTab ? 'true' : 'false'));
        $$('[data-ws-panel]', root).forEach((p) => { p.hidden = p.dataset.wsPanel !== activeTab; });
      }));

      const secNotice = $('#sec-notice', root);

      $('#copy-uid-btn', root)?.addEventListener('click', (e) => copyText(user.account_id || user.id, e.currentTarget));
      const fileInput = $('#avatar-file-input', root);
      fileInput?.addEventListener('change', async () => {
        const file = fileInput.files?.[0];
        if (!file) return;
        const btn = $('#avatar-upload-label', root);
        const setBusy = (busy) => { btn?.classList.toggle('is-busy', busy); if (fileInput) fileInput.disabled = busy; };
        setBusy(true);
        try {
          const dataUrl = await cropImageToDataUrl(file, 256);
          await api('/api/id/profile/avatar', { method: 'POST', headers: { 'X-CSRF-Token': csrf }, body: { data_url: dataUrl } });
          await load();
          showNotice($('#sec-notice', root), '自定义头像已更新。', 'success');
        } catch (err) {
          showNotice(secNotice, err.message, 'error');
        } finally { setBusy(false); fileInput.value = ''; }
      });
      $('#avatar-reset-btn', root)?.addEventListener('click', async () => {
        try {
          await api('/api/id/profile/avatar/delete', { method: 'POST', headers: { 'X-CSRF-Token': csrf }, body: {} });
          await load();
          showNotice($('#sec-notice', root), '已恢复默认头像。', 'success');
        } catch (err) { showNotice(secNotice, err.message, 'error'); }
      });

      $('#sec-logout', root).addEventListener('click', async () => {
        await api('/api/id/logout', { method: 'POST', headers: { 'X-CSRF-Token': csrf } });
        location.assign('/signin');
      });

      const renderBackupCodes = (codes) => {
        const out = $('#tfa-backup-out', root);
        if (!out) return;
        out.hidden = false;
        out.innerHTML = `
          <div class="notice success">
            <strong>请妥善保存以下备用恢复码（仅显示一次）：</strong>
            <div class="backup-grid">${codes.map((c) => `<div class="backup-item">${esc(c)}</div>`).join('')}</div>
            <button type="button" id="copy-backups" class="btn btn-sm">复制全部恢复码</button>
          </div>
        `;
        $('#copy-backups', out).addEventListener('click', (e) => copyText(codes.join('\n'), e.currentTarget));
      };

      // 2FA Setup
      const startBtn = $('#tfa-start-btn', root);
      if (startBtn) {
        startBtn.addEventListener('click', async () => {
          startBtn.disabled = true;
          try {
            const res = await api('/api/id/2fa/setup', { method: 'POST', headers: { 'X-CSRF-Token': csrf }, body: {} });
            $('#tfa-qr', root).innerHTML = res.qr_svg;
            $('#tfa-secret', root).textContent = res.secret;
            $('#tfa-setup-box', root).hidden = false;
          } catch (err) {
            showNotice(secNotice, err.message, 'error');
            startBtn.disabled = false;
          }
        });
      }

      const confirmForm = $('#tfa-confirm-form', root);
      if (confirmForm) {
        confirmForm.addEventListener('submit', async (ev) => {
          ev.preventDefault();
          try {
            const code = new FormData(ev.target).get('code');
            const res = await api('/api/id/2fa/enable', { method: 'POST', headers: { 'X-CSRF-Token': csrf }, body: { code } });
            await load();
            renderBackupCodes(res.backup_codes);
            showNotice($('#sec-notice', root), '二步验证 (2FA) 已成功开启！请保存备用恢复码。', 'success');
          } catch (err) { showNotice(secNotice, err.message, 'error'); }
        });
      }

      const regenForm = $('#tfa-regen-form', root);
      if (regenForm) {
        // Multi-device reveal & rebind handlers
        const multiForm = $('#tfa-multi-form', root);
        const multiBox = $('#tfa-multi-qr-box', root);
        const multiNotice = $('#tfa-multi-notice', root);
        const rebindConfirmForm = $('#tfa-rebind-confirm-form', root);
        const getMultiCreds = () => {
          const fd = new FormData(multiForm);
          return { password: String(fd.get('password') || '').trim(), code: String(fd.get('code') || '').trim() };
        };
        $('#tfa-reveal-btn', root)?.addEventListener('click', async (e) => {
          const btn = e.currentTarget;
          const creds = getMultiCreds();
          if (!creds.password && !creds.code) {
            showNotice(multiNotice, '请先在上方输入框填写「当前账号密码」或「当前 6 位动态码」。', 'error');
            multiForm.querySelector('input[name="password"]')?.focus();
            return;
          }
          const oldText = btn.textContent;
          btn.disabled = true;
          btn.textContent = '验证中…';
          showNotice(multiNotice, '');
          try {
            const res = await api('/api/id/2fa/reveal', { method: 'POST', headers: { 'X-CSRF-Token': csrf }, body: creds });
            $('#tfa-multi-hint', root).textContent = '使用其他设备的验证器扫描下方二维码，多台设备将同步生成相同动态码：';
            $('#tfa-multi-qr', root).innerHTML = res.qr_svg;
            $('#tfa-multi-secret', root).textContent = res.secret;
            rebindConfirmForm.hidden = true;
            multiBox.hidden = false;
            showNotice(multiNotice, '已显示当前 2FA 二维码，可直接用其他设备扫码添加。', 'success');
            multiBox.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
          } catch (err) { showNotice(multiNotice, err.message, 'error'); }
          finally { btn.disabled = false; btn.textContent = oldText; }
        });
        $('#tfa-rebind-btn', root)?.addEventListener('click', async (e) => {
          const btn = e.currentTarget;
          const creds = getMultiCreds();
          if (!creds.password && !creds.code) {
            showNotice(multiNotice, '请先在上方输入框填写「当前账号密码」或「当前 6 位动态码」。', 'error');
            multiForm.querySelector('input[name="password"]')?.focus();
            return;
          }
          const oldText = btn.textContent;
          btn.disabled = true;
          btn.textContent = '生成中…';
          showNotice(multiNotice, '');
          try {
            const res = await api('/api/id/2fa/rebind', { method: 'POST', headers: { 'X-CSRF-Token': csrf }, body: creds });
            $('#tfa-multi-hint', root).textContent = '请用所有需要的设备扫描以下新二维码，并输入新动态码完成替换：';
            $('#tfa-multi-qr', root).innerHTML = res.qr_svg;
            $('#tfa-multi-secret', root).textContent = res.secret;
            rebindConfirmForm.hidden = false;
            multiBox.hidden = false;
            showNotice(multiNotice, '新 2FA 密钥已生成，确认验证码前旧设备仍可正常使用。');
            multiBox.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
          } catch (err) { showNotice(multiNotice, err.message, 'error'); }
          finally { btn.disabled = false; btn.textContent = oldText; }
        });
        rebindConfirmForm?.addEventListener('submit', async (ev) => {
          ev.preventDefault();
          try {
            const newCode = new FormData(ev.target).get('new_code');
            await api('/api/id/2fa/rebind-confirm', { method: 'POST', headers: { 'X-CSRF-Token': csrf }, body: { code: newCode } });
            await load();
            showNotice($('#sec-notice', root), '2FA 密钥已成功更换并重新绑定！', 'success');
          } catch (err) { showNotice(multiNotice, err.message, 'error'); }
        });

        regenForm.addEventListener('submit', async (ev) => {
          ev.preventDefault();
          try {
            const password = new FormData(ev.target).get('password');
            const res = await api('/api/id/2fa/backup-codes', { method: 'POST', headers: { 'X-CSRF-Token': csrf }, body: { password } });
            ev.target.reset();
            renderBackupCodes(res.backup_codes);
          } catch (err) { showNotice(secNotice, err.message, 'error'); }
        });
      }

      const disableForm = $('#tfa-disable-form', root);
      if (disableForm) {
        disableForm.addEventListener('submit', async (ev) => {
          ev.preventDefault();
          try {
            const fd = new FormData(ev.target);
            await api('/api/id/2fa/disable', { method: 'POST', headers: { 'X-CSRF-Token': csrf }, body: { password: fd.get('password'), code: fd.get('code') } });
            await load();
            showNotice($('#sec-notice', root), '二步验证已关闭。', 'success');
          } catch (err) { showNotice(secNotice, err.message, 'error'); }
        });
      }

      // Passkey Add & Remove
      $('#pk-add-form', root).addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const w = window.SimpleWebAuthnBrowser;
        if (!w || !w.browserSupportsWebAuthn()) return showNotice(secNotice, '当前浏览器不支持 Passkey。', 'error');
        const btn = ev.target.querySelector('button');
        btn.disabled = true;
        try {
          const password = new FormData(ev.target).get('password');
          const { options, ticket } = await api('/api/web/passkey/register', { method: 'POST', headers: { 'X-CSRF-Token': csrf }, body: { password } });
          const response = await w.startRegistration({ optionsJSON: options });
          await api('/api/web/passkey/register-finish', { method: 'POST', headers: { 'X-CSRF-Token': csrf }, body: { ticket, response } });
          await load();
          showNotice($('#sec-notice', root), 'Passkey 通行密钥添加成功！', 'success');
        } catch (err) {
          showNotice(secNotice, err.name === 'NotAllowedError' ? '已取消 Passkey 注册。' : err.message, 'error');
        } finally { btn.disabled = false; }
      });

      $$('[data-del-pk]', root).forEach((btn) => btn.addEventListener('click', async () => {
        const pwd = await uiPrompt('移除通行密钥前，请输入当前账号密码以确认。', { title: '移除 Passkey', inputLabel: '当前账号密码', inputType: 'password', autocomplete: 'current-password', confirmText: '确认移除', danger: true, inputRequiredMsg: '请输入当前账号密码。' });
        if (!pwd) return;
        try {
          await api('/api/web/passkey/remove', { method: 'POST', headers: { 'X-CSRF-Token': csrf }, body: { id: btn.dataset.delPk, password: pwd } });
          await load();
          showNotice($('#sec-notice', root), '已移除通行密钥。', 'success');
        } catch (err) { showNotice(secNotice, err.message, 'error'); }
      }));

      $$('[data-revoke-app]', root).forEach((btn) => btn.addEventListener('click', async () => {
        try {
          await api('/api/id/oauth/consents/revoke', { method: 'POST', headers: { 'X-CSRF-Token': csrf }, body: { client_id: btn.dataset.revokeApp } });
          await load();
          showNotice($('#sec-notice', root), '已撤销该应用的授权与访问令牌。', 'success');
        } catch (err) { showNotice(secNotice, err.message, 'error'); }
      }));
    };

    await load();
  }

  // =========================================================================
  // Developer Center
  // =========================================================================
  async function initDevelopers() {
    const root = $('#dev-root');
    if (!root) return;

    let selectedClientId = '';
    let latestSecretBanner = null;
    let activeDevTab = 'apps';

    const buildSnippets = (app) => {
      const cid = app?.client_id || 'YOUR_CLIENT_ID';
      const ruri = app?.redirect_uris?.[0] || 'https://your-app.com/auth/callback';
      const issuer = 'http://localhost:8787';
      return {
        sdk: `<!-- 1. 引入 Polaris 快捷登录 SDK（类似 Google Identity Services） -->
<script src="${issuer}/sdk/polaris-auth.js"></script>

<!-- 2. 放置登录按钮容器 -->
<div id="polaris-login"></div>

<script>
  PolarisAuth.renderButton('#polaris-login', {
    clientId: '${cid}',
    redirectUri: '${ruri}',
    scope: 'openid profile email',
    mode: 'popup', // 支持 'popup'（弹窗快捷登录）或 'redirect'（跳转登录）
    text: '使用 Polaris 账号登录',
    onSuccess(result) {
      console.log('用户信息:', result.user);
      console.log('Access Token:', result.access_token);
      console.log('ID Token (ES256 JWT):', result.id_token);
    },
    onError(err) {
      console.error('登录失败:', err.message);
    }
  });
</script>`,
        oidc: `# OIDC 自动发现地址（兼容 NextAuth / Auth.js / Keycloak / Passport / OpenID Client）
Discovery URL:  ${issuer}/.well-known/openid-configuration
JWKS Endpoint:  ${issuer}/.well-known/jwks.json
Authorize URL:  ${issuer}/oauth/authorize
Token Endpoint: ${issuer}/oauth/token
UserInfo URL:   ${issuer}/oauth/userinfo
Revoke URL:     ${issuer}/oauth/revoke
Introspect URL: ${issuer}/oauth/introspect

# 示例跳转授权链接：
${issuer}/oauth/authorize?client_id=${encodeURIComponent(cid)}&redirect_uri=${encodeURIComponent(ruri)}&response_type=code&scope=openid%20profile%20email&state=random_state_123`,
        node: `// Node.js 后端换取 Token 并获取用户信息
const tokenResp = await fetch('${issuer}/oauth/token', {
  method: 'POST',
  headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams({
    grant_type: 'authorization_code',
    client_id: '${cid}',
    client_secret: process.env.POLARIS_CLIENT_SECRET,
    code: req.query.code,
    redirect_uri: '${ruri}'
  })
});
const tokens = await tokenResp.json();

const userResp = await fetch('${issuer}/oauth/userinfo', {
  headers: { Authorization: 'Bearer ' + tokens.access_token }
});
const profile = await userResp.json();
console.log(profile); // { sub, preferred_username, email, email_verified, two_factor_enabled }`,
        python: `# Python (requests / FastAPI / Flask) 后端换取 Token
import os, requests

token_res = requests.post('${issuer}/oauth/token', data={
    'grant_type': 'authorization_code',
    'client_id': '${cid}',
    'client_secret': os.environ['POLARIS_CLIENT_SECRET'],
    'code': code,
    'redirect_uri': '${ruri}',
}).json()

user = requests.get('${issuer}/oauth/userinfo', headers={
    'Authorization': f"Bearer {token_res['access_token']}"
}).json()
print(user)`
      };
    };

    const load = async () => {
      const me = await api('/api/id/me');
      if (!me.authenticated) {
        root.innerHTML = `
          <div class="card" style="max-width:600px;margin:0 auto">
            <span class="eyebrow">Polaris 开发者中心</span>
            <h1>接入 Polaris 快捷登录 API</h1>
            <p class="muted" style="margin-bottom:18px">登录你的 Polaris 账号后，即可创建 OAuth 2.0 / OIDC 应用、管理 Client ID 与密钥、配置回调地址，并在线测试弹窗快捷登录。</p>
            <a class="btn btn-primary" href="/signin?continue=%2Fdevelopers">登录以进入开发者中心</a>
          </div>
        `;
        return;
      }

      const { csrf, user } = me;
      const devData = await api('/api/id/dev/apps');
      const apps = devData.apps || [];
      const quota = devData.quota || { tier: 'Free', daily_limit: 500, daily_used: 0, max_apps: 5, apps_used: apps.length, expires_at: null };
      const dailyPct = quota.daily_limit === 0 ? 15 : Math.min(100, Math.round((quota.daily_used / Math.max(1, quota.daily_limit)) * 100));
      const appsPct = quota.max_apps === 0 ? 15 : Math.min(100, Math.round((quota.apps_used / Math.max(1, quota.max_apps)) * 100));
      const fmtLimit = (v) => v === 0 ? '不限' : String(v);
      if (!selectedClientId && apps.length) selectedClientId = apps[0].client_id;
      const selectedApp = apps.find((a) => a.client_id === selectedClientId) || apps[0] || null;
      const snippets = buildSnippets(selectedApp);

      const appsHtml = apps.length ? apps.map((a) => {
        const st = a.stats || { total: 0, success: 0, failure: 0, blocked: 0, last_24h: 0, success_rate: 100 };
        const failTotal = (st.failure || 0) + (st.blocked || 0);
        return `
        <div class="app-item" style="${a.client_id === selectedApp?.client_id ? 'border-color:var(--accent)' : ''}">
          <div class="app-item-head">
            <div>
              <h3 style="margin:0 0 4px">${esc(a.name)} <span class="pill">${esc(a.app_type.toUpperCase())}</span></h3>
              ${a.description ? `<p class="muted" style="font-size:13px">${esc(a.description)}</p>` : ''}
            </div>
            <span class="pill ok">已授权用户: ${a.authorized_users || 0}</span>
          </div>
          <div class="stat-grid">
            <div class="stat-box"><div class="stat-label">总验证次数 (24h: ${st.last_24h})</div><div class="stat-val">${st.total}</div></div>
            <div class="stat-box"><div class="stat-label">验证成功</div><div class="stat-val ok">${st.success}</div></div>
            <div class="stat-box"><div class="stat-label">失败 / 拦截</div><div class="stat-val ${failTotal > 0 ? 'bad' : ''}">${st.failure} / ${st.blocked}</div></div>
            <div class="stat-box"><div class="stat-label">成功率</div><div class="stat-val">${st.success_rate}%</div></div>
          </div>
          <div style="margin-top:8px;font-size:13px;display:grid;gap:6px">
            <div>Client ID: <span class="inline-code">${esc(a.client_id)}</span> <button type="button" class="btn btn-sm" data-copy="${esc(a.client_id)}">复制</button></div>
            <div>Client Secret: <span class="inline-code">${esc(a.secret_prefix || '未设置')}</span></div>
            <div>Redirect URIs: ${a.redirect_uris.map((u) => `<span class="inline-code">${esc(u)}</span>`).join(' ')}</div>
          </div>
          <div style="margin-top:10px;padding-top:10px;border-top:1px solid var(--border);font-size:12.5px;display:grid;gap:8px">
            <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
              <span class="muted">人机验证:</span>
              <select data-sec-bot="${esc(a.client_id)}" style="height:30px;padding:0 8px;border:1px solid var(--border);border-radius:6px;background:var(--surface);color:var(--text);font-size:12.5px">
                <option value="auto"${a.bot_protection === 'auto' ? ' selected' : ''}>智能风控触发 (信誉&lt;75)</option>
                <option value="always"${a.bot_protection === 'always' ? ' selected' : ''}>始终要求人机验证</option>
                <option value="off"${a.bot_protection === 'off' ? ' selected' : ''}>关闭</option>
              </select>
              <span class="muted">最低信誉分:</span>
              <input type="number" min="0" max="100" value="${a.min_reputation ?? 30}" data-sec-rep="${esc(a.client_id)}" style="width:68px;height:30px;padding:0 8px;border:1px solid var(--border);border-radius:6px;background:var(--surface);color:var(--text);font-size:12.5px">
              <label style="display:inline-flex;align-items:center;gap:5px;color:var(--text-2)"><input type="checkbox" data-sec-env="${esc(a.client_id)}"${a.strict_env_check !== false ? ' checked' : ''}> 全套环境风控（防无头/自动化/代理）</label>
            </div>
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px">
              <input type="text" data-sec-countries="${esc(a.client_id)}" value="${esc((a.blocked_countries || []).join(', '))}" placeholder="黑名单地区代码，如 KP, IR, RU, TOR" style="height:32px;padding:0 9px;border:1px solid var(--border);border-radius:6px;background:var(--surface);color:var(--text);font-size:12.5px;font-family:var(--mono)">
              <input type="text" data-sec-ips="${esc(a.client_id)}" value="${esc((a.blocked_ips || []).join(', '))}" placeholder="黑名单 IP/CIDR，如 1.2.3.4, 10.0.0.0/8" style="height:32px;padding:0 9px;border:1px solid var(--border);border-radius:6px;background:var(--surface);color:var(--text);font-size:12.5px;font-family:var(--mono)">
            </div>
            <div><button type="button" class="btn btn-sm" data-save-sec="${esc(a.client_id)}">保存风控与黑名单</button></div>
          </div>
          <div class="app-actions">
            <button type="button" class="btn btn-sm btn-primary" data-test-app="${esc(a.client_id)}">在线测试登录</button>
            <button type="button" class="btn btn-sm btn-accent" data-subs-app="${esc(a.client_id)}">订阅激活链接</button>
            <button type="button" class="btn btn-sm" data-logs-app="${esc(a.client_id)}">验证日志</button>
            <button type="button" class="btn btn-sm" data-select-app="${esc(a.client_id)}">生成代码</button>
            <button type="button" class="btn btn-sm" data-edit-app="${esc(a.client_id)}">编辑 / 修改回调</button>
            <button type="button" class="btn btn-sm" data-rotate-app="${esc(a.client_id)}">重置 Secret</button>
            <button type="button" class="btn btn-sm btn-danger" data-delete-app="${esc(a.client_id)}">删除</button>
          </div>
          <div id="edit-${esc(a.client_id)}" hidden style="margin-top:14px"></div>
          <div id="subs-${esc(a.client_id)}" hidden style="margin-top:14px"></div>
          <div id="logs-${esc(a.client_id)}" hidden style="margin-top:14px"></div>
        </div>
      `; }).join('') : '<p class="muted">你还没有创建 OAuth 应用。在右侧表单中创建一个应用，即可立即获得 Client ID、Client Secret 与在线测试能力。</p>';

      root.innerHTML = `
        <div class="card">
          <div class="card-head" style="margin-bottom:0">
            <div style="display:flex;align-items:center;gap:14px;flex-wrap:wrap">
              ${renderAvatar(user)}
              <div>
                <span class="eyebrow" style="margin-bottom:4px">Polaris 开发者中心 · OAuth 2.0 / OIDC</span>
                <h1 style="margin:0 0 4px">应用与快捷登录 API 管理</h1>
                <p class="muted">${esc(user.username)} (${esc(user.email)}) · 账号 ID <span class="uid-chip">${esc(user.account_id || user.id)}</span></p>
              </div>
            </div>
            <div style="display:flex;gap:8px;flex-wrap:wrap">
              <a class="btn" href="/.well-known/openid-configuration" target="_blank" rel="noopener">OIDC Discovery</a>
              <a class="btn" href="/.well-known/jwks.json" target="_blank" rel="noopener">JWKS 公钥</a>
              <a class="btn" href="/security">个人与安全</a>
            </div>
          </div>
          <div class="quota-strip">
            <div class="quota-item">
              <div class="quota-head"><span>PolarisAuth 订阅档位</span><span class="pill tier">${esc(quota.tier)}</span></div>
              <div class="quota-num" style="margin-top:6px">${quota.is_subscribed ? (quota.expires_at ? '有效期至 ' + esc(fmtTime(quota.expires_at).slice(0, 10)) : '永久有效') : '免费基础版'}</div>
            </div>
            <div class="quota-item">
              <div class="quota-head"><span>今日验证配额（含全部申请）</span><span class="quota-num">${quota.daily_used} / ${fmtLimit(quota.daily_limit)}</span></div>
              <div class="rep-bar-track"><div class="rep-bar-fill ${quota.daily_limit > 0 && dailyPct >= 90 ? 'bad' : 'ok'}" style="width:${dailyPct}%"></div></div>
            </div>
            <div class="quota-item">
              <div class="quota-head"><span>已创建应用配额</span><span class="quota-num">${quota.apps_used} / ${fmtLimit(quota.max_apps)}</span></div>
              <div class="rep-bar-track"><div class="rep-bar-fill ${quota.max_apps > 0 && appsPct >= 100 ? 'bad' : ''}" style="width:${appsPct}%"></div></div>
            </div>
          </div>
        </div>

        <div id="dev-notice" class="notice" hidden></div>
        ${latestSecretBanner ? `
          <div class="notice success" id="secret-banner">
            <strong>请立即保存应用密钥（Client Secret 仅显示一次）：</strong>
            <div style="margin-top:8px">Client ID: <span class="inline-code">${esc(latestSecretBanner.client_id)}</span></div>
            <div style="margin-top:6px">Client Secret: <span class="inline-code">${esc(latestSecretBanner.client_secret)}</span>
              <button type="button" class="btn btn-sm" id="copy-new-secret">复制 Secret</button>
            </div>
          </div>
        ` : ''}

        <div class="ws-layout" style="margin-top:20px">
          <aside class="ws-sidebar" aria-label="开发者中心导航">
            <button type="button" class="ws-nav-btn" data-dev-tab="apps" aria-current="${activeDevTab === 'apps' ? 'true' : 'false'}"><span>我的应用</span><span class="pill">${apps.length}</span></button>
            <button type="button" class="ws-nav-btn" data-dev-tab="create" aria-current="${activeDevTab === 'create' ? 'true' : 'false'}"><span>+ 创建新应用</span></button>
            <button type="button" class="ws-nav-btn" data-dev-tab="docs" aria-current="${activeDevTab === 'docs' ? 'true' : 'false'}"><span>接入文档与 SDK</span></button>
          </aside>

          <div class="ws-content">
            <div data-dev-panel="apps" ${activeDevTab !== 'apps' ? 'hidden' : ''}>
              ${appsHtml}
              <section class="card" id="dev-playground-out" hidden>
                <div class="card-head"><h2>在线测试登录结果 (Live OAuth Playground)</h2></div>
                <div class="code-box"><pre id="dev-playground-json"></pre></div>
              </section>
            </div>

            <div data-dev-panel="create" ${activeDevTab !== 'create' ? 'hidden' : ''}>
              <section class="card" style="max-width:680px">
                <div class="card-head"><div><h2>创建新 OAuth 应用</h2><p class="muted">创建后立即获得 Client ID、Client Secret 与在线弹窗测试能力。</p></div></div>
                <form id="dev-create-form">
                  <div class="grid-2">
                    <div class="field">
                      <label>应用名称 *</label>
                      <input name="name" type="text" maxlength="64" placeholder="例如：My Awesome App" required>
                    </div>
                    <div class="field">
                      <label>应用类型</label>
                      <select name="app_type">
                        <option value="web">Web 服务端应用 (Confidential + PKCE)</option>
                        <option value="spa">纯前端 SPA / 弹窗快捷登录 (PKCE Public)</option>
                        <option value="native">移动端 / 桌面端原生应用 (PKCE Public)</option>
                      </select>
                    </div>
                  </div>
                  <div class="field">
                    <label>应用简介</label>
                    <input name="description" type="text" maxlength="240" placeholder="展示在授权登录页的应用说明">
                  </div>
                  <div class="field">
                    <label>主页 URL</label>
                    <input name="homepage_url" type="url" placeholder="https://example.com">
                  </div>
                  <div class="field">
                    <label>回调地址 Redirect URIs（每行一个）*</label>
                    <textarea name="redirect_uris" required>http://localhost:8787/developers/callback</textarea>
                  </div>
                  <div class="field">
                    <label>允许的权限范围 (Scopes)</label>
                    <div style="display:flex;gap:14px;flex-wrap:wrap;font-size:13px">
                      <label><input type="checkbox" name="scopes" value="openid" checked> openid</label>
                      <label><input type="checkbox" name="scopes" value="profile" checked> profile</label>
                      <label><input type="checkbox" name="scopes" value="email" checked> email</label>
                      <label><input type="checkbox" name="scopes" value="offline_access" checked> offline_access</label>
                    </div>
                  </div>
                  <div class="grid-2">
                    <div class="field">
                      <label>人机验证策略</label>
                      <select name="bot_protection">
                        <option value="auto">智能风控触发（推荐）</option>
                        <option value="always">始终开启人机验证</option>
                        <option value="off">关闭</option>
                      </select>
                    </div>
                    <div class="field">
                      <label>最低信誉分门槛 (0-100)</label>
                      <input name="min_reputation" type="text" value="30" placeholder="30">
                    </div>
                  </div>
                  <button type="submit" class="btn btn-primary btn-wide">创建应用并生成凭据</button>
                </form>
              </section>
            </div>

            <div data-dev-panel="docs" ${activeDevTab !== 'docs' ? 'hidden' : ''}>
              <section class="card">
                <div class="card-head">
                  <div>
                    <h2>接入文档与代码示例</h2>
                    <p class="muted">当前示例已自动填入应用：<strong>${esc(selectedApp ? selectedApp.name : '示例应用')}</strong> (<span class="inline-code">${esc(selectedApp ? selectedApp.client_id : 'YOUR_CLIENT_ID')}</span>) · <a href="https://example.com" target="_blank" rel="noopener">查看在线 Demo (test.polarise.lol)</a></p>
                  </div>
                </div>

                <div class="grid-2" style="margin-bottom:18px">
                  <div style="border:1px solid var(--border);border-radius:10px;padding:16px;background:var(--bg)">
                    <h3>核心协议端点 (OAuth 2.0 / OIDC)</h3>
                    <div class="table-wrap">
                      <table>
                        <tbody>
                          <tr><th>Discovery</th><td><span class="inline-code">GET /.well-known/openid-configuration</span></td></tr>
                          <tr><th>JWKS 公钥</th><td><span class="inline-code">GET /.well-known/jwks.json</span> (ES256)</td></tr>
                          <tr><th>授权页</th><td><span class="inline-code">GET /oauth/authorize</span></td></tr>
                          <tr><th>换取令牌</th><td><span class="inline-code">POST /oauth/token</span></td></tr>
                          <tr><th>用户信息</th><td><span class="inline-code">GET /oauth/userinfo</span></td></tr>
                          <tr><th>撤销 / 自省</th><td><span class="inline-code">POST /oauth/revoke</span> · <span class="inline-code">/oauth/introspect</span></td></tr>
                        </tbody>
                      </table>
                    </div>
                  </div>
                  <div style="border:1px solid var(--border);border-radius:10px;padding:16px;background:var(--bg)">
                    <h3>UserInfo &amp; ID Token 字段说明</h3>
                    <div class="table-wrap">
                      <table>
                        <tbody>
                          <tr><th><span class="inline-code">sub</span> / <span class="inline-code">account_id</span></th><td>Polaris 账号唯一永久 ID（openid）</td></tr>
                          <tr><th><span class="inline-code">preferred_username</span></th><td>用户名（profile）</td></tr>
                          <tr><th><span class="inline-code">picture</span></th><td>自定义头像 URL（profile）</td></tr>
                          <tr><th><span class="inline-code">email</span> / <span class="inline-code">email_verified</span></th><td>邮箱地址与验证状态（email）</td></tr>
                          <tr><th><span class="inline-code">reputation_score</span></th><td>账号信誉分 0–100（profile）</td></tr>
                          <tr><th><span class="inline-code">two_factor_enabled</span></th><td>是否开启 2FA（profile）</td></tr>
                        </tbody>
                      </table>
                    </div>
                  </div>
                </div>

                <div class="tabs" id="doc-tabs">
                  <button type="button" class="tab-btn" data-doc="sdk" aria-selected="true">前端快捷登录 SDK</button>
                  <button type="button" class="tab-btn" data-doc="oidc" aria-selected="false">OAuth / OIDC 参数</button>
                  <button type="button" class="tab-btn" data-doc="node" aria-selected="false">Node.js 服务端</button>
                  <button type="button" class="tab-btn" data-doc="python" aria-selected="false">Python 服务端</button>
                </div>
                <div class="code-box"><pre id="doc-code"></pre></div>
                <button type="button" id="doc-copy-btn" class="btn btn-sm">复制代码</button>
              </section>
            </div>
          </div>
        </div>
      `;

      $$('[data-dev-tab]', root).forEach((btn) => btn.addEventListener('click', () => {
        activeDevTab = btn.dataset.devTab;
        $$('[data-dev-tab]', root).forEach((b) => b.setAttribute('aria-current', b.dataset.devTab === activeDevTab ? 'true' : 'false'));
        $$('[data-dev-panel]', root).forEach((p) => { p.hidden = p.dataset.devPanel !== activeDevTab; });
      }));

      const devNotice = $('#dev-notice', root);
      enhanceSelects(root);
      const docCode = $('#doc-code', root);
      let activeDoc = 'sdk';
      const renderDoc = () => {
        docCode.textContent = snippets[activeDoc];
        $$('#doc-tabs .tab-btn', root).forEach((b) => b.setAttribute('aria-selected', b.dataset.doc === activeDoc ? 'true' : 'false'));
      };
      renderDoc();
      $$('#doc-tabs .tab-btn', root).forEach((b) => b.addEventListener('click', () => { activeDoc = b.dataset.doc; renderDoc(); }));
      $('#doc-copy-btn', root).addEventListener('click', (e) => copyText(snippets[activeDoc], e.currentTarget));

      if ($('#copy-new-secret', root)) {
        $('#copy-new-secret', root).addEventListener('click', (e) => copyText(latestSecretBanner.client_secret, e.currentTarget));
      }

      $$('[data-copy]', root).forEach((b) => b.addEventListener('click', () => copyText(b.dataset.copy, b)));
      $$('[data-select-app]', root).forEach((b) => b.addEventListener('click', () => { selectedClientId = b.dataset.selectApp; activeDevTab = 'docs'; load(); }));

      // Save App Security Policy & Blacklists
      $$('[data-save-sec]', root).forEach((b) => b.addEventListener('click', async () => {
        const cid = b.dataset.saveSec;
        const botVal = $(`[data-sec-bot="${cid}"]`, root)?.value || 'auto';
        const repVal = Number($(`[data-sec-rep="${cid}"]`, root)?.value ?? 30);
        const envVal = !!$(`[data-sec-env="${cid}"]`, root)?.checked;
        const countriesVal = $(`[data-sec-countries="${cid}"]`, root)?.value || '';
        const ipsVal = $(`[data-sec-ips="${cid}"]`, root)?.value || '';
        b.disabled = true;
        try {
          await api('/api/id/dev/apps/security', {
            method: 'POST', headers: { 'X-CSRF-Token': csrf },
            body: {
              client_id: cid,
              bot_protection: botVal,
              min_reputation: repVal,
              strict_env_check: envVal,
              blocked_countries: countriesVal,
              blocked_ips: ipsVal
            }
          });
          showNotice(devNotice, '已保存该应用的风控策略与地区/IP 黑名单。', 'success');
        } catch (err) {
          showNotice(devNotice, err.message, 'error');
        } finally { b.disabled = false; }
      }));

      // Subscription Activation Links Manager per App
      $$('[data-subs-app]', root).forEach((b) => b.addEventListener('click', async () => {
        const cid = b.dataset.subsApp;
        const box = $(`#subs-${cid}`, root);
        if (!box) return;
        if (!box.hidden) { box.hidden = true; return; }
        box.hidden = false;
        const loadLinks = async (newUrl = '') => {
          box.innerHTML = loaderHtml('正在加载订阅激活链接…', true);
          try {
            const { links, is_platform_app } = await api(`/api/id/dev/sub-links?client_id=${encodeURIComponent(cid)}`);
            box.innerHTML = `
              <div style="border:1px solid var(--border);border-radius:10px;padding:16px;background:var(--surface-3)">
                <div class="card-head" style="margin-bottom:12px">
                  <div>
                    <h3>订阅激活链接管理 ${is_platform_app ? '<span class="pill tier">PolarisAuth 平台配额订阅</span>' : ''}</h3>
                    <p class="muted" style="font-size:12px">${is_platform_app ? '用户打开此链接激活后，将直接提升其在 Polaris验证服务 的每日验证上限与应用数上限。' : '用户打开链接激活后，你的应用在 OIDC UserInfo / ID Token 中将收到该用户的 subscription 订阅状态。'}</p>
                  </div>
                </div>
                ${newUrl ? `<div class="notice success"><strong>订阅激活链接已生成：</strong> <span class="inline-code">${esc(newUrl)}</span> <button type="button" class="btn btn-sm" id="copy-sub-url-${esc(cid)}">复制链接</button></div>` : ''}
                <form class="sub-create-form" novalidate style="display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:8px;align-items:end;margin-bottom:14px">
                  <div class="field" style="margin:0"><label>订阅档位</label><input name="tier" type="text" value="Pro" maxlength="32"></div>
                  <div class="field" style="margin:0"><label>有效天数 (0=永久)</label><input name="duration_days" type="number" inputmode="numeric" value="30"></div>
                  <div class="field" style="margin:0"><label>可激活人数 (0=不限)</label><input name="max_uses" type="number" inputmode="numeric" value="1"></div>
                  ${is_platform_app ? `
                    <div class="field" style="margin:0"><label>每日上限 (0=无限)</label><input name="daily_limit" type="number" inputmode="numeric" value="0"></div>
                    <div class="field" style="margin:0"><label>应用上限 (0=无限)</label><input name="max_apps" type="number" inputmode="numeric" value="0"></div>
                  ` : ''}
                  <button type="submit" class="btn btn-sm btn-primary" style="height:38px">生成激活链接</button>
                </form>
                <div class="table-wrap">
                  <table>
                    <thead><tr><th>链接前缀</th><th>档位</th><th>时长</th>${is_platform_app ? '<th>提升配额</th>' : ''}<th>已用 / 上限</th><th>状态</th><th>操作</th></tr></thead>
                    <tbody>
                      ${links.length ? links.map((l) => `
                        <tr>
                          <td><span class="inline-code">${esc(l.code_preview)}</span></td>
                          <td><span class="pill tier">${esc(l.tier)}</span></td>
                          <td>${l.duration_days > 0 ? l.duration_days + ' 天' : '永久'}</td>
                          ${is_platform_app ? `<td>${l.daily_limit === 0 ? '无限' : l.daily_limit + '/天'} · ${l.max_apps === 0 ? '无限应用' : l.max_apps + ' 应用'}</td>` : ''}
                          <td>${l.used_count} / ${l.max_uses === 0 ? '不限' : l.max_uses}</td>
                          <td><span class="pill ${l.revoked_at ? 'warn' : (l.max_uses > 0 && l.used_count >= l.max_uses ? '' : 'ok')}">${l.revoked_at ? '已撤销' : (l.max_uses > 0 && l.used_count >= l.max_uses ? '已领完' : '可用')}</span></td>
                          <td>${!l.revoked_at ? `<button type="button" class="btn btn-sm btn-danger" data-revoke-sub="${esc(l.code_hash)}">撤销</button>` : '—'}</td>
                        </tr>
                      `).join('') : `<tr><td colspan="${is_platform_app ? 7 : 6}" class="muted">尚未创建订阅激活链接。</td></tr>`}
                    </tbody>
                  </table>
                </div>
              </div>
            `;
            if (newUrl) {
              $(`#copy-sub-url-${cid}`, box)?.addEventListener('click', (e) => copyText(newUrl, e.currentTarget));
            }
            $('.sub-create-form', box)?.addEventListener('submit', async (ev) => {
              ev.preventDefault();
              const fd = new FormData(ev.target);
              try {
                const res = await api('/api/id/dev/sub-links', {
                  method: 'POST', headers: { 'X-CSRF-Token': csrf },
                  body: {
                    client_id: cid,
                    tier: fd.get('tier'),
                    duration_days: Number(fd.get('duration_days') ?? 30),
                    max_uses: Number(fd.get('max_uses') ?? 1),
                    daily_limit: Number(fd.get('daily_limit') ?? 5000),
                    max_apps: Number(fd.get('max_apps') ?? 20)
                  }
                });
                await loadLinks(res.link_url);
              } catch (err) { showNotice(devNotice, err.message, 'error'); }
            });
            $$('[data-revoke-sub]', box).forEach((rb) => rb.addEventListener('click', async () => {
              try {
                await api('/api/id/dev/sub-links/revoke', {
                  method: 'POST', headers: { 'X-CSRF-Token': csrf },
                  body: { client_id: cid, code_hash: rb.dataset.revokeSub }
                });
                await loadLinks();
              } catch (err) { showNotice(devNotice, err.message, 'error'); }
            }));
          } catch (err) {
            box.innerHTML = `<p class="notice error">${esc(err.message)}</p>`;
          }
        };
        await loadLinks();
      }));

      // View Verification Audit Logs
      $$('[data-logs-app]', root).forEach((b) => b.addEventListener('click', async () => {
        const cid = b.dataset.logsApp;
        const box = $(`#logs-${cid}`, root);
        if (!box) return;
        if (!box.hidden) { box.hidden = true; return; }
        box.hidden = false;
        box.innerHTML = loaderHtml('正在加载验证记录…', true);
        try {
          const { logs } = await api(`/api/id/dev/apps/logs?client_id=${encodeURIComponent(cid)}`);
          if (!logs.length) {
            box.innerHTML = '<p class="muted">暂无验证记录。</p>';
            return;
          }
          box.innerHTML = `
            <div class="table-wrap">
              <table>
                <thead><tr><th>时间</th><th>阶段</th><th>结果</th><th>用户</th><th>信誉分</th><th>地区 / IP</th><th>风控标记与说明</th></tr></thead>
                <tbody>
                  ${logs.map((l) => `
                    <tr>
                      <td>${esc(fmtTime(l.created_at))}</td>
                      <td><span class="inline-code">${esc(l.stage)}</span></td>
                      <td><span class="pill ${l.outcome === 'success' ? 'ok' : 'warn'}">${esc(l.outcome === 'success' ? '成功' : (l.outcome === 'blocked' ? '拦截' : '失败'))}</span></td>
                      <td>${esc(l.username || '—')}</td>
                      <td>${l.reputation_score ?? '—'}</td>
                      <td><span class="inline-code">${esc((l.country ? l.country + ' · ' : '') + (l.ip || '—'))}</span></td>
                      <td>${esc(l.reason || '—')}${Array.isArray(l.risk_flags) && l.risk_flags.length ? ' <span class="inline-code">' + esc(l.risk_flags.join(', ')) + '</span>' : ''}</td>
                    </tr>
                  `).join('')}
                </tbody>
              </table>
            </div>
          `;
        } catch (err) {
          box.innerHTML = `<p class="notice error">${esc(err.message)}</p>`;
        }
      }));

      // Live Popup Playground Test
      $$('[data-test-app]', root).forEach((b) => b.addEventListener('click', async () => {
        const app = apps.find((x) => x.client_id === b.dataset.testApp);
        if (!app) return;
        const cbUri = app.redirect_uris.find((u) => u.startsWith(location.origin)) || app.redirect_uris[0];
        if (!window.PolarisAuth) return showNotice(devNotice, 'SDK 尚未加载。', 'error');
        showNotice(devNotice, '正在打开 Polaris 快捷登录测试弹窗…');
        try {
          const result = await window.PolarisAuth.signInPopup({
            clientId: app.client_id,
            redirectUri: cbUri,
            scope: app.scopes.join(' ')
          });
          showNotice(devNotice, '测试登录成功！已获取 Access Token、ES256 ID Token 与 UserInfo。', 'success');
          const out = $('#dev-playground-out', root);
          out.hidden = false;
          $('#dev-playground-json', root).textContent = JSON.stringify(result, null, 2);
          out.scrollIntoView({ behavior: 'smooth' });
        } catch (err) {
          showNotice(devNotice, '测试登录未完成：' + err.message, 'error');
        }
      }));

      // Create App
      $('#dev-create-form', root).addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const btn = ev.target.querySelector('button[type="submit"]');
        btn.disabled = true;
        try {
          const fd = new FormData(ev.target);
          const scopes = fd.getAll('scopes');
          const res = await api('/api/id/dev/apps', {
            method: 'POST',
            headers: { 'X-CSRF-Token': csrf },
            body: {
              name: fd.get('name'),
              description: fd.get('description'),
              app_type: fd.get('app_type'),
              homepage_url: fd.get('homepage_url'),
              redirect_uris: fd.get('redirect_uris'),
              bot_protection: fd.get('bot_protection'),
              min_reputation: Number(fd.get('min_reputation') ?? 30),
              scopes
            }
          });
          latestSecretBanner = { client_id: res.app.client_id, client_secret: res.app.client_secret };
          selectedClientId = res.app.client_id;
          activeDevTab = 'apps';
          await load();
        } catch (err) {
          showNotice(devNotice, err.message, 'error');
          btn.disabled = false;
        }
      });


      // Edit App (name / description / homepage / type / redirect URIs / scopes)
      $$('[data-edit-app]', root).forEach((b) => b.addEventListener('click', () => {
        const cid = b.dataset.editApp;
        const app = apps.find((x) => x.client_id === cid);
        const box = $(`#edit-${cid}`, root);
        if (!app || !box) return;
        if (!box.hidden) { box.hidden = true; box.innerHTML = ''; return; }
        box.hidden = false;
        const sc = new Set(app.scopes || []);
        const opt = (v, label) => `<option value="${v}"${app.app_type === v ? ' selected' : ''}>${label}</option>`;
        box.innerHTML = `
          <form class="app-edit-form" data-edit-form="${esc(cid)}" style="border:1px solid var(--border);border-radius:10px;padding:16px;background:var(--bg)">
            <h3 style="margin:0 0 12px">编辑应用 · ${esc(app.name)}</h3>
            <div class="grid-2">
              <div class="field"><label>应用名称 *</label><input name="name" type="text" maxlength="64" required value="${esc(app.name)}"></div>
              <div class="field"><label>应用类型</label><select name="app_type">
                ${opt('web', 'Web 服务端应用 (Confidential + PKCE)')}
                ${opt('spa', '纯前端 SPA / 弹窗快捷登录 (PKCE Public)')}
                ${opt('native', '移动端 / 桌面端原生应用 (PKCE Public)')}
              </select></div>
            </div>
            <div class="field"><label>应用简介</label><input name="description" type="text" maxlength="240" value="${esc(app.description || '')}"></div>
            <div class="field"><label>主页 URL</label><input name="homepage_url" type="url" value="${esc(app.homepage_url || '')}" placeholder="https://example.com"></div>
            <div class="field"><label>回调地址 Redirect URIs（每行一个）*</label><textarea name="redirect_uris" required>${esc((app.redirect_uris || []).join('\n'))}</textarea>
              <p class="muted" style="font-size:12px;margin-top:4px">保存后立即生效：只有列表中的地址可以作为回调，按完整字符串精确匹配。</p></div>
            <div class="field"><label>允许的权限范围 (Scopes)</label>
              <div style="display:flex;gap:14px;flex-wrap:wrap;font-size:13px">
                ${['openid', 'profile', 'email', 'offline_access'].map((sname) => `<label><input type="checkbox" name="scopes" value="${sname}"${sc.has(sname) ? ' checked' : ''}> ${sname}</label>`).join('')}
              </div>
            </div>
            <div class="notice error" data-edit-error hidden></div>
            <div style="display:flex;gap:8px;flex-wrap:wrap">
              <button type="submit" class="btn btn-primary btn-sm">保存修改</button>
              <button type="button" class="btn btn-sm" data-edit-cancel>取消</button>
            </div>
          </form>`;
        enhanceSelects(box);
        $('[data-edit-cancel]', box).addEventListener('click', () => { box.hidden = true; box.innerHTML = ''; });
        $('form', box).addEventListener('submit', async (ev) => {
          ev.preventDefault();
          const form = ev.target;
          const errBox = $('[data-edit-error]', form);
          const btn = form.querySelector('button[type="submit"]');
          const fd = new FormData(form);
          const name = String(fd.get('name') || '').trim();
          const homepage = String(fd.get('homepage_url') || '').trim();
          const uris = String(fd.get('redirect_uris') || '').split(/[\r\n,]+/).map((x) => x.trim()).filter(Boolean);
          const showErr = (m) => { errBox.hidden = false; errBox.textContent = m; };
          errBox.hidden = true;
          if (name.length < 2) return showErr('应用名称至少 2 个字符。');
          if (!uris.length) return showErr('请至少保留一个回调地址（Redirect URI）。');
          const bad = uris.find((u) => { try { const x = new URL(u); return !(x.protocol === 'https:' || (x.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(x.hostname))); } catch { return true; } });
          if (bad) return showErr(`回调地址格式无效（需 https:// 或 http://localhost）：${bad}`);
          btn.disabled = true;
          try {
            await api('/api/id/dev/apps/update', {
              method: 'POST', headers: { 'X-CSRF-Token': csrf },
              body: {
                client_id: cid,
                name,
                description: fd.get('description'),
                homepage_url: homepage,
                app_type: fd.get('app_type'),
                redirect_uris: uris,
                scopes: fd.getAll('scopes')
              }
            });
            await load();
            showNotice($('#dev-notice', root), `应用「${name}」的设置已保存。`, 'success');
          } catch (err) {
            showErr(err.message);
            btn.disabled = false;
          }
        });
        box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }));

      // Rotate Secret
      $$('[data-rotate-app]', root).forEach((b) => b.addEventListener('click', async () => {
        if (!await uiConfirm('确认重置此应用的 Client Secret？旧密钥将立即失效。', { title: '重置 Client Secret', confirmText: '确认重置', danger: true })) return;
        try {
          const res = await api('/api/id/dev/apps/rotate-secret', {
            method: 'POST', headers: { 'X-CSRF-Token': csrf }, body: { client_id: b.dataset.rotateApp }
          });
          latestSecretBanner = { client_id: res.client_id, client_secret: res.client_secret };
          await load();
        } catch (err) { showNotice(devNotice, err.message, 'error'); }
      }));

      // Delete App
      $$('[data-delete-app]', root).forEach((b) => b.addEventListener('click', async () => {
        if (!await uiConfirm('确认删除此 OAuth 应用？所有已颁发的令牌将失效。', { title: '删除应用', confirmText: '确认删除', danger: true })) return;
        try {
          await api('/api/id/dev/apps/delete', {
            method: 'POST', headers: { 'X-CSRF-Token': csrf }, body: { client_id: b.dataset.deleteApp }
          });
          if (selectedClientId === b.dataset.deleteApp) selectedClientId = '';
          latestSecretBanner = null;
          await load();
        } catch (err) { showNotice(devNotice, err.message, 'error'); }
      }));
    };

    await load();
  }

  async function initPlaygroundCallback() {
    const out = $('#cb-output');
    if (!out) return;
    try {
      const res = await window.PolarisAuth.handleCallback();
      out.textContent = res ? JSON.stringify(res, null, 2) : '未检测到 OAuth 回调参数（code）。';
    } catch (err) {
      out.textContent = '回调处理失败：' + err.message;
    }
  }

  async function initSubscribe() {
    const box = $('#subscribe-box');
    if (!box) return;
    const token = decodeURIComponent(location.pathname.replace(/^\/subscribe\//, '').replace(/\/$/, ''));
    if (!token) {
      box.innerHTML = '<h1>链接无效</h1><div class="notice error">缺少订阅激活令牌。</div><a class="btn" href="/">返回首页</a>';
      return;
    }
    try {
      const info = await api(`/api/id/subscribe/info?token=${encodeURIComponent(token)}`);
      const l = info.link;
      box.innerHTML = `
        <span class="eyebrow">${info.is_platform_upgrade ? 'PolarisAuth 官方配额订阅' : '应用授权订阅激活'}</span>
        <h1>${esc(l.app_name)} · ${esc(l.tier)}</h1>
        <p class="muted">由开发者 <strong>${esc(l.creator_name)}</strong> 签发${l.app_description ? ' · ' + esc(l.app_description) : ''}</p>
        <div class="stat-grid" style="grid-template-columns:1fr 1fr;margin:18px 0">
          <div class="stat-box"><div class="stat-label">订阅档位</div><div class="stat-val">${esc(l.tier)}</div></div>
          <div class="stat-box"><div class="stat-label">有效时长</div><div class="stat-val">${l.duration_days > 0 ? l.duration_days + ' 天' : '永久'}</div></div>
          ${info.is_platform_upgrade ? `
            <div class="stat-box"><div class="stat-label">每日验证上限</div><div class="stat-val ok">${l.daily_limit === 0 ? '无限' : l.daily_limit + ' 次/天'}</div></div>
            <div class="stat-box"><div class="stat-label">应用数量上限</div><div class="stat-val ok">${l.max_apps === 0 ? '无限' : l.max_apps + ' 个'}</div></div>
          ` : ''}
        </div>
        <div id="sub-notice" class="notice" hidden></div>
        ${!info.available ? `
          <div class="notice error">${info.revoked ? '此订阅激活链接已被开发者撤销。' : '此订阅激活链接已达到最大领取次数。'}</div>
          <a class="btn btn-wide" href="/">返回 Polaris验证服务</a>
        ` : (!info.user ? `
          <p class="muted" style="margin-bottom:14px">请先登录你的 Polaris 账号以激活此订阅。</p>
          <a class="btn btn-primary btn-wide" href="/signin?continue=${encodeURIComponent(location.pathname)}">登录并激活订阅</a>
        ` : `
          <p class="muted" style="margin-bottom:14px">当前账号：<strong>${esc(info.user.username)}</strong> (${esc(info.user.email)})</p>
          <button type="button" id="sub-redeem-btn" class="btn btn-primary btn-wide">立即激活 ${esc(l.tier)} 订阅</button>
        `)}
      `;
      $('#sub-redeem-btn', box)?.addEventListener('click', async (e) => {
        const btn = e.currentTarget;
        btn.disabled = true;
        btn.textContent = '正在激活…';
        try {
          const res = await api('/api/id/subscribe/redeem', {
            method: 'POST', headers: { 'X-CSRF-Token': info.user.csrf }, body: { token }
          });
          showNotice($('#sub-notice', box), `订阅激活成功！当前档位：${res.tier}，每日验证上限 ${res.quota.daily_limit === 0 ? '无限' : res.quota.daily_limit + ' 次'}，应用上限 ${res.quota.max_apps === 0 ? '无限' : res.quota.max_apps + ' 个'}。`, 'success');
          btn.textContent = '已激活';
          const back = document.createElement('a');
          back.href = '/developers';
          back.className = 'btn btn-wide';
          back.style.marginTop = '10px';
          back.textContent = '前往开发者中心查看配额';
          btn.after(back);
        } catch (err) {
          showNotice($('#sub-notice', box), err.message, 'error');
          btn.disabled = false;
          btn.textContent = `立即激活 ${l.tier} 订阅`;
        }
      });
    } catch (err) {
      box.innerHTML = `<h1>订阅链接无效</h1><div class="notice error">${esc(err.message)}</div><a class="btn" href="/">返回首页</a>`;
    }
  }

  const page = document.body.dataset.page;
  if (page === 'home') initHome();
  else if (page === 'signin') initSignin();
  else if (page === 'authorize') initAuthorize();
  else if (page === 'security') initSecurity();
  else if (page === 'developers') initDevelopers();
  else if (page === 'subscribe') initSubscribe();
  else if (page === 'playground-callback') initPlaygroundCallback();
})();
