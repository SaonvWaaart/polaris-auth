import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const assetCache = new Map();

async function loadAsset(filename) {
  if (!assetCache.has(filename)) {
    const content = await readFile(join(HERE, 'polaris-identity-assets', filename), 'utf8');
    assetCache.set(filename, content);
  }
  return assetCache.get(filename);
}

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));

const HTML_HEADERS = {
  'Content-Type': 'text/html; charset=utf-8',
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; font-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'"
};

function layout({ title, page, nav = '', body, minimal = false, includeWebAuthn = false, includeSdk = false }) {
  const header = minimal ? '' : `
  <header class="id-header">
    <div class="id-header-inner">
      <a class="id-brand" href="/">Polaris验证服务</a>
      <nav class="id-nav" aria-label="主导航">
        <a href="/"${nav === 'home' ? ' aria-current="page"' : ''}>首页</a>
        <a href="/signin"${nav === 'signin' ? ' aria-current="page"' : ''}>登录</a>
        <a href="/security"${nav === 'security' ? ' aria-current="page"' : ''}>个人与安全</a>
        <a href="/developers"${nav === 'developers' ? ' aria-current="page"' : ''}>开发者中心</a>
      </nav>
    </div>
  </header>`;

  const footer = minimal ? '' : `
  <footer class="id-footer">
    <span>© 2026 Polaris验证服务</span>
    <span>
      <a href="/.well-known/openid-configuration">OIDC Discovery</a> ·
      <a href="/.well-known/jwks.json">JWKS</a> ·
      <a href="/developers">开发者文档</a>
    </span>
  </footer>`;

  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${esc(title)} · Polaris验证服务</title>
  <link rel="stylesheet" href="/identity-assets/identity.css?v=16">
  ${includeWebAuthn ? '<script defer src="/_polaris-webauthn.js"></script>' : ''}
  ${includeSdk ? '<script defer src="/sdk/polaris-auth.js?v=16"></script>' : ''}
  <script defer src="/identity-assets/identity.js?v=16"></script>
</head>
<body data-page="${esc(page)}">
  ${header}
  ${body}
  ${footer}
</body>
</html>`;
}

function homePage() {
  return layout({
    title: '统一身份认证与快捷登录',
    page: 'home',
    nav: 'home',
    body: `
    <main class="id-wrap">
      <section class="home-hero">
        <span class="eyebrow">Polaris Identity</span>
        <h1>Polaris验证服务</h1>
        <p>清晰、轻盈、可靠的统一身份认证与快捷登录平台。支持账号密码、邮箱验证码、二步验证、Passkey 通行密钥与标准 OAuth 2.0 / OIDC 开发者接入。</p>
        <div class="hero-actions">
          <a class="btn btn-primary" href="/signin">进入统一登录</a>
          <a class="btn" href="/developers">开发者中心</a>
          <a class="btn" href="/security">个人与安全</a>
        </div>
      </section>

      <section class="card home-status-card">
        <div id="home-account-status"><div class="loader-wrap"><span class="spinner" aria-hidden="true"></span><span>正在读取当前账号状态…</span></div></div>
      </section>

      <section class="feature-grid">
        <div class="feature-card">
          <h3>账号密码与邮箱验证</h3>
          <p>支持用户名或邮箱密码登录，以及免密码的 6 位邮箱动态验证码与一键魔法链接。</p>
        </div>
        <div class="feature-card">
          <h3>二步验证 (2FA) 与多设备同步</h3>
          <p>标准 TOTP 身份验证器、本地生成二维码、多设备扫码同步与无感密钥重绑。</p>
        </div>
        <div class="feature-card">
          <h3>Passkey 通行密钥</h3>
          <p>基于 WebAuthn / FIDO2，支持面容、指纹、Windows Hello 与硬件安全密钥无密码登录。</p>
        </div>
        <div class="feature-card">
          <h3>快捷登录 API 与风控中心</h3>
          <p>提供弹窗 JS SDK、OAuth 2.0 + PKCE、验证统计日志、人机校验、信誉评分与地区/IP 黑名单。</p>
        </div>
      </section>
    </main>`
  });
}

function signinPage() {
  return layout({
    title: '账号登录',
    page: 'signin',
    nav: 'signin',
    includeWebAuthn: true,
    body: `
    <main class="id-center">
      <div class="card">
        <div style="text-align:center;margin-bottom:14px">
          <span class="eyebrow">Polaris验证服务</span>
          <h1>登录你的账号</h1>
          <p class="muted">选择任意方式完成身份验证</p>
        </div>
        <div id="signin-widget"></div>
      </div>
    </main>`
  });
}

function authorizePage(minimal) {
  return layout({
    title: '授权登录',
    page: 'authorize',
    nav: 'signin',
    minimal,
    includeWebAuthn: true,
    body: `
    <main class="id-center" style="${minimal ? 'margin-top:20px' : ''}">
      <div class="card" id="authorize-box">
        <div class="loader-wrap"><span class="spinner" aria-hidden="true"></span><span>正在校验授权请求…</span></div>
      </div>
    </main>`
  });
}

function securityPage() {
  return layout({
    title: '个人与安全',
    page: 'security',
    nav: 'security',
    includeWebAuthn: true,
    body: `
    <main class="id-wrap" id="security-root">
      <div class="card"><div class="loader-wrap"><span class="spinner" aria-hidden="true"></span><span>正在加载账号资料与安全设置…</span></div></div>
    </main>`
  });
}

function developersPage() {
  return layout({
    title: '开发者中心',
    page: 'developers',
    nav: 'developers',
    includeSdk: true,
    body: `
    <main class="id-wrap" id="dev-root">
      <div class="card"><div class="loader-wrap"><span class="spinner" aria-hidden="true"></span><span>正在加载 Polaris 开发者中心…</span></div></div>
    </main>`
  });
}

function subscribePage() {
  return layout({
    title: '激活应用订阅',
    page: 'subscribe',
    nav: 'developers',
    body: `
    <main class="id-center">
      <div class="card" id="subscribe-box">
        <div class="loader-wrap"><span class="spinner" aria-hidden="true"></span><span>正在核验订阅激活链接…</span></div>
      </div>
    </main>`
  });
}

function playgroundCallbackPage() {
  return layout({
    title: 'OAuth 测试回调',
    page: 'playground-callback',
    nav: 'developers',
    includeSdk: true,
    body: `
    <main class="id-wrap">
      <div class="card">
        <h1>OAuth 2.0 回调测试结果</h1>
        <p class="muted" style="margin-bottom:14px">以下为使用 PKCE 自动换取的 Token 与用户信息：</p>
        <div class="code-box"><pre id="cb-output">正在处理回调…</pre></div>
        <a class="btn" href="/developers">返回开发者中心</a>
      </div>
    </main>`
  });
}

export async function handleIdentitySite(request) {
  if (!['GET', 'HEAD'].includes(request.method)) return null;
  const url = new URL(request.url);
  const path = url.pathname;
  const head = request.method === 'HEAD';

  if (path === '/identity-assets/identity.css') {
    const css = await loadAsset('identity.css');
    return new Response(head ? null : css, {
      headers: { 'Content-Type': 'text/css; charset=utf-8', 'Cache-Control': 'public, max-age=300', 'Access-Control-Allow-Origin': '*', 'X-Content-Type-Options': 'nosniff' }
    });
  }
  if (path === '/identity-assets/identity.js') {
    const js = await loadAsset('identity.js');
    return new Response(head ? null : js, {
      headers: { 'Content-Type': 'application/javascript; charset=utf-8', 'Cache-Control': 'public, max-age=300', 'X-Content-Type-Options': 'nosniff' }
    });
  }
  if (path === '/sdk/sandbox-bridge' || path === '/sdk/sandbox-bridge/') {
    const html = await loadAsset('sandbox-bridge.html');
    return new Response(head ? null : html, { headers: { ...HTML_HEADERS, 'X-Robots-Tag': 'noindex, nofollow' } });
  }
  if (path === '/sdk/polaris-auth.js') {
    const sdk = await loadAsset('identity-sdk.js');
    return new Response(head ? null : sdk, {
      headers: {
        'Content-Type': 'application/javascript; charset=utf-8',
        'Cache-Control': 'public, max-age=300',
        'Access-Control-Allow-Origin': '*',
        'X-Content-Type-Options': 'nosniff'
      }
    });
  }

  if (path === '/' || path === '') return new Response(head ? null : homePage(), { headers: HTML_HEADERS });
  if (path === '/signin' || path === '/signin/' || path === '/login' || path === '/login/' || path === '/register' || path === '/register/') {
    return new Response(head ? null : signinPage(), { headers: HTML_HEADERS });
  }
  if (path === '/oauth/authorize' || path === '/oauth/authorize/') {
    const minimal = url.searchParams.get('display') === 'popup';
    return new Response(head ? null : authorizePage(minimal), { headers: HTML_HEADERS });
  }
  if (path === '/security' || path === '/security/') return new Response(head ? null : securityPage(), { headers: HTML_HEADERS });
  if (path === '/developers' || path === '/developers/') return new Response(head ? null : developersPage(), { headers: HTML_HEADERS });
  if (path === '/developers/callback' || path === '/developers/callback/') return new Response(head ? null : playgroundCallbackPage(), { headers: HTML_HEADERS });
  if (path.startsWith('/subscribe/')) return new Response(head ? null : subscribePage(), { headers: HTML_HEADERS });

  return null;
}
