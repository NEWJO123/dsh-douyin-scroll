/**
 * lib/process.mjs —— 子进程生命周期与浏览器 profile 归属的统一实现
 * ============================================================================
 * 以前散在 index.js / chrome.mjs / qr-login.mjs：
 *   - spawnCapture 超时只 child.kill()，**不杀进程树** ⇒ dsh/Chrome 的孙进程继续发消息
 *   - 没有 exit 兜底：孙进程占着管道时 close 永远不来 ⇒ 永久挂住
 *   - 端口扫描只看 /json/version 活着就复用 ⇒ 可能认领别人 profile 的浏览器（用错抖音号发东西）
 * 现在全部收口到这里，纯 Node、无第三方依赖。
 */
import { spawn, spawnSync, execFileSync } from 'node:child_process'

/** 进程是否还活着（EPERM = 存在但没权限发信号，也算活着） */
export function pidAlive(pid) {
  const n = Number(pid)
  if (!Number.isInteger(n) || n < 1) return false
  try { process.kill(n, 0); return true } catch (e) { return e?.code === 'EPERM' }
}

/**
 * 杀掉整棵进程树（含子孙）。
 *   Windows：taskkill /PID <pid> /T /F（/T 是树，/F 强制）
 *   POSIX  ：用 ps 找后代，再自底向上 SIGKILL；拿不到 ps 时退化为杀自己
 * 失败不抛，返回 boolean（调用方只关心"尽力杀了"）。
 */
export function killTree(pid, { timeout = 8000 } = {}) {
  const n = Number(pid)
  if (!Number.isInteger(n) || n < 1) return false
  if (process.platform === 'win32') {
    try {
      const r = spawnSync('taskkill', ['/PID', String(n), '/T', '/F'], {
        windowsHide: true, stdio: 'ignore', timeout: Math.max(1000, Number(timeout) || 8000),
      })
      return r.status === 0
    } catch { return false }
  }
  try {
    const out = execFileSync('ps', ['-eo', 'pid=,ppid='], { encoding: 'utf8', timeout: 4000 })
    const kids = new Map()
    for (const line of String(out || '').split(/\r?\n/)) {
      const m = /^\s*(\d+)\s+(\d+)\s*$/.exec(line)
      if (!m) continue
      const p = Number(m[1]), pp = Number(m[2])
      if (!kids.has(pp)) kids.set(pp, [])
      kids.get(pp).push(p)
    }
    const descendants = []
    const walk = (p, depth = 0) => {
      if (depth > 20) return
      for (const c of kids.get(p) || []) { walk(c, depth + 1); descendants.push(c) }
    }
    walk(n)
    let ok = false
    for (const p of [...descendants, n]) {
      try { process.kill(p, 'SIGKILL'); ok = true } catch { /* 已经没了 */ }
    }
    return ok
  } catch {
    try { process.kill(n, 'SIGKILL'); return true } catch { return false }
  }
}

/**
 * 异步跑子进程并收集 stdout/stderr —— **永不挂住**。
 *   - 超时 / abort ⇒ killTree 杀整棵树，再给 killGraceMs 宽限；到点仍不 close 也强制 resolve
 *   - 主进程 exit 后若孙进程占着管道导致 close 不来 ⇒ 1.5s 后清理并 resolve
 *   - 返回值与旧 spawnCapture 兼容：{status, stdout, stderr} + {timedOut, aborted, killed}
 * 注意：与 spawnSync 对齐，超时/被杀时 status 记 -1（除非进程自己先给了退出码）。
 */
