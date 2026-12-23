#!/usr/bin/env node
/**
 * tools/card-share.mjs —— 用抖音自己的「分享给朋友」把视频以**卡片**发给好友
 * ============================================================================
 * 为什么必须这么做：分享卡片（aweType 800 / MessageItemShareAweme）是前端把结构化
 * 消息交给服务端生成的，纯文本 + URL 永远做不出卡片；而且文本链接在抖音里点不开。
 *
 * 链路（全在无头 Chrome 里，屏幕上无窗口）：
 *   视频页 → 鼠标轨迹 hover 分享图标 → 面板展开 →
 *   找「<昵称>」或「<sec_uid>」那一行的「分享」按钮 → 点击 → 卡片发出 →
 *   回读「我发的」消息确认**这张卡（item===aweme_id）真的新增了**
 *
 * ⚠️ 分享图标没有 onClick，是 onMouseEnter/onFocus 的 hover 弹窗，
 *    所以必须用**真实鼠标轨迹**移过去，`el.click()` 打不开（踩过）。
 *
 * ⭐ 1-2/1-4 修复：
 *   - 给了 `--to-id` 时按 **sec_uid 定位**（枚举面板里每行的 fiber），不再依赖昵称；
 *     只有没给 `--to-id` 时才按昵称找（同名多候选拒绝）
 *   - `sent` 必须有回读证据（im-send.mjs --read 读会话 + 发送前后对比）；
 *     点了但回读没确认 ⇒ outcome_unknown（不谎报成功，也不自动重试）
 *
 * 用法:
 *   node tools/card-share.mjs <aweme_id> <好友昵称>
 *   node tools/card-share.mjs <aweme_id> --to-id <sec_uid>
 *   node tools/card-share.mjs <aweme_id> <好友昵称> --to-id <sec_uid>
 *   node tools/card-share.mjs <aweme_id> <好友昵称> --dry    # 只展开面板打印结构
 */
import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { openPage, sleep } from '../lib/chrome.mjs'
import { pickCardTarget, judgeCardReadback, maskSecUid } from '../lib/card-target.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const argv = process.argv.slice(2)
const argOf = (k, d = '') => { const i = argv.indexOf(k); return i >= 0 ? (argv[i + 1] ?? d) : d }
const DRY = argv.includes('--dry')
const PEEK = argv.includes('--peek')
const TOID = String(argOf('--to-id', '')).trim()
// 位置参数：跳过 `--to-id` 后面那个值
const pos = argv.filter((a, i) => !a.startsWith('--') && !(i > 0 && argv[i - 1] === '--to-id'))
const AID = pos[0] || ''
const WHO = pos[1] || ''
const out = (o) => { console.log(JSON.stringify(o, null, 1)); process.exitCode = o.ok ? 0 : 1 }

if (!AID || (!WHO && !TOID)) {
  out({ ok: false, error: '用法: card-share.mjs <aweme_id> <好友昵称> [--to-id <sec_uid>]', definitely_not_sent: true })
  process.exit(1)
}

/** 用 im-send.mjs --read 回读会话（发送前快照 / 发送后核对共用；身份由 sec_uid 核对） */
function readChat(target) {
  const a = ['--read']
  if (target?.nick) a.push('--to', target.nick)
  if (target?.sec_uid) a.push('--to-id', target.sec_uid)
  if (a.length === 1) return null
  try {
    // 单次回读限 25 秒：3 次（前快照+2 回读）+ 页面等待仍在调用方 200-240s 预算内
    const r = spawnSync(process.execPath, [join(HERE, 'im-send.mjs'), ...a], {
      encoding: 'utf8', timeout: 25_000, windowsHide: true,
      env: { ...process.env, DOUYIN_HOME: process.env.DOUYIN_HOME || '' },
    })
    const text = String(r.stdout || '')
    const i = text.indexOf('{'), j = text.lastIndexOf('}')
    if (i < 0 || j <= i) return null
    return JSON.parse(text.slice(i, j + 1))
  } catch { return null }
}

// ⭐ 2026-11-11（Issue #19 根因 1）：不加 isolated 会**复用共享页面**，被 chat-watch 的
//    10 秒一次的 /chat 导航当场顶掉（实测页面 2 秒后变成 IM 会话页）⇒ 「时好时坏」。
const _c = await openPage({ isolated: true })
const chromed = _c.status
const { send, ev } = _c
const mv = (x, y) => send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', buttons: 0 })
const click = async (x, y) => {
  await mv(x, y); await sleep(120)
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 })
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 })
}
let clicked = false
let target = null

