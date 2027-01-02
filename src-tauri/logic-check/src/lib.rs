//! 网关账号选择纯逻辑（可独立测试）。
//!
//! 与 local_gateway.rs 中 `pick_account_for_pool` 的策略一致，抽出来以便在
//! 无法完整编译 Tauri 的环境下用 cargo test 验证算法正确性。
//!
//! 策略：
//! - `RoundRobin`：轮询负载均衡（现有行为）。
//! - `Failover`：主用优先，主用失败切换并冷却，冷却恢复后切回主用。
//! - `LeastUsed`：选取累计使用次数最少的账号（考虑额度百分比降权）。

/// 账号选择策略。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Strategy {
  RoundRobin,
  Failover,
  LeastUsed,
}

impl Strategy {
  /// 从字符串解析策略，未知值回退为 RoundRobin。
  pub fn parse(s: &str) -> Strategy {
    match s.trim().to_ascii_lowercase().as_str() {
      "failover" => Strategy::Failover,
      "least_used" | "least-used" | "leastused" => Strategy::LeastUsed,
      _ => Strategy::RoundRobin,
    }
  }
}

/// 单个候选账号在某一时刻的可用性快照。
#[derive(Debug, Clone)]
pub struct AccountCandidate {
  /// 账号键，如 `muse::uuid`。
  pub key: String,
  /// 该账号是否存在于快照（已登录协议账号）。
  pub present: bool,
  /// 错误冷却截止时间（ms epoch）；0 表示未冷却。
  pub cooling_until_ms: u64,
  /// 上次使用时间（ms epoch）；0 表示从未使用。
  pub last_used_ms: u64,
  /// 累计使用次数（least_used 用）。
  pub usage_count: u64,
  /// 额度已用百分比（0-100），用于低额度降权。
  pub quota_used_pct: u8,
  /// 额度是否耗尽。
  pub quota_depleted: bool,
}

/// 选择参数。
#[derive(Debug, Clone)]
pub struct SelectParams {
  pub strategy: Strategy,
  pub now_ms: u64,
  /// 单号最小间隔（毫秒）。0 表示不限制。
  pub min_interval_ms: u64,
  /// 错误冷却时长（毫秒）。
  /// 是否启用额度感知路由（E5 功能）。
  pub quota_routing_enabled: bool,
  /// 低额度降权阈值（已用百分比 >= 该值视为低额度）。
  pub quota_low_threshold_pct: u8,
}

/// 选择结果。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SelectResult {
  pub key: String,
  /// 选择原因说明（用于日志/调试）。
  pub reason: String,
}

/// 在给定账号集合中选择一个账号。
///
/// `cursor` 为当前轮询游标（仅 RoundRobin 使用，调用方自行持久化）。
/// 返回选中账号的 key；若没有可用账号返回 Err。
pub fn select_account(
  candidates: &[AccountCandidate],
  cursor: &mut usize,
  params: &SelectParams,
) -> Result<SelectResult, String> {
  // 过滤：必须在快照中存在
  let mut avail: Vec<usize> =
    candidates.iter().enumerate().filter(|(_, c)| c.present).map(|(i, _)| i).collect();
  if avail.is_empty() {
    return Err("账号池内没有可用的协议账号".to_string());
  }

  // 排除错误冷却中的账号
  let not_cooling: Vec<usize> =
    avail.iter().copied().filter(|&i| params.now_ms >= candidates[i].cooling_until_ms).collect();
  if not_cooling.is_empty() {
    return Err("账号池内全部账号处于错误冷却中".to_string());
  }
  avail = not_cooling;

  // 额度感知路由：耗尽账号剔除；低额度账号降权（移到末尾 / 降优先级）
  let mut quota_ok: Vec<usize> = Vec::new();
  let mut quota_low: Vec<usize> = Vec::new();
  if params.quota_routing_enabled {
    for &i in &avail {
      let c = &candidates[i];
      if c.quota_depleted {
        continue;
      }
      if c.quota_used_pct >= params.quota_low_threshold_pct {
        quota_low.push(i);
      } else {
        quota_ok.push(i);
      }
    }
    if quota_ok.is_empty() && quota_low.is_empty() {
      return Err("账号池内全部账号额度已耗尽".to_string());
    }
    // 正常额度优先，低额度兜底
    quota_ok.extend(quota_low);
    avail = quota_ok;
  }

  // 最小间隔：跳过刚用过且未到间隔的账号
  if params.min_interval_ms > 0 {
    let limit = params.now_ms.saturating_sub(params.min_interval_ms);
    let mut within_interval: Vec<usize> = Vec::new();
    for &i in &avail {
      if candidates[i].last_used_ms <= limit {
        within_interval.push(i);
      }
    }
    if !within_interval.is_empty() {
      avail = within_interval;
    }
  }

  let selected: usize = match params.strategy {
    Strategy::RoundRobin => {
      if *cursor >= avail.len() {
        *cursor = 0;
      }
      let idx = avail[*cursor];
      *cursor = (*cursor + 1) % avail.len();
      idx
    }
    Strategy::Failover => {
      // 主用优先：取可用列表中第一个（池内顺序即优先级）。
      // 若第一个在冷却中，已在上方剔除；冷却恢复后自动切回主用。
      avail[0]
    }
    Strategy::LeastUsed => {
      // 取使用次数最少者；并列时取额度已用更少者。
      let mut best = avail[0];
      for &i in avail.iter().skip(1) {
        let bc = &candidates[best];
        let ic = &candidates[i];
        let better = if ic.usage_count != bc.usage_count {
          ic.usage_count < bc.usage_count
        } else {
          ic.quota_used_pct < bc.quota_used_pct
        };
        if better {
          best = i;
        }
      }
      best
    }
  };

  Ok(SelectResult {
    key: candidates[selected].key.clone(),
    reason: format!("{:?}", params.strategy),
  })
}

