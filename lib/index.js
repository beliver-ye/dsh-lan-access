/**
 * dsh-lan-access — 把当前 Desktop Host 的 Web GUI 暴露到局域网，供手机浏览器接管。
 *
 * 设计：桌面端 webserver 只绑定 127.0.0.1，这里另起一个监听器绑到本机局域网 IPv4，
 * 对每个请求做「Host / Origin 重写后转发到 loopback」。DSH 自带的 Host 栅栏、
 * launch token 与签名 cookie 全部照旧生效，本插件不引入第二套身份体系：
 * 手机首次访问收到上游 401 时看到配对页，输入桌面设置里显示的随机配对码；
 * Host 侧替它完成 token 交换，把上游签名 cookie 原样下发，此后即为同一个 GUI。
 */
import { createServer, request as httpRequest } from 'node:http'
import { connect as netConnect } from 'node:net'
import { networkInterfaces } from 'node:os'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { encodeQr } from './qr.js'

export const inject = ['webServer', 'connection']

const CONTROL = '/__lan-access'
const PAIR_PATH = '/__pair'
const SESSION_COOKIE = '__dsh_lan_session'
const DEFAULT_PORT = 3880
const DEFAULT_MAX_SESSIONS = 2
const SESSION_MAX_AGE = 30 * 24 * 60 * 60
const MAX_ATTEMPTS = 8
const ATTEMPT_WINDOW = 60_000
const TICKET_TTL = 120_000
const HOP_BY_HOP = ['connection', 'keep-alive', 'transfer-encoding', 'upgrade']

