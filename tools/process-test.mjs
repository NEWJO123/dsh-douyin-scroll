/**
 * tools/process-test.mjs —— 子进程超时/进程树/profile 归属的离线测试
 * 对应修复：2-2（spawnCapture 硬 deadline + 杀进程树）、C-3（超时/卸载清理）、C-7（端口复用校验）
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { spawnCapture, killTree, pidAlive, profileCommandLines, cdpPortsForProfile, portOwnedByProfile } from '../lib/process.mjs'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const NODE = process.execPath

async function waitDead(pid, ms = 4000) {
  const until = Date.now() + ms
  while (Date.now() < until) {
    if (!pidAlive(pid)) return true
    await sleep(100)
  }
  return !pidAlive(pid)
}

test('spawnCapture：正常返回 stdout/stderr/status', async () => {
  const r = await spawnCapture(NODE, ['-e', "process.stdout.write('out-中文');process.stderr.write('err-line')"], { timeout: 10_000 })
  assert.equal(r.status, 0)
  assert.equal(r.stdout, 'out-中文')
  assert.equal(r.stderr, 'err-line')
  assert.equal(r.timedOut, false)
  assert.equal(r.aborted, false)
})

test('spawnCapture：起不来的命令不抛错，返回 -1 + 原因', async () => {
  const r = await spawnCapture('definitely-not-a-real-command-xyz', [], { timeout: 5000 })
  assert.equal(r.status, -1)
  assert.match(r.stderr, /起不来/)
})

test('spawnCapture：超时一定 resolve（不会挂住），并标记 timedOut', async () => {
  const t0 = Date.now()
  const r = await spawnCapture(NODE, ['-e', 'setTimeout(()=>{}, 60000)'], { timeout: 300, killGraceMs: 1500 })
  const took = Date.now() - t0
  assert.equal(r.timedOut, true)
  assert.equal(r.status, -1)
  assert.ok(took < 6000, `超时后应在宽限期内收尾，实际 ${took}ms`)
})

test('spawnCapture：超时杀整棵进程树（父 + 孙都死，管道不挂）', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'douyin-proc-'))
  const pidFile = join(dir, 'pids.json')
  const parent = `
    const { spawn } = require('child_process');
    const fs = require('fs');
    const c = spawn(process.execPath, ['-e', 'setTimeout(()=>{}, 60000)'], { stdio: 'inherit' });
    fs.writeFileSync(${JSON.stringify(pidFile)}, JSON.stringify({ parent: process.pid, child: c.pid }));
    setTimeout(()=>{}, 60000);
  `
  try {
    const t0 = Date.now()
    const r = await spawnCapture(NODE, ['-e', parent], { timeout: 600, killGraceMs: 2500 })
    assert.equal(r.timedOut, true)
    assert.ok(Date.now() - t0 < 8000, '应快速收尾，不能等孙进程 60s')
    const pids = JSON.parse(readFileSync(pidFile, 'utf8'))
    assert.ok(pids.parent > 0 && pids.child > 0)
    assert.equal(await waitDead(pids.parent), true, `父进程 ${pids.parent} 还活着`)
    assert.equal(await waitDead(pids.child), true, `孙进程 ${pids.child} 还活着（只杀了直接子进程）`)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('spawnCapture：AbortSignal 取消同样杀树并标记 aborted', async () => {
  const ac = new AbortController()
  setTimeout(() => ac.abort(), 200)
  const t0 = Date.now()
  const r = await spawnCapture(NODE, ['-e', 'setTimeout(()=>{}, 60000)'], { timeout: 60_000, signal: ac.signal, killGraceMs: 1500 })
  assert.equal(r.aborted, true)
  assert.equal(r.timedOut, false)
  assert.ok(Date.now() - t0 < 6000)
})

test('spawnCapture：主进程退出但孙进程占着管道时也能在兜底时间收尾', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'douyin-proc2-'))
  const pidFile = join(dir, 'child.json')
  const script = `
    const { spawn } = require('child_process');
    const fs = require('fs');
    const c = spawn(process.execPath, ['-e', 'setTimeout(()=>{}, 60000)'], { stdio: 'inherit', detached: false });
    fs.writeFileSync(${JSON.stringify(pidFile)}, JSON.stringify({ child: c.pid }));
    setTimeout(()=>process.exit(0), 100);
  `
  try {
    const t0 = Date.now()
    const r = await spawnCapture(NODE, ['-e', script], { timeout: 30_000, killGraceMs: 1000 })
    assert.equal(r.status, 0)
    assert.ok(Date.now() - t0 < 7000, `close 被孙进程拖住时应在 exit 兜底后收尾，实际 ${Date.now() - t0}ms`)
    const pids = JSON.parse(readFileSync(pidFile, 'utf8'))
    assert.equal(await waitDead(pids.child), true, 'exit 兜底后应清理残留孙进程')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('killTree：直接杀父进程也会带走孙进程', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'douyin-proc3-'))
  const pidFile = join(dir, 'pids.json')
  const script = `
    const { spawn } = require('child_process');
    const fs = require('fs');
    const c = spawn(process.execPath, ['-e', 'setTimeout(()=>{}, 60000)'], { stdio: 'ignore' });
    fs.writeFileSync(${JSON.stringify(pidFile)}, JSON.stringify({ parent: process.pid, child: c.pid }));
    setTimeout(()=>{}, 60000);
  `
  const p = spawn(NODE, ['-e', script], { stdio: 'ignore', windowsHide: true })
  try {
    const until = Date.now() + 8000
    let pids = null
    while (Date.now() < until) {
      try { pids = JSON.parse(readFileSync(pidFile, 'utf8')); if (pids.child > 0) break } catch { /* wait */ }
      await sleep(100)
    }
    assert.ok(pids && pids.child > 0, '孙进程没起来')
    killTree(p.pid)
    assert.equal(await waitDead(p.pid), true)
    assert.equal(await waitDead(pids.child), true, '孙进程没被带走')
  } finally {
    try { killTree(p.pid) } catch { /* ignore */ }
    rmSync(dir, { recursive: true, force: true })
  }
})