#[cfg(test)]
mod tests {
  use super::*;

  fn cand(
    key: &str,
    present: bool,
    cooling_until_ms: u64,
    last_used_ms: u64,
    usage: u64,
  ) -> AccountCandidate {
    AccountCandidate {
      key: key.to_string(),
      present,
      cooling_until_ms,
      last_used_ms,
      usage_count: usage,
      quota_used_pct: 0,
      quota_depleted: false,
    }
  }

  fn params(strategy: Strategy, now_ms: u64) -> SelectParams {
    SelectParams {
      strategy,
      now_ms,
      min_interval_ms: 0,
      quota_routing_enabled: false,
      quota_low_threshold_pct: 80,
    }
  }

  #[test]
  fn round_robin_cycles() {
    let cs = vec![cand("a", true, 0, 0, 0), cand("b", true, 0, 0, 0), cand("c", true, 0, 0, 0)];
    let mut cursor = 0usize;
    let p = params(Strategy::RoundRobin, 1000);
    let a = select_account(&cs, &mut cursor, &p).unwrap();
    assert_eq!(a.key, "a");
    let b = select_account(&cs, &mut cursor, &p).unwrap();
    assert_eq!(b.key, "b");
    let c = select_account(&cs, &mut cursor, &p).unwrap();
    assert_eq!(c.key, "c");
    let a2 = select_account(&cs, &mut cursor, &p).unwrap();
    assert_eq!(a2.key, "a");
  }

  #[test]
  fn failover_prefers_primary() {
    let cs = vec![cand("primary", true, 0, 0, 0), cand("secondary", true, 0, 0, 0)];
    let mut cursor = 0usize;
    let p = params(Strategy::Failover, 1000);
    let r = select_account(&cs, &mut cursor, &p).unwrap();
    assert_eq!(r.key, "primary");
  }

  #[test]
  fn failover_switches_when_primary_cooling() {
    // 主用在冷却中，切到备用
    let cs = vec![cand("primary", true, 100_000, 0, 0), cand("secondary", true, 0, 0, 0)];
    let mut cursor = 0usize;
    let p = params(Strategy::Failover, 1000);
    let r = select_account(&cs, &mut cursor, &p).unwrap();
    assert_eq!(r.key, "secondary");
  }

  #[test]
  fn failover_recovers_to_primary_after_cooldown() {
    // 冷却已过，恢复主用
    let cs = vec![cand("primary", true, 500, 0, 0), cand("secondary", true, 0, 0, 0)];
    let mut cursor = 0usize;
    let p = params(Strategy::Failover, 1000);
    let r = select_account(&cs, &mut cursor, &p).unwrap();
    assert_eq!(r.key, "primary");
  }

  #[test]
  fn least_used_picks_min() {
    let cs =
      vec![cand("busy", true, 0, 0, 10), cand("idle", true, 0, 0, 2), cand("mid", true, 0, 0, 5)];
    let mut cursor = 0usize;
    let p = params(Strategy::LeastUsed, 1000);
    let r = select_account(&cs, &mut cursor, &p).unwrap();
    assert_eq!(r.key, "idle");
  }

  #[test]
  fn least_used_breaks_tie_by_quota() {
    let mut a = cand("a", true, 0, 0, 5);
    let mut b = cand("b", true, 0, 0, 5);
    a.quota_used_pct = 70;
    b.quota_used_pct = 30;
    let cs = vec![a, b];
    let mut cursor = 0usize;
    let p = params(Strategy::LeastUsed, 1000);
    let r = select_account(&cs, &mut cursor, &p).unwrap();
    assert_eq!(r.key, "b");
  }

