// 本地 API 网关开源实现（去 Pro 版）。
//
// 提供 OpenAI 兼容本地 HTTP 服务：
//   - GET  /v1/models
//   - POST /v1/chat/completions（流式 + 非流式）
//   - 媒体开关对应 /v1/images/*、/v1/videos、/v1/media/* 的合理实现或明确 501
// 账号池轮询/故障转移、最小间隔与错误冷却、LAN 开关、API Key 鉴权、请求计数。
//
// 仅使用现有依赖（tokio / serde / serde_json / base64 / uuid），不引入新依赖。
// 复用 SessionManager 现有公开方法：send_direct_message。

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::net::SocketAddr;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use tauri::{AppHandle, Manager, State};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

use crate::session_manager::SessionManager;

pub const DEFAULT_GATEWAY_PORT: u16 = 19735;

// 账号选择策略纯逻辑（与 /tmp/gateway-logic 一致，便于独立测试验证）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Strategy {
  RoundRobin,
  Failover,
  LeastUsed,
}

#[derive(Debug, Clone)]
pub struct AccountCandidate {
  pub key: String,
  pub present: bool,
  pub cooling_until_ms: u64,
  pub last_used_ms: u64,
  pub usage_count: u64,
  pub quota_used_pct: u8,
  pub quota_depleted: bool,
}

