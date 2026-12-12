// ==============================================================================
// Clash IOS 订阅覆写脚本 - 多区混选 极简双轨低功耗版
//
// 低功耗与防 OOM 基础（iOS TUN 模式 · 24h 后台省电 + 防 50MB 内存上限）：
// - memconservative 词库加载、关闭 IPv6 双栈探测、关闭无用的进程匹配
// - HTTP 204 免 TLS 测速、无流量 lazy 休眠、仅保留轻量秋风去广告规则（~26KB）
//
// 核心覆写结构（与 main() 中 1~5 节一一对应）：
// 1. 节点过滤：剔除垃圾节点、高倍率（>2）与无 TLS 明文 vmess，按地区拆分节点池
// 2. 策略组：🚀 极速优选（港台日新韩） / 🤖 模型优选（非港 AI 专用） / 🔰 节点选择 / 🛑 广告拦截
// 3. 去广告规则集：秋风去广告规则（awa-ads，低误杀低内存，经代理每日自动更新）
// 4. 四层分流规则：绝对直连 → AI 词库/去广 → YouTube/Google → 国内直连/GEOIP,CN/MATCH
// 5. 纯净分流 DNS：fake-ip；国内/机场/系统检测/Apple 直连走阿里/腾讯 DoH，其余经代理走 1.1.1.1 / 8.8.8.8 DoH
// ==============================================================================

// ==================== 一、基础配置 ====================

// 低功耗自动测速参数（长间隔省电，AI 大防抖防频繁跨区换 IP）
const TEST_URL = "http://www.gstatic.com/generate_204"; // 低功耗测速地址（纯 HTTP 204，免 TLS 握手）
const TEST_TIMEOUT = 1600;                              // 单次测速总超时（ms，含建连与握手），超时判不可用
const FAST_INTERVAL = 600;                              // 极速优选重测间隔（秒，10 分钟）
const FAST_TOLERANCE = 60;                              // 极速优选防抖容差（ms），新节点需快于当前此值才切换
const AI_INTERVAL = 1200;                               // 模型优选重测间隔（秒，20 分钟）
const AI_TOLERANCE = 150;                               // 模型优选防抖容差（ms），大容差防频繁跨区换 IP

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

// 过滤机场通知/流量信息与低质/校园网节点
const GARBAGE_RE = /(不限|无限|不保证|unlimited|免费|试用|官网|网址|域名|剩余|流量|到期|过期|重置|群组|通知|公告|维护|邀请|套餐|返利|校园|节点状态)/i;

// ==================== 二、工具函数 ====================

// 低倍率校验（≤2 倍率，兼容 倍 / 倍率 / x / ×；未标注默认按 1 倍放行）
function isLowRate(name) {
  const m = name.match(/(\d+(?:\.\d+)?)\s*(?:倍率?|×|x(?=[^a-z0-9]|$))/i);
  return !m || parseFloat(m[1]) <= 2;
}