export function spawnCapture(cmd, args = [], {
  timeout = 240_000, env, cwd, signal, killGraceMs = 10_000,
  spawnImpl = spawn, killImpl = killTree,
} = {}) {
  return new Promise((resolve) => {
    let child
    try {
      child = spawnImpl(cmd, args, { env, cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (e) {
      return resolve({ status: -1, stdout: '', stderr: String(e?.message ?? e), timedOut: false, aborted: false, killed: false })
    }
    let stdout = ''
    let stderr = ''
    let done = false
    let timedOut = false
    let aborted = false
    let killed = false
    let timeoutTimer = null
    let graceTimer = null
    let exitTimer = null
    let abortListener = null
    const cleanup = () => {
      clearTimeout(timeoutTimer); clearTimeout(graceTimer); clearTimeout(exitTimer)
      if (signal && abortListener) { try { signal.removeEventListener('abort', abortListener) } catch { /* ignore */ } }
    }
    const finish = (status, note = '') => {
      if (done) return
      done = true
      cleanup()
      // 超时/取消统一记 -1（与 spawnSync 的超时语义一致），不把 taskkill 的退出码当成业务失败码
      const finalStatus = (timedOut || aborted) ? -1 : (status ?? -1)
      resolve({
        status: finalStatus,
        stdout,
        stderr: stderr + (note ? (stderr ? '\n' : '') + note : ''),
        timedOut, aborted, killed,
      })
    }
    const terminate = (why) => {
      if (done || killed) return
      killed = true
      try {
        if (child.pid) killImpl(child.pid)
        else { try { child.kill('SIGKILL') } catch { /* 还没起来 */ } }
      } catch { try { child.kill('SIGKILL') } catch { /* 已经没了 */ } }
      graceTimer = setTimeout(() => {
        if (done) return
        finish(-1, `${why}（宽限期 ${Math.round(killGraceMs / 1000)}s 内未退出，已强制收尾）`)
      }, Math.max(50, Number(killGraceMs) || 10_000))
      graceTimer.unref?.()
    }
    if (signal) {
      if (signal.aborted) {
        aborted = true
        terminate('已取消')
      } else {
        abortListener = () => { if (!done) { aborted = true; terminate('已取消') } }
        try { signal.addEventListener('abort', abortListener, { once: true }) } catch { /* ignore */ }
      }
    }
    if (!aborted) {
      const ms = Math.max(1, Number(timeout) || 0)
      timeoutTimer = setTimeout(() => {
        if (done) return
        timedOut = true
        terminate(`超时（${Math.round(ms / 1000)}s）已强制结束`)
      }, ms)
      timeoutTimer.unref?.()
    }
    child.stdout?.on('data', (b) => { stdout += String(b) })
    child.stderr?.on('data', (b) => { stderr += String(b) })
    child.on('error', (e) => finish(-1, `起不来：${e?.message ?? e}`))
    child.on('exit', (code) => {
      if (done) return
      // 进程退了但孙进程可能还占着 stdout/stderr 管道 ⇒ close 迟迟不来；1.5s 后清树收尾
      exitTimer = setTimeout(() => {
        if (done) return
        try { if (child.pid) killImpl(child.pid) } catch { /* 已经没了 */ }
        finish(code, '')
      }, 1500)
      exitTimer.unref?.()
    })
    child.on('close', (code) => { if (!done) finish(code, '') })
  })
}

/**
 * 枚举「命令行里带着指定 profile 路径」的浏览器主进程（排除 --type= 子进程）。
 * 返回 [{pid, command}]；**枚举失败返回 null**（和"确实没有"的 [] 区分开：
 * 拿不到结果时不能当成"没有别人用"，也不能当成"可以复用"）。
 */
export function profileCommandLines(profile, { exec = execFileSync, platform = process.platform } = {}) {
  const p = String(profile || '')
  if (!p) return null
  try {
    if (platform === 'win32') {
      const ps = p.replace(/'/g, "''")
      const out = String(exec('powershell.exe', ['-NoProfile', '-Command',
        `[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); ` +
        `Get-CimInstance Win32_Process | ` +
        `Where-Object { $_.Name -notmatch '^(powershell|pwsh|cmd|conhost)\\.exe$' -and $_.CommandLine -and $_.CommandLine.Contains('${ps}') -and $_.CommandLine -notmatch ' --type=' } | ` +
        `Select-Object ProcessId,CommandLine | ConvertTo-Json -Compress`],
      { encoding: 'utf8', timeout: 20_000, windowsHide: true }) || '').trim()
      const parsed = out ? JSON.parse(out) : []
      return (Array.isArray(parsed) ? parsed : [parsed])
        .filter((x) => x && x.CommandLine)
        .map((x) => ({ pid: Number(x.ProcessId), command: String(x.CommandLine) }))
    }
    const out = String(exec('ps', ['-axo', 'pid=,command='], { encoding: 'utf8', timeout: 15_000, maxBuffer: 16 * 1024 * 1024 }) || '')
    return out.split(/\r?\n/).map((line) => {
      const m = /^\s*(\d+)\s+(.+)$/.exec(line)
      return m ? { pid: Number(m[1]), command: m[2] } : null
    }).filter((x) => x && x.pid !== process.pid && x.command.includes('--user-data-dir') && x.command.includes(p) && !x.command.includes(' --type='))
  } catch { return null }
}

/** 从进程命令行里提取它们的 CDP 端口（只认 --remote-debugging-port=<数字>） */
export function cdpPortsForProfile(owners) {
  const ports = new Set()
  for (const o of Array.isArray(owners) ? owners : []) {
    const m = /--remote-debugging-port=(\d+)/.exec(String(o?.command || ''))
    if (m) ports.add(Number(m[1]))
  }
  return ports
}

/** 这个端口是不是"我们的 profile 起的浏览器"在听（owners 为 null ⇒ 无法确认 ⇒ false） */
export function portOwnedByProfile(owners, port) {
  return cdpPortsForProfile(owners).has(Number(port))
}