const PAIR_PAGE = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>配对 DeepSeek Harness</title>
<style>
:root{color-scheme:light dark}
*{box-sizing:border-box}
body{margin:0;min-height:100dvh;display:flex;align-items:center;justify-content:center;padding:24px;
font:16px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif;
background:#f6f7f9;color:#16181d}
@media (prefers-color-scheme:dark){body{background:#101215;color:#e9ecf1}}
.card{width:100%;max-width:360px;background:#fff;border:1px solid #e3e6eb;border-radius:16px;padding:24px;
box-shadow:0 8px 28px rgba(16,24,40,.08)}
@media (prefers-color-scheme:dark){.card{background:#191c21;border-color:#2a2f37;box-shadow:none}}
h1{margin:0 0 4px;font-size:19px}
p{margin:0 0 18px;font-size:13.5px;opacity:.72}
label{display:block;font-size:12.5px;margin-bottom:6px;opacity:.72}
input{width:100%;padding:13px 14px;font:600 22px/1 ui-monospace,SFMono-Regular,Menlo,monospace;
letter-spacing:.08em;text-align:center;border:1px solid #cfd5dd;border-radius:10px;background:transparent;color:inherit}
input:focus{outline:2px solid #3a7bd5;outline-offset:1px;border-color:transparent}
button{width:100%;margin-top:14px;padding:13px;border:0;border-radius:10px;background:#2f6fe0;color:#fff;
font:600 15px/1 inherit;cursor:pointer}
button:disabled{opacity:.55}
.msg{min-height:20px;margin-top:12px;font-size:13px;color:#c8372d}
@media (prefers-color-scheme:dark){.msg{color:#ff7d72}}
</style></head>
<body><main class="card">
<h1>连接到这台电脑</h1>
<p>输入电脑上「设置 → 局域网访问」里显示的随机配对码。配对成功后本机将记住授权。</p>
<label for="pin">配对码</label>
<input id="pin" type="text" autocomplete="off" autocapitalize="off" spellcheck="false" maxlength="32" placeholder="随机配对码" autofocus>
<button id="go" type="button">配对</button>
<div class="msg" id="msg"></div>
</main>
<script>
const pin = document.getElementById('pin');
const go = document.getElementById('go');
const msg = document.getElementById('msg');
async function submit() {
  const value = pin.value.trim();
  if (!value) { msg.textContent = '请输入配对码'; return; }
  go.disabled = true; msg.textContent = '';
  try {
    const res = await fetch(${JSON.stringify(PAIR_PATH)}, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pin: value }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data.ok) { location.replace('/'); return; }
    msg.textContent = data.reason || '配对失败，请重试';
  } catch (error) { msg.textContent = '网络错误：' + String(error && error.message || error); }
  go.disabled = false;
}
go.addEventListener('click', submit);
pin.addEventListener('keydown', (event) => { if (event.key === 'Enter') submit(); });
</script></body></html>`

function makePin() {
  return randomBytes(8).toString('hex')
}

function isLoopbackRequest(req) {
  const address = req.socket && req.socket.remoteAddress
  if (typeof address !== 'string') return false
  const plain = address.startsWith('::ffff:') ? address.slice(7) : address
  return plain === '127.0.0.1' || plain === '::1' || /^127\./.test(plain)
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': String(Buffer.byteLength(body)),
  })
  res.end(body)
}

function readBody(req, limit = 4096) {
  return new Promise((resolve) => {
    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > limit) { resolve('') ; req.destroy(); return }
      chunks.push(chunk)
    })
    req.on('end', () => { resolve(Buffer.concat(chunks).toString('utf8')) })
    req.on('error', () => { resolve('') })
  })
}

/** 本机局域网 IPv4 地址；配置项优先，其次挑一个非链路本地、非虚拟网卡的地址。 */
export function lanAddresses() {
  const found = []
  const table = networkInterfaces()
  for (const [name, entries] of Object.entries(table)) {
    for (const entry of entries || []) {
      if (entry.family !== 'IPv4' || entry.internal) continue
      if (entry.address.startsWith('169.254.')) continue
      found.push({ address: entry.address, name })
    }
  }
  return found
}

function pickAddress(preferred) {
  if (preferred) return preferred
  const found = lanAddresses()
  const wifi = found.find((entry) => /wi-?fi|wlan|wireless/i.test(entry.name))
  return (wifi || found[0] || {}).address || ''
}

/** 把一个 http(s) URL 的 authority 换成上游 loopback 源，其余（路径、挂载前缀）保留。 */
function rewriteOrigin(value, origin) {
  try {
    const url = new URL(value)
    const target = new URL(origin)
    return `${target.protocol}//${target.host}${url.pathname}${url.search}`
  } catch {
    return value
  }
}

function sendHtml(res, status, html) {
  res.writeHead(status, {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store',
    'referrer-policy': 'no-referrer',
  })
  res.end(html)
}

function noticePage(title, message) {
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>${title}</title>
<style>
:root{color-scheme:light dark}
body{margin:0;min-height:100dvh;display:flex;align-items:center;justify-content:center;padding:24px;
font:16px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif;background:#f6f7f9;color:#16181d}
@media (prefers-color-scheme:dark){body{background:#101215;color:#e9ecf1}}
.card{width:100%;max-width:340px;background:#fff;border:1px solid #e3e6eb;border-radius:16px;padding:24px}
@media (prefers-color-scheme:dark){.card{background:#191c21;border-color:#2a2f37}}
h1{margin:0 0 8px;font-size:18px}
p{margin:0;font-size:14px;opacity:.72}
a{display:inline-block;margin-top:16px;color:#2f6fe0;font-size:14px;text-decoration:none}
</style></head>
<body><main class="card"><h1>${title}</h1><p>${message}</p>
<a href="/">重新开始</a></main></body></html>`
}

/** 用进程 launch token 走一次上游首页交换，取回上游签发的浏览器 cookie。 */

function exchangeToken(tokenUrl) {
  return new Promise((resolve) => {
    let url
    try { url = new URL(tokenUrl) } catch { resolve(''); return }
    const call = httpRequest({
      host: url.hostname,
      port: url.port,
      method: 'GET',
      path: `${url.pathname}${url.search}`,
      headers: { host: url.host, accept: 'text/html', connection: 'close' },
    }, (response) => {
      const cookies = response.headers['set-cookie']
      response.resume()
      resolve(Array.isArray(cookies) && cookies.length > 0 ? cookies[0] : '')
    })
    call.on('error', () => resolve(''))
    call.end()
  })
}

export function apply(ctx, rawConfig) {
  const config = rawConfig && typeof rawConfig === 'object' ? rawConfig : {}
  const state = {
    enabled: config.enabled !== false,
    requestedPort: Number.isInteger(config.port) && config.port > 0 ? config.port : DEFAULT_PORT,
    preferredHost: typeof config.bindHost === 'string' ? config.bindHost : '',
    publicBaseUrl: typeof config.publicBaseUrl === 'string' ? config.publicBaseUrl.replace(/\/+$/, '') : '',
    pin: makePin(),
    maxSessions: Number.isInteger(config.maxSessions) && config.maxSessions > 0 ? config.maxSessions : DEFAULT_MAX_SESSIONS,
    sessions: new Map(),
    server: null,
    sockets: new Set(),
    bindHost: '',
    port: 0,
    error: '',
    pairs: 0,
    lastPairAt: 0,
    attempts: [],
    waiters: [],
    portRetries: 0,
    tickets: new Map(),
  }

  const originOf = () => ctx.webServer.getOrigin()

  function readSessionId(req) {
    const raw = req.headers && req.headers.cookie
    if (typeof raw !== 'string') return ''
    for (const part of raw.split(';')) {
      const index = part.indexOf('=')
      if (index < 0) continue
      if (part.slice(0, index).trim() !== SESSION_COOKIE) continue
      return part.slice(index + 1).trim()
    }
    return ''
  }

  function getSession(req) {
    const id = readSessionId(req)
    if (!id) return null
    const entry = state.sessions.get(id)
    if (!entry) return null
    entry.lastSeenAt = Date.now()
    return entry
  }

  /** 每个外部浏览器只发一个插件会话；超过上限时淘汰最久未使用的会话。 */
  function createSession(req) {
    const existingId = readSessionId(req)
    if (existingId && state.sessions.has(existingId)) {
      const entry = state.sessions.get(existingId)
      entry.lastSeenAt = Date.now()
      return { id: existingId, cookie: sessionCookie(req, existingId) }
    }
    while (state.sessions.size >= state.maxSessions) {
      let oldestId = ''
      let oldestAt = Infinity
      for (const [id, entry] of state.sessions) {
        if (entry.lastSeenAt < oldestAt) {
          oldestAt = entry.lastSeenAt
          oldestId = id
        }
      }
      if (!oldestId) break
      state.sessions.delete(oldestId)
    }
    const id = randomBytes(18).toString('base64url')
    const now = Date.now()
    state.sessions.set(id, {
      createdAt: now,
      lastSeenAt: now,
      userAgent: String((req.headers && req.headers['user-agent']) || '').slice(0, 200),
    })
    return { id, cookie: sessionCookie(req, id) }
  }

  function sessionCookie(req, id) {
    const forwarded = String((req.headers && req.headers['x-forwarded-proto']) || '').split(',')[0].trim()
    const secure = forwarded === 'https'
    return `${SESSION_COOKIE}=${id}; Max-Age=${SESSION_MAX_AGE}; Path=/; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`
  }

  function upstreamHeaders(req) {
    const origin = originOf()
    const target = new URL(origin)
    const headers = {}
    for (const [name, value] of Object.entries(req.headers)) {
      if (value === undefined) continue
      const lower = name.toLowerCase()
      if (HOP_BY_HOP.includes(lower) || lower === 'host' || lower === 'origin' || lower === 'referer') continue
      headers[lower] = value
    }
    headers.host = target.host
    if (req.headers.origin) headers.origin = origin
    if (req.headers.referer) headers.referer = rewriteOrigin(req.headers.referer, origin)
    return headers
  }

  function proxyHttp(req, res) {
    if (!getSession(req)) {
      const pathname = (req.url || '/').split('?')[0]
      const isPage = (req.method === 'GET' || req.method === 'HEAD') && (pathname === '/' || pathname === '/index.html')
      if (isPage) {
        sendHtml(res, 401, PAIR_PAGE)
      } else {
        sendJson(res, 401, { ok: false, reason: '未配对或会话已失效' })
      }
      return
    }
    const target = new URL(originOf())
    const upstream = httpRequest({
      host: target.hostname,
      port: target.port,
      method: req.method,
      path: req.url || '/',
      headers: upstreamHeaders(req),
    }, (response) => {
      const pathname = (req.url || '/').split('?')[0]
      const isPage = (req.method === 'GET' || req.method === 'HEAD') && (pathname === '/' || pathname === '/index.html')
      if (response.statusCode === 401 && isPage) {
        response.resume()
        res.writeHead(200, {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'no-store',
          'referrer-policy': 'no-referrer',
        })
        res.end(req.method === 'HEAD' ? undefined : PAIR_PAGE)
        return
      }
      const headers = {}
      for (const [name, value] of Object.entries(response.headers)) {
        if (value === undefined || HOP_BY_HOP.includes(name.toLowerCase())) continue
        headers[name] = value
      }
      res.writeHead(response.statusCode || 502, headers)
      response.pipe(res)
    })
    upstream.on('error', () => {
      if (!res.headersSent) sendJson(res, 502, { ok: false, reason: '上游 Host 不可达' })
      else res.destroy()
    })
    res.on('close', () => { if (!res.writableEnded) upstream.destroy() })
    req.pipe(upstream)
  }

  function proxyUpgrade(req, socket, head) {
    socket.on('error', () => socket.destroy())
    if (!getSession(req)) { socket.destroy(); return }
    let target
    try { target = new URL(originOf()) } catch { socket.destroy(); return }
    const origin = `${target.protocol}//${target.host}`
    const lines = [`${req.method || 'GET'} ${req.url || '/'} HTTP/1.1`]
    let hasHost = false
    const raw = req.rawHeaders || []
    for (let index = 0; index + 1 < raw.length; index += 2) {
      const name = raw[index]
      const value = raw[index + 1]
      const lower = name.toLowerCase()
      if (lower === 'host') { lines.push(`Host: ${target.host}`); hasHost = true; continue }
      if (lower === 'origin') { lines.push(`Origin: ${origin}`); continue }
      if (lower === 'referer') { lines.push(`Referer: ${rewriteOrigin(value, origin)}`); continue }
      lines.push(`${name}: ${value}`)
    }
    if (!hasHost) lines.push(`Host: ${target.host}`)
    const payload = `${lines.join('\r\n')}\r\n\r\n`
    const upstream = netConnect({ host: target.hostname, port: Number(target.port) }, () => {
      upstream.write(payload)
      if (head && head.length > 0) upstream.write(head)
      upstream.pipe(socket)
      socket.pipe(upstream)
    })
    upstream.on('error', () => socket.destroy())
    upstream.on('close', () => socket.destroy())
    socket.on('close', () => upstream.destroy())
  }

  async function handlePair(req, res) {
    if (req.method !== 'POST') { sendJson(res, 405, { ok: false, reason: '仅支持 POST' }); return }
    const now = Date.now()
    state.attempts = state.attempts.filter((at) => now - at < ATTEMPT_WINDOW)
    if (state.attempts.length >= MAX_ATTEMPTS) {
      sendJson(res, 429, { ok: false, reason: '尝试次数过多，请稍后再试' })
      return
    }
    state.attempts.push(now)
    let pin = ''
    try {
      const parsed = JSON.parse(await readBody(req))
      pin = typeof parsed.pin === 'string' ? parsed.pin.trim() : ''
    } catch {
      sendJson(res, 400, { ok: false, reason: '请求格式错误' })
      return
    }
    const expected = Buffer.from(state.pin, 'utf8')
    const given = Buffer.from(pin, 'utf8')
    const matches = given.length === expected.length && timingSafeEqual(given, expected)
    if (!matches) { sendJson(res, 401, { ok: false, reason: '配对码不正确' }); return }
    let cookie = ''
    try {
      cookie = await exchangeToken(ctx.connection.authenticatedUrl(`${originOf()}/`))
    } catch {
      cookie = ''
    }
    if (!cookie) { sendJson(res, 502, { ok: false, reason: '无法向本机 Host 换取会话凭据' }); return }
    const session = createSession(req)
    state.pairs += 1
    state.lastPairAt = Date.now()
    state.pin = makePin()
    res.writeHead(200, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'set-cookie': [cookie, session.cookie],
    })
    res.end(JSON.stringify({ ok: true }))
  }

  function pruneTickets() {
    const now = Date.now()
    for (const [token, entry] of state.tickets) if (entry.expiresAt <= now) state.tickets.delete(token)
  }

  /** 为指定基地址签发一次性配对票据，并把它编成二维码矩阵。 */
  function issueTicket(base) {
    pruneTickets()
    if (!state.bindHost || state.port === 0) return null
    const token = randomBytes(18).toString('base64url')
    const url = `${base}${PAIR_PATH}?t=${token}`
    const qr = encodeQr(url)
    if (qr === null) return null
    const expiresAt = Date.now() + TICKET_TTL
    state.tickets.set(token, { expiresAt })
    return { url, expiresAt, version: qr.version, size: qr.size, modules: qr.modules }
  }

  async function handleTicketPair(req, res, token) {
    const entry = state.tickets.get(token)
    if (entry === undefined || entry.expiresAt <= Date.now()) {
      state.tickets.delete(token)
      sendHtml(res, 410, noticePage('二维码已失效', '这是一次性配对二维码，只在一小段时间内有效。请在电脑上重新打开「局域网访问」，扫描新生成的二维码。'))
      return
    }
    state.tickets.delete(token)
    let cookie = ''
    try {
      cookie = await exchangeToken(ctx.connection.authenticatedUrl(`${originOf()}/`))
    } catch {
      cookie = ''
    }
    if (!cookie) {
      sendHtml(res, 502, noticePage('配对失败', '无法向本机 Host 换取会话凭据，请回到电脑上重试。'))
      return
    }
    const session = createSession(req)
    state.pairs += 1
    state.lastPairAt = Date.now()
    res.writeHead(302, {
      location: '/',
      'set-cookie': [cookie, session.cookie],
      'cache-control': 'no-store',
    })
    res.end()
  }

  function handleRequest(req, res) {
    const url = new URL(req.url || '/', 'http://localhost')
    const pathname = url.pathname
    if (pathname === PAIR_PATH) {
      if (req.method === 'POST') { void handlePair(req, res); return }
      const token = url.searchParams.get('t')
      if (!token) { sendHtml(res, 400, noticePage('缺少配对信息', '请扫描电脑上显示的二维码，或回到 DSH 设置里输入配对码。')); return }
      void handleTicketPair(req, res, token)
      return
    }
    if (pathname === CONTROL || pathname.startsWith(`${CONTROL}/`)) {
      sendJson(res, 404, { ok: false, reason: 'not found' })
      return
    }
    try { proxyHttp(req, res) } catch (error) {
      sendJson(res, 500, { ok: false, reason: String((error && error.message) || error) })
    }
  }

  function snapshot() {
    const running = state.server !== null && state.port > 0
    return {
      ok: true,
      enabled: state.enabled,
      running,
      url: running ? `http://${state.bindHost}:${state.port}/` : '',
      bindHost: state.bindHost,
      publicBaseUrl: state.publicBaseUrl,
      port: state.port,
      pin: state.pin,
      pairs: state.pairs,
      sessions: state.sessions.size,
      maxSessions: state.maxSessions,
      lastPairAt: state.lastPairAt,
      error: state.error,
      addresses: lanAddresses().map((entry) => entry.address),
    }
  }

  function closeServer() {
    const server = state.server
    if (!server) return
    state.server = null
    state.port = 0
    for (const socket of state.sockets) { try { socket.destroy() } catch { /* ignore */ } }
    state.sockets.clear()
    try { server.close() } catch { /* ignore */ }
  }

  function flushWaiters() {
    const waiters = state.waiters
    state.waiters = []
    for (const resolve of waiters) resolve()
  }

  function startServer() {
    if (state.server) return
    const host = pickAddress(state.preferredHost)
    if (!host) { state.error = '未找到局域网 IPv4 地址，请在插件配置里指定 bindHost'; flushWaiters(); return }
    const server = createServer((req, res) => handleRequest(req, res))
    server.on('connection', (socket) => {
      state.sockets.add(socket)
      socket.on('close', () => state.sockets.delete(socket))
    })
    server.on('upgrade', (req, socket, head) => proxyUpgrade(req, socket, head))
    server.on('clientError', (_error, socket) => { try { socket.destroy() } catch { /* ignore */ } })
    server.on('error', (error) => {
      if (error && error.code === 'EADDRINUSE' && state.portRetries < 6) {
        state.portRetries += 1
        state.requestedPort += 1
        closeServer()
        startServer()
        return
      }
      state.error = error && error.code === 'EADDRINUSE'
        ? `端口 ${state.requestedPort} 已被占用，请在插件配置里换一个 port`
        : `监听失败：${String((error && error.message) || error)}`
      closeServer()
      flushWaiters()
    })
    state.server = server
    server.listen(state.requestedPort, host, () => {
      const address = server.address()
      state.bindHost = host
      state.port = typeof address === 'object' && address ? address.port : state.requestedPort
      state.error = ''
      state.portRetries = 0
      flushWaiters()
    })
  }

  function setEnabled(enabled) {
    state.enabled = enabled
    if (enabled) startServer()
    else { closeServer(); flushWaiters() }
  }

  if (state.enabled) startServer()

  ctx.effect(() => () => closeServer())

  const control = (path, handler) => ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path,
    handler: (req, res) => {
      if (!isLoopbackRequest(req)) { sendJson(res, 403, { ok: false, reason: '仅限本机调用' }); return }
      handler(req, res)
    },
  }))

  control(`${CONTROL}/state`, (req, res) => { sendJson(res, 200, snapshot()) })

  control(`${CONTROL}/toggle`, async (req, res) => {
    if (req.method !== 'POST') { sendJson(res, 405, { ok: false }); return }
    const body = await readBody(req)
    let wanted = !state.enabled
    try {
      const parsed = JSON.parse(body)
      if (typeof parsed.enabled === 'boolean') wanted = parsed.enabled
    } catch { /* 无 body 时按翻转处理 */ }
    setEnabled(wanted)
    if (wanted && state.port === 0) {
      await new Promise((resolve) => {
        state.waiters.push(resolve)
        setTimeout(resolve, 1500)
      })
    }
    sendJson(res, 200, snapshot())
  })

  control(`${CONTROL}/pin`, (req, res) => {
    if (req.method !== 'POST') { sendJson(res, 405, { ok: false }); return }
    state.pin = makePin()
    state.attempts = []
    sendJson(res, 200, snapshot())
  })

  control(`${CONTROL}/sessions/reset`, (req, res) => {
    if (req.method !== 'POST') { sendJson(res, 405, { ok: false }); return }
    state.sessions.clear()
    sendJson(res, 200, snapshot())
  })

  control(`${CONTROL}/qr`, (req, res) => {
    if (req.method !== 'POST') { sendJson(res, 405, { ok: false }); return }
    const lanBase = `http://${state.bindHost}:${state.port}`
    const lan = issueTicket(lanBase)
    const external = state.publicBaseUrl && state.publicBaseUrl !== lanBase
      ? issueTicket(state.publicBaseUrl)
      : null
    const primary = external || lan
    if (primary === null) {
      sendJson(res, 409, { ok: false, reason: state.error || '监听器尚未就绪' })
      return
    }
    sendJson(res, 200, {
      ok: true,
      url: primary.url,
      expiresAt: primary.expiresAt,
      version: primary.version,
      size: primary.size,
      modules: primary.modules,
      lan,
      external,
    })
  })
}