// 构建低功耗 url-test 自动选优策略组
function createUrlTest(name, proxies, interval, tolerance) {
  return {
    name,
    type: "url-test",                              // 自动测速选优
    url: TEST_URL,                                 // 纯 HTTP 204 低功耗测速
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

  // iOS 低内存与省电基础项（防 50MB OOM、防 IPv6 双栈探测、关闭无用的进程匹配）
  config["geodata-loader"] = "memconservative";
  config["find-process-mode"] = "off";
  config.ipv6 = false;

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
  // 覆写清空机场冗余规则集，仅保留轻量秋风去广告规则（~26KB，低误杀低内存）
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
    // [第 1 层] 绝对直连：局域网 / Apple 推送与大文件 CDN / PT 站
    // · 局域网域名与私有 IP
    "GEOSITE,private,DIRECT",
    "GEOIP,private,DIRECT,no-resolve",

    // · Apple 推送与大文件 CDN（省电且不碰外区商店与 Apple Intelligence）
    "DOMAIN-SUFFIX,push.apple.com,DIRECT",
    "DOMAIN-SUFFIX,icloud-content.com,DIRECT",
    "DOMAIN-SUFFIX,mzstatic.com,DIRECT",
    "DOMAIN-SUFFIX,appldnld.apple.com,DIRECT",
    "DOMAIN-SUFFIX,updates.cdn-apple.com,DIRECT",
    "DOMAIN-SUFFIX,swcdn.apple.com,DIRECT",
    "DOMAIN-SUFFIX,iosapps.itunes.apple.com,DIRECT",

    // · PT 站点（严禁挂代理，防封号）
    "DOMAIN-SUFFIX,m-team.cc,DIRECT",            // 馒头 (M-Team)
    "DOMAIN-SUFFIX,hdsky.me,DIRECT",             // 天空 (HDSky)
    "DOMAIN-SUFFIX,audiences.me,DIRECT",         // 观众 (Audiences)
    "DOMAIN-SUFFIX,cinefiles.info,DIRECT",       // 观众备用 Tracker

    // [第 2 层] 模型与去广：海外 AI 词库 → 轻量秋风去广告
    `GEOSITE,category-ai-!cn,${US_GROUP}`,       // OpenAI / Claude / Gemini / Grok / Perplexity 等
    `RULE-SET,awa-ads,${AD_GROUP}`,              // 秋风去广告规则（置于第 1 层与 AI 词库后防误杀）

    // [第 3 层] 影音与谷歌：YouTube 置顶于 google 前，避免被截胡进模型优选
    // 如遇 YouTube 视频频繁转圈，可取消下一行注释禁用 YouTube QUIC
    // "AND,((DOMAIN-SUFFIX,googlevideo.com),(NETWORK,UDP),(DST-PORT,443)),REJECT",
    `GEOSITE,youtube,${MAIN_GROUP}`,             // YouTube 走「🔰 节点选择」（默认极速优选）
    `GEOSITE,google,${US_GROUP}`,                // 其余 Google 全家桶（含 Gemini App）走「🤖 模型优选」

    // [第 4 层] 国内直连与兜底分流
    "GEOSITE,cn,DIRECT",                         // 中国大陆主流域名
    "GEOSITE,apple-cn,DIRECT",                   // 苹果中国区服务
    "GEOSITE,microsoft@cn,DIRECT",               // 微软中国区服务
    "GEOIP,CN,DIRECT",                           // 经纯净 DoH 判定为国内 IP 的冷门小站直连
    `MATCH,${MAIN_GROUP}`                        // 其余海外流量走「🔰 节点选择」
  ];

  // ---------- 5. 纯净分流 DNS ----------
  // iOS TUN 专用配置（保留客户端必需的 fake-ip / listen / fake-ip-range / fake-ip-filter-mode）
  const existingDns = config.dns || {};
  const cnDoh = [
    "https://223.5.5.5/dns-query",               // 阿里 IP-DoH
    "https://1.12.12.12/dns-query"               // 腾讯 DNSPod IP-DoH
  ];
  const extraFakeIpFilter = [
    "*.lan",
    "*.local",
    "captive.apple.com",
    "time.*.com",
    "ntp.*.com",
    "+.push.apple.com",
    "+.icloud-content.com"
  ];

  const dnsConfig = {
    enable: true,
    ipv6: false,
    "enhanced-mode": existingDns["enhanced-mode"] || "fake-ip",
    "default-nameserver": ["223.5.5.5", "119.29.29.29"],
    "proxy-server-nameserver": cnDoh,            // 机场节点域名直连解析，防止启动死锁
    "nameserver-policy": {
      "geosite:private,cn,apple-cn,microsoft@cn": cnDoh,
      "captive.apple.com": cnDoh,                // 公共 Wi-Fi 认证检测走国内 DoH 防断网
      "time.*.com": cnDoh,
      "ntp.*.com": cnDoh,
      "+.push.apple.com": cnDoh,                 // Apple 推送与大文件 CDN 直连国内 DoH 就近解析
      "+.icloud-content.com": cnDoh,
      "+.mzstatic.com": cnDoh,
      "+.appldnld.apple.com": cnDoh,
      "+.updates.cdn-apple.com": cnDoh,
      "+.swcdn.apple.com": cnDoh,
      "+.iosapps.itunes.apple.com": cnDoh
    },
    nameserver: [
      `https://1.1.1.1/dns-query#${MAIN_GROUP}`, // Cloudflare DoH（经代理防污染）
      `https://8.8.8.8/dns-query#${MAIN_GROUP}`  // Google DoH 备用
    ],
    "fake-ip-filter": Array.from(
      new Set([...(existingDns["fake-ip-filter"] || []), ...extraFakeIpFilter])
    )
  };
  if (existingDns.listen) dnsConfig.listen = existingDns.listen;
  if (existingDns["fake-ip-range"]) dnsConfig["fake-ip-range"] = existingDns["fake-ip-range"];
  if (existingDns["fake-ip-filter-mode"]) dnsConfig["fake-ip-filter-mode"] = existingDns["fake-ip-filter-mode"];
  config.dns = dnsConfig;

  return config;
}
