// ==============================================================================
// Clash Verge 订阅扩展脚本 - 多区混选 极简双轨智能分流版
//
// 运行前提（非 TUN 纯系统代理 + Windows 用户环境变量协同）：
// - HTTP_PROXY  = http://127.0.0.1:7897
// - HTTPS_PROXY = http://127.0.0.1:7897
// - NO_PROXY    = localhost,127.0.0.1,::1,192.168.*,10.*,*.local
// 让 Antigravity、Emby、MoviePilot 等主动读取代理，qBittorrent 等 P2P 走物理网卡直连。
//
// 核心覆写结构（与 main() 中 1~5 节一一对应）：
// 1. 节点过滤：剔除垃圾节点、高倍率（>2）与无 TLS 明文 vmess，按地区拆分节点池
// 2. 策略组：🚀 极速优选（港台日新韩） / 🤖 模型优选（非港 AI 专用） / 🔰 节点选择 / 🛑 广告拦截
// 3. 去广告规则集：秋风去广告规则（awa-ads，经代理每日自动更新）
// 4. 四层分流规则：绝对直连 → AI 词库/去广/国内直连/AI 进程 → YouTube/Google → 海外词库/GEOIP,CN/MATCH
// 5. 纯净分流 DNS：redir-host；国内与机场节点走阿里/腾讯 DoH，其余经代理走 1.1.1.1 / 8.8.8.8 DoH
// ==============================================================================

// ==================== 一、基础配置 ====================

// 自动测速参数（日常追速度，AI 重稳定防频繁跨区换 IP 触发风控）
const TEST_URL = "https://www.gstatic.com/generate_204"; // 测速地址（HTTPS 204，零流量开销）
const TEST_TIMEOUT = 1600;                               // 单次测速总超时（ms，含建连与握手），超时判不可用
const FAST_INTERVAL = 300;                               // 极速优选重测间隔（秒，5 分钟）
const FAST_TOLERANCE = 60;                               // 极速优选防抖容差（ms），新节点需快于当前此值才切换
const AI_INTERVAL = 300;                                 // 模型优选重测间隔（秒，5 分钟）
const AI_TOLERANCE = 150;                                // 模型优选防抖容差（ms），大容差防频繁跨区换 IP

// 策略组名（全中文四字对齐）
const HK_GROUP = "🚀 极速优选";
const US_GROUP = "🤖 模型优选";
const MAIN_GROUP = "🔰 节点选择";
const AD_GROUP = "🛑 广告拦截";

// 地区匹配正则
const HK_RE = /(香港|🇭🇰|hong\s*kong|(?:^|[^a-z])hk(?:[^a-z]|$))/i;
const TW_RE = /(台湾|臺灣|台北|新北|彰化|🇹🇼|taiwan|(?:^|[^a-z])tw(?:[^a-z]|$))/i;
const JP_RE = /(日本|东京|大阪|埼玉|🇯🇵|japan|(?:^|[^a-z])jp(?:[^a-z]|$))/i;
const SG_RE = /(新加坡|狮城|坡县|🇸🇬|singapore|(?:^|[^a-z])sg(?:[^a-z]|$))/i;
const KR_RE = /(韩国|韓國|首尔|春川|🇰🇷|korea|(?:^|[^a-z])kr(?:[^a-z]|$))/i;
const US_RE = /(美国|美國|洛杉矶|圣何塞|硅谷|西雅图|芝加哥|纽约|达拉斯|凤凰城|🇺🇸|united\s*states|america|(?:^|[^a-z])usa?(?:[^a-z]|$))/i;

// 过滤机场通知/流量信息等非代理节点
const GARBAGE_RE = /(不限|无限|不保证|unlimited|免费|试用|官网|网址|域名|剩余|流量|到期|过期|重置|群组|通知|公告|维护|邀请|套餐|返利|校园|节点状态)/i;

// ==================== 二、工具函数 ====================

// 低倍率校验（≤2 倍率，兼容 倍 / 倍率 / x / ×；未标注默认按 1 倍放行）
function isLowRate(name) {
  const m = name.match(/(\d+(?:\.\d+)?)\s*(?:倍率?|×|x)(?:[^a-z0-9]|$)/i);
  return !m || parseFloat(m[1]) <= 2;
}

