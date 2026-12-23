/**
 * lib/chrome.mjs —— 插件里**唯一**的浏览器入口
 * ============================================================================
 * 为什么要有这个文件：
 *   2026-10-22 之前，9 个脚本各自写一份 `C:\Program Files\Google\Chrome\...` +
 *   各自的 `ensureChrome()` + 各自的 `new WebSocket(CDP)`。
 *   换台设备（Chrome 装在别的盘 / 只有 Edge）就全部静默失效。
 *
 * 这里统一做四件事：
 *   ① 找浏览器：DOUYIN_BROWSER → Chrome → Edge → Chromium（Windows / macOS / Linux 全试）
 *   ② 找端口：runtime.json 里记着就用它，否则从 9334 往上找空闲的（被占就换，别让用户改代码）
 *   ③ 起无头 Chrome（`--headless=new`，屏幕上无窗口），已起就复用
 *   ④ 连 CDP，给一个带 send/ev/close 的小客户端
 *
 * ⚠️ 规矩：`tools/` 下**任何**脚本都不许自己 `new WebSocket` 或写死 chrome.exe。
 * ============================================================================
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { homedir } from 'node:os'

import { profileDir, readRuntime, writeRuntime } from './paths.mjs'
import { profileCommandLines, cdpPortsForProfile, portOwnedByProfile } from './process.mjs'

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/* ───────────────────────── ① 找浏览器 ───────────────────────── */

