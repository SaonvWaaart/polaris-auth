# Polaris Auth

`polaris-auth` 是从 Polaris 服务器验证服务提取的独立认证服务发行候选版。项目保留核心认证模块、登录界面及前端资源，并配套独立的 SQLite 适配层与账户库。请勿将生产数据库、线上配置或生产密钥导入此版本，也不要将其作为原生产主站的即插即用替代品。

## 功能与密码学实现

服务源码为可读文本，全部认证流程仅使用标准密码学算法与协议：

- 密码认证与会话管理：使用 scrypt 结合部署专用 pepper 存储密码哈希，支持来源校验、CSRF 检查与退出登录。
- 二次验证（TOTP）：使用标准 AES-256-GCM 加密 TOTP 种子，内置 SVG 二维码绘制，使用 HMAC 保护备份码。
- Passkey 认证：采用标准 WebAuthn 接口处理注册与登录挑战。
- OAuth 2.0 与 OIDC：支持应用创建、S256 PKCE 授权码（单次使用）、ES256 签名的 ID token、UserInfo 接口，以及由 HMAC 保护的客户端密钥。
- 邮件验证码登录：默认关闭，启用后使用 HMAC 保护邮件验证码。

### 公开边界与代码来源

认证 API、原登录页与前端资源、WebAuthn 服务接口、SQLite/D1 兼容层以及 QR 绘制代码源自原部署源码；HTTP 服务入口、运营者 CLI 开户、密码格式、会话存储与限流为本独立发行版的新增适配。

本仓库不包含 Polaris 中文密文算法（Hanzi）、PLS 编码或密文工具，也不包含生产账号、会话、密钥、数据库、历史记录、WAF、主站 SSO、客户端 Forge/下载/授权、付费订阅、自助注册与旧密码迁移功能。原界面若保留部分入口，实际能力以后端当前实现为准。

## 目录结构与权限约束

```text
.
├── app.mjs                     HTTP 入口、运营者 CLI 开户、会话存储与限流适配
├── polaris-identity-api.mjs    认证 API 核心逻辑
├── polaris-identity-ui.mjs     登录页与认证界面渲染
├── polaris-identity-assets/    前端静态资源目录
├── account-passkey.mjs         WebAuthn / Passkey 服务接口
├── d1.mjs                      SQLite / D1 兼容层
├── qr-svg.mjs                  TOTP 二维码 SVG 生成
├── smoke.test.mjs              本机 HTTP 冒烟测试
├── package.json                包清单与运行脚本
├── package-lock.json           依赖锁定文件
├── LICENSE                     MIT 许可证
├── README.md                   项目说明
└── .gitignore                  Git 忽略规则
```

- 开户权限：系统不开放自助注册，所有账户均须由运营者核验电子邮件后在主机本地通过 CLI 创建。
- 监听权限：默认仅监听本机回环地址，对外服务应经由独立的 HTTPS 反向代理转发。
- 存储权限：建议通过环境变量将 SQLite 数据库与签名 JWK 放置于权限受限的私有数据目录，仅授予运行账户必要的读写权限。

## 本机安装与运行

需要 Node.js 22.16+ 与 npm。

1. 安装依赖：

```bash
npm ci
```

2. 生成部署专用随机密钥：

```bash
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

通过密钥管理器将生成结果注入环境变量 `AUTH_SECRET`。切勿将密钥输出粘贴至公开渠道或提交到代码仓库。

3. 运营者本地开户：

以下用户名和邮箱仅为示例。核验用户电子邮件地址后，从可信密码管理器通过标准输入（stdin）传入 14 至 256 个字符的新密码（切勿将密码直接写在命令行参数中）：

```bash
node app.mjs provision alice alice@example.com
```

4. 启动服务：

```bash
npm start
```

默认配置为 `PUBLIC_ORIGIN=http://localhost:8787` 且仅监听回环地址，启动后可在浏览器打开 `http://localhost:8787/signin`。

## 配置、部署与限制

- `AUTH_SECRET`：必需，部署专用随机密钥，由密钥管理器注入。
- `PUBLIC_ORIGIN`：服务外部访问来源，默认为 `http://localhost:8787`。部署在自建 HTTPS 反向代理后时，需在启动前将其设置为实际 HTTPS Origin。Passkey 与该 Origin/RP 绑定，更换域名后需要重新注册 Passkey。
- `AUTH_DB`、`OIDC_JWK_FILE`：可选，用于指定 SQLite 数据库与 OIDC 签名 JWK 的私有数据路径。
- `RESEND_API_KEY`、`EMAIL_FROM`：邮件登录默认关闭；仅在配置同一部署可用的 `RESEND_API_KEY` 和已验证的 `EMAIL_FROM` 后方可启用，且须在目标环境中独立复测邮件流程。
- 反向代理与限流：应用忽略外部传入的客户端 IP 请求头，未实现生产代理的身份透传，边缘限流应由前置反向代理自行处理。
- 单进程约束：当前的认证挑战与限流状态仅存于单进程内，无法在多个服务实例之间共享。
- 备份规范：请独立备份 SQLite 数据库、部署密钥与签名 JWK 文件，严禁提交到任何仓库。

## 验证范围与审计边界

运行以下命令执行自动化冒烟测试：

```bash
npm test
```

测试脚本 `smoke.test.mjs` 会创建临时数据库、临时签名密钥与模拟账户，通过本机 HTTP 验证以下流程：

- 登录页面、密码登录与会话管理
- 来源（Origin）与 CSRF 检查
- TOTP 启用及二次登录
- Passkey 注册挑战与登录挑战
- OAuth 应用创建、S256 PKCE 授权、授权码单次使用、ID token 签名验证与 UserInfo
- 退出登录及私有集成禁用状态

本测试套件未覆盖真实设备的 Passkey 注册与登录、实际邮件投递、完整浏览器交互与高并发场景，项目亦未经过生产级安全审计。

## 许可证

Polaris Auth 采用 [MIT 许可证](LICENSE)，版权归 SaonvWart（2026）。通过 npm 安装的 WebAuthn 及其他第三方依赖遵循各自的上游许可证，使用时请保留源码中的原有声明。
