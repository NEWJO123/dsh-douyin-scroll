# v0.7.12

## 0.7.12 — 2026-12-18（扫码登录收尾 · Issue #11）

## 🔴 修了什么

**扫码登录在 Edge 机器上彻底可用**（Issue #11 · @superscc）

0.5.9 已经把「写死 chrome.exe」改成按 profile 路径认进程；这次用 Edge 真机把
`start → conflict → close → start → 复用 → check → shot → close` 整条链路从头跑了一遍，
又抓出并修掉三个尾巴：

1. **「还没扫码」被误报成「卡在短信验证」**：登录弹层自带「验证码登录」选项卡，
   旧代码裸匹配「验证码」⇒ 扫码前就报「二维码已经扫过了，但还要短信验证/滑块」。
   现在先看页面上还有没有「扫码登录 / 扫一扫」这一档，有就一律不报验证类。
2. **新版登录弹层的二维码抓不到**：抖音把二维码换成
   `<img class="随机hash" src="data:image/png;base64,...">`（178×178，没有 qrcode 类名、没有 alt）
   ⇒ 旧选择器永远 `no_qr_element`，面板只能让人「看那个窗口」。现在按
   「data:image + 在登录弹层里 + 尺寸像二维码」兜底，面板能直接显示二维码图。
3. **浏览器没开 / 页面连不上时 `check` / `shot` 甩堆栈**：原来打印完提示还继续往下跑，
   `cdpTargets()` 再抛未捕获异常。现在都回结构化 JSON + 退出码 2。

## ✅ 验证

- `node selfcheck.mjs`：**478 通过 / 0 失败**（干净克隆 475/0）
- `tools/setup-test.mjs`：11 通过 / 0 失败
- **Edge 真机全流程**（Windows + Edge 148，隔离家目录，不碰正在用的实例）：
  - 无头 Edge 占着 profile ⇒ `start` 正确拦截 `conflict: profile_in_use`（pids 命中 `msedge`）
  - `close` 走 CDP 正常关掉（进程清零）
  - `start` 用 Edge 出有头窗口（9374，`panel_ready` / `front` 正常），二维码抓到
    `ok:true`、`login-qr.png` 213×213 是真登录码
  - 再 `start` 复用同一窗口（`reused:true`）
  - `check` 返回 `up:true`、未扫码时 `verify:[]`；`shot` 出 PNG；`close` 关闭
  - `lib/chrome.mjs ensureChrome()` 用 Edge 起无头（9334，Browser=Edg/148），第二次调 reused
- **合成页面测验证识别**：扫码弹层 → `[]`；真短信 → `["短信验证码"]`；
  真滑块 → `["滑块/拼图"]`；真新设备 → `["新设备确认"]`
- **没在真机验证的部分**（如实说明）：真实扫码 / 短信验证 / 登录成功导 Cookie 需要真账号；
  macOS / Linux 的 `ps` 进程检测只做了静态核对。

## 怎么升级

```bash
git -C <你的插件目录> pull
```

然后**重启一次 dsh**。配置和登录态不受影响。

## 完整改动

见 [CHANGELOG.md](https://github.com/NEWJO123/dsh-douyin-scroll/blob/main/CHANGELOG.md)。

---