  #[test]
  fn quota_routing_excludes_depleted() {
    let mut a = cand("a", true, 0, 0, 0);
    let mut b = cand("b", true, 0, 0, 0);
    a.quota_depleted = true;
    b.quota_used_pct = 30;
    let cs = vec![a, b];
    let mut cursor = 0usize;
    let mut p = params(Strategy::RoundRobin, 1000);
    p.quota_routing_enabled = true;
    let r = select_account(&cs, &mut cursor, &p).unwrap();
    assert_eq!(r.key, "b");
  }

  #[test]
  fn quota_routing_demotes_low_quota() {
    let mut a = cand("a", true, 0, 0, 0);
    let mut b = cand("b", true, 0, 0, 0);
    a.quota_used_pct = 20; // 健康
    b.quota_used_pct = 95; // 低额度
    let cs = vec![a, b];
    let mut cursor = 0usize;
    let mut p = params(Strategy::RoundRobin, 1000);
    p.quota_routing_enabled = true;
    // 轮询应从健康账号开始
    let r = select_account(&cs, &mut cursor, &p).unwrap();
    assert_eq!(r.key, "a");
  }

  #[test]
  fn all_cooling_errors() {
    let cs = vec![cand("a", true, 100_000, 0, 0), cand("b", true, 100_000, 0, 0)];
    let mut cursor = 0usize;
    let p = params(Strategy::RoundRobin, 1000);
    let err = select_account(&cs, &mut cursor, &p).unwrap_err();
    assert!(err.contains("冷却"));
  }

  #[test]
  fn no_present_accounts_errors() {
    let cs = vec![cand("a", false, 0, 0, 0)];
    let mut cursor = 0usize;
    let p = params(Strategy::RoundRobin, 1000);
    let err = select_account(&cs, &mut cursor, &p).unwrap_err();
    assert!(err.contains("可用"));
  }

  #[test]
  fn min_interval_skips_recent() {
    let cs = vec![
      cand("a", true, 0, 200, 0), // 刚用过（now=1000, interval=1000ms → limit=0, 200>0 跳过）
      cand("b", true, 0, 0, 0),
    ];
    let mut cursor = 0usize;
    let mut p = params(Strategy::RoundRobin, 1000);
    p.min_interval_ms = 1000;
    let r = select_account(&cs, &mut cursor, &p).unwrap();
    assert_eq!(r.key, "b");
  }

  #[test]
  fn strategy_parse() {
    assert_eq!(Strategy::parse("failover"), Strategy::Failover);
    assert_eq!(Strategy::parse("least_used"), Strategy::LeastUsed);
    assert_eq!(Strategy::parse("round_robin"), Strategy::RoundRobin);
    assert_eq!(Strategy::parse("bogus"), Strategy::RoundRobin);
  }
}

/// 托盘图标平台策略（与 src-tauri/src/lib.rs 中 TrayIconBuilder 条件分支保持一致）。
/// macOS 使用单色模板图标并启用 template 标记；Windows/Linux 使用彩色简化版。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TrayIconVariant {
  MacTemplate,
  Color,
}

pub fn tray_icon_variant(target_os: &str) -> TrayIconVariant {
  match target_os.trim().to_ascii_lowercase().as_str() {
    "macos" | "darwin" => TrayIconVariant::MacTemplate,
    _ => TrayIconVariant::Color,
  }
}

pub fn tray_icon_asset_name(target_os: &str) -> &'static str {
  match tray_icon_variant(target_os) {
    TrayIconVariant::MacTemplate => "trayTemplate.png",
    TrayIconVariant::Color => "tray-icon.png",
  }
}

/// 本轮新增内置网页平台所需的 site adapter id 清单（与 site_adapters.rs 同步）。
pub const REQUIRED_BUILTIN_SITE_ADAPTER_IDS: &[&str] = &["grok", "instinct"];

pub fn all_required_site_adapters_present(ids: &[&str]) -> bool {
  REQUIRED_BUILTIN_SITE_ADAPTER_IDS
    .iter()
    .all(|need| ids.iter().any(|id| id == need))
}

#[cfg(test)]
mod round3_tests {
  use super::*;

  #[test]
  fn tray_variant_by_platform() {
    assert_eq!(tray_icon_variant("macos"), TrayIconVariant::MacTemplate);
    assert_eq!(tray_icon_variant("darwin"), TrayIconVariant::MacTemplate);
    assert_eq!(tray_icon_variant("windows"), TrayIconVariant::Color);
    assert_eq!(tray_icon_variant("linux"), TrayIconVariant::Color);
    assert_eq!(tray_icon_asset_name("macos"), "trayTemplate.png");
    assert_eq!(tray_icon_asset_name("windows"), "tray-icon.png");
  }

  #[test]
  fn grok_and_instinct_adapters_required() {
    assert!(all_required_site_adapters_present(&["muse", "grok", "instinct"]));
    assert!(!all_required_site_adapters_present(&["muse", "grok"]));
    assert!(!all_required_site_adapters_present(&["instinct"]));
  }
}

/// Dot 原生接口 HTTP 状态码降级策略：404 视为端点迁移/不可用，切换网页通道。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DotHttpFallback {
  None,
  NeedsAuth,
  WebView,
}

