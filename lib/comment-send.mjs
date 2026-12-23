/** Shared confirmation, cross-process duplicate guard and honest native comment outcomes. */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { readJson, writeJson } from './state.mjs'
import { normalizeSendResult } from './send-result.mjs'
import { pidAlive } from './process.mjs'

/** 统一三态：sent（有 cid / 真 @ 已确认可见）/ uncertain（不能重发，待核实）/ 明确失败（可重试） */
export function commentOutcome(result = {}) {
  const n = normalizeSendResult('comment', result)
  const misplaced = result.placement?.ok === false
  return {
    ...n,
    ok: n.sent && !misplaced,
    ...(misplaced ? { error: result.placement.warn || '评论已发布，但没有回复到原评论下，请先核实，勿重复发送' } : {}),
  }
}

const sendDir = (home) => join(home, 'comment-sends')
const sendFile = (home, key) => join(sendDir(home), `${key}.json`)
const validKey = (key) => /^[a-f0-9]{64}$/.test(String(key || ''))

/** 列出所有发送记录（排障 / 人工核实后用） */
export function listCommentSends(home) {
  const dir = sendDir(home)
  if (!existsSync(dir)) return []
  const out = []
  for (const name of readdirSync(dir).filter((n) => n.endsWith('.json'))) {
    const key = name.slice(0, -5)
    const rec = readJson(join(dir, name), null)
    if (!rec) { out.push({ key, phase: 'corrupt', at: 0 }); continue }
    out.push({ key, phase: rec.phase, at: rec.at || 0, pid: rec.pid || 0,
      error: rec.result?.error || '', sent: rec.result?.sent === true, text: String(rec.result?.text || '').slice(0, 60) })
  }
  return out.sort((a, b) => (b.at || 0) - (a.at || 0))
}

/**
 * 人工核实「抖音里确实没发出去」之后，把不确定/卡死的记录改成可重试的失败态。
 * ⚠️ 只允许对**没有 sent 证据**的记录用；已经 sent 的不许放开（防止重复发）。
 */
export function resolveCommentSend(home, key, { notSent = true } = {}) {
  if (!validKey(key)) return { ok: false, error: '无效的记录 key（应为 64 位十六进制）' }
  const file = sendFile(home, key)
  const rec = readJson(file, null)
  if (!rec) return { ok: false, error: '找不到这条发送记录' }
  if (rec.phase === 'finished' && rec.result?.sent) return { ok: false, error: '这条回复已有发送成功回执，不能放开重试（会重复发）' }
  if (notSent !== true) return { ok: false, error: '只支持「已核实没发出去」这一种处理' }
  const next = {
    ...rec, phase: 'failed', at: Date.now(), resolvedAt: Date.now(), resolvedBy: 'manual-verify-not-sent',
    result: { ...(rec.result || {}), ok: false, sent: false, uncertain: false, outcome_unknown: false,
      definitely_not_sent: true, error: '用户已核实抖音里没有这条回复，允许重新发送' },
  }
  writeJson(file, next)
  return { ok: true, key, phase: next.phase, note: '已标记为「未发出」，同一条回复现在可以重试' }
}

const lockOwnerAlive = (lockFile) => {
  try {
    const info = JSON.parse(readFileSync(lockFile, 'utf8'))
    return pidAlive(info?.pid)
  } catch { return false }
}