// 构建 url-test 自动选优策略组
function createUrlTest(name, proxies, interval, tolerance) {
  return {
    name,
    type: "url-test",                              // 自动测速选优
    url: TEST_URL,                                 // Google 204（零流量开销）
    interval,                                      // 静默重测间隔（秒）
    tolerance,                                     // 防抖容差（ms）
    timeout: TEST_TIMEOUT,                         // 单次测速超时（ms）
    lazy: true,                                    // 无流量时不发起测速
    proxies: proxies.length ? proxies : ["DIRECT"] // 无匹配节点时退回直连
  };
}

// ==================== 三、核心覆写 ====================

function main(config, profileName) {
  if (!config || !Array.isArray(config.proxies) || config.proxies.length === 0) {
    return config;
  }

  // ---------- 1. 节点过滤 ----------
  // 剔除信息垃圾节点、高倍率（>2）节点与无 TLS 明文 vmess 节点
  config.proxies = config.proxies.filter(
    p => p && p.name && !GARBAGE_RE.test(p.name) && isLowRate(p.name) && !(p.type === "vmess" && !p.tls)
  );
  const allNames = config.proxies.map(p => p.name);

  // · 极速优选节点池：港 / 台 / 日 / 新 / 韩
  const hkNodes = allNames.filter(
    n => HK_RE.test(n) || TW_RE.test(n) || JP_RE.test(n) || SG_RE.test(n) || KR_RE.test(n)
  );

  // · 模型优选节点池：台 / 日 / 新 / 韩 / 美（严格排除香港）
  const usNodes = allNames.filter(
    n => !HK_RE.test(n) && (TW_RE.test(n) || JP_RE.test(n) || SG_RE.test(n) || KR_RE.test(n) || US_RE.test(n))
  );

  // ---------- 2. 策略组 ----------
  config["proxy-groups"] = [
    createUrlTest(HK_GROUP, hkNodes, FAST_INTERVAL, FAST_TOLERANCE),
    createUrlTest(US_GROUP, usNodes, AI_INTERVAL, AI_TOLERANCE),
    {
      name: MAIN_GROUP,
      type: "select",
      proxies: [HK_GROUP, US_GROUP, ...allNames]   // 保留单节点应急手选；不放 DIRECT 防破坏 DoH 与规则集代理出口
    },
    {
      name: AD_GROUP,
      type: "select",
      proxies: ["REJECT", "DIRECT"]
    }
  ];

  // ---------- 3. 去广告规则集 ----------
  // 秋风去广告规则（误杀率低，经代理自动更新防国内拉取超时）
  config["rule-providers"] = {
    "awa-ads": {
      type: "http",
      behavior: "domain",
      format: "yaml",
      url: "https://fastly.jsdelivr.net/gh/TG-Twilight/AWAvenue-Ads-Rule@main/Filters/AWAvenue-Ads-Rule-Clash.yaml",
      path: "./ruleset/AWAvenue-Ads-Rule-Clash.yaml",
      proxy: MAIN_GROUP,
      interval: 86400
    }
  };

  // ---------- 4. 四层分流规则 ----------
  config.rules = [
    // [第 1 层] 绝对直连：局域网 / 下载器与网盘进程 / PT 站（防封号与防偷跑）
    // · 局域网域名与私有 IP
    "GEOSITE,private,DIRECT",
    "GEOIP,private,DIRECT,no-resolve",

    // · 下载器与网盘挂载进程
    "PROCESS-NAME,qbittorrent.exe,DIRECT",       // qBittorrent 下载器
    "PROCESS-NAME,CloudDrive.exe,DIRECT",        // CloudDrive 挂载主程序
    "PROCESS-NAME,CloudDriveService.exe,DIRECT", // CloudDrive 后台服务

    // · PT 站点（严禁挂代理，防封号）
    "DOMAIN-SUFFIX,m-team.cc,DIRECT",            // 馒头 (M-Team)
    "DOMAIN-SUFFIX,hdsky.me,DIRECT",             // 天空 (HDSky)
    "DOMAIN-SUFFIX,audiences.me,DIRECT",         // 观众 (Audiences)
    "DOMAIN-SUFFIX,cinefiles.info,DIRECT",       // 观众备用 Tracker

    // [第 2 层] 模型与去广：海外 AI 词库 → 广告拦截 → 国内直连 → AI 进程防串区
    // · 海外主流 AI 词库（OpenAI / Claude / Gemini / Grok / Perplexity / Cursor / Copilot 等）
    `GEOSITE,category-ai-!cn,${US_GROUP}`,

    // · 广告拦截（置于国内直连前生效，置于第 1 层与 AI 词库后防误杀）
    `RULE-SET,awa-ads,${AD_GROUP}`,              // 秋风去广告规则
    `GEOSITE,category-ads-all,${AD_GROUP}`,      // 本地综合广告词库

    // · 国内域名直连（置于 AI 进程前，确保 IDE 拉取国内镜像源不绕路）
    "GEOSITE,cn,DIRECT",                         // 中国大陆主流域名
    "GEOSITE,apple-cn,DIRECT",                   // 苹果中国区服务
    "GEOSITE,microsoft@cn,DIRECT",               // 微软中国区服务

    // · AI 核心进程（锁定伴生鉴权/验证码走同一出口 IP，杜绝串区）
    `PROCESS-NAME,Antigravity.exe,${US_GROUP}`,                   // Antigravity 桌面端
    `PROCESS-NAME,language_server.exe,${US_GROUP}`,               // Antigravity 推理服务
    `PROCESS-NAME,agy_acp_server.exe,${US_GROUP}`,                // Android Studio Antigravity 服务
    `PROCESS-NAME,localharness_external.exe,${US_GROUP}`,         // Android Studio Antigravity 配套进程
    `PROCESS-NAME,copilot-runtime.exe,${US_GROUP}`,               // VS Code GitHub Copilot 推理进程
    `PROCESS-NAME,ChatGPT.exe,${US_GROUP}`,                       // ChatGPT 桌面端
    `PROCESS-NAME,Claude.exe,${US_GROUP}`,                        // Claude 桌面端
    `PROCESS-NAME,codex.exe,${US_GROUP}`,                         // OpenAI Codex 主进程
    `PROCESS-NAME,codex-code-mode-host.exe,${US_GROUP}`,          // Codex 代码模型宿主
    `PROCESS-NAME,codex-computer-use-swift.exe,${US_GROUP}`,      // Codex 计算机控制环境
    `PROCESS-NAME,codex-windows-sandbox-service.exe,${US_GROUP}`, // Codex Windows 沙箱服务

    // [第 3 层] 影音与谷歌：YouTube 置顶于 google 前，避免被截胡进模型优选
    `GEOSITE,youtube,${MAIN_GROUP}`,             // YouTube 走「🔰 节点选择」（默认极速优选）
    `GEOSITE,google,${US_GROUP}`,                // 其余 Google 全家桶走「🤖 模型优选」

    // [第 4 层] 兜底分流：主流海外直走远程解析 → 国内冷门 IP 直连 → 其余海外兜底
    `GEOSITE,geolocation-!cn,${MAIN_GROUP}`,     // 常见海外站点免本地 DoH 查询直接代理
    "GEOIP,CN,DIRECT",                           // 经纯净 DoH 判定为国内 IP 的冷门小站直连
    `MATCH,${MAIN_GROUP}`                        // 其余海外流量走「🔰 节点选择」
  ];

  // ---------- 5. 纯净分流 DNS ----------
  // 国内/私有/机场域名直连阿里与腾讯 DoH（保最优 CDN 防死锁），其余经代理走海外 DoH（100% 防污染）
  const cnDoh = [
    "https://223.5.5.5/dns-query",               // 阿里 IP-DoH
    "https://1.12.12.12/dns-query"               // 腾讯 DNSPod IP-DoH
  ];
  config.dns = {
    enable: true,
    ipv6: false,
    "enhanced-mode": "redir-host",               // 非 TUN 模式使用 redir-host，不产生 Fake-IP 干扰
    "use-hosts": true,
    "use-system-hosts": true,                    // 保留 Windows 本地 hosts
    "default-nameserver": ["223.5.5.5", "119.29.29.29"],
    "proxy-server-nameserver": cnDoh,            // 机场节点域名直连解析，防止启动死锁
    "nameserver-policy": {
      "geosite:private,cn,apple-cn,microsoft@cn": cnDoh
    },
    nameserver: [
      `https://1.1.1.1/dns-query#${MAIN_GROUP}`, // Cloudflare DoH（经代理防污染）
      `https://8.8.8.8/dns-query#${MAIN_GROUP}`  // Google DoH 备用
    ]
  };

  return config;
}