pub fn dot_http_fallback(status: u16) -> DotHttpFallback {
  match status {
    404 | 403 => DotHttpFallback::WebView,
    401 => DotHttpFallback::NeedsAuth,
    _ => DotHttpFallback::None,
  }
}

pub const DOT_TBO_PAGE_LIMIT: usize = 10;

fn dot_tbo_encode_component(raw: &str) -> String {
  let mut out = String::with_capacity(raw.len());
  for b in raw.bytes() {
    if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
      out.push(b as char);
    } else {
      out.push_str(&format!("%{b:02X}"));
    }
  }
  out
}

/// 与 protocol_dot.rs 保持同步：ChatGPT 网页现行 GET /tbo 参数。
pub fn dot_tbo_list_path(cursor: Option<&str>) -> String {
  let cursor_raw = cursor.map(str::trim).filter(|s| !s.is_empty()).unwrap_or("null");
  format!(
    "/tbo?cursor={}&limit={}&include_room_preview=false",
    dot_tbo_encode_component(cursor_raw),
    DOT_TBO_PAGE_LIMIT
  )
}

#[cfg(test)]
mod dot_round3_tests {
  use super::*;

  #[test]
  fn dot_404_falls_back_to_webview() {
    assert_eq!(dot_http_fallback(404), DotHttpFallback::WebView);
    assert_eq!(dot_http_fallback(403), DotHttpFallback::WebView);
    assert_eq!(dot_http_fallback(401), DotHttpFallback::NeedsAuth);
    assert_eq!(dot_http_fallback(200), DotHttpFallback::None);
  }

  #[test]
  fn dot_tbo_list_path_matches_web_params() {
    assert_eq!(
      dot_tbo_list_path(None),
      "/tbo?cursor=null&limit=10&include_room_preview=false"
    );
    assert_eq!(
      dot_tbo_list_path(Some("")),
      "/tbo?cursor=null&limit=10&include_room_preview=false"
    );
    assert_eq!(
      dot_tbo_list_path(Some("abc/def+1")),
      "/tbo?cursor=abc%2Fdef%2B1&limit=10&include_room_preview=false"
    );
  }
}

/// Grok / Instinct 登录探测纯逻辑（与 providers.rs / IDENTITY_PROBE_JS 保持同步）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LoginProbeOutcome {
  Authenticated,
  LoginPage,
  ThirdPartyLogin,
  Loading,
}

fn parse_login_url(url: &str) -> Option<(String, String)> {
  let rest = url
    .strip_prefix("https://")
    .or_else(|| url.strip_prefix("http://"))?;
  let authority = rest.split(['/', '?', '#']).next()?;
  let host = authority
    .rsplit('@')
    .next()?
    .split(':')
    .next()?
    .to_ascii_lowercase();
  if host.is_empty() {
    return None;
  }
  let after = &rest[authority.len()..];
  let raw_path = after.split(['?', '#']).next().unwrap_or("");
  let path = if raw_path.is_empty() { "/" } else { raw_path };
  Some((host, path.to_ascii_lowercase()))
}

pub fn is_grok_host(host: &str) -> bool {
  let host = host.to_ascii_lowercase();
  matches!(
    host.as_str(),
    "x.com"
      | "www.x.com"
      | "twitter.com"
      | "www.twitter.com"
      | "mobile.twitter.com"
      | "grok.com"
      | "www.grok.com"
  ) || host.ends_with(".x.com")
    || host.ends_with(".twitter.com")
    || host.ends_with(".grok.com")
}

pub fn is_instinct_host(host: &str) -> bool {
  let host = host.to_ascii_lowercase();
  host == "instinct.com" || host.ends_with(".instinct.com")
}

pub fn is_third_party_login_host(host: &str) -> bool {
  let host = host.to_ascii_lowercase();
  matches!(
    host.as_str(),
    "accounts.google.com"
      | "appleid.apple.com"
      | "idmsa.apple.com"
      | "github.com"
      | "www.github.com"
  )
}

pub fn is_web_login_path(path: &str) -> bool {
  let p = path.to_ascii_lowercase();
  let p = p.split(['?', '#']).next().unwrap_or("");
  const PREFIXES: &[&str] = &[
    "/login",
    "/signin",
    "/signup",
    "/auth",
    "/sso",
    "/verify-phone",
    "/oauth",
    "/i/flow/login",
    "/i/flow/signup",
    "/account/login_challenge",
    "/account/begin_password_reset",
  ];
  PREFIXES.iter().any(|pre| p == *pre || p.starts_with(&format!("{pre}/")))
    || p.starts_with("/i/flow/login")
    || p.starts_with("/i/flow/signup")
}

