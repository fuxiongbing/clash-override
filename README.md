# clash-override

个人多端代理覆写脚本与分流配置集合（Clash Verge / Clash IOS / Shadowrocket）。

## 目录结构

```text
clash-override/
├── .gitignore
├── README.md
├── clash-verge/
│   ├── mixed.js        # PC 端：多区混选（港台日新韩 / 非港 AI）
│   └── hk-us.js        # PC 端：纯港 / 纯美 AI
├── clash-ios/
│   ├── mixed.js        # iOS 端：多区混选低功耗版
│   └── hk-us.js        # iOS 端：纯港 / 纯美低功耗版
└── shadowrocket/
    └── hk-us.conf      # 小火箭配置
```

## 文件说明

| 文件 | 客户端 | 适用订阅 | 路由策略 |
| --- | --- | --- | --- |
| `clash-verge/mixed.js` | Clash Verge (Windows) | 多区机场 | `🚀 极速优选`（港台日新韩） / `🤖 模型优选`（台日新韩美，不含港） / `🔰 节点选择` / `🛑 广告拦截` |
| `clash-verge/hk-us.js` | Clash Verge (Windows) | 港美机场 | `🚀 极速优选`（纯香港） / `🤖 模型优选`（纯美国 AI） / `🔰 节点选择` / `🛑 广告拦截` |
| `clash-ios/mixed.js` | Clash IOS | 多区机场 | 低功耗精简 4 分组（港台日新韩 / 非港 AI / 去广告），防 50MB OOM |
| `clash-ios/hk-us.js` | Clash IOS | 港美机场 | 低功耗精简 4 分组（纯香港 / 纯美国 AI / 去广告），防 50MB OOM |
| `shadowrocket/hk-us.conf` | Shadowrocket (iOS) | 港美机场 | 极简双轨低功耗分流配置（含轻量秋风去广告） |

## 核心设计

- **双轨智能分流**：日常与 YouTube 走 `🔰 节点选择`（默认 `🚀 极速优选`），AI 词库 / AI 桌面端进程 / 其余 Google 全家桶锁定 `🤖 模型优选`（严格排除香港防 403，加大防抖容差防频繁换 IP）。
- **纯净分流 DNS**：机场节点域名与国内/系统直连域名走阿里与腾讯 IP-DoH（防启动死锁、保国内最优 CDN），其余经代理走 `1.1.1.1` / `8.8.8.8` DoH（防 DNS 污染）。
- **多端差异化调优**：
  - **PC（非 TUN 系统代理）**：`redir-host` 模式、进程级 AI 防串区与下载器直连、仅保留低误杀的秋风去广告（`awa-ads`，避免误伤 AI 灰度开关）、`GEOSITE,geolocation-!cn` 免 DoH 预解析提速。
  - **iOS（TUN 后台省电）**：`fake-ip` 模式、`memconservative` 词库加载、关闭 IPv6 与进程匹配、HTTP 204 免 TLS `lazy` 测速、仅保留轻量秋风去广告（`awa-ads`，约 26KB）、系统与 Apple 推送/CDN 直连防断网。
- **节点自动净化**：自动剔除流量/到期提示节点、`>2` 倍率节点与无 TLS 明文 `vmess` 节点。

## 测速参数对照

| 客户端 | 测速协议 | 总超时 | 极速优选（间隔 / 容差） | 模型优选（间隔 / 容差） |
| --- | --- | --- | --- | --- |
| Clash Verge (PC) | HTTPS 204 | `1600ms` | `300s`（5 分钟） / `60ms` | `300s`（5 分钟） / `150ms` |
| Clash IOS | HTTP 204（免 TLS） | `1600ms` | `600s`（10 分钟） / `60ms` | `1200s`（20 分钟） / `150ms` |
| Shadowrocket (iOS) | HTTP 204（免 TLS） | `2s` | `600s`（10 分钟） / `60ms` | `1200s`（20 分钟） / `150ms` |

> 说明：
> - `timeout` 计算的是**冷建连 + 加密握手 + 204 响应的总耗时**（非面板显示的 Ping 延迟），设为 `1600ms` 兼顾美区节点晚高峰握手容错，且不影响 `url-test` 优先选出最低延迟节点。
> - Shadowrocket 的 `timeout` 参数仅支持整数秒，因此取最接近的 `2s`。

## 使用方式

- **Clash Verge**：在对应订阅的「扩展脚本」中导入 `clash-verge/mixed.js` 或 `clash-verge/hk-us.js` 并重新应用配置（开启系统代理，关闭 TUN 与「Clash 设置 → IPv6」；如需让 CLI/后台进程走代理，再按需配置 `HTTP_PROXY` / `HTTPS_PROXY` = `http://127.0.0.1:7897` 及 `NO_PROXY`）。
- **Clash IOS**：在对应订阅的覆写脚本中导入 `clash-ios/mixed.js` 或 `clash-ios/hk-us.js`。
- **Shadowrocket (iOS)**：导入 `shadowrocket/hk-us.conf` 作为配置文件。