#[derive(Debug, Clone)]
pub struct SelectParams {
  pub strategy: Strategy,
  pub now_ms: u64,
  pub min_interval_ms: u64,
  pub quota_routing_enabled: bool,
  pub quota_low_threshold_pct: u8,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SelectResult {
  pub key: String,
  pub reason: String,
}

pub fn select_account(
  candidates: &[AccountCandidate],
  cursor: &mut usize,
  params: &SelectParams,
) -> Result<SelectResult, String> {
  let mut avail: Vec<usize> =
    candidates.iter().enumerate().filter(|(_, c)| c.present).map(|(i, _)| i).collect();
  if avail.is_empty() {
    return Err("账号池内没有可用的协议账号".to_string());
  }
  let not_cooling: Vec<usize> =
    avail.iter().copied().filter(|&i| params.now_ms >= candidates[i].cooling_until_ms).collect();
  if not_cooling.is_empty() {
    return Err("账号池内全部账号处于错误冷却中".to_string());
  }
  avail = not_cooling;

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
    quota_ok.extend(quota_low);
    avail = quota_ok;
  }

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
    Strategy::Failover => avail[0],
    Strategy::LeastUsed => {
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

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct LocalGatewayPool {
  pub id: String,
  pub name: String,
  pub model_alias: String,
  pub enabled: bool,
  pub strategy: String,
  pub account_keys: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct LocalGatewayConfig {
  pub enabled: bool,
  pub port: u16,
  pub allow_lan: bool,
  pub api_key: String,
  pub media_enabled: Option<bool>,
  pub min_account_interval_secs: Option<u64>,
  pub error_cooldown_secs: Option<u64>,
  /// 单次请求转发超时（秒）；0/缺省表示默认 90 秒。
  pub request_timeout_secs: Option<u64>,
  /// 并发处理上限；0/缺省表示默认 8。
  pub max_concurrency: Option<usize>,
  /// 额度感知路由开关（E5）。
  pub quota_routing_enabled: Option<bool>,
  /// 低额度降权阈值（已用百分比 >= 该值视为低额度）。
  pub quota_low_threshold_pct: Option<u8>,
  pub pools: Vec<LocalGatewayPool>,
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct LocalGatewayStatus {
  pub supported: bool,
  pub enabled: bool,
  pub running: bool,
  pub port: u16,
  pub allow_lan: bool,
  pub api_key: String,
  pub media_enabled: Option<bool>,
  pub min_account_interval_secs: Option<u64>,
  pub error_cooldown_secs: Option<u64>,
  pub request_timeout_secs: Option<u64>,
  pub max_concurrency: Option<usize>,
  pub quota_routing_enabled: Option<bool>,
  pub quota_low_threshold_pct: Option<u8>,
  pub cooling_accounts: Option<u64>,
  pub base_url: String,
  pub lan_urls: Vec<String>,
  pub active_pools: usize,
  pub total_requests: u64,
  pub success_requests: u64,
  pub error_requests: u64,
  pub in_flight: u64,
  pub pool_stats: Vec<LocalGatewayPoolStat>,
  pub last_error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct LocalGatewayPoolStat {
  pub pool_id: String,
  pub name: String,
  pub model_alias: String,
  pub strategy: String,
  pub enabled: bool,
  pub requests: u64,
  pub success: u64,
  pub error: u64,
  pub cooling_accounts: usize,
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct LocalGatewayPoolTestResult {
  pub ok: bool,
  pub account_label: Option<String>,
  pub reply_preview: Option<String>,
  pub latency_ms: u64,
  pub error: Option<String>,
}

pub struct GatewayState {
  pub cfg: LocalGatewayConfig,
  pub running: AtomicBool,
  pub addr: tokio::sync::Mutex<Option<SocketAddr>>,
  pub total_requests: AtomicU64,
  pub success_requests: AtomicU64,
  pub error_requests: AtomicU64,
  pub in_flight: AtomicU64,
  pub last_error: tokio::sync::Mutex<Option<String>>,
  pub cooling_until: tokio::sync::Mutex<HashMap<String, u64>>,
  pub last_account_at: tokio::sync::Mutex<HashMap<String, u64>>,
  pub account_usage: tokio::sync::Mutex<HashMap<String, u64>>,
  pub pool_stats: tokio::sync::Mutex<HashMap<String, (u64, u64, u64)>>,
  pub pool_cursor: tokio::sync::Mutex<HashMap<String, usize>>,
  pub concurrency: Arc<tokio::sync::Semaphore>,
  pub shutdown: Arc<tokio::sync::Notify>,
}

impl GatewayState {
  fn new(cfg: LocalGatewayConfig) -> Self {
    let max_concurrency = cfg.max_concurrency.unwrap_or(8).clamp(1, 256);
    Self {
      cfg,
      running: AtomicBool::new(false),
      addr: tokio::sync::Mutex::new(None),
      total_requests: AtomicU64::new(0),
      success_requests: AtomicU64::new(0),
      error_requests: AtomicU64::new(0),
      in_flight: AtomicU64::new(0),
      last_error: tokio::sync::Mutex::new(None),
      cooling_until: tokio::sync::Mutex::new(HashMap::new()),
      last_account_at: tokio::sync::Mutex::new(HashMap::new()),
      account_usage: tokio::sync::Mutex::new(HashMap::new()),
      pool_stats: tokio::sync::Mutex::new(HashMap::new()),
      pool_cursor: tokio::sync::Mutex::new(HashMap::new()),
      concurrency: Arc::new(tokio::sync::Semaphore::new(max_concurrency)),
      shutdown: Arc::new(tokio::sync::Notify::new()),
    }
  }
}

fn now_ms() -> u64 {
  std::time::SystemTime::now()
    .duration_since(std::time::UNIX_EPOCH)
    .map(|d| d.as_millis() as u64)
    .unwrap_or(0)
}

// 全局运行句柄：用于追踪启动后的真实状态（running / addr / last_error）
static GLOBAL_STATE: std::sync::Mutex<Option<Arc<GatewayState>>> = std::sync::Mutex::new(None);

fn set_global_state(state: Arc<GatewayState>) {
  *GLOBAL_STATE.lock().unwrap() = Some(state);
}

fn global_state() -> Option<Arc<GatewayState>> {
  GLOBAL_STATE.lock().unwrap().clone()
}

fn clear_global_state() {
  *GLOBAL_STATE.lock().unwrap() = None;
}

fn config_path(app: &AppHandle) -> std::path::PathBuf {
  app
    .path()
    .app_data_dir()
    .unwrap_or_else(|_| std::path::PathBuf::from("."))
    .join("local_gateway_config.json")
}

fn load_config(app: &AppHandle) -> LocalGatewayConfig {
  let path = config_path(app);
  if let Ok(raw) = std::fs::read_to_string(&path) {
    if let Ok(cfg) = serde_json::from_str::<LocalGatewayConfig>(&raw) {
      return cfg;
    }
  }
  LocalGatewayConfig {
    enabled: false,
    port: DEFAULT_GATEWAY_PORT,
    allow_lan: false,
    api_key: String::new(),
    media_enabled: Some(false),
    min_account_interval_secs: Some(0),
    error_cooldown_secs: Some(60),
    request_timeout_secs: Some(90),
    max_concurrency: Some(8),
    quota_routing_enabled: Some(true),
    quota_low_threshold_pct: Some(80),
    pools: Vec::new(),
  }
}

fn save_config(app: &AppHandle, cfg: &LocalGatewayConfig) {
  let path = config_path(app);
  if let Some(parent) = path.parent() {
    let _ = std::fs::create_dir_all(parent);
  }
  if let Ok(json) = serde_json::to_string_pretty(cfg) {
    let _ = std::fs::write(path, json);
  }
}

fn local_ips() -> Vec<String> {
  let mut out = Vec::new();
  if let Ok(ifaces) = if_addrs::get_if_addrs() {
    for iface in ifaces {
      if let std::net::IpAddr::V4(ip) = iface.ip() {
        if !ip.is_loopback() {
          out.push(ip.to_string());
        }
      }
    }
  }
  out
}

fn build_status(state: &GatewayState) -> LocalGatewayStatus {
  let cfg = &state.cfg;
  let port = if cfg.port >= 1024 { cfg.port } else { DEFAULT_GATEWAY_PORT };
  let mut lan_urls = Vec::new();
  if cfg.allow_lan {
    for ip in local_ips() {
      lan_urls.push(format!("http://{ip}:{port}/v1"));
    }
  }
  let cooling_accounts = state
    .cooling_until
    .try_lock()
    .map(|m| {
      let now = now_ms();
      m.values().filter(|&&until| until > now).count() as u64
    })
    .unwrap_or(0);
  let pool_stats = state
    .pool_stats
    .try_lock()
    .map(|m| {
      cfg
        .pools
        .iter()
        .map(|p| {
          let (req, ok, err) = m.get(&p.id).copied().unwrap_or((0, 0, 0));
          LocalGatewayPoolStat {
            pool_id: p.id.clone(),
            name: p.name.clone(),
            model_alias: p.model_alias.clone(),
            strategy: p.strategy.clone(),
            enabled: p.enabled,
            requests: req,
            success: ok,
            error: err,
            cooling_accounts: 0,
          }
        })
        .collect::<Vec<_>>()
    })
    .unwrap_or_default();
  LocalGatewayStatus {
    supported: true,
    enabled: cfg.enabled,
    running: state.running.load(Ordering::Relaxed),
    port,
    allow_lan: cfg.allow_lan,
    api_key: cfg.api_key.clone(),
    media_enabled: cfg.media_enabled,
    min_account_interval_secs: cfg.min_account_interval_secs,
    error_cooldown_secs: cfg.error_cooldown_secs,
    request_timeout_secs: cfg.request_timeout_secs,
    max_concurrency: cfg.max_concurrency,
    quota_routing_enabled: cfg.quota_routing_enabled,
    quota_low_threshold_pct: cfg.quota_low_threshold_pct,
    cooling_accounts: Some(cooling_accounts),
    base_url: format!("http://127.0.0.1:{port}/v1"),
    lan_urls,
    active_pools: cfg.pools.iter().filter(|p| p.enabled).count(),
    total_requests: state.total_requests.load(Ordering::Relaxed),
    success_requests: state.success_requests.load(Ordering::Relaxed),
    error_requests: state.error_requests.load(Ordering::Relaxed),
    in_flight: state.in_flight.load(Ordering::Relaxed),
    pool_stats,
    last_error: None,
  }
}

// ---- 池内账号选择（轮询/故障转移） ----

fn parse_account_key(key: &str) -> Option<(String, String)> {
  let idx = key.find("::")?;
  Some((key[..idx].to_string(), key[idx + 2..].to_string()))
}

async fn pick_account_for_pool(
  mgr: &Arc<SessionManager>,
  pool: &LocalGatewayPool,
  cursor: &mut usize,
  min_interval_secs: u64,
  cooling: &mut HashMap<String, u64>,
  last_at: &mut HashMap<String, u64>,
  usage: &mut HashMap<String, u64>,
  quota_routing_enabled: bool,
  quota_low_threshold_pct: u8,
) -> Result<(String, String), String> {
  let snap = mgr.get_snapshot().await;
  let now = now_ms();
  let strategy = match pool.strategy.as_str() {
    "failover" => Strategy::Failover,
    "least_used" => Strategy::LeastUsed,
    _ => Strategy::RoundRobin,
  };

  // 构建候选账号（含额度信息）
  let mut candidates: Vec<AccountCandidate> = Vec::new();
  for key in &pool.account_keys {
    let Some((pid, uid)) = parse_account_key(key) else {
      continue;
    };
    let present =
      snap.accounts.iter().any(|a| a.provider_id.as_str() == pid.as_str() && a.uuid == uid);
    let cooling_until = cooling.get(key).copied().unwrap_or(0);
    let last_used = last_at.get(key).copied().unwrap_or(0);
    let count = usage.get(key).copied().unwrap_or(0);
    let (quota_used_pct, quota_depleted) = if quota_routing_enabled {
      snap
        .accounts
        .iter()
        .find(|a| a.provider_id.as_str() == pid.as_str() && a.uuid == uid)
        .map(|a| {
          let eval = crate::session_manager::evaluate_account_quota(a);
          (eval.effective_used_pct, eval.depleted)
        })
        .unwrap_or((50, false))
    } else {
      (0, false)
    };
    candidates.push(AccountCandidate {
      key: key.clone(),
      present,
      cooling_until_ms: cooling_until,
      last_used_ms: last_used,
      usage_count: count,
      quota_used_pct,
      quota_depleted,
    });
  }

  if candidates.is_empty() {
    return Err("账号池内没有可用的协议账号".to_string());
  }

  let params = SelectParams {
    strategy,
    now_ms: now,
    min_interval_ms: min_interval_secs.saturating_mul(1000),
    quota_routing_enabled,
    quota_low_threshold_pct,
  };
  let result = select_account(&candidates, cursor, &params)?;
  // 记录使用次数
  *usage.entry(result.key.clone()).or_insert(0) += 1;
  last_at.insert(result.key.clone(), now);
  cooling.remove(&result.key);
  parse_account_key(&result.key).ok_or_else(|| "账号键格式错误".to_string())
}

// ---- HTTP 处理 ----

async fn read_http_request(
  stream: &mut TcpStream,
) -> Result<(String, String, HashMap<String, String>, Vec<u8>), String> {
  let mut buf = vec![0u8; 64 * 1024];
  let mut data = Vec::new();
  let mut header_end = None;
  // 先读头部
  loop {
    let n = stream.read(&mut buf).await.map_err(|e| format!("读取请求失败: {e}"))?;
    if n == 0 {
      break;
    }
    data.extend_from_slice(&buf[..n]);
    if let Some(pos) = find_subsequence(&data, b"\r\n\r\n") {
      header_end = Some(pos + 4);
      break;
    }
    if data.len() > 1024 * 1024 {
      return Err("请求头过大".to_string());
    }
  }
  let header_end = header_end.ok_or_else(|| "请求头不完整".to_string())?;
  let header_bytes = &data[..header_end];
  let header_str =
    std::str::from_utf8(header_bytes).map_err(|_| "请求头不是合法 UTF-8".to_string())?.to_string();
  let mut lines = header_str.split("\r\n");
  let request_line = lines.next().unwrap_or("").to_string();
  let (method, path) = {
    let mut parts = request_line.split_whitespace();
    (
      parts.next().unwrap_or("").to_string(),
      parts.next().unwrap_or("").to_string(),
    )
  };
  let mut headers = HashMap::new();
  for line in lines {
    if let Some(idx) = line.find(':') {
      let key = line[..idx].trim().to_lowercase();
      let val = line[idx + 1..].trim().to_string();
      headers.insert(key, val);
    }
  }
  // 读取 body
  let content_length: usize =
    headers.get("content-length").and_then(|v| v.parse().ok()).unwrap_or(0);
  let mut body = data[header_end..].to_vec();
  while body.len() < content_length {
    let n = stream.read(&mut buf).await.map_err(|e| format!("读取请求体失败: {e}"))?;
    if n == 0 {
      break;
    }
    body.extend_from_slice(&buf[..n]);
  }
  body.truncate(content_length);
  Ok((method, path, headers, body))
}

fn find_subsequence(haystack: &[u8], needle: &[u8]) -> Option<usize> {
  haystack.windows(needle.len()).position(|window| window == needle)
}

fn http_response(status: u16, body: &str, content_type: &str) -> Vec<u8> {
  let reason = match status {
    200 => "OK",
    401 => "Unauthorized",
    404 => "Not Found",
    405 => "Method Not Allowed",
    429 => "Too Many Requests",
    500 => "Internal Server Error",
    501 => "Not Implemented",
    _ => "OK",
  };
  let body_bytes = body.as_bytes();
  let mut out = format!(
    "HTTP/1.1 {status} {reason}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nConnection: close\r\nAccess-Control-Allow-Origin: *\r\n\r\n",
    body_bytes.len()
  )
  .into_bytes();
  out.extend_from_slice(body_bytes);
  out
}

fn is_authorized(cfg: &LocalGatewayConfig, headers: &HashMap<String, String>) -> bool {
  if cfg.api_key.trim().is_empty() {
    return true;
  }
  if let Some(auth) = headers.get("authorization") {
    let expected = format!("Bearer {}", cfg.api_key.trim());
    return auth.trim().eq_ignore_ascii_case(&expected);
  }
  if let Some(key) = headers.get("x-api-key") {
    return key.trim() == cfg.api_key.trim();
  }
  false
}

fn openai_models_response() -> String {
  serde_json::json!({
    "object": "list",
    "data": [
      { "id": "muse", "object": "model", "owned_by": "multi-ai" },
      { "id": "hark", "object": "model", "owned_by": "multi-ai" },
      { "id": "cue", "object": "model", "owned_by": "multi-ai" },
      { "id": "xiaodou", "object": "model", "owned_by": "multi-ai" },
      { "id": "dot", "object": "model", "owned_by": "multi-ai" },
      { "id": "gemini", "object": "model", "owned_by": "multi-ai" }
    ]
  })
  .to_string()
}

fn openai_error(status: u16, code: &str, message: &str) -> Vec<u8> {
  let body = serde_json::json!({
    "error": {
      "message": message,
      "type": code,
      "code": code,
    }
  });
  http_response(status, &body.to_string(), "application/json")
}

async fn handle_chat_completions(
  app: &AppHandle,
  mgr: &Arc<SessionManager>,
  state: &GatewayState,
  cfg: &LocalGatewayConfig,
  body: &[u8],
) -> Vec<u8> {
  let parsed: serde_json::Value = match serde_json::from_slice(body) {
    Ok(v) => v,
    Err(e) => {
      return openai_error(400, "invalid_request_error", &format!("invalid json: {e}"));
    }
  };
  let model = parsed.get("model").and_then(|v| v.as_str()).unwrap_or("").to_string();
  let messages = parsed.get("messages").and_then(|v| v.as_array()).cloned().unwrap_or_default();
  let stream = parsed.get("stream").and_then(|v| v.as_bool()).unwrap_or(false);
  let prompt = build_prompt_from_messages(&messages);

  // 选池
  let pool = cfg
    .pools
    .iter()
    .find(|p| p.enabled && p.model_alias.eq_ignore_ascii_case(&model))
    .or_else(|| cfg.pools.iter().find(|p| p.enabled));
  let pool = match pool {
    Some(p) => p,
    None => {
      return openai_error(404, "model_not_found", "no enabled pool matches model");
    }
  };

  // 并发上限：获取信号量许可（无则等待）
  let _permit = match state.concurrency.clone().acquire_owned().await {
    Ok(p) => p,
    Err(_) => {
      return openai_error(503, "server_busy", "gateway shutting down");
    }
  };
  state.in_flight.fetch_add(1, Ordering::Relaxed);

  let mut cursor_guard = state.pool_cursor.lock().await;
  let mut cooling_guard = state.cooling_until.lock().await;
  let mut last_at_guard = state.last_account_at.lock().await;
  let mut usage_guard = state.account_usage.lock().await;
  let cursor = cursor_guard.entry(pool.id.clone()).or_insert(0usize);
  let min_interval = cfg.min_account_interval_secs.unwrap_or(0);
  let error_cooldown = cfg.error_cooldown_secs.unwrap_or(60);
  let quota_enabled = cfg.quota_routing_enabled.unwrap_or(true);
  let quota_threshold = cfg.quota_low_threshold_pct.unwrap_or(80);
  let (pid, uid) = match pick_account_for_pool(
    mgr,
    pool,
    cursor,
    min_interval,
    &mut cooling_guard,
    &mut last_at_guard,
    &mut usage_guard,
    quota_enabled,
    quota_threshold,
  )
  .await
  {
    Ok(v) => v,
    Err(e) => {
      drop(cursor_guard);
      drop(cooling_guard);
      drop(last_at_guard);
      drop(usage_guard);
      state.in_flight.fetch_sub(1, Ordering::Relaxed);
      state.error_requests.fetch_add(1, Ordering::Relaxed);
      return openai_error(503, "server_error", &e);
    }
  };
  drop(cursor_guard);
  drop(cooling_guard);
  drop(last_at_guard);
  drop(usage_guard);

  // 转发到账号（带超时）
  let timeout_secs = cfg.request_timeout_secs.unwrap_or(90).clamp(1, 3600);
  let timeout = std::time::Duration::from_secs(timeout_secs);
  let result =
    tokio::time::timeout(timeout, mgr.send_direct_message(app, &pid, &uid, &prompt, None)).await;
  let result = match result {
    Ok(r) => r,
    Err(_) => {
      let mut cooling_guard = state.cooling_until.lock().await;
      cooling_guard.insert(format!("{pid}::{uid}"), now_ms() + error_cooldown * 1000);
      drop(cooling_guard);
      state.in_flight.fetch_sub(1, Ordering::Relaxed);
      state.error_requests.fetch_add(1, Ordering::Relaxed);
      if let Ok(mut ps) = state.pool_stats.try_lock() {
        let e = ps.entry(pool.id.clone()).or_insert((0, 0, 0));
        e.0 += 1;
        e.2 += 1;
      }
      return openai_error(504, "timeout", &format!("请求转发超时（{timeout_secs}s）"));
    }
  };
  state.in_flight.fetch_sub(1, Ordering::Relaxed);
  match result {
    Ok(snap) => {
      state.success_requests.fetch_add(1, Ordering::Relaxed);
      if let Ok(mut ps) = state.pool_stats.try_lock() {
        let e = ps.entry(pool.id.clone()).or_insert((0, 0, 0));
        e.0 += 1;
        e.1 += 1;
      }
      let reply = extract_last_reply(&snap, &pid, &uid);
      let content = reply.unwrap_or_else(|| "".to_string());
      if stream {
        let mut out = String::new();
        let chunk = serde_json::json!({
          "id": format!("chatcmpl-{}", uuid::Uuid::new_v4().simple()),
          "object": "chat.completion.chunk",
          "model": model,
          "choices": [{
            "index": 0,
            "delta": { "content": content },
            "finish_reason": null
          }]
        });
        out.push_str(&format!("data: {}\n\n", chunk));
        let done = serde_json::json!({
          "id": format!("chatcmpl-{}", uuid::Uuid::new_v4().simple()),
          "object": "chat.completion.chunk",
          "model": model,
          "choices": [{ "index": 0, "delta": {}, "finish_reason": "stop" }]
        });
        out.push_str(&format!("data: {}\n\ndata: [DONE]\n\n", done));
        http_response(200, &out, "text/event-stream")
      } else {
        let resp = serde_json::json!({
          "id": format!("chatcmpl-{}", uuid::Uuid::new_v4().simple()),
          "object": "chat.completion",
          "created": now_ms() / 1000,
          "model": model,
          "choices": [{ "index": 0, "message": { "role": "assistant", "content": content }, "finish_reason": "stop" }],
          "usage": { "prompt_tokens": 0, "completion_tokens": 0, "total_tokens": 0 }
        });
        http_response(200, &resp.to_string(), "application/json")
      }
    }
    Err(e) => {
      let mut cooling_guard = state.cooling_until.lock().await;
      cooling_guard.insert(format!("{pid}::{uid}"), now_ms() + error_cooldown * 1000);
      drop(cooling_guard);
      state.error_requests.fetch_add(1, Ordering::Relaxed);
      if let Ok(mut ps) = state.pool_stats.try_lock() {
        let ent = ps.entry(pool.id.clone()).or_insert((0, 0, 0));
        ent.0 += 1;
        ent.2 += 1;
      }
      openai_error(500, "api_error", &e)
    }
  }
}

fn build_prompt_from_messages(messages: &[serde_json::Value]) -> String {
  let mut out = String::new();
  for m in messages {
    let role = m.get("role").and_then(|v| v.as_str()).unwrap_or("user");
    let content = m.get("content").and_then(|v| v.as_str()).unwrap_or("");
    match role {
      "system" => out.push_str(&format!("[系统] {content}\n")),
      "assistant" => out.push_str(&format!("[助手] {content}\n")),
      _ => out.push_str(&format!("{content}\n")),
    }
  }
  out.trim_end().to_string()
}

fn extract_last_reply(
  snap: &crate::session_manager::ManagerSnapshot,
  pid: &str,
  uid: &str,
) -> Option<String> {
  let chat = snap.cue_direct_chats.iter().find(|c| {
    c.provider_id.as_ref().map(|p| p.as_str()).unwrap_or("cue") == pid && c.account_uuid == uid
  })?;
  chat.messages.iter().rev().find(|m| m.role != "user").map(|m| m.content.clone())
}

async fn serve_connection(
  app: AppHandle,
  mgr: Arc<SessionManager>,
  state: Arc<GatewayState>,
  mut stream: TcpStream,
) {
  let (method, path, headers, body) = match read_http_request(&mut stream).await {
    Ok(v) => v,
    Err(e) => {
      let _ = stream.write_all(&openai_error(400, "bad_request", &e)).await;
      return;
    }
  };
  let cfg = state.cfg.clone();
  if !is_authorized(&cfg, &headers) {
    let _ = stream.write_all(&openai_error(401, "authentication_error", "unauthorized")).await;
    return;
  }
  state.total_requests.fetch_add(1, Ordering::Relaxed);

  let response = if method == "GET" && path.starts_with("/v1/models") {
    http_response(200, &openai_models_response(), "application/json")
  } else if method == "POST" && (path == "/v1/chat/completions" || path == "/chat/completions") {
    handle_chat_completions(&app, &mgr, &state, &cfg, &body).await
  } else if path.starts_with("/v1/images/")
    || path.starts_with("/v1/videos")
    || path.starts_with("/v1/media/")
  {
    if cfg.media_enabled.unwrap_or(false) {
      http_response(
        501,
        r#"{"error":{"message":"media generation not implemented in open gateway"}}"#,
        "application/json",
      )
    } else {
      openai_error(403, "permission_error", "media disabled by gateway config")
    }
  } else {
    openai_error(404, "not_found", "not found")
  };
  let _ = stream.write_all(&response).await;
}

async fn run_server(app: AppHandle, mgr: Arc<SessionManager>, state: Arc<GatewayState>) {
  let addr = SocketAddr::from(([0, 0, 0, 0], state.cfg.port));
  let listener = match TcpListener::bind(addr).await {
    Ok(l) => l,
    Err(e) => {
      *state.last_error.lock().await = Some(format!("监听失败: {e}"));
      state.running.store(false, Ordering::Relaxed);
      return;
    }
  };
  state.running.store(true, Ordering::Relaxed);
  *state.addr.lock().await = Some(addr);
  set_global_state(Arc::clone(&state));
  loop {
    let accept = listener.accept();
    tokio::select! {
      _ = state.shutdown.notified() => {
        break;
      }
      result = accept => {
        match result {
          Ok((stream, _peer)) => {
            let app = app.clone();
            let mgr = Arc::clone(&mgr);
            let state = Arc::clone(&state);
            tauri::async_runtime::spawn(async move {
              serve_connection(app, mgr, state, stream).await;
            });
          }
          Err(_) => {
            break;
          }
        }
      }
    }
  }
  state.running.store(false, Ordering::Relaxed);
}

// ---- Tauri 命令 ----

#[tauri::command]
pub async fn get_local_gateway_status(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
) -> Result<LocalGatewayStatus, String> {
  if webview.label() != "manager" {
    return Err("仅账号管理页可以查看 API 网关状态".to_string());
  }
  let cfg = load_config(&app);
  if let Some(state) = global_state() {
    let mut status = build_status(&state);
    status.running = state.running.load(Ordering::Relaxed);
    status.total_requests = state.total_requests.load(Ordering::Relaxed);
    status.last_error = state.last_error.lock().await.clone();
    return Ok(status);
  }
  let state = GatewayState::new(cfg);
  let _ = mgr;
  Ok(build_status(&state))
}

#[tauri::command]
pub async fn update_local_gateway_config(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  config: LocalGatewayConfig,
  regenerate_key: Option<bool>,
) -> Result<LocalGatewayStatus, String> {
  if webview.label() != "manager" {
    return Err("仅账号管理页可以配置 API 网关".to_string());
  }
  let mut cfg = config;
  if cfg.port < 1024 {
    cfg.port = DEFAULT_GATEWAY_PORT;
  }
  // 自动生成 key
  if regenerate_key.unwrap_or(false) || cfg.api_key.trim().is_empty() {
    cfg.api_key = format!("sk-mai-{}", uuid::Uuid::new_v4().simple());
  }
  // 停止旧服务
  if let Some(old) = global_state() {
    old.shutdown.notify_one();
    clear_global_state();
    // 给旧监听一个短暂时间释放端口
    tokio::time::sleep(std::time::Duration::from_millis(80)).await;
  }
  save_config(&app, &cfg);
  // 若启用则启动
  if cfg.enabled {
    let state = Arc::new(GatewayState::new(cfg.clone()));
    tauri::async_runtime::spawn(run_server(app.clone(), mgr.inner().clone(), Arc::clone(&state)));
    // 稍等监听结果
    tokio::time::sleep(std::time::Duration::from_millis(120)).await;
    if let Some(s) = global_state() {
      return Ok(build_status(&s));
    }
    let mut status = build_status(&state);
    status.last_error = state.last_error.lock().await.clone();
    return Ok(status);
  }
  let state = GatewayState::new(cfg);
  let _ = mgr;
  Ok(build_status(&state))
}

#[tauri::command]
pub async fn test_local_gateway_pool(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  pool_id: String,
) -> Result<LocalGatewayPoolTestResult, String> {
  if webview.label() != "manager" {
    return Err("仅账号管理页可以测试 API 网关账号池".to_string());
  }
  let cfg = load_config(&app);
  let pool = cfg
    .pools
    .iter()
    .find(|p| p.id == pool_id)
    .cloned()
    .ok_or_else(|| "未找到账号池".to_string())?;
  let start = now_ms();
  let mut cursor = 0usize;
  let mut cooling = HashMap::new();
  let mut last_at = HashMap::new();
  let mut usage = HashMap::new();
  let (pid, uid) = match pick_account_for_pool(
    mgr.inner(),
    &pool,
    &mut cursor,
    cfg.min_account_interval_secs.unwrap_or(0),
    &mut cooling,
    &mut last_at,
    &mut usage,
    cfg.quota_routing_enabled.unwrap_or(true),
    cfg.quota_low_threshold_pct.unwrap_or(80),
  )
  .await
  {
    Ok(v) => v,
    Err(e) => {
      return Ok(LocalGatewayPoolTestResult {
        ok: false,
        account_label: None,
        reply_preview: None,
        latency_ms: now_ms().saturating_sub(start),
        error: Some(e),
      });
    }
  };
  let snap =
    match mgr.send_direct_message(&app, &pid, &uid, "请回复「OK」以测试连通性。", None).await
    {
      Ok(s) => s,
      Err(e) => {
        return Ok(LocalGatewayPoolTestResult {
          ok: false,
          account_label: Some(format!("{pid}::{uid}")),
          reply_preview: None,
          latency_ms: now_ms().saturating_sub(start),
          error: Some(e),
        });
      }
    };
  let label = snap
    .accounts
    .iter()
    .find(|a| a.provider_id.as_str() == pid.as_str() && a.uuid == uid)
    .map(|a| a.alias.clone())
    .unwrap_or_else(|| format!("{pid}::{uid}"));
  let reply = extract_last_reply(&snap, &pid, &uid);
  Ok(LocalGatewayPoolTestResult {
    ok: reply.is_some(),
    account_label: Some(label),
    reply_preview: reply.map(|r| r.chars().take(80).collect()),
    latency_ms: now_ms().saturating_sub(start),
    error: None,
  })
}

// 启动时按配置自启（失败不阻断启动）
pub async fn start_if_enabled(app: AppHandle, mgr: Arc<SessionManager>) {
  let cfg = load_config(&app);
  if !cfg.enabled {
    return;
  }
  let state = Arc::new(GatewayState::new(cfg));
  tauri::async_runtime::spawn(run_server(app, mgr, state));
}

// 供扩展层 / 退出时停止
#[allow(dead_code)]
pub fn stop_global() {
  if let Some(old) = global_state() {
    old.shutdown.notify_one();
  }
  clear_global_state();
}
