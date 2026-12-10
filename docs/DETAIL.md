# 局域网访问

把当前 Desktop Host 的 Web GUI 暴露到局域网，让手机或平板接管同一个实例。

## 快速开始

1. 点侧栏底部的手机图标（或 **设置 → 局域网访问**），弹出「手机接管这台电脑」面板。
2. 面板里同时显示「内网二维码」和「外网二维码」两张一次性票据：同一 Wi-Fi 用内网码，外网/开原 VPN 时用外网码；手机相机扫码即直接进入 GUI。
3. 二维码 120 秒失效、且只能用一次；过期点「换一张」。
4. 没有相机或扫码失败时，也可以在 **设置 → 局域网访问** 里用随机配对码手动连接。

## 实现方式

- 桌面端 webserver 固定绑定 `127.0.0.1`，本插件另起一个 `node:http` 监听器绑到本机局域网 IPv4，把每个请求的 `Host` / `Origin` 重写为 loopback 后转发，WebSocket 升级同样转发。
- 认证仍由 DSH 自己完成：手机被上游 401 拒绝时得到配对页；配对成功（扫码票据或配对码）后，插件在进程内用 `connection.authenticatedUrl()` 换到 launch token，向上游 `GET /?token=…` 取得签名 cookie 并原样下发。之后手机就是已认证的 owner 浏览器连接，不需要第二套账号体系。
- 配置 `publicBaseUrl` 后，二维码使用该公网 HTTPS 地址；不配置时仍使用本机局域网地址。
- 扫码走 `GET /__pair?t=<一次性票据>`：票据由 `POST /__lan-access/qr` 签发，内存保存、120 秒过期、先消费后交换，重放得到 410。
- 控制接口 `/__lan-access/*` 只接受 loopback 来源，且不经过局域网监听器。
- 二维码由 `lib/qr.js` 在 Host 侧生成（字节模式、纠错 M、版本 1–10），矩阵随 `/qr` 响应下发，Client 用 SVG 绘制。
- 插件为每个外部浏览器签发独立的 `__dsh_lan_session` cookie，默认最多保留 2 个有效会话；超过上限时淘汰最久未使用的会话。

## 校验记录

- `lib/qr.js` 的矩阵与 python-qrcode 逐位一致：4 组文本 × 8 种掩码共 32 个用例，`error_correction=M`、`border=0`、固定 `mask_pattern`，全部 `ALL OK`。
- 用 OpenCV `QRCodeDetector` 解码自绘图像：27 个用例中 25 个通过；失败的两例是 v3 + mask2，python-qrcode 生成的同参数矩阵同样无法被 OpenCV 解出（解码器局限，非编码错误）。
- 线上实测：`POST /__lan-access/qr` 返回的矩阵解码出与 `url` 完全一致的文本；`GET <该 url>` 返回 302 + `set-cookie`，带 cookie 取 `/` 得到完整 GUI（42.6 KB，含 `__DSH_BOOT__`）；同一 url 二次访问返回 410。

## 限制

- 明文 HTTP，没有 TLS；仅在可信局域网内使用。
- 扫码或配对成功即获得与桌面浏览器相同的完全控制权；默认最多 2 个外部会话同时有效。
- Host 重启后 webserver 换端口，上游 cookie 的 host:port 绑定失效，需要重新配对；配对码也每次启动重新生成。
- 只支持一个监听地址（本机一块网卡的 IPv4），不做多网卡或 `0.0.0.0`。
- 端口被占用时自动顺延最多 6 次。