test('profile 归属：只认命令行里带我们 profile 的 CDP 端口；枚举失败返回 null', () => {
  const profile = 'C:\\work\\dsh-data\\douyin-duty\\chrome-profile'
  const winOut = JSON.stringify([
    { ProcessId: 111, CommandLine: `chrome.exe --remote-debugging-port=9334 --user-data-dir=${profile}` },
    { ProcessId: 222, CommandLine: 'chrome.exe --remote-debugging-port=9335 --user-data-dir=C:\\other-profile' },
  ])
  const calls = []
  const mockExec = (cmd, args) => { calls.push([cmd, args]); return winOut }
  const owners = profileCommandLines(profile, { exec: mockExec, platform: 'win32' })
  assert.equal(owners.length, 2, 'mock 返回两条；过滤 --type= 后仍为两条')
  assert.deepEqual([...cdpPortsForProfile(owners)], [9334, 9335])
  assert.equal(portOwnedByProfile(owners, 9334), true)
  assert.equal(portOwnedByProfile(owners, 9999), false)
  // 命令里必须按 profile 过滤、排除 --type= 子进程
  assert.match(calls[0][1].join(' '), /Contains\('C:\\work\\dsh-data\\douyin-duty\\chrome-profile'\)/)
  assert.match(calls[0][1].join(' '), /--type=/)
  // 枚举失败（exec 抛错）⇒ null，不能当成"没有进程"
  assert.equal(profileCommandLines(profile, { exec: () => { throw new Error('no ps') }, platform: 'win32' }), null)
  // POSIX 分支
  const posixOut = '  111 chrome --remote-debugging-port=9334 --user-data-dir=/home/me/profile\n  222 chrome --type=renderer --user-data-dir=/home/me/profile\n  333 chrome --remote-debugging-port=9335 --user-data-dir=/other\n'
  const posix = profileCommandLines('/home/me/profile', { exec: () => posixOut, platform: 'linux' })
  assert.deepEqual(posix.map((x) => x.pid), [111])
  assert.equal(portOwnedByProfile(posix, 9334), true)
  assert.equal(portOwnedByProfile(posix, 9335), false)
})
