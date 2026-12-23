# v0.7.13

## 0.7.13 — 2026-12-23（三批修复 + 真机复验）

## 🔴 修了什么

**发错人 / 重复 / 假成功**

- `lib/peers.mjs` 收口收件人身份：`to` / `to_id` 只给一个时另一个绝不补配置默认（MCP 同修）
- 分享卡片 `--to-id` 走 sec_uid identity-first（同名多行也能唯一定位）；`sent:true` 必须有
  回读证据（`judgeCardReadback` 发送前后对比，`item===aweme_id`）
- 真 @ 只有「编辑器清空 + 回读 `visible===true`」才算成功；看不到 = outcome_unknown 不重发
- dmPeers 去重 / 昵称条目原地升级；删空后 dmTo/dmToId 不再复活

**白跑 / 卡死 / 静默**

- `forward-pick.py` 所有采集源都失败 → exit 3 + 结构化错误，**不覆盖**旧清单；宿主不启模型
- 源正常但 0 候选 → 不启模型，明确「本轮没有候选」；prep 失败不占时段（10 分钟退避，同窗口最多 2 次）
- `spawnCapture` 硬 deadline + `killTree` 杀整棵进程树 + exit 兜底；prep 25 分钟看门狗
- roundBusy 20 分钟无条件 stale；legacy 迁移只跑一次；跨零点报告/失败记录/通知全按 `round.day`
- C-4 receipt-first：已有结构化回执，超时/非 0 退出也只留 warnings，不再把已完成通知成失败

**配置 / 面板**

- 列表删除以合并后 cfg 为基准、先同步 DSH 表单再写本地（失败明说、本地不改）
- `__clearKeys` 清空口子补齐（dshBin 等）；`rescued` 明示「被空值保护拦下，没有清空」
- 体检成功判据 = `items` 非空且无 error；回复任务 4xx 直接失败可重试，两次查无任务解除永久锁
- C-6：config 损坏先备份 `.corrupt-*` 拒绝覆盖；readBody 超 1MB/坏 JSON 回 400；persona 只认显式 `text:""`
- C-7：Chrome CDP 端口必须确认是本插件 profile 的浏览器才复用（防用错账号）
- 真机补修：`comment-publish-ui` 等评论列表 `comment-item` 出来再动 + 点发布前确认正文在编辑器里
  （修「点击后没有捕获发布请求」的偶发空点）→ `comment-api` 顶层评论真发成功（拿到 cid）

## ✅ 验证

- **补漏（二轮）**：四个 select 草稿、写接口 Origin 校验、forward-pick 原子写、
  `cfgDiskAuthority` 复位、`reportCfgMutation` 去误报
- `node selfcheck.mjs`：**508 通过 / 0 失败**（干净克隆 505/0）
- `tools/panel-render-check.mjs`：48 个场景通过
- 新增 10 套回归单测（peers / process / send-result / comment-placement / card-target /
  comment-send / run-record / state / forward-pick / run-status）
- `release-audit.cjs`、`release-smoke.cjs`、`release-upgrade.cjs` 全过；`npm pack --dry-run` 无 pyc、无 persona.md
- 真机（Windows，真登录账号）：
  - `card-share --dry`：`matched_by:"sec_uid"` → 主私信对象（chrome: launched → reused）
  - `comment-mention-ui --dry`：popup_row 带目标 uid，editor_html 有 @ 提及 token
  - `im-send --read`：15 条，含 `from:"me", awe:800, item` 的卡片；同快照喂 judgeCardReadback 不误报
  - `forward-pick --limit 2`：4 源 ok、19 条候选、落盘带 sources/candidates/ok
  - 经主人同意真发一张卡（7721252120120545786）→ `sent:true`，readback before 0→after 1，
    独立 `--read` 最新一条 `from:"me", awe:800, item:"7721252120120545786"` 对得上
  - `comment-api` 顶层评论真发成功（拿到 cid；placement 回读未核实—热评 3 页没看到，随后已删）
  - 真 @ 发布：`attempted:true, published:true, visible:false` → `outcome_unknown`（按新规则不算成功、不重发）
  - 全链（新代码 + 真 headless + 真 Cookie，temp 家目录、`autoSend=false`）：86 秒完成，
    候选 3 → 推荐 1 → 报告更新 → 状态清回；prep 1 秒超时覆盖 → failed、不启模型、写失败记录；
    25 分钟 stale roundActive 启动自动解除；`/config` 路由隔离跑通（Origin 403 / mutate / 失败不改本地 / 删空写 []）
- **没在真机验证的**：其它账号扫码登录（未做，如实说明）

## 怎么升级

```bash
git -C <你的插件目录> pull
```

然后**重启一次 dsh**。配置和登录态不受影响。

## 完整改动

见 [CHANGELOG.md](https://github.com/NEWJO123/dsh-douyin-scroll/blob/main/CHANGELOG.md)。

---
