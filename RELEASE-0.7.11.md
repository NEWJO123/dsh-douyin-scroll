# v0.7.11

## 0.7.11 — 2026-12-13（配置读取 / 列表删除 / 聊天投递）

## 🔴 修了什么

**1. 列表删除不再“越删越多”**（Issue #22 · @9527ttt）

设置 → 刷抖音 → 私信接收人，点某人「移除」：那条不消失，反而多出一条同名条目；再点再多一条，名单清不掉。

→ 根因：配置读取把 `apply(ctx, config)` 的静态快照当“当前值”；面板保存后 `settings.describe().value` 已经变了，读回来的却是旧列表。
→ 修法：`loadCfg` 改用官方 `settings.describe().value`（实际生效值）+ `user`（显式覆盖）+ `revision` 语义；删除私信对象只把 `sec_uid`/昵称传给后端，由后端在 live 列表里找 index，优先调用
`settings.mutate(ns, [{ op: 'unset', path: ['dmPeers', index] }], revision)`（官方文档：unset 数组索引 = 移除该元素），老版本没有 mutate 时退回 `settings.update`（数组整组替换）。不再从 stale 的整个数组回写。
→ 新增 `tools/config-live-test.mjs` 9 项回归，含“旧 live 3 人 + 磁盘 2 人 ⇒ 结果 2 人”。

**2. 手改 config.json 立即生效**（Issue #23 · @9527ttt）

运行中直接编辑 `$DSH_HOME/douyin-duty/config.json`，下一轮仍按旧值走 —— 只有在设置面板点保存或重启 DSH 才生效。报告人在真号上踩过一次：想让它别再发，文件改了、内存没变，又发出一条。

→ `loadCfg` 增加 config.json mtime 检测：外部修改 ⇒ 整份按磁盘重读；同时用 `fs.watchFile`（1 秒）监听，自己 `saveCfg` 写盘后 2 秒内忽略回调避免自触发循环。
→ 面板「私信接收人」旁新增「重新读取配置」按钮（GET `/config` 也会先刷新）。
→ README / GUIDE 写清生效方式。

**3. chatWatch 投递目标可指定**（Issue #24 · @9527ttt）

`chatWatchTarget: 'lead'` 原来只等于“最近注册的顶层会话”，同一工作区开两个会话时私信提醒可能投到非当前会话；轮询注释「5 秒醒一次」与实际读取间隔（10–300 秒）也对不上。

→ 新增可选 `chatWatchSessionId`（面板「聊天设置与状态」从 live 会话下拉选择，不用手填裸 ID）。
→ `pickTargetAgent` 按 `id` / `session.id` 精确匹配，找不到才退回最近顶层；chat-watch 状态屏显示实际投递目标 `deliverTo`。
→ 注释/文案改成真实语义：定时器每 5 秒只是「检查要不要读」，真正读取间隔 ≥ `chatWatchSec`（10–300 秒，默认 30）。

## ✅ 验证

- `node selfcheck.mjs`：**474 通过 / 0 失败**（干净克隆 471/0）
- `tools/config-live-test.mjs`：9 通过 / 0 失败
- `tools/pet-relay-test.mjs`：28 通过 / 0 失败（含指定会话 id 的两顶层会话测试）
- `node tools/release-upgrade.cjs`：通过（老配置缺新字段、`DISK_WINS`、面板兜底全过）
- **临时 DSH 实例实测**（隔离 profile，不动当前使用中的实例）：
  - 设置面板真实点击「移除」：`dmPeers` A/B/C → 点 B → 面板只剩 A/C，`GET /config` 也返回 A/C；再依次移除 A/C 到空，列表不复活
  - API 对同一身份连续删 3 次：第 1 次 `ok:true` + `mutate`，第 2/3 次返回“列表里没有这个人”，不会重复
  - 运行中改 `config.json`：`perDay` 5→16、`dmPeers` X/Y→Z/W、`atPeers` 改成新值 → 下一轮 `GET /config` 读到新值
  - 两个真实 live 会话（`test-a` / `test-b`）：`deliverToSession` 指定每个 session id，各自只收到自己的消息（交叉检查均为 false，`ok:true`）
- **负向验证**：分别拆掉 config-live 的覆盖判断 / diskChanged 重读 / sessionId 匹配，对应测试都会变红（#22 2 项、#23 1 项、#24 2 项）
- `node --check` 全部改动文件过；面板渲染检查通过

## 怎么升级

```bash
git -C <你的插件目录> pull
```

然后**重启一次 dsh**。配置和登录态不受影响；如果之前手改过 config.json，重启后会自动以文件为准。

## 完整改动

见 [CHANGELOG.md](https://github.com/NEWJO123/dsh-douyin-scroll/blob/main/CHANGELOG.md)。

---
