# Polaris Auth

从 Polaris 服务器验证服务提取的独立发行候选版。保留实际认证模块和界面，使用单独的 SQLite 适配器及独立账户库。请勿把生产数据库、配置或密钥导入此版本。

## 本机运行

需要 Node.js 22.16+、npm。先 `npm ci`。用 `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"` 生成部署专用随机密钥，并由自己的秘密管理器将其注入 `AUTH_SECRET`。不要把输出粘贴到公开渠道或提交到仓库。默认 `PUBLIC_ORIGIN=http://localhost:8787`，进程只监听回环地址。

首个账户由部署者核验电子邮件后通过本地 CLI 配置，不开放自助注册。将新密码从可信密码管理器通过 stdin 传给 `node app.mjs provision <用户名> <电子邮件>`（长度 14–256 字符；不要把密码写进命令行）。随后 `npm start`，打开 http://localhost:8787/signin。启动前修改 `PUBLIC_ORIGIN` 可部署在自己的 HTTPS 反向代理后；Passkey 与该 Origin/RP 绑定。换域名需要重新注册 Passkey。反向代理应自行在边缘限流；应用忽略外部传入的客户端 IP 头，未实现生产代理的身份透传。

默认关闭邮件登录。配置同一部署中可用的 `RESEND_API_KEY` 和已验证 `EMAIL_FROM` 后才可使用，需在自己的环境复测。设置 `AUTH_DB`、`OIDC_JWK_FILE` 可指定私有数据目录。备份 SQLite、部署密钥和签名 JWK；请勿提交。当前单进程的挑战和限流状态不可在实例间共享。

## 加密与公开边界

源码为可读文本。密码使用 scrypt + 部署专用 pepper，TOTP 种子使用普通 AES-256-GCM，采用 HMAC 保护邮件验证码、备份码和 OAuth 客户端密钥，OIDC ID token 使用 ES256 签名，Passkey 使用标准 WebAuthn。OAuth 授权码使用 S256 PKCE。没有 Polaris 中文密文算法、PLS 编码或密文工具实现。

代码来源：认证 API、原登录页和前端资源、WebAuthn 服务接口、SQLite/D1 兼容层和 QR 绘制代码来自部署源码；HTTP 入口、运营者开户、密码格式、会话存储和限流是发行版新适配。未包含生产账号、会话、密钥、数据库、历史、WAF、主站 SSO、客户端 Forge/下载/授权、付费订阅、自助注册和旧密码迁移。原界面保留部分功能入口时，以后端实际支持为准。不能作为原生产主站的即插即用替换。

## 验证

`npm test` 使用临时数据库、签名密钥和模拟账户，通过本机 HTTP 测试登录页面、密码和会话、来源与 CSRF 检查、TOTP 开启及二次登录、Passkey 注册和登录挑战、OAuth 创建应用及 S256 授权、ID token 签名和 UserInfo、授权码单次使用、退出和私有集成禁用。未做真实设备 Passkey 注册/登录、邮件投递、完整浏览器交互、并发或生产安全审计。

## 许可证

Polaris Auth 采用 [MIT 许可证](LICENSE)，版权归 SaonvWart（2026）。通过 npm 安装的 WebAuthn 及其他第三方依赖仍采用各自的上游许可证。保留源码中的原有声明。
