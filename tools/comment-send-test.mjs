/** tools/comment-send-test.mjs —— 评论发送幂等闸/三态/崩溃恢复测试（1-3/C-2） */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { createCommentSender, commentOutcome, listCommentSends, resolveCommentSend } from '../lib/comment-send.mjs'

const args = { aweme_id: '7401234567890123401', comment_id: '7401234567890123402', text: '小鱼来啦', confirm: true, mode: 'api' }
const keyOf = (a = args) => createHash('sha256').update(JSON.stringify([
  String(a.aweme_id), String(a.comment_id || ''), String(a.root_comment_id || ''), String(a.mode || 'api'), String(a.text).trim(), String(a.mention_name || ''),
])).digest('hex')
const withHome = (fn) => {
  const home = mkdtempSync(join(tmpdir(), 'douyin-csend-'))
  return Promise.resolve().then(() => fn(home)).finally(() => rmSync(home, { recursive: true, force: true }))
}

test('草稿/无效输入不落发送记录；confirm 后才占位', async () => {
  await withHome(async (home) => {
    let calls = 0
    const send = createCommentSender({ home, execute: async (a) => { if (a.confirm !== true) return { ok: true, sent: false, needsConfirm: true }; calls++; return { ok: true, cid: 'c1', placement: { verified: true, ok: true } } } })
    const draft = await send({ ...args, confirm: false })
    assert.equal(draft.needsConfirm, true)
    assert.equal(calls, 0)
    assert.deepEqual(listCommentSends(home), [])
    const r = await send(args)
    assert.equal(r.sent, true); assert.equal(r.ok, true)
    assert.equal(calls, 1)
    assert.equal(listCommentSends(home)[0].phase, 'finished')
  })
})

test('成功后同一条回复再点 ⇒ duplicate，不再调用发送器', async () => {
  await withHome(async (home) => {
    let calls = 0
    const send = createCommentSender({ home, execute: async () => { calls++; return { ok: true, cid: 'c1', placement: { verified: true, ok: true } } } })
    await send(args)
    const again = await send(args)
    assert.equal(again.duplicate, true)
    assert.equal(again.sent, true)
    assert.equal(calls, 1, '重复点击不能真的再发一次')
  })
})

test('明确没发出去（definitely_not_sent）⇒ 落 failed，可以立刻重试', async () => {
  await withHome(async (home) => {
    let calls = 0
    const send = createCommentSender({ home, execute: async () => {
      calls++
      return calls === 1
        ? { ok: false, mode: 'ui', attempted: true, published: false, definitely_not_sent: true, mention_verified: false, error: '编辑器没清空' }
        : { ok: true, mode: 'ui', attempted: true, published: true, sent: true, mention_verified: true, visible: true }
    } })
    const first = await send({ ...args, mode: 'ui', mention_name: '好友' })
    assert.equal(first.sent, false); assert.equal(first.uncertain, false); assert.equal(first.definitely_not_sent, true)
    const second = await send({ ...args, mode: 'ui', mention_name: '好友' })
    assert.equal(second.sent, true)
    assert.equal(calls, 2, '明确失败后应允许重试')
  })
})

test('结果未知 ⇒ 落 uncertain 并拦住重试；人工核实未发出后可放开', async () => {
  await withHome(async (home) => {
    let calls = 0
    const send = createCommentSender({ home, execute: async () => {
      calls++
      if (calls === 1) return { ok: false, mode: 'ui', attempted: true, published: true, outcome_unknown: true, mention_verified: false, error: '回读看不到' }
      return { ok: true, cid: 'c2', placement: { verified: true, ok: true } }
    } })
    const uiArgs = { ...args, mode: 'ui', mention_name: '好友' }
    const first = await send(uiArgs)
    assert.equal(first.uncertain, true); assert.equal(first.sent, false)
    const blocked = await send(uiArgs)
    assert.equal(blocked.duplicate, true); assert.equal(blocked.uncertain, true); assert.equal(blocked.sent, false)
    assert.match(blocked.error, /核实/)
    assert.match(blocked.error, /comment-sends\.mjs --mark-not-sent/)
    assert.equal(calls, 1, '不确定时绝不能自动重发')
    const key = keyOf(uiArgs)
    assert.equal(blocked.send_key, key)
    const listed = listCommentSends(home)
    assert.equal(listed[0].key, key); assert.equal(listed[0].phase, 'uncertain')
    // 没核实前不允许放开
    assert.equal(resolveCommentSend(home, '0'.repeat(64)).ok, false)
    const resolved = resolveCommentSend(home, key)
    assert.equal(resolved.ok, true)
    const retried = await send(uiArgs)
    assert.equal(retried.sent, true)
    assert.equal(calls, 2)
  })
})

test('已确认发出的记录不允许 mark-not-sent 放开（防重复发）', async () => {
  await withHome(async (home) => {
    const send = createCommentSender({ home, execute: async () => ({ ok: true, cid: 'c1', placement: { verified: true, ok: true } }) })
    await send(args)
    const r = resolveCommentSend(home, keyOf())
    assert.equal(r.ok, false)
    assert.match(r.error, /不能放开重试/)
  })
})

test('C-2：上次发送中崩溃（pid 已死）⇒ 自动转 uncertain，不会永久卡在 sending', async () => {
  await withHome(async (home) => {
    mkdirSync(join(home, 'comment-sends'), { recursive: true })
    writeFileSync(join(home, 'comment-sends', `${keyOf()}.json`), JSON.stringify({ phase: 'sending', at: Date.now(), pid: 999999 }))
    let calls = 0
    const send = createCommentSender({ home, execute: async () => { calls++; return { ok: true, cid: 'c1', placement: { verified: true, ok: true } } } })
    const r = await send(args)
    assert.equal(calls, 0, '崩溃后的 sending 不能直接重发')
    assert.equal(r.duplicate, true); assert.equal(r.uncertain, true)
    assert.match(r.error, /核实/)
    const rec = JSON.parse(readFileSync(join(home, 'comment-sends', `${keyOf()}.json`), 'utf8'))
    assert.equal(rec.phase, 'uncertain')
    // 人工核实后可以重试
    resolveCommentSend(home, keyOf())
    const again = await send(args)
    assert.equal(again.sent, true); assert.equal(calls, 1)
  })
})

test('崩溃留下的旧锁（pid 已死）不会永久挡住发送', async () => {
  await withHome(async (home) => {
    mkdirSync(join(home, 'comment-sends'), { recursive: true })
    writeFileSync(join(home, 'comment-sends', `${keyOf()}.json.lock`), JSON.stringify({ pid: 999999, at: Date.now() }))
    let calls = 0
    const send = createCommentSender({ home, execute: async () => { calls++; return { ok: true, cid: 'c1', placement: { verified: true, ok: true } } } })
    const r = await send(args)
    assert.equal(r.sent, true); assert.equal(calls, 1)
    const left = readdirSync(join(home, 'comment-sends')).filter((n) => n.endsWith('.lock'))
    assert.deepEqual(left, [], '发送结束应清掉锁文件')
  })
})

test('commentOutcome：落位不对算未知（不重发），need_root 算明确失败', () => {
  const misplaced = commentOutcome({ ok: true, cid: '1', placement: { verified: true, ok: false, warn: '跑到顶层了' } })
  assert.equal(misplaced.ok, false); assert.equal(misplaced.sent, true); assert.equal(misplaced.uncertain, true)
  const noRoot = commentOutcome({ ok: false, need_root: true })
  assert.equal(noRoot.sent, false); assert.equal(noRoot.uncertain, false); assert.equal(noRoot.definitely_not_sent, true)
})