const CANDIDATES = () => {
  const out = []
  const env = String(process.env.DOUYIN_BROWSER || '').trim()
  if (env) out.push(env)                                  // ① 用户显式指定，最高优先
  if (process.platform === 'win32') {
    const roots = [process.env['PROGRAMFILES'], process.env['PROGRAMFILES(X86)'],
      process.env.LOCALAPPDATA, 'C:\\Program Files', 'C:\\Program Files (x86)', 'D:\\Program Files', 'D:\\Program Files (x86)']
    for (const r of roots.filter(Boolean)) {
      out.push(join(r, 'Google', 'Chrome', 'Application', 'chrome.exe'))
      out.push(join(r, 'Microsoft', 'Edge', 'Application', 'msedge.exe'))
      out.push(join(r, 'Chromium', 'Application', 'chrome.exe'))
    }
    // 免安装版常见位置
    for (const r of roots.filter(Boolean)) out.push(join(r, 'Google', 'Chrome Beta', 'Application', 'chrome.exe'))
  } else if (process.platform === 'darwin') {
    out.push('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')
    out.push('/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge')
    out.push('/Applications/Chromium.app/Contents/MacOS/Chromium')
  } else {
    out.push('/usr/bin/google-chrome', '/usr/bin/google-chrome-stable',
      '/usr/bin/microsoft-edge', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/snap/bin/chromium')
  }
  return out
}

/** 找得到就返回绝对路径，找不到返回 ''（不抛，让 doctor 去报） */
export function findBrowser() {
  for (const p of CANDIDATES()) {
    try { if (p && existsSync(p)) return p } catch { /* 继续找 */ }
  }
  return ''
}

/* ───────────────────────── ② 找端口 ───────────────────────── */

const portFree = (port) => new Promise((res) => {
  const s = createServer()
  s.once('error', () => res(false))
  s.once('listening', () => s.close(() => res(true)))
  s.listen(port, '127.0.0.1')
})

const cdpAlive = async (port) => {
  try { return (await fetch(`http://127.0.0.1:${port}/json/version`)).ok } catch { return false }
}

/**
 * ⭐ C-7：端口上的 CDP 必须确认是**我们这个 profile 起的浏览器**才允许复用。
 *    以前只看 /json/version 活着就认领 —— 本机另一个 Chrome（或别的 profile / 用户自己开的调试实例）
 *    占了 9334 时，插件会连上去用**错误的抖音号**发东西。
 *    枚举失败返回 null ⇒ 不能确认 ⇒ 不复用（宁可新起/报错，也不用错号）。
 *    3 秒缓存，避免每次脚本启动都跑一遍进程枚举。
 */
let ownersCache = { at: 0, profile: '', owners: null }
const profileOwners = (profile) => {
  const now = Date.now()
  if (ownersCache.profile === profile && now - ownersCache.at < 3000) return ownersCache.owners
  const owners = profileCommandLines(profile)
  ownersCache = { at: now, profile, owners }
  return owners
}

/**
 * 决定用哪个端口：
 *   ① 环境变量 IM_CDP_PORT 优先（调试时手动指定）
 *   ② runtime.json 里记着的端口，且它上面已经有 CDP 在跑 ⇒ 直接复用
 *   ③ **扫 9334–9373，只要哪个端口上有 CDP 在跑、且是我们这个 profile ⇒ 复用**
 *      （2026-10-22 踩的坑：同一个 user-data-dir 不能起第二个 Chrome。
 *        如果只按"空闲端口"去挑，会挑到一个空端口然后起新实例 —— 新实例
 *        因为 profile 被占用直接退出，于是"60 秒连不上 CDP"。必须先找活着的。）
 *   ④ 都不行才找空闲端口起新的
 */
export async function pickPort() {
  const forced = Number(process.env.IM_CDP_PORT || 0)
  if (forced) return forced

  const profile = profileDir()
  const owned = cdpPortsForProfile(profileOwners(profile))
  const remembered = Number(readRuntime().cdpPort || 0)
  if (remembered && owned.has(remembered) && await cdpAlive(remembered)) return remembered

  // ③ 扫一遍：只复用**命令行里带我们 profile** 的活 CDP（可能是别的脚本起的）
  for (let p = 9334; p < 9334 + 40; p++) {
    if (owned.has(p) && await cdpAlive(p)) {
      writeRuntime({ cdpPort: p })
      return p
    }
  }

  // ④ 没有活的，找一个空闲端口起新的
  for (let p = 9334; p < 9334 + 40; p++) {
    if (await portFree(p)) return p
  }
  throw new Error('9334–9373 全被占用了，找不到空闲的调试端口')
}

/* ───────────────────────── ③ 起无头 Chrome ───────────────────────── */

/**
 * 保证有一个可用的无头 Chrome。
 * @returns {{port:number, status:'reused'|'launched', browser:string}}
 */
export async function ensureChrome({ url = 'https://www.douyin.com/' } = {}) {
  let port = await pickPort()
  const forced = Number(process.env.IM_CDP_PORT || 0)
  for (let i = 0; i < 3; i++) {
    if (!(await cdpAlive(port))) break
    // 端口上有 CDP：必须确认是本插件 profile 的浏览器（强制指定 IM_CDP_PORT 除外）
    const owned = forced ? null : profileOwners(profileDir())
    if (forced || portOwnedByProfile(owned, port)) {
      writeRuntime({ cdpPort: port })
      return { port, status: 'reused', browser: readRuntime().browser || '' }
    }
    // 别人的 CDP：换一个空闲端口，绝不认领（防止用错账号发东西）
    const next = await pickPort()
    if (next === port) break
    port = next
  }
  if (await cdpAlive(port) && !forced) {
    throw new Error(`端口 ${port} 上有别的 Chrome CDP（不是本插件 profile 的浏览器）—— 已拒绝复用，避免用错账号`)
  }

  const browser = findBrowser()
  if (!browser) {
    throw new Error(
      '找不到可用的浏览器。装一个 Chrome / Edge / Chromium 就行；'
      + '装在特殊位置的话，把完整路径写进环境变量 DOUYIN_BROWSER。',
    )
  }

  const profile = profileDir()
  mkdirSync(profile, { recursive: true })

  /**
   * 🔴 Issue #8①（2026-10-30）：profile 被**残留进程**占着时，新实例起来后立刻退出、端口不监听。
   *    原来只会干等满 60 秒再报「连不上 CDP」—— 使用者完全看不出是 profile 被占。
   *    现在分开报：**进程根本没活着** vs **活着但 CDP 连不上**，并给出查残留进程的命令。
   *
   * ⚠️ 刻意**不**自动换临时 profile 重试：登录态就存在这个 profile 里，
   *    换一个等于把使用者登出 —— 静默换 profile 比报错更糟。
   */
  const lockFile = join(profile, 'SingletonLock')
  const hadLock = (() => { try { return existsSync(lockFile) } catch { return false } })()
  const exeName = String(browser).split(/[\\/]/).pop() || 'chrome.exe'

  let exited = null
  const p = spawn(browser, [
    '--headless=new',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profile}`,
    '--no-first-run', '--no-default-browser-check',
    '--window-size=1440,900', '--lang=zh-CN',
    url,
  ], { detached: true, stdio: 'ignore' })
  p.once('exit', (code, signal) => { exited = { code, signal } })
  p.unref()

  for (let i = 0; i < 60; i++) {
    if (await cdpAlive(port)) {
      writeRuntime({ cdpPort: port, browser })
      return { port, status: 'launched', browser }
    }
    // 进程都退出了就别再等满 60 秒 —— 等的每一秒都在骗使用者「快好了」
    if (exited) break
    await sleep(500)
  }
  if (exited) {
    throw new Error(
      `无头浏览器启动后立刻退出了（code=${exited.code}${exited.signal ? `, signal=${exited.signal}` : ''}）`
      + `—— 多半是 profile 被残留进程占着，新实例抢不到它：\n`
      + `  profile: ${profile}\n`
      + (hadLock ? `  这个目录里还留着 SingletonLock（上次没退干净）\n` : '')
      + `  先查是谁占着（PowerShell）：\n`
      + `    Get-CimInstance Win32_Process -Filter "Name='${exeName}'" | Where-Object { $_.CommandLine -like "*chrome-profile*" } | Select-Object ProcessId\n`
      + `  确认是残留的（不是你自己开的抖音窗口）就结束它们，再重试。`,
    )
  }
  throw new Error(
    `无头浏览器还活着，但 ${port} 上连不上 CDP（60 秒超时）——`
    + `端口被防火墙挡了，或监听到别的地址。profile: ${profile}`,
  )
}

/* ───────────────────────── ④ CDP 客户端 ───────────────────────── */

/**
 * 连上页面，返回 { send, ev, close, port }。
 * `ev(expr)` 在页面里求值并返回值 —— 大部分脚本只用得到这个。
 */
export async function connectPage(port, { targetId } = {}) {
  const usePort = Number(port) || (await pickPort())
  const list = await (await fetch(`http://127.0.0.1:${usePort}/json/list`)).json()
  const page = targetId ? list.find((t) => t.id === targetId)
    : list.find((t) => t.type === 'page' && String(t.url).includes('douyin'))
      || list.find((t) => t.type === 'page')
  if (!page) throw new Error('没有可用的 page target（Chrome 起来了吗？）')

  const ws = new WebSocket(page.webSocketDebuggerUrl)
  let id = 0
  const pend = new Map()
  const listeners = new Map()
  await new Promise((res, rej) => {
    ws.addEventListener('open', res, { once: true })
    ws.addEventListener('error', () => rej(new Error('连不上 CDP WebSocket')), { once: true })
  })
  ws.addEventListener('message', (e) => {
    let m; try { m = JSON.parse(e.data) } catch { return }
    if (m.id && pend.has(m.id)) {
      const { res, rej } = pend.get(m.id); pend.delete(m.id)
      m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result)
    }
    for (const fn of listeners.get(m.method) || []) Promise.resolve(fn(m.params)).catch(() => {})
  })
  const send = (method, params = {}) => new Promise((res, rej) => {
    const mid = ++id; pend.set(mid, { res, rej })
    ws.send(JSON.stringify({ id: mid, method, params }))
  })
  await send('Page.enable')
  await send('Runtime.enable')

  const ev = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })
    if (r.exceptionDetails) throw new Error('页面里抛错: ' + String(r.exceptionDetails.exception?.description || r.exceptionDetails.text).slice(0, 400))
    return r.result?.value
  }

  return {
    send, ev, port: usePort,
    on: (method, fn) => {
      if (!listeners.has(method)) listeners.set(method, new Set())
      listeners.get(method).add(fn)
      return () => listeners.get(method)?.delete(fn)
    },
    close: () => { try { ws.close() } catch { /* 已经关了 */ } },
  }
}