export function createCommentSender({ home, execute }) {
  return async (args = {}) => {
    // Drafts and invalid inputs never create a send reservation.
    if (args.confirm !== true || !String(args.aweme_id || '').trim() || !String(args.text || '').trim()
      || String(args.text).trim().length > 500) return execute(args)
    const key = createHash('sha256').update(JSON.stringify([
      String(args.aweme_id), String(args.comment_id || ''), String(args.root_comment_id || ''),
      String(args.mode || 'api'), String(args.text).trim(), String(args.mention_name || ''),
    ])).digest('hex')
    const dir = sendDir(home); mkdirSync(dir, { recursive: true })
    const file = sendFile(home, key)
    const hint = `先到抖音核实；确认没发出去后执行：node tools/comment-sends.mjs --mark-not-sent ${key}（--list 可查看全部记录）`
    let previous = readJson(file, null)
    if (previous?.phase === 'finished' && previous.result?.sent) return { ...previous.result, duplicate: true }
    if (previous?.phase === 'sending' && !pidAlive(previous.pid)) {
      // 🔴 C-2：上次进程在发送中崩溃 ⇒ 永远卡在 sending。现在如实转成 uncertain（待核实，不自动重发）
      previous = { phase: 'uncertain', at: Date.now(), result: { ok: false, sent: false, uncertain: true,
        error: '上次发送过程中断，结果未确认；请先核实，勿重复发送' } }
      try { writeJson(file, previous) } catch { /* 读得到就够 */ }
    }
    if (previous && previous.phase !== 'failed') {
      return { ok: false, sent: false, uncertain: previous.phase !== 'sending',
        duplicate: true, busy: previous.phase === 'sending', send_key: key,
        error: previous.phase === 'sending'
          ? '这条回复正在发送，请先核实，勿重复发送'
          : `上次发送结果尚未确认，请先在抖音核实，勿重复发送。${hint}`,
        hint }
    }
    let lockCreated = false
    try {
      // 锁里带 pid：崩溃留下的旧锁，只要进程已经不在就能安全清掉（以前空锁会永久卡死）
      const lockFile = file + '.lock'
      try {
        writeFileSync(lockFile, JSON.stringify({ pid: process.pid, at: Date.now() }), { flag: 'wx' })
        lockCreated = true
      } catch (e) {
        if (e?.code !== 'EEXIST') throw e
        if (!lockOwnerAlive(lockFile)) {
          rmSync(lockFile, { force: true })
          writeFileSync(lockFile, JSON.stringify({ pid: process.pid, at: Date.now() }), { flag: 'wx' })
          lockCreated = true
        } else {
          return { ok: false, sent: false, busy: true, duplicate: true, send_key: key, error: '这条回复已经在发送，请勿重复点击', hint }
        }
      }
      const latest = readJson(file, null)
      if (latest && latest.phase !== 'failed') {
        return latest.result?.sent ? { ...latest.result, duplicate: true }
          : { ok: false, sent: false, duplicate: true, uncertain: true, send_key: key,
            error: `该回复已有发送记录，请先核实，勿重复发送。${hint}`, hint }
      }
      // 🔴 2026-11-05：原子写 —— 这份文件是「发送状态机」，读到半截 JSON 会被当成
      //    「没有发送记录」，于是同一条回复可能被重复发出（发出去删不掉，最坏的一种错）。
      //    现在带上 pid：进程崩溃后下一次能判断"上一次没在跑了"。
      writeJson(file, { phase: 'sending', at: Date.now(), pid: process.pid })
    } catch {
      if (lockCreated) { try { rmSync(file + '.lock', { force: true }) } catch { /* ignore */ } }
      return { ok: false, sent: false, busy: true, duplicate: true, send_key: key, error: '这条回复已经在发送，请勿重复点击', hint }
    }
    let result
    try { result = commentOutcome(await execute(args)) }
    catch (e) { result = commentOutcome({ ok: false, sent: false, uncertain: true, attempted: true, error: String(e?.message || e) }) }
    const phase = result.sent ? 'finished' : result.uncertain ? 'uncertain' : 'failed'
    writeJson(file, { phase, at: Date.now(), pid: 0, result })
    rmSync(file + '.lock', { force: true })
    return result
  }
}

/** 供测试/排障：判断一个 key 对应的记录是否已经"成功"（不可重试） */
export function commentSendSettled(home, key) {
  if (!validKey(key)) return false
  try {
    const rec = JSON.parse(readFileSync(sendFile(home, key), 'utf8'))
    return rec?.phase === 'finished' && rec?.result?.sent === true
  } catch { return false }
}
