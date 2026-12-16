# Changelog

## 0.2.8

- Migrate to DSH 0.3.0-rc.2 ConnectionAuthentication and owner-only WebServer admission. Preserve existing gateway settings and revoke each login's Peer on logout.
- 适配 DSH 0.3.0-rc.2 的认证与路由接口，保留原账号配置，退出时释放对应的连接身份。

## 0.1.1

- Set the login page's Referrer-Policy to `same-origin` instead of `no-referrer` so same-origin form submissions can retain a valid Origin header.
- Add regression coverage for the login policy and rejection of `Origin: null`. Cross-origin checks remain enabled.

中文：修复登录页来源策略可能导致提交密码后返回 403 的问题。保留跨站请求和 `Origin: null` 的拒绝校验。
