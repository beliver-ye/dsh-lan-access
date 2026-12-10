# 局域网访问（dsh-lan-access）

给 DSH Desktop / Web GUI 增加一个局域网监听器：手机或平板与电脑配对后，可以直接在浏览器里接管同一个 GUI、同一个会话和正在运行的任务。

> **安全提示**
>
> 配对成功后，手机会获得与桌面浏览器同等的完全控制权限。请只在可信局域网、VPN 或受控 HTTPS 隧道中使用。
> 插件本身不提供 TLS；不要在不可信公网直接暴露监听端口。

## 功能

- 在 loopback 之外额外监听一个局域网 IPv4 地址
- 手机扫码后配对；二维码为一次性票据，120 秒过期
- 没有摄像头时，也可以使用随机配对码手动连接
- 可选配置公网 HTTPS `publicBaseUrl`，同时提供内网码和外网码
- 代理普通 HTTP 和 WebSocket，手机拿到的是同一个已认证 GUI 会话
- 独立的外部会话 cookie，默认最多保留 2 个有效会话
- 二维码矩阵在 Host 侧生成，不依赖外部二维码服务

## 兼容性

开发和验证环境：`@deepseek-ai/dsh` `0.2.2-rc.5`。其他 DSH 版本未验证。

## 安装

### DSH Web 界面

打开「插件」→「添加插件」，填入：

```text
git+https://github.com/beliver-ye/dsh-lan-access.git
```

安装后点击「立即启用」，必要时重启 DSH。

### 命令行

```powershell
dsh plugin --profile web add "git+https://github.com/beliver-ye/dsh-lan-access.git"
```

安装后到「插件」页面确认已启用并重启 DSH。

## 使用

1. 打开「设置 → 局域网访问」，或点击侧栏底部的手机图标。
2. 手机和电脑连接同一 Wi-Fi，扫描「内网二维码」。
3. 没有摄像头时，在手机打开电脑上显示的地址，再输入随机配对码。
4. 二维码 120 秒失效，且只能使用一次；需要时点击「换一组」。
5. 如果配置了公网 HTTPS 隧道，还可以使用「外网二维码」。

## 配置

插件在 `cordis.patch.yml` 中提供以下配置：

| 配置项 | 默认值 | 说明 |
|---|---|---|
| `enabled` | `true` | 是否启动局域网监听器 |
| `port` | `3880` | 监听端口；被占用时自动向后尝试 |
| `bindHost` | `''` | 指定局域网 IPv4；留空时自动选择 |
| `maxSessions` | `2` | 最多保留的外部浏览器会话数 |
| `publicBaseUrl` | `''` | 可选的公网 HTTPS 基地址，例如反向代理或隧道地址 |

`publicBaseUrl` 留空时只生成内网二维码。

## 工作原理

- DSH 自带的 Web 服务固定监听 `127.0.0.1`，本插件另起一个 `node:http` 监听器绑定到局域网 IPv4。
- 转发时把 `Host` / `Origin` 重写为 loopback，并代理 WebSocket upgrade。
- 认证仍由 DSH 完成：手机首次访问被上游 401 拒绝后进入配对页；配对成功时，插件在进程内使用 `connection.authenticatedUrl()` 获取 launch token 和签名 cookie。
- 控制接口 `/__lan-access/*` 只接受 loopback 来源。
- 二维码由 `lib/qr.js` 在 Host 侧生成，前端用 SVG 绘制。

## 已知限制

- 只支持一个监听地址，不做多网卡或 `0.0.0.0` 监听。
- 明文 HTTP，不提供 TLS。
- 配对即授予完整 GUI 控制权。
- Host 重启后端口可能变化，上游 cookie 绑定失效，需要重新配对。
- 配对码每次启动重新生成。
- 公网访问需要自行提供 HTTPS 反向代理、VPN 或隧道。

## 分享说明

本包是 DSH 组合包（bundle），不能作为独立程序运行。分享时请让对方安装到自己的 DSH profile 中。

生成可分发的 npm tarball：

```powershell
npm pack
```