fn cookie_nonempty(cookie_header: &str, name: &str) -> bool {
  cookie_header.split(';').any(|part| {
    let Some((k, v)) = part.split_once('=') else {
      return false;
    };
    k.trim().eq_ignore_ascii_case(name) && !v.trim().is_empty()
  })
}

fn x_twid_has_user(cookie_header: &str) -> bool {
  for part in cookie_header.split(';') {
    let Some((k, v)) = part.split_once('=') else {
      continue;
    };
    if !k.trim().eq_ignore_ascii_case("twid") {
      continue;
    }
    let decoded = v.trim().replace("%3D", "=").replace("%3d", "=");
    for seg in decoded.split('&') {
      if let Some(uid) = seg.strip_prefix("u=") {
        return !uid.is_empty() && uid != "0";
      }
    }
  }
  false
}

fn x_cookie_authed(cookie_header: &str) -> bool {
  cookie_nonempty(cookie_header, "auth_token")
    || (cookie_nonempty(cookie_header, "ct0") && x_twid_has_user(cookie_header))
}

fn instinct_cookie_authed(cookie_header: &str) -> bool {
  const NAMES: &[&str] = &[
    "auth_token",
    "session",
    "sessionid",
    "sid",
    "token",
    "connect.sid",
    "__session",
    "next-auth.session-token",
    "instinct_session",
    "sso",
  ];
  cookie_header.split(';').any(|part| {
    let Some((k, v)) = part.split_once('=') else {
      return false;
    };
    let name = k.trim().to_ascii_lowercase();
    if v.trim().is_empty() {
      return false;
    }
    if NAMES.iter().any(|n| *n == name) {
      return true;
    }
    (name.contains("session") || name.contains("auth") || name.contains("token"))
      && !name.contains("csrf")
      && !name.contains("state")
      && !name.contains("nonce")
  })
}

pub fn grok_login_outcome(url: &str, cookie_header: &str) -> LoginProbeOutcome {
  let Some((host, path)) = parse_login_url(url) else {
    return LoginProbeOutcome::Loading;
  };
  if is_third_party_login_host(&host) {
    return LoginProbeOutcome::ThirdPartyLogin;
  }
  if !is_grok_host(&host) {
    return LoginProbeOutcome::Loading;
  }
  if is_web_login_path(&path) {
    return LoginProbeOutcome::LoginPage;
  }
  if x_cookie_authed(cookie_header) {
    LoginProbeOutcome::Authenticated
  } else {
    LoginProbeOutcome::Loading
  }
}

pub fn instinct_login_outcome(url: &str, cookie_header: &str) -> LoginProbeOutcome {
  let Some((host, path)) = parse_login_url(url) else {
    return LoginProbeOutcome::Loading;
  };
  if is_third_party_login_host(&host) {
    return LoginProbeOutcome::ThirdPartyLogin;
  }
  if !is_instinct_host(&host) {
    return LoginProbeOutcome::Loading;
  }
  if is_web_login_path(&path) {
    return LoginProbeOutcome::LoginPage;
  }
  if instinct_cookie_authed(cookie_header) {
    LoginProbeOutcome::Authenticated
  } else {
    LoginProbeOutcome::Loading
  }
}


/// Grok 对话页判定镜像（与 providers.rs is_web_provider_chat_url grok 分支一致）：
/// grok.com 非登录页为对话页；x.com 仅 /i/grok，/i/chat 是 X 私信页不是 Grok。
pub fn is_grok_chat_url(url: &str) -> bool {
  let Some((host, path)) = parse_login_url(url) else { return false };
  if is_web_login_path(&path) || !is_grok_host(&host) { return false; }
  if host == "grok.com" || host.ends_with(".grok.com") { return true; }
  path.starts_with("/i/grok")
}

#[cfg(test)]
mod grok_instinct_login_tests {
  use super::*;

  #[test]
  fn login_pages_are_not_authenticated() {
    assert_eq!(
      grok_login_outcome(
        "https://x.com/i/flow/login",
        "auth_token=abc; ct0=def; twid=u%3D12345"
      ),
      LoginProbeOutcome::LoginPage
    );
    assert_eq!(
      grok_login_outcome("https://x.com/login", "auth_token=abc"),
      LoginProbeOutcome::LoginPage
    );
    assert_eq!(
      instinct_login_outcome("https://app.instinct.com/login", "session=abc"),
      LoginProbeOutcome::LoginPage
    );
  }

  #[test]
  fn x_home_with_auth_cookie_is_authenticated() {
    assert_eq!(
      grok_login_outcome(
        "https://x.com/home",
        "auth_token=abc; ct0=def; twid=u%3D12345"
      ),
      LoginProbeOutcome::Authenticated
    );
  }