try {
  await send('Page.navigate', { url: `https://www.douyin.com/video/${AID}` })

  // ⭐ 2026-11-11（Issue #19 根因 3）：固定 sleep(7000) 太短 —— 机器忙 / 无头实例刚启动时
  //    页面 >30 秒才画完（作者实测 2 秒到 30 秒都有）。改成轮询等分享图标真有尺寸。
  let pos = {}
  for (let t = 0; t < 30; t++) {
    await sleep(1000)
    pos = JSON.parse(await ev(`(function(){
      var ic=document.querySelector('[data-e2e="video-share-icon-container"]');
      if(!ic) return '{}';
      var r=ic.getBoundingClientRect();
      if(!(r.width>8 && r.height>8)) return '{}';
      return JSON.stringify({x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)});
    })()`))
    if (pos.x) break
  }
  if (!pos.x) { out({ ok: false, sent: false, clicked: false, definitely_not_sent: true, error: '找不到分享图标（等了 30 秒视频页还没画好）' }); process.exit(1) }

  // ⭐ 2026-11-11（Issue #19 根因 2）：抖音改版 —— [data-e2e="video-share-container"]
  //    变成 0×0 隐藏壳，真面板是无 data-e2e 的浮层（实测宽 300，祖先链第 2 层就是
  //    300×309 的内容区）。策略：先按叶子标题「分享给朋友」反查浮层（向上最多 10 层，
  //    第一个宽>250 且高>100 的祖先）；叶子找不到再退旧标记（兼容改回旧版）。
  //    面板结构变了也不怕：里面「找行 → fiber 读 sec_uid」的逻辑不受影响。
  const PANEL_FN = `function findPanel(){
    var hit = null;
    document.querySelectorAll('div,span,p').forEach(function(e){
      if (!hit && !e.children.length && (e.innerText||'').replace(/\\s+/g,' ').trim() === '分享给朋友') hit = e;
    });
    if (hit) {
      for (var box = hit, i = 0; box && i < 10; i++, box = box.parentElement) {
        var r = box.getBoundingClientRect();
        if (r.width > 250 && r.height > 100) return box;
      }
    }
    var sc = document.querySelector('[data-e2e="video-share-container"]');
    if (sc && (sc.innerText||'').replace(/\\s+/g,' ').trim()) return sc;
    return null;
  }`
  const SEC_FN = `function secOf(node){
    var fk = Object.keys(node).find(function(k){ return k.indexOf('__reactFiber$')===0 });
    if(!fk) return '';
    var f = node[fk], d = 0;
    while (f && d < 14) {
      var p = f.memoizedProps;
      if (p && typeof p === 'object') {
        for (var k in p) { var v = p[k]; if (v && typeof v === 'object' && v.sec_uid) return String(v.sec_uid); }
      }
      f = f.return; d++;
    }
    return '';
  }`

  // 真实轨迹 hover（必须；el.click() 打不开）
  await mv(20, 20); await sleep(250)
  for (let i = 1; i <= 8; i++) {
    await mv(Math.round(20 + (pos.x - 20) * i / 8), Math.round(20 + (pos.y - 20) * i / 8))
    await sleep(70)
  }
  await mv(pos.x, pos.y)
  await sleep(2000)

  // 面板可能比 hover 晚 1-2 秒才展开 ⇒ 轮询等它，最多 4 秒
  let panel = ''
  for (let t = 0; t < 8; t++) {
    await sleep(500)
    panel = await ev(`(function(){${PANEL_FN};var sc=findPanel();return sc ? (sc.innerText||'').replace(/\\s+/g,' ').slice(0,400) : ''})()`)
    if (panel) break
  }
  if (!panel) { out({ ok: false, sent: false, clicked: false, definitely_not_sent: true, error: '分享面板没展开' }); process.exit(1) }

  // --peek：把面板里每一行连同它 fiber 里的 id 都打出来（排查重名用）
  if (PEEK) {
    const rows = await ev(`(function(){${PANEL_FN};var sc = findPanel();
      if (!sc) return '[]';
      var out = [];
      sc.querySelectorAll('div').forEach(function(e){
        var t = (e.innerText||'').replace(/\\s+/g,' ').trim();
        if (!t || t.length > 40 || t === '分享') return;
        var fk = Object.keys(e).find(function(k){ return k.indexOf('__reactFiber$')===0 });
        var ids = [];
        if (fk) {
          var f = e[fk], d = 0;
          while (f && d < 12) {
            var p = f.memoizedProps;
            if (p && typeof p === 'object') {
              for (var k in p) {
                if (typeof p[k] === 'string' && /^(MS4wLjABAA|11-)\\S{6,}$/.test(p[k])) ids.push(k + '=' + p[k]);
                else if (p[k] && typeof p[k] === 'object' && p[k].sec_uid) ids.push('obj.sec_uid=' + p[k].sec_uid);
                else if (p[k] && typeof p[k] === 'object' && p[k].uid) ids.push('obj.uid=' + p[k].uid);
              }
            }
            f = f.return; d++;
          }
        }
        var uniq = []; ids.forEach(function(x){ if (uniq.indexOf(x)<0) uniq.push(x) });
        if (uniq.length) out.push({ text: t.slice(0,30), ids: uniq.slice(0,4) });
      });
      var seen={},u=[]; out.forEach(function(o){var k=o.text; if(!seen[k]){seen[k]=1;u.push(o);}});
      return JSON.stringify(u.slice(0,12));
    })()`)
    out({ ok: true, peek: true, panel, rows: JSON.parse(rows || '[]') })
    _c.close(); process.exit(0)
  }

  /** 按昵称找行（沿用已验证逻辑：昵称 → 向上找含「分享」按钮的行 → fiber 读 sec_uid） */
  const byName = async (who) => {
    const found = await ev(`(function(){${PANEL_FN};${SEC_FN};var sc = findPanel();
      var who = ${JSON.stringify(who)};
      if(!sc) return JSON.stringify({err:'no-panel'});
      var nodes = Array.prototype.slice.call(sc.querySelectorAll('div,span,p')).filter(function(e){
        return (e.innerText||'').trim() === who;
      }).sort(function(a,b){ return a.getBoundingClientRect().width - b.getBoundingClientRect().width });
      if(!nodes.length) return JSON.stringify({err:'no-name', text:(sc.innerText||'').replace(/\\s+/g,' ').slice(0,160)});
      var out = [];
      nodes.forEach(function(nameNode){
        var row = nameNode;
        for (var i=0;i<6 && row;i++){
          var btns = Array.prototype.slice.call(row.querySelectorAll('div,span,button')).filter(function(e){
            return (e.innerText||'').trim()==='分享';
          });
          if (btns.length){
            var b = btns[0], r = b.getBoundingClientRect();
            if (r.width>16 && r.height>12){
              out.push({ nick: who, sec_uid: secOf(row) || secOf(nameNode),
                btn: {x:Math.round(r.x+r.width/2), y:Math.round(r.y+r.height/2), w:Math.round(r.width), h:Math.round(r.height)} });
            }
            break;
          }
          row = row.parentElement;
        }
      });
      return JSON.stringify({candidates: out});
    })()`)
    let f = {}
    try { f = JSON.parse(found) } catch { f = { err: 'bad-json' } }
    return f
  }

  /** 枚举面板里所有带「分享」按钮的行，逐行从 fiber 读 sec_uid（to_id 定位用，不依赖昵称） */
  const allRows = async () => {
    const raw = await ev(`(function(){${PANEL_FN};${SEC_FN};var sc = findPanel();
      if(!sc) return JSON.stringify({err:'no-panel'});
      function visible(e){var r=e.getBoundingClientRect();return r.width>0&&r.height>0}
      var btns = Array.prototype.slice.call(sc.querySelectorAll('div,span,button')).filter(function(e){
        return (e.innerText||'').trim()==='分享' && visible(e);
      });
      var out=[], seenBtn={};
      btns.forEach(function(b){
        var r=b.getBoundingClientRect(); if(!(r.width>16 && r.height>12)) return;
        var key=Math.round(r.x)+','+Math.round(r.y); if(seenBtn[key]) return; seenBtn[key]=1;
        var row=b, sec='';
        for(var i=0;i<6 && row;i++){ var s=secOf(row); if(s){sec=s;break} row=row.parentElement; }
        if(!sec) return;
        // 昵称只用于显示：在行里找最短的叶子文本（排除「分享」和空串）
        var names=Array.prototype.slice.call(row.querySelectorAll('div,span,p')).filter(function(e){
          if(e.children.length || !visible(e)) return false;
          var t=(e.innerText||'').trim();
          return t && t!=='分享' && t.length<=30;
        }).map(function(e){return (e.innerText||'').trim()});
        names.sort(function(a,b){return a.length-b.length});
        out.push({ nick: names[0]||'', sec_uid: sec,
          btn:{x:Math.round(r.x+r.width/2), y:Math.round(r.y+r.height/2), w:Math.round(r.width), h:Math.round(r.height)} });
      });
      return JSON.stringify({candidates: out});
    })()`)
    let f = {}
    try { f = JSON.parse(raw) } catch { f = { err: 'bad-json' } }
    return f
  }

  // ⭐ 1-2：有 to_id 就 identity-first（枚举所有行按 sec_uid 精确匹配）；
  //    找不到再退昵称（可能是面板没暴露 fiber）；都没有才报错。
  let picked = null
  let scanNote = ''
  if (TOID) {
    const all = await allRows()
    if (all.err) scanNote = all.err
    else {
      picked = pickCardTarget(all.candidates, { toId: TOID, who: '' })
      if (!picked.ok) scanNote = picked.error
    }
  }
  if ((!picked || !picked.ok) && WHO) {
    const f = await byName(WHO)
    if (f.err) {
      if (!TOID) { out({ ok: false, sent: false, clicked: false, definitely_not_sent: true, error: '找不到该好友那一行', detail: f, panel }); process.exit(1) }
    } else {
      const byNick = pickCardTarget(f.candidates, { toId: TOID, who: WHO })
      if (byNick.ok) picked = byNick
      else if (!picked || !picked.ok) picked = byNick
    }
  }
  if (!picked || !picked.ok) {
    out({ ok: false, sent: false, clicked: false, definitely_not_sent: true,
      error: (picked && picked.error) || scanNote || '找不到该好友那一行',
      ...(picked && picked.available ? { available: picked.available } : {}),
      ...(picked && picked.candidates ? { candidates: picked.candidates } : {}),
      ...(picked && picked.hint ? { hint: picked.hint } : {}),
      panel })
    process.exit(1)
  }
  target = picked.target
  const b = target.btn
  if (DRY) {
    out({ ok: true, dry: true, sent: false, panel, btn: b, target: { nick: target.nick, sec_uid: target.sec_uid },
      matched_by: picked.matched_by, chrome: chromed })
    _c.close(); process.exit(0)
  }

  // 发送前快照：同一视频可能以前发过 ⇒ 必须看到"新增一张"才算这次发成功
  const beforeRead = readChat(target)
  const beforeMsgs = beforeRead && beforeRead.ok && Array.isArray(beforeRead.messages) ? beforeRead.messages : null

  clicked = true
  await click(b.x, b.y)
  await sleep(2500)

  const after = await ev(`(function(){${PANEL_FN};var sc=findPanel();
    return JSON.stringify({
      panelStillOpen: sc ? sc.getBoundingClientRect().height > 10 : false,
      panelText: sc ? (sc.innerText||'').replace(/\\s+/g,' ').slice(0,200) : '',
      toast: (document.body.innerText||'').indexOf('已发送')>=0 || (document.body.innerText||'').indexOf('发送成功')>=0
    });
  })()`)

  // ⭐ 1-4：回读核实「我发的」里确实新增了这张卡（awe===800 && item===AID）
  let readback = { card_in_mine: false, matched_id: false, new_card: null, newest_match: false, before_count: null, after_count: 0, confirmed: false }
  let readErr = ''
  for (let attempt = 1; attempt <= 2; attempt++) {
    await sleep(attempt === 1 ? 2500 : 3000)
    const afterRead = readChat(target)
    if (!afterRead || !afterRead.ok) { readErr = String(afterRead?.error || '会话回读失败'); continue }
    const msgs = Array.isArray(afterRead.messages) ? afterRead.messages : []
    readback = judgeCardReadback({ before: beforeMsgs, after: msgs, aid: AID })
    readback.sender_attribution = afterRead.sender_attribution
    if (readback.confirmed) break
  }
  if (!beforeMsgs && !readErr) readback.before_unknown = true

  if (readback.confirmed) {
    out({ ok: true, sent: true, clicked: true, outcome_unknown: false, aweme_id: AID,
      to: target.nick, to_sec_uid: target.sec_uid, matched_by: picked.matched_by,
      panel, btn: b, chrome: chromed, after: JSON.parse(after), readback })
  } else {
    out({ ok: false, sent: false, clicked: true, outcome_unknown: true, aweme_id: AID,
      to: target.nick, to_sec_uid: target.sec_uid, matched_by: picked.matched_by,
      panel, btn: b, chrome: chromed, after: JSON.parse(after), readback,
      error: `已点击分享，但回读没确认这张卡片真的发到「我发的」里${readErr ? `（${readErr}）` : ''} —— 结果待核实，请勿重复发送`,
      hint: '先到抖音会话里看一眼；确实没发出去再重发' })
  }
} catch (e) {
  if (clicked) {
    out({ ok: false, sent: false, clicked: true, outcome_unknown: true, aweme_id: AID, to: target?.nick || WHO,
      error: String(e?.message ?? e) })
  } else {
    out({ ok: false, sent: false, clicked: false, definitely_not_sent: true, aweme_id: AID, to: target?.nick || WHO,
      error: String(e?.message ?? e) })
  }
} finally {
  _c.close()
}
process.exit(process.exitCode || 0)