/** 一步到位：确保 Chrome + 连上页面。脚本里最常用这个。 */
export async function openPage(opts = {}) {
  const { port, status, browser } = await ensureChrome(opts)
  if (opts.isolated) {
    // 评论操作独占一个页面，避免复用 DSH 正在编辑或分享的页面。
    const control = await connectPage(port)
    let targetId
    try { ({ targetId } = await control.send('Target.createTarget', { url: 'about:blank' })) }
    finally { control.close() }
    const page = await connectPage(port, { targetId })
    return { ...page, status, browser, close: async () => {
      try { await page.send('Target.closeTarget', { targetId }) } finally { page.close() }
    } }
  }
  const page = await connectPage(port)
  return { ...page, status, browser }
}

/* ───────────────────────── 体检（给 doctor 用） ───────────────────────── */

export async function chromeDoctor() {
  const browser = findBrowser()
  const remembered = Number(readRuntime().cdpPort || 0)
  const alive = remembered
    ? (await cdpAlive(remembered)) && portOwnedByProfile(profileOwners(profileDir()), remembered)
    : false
  const port = alive ? remembered : await pickPort().catch(() => 0)
  return {
    browser: browser || '',
    browser_found: Boolean(browser),
    cdp_port: port,
    cdp_alive: alive,
    profile: profileDir(),
    env_override: String(process.env.DOUYIN_BROWSER || ''),
  }
}

export { homedir }
