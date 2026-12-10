window.__ModuleLoader__.load({
	id: 'dsh-lan-access',
	factory: (require) => {
		const React = require('react')
		const h = React.createElement

		const ENDPOINT = '/__lan-access'

		const T = {
			label: 'var(--dsw-alias-label-primary, #16181d)',
			muted: 'var(--dsw-alias-label-secondary, rgba(22,24,29,.62))',
			border: 'var(--dsw-alias-border-l1, rgba(22,24,29,.12))',
			borderStrong: 'var(--dsw-alias-border-l2, rgba(22,24,29,.2))',
			layer: 'var(--dsw-alias-bg-layer-2, rgba(22,24,29,.04))',
			brand: 'var(--dsw-alias-brand-primary, #2f6fe0)',
			ok: 'var(--dsw-alias-state-success-primary, #1a9b5c)',
			warn: 'var(--dsw-alias-state-warn-primary, #c98a00)',
			bad: 'var(--dsw-alias-state-error-primary, #c8372d)',
			idle: 'var(--dsw-alias-state-idle-primary, rgba(22,24,29,.4))',
		}

		async function call(path, options) {
			const res = await fetch(ENDPOINT + path, Object.assign({ cache: 'no-store' }, options || {}))
			const data = await res.json().catch(() => ({}))
			if (!res.ok || !data.ok) throw new Error(data.reason || '请求失败（HTTP ' + res.status + '）')
			return data
		}

		function Button(props) {
			return h('button', {
				type: 'button',
				onClick: props.onClick,
				disabled: props.disabled,
				style: {
					appearance: 'none',
					border: '1px solid ' + (props.primary ? 'transparent' : T.borderStrong),
					background: props.primary ? T.brand : 'transparent',
					color: props.primary ? '#fff' : T.label,
					borderRadius: 8,
					padding: '8px 14px',
					font: 'inherit',
					fontSize: 13,
					fontWeight: 500,
					cursor: props.disabled ? 'default' : 'pointer',
					opacity: props.disabled ? 0.55 : 1,
				},
			}, props.children)
		}

		function Section() {
			const [state, setState] = React.useState(null)
			const [error, setError] = React.useState('')
			const [busy, setBusy] = React.useState(false)
			const [copied, setCopied] = React.useState(false)

			const refresh = React.useCallback(async () => {
				try {
					const data = await call('/state')
					setState(data)
					setError('')
				} catch (failure) {
					setError(String((failure && failure.message) || failure))
				}
			}, [])

			React.useEffect(() => {
				void refresh()
				const timer = window.setInterval(() => void refresh(), 4000)
				return () => window.clearInterval(timer)
			}, [refresh])

			const run = React.useCallback(async (path, body) => {
				setBusy(true)
				try {
					const data = await call(path, {
						method: 'POST',
						headers: { 'content-type': 'application/json' },
						body: JSON.stringify(body || {}),
					})
					setState(data)
					setError('')
				} catch (failure) {
					setError(String((failure && failure.message) || failure))
				}
				setBusy(false)
			}, [])

			const copy = React.useCallback(async () => {
				if (!state || !state.url) return
				try {
					await navigator.clipboard.writeText(state.url)
					setCopied(true)
					window.setTimeout(() => setCopied(false), 1600)
				} catch { /* 剪贴板被拒时不影响其余功能 */ }
			}, [state])

			const status = (() => {
				if (!state) return { color: T.idle, text: '读取状态中…' }
				if (state.error) return { color: T.bad, text: state.error }
				if (!state.running) return { color: T.warn, text: '已关闭' }
				return { color: T.ok, text: '运行中' }
			})()

			const rowStyle = { display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }
			const sectionStyle = {
				color: T.label,
				fontSize: 13.5,
				lineHeight: 1.6,
				display: 'flex',
				flexDirection: 'column',
				gap: 14,
				maxWidth: 620,
			}

			return h('div', { style: sectionStyle },
				h('div', null,
					h('div', { style: { fontSize: 16, fontWeight: 600, letterSpacing: '.01em' } }, '局域网访问'),
					h('div', { style: { color: T.muted, marginTop: 4 } },
						'让手机或平板通过同一局域网打开这个 GUI，实时接管当前会话。桌面窗口保持原样，两边看到的是同一个 Host。'),
				),

				h('div', { style: rowStyle },
					h('span', {
						style: {
							width: 8, height: 8, borderRadius: 999, background: status.color,
							boxShadow: '0 0 0 3px color-mix(in srgb, ' + status.color + ' 22%, transparent)',
						},
					}),
					h('span', { style: { fontWeight: 500 } }, status.text),
					state && state.running
						? h('button', {
							type: 'button',
							onClick: copy,
							style: {
								appearance: 'none', border: 0, background: 'transparent', padding: 0,
								color: T.brand, font: 'inherit', fontSize: 12.5, cursor: 'pointer',
							},
						}, copied ? '已复制' : '复制地址')
						: null,
				),

				state && state.running
					? h('div', {
						style: {
							border: '1px solid ' + T.border,
							background: T.layer,
							borderRadius: 10,
							padding: '10px 12px',
							fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
							fontSize: 13,
							wordBreak: 'break-all',
						},
					}, state.url)
					: null,

				h('div', {
					style: {
						border: '1px solid ' + T.border,
						borderRadius: 12,
						padding: '14px 16px',
						display: 'flex',
						alignItems: 'center',
						justifyContent: 'space-between',
						gap: 12,
						flexWrap: 'wrap',
					},
				},
					h('div', null,
						h('div', { style: { color: T.muted, fontSize: 12.5 } }, '手机首次连接时输入的随机配对码'),
						h('div', {
							style: {
								fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
								fontSize: 18,
								fontWeight: 600,
								letterSpacing: '.08em',
								wordBreak: 'break-all',
								marginTop: 2,
							},
						}, state ? state.pin : '······'),
					),
					h(Button, { onClick: () => void run('/pin'), disabled: busy || !state }, '换一个'),
				),

				h('div', { style: rowStyle },
					h(Button, {
						primary: !state || !state.running,
						disabled: busy || !state,
						onClick: () => void run('/toggle', { enabled: !(state && state.running) }),
					}, state && state.running ? '关闭局域网访问' : '开启局域网访问'),
					h(Button, {
						onClick: () => void run('/sessions/reset'),
						disabled: busy || !state || !state.sessions,
					}, '清除所有会话'),
					state
						? h('span', { style: { color: T.muted, fontSize: 12.5 } },
							'有效会话 ' + (state.sessions || 0) + '/' + (state.maxSessions || 2)
							+ (state.pairs > 0 ? '，累计配对 ' + state.pairs + ' 次' : ''))
						: null,
				),

				error
					? h('div', { style: { color: T.bad } }, error)
					: null,

				h('div', { style: { color: T.muted, fontSize: 12 } },
					'明文 HTTP：局域网内直接使用；公网请在可信 HTTPS 隧道或 VPN 后访问。'
					+ '配对成功后手机会拿到与桌面浏览器同等权限的会话 cookie；Host 重启后端口变化，需要重新配对。'),
			)
		}

		/* ── 启动界面：侧栏按钮 + 全屏二维码弹层 ─────────────────────── */

		const store = { open: false, listeners: new Set() }

		function setOpen(open) {
			store.open = open
			store.listeners.forEach((listener) => listener())
		}

		function useOpen() {
			const [, bump] = React.useState(0)
			React.useEffect(() => {
				const listener = () => bump((value) => value + 1)
				store.listeners.add(listener)
				return () => store.listeners.delete(listener)
			}, [])
			return store.open
		}

		function QrImage({ size, modules }) {
			const rects = []
			for (let row = 0; row < size; row += 1) {
				let column = 0
				while (column < size) {
					if (!modules[row][column]) { column += 1; continue }
					let end = column
					while (end < size && modules[row][end]) end += 1
					rects.push(h('rect', { key: row + ':' + column, x: column, y: row, width: end - column, height: 1 }))
					column = end
				}
			}
			const quiet = 3
			const total = size + quiet * 2
			return h('svg', {
				viewBox: `${-quiet} ${-quiet} ${total} ${total}`,
				role: 'img',
				'aria-label': '配对二维码',
				shapeRendering: 'crispEdges',
				style: { display: 'block', width: '100%', height: 'auto', borderRadius: 10, background: '#fff' },
			},
				h('rect', { x: -quiet, y: -quiet, width: total, height: total, fill: '#fff' }),
				h('g', { fill: '#101215' }, rects),
			)
		}

		function PhoneIcon({ size }) {
			return h('svg', {
				viewBox: '0 0 16 16', width: size, height: size,
				fill: 'none', stroke: 'currentColor', strokeWidth: 1.4,
				strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true,
			},
				h('rect', { key: 'a', x: 4.4, y: 1.8, width: 7.2, height: 12.4, rx: 1.8 }),
				h('path', { key: 'b', d: 'M7 12.4h2' }),
				h('path', { key: 'c', d: 'M1.4 6.4a9 9 0 0 1 0-2.6' , opacity: 0.75 }),
				h('path', { key: 'd', d: 'M14.6 6.4a9 9 0 0 0 0-2.6', opacity: 0.75 }),
			)
		}

		function FooterAction(props) {
			const wide = props.wide === true
			return h('button', {
				type: 'button',
				title: '局域网访问 · 手机扫码',
				'aria-label': '局域网访问',
				onClick: () => setOpen(true),
				style: {
					appearance: 'none',
					display: 'flex',
					alignItems: 'center',
					justifyContent: wide ? 'flex-start' : 'center',
					gap: 8,
					width: wide ? '100%' : 32,
					height: 32,
					padding: wide ? '0 10px' : 0,
					border: 0,
					borderRadius: 8,
					background: 'transparent',
					color: 'inherit',
					font: 'inherit',
					fontSize: 13,
					cursor: 'pointer',
				},
			},
				h(PhoneIcon, { key: 'i', size: wide ? 15 : 16 }),
				wide ? h('span', { key: 't' }, '局域网访问') : null,
			)
		}

		function QrPanel() {
			const open = useOpen()
			const [data, setData] = React.useState(null)
			const [error, setError] = React.useState('')
			const [now, setNow] = React.useState(Date.now())
			const [loading, setLoading] = React.useState(false)

			const issue = React.useCallback(async () => {
				setLoading(true)
				try {
					const next = await call('/qr', { method: 'POST' })
					setData(next)
					setError('')
					setNow(Date.now())
				} catch (failure) {
					setData(null)
					setError(String((failure && failure.message) || failure))
				}
				setLoading(false)
			}, [])

			React.useEffect(() => {
				if (!open) return undefined
				void issue()
				const ticker = window.setInterval(() => setNow(Date.now()), 1000)
				const onKey = (event) => { if (event.key === 'Escape') setOpen(false) }
				window.addEventListener('keydown', onKey)
				return () => {
					window.clearInterval(ticker)
					window.removeEventListener('keydown', onKey)
				}
			}, [open, issue])

			if (!open) return null

			const remaining = data ? Math.max(0, Math.ceil((data.expiresAt - now) / 1000)) : 0
			const expired = data !== null && remaining <= 0
			const cards = []
			if (data) {
				const lanTicket = data.lan || data
				if (lanTicket) cards.push({
					key: 'lan',
					label: '内网二维码',
					hint: '手机和电脑在同一 Wi-Fi 时使用',
					ticket: lanTicket,
				})
				if (data.external) cards.push({
					key: 'external',
					label: '外网二维码',
					hint: '手机可保持原 VPN，通过 Funnel 访问',
					ticket: data.external,
				})
			}

			const renderCard = (item) => h('div', {
				key: item.key,
				style: {
					border: '1px solid ' + T.border,
					borderRadius: 12,
					padding: 12,
					background: T.layer,
					minWidth: 0,
				},
			},
				h('div', { style: { fontSize: 13, fontWeight: 600 } }, item.label),
				h('div', { style: { color: T.muted, fontSize: 11.5, marginTop: 2, minHeight: 32 } }, item.hint),
				h('div', {
					style: {
						width: '100%', maxWidth: 220, margin: '8px auto 0',
						opacity: expired ? 0.25 : 1, transition: 'opacity .2s',
					},
				}, h(QrImage, { size: item.ticket.size, modules: item.ticket.modules })),
				h('div', {
					style: {
						marginTop: 8, padding: '6px 8px', borderRadius: 6, background: 'rgba(0,0,0,.04)',
						fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
						fontSize: 10.5, color: T.muted, wordBreak: 'break-all',
					},
				}, item.ticket.url),
			)

			return h('div', {
				style: {
					position: 'fixed',
					inset: 0,
					zIndex: 60,
					display: 'flex',
					alignItems: 'center',
					justifyContent: 'center',
					padding: 20,
					background: 'rgba(12,16,22,.42)',
					backdropFilter: 'blur(2px)',
					pointerEvents: 'auto',
				},
				onClick: () => setOpen(false),
			},
				h('div', {
					style: {
						width: 520,
						maxWidth: '100%',
						maxHeight: '100%',
						overflow: 'auto',
						background: 'var(--dsw-alias-bg-overlay, #fff)',
						color: T.label,
						border: '1px solid ' + T.border,
						borderRadius: 18,
						padding: 22,
						boxShadow: '0 24px 60px rgba(8,12,20,.28)',
					},
					onClick: (event) => event.stopPropagation(),
				},
					h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 } },
						h('div', null,
							h('div', { style: { fontSize: 16, fontWeight: 600 } }, '手机接管这台电脑'),
							h('div', { style: { color: T.muted, fontSize: 12.5, marginTop: 2 } }, '内网和外网各一张二维码，按当前网络选择'),
						),
						h('button', {
							type: 'button',
							'aria-label': '关闭',
							onClick: () => setOpen(false),
							style: {
								appearance: 'none', border: 0, background: 'transparent', color: T.muted,
								fontSize: 18, lineHeight: 1, cursor: 'pointer', padding: 4,
							},
						}, '×'),
					),

					h('div', {
						style: {
							marginTop: 16,
							position: 'relative',
							display: 'grid',
							gridTemplateColumns: cards.length > 1 ? 'repeat(auto-fit,minmax(170px,1fr))' : '1fr',
							gap: 12,
						},
					},
						cards.map(renderCard),
						loading
							? h('div', {
								style: {
									position: cards.length ? 'absolute' : 'static', inset: 0,
									display: 'flex', alignItems: 'center', justifyContent: 'center',
									background: cards.length ? 'rgba(255,255,255,.65)' : 'transparent',
									color: T.muted, fontSize: 13,
								},
							}, '生成二维码…')
							: null,
						error
							? h('div', { style: { padding: '36px 8px', textAlign: 'center', color: T.bad, fontSize: 13 } }, error)
							: null,
					),

					h('div', { style: { marginTop: 12, textAlign: 'center', fontSize: 12.5, color: expired ? T.bad : T.muted } },
						expired ? '二维码已过期，请刷新' : (data ? `${remaining} 秒后失效 · 两张各自一次性有效` : '')),

					h('div', { style: { display: 'flex', gap: 8, marginTop: 14 } },
						h(Button, { primary: true, onClick: () => void issue(), disabled: loading }, expired ? '换一组' : '刷新二维码'),
						h(Button, { onClick: () => setOpen(false) }, '关闭'),
					),

					h('div', { style: { marginTop: 14, color: T.muted, fontSize: 12, lineHeight: 1.6 } },
						'内网码只在同一 Wi-Fi 下可用；配置公网 HTTPS 隧道后会额外显示外网码；未配置时只显示内网码。'
						+ '两张二维码均为一次性票据，扫码后即作废。'),
				),
			)
		}

		function apply(ctx) {
			ctx.slots.inject('settings.section', () => ctx.slots.register({
				name: 'settings.section',
				id: 'lan-access',
				order: 18,
				label: '局域网访问',
			}, Section))
			ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
				name: 'sidebar.footer.action',
				id: 'lan-access',
				order: 26,
				label: '局域网访问',
			}, FooterAction))
			ctx.slots.inject('shell.overlay', () => ctx.slots.register({
				name: 'shell.overlay',
				id: 'lan-access-qr',
				order: 40,
			}, QrPanel))
		}

		return { inject: ['slots'], apply }
	},
})

