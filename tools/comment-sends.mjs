#!/usr/bin/env node
/**
 * tools/comment-sends.mjs —— 查看/处理「发评论」的发送记录（人工核实后用）
 * ============================================================================
 * 当一条评论处于「结果待核实（uncertain）」或上次发送中断（sending）时，
 * 插件不会自动重发（重复评论删不掉，比没发更糟）。
 * 使用者到抖音确认**确实没发出去**之后，用这里放开重试：
 *
 *   node tools/comment-sends.mjs --list
 *   node tools/comment-sends.mjs --mark-not-sent <key>
 *
 * 已取得发送成功回执（sent）的记录**不允许**放开。
 */
import { join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { listCommentSends, resolveCommentSend } from '../lib/comment-send.mjs'

const argv = process.argv.slice(2)
const home = resolve(String(process.env.DOUYIN_HOME || '').trim() || join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'douyin-duty'))
const argOf = (k) => { const i = argv.indexOf(k); return i >= 0 ? (argv[i + 1] ?? '') : '' }
const out = (o) => { console.log(JSON.stringify(o, null, 1)); process.exitCode = o.ok === false ? 1 : 0 }

if (argv.includes('--list')) {
  out({ ok: true, home, sends: listCommentSends(home) })
} else if (argv.includes('--mark-not-sent')) {
  out(resolveCommentSend(home, argOf('--mark-not-sent')))
} else {
  out({ ok: false, error: '用法: node tools/comment-sends.mjs --list | --mark-not-sent <key>' })
}