  #[test]
  fn third_party_login_pages_are_not_authenticated() {
    assert_eq!(
      grok_login_outcome(
        "https://accounts.google.com/o/oauth2/v2/auth",
        "auth_token=abc; ct0=def; twid=u%3D12345"
      ),
      LoginProbeOutcome::ThirdPartyLogin
    );
    assert_eq!(
      grok_login_outcome(
        "https://github.com/login/oauth/authorize",
        "auth_token=abc"
      ),
      LoginProbeOutcome::ThirdPartyLogin
    );
    assert_eq!(
      instinct_login_outcome(
        "https://appleid.apple.com/auth/authorize",
        "session=abc"
      ),
      LoginProbeOutcome::ThirdPartyLogin
    );
  }

  #[test]
  fn grok_domain_is_authenticated() {
    assert_eq!(
      grok_login_outcome("https://grok.com/", "auth_token=abc"),
      LoginProbeOutcome::Authenticated
    );
    assert_eq!(
      grok_login_outcome("https://www.grok.com/chat", "auth_token=abc"),
      LoginProbeOutcome::Authenticated
    );
    assert_eq!(
      grok_login_outcome("https://grok.com/login", "auth_token=abc"),
      LoginProbeOutcome::LoginPage
    );
  }

  #[test]
  fn ct0_twid_fallback_requires_real_user() {
    assert_eq!(
      grok_login_outcome("https://x.com/home", "ct0=def; twid=u%3D12345"),
      LoginProbeOutcome::Authenticated
    );
    assert_eq!(
      grok_login_outcome("https://x.com/home", "ct0=def; twid=u%3D0"),
      LoginProbeOutcome::Loading
    );
    assert_eq!(
      grok_login_outcome("https://x.com/home", "ct0=def"),
      LoginProbeOutcome::Loading
    );
  }


  #[test]
  fn grok_chat_url_excludes_x_dm_page() {
    assert!(is_grok_chat_url("https://grok.com/"));
    assert!(is_grok_chat_url("https://www.grok.com/chat/abc"));
    assert!(is_grok_chat_url("https://x.com/i/grok"));
    assert!(!is_grok_chat_url("https://x.com/i/chat"));
    assert!(!is_grok_chat_url("https://x.com/home"));
    assert!(!is_grok_chat_url("https://grok.com/login"));
  }

  #[test]
  fn instinct_cookie_and_url_are_authenticated() {
    assert_eq!(
      instinct_login_outcome("https://app.instinct.com/", "session=abc"),
      LoginProbeOutcome::Authenticated
    );
    assert_eq!(
      instinct_login_outcome("https://instinct.com/chat", "auth_token=abc"),
      LoginProbeOutcome::Authenticated
    );
    assert_eq!(
      instinct_login_outcome("https://app.instinct.com/", ""),
      LoginProbeOutcome::Loading
    );
  }
}

// Dot 404 纯逻辑镜像（与 protocol_dot.rs dot_classify_404 / dot_mask_tail 一致）
pub fn dot_classify_404(detail: &str) -> &'static str {
  let d = detail.to_ascii_lowercase();
  if d.contains("workspace") { "workspace_unsupported" }
  else if d.contains("not enabled") || d.contains("not available") || d.contains("no access") || d.contains("permission") || d.contains("subscription") || d.contains("upgrade") { "account_not_enabled" }
  else if d.contains("not found") || d.is_empty() { "route_not_found" }
  else { "unknown" }
}
pub fn dot_mask_tail(raw: Option<&str>) -> String {
  match raw.map(str::trim).filter(|v| !v.is_empty()) {
    None => "absent".to_string(),
    Some(v) => { let tail: String = v.chars().rev().take(4).collect::<String>().chars().rev().collect(); format!("present(***{tail},len={})", v.chars().count()) }
  }
}
pub fn dot_variant_order() -> [&'static str; 3] { ["full", "no-account-id", "no-experiment-headers"] }

#[cfg(test)]
mod dot404_tests {
  use super::*;
  #[test] fn classify() {
    assert_eq!(dot_classify_404("Not Found"), "route_not_found");
    assert_eq!(dot_classify_404(""), "route_not_found");
    assert_eq!(dot_classify_404("workspace not supported"), "workspace_unsupported");
    assert_eq!(dot_classify_404("Dot is not enabled for this account"), "account_not_enabled");
    assert_eq!(dot_classify_404("weird"), "unknown");
  }
  #[test] fn mask() {
    assert_eq!(dot_mask_tail(None), "absent");
    assert_eq!(dot_mask_tail(Some("acct_12345678")), "present(***5678,len=13)");
  }
  #[test] fn variants() { assert_eq!(dot_variant_order()[0], "full"); }
}

