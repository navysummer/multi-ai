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
