/**
 * lib/http-guard.mjs —— 本地 HTTP 接口的 Origin 校验（纯函数，可单测）
 * 只允许：无 Origin（本机 curl / 同进程调用）或回环 origin。
 * 其它 Origin 的写请求直接拒（403）——只靠 CORS 响应头挡不住请求本身被执行。
 */
export const ALLOWED_ORIGIN_RE = /^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i

export function isOriginAllowed(origin) {
  const s = String(origin || '').trim()
  if (!s) return true
  return ALLOWED_ORIGIN_RE.test(s)
}