// 第四轮登录判定规则表镜像（与 providers.rs WEB_PROVIDER_LOGIN_RULES 一致）
pub const WEB_LOGIN_RULES: &[(&str, &str)] = &[
  ("grok","grok.com"),("instinct","instinct.com"),("chatgpt","chatgpt.com"),("claude","claude.ai"),
  ("metaai","www.meta.ai"),("copilot","copilot.microsoft.com"),("perplexity","www.perplexity.ai"),
  ("mistral","chat.mistral.ai"),("doubao","www.doubao.com"),("deepseek","chat.deepseek.com"),
  ("qianwen","www.qianwen.com"),("yuanbao","yuanbao.tencent.com"),("kimi","www.kimi.com"),
  ("yiyan","yiyan.baidu.com"),("xinghuo","xinghuo.xfyun.cn"),("chatglm","chatglm.cn"),("hailuo","hailuoai.com"),
];
pub fn is_chat_url(provider:&str,host:&str,path:&str)->bool{
  let p=path.to_ascii_lowercase();
  if ["/login","/signin","/sign-in","/auth"].iter().any(|k|p.contains(k)){return false;}
  if ["accounts.google.com","appleid.apple.com","open.weixin.qq.com","login.microsoftonline.com","login.live.com","login.microsoft.com"].contains(&host){return false;}
  // Copilot 新体验域名 copilot.com（providers.rs chat_host_suffixes 含双后缀）
  if provider=="copilot" && (host=="copilot.com" || host.ends_with(".copilot.com")){return true;}
  WEB_LOGIN_RULES.iter().any(|(id,suf)| *id==provider && (host==*suf || host.ends_with(&format!(".{suf}"))))
}
#[cfg(test)]
mod round4_tests{
  use super::*;
  #[test] fn all_platforms_chat_and_login(){
    assert_eq!(WEB_LOGIN_RULES.len(),17);
    for (id,host) in WEB_LOGIN_RULES{
      assert!(is_chat_url(id,host,"/"),"{id} chat");
      assert!(!is_chat_url(id,host,"/login"),"{id} login");
      assert!(!is_chat_url(id,"accounts.google.com","/"),"{id} third");
    }
    assert!(!is_chat_url("chatgpt","claude.ai","/"));
    // Copilot 迁移新域名：copilot.com 对话页认、Microsoft 登录域不认
    assert!(is_chat_url("copilot","copilot.com","/"));
    assert!(is_chat_url("copilot","www.copilot.com","/chats/1"));
    assert!(!is_chat_url("copilot","login.microsoftonline.com","/"));
    assert!(!is_chat_url("copilot","login.live.com","/"));
  }
}

// 原生协议引擎镜像（protocol_webai.rs extract_stream_text 核心分支）
pub fn webai_extract(provider:&str,raw:&str)->String{
  let mut out=String::new(); let mut last=String::new();
  for line in raw.lines(){
    let data=line.trim().strip_prefix("data:").map(|s|s.trim()).unwrap_or(line.trim());
    if data.is_empty()||data=="[DONE]"{continue;}
    // 极简字段提取（镜像测试用，不依赖 serde）
    let grab=|key:&str|->Option<String>{
      let pat=format!("\"{key}\":\""); let i=data.find(&pat)?+pat.len();
      let rest=&data[i..]; let end=rest.find('"')?; Some(rest[..end].to_string())
    };
    match provider{
      "claude"|"deepseek"|"mistral"=>{ if let Some(t)=grab("text").or_else(||grab("content")){out.push_str(&t);} }
      "kimi"=>{ if data.contains("\"cmpl\""){ if let Some(t)=grab("text"){out.push_str(&t);} } }
      "chatgpt"|"perplexity"|"grok"|"chatglm"=>{ if let Some(t)=grab("answer").or_else(||grab("token")).or_else(||grab("text")){ if t.len()>last.len(){last=t;} } }
      _=>{}
    }
  }
  if out.is_empty(){last}else{out}
}
pub const NATIVE_WEBAI:&[&str]=&["chatgpt","claude","grok","perplexity","mistral","deepseek","kimi","chatglm"];
#[cfg(test)]
mod webai_tests{
  use super::*;
  #[test] fn extract_each(){
    assert_eq!(webai_extract("claude","data: {\"delta\":{\"text\":\"你\"}}\ndata: {\"delta\":{\"text\":\"好\"}}"),"你好");
    assert_eq!(webai_extract("kimi","data: {\"event\":\"cmpl\",\"text\":\"hi\"}"),"hi");
    assert_eq!(webai_extract("perplexity","data: {\"answer\":\"a\"}\ndata: {\"answer\":\"abc\"}"),"abc");
    assert_eq!(NATIVE_WEBAI.len(),8);
  }
}

