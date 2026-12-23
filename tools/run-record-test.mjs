/** tools/run-record-test.mjs —— 轮次记录/回执/迁移/忙判定的离线测试（2-3/2-4/C-4/1-3 记账） */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  beginRound, submitRoundResult, finishRound, readRecord, recordEvent, roundEvents,
  observeToolStart, observeToolResult, roundBusy, roundIsBusy, ROUND_STALE_MS,
  importLegacyPicks, dayRecommendations, recommendationCounts,
} from '../lib/run-record.mjs'

const withHome = (fn) => {
  const home = mkdtempSync(join(tmpdir(), 'douyin-run-record-'))
  return Promise.resolve().then(() => fn(home)).finally(() => rmSync(home, { recursive: true, force: true }))
}
const REPORT = (ids) => ids.map((id) => `### ${id}\n理由 ${id}\n`).join('\n')

test('2-4 importLegacyPicks：只在空账本迁移一次，后续报告里的 ### ID 不再进 ledger', async () => {
  await withHome(async (home) => {
    const first = beginRound(home, { why: 'manual', budget: 3, day: '2026-12-01', reportBefore: REPORT(['7000000000000000001']) })
    let counts = recommendationCounts(home, '2026-12-01')
    assert.equal(counts.total, 1)
    assert.equal(counts.unknown, 1)
    assert.deepEqual(dayRecommendations(home, '2026-12-01').map((p) => p.id), ['7000000000000000001'])
    // 第二轮：报告里又出现了新的 ### ID（模型手写/旧报告残留）—— 绝不能再灌进 ledger
    beginRound(home, { why: 'manual', budget: 3, day: '2026-12-01', reportBefore: REPORT(['7000000000000000001', '7000000000000000002']) })
    counts = recommendationCounts(home, '2026-12-01')
    assert.equal(counts.total, 1, 'legacy 迁移只允许发生一次')
    assert.deepEqual(dayRecommendations(home, '2026-12-01').map((p) => p.id), ['7000000000000000001'])
    // 再显式调一次也不会再导入
    assert.equal(importLegacyPicks(home, '2026-12-01', REPORT(['7000000000000000003'])), 0)
    assert.equal(recommendationCounts(home, '2026-12-01').total, 1)
    // 账本里已有历史推荐（没迁移标记的老用户）⇒ 完全不导入旧报告
    const home2 = mkdtempSync(join(tmpdir(), 'douyin-run-record2-'))
    try {
      writeFileSync(join(home2, 'recommendations.json'), JSON.stringify({ version: 1, days: { '2026-11-30': { '7000000000000000009': { id: '7000000000000000009', source: 'auto' } } } }))
      assert.equal(importLegacyPicks(home2, '2026-12-01', REPORT(['7000000000000000004'])), 0)
      assert.equal(recommendationCounts(home2, '2026-12-01').total, 0)
    } finally { rmSync(home2, { recursive: true, force: true }) }
    void first
  })
})

test('2-4 submitRoundResult：source 来自 receipt/round，新 ID 不因报告标题变成 unknown', async () => {
  await withHome(async (home) => {
    const round = beginRound(home, { why: 'auto', budget: 3, day: '2026-12-01', reportBefore: '' })
    const cands = [
      { aweme_id: '7000000000000000011', desc: 'A', author: '作者A', web_url: 'https://www.douyin.com/video/7000000000000000011' },
      { aweme_id: '7000000000000000012', desc: 'B', author: '作者B', web_url: 'https://www.douyin.com/video/7000000000000000012' },
    ]
    const rec = readRecord(home, round.id)
    rec.candidates = cands; writeFileSync(join(home, 'runs', `${round.id}.json`), JSON.stringify(rec))
    const r = submitRoundResult(home, round.id, { roundId: round.id, picks: [{ id: cands[0].aweme_id, title: 'T', reason: 'R' }] })
    assert.equal(r.ok, true); assert.equal(r.added, 1)
    const picks = dayRecommendations(home, '2026-12-01')
    assert.equal(picks[0].source, 'auto', '新推荐必须继承本轮 source，而不是 legacy unknown')
    // 重复提交相同内容 ⇒ duplicate ok；不同内容 ⇒ 拒绝
    assert.equal(submitRoundResult(home, round.id, { roundId: round.id, picks: [{ id: cands[0].aweme_id }] }).duplicate, true)
    assert.equal(submitRoundResult(home, round.id, { roundId: round.id, picks: [{ id: cands[1].aweme_id }] }).ok, false)
  })
})

test('C-4 finishRound：已有 receipt 时超时/非 0 退出也算 completed（只留 warnings）', async () => {
  await withHome(async (home) => {
    const round = beginRound(home, { why: 'manual', budget: 2, day: '2026-12-02' })
    const rec = readRecord(home, round.id)
    rec.candidates = [{ aweme_id: '7000000000000000021', desc: 'A', author: '作者', web_url: 'https://www.douyin.com/video/7000000000000000021' }]
    writeFileSync(join(home, 'runs', `${round.id}.json`), JSON.stringify(rec))
    assert.equal(submitRoundResult(home, round.id, { roundId: round.id, picks: [{ id: '7000000000000000021' }] }).ok, true)
    const done = finishRound(home, round.id, { code: 1, timedOut: true, error: '超时了' })
    assert.equal(done.phase, 'completed', '有回执就是完成，不能把已完成的一轮通知成异常结束')
    assert.equal(done.result.validated, true)
    assert.ok(done.warnings.some((w) => /超时/.test(w)))
    assert.ok(done.warnings.some((w) => /超时了/.test(w)))
    // 没有回执 + 超时 ⇒ failed
    const r2 = beginRound(home, { why: 'manual', budget: 2, day: '2026-12-02' })
    const d2 = finishRound(home, r2.id, { code: 1, timedOut: true })
    assert.equal(d2.phase, 'failed')
    // 没有回执 + 正常退出 ⇒ unknown
    const r3 = beginRound(home, { why: 'manual', budget: 2, day: '2026-12-02' })
    const d3 = finishRound(home, r3.id, { code: 0 })
    assert.equal(d3.phase, 'unknown')
    // 空候选：没有回执、没失败、显式 empty ⇒ empty
    const r4 = beginRound(home, { why: 'auto', budget: 2, day: '2026-12-02' })
    const d4 = finishRound(home, r4.id, { code: 0, empty: true })
    assert.equal(d4.phase, 'empty')
    assert.equal(d4.result.empty, true)
    assert.ok(d4.warnings.some((w) => /没有取得候选/.test(w)))
  })
})

