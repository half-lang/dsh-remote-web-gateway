# Changelog

## 0.1.1

- Set the login page's Referrer-Policy to `same-origin` instead of `no-referrer` so same-origin form submissions can retain a valid Origin header.
- Add regression coverage for the login policy and rejection of `Origin: null`. Cross-origin checks remain enabled.

中文：修复登录页来源策略可能导致提交密码后返回 403 的问题。保留跨站请求和 `Origin: null` 的拒绝校验。