// 造化坊连线校验镜像（与 studioExtension wouldCycle/建边校验同规则）
pub fn studio_edge_verdict(edges: &[(&str, &str)], from: &str, to: &str) -> &'static str {
  if from == to { return "self-loop"; }
  if edges.iter().any(|(f, t)| *f == from && *t == to) { return "duplicate"; }
  // from->to 是否成环：to 能否到达 from
  let mut stack = vec![to];
  let mut seen: Vec<&str> = Vec::new();
  while let Some(cur) = stack.pop() {
    if cur == from { return "cycle"; }
    if seen.contains(&cur) { continue; }
    seen.push(cur);
    for (f, t) in edges {
      if *f == cur { stack.push(t); }
    }
  }
  "ok"
}
#[cfg(test)]
mod studio_edge_tests {
  use super::*;
  #[test]
  fn edge_verdicts() {
    let edges = [("n1", "n2"), ("n2", "n3")];
    assert_eq!(studio_edge_verdict(&edges, "n3", "n4"), "ok");
    assert_eq!(studio_edge_verdict(&edges, "n1", "n1"), "self-loop");
    assert_eq!(studio_edge_verdict(&edges, "n1", "n2"), "duplicate");
    assert_eq!(studio_edge_verdict(&edges, "n3", "n1"), "cycle");
    assert_eq!(studio_edge_verdict(&edges, "n1", "n3"), "ok");
  }
}

// 账号环境隔离镜像：data store 标识与 profile 目录均由账号 uuid 唯一决定，
// 主 webview 与 OAuth 弹窗共用同一标识；不同账号绝不相同。
pub fn account_store_id(uuid: &str) -> String { uuid.to_ascii_lowercase() }
pub fn account_profile_dir(app_data: &str, uuid: &str) -> String {
  format!("{app_data}/profiles/{uuid}")
}
#[cfg(test)]
mod isolation_tests {
  use super::*;
  #[test]
  fn same_platform_accounts_isolated() {
    let a = "11111111-1111-4111-8111-111111111111";
    let b = "22222222-2222-4222-8222-222222222222";
    assert_ne!(account_store_id(a), account_store_id(b));
    assert_ne!(account_profile_dir("/data", a), account_profile_dir("/data", b));
    // 弹窗与主视图同账号同 store（同 uuid 推导）
    assert_eq!(account_store_id(a), account_store_id(a));
  }
}

// 会话级隔离镜像：与 storage::derive_instance_uuid 同算法。
pub fn derive_instance_uuid(account_uuid: &str, instance_id: &str) -> Option<uuid::Uuid> {
  let base = uuid::Uuid::parse_str(account_uuid.trim()).ok()?;
  let inst = instance_id.trim();
  if inst.is_empty() { return Some(base); }
  use sha2::{Digest, Sha256};
  let mut hasher = Sha256::new();
  hasher.update(b"multi-ai-isolated-instance-v1\0");
  hasher.update(base.as_bytes());
  hasher.update(b"\0");
  hasher.update(inst.as_bytes());
  let digest = hasher.finalize();
  let mut bytes = [0u8; 16];
  bytes.copy_from_slice(&digest[..16]);
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  Some(uuid::Uuid::from_bytes(bytes))
}
#[cfg(test)]
mod session_isolation_tests {
  use super::*;
  #[test]
  fn derived_instances_isolated_and_deterministic() {
    let a = "11111111-1111-4111-8111-111111111111";
    let b = "22222222-2222-4222-8222-222222222222";
    // 主实例 = 账号 uuid
    assert_eq!(derive_instance_uuid(a, "").unwrap().to_string(), a);
    // 确定性：同账号同实例同派生
    assert_eq!(derive_instance_uuid(a, "ms-cell-0"), derive_instance_uuid(a, "ms-cell-0"));
    // 同账号不同实例互不相同，且不同于主 store
    assert_ne!(derive_instance_uuid(a, "ms-cell-0"), derive_instance_uuid(a, "ms-cell-1"));
    assert_ne!(derive_instance_uuid(a, "ms-cell-0").unwrap().to_string(), a);
    // 不同账号同实例名也互不相同
    assert_ne!(derive_instance_uuid(a, "ms-cell-0"), derive_instance_uuid(b, "ms-cell-0"));
    // 非法 uuid
    assert!(derive_instance_uuid("nope", "x").is_none());
  }

  #[test]
  fn embedded_and_group_instance_keys_unique() {
    // 内嵌多槽位：同账号 ms-cell-0/1 键与 store 均不同
    let a = "11111111-1111-4111-8111-111111111111";
    let k0 = format!("{a}#ms-cell-0");
    let k1 = format!("{a}#ms-cell-1");
    assert_ne!(k0, k1);
    assert_ne!(derive_instance_uuid(a, "ms-cell-0"), derive_instance_uuid(a, "ms-cell-1"));
    // 会盟隔离：同账号两个会盟实例不同，且不同于观星台格与主实例
    assert_ne!(derive_instance_uuid(a, "group-g1"), derive_instance_uuid(a, "group-g2"));
    assert_ne!(derive_instance_uuid(a, "group-g1"), derive_instance_uuid(a, "ms-cell-0"));
    assert_ne!(derive_instance_uuid(a, "group-g1").unwrap().to_string(), a);
    // 同会盟重开复用同一派生 store（登录保留）
    assert_eq!(derive_instance_uuid(a, "group-g1"), derive_instance_uuid(a, "group-g1"));
  }
}