test('1-3 回执记账：真 @ 只认回执证据，不再因工具名短路；卡片按三态记账', async () => {
  await withHome(async (home) => {
    const round = beginRound(home, { why: 'manual', budget: 2, day: '2026-12-03' })
    const args = { confirm: true, aweme_id: '7000000000000000031', text: 'hi', mention_name: '好友' }
    // 旧版假成功形态：脚本说 ok:true + mention_verified:true，但明确 outcome_unknown ⇒ 必须记 unknown
    let attempt = observeToolStart(home, round.id, 'douyin_comment_mention', args)
    observeToolResult(home, round.id, 'douyin_comment_mention', args, { ok: true, mode: 'ui', mention_verified: true, outcome_unknown: true }, attempt)
    // 明确没发出去 ⇒ failed
    attempt = observeToolStart(home, round.id, 'douyin_comment_reply', args)
    observeToolResult(home, round.id, 'douyin_comment_reply', args, { ok: false, mode: 'ui', attempted: true, published: false, definitely_not_sent: true }, attempt)
    // 真 @ 确认可见 ⇒ succeeded
    attempt = observeToolStart(home, round.id, 'douyin_comment_reply', args)
    observeToolResult(home, round.id, 'douyin_comment_reply', args, { ok: true, mode: 'ui', sent: true, mention_verified: true, visible: true }, attempt)
    // 卡片：一条确认、一条未知
    attempt = observeToolStart(home, round.id, 'douyin_share_card', { confirm: true, aweme_id: '7000000000000000031' })
    observeToolResult(home, round.id, 'douyin_share_card', { confirm: true, aweme_id: '7000000000000000031' }, {
      ok: false, sent: 0, total: 1,
      results: [
        { aweme_id: 'a', sent: true, ok: true },
        { aweme_id: 'b', sent: false, ok: false, clicked: true, outcome_unknown: true },
      ],
      reason: { ok: false, sent: false, clicked: true, readback: false },
    }, attempt)
    const sends = roundEvents(home, round.id).filter((e) => e.stage === 'send')
    const outcomes = sends.map((e) => `${e.channel}:${e.outcome}`)
    assert.deepEqual(outcomes, [
      'comment:unknown', 'comment:failed', 'comment:succeeded', 'card:succeeded', 'card:unknown', 'dm:unknown',
    ])
  })
})

test('2-3 roundBusy：超龄无条件解除；child/owner 活且未超龄才算忙；无 pid 新忙旧闲', () => {
  const now = 1_800_000_000_000
  const aliveSet = new Set([111, 222])
  const alive = (pid) => aliveSet.has(Number(pid))
  const opts = { now, alive }
  // 未激活
  assert.equal(roundBusy({ roundActive: false }, opts).busy, false)
  // 超龄但 pid 都"活着"（PID 复用/宿主自己 ownerPid）⇒ 必须 stale，不能永久挡
  const stale = roundBusy({ roundActive: true, dutyRunningAt: now - ROUND_STALE_MS - 1, ownerPid: 111, childPid: 222 }, opts)
  assert.equal(stale.busy, false); assert.equal(stale.stale, true); assert.equal(stale.reason, 'stale')
  // 未超龄 + child 活 ⇒ busy
  assert.equal(roundBusy({ roundActive: true, dutyRunningAt: now - 60_000, childPid: 222 }, opts).busy, true)
  // 未超龄 + child 死但 owner 活（等原实例收尾）⇒ busy
  const owner = roundBusy({ roundActive: true, dutyRunningAt: now - 60_000, ownerPid: 111, childPid: 333 }, opts)
  assert.equal(owner.busy, true); assert.equal(owner.reason, 'owner')
  // 未超龄 + 两个 pid 都死了 ⇒ 立刻可解除
  const dead = roundBusy({ roundActive: true, dutyRunningAt: now - 60_000, ownerPid: 333, childPid: 444 }, opts)
  assert.equal(dead.busy, false); assert.equal(dead.reason, 'dead')
  // 没有 pid 信息：新 ⇒ 保守算忙；旧 ⇒ stale
  assert.equal(roundBusy({ roundActive: true, dutyRunningAt: now - 1000 }, opts).busy, true)
  assert.equal(roundBusy({ roundActive: true, dutyRunningAt: now - ROUND_STALE_MS - 1000 }, opts).busy, false)
  // 缺时间戳 ⇒ 无法证明是新的 ⇒ stale
  assert.equal(roundBusy({ roundActive: true, ownerPid: 111 }, opts).busy, false)
  // 兼容旧 API
  assert.equal(roundIsBusy({ roundActive: true, dutyRunningAt: now - 60_000, childPid: 222 }, opts), true)
  assert.equal(roundIsBusy({ roundActive: true, dutyRunningAt: now - ROUND_STALE_MS - 1, childPid: 222 }, opts), false)
})
