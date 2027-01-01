// 造化坊（Studio）开源实现（去 Pro 版）。
//
// 提供与 Pro 版兼容的四个 MCP 工具：
//   - multi_ai_studio_list_projects
//   - multi_ai_studio_create_workflow
//   - multi_ai_studio_run_workflow
//   - multi_ai_studio_get_status
// 数据以 JSON 文件存于 app_data_dir/studio_projects.json。
// 运行节点：text/asset 直通；ai_write 通过令牌单聊生成文本；
// ai_image/ai_video 通过令牌直聊媒体通道产出真实图片/视频 URL 或本地缓存路径；
// export 汇总上游文本产物。

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::Arc;
use tauri::{AppHandle, Manager};

use crate::session_manager::SessionManager;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StudioNode {
  pub key: String,
  pub kind: String,
  #[serde(default)]
  pub title: String,
  #[serde(default)]
  pub prompt: String,
  #[serde(default)]
  pub image_path: Option<String>,
  #[serde(default)]
  pub duration_secs: Option<f64>,
  #[serde(default)]
  pub aspect_ratio: Option<String>,
  #[serde(default)]
  pub candidate_count: Option<f64>,
  #[serde(default)]
  pub provider_id: Option<String>,
  #[serde(default)]
  pub account_uuid: Option<String>,
  #[serde(default)]
  pub pool_id: Option<String>,
  #[serde(default)]
  pub status: String,
  #[serde(default)]
  pub output: Option<String>,
  #[serde(default)]
  pub output_path: Option<String>,
  #[serde(default)]
  pub error: Option<String>,
  #[serde(default)]
  pub x: f64,
  #[serde(default)]
  pub y: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StudioEdge {
  pub from: String,
  pub to: String,
  #[serde(default)]
  pub from_port: Option<String>,
  #[serde(default)]
  pub to_port: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StudioProject {
  pub id: String,
  pub name: String,
  pub nodes: Vec<StudioNode>,
  #[serde(default)]
  pub edges: Vec<StudioEdge>,
  #[serde(default)]
  pub created_at_ms: u64,
  #[serde(default)]
  pub updated_at_ms: u64,
  #[serde(default)]
  pub running: bool,
  #[serde(default)]
  pub last_run_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct StudioStore {
  pub projects: Vec<StudioProject>,
}

fn now_ms() -> u64 {
  std::time::SystemTime::now()
    .duration_since(std::time::UNIX_EPOCH)
    .map(|d| d.as_millis() as u64)
    .unwrap_or(0)
}

fn store_path(app: &AppHandle) -> std::path::PathBuf {
  app
    .path()
    .app_data_dir()
    .unwrap_or_else(|_| std::path::PathBuf::from("."))
    .join("studio_projects.json")
}

fn load_store(app: &AppHandle) -> StudioStore {
  let path = store_path(app);
  if let Ok(raw) = std::fs::read_to_string(&path) {
    if let Ok(store) = serde_json::from_str::<StudioStore>(&raw) {
      return store;
    }
  }
  StudioStore::default()
}

fn save_store(app: &AppHandle, store: &StudioStore) {
  let path = store_path(app);
  if let Some(parent) = path.parent() {
    let _ = std::fs::create_dir_all(parent);
  }
  if let Ok(json) = serde_json::to_string_pretty(store) {
    let _ = std::fs::write(path, json);
  }
}

fn find_project<'a>(store: &'a StudioStore, id: &str) -> Result<&'a StudioProject, String> {
  store.projects.iter().find(|p| p.id == id).ok_or_else(|| format!("未找到项目「{id}」"))
}

fn auto_layout(nodes: &mut [StudioNode]) {
  let mut col = 0usize;
  let mut row = 0usize;
  for n in nodes.iter_mut() {
    // 简单网格布局：每列 4 个
    let x = 80.0 + (col as f64) * 340.0;
    let y = 60.0 + (row as f64) * 260.0;
    if n.kind == "ai_write" || n.kind == "ai_image" || n.kind == "ai_video" {
      // 这些节点占一行一列
      row += 1;
      if row >= 4 {
        row = 0;
        col += 1;
      }
    }
    let _ = (x, y);
  }
  // 简化：开源版不维护像素坐标（画卷布局在前端按拓扑顺序绘制）
}

fn topological_order(nodes: &[StudioNode], edges: &[StudioEdge]) -> Result<Vec<String>, String> {
  let mut indegree: HashMap<String, usize> = HashMap::new();
  let mut adjacency: HashMap<String, Vec<String>> = HashMap::new();
  for n in nodes {
    indegree.entry(n.key.clone()).or_insert(0);
    adjacency.entry(n.key.clone()).or_default();
  }
  for e in edges {
    if !adjacency.contains_key(&e.from) || !indegree.contains_key(&e.to) {
      continue;
    }
    adjacency.get_mut(&e.from).unwrap().push(e.to.clone());
    *indegree.get_mut(&e.to).unwrap() += 1;
  }
  let mut queue: Vec<String> =
    indegree.iter().filter(|(_, &d)| d == 0).map(|(k, _)| k.clone()).collect();
  queue.sort();
  let mut order = Vec::new();
  while let Some(node) = queue.first().cloned() {
    queue.remove(0);
    order.push(node.clone());
    if let Some(nexts) = adjacency.get(&node) {
      for n in nexts.clone() {
        if let Some(d) = indegree.get_mut(&n) {
          *d = d.saturating_sub(1);
          if *d == 0 {
            queue.push(n.clone());
          }
        }
      }
    }
  }
  if order.len() != nodes.len() {
    return Err("工作流存在环路".to_string());
  }
  Ok(order)
}

async fn run_node(
  app: &AppHandle,
  mgr: &Arc<SessionManager>,
  node: &mut StudioNode,
  upstream: &str,
) -> Result<(), String> {
  match node.kind.as_str() {
    "text" => {
      node.status = "done".to_string();
      node.output = Some(if node.prompt.trim().is_empty() { upstream.to_string() } else { node.prompt.clone() });
      Ok(())
    }
    "pick_image" => {
      let picked = node.image_path.clone().or_else(|| {
        let u = upstream.trim();
        if u.starts_with('/') || u.starts_with("http") { Some(u.to_string()) } else { None }
      });
      match picked {
        Some(path) => {
          node.status = "done".to_string();
          node.output_path = Some(path.clone());
          node.output = Some(path);
        }
        None => {
          node.status = "degraded".to_string();
          node.output = Some(upstream.to_string());
          node.error = Some("选图节点无上游产物且未指定图片".to_string());
        }
      }
      Ok(())
    }
    "asset" => match node.image_path.clone() {
      Some(path) => {
        node.status = "done".to_string();
        node.output_path = Some(path.clone());
        node.output = Some(path);
        Ok(())
      }
      None => Err("参考图节点未指定图片路径".to_string()),
    },
    "ai_write" => {
      let pid = node.provider_id.clone().unwrap_or_else(|| "muse".to_string());
      let uid = node.account_uuid.clone().ok_or_else(|| "ai_write 节点未指定令牌".to_string())?;
      let base = if node.prompt.trim().is_empty() {
        "请根据上游内容撰写一段文案。".to_string()
      } else {
        node.prompt.clone()
      };
      let prompt = if upstream.trim().is_empty() { base } else { format!("{base}\n\n【上游内容】\n{upstream}") };
      let snap = mgr.send_direct_message(app, &pid, &uid, &prompt, None).await?;
      let reply = snap
        .cue_direct_chats
        .iter()
        .find(|c| {
          c.provider_id.as_ref().map(|p| p.as_str()).unwrap_or("cue") == pid.as_str()
            && c.account_uuid == uid
        })
        .and_then(|c| c.messages.iter().rev().find(|m| m.role != "user"))
        .map(|m| m.content.clone());
      match reply {
        Some(text) if !text.trim().is_empty() => {
          node.status = "done".to_string();
          node.output = Some(text);
          Ok(())
        }
        _ => Err("令牌未回传文本（可能未入阁或本源法门不可用）".to_string()),
      }
    }
    "ai_image" | "ai_video" => {
      // 复用既有令牌直聊媒体通道：向支持生图/生视频的令牌发送提示词，
      // 从回复中提取真实图片/视频 URL 或本地缓存路径。
      let pid = node.provider_id.clone().unwrap_or_else(|| "muse".to_string());
      let uid = node
        .account_uuid
        .clone()
        .ok_or_else(|| "该节点未指定令牌（需选择支持媒体生成的令牌）".to_string())?;
      let base = if node.prompt.trim().is_empty() {
        if node.kind == "ai_image" {
          "请生成一张图片：简约古风水墨风格。".to_string()
        } else {
          "请生成一段短视频：简约古风水墨风格。".to_string()
        }
      } else {
        node.prompt.clone()
      };
      let mut hints: Vec<String> = Vec::new();
      if let Some(r) = &node.aspect_ratio { hints.push(format!("画幅 {r}")); }
      if node.kind == "ai_video" {
        if let Some(d) = node.duration_secs { hints.push(format!("时长 {d} 秒")); }
      }
      if node.kind == "ai_image" {
        if let Some(c) = node.candidate_count { hints.push(format!("生成 {c} 张候选")); }
      }
      let base = if hints.is_empty() { base } else { format!("{base}（{}）", hints.join("，")) };
      let prompt = if upstream.trim().is_empty() { base } else { format!("{base}\n\n【上游内容】\n{upstream}") };
      let snap = mgr.send_direct_message(app, &pid, &uid, &prompt, None).await?;
      // 从最近一条非用户传讯中提取媒体
      let media_opt = snap
        .cue_direct_chats
        .iter()
        .find(|c| {
          c.provider_id.as_ref().map(|p| p.as_str()).unwrap_or("cue") == pid.as_str()
            && c.account_uuid == uid
        })
        .and_then(|c| {
          c.messages.iter().rev().find(|m| m.role != "user").and_then(|m| {
            m.media
              .iter()
              .find(|item| item.kind == "image" || item.kind == "video")
              .map(|item| (item.kind.clone(), item.url.clone(), item.local_path.clone()))
          })
        });
      if let Some((_kind, url, local_path)) = media_opt {
        node.status = "done".to_string();
        if let Some(lp) = local_path {
          node.output_path = Some(lp.clone());
          node.output = Some(lp);
        } else {
          node.output = Some(url);
        }
        Ok(())
      } else {
        // 无媒体但有文本回复：输出文本并标记完成
        let text = snap
          .cue_direct_chats
          .iter()
          .find(|c| {
            c.provider_id.as_ref().map(|p| p.as_str()).unwrap_or("cue") == pid.as_str()
              && c.account_uuid == uid
          })
          .and_then(|c| c.messages.iter().rev().find(|m| m.role != "user"))
          .map(|m| m.content.clone());
        if let Some(t) = text {
          if !t.trim().is_empty() {
            node.status = "degraded".to_string();
            node.error = Some("令牌只回传文本，未产出媒体".to_string());
            node.output = Some(t);
            return Ok(());
          }
        }
        node.status = "degraded".to_string();
        node.output =
          Some("令牌未回传媒体，请核准该令牌支持生图/生视频，或改用文本节点。".to_string());
        Ok(())
      }
    }
    "export" => {
      node.status = "done".to_string();
      node.output = Some(upstream.to_string());
      Ok(())
    }
    _ => {
      node.status = "done".to_string();
      node.output = Some("未知节点类型，直通".to_string());
      Ok(())
    }
  }
}

pub async fn execute_studio_tool(
  app: &AppHandle,
  mgr: &Arc<SessionManager>,
  tool_name: &str,
  args: &serde_json::Value,
) -> Result<serde_json::Value, String> {
  match tool_name {
    "multi_ai_studio_list_projects" => {
      let store = load_store(app);
      let projects: Vec<serde_json::Value> = store
        .projects
        .iter()
        .map(|p| {
          serde_json::json!({
            "id": p.id,
            "name": p.name,
            "node_count": p.nodes.len(),
            "created_at_ms": p.created_at_ms,
            "updated_at_ms": p.updated_at_ms,
            "running": p.running,
          })
        })
        .collect();
      Ok(serde_json::json!({ "projects": projects }))
    }
    "multi_ai_studio_create_workflow" => {
      let name = args.get("name").and_then(|v| v.as_str()).unwrap_or("未命名工作流").to_string();
      let nodes_raw = args
        .get("nodes")
        .and_then(|v| v.as_array())
        .ok_or_else(|| "缺少 nodes 数组".to_string())?;
      let mut nodes: Vec<StudioNode> = nodes_raw
        .iter()
        .enumerate()
        .map(|(i, n)| StudioNode {
          key: n
            .get("key")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string())
            .unwrap_or_else(|| format!("n{}", i + 1)),
          kind: n.get("kind").and_then(|v| v.as_str()).unwrap_or("text").to_string(),
          title: n.get("title").and_then(|v| v.as_str()).unwrap_or("").to_string(),
          prompt: n.get("prompt").and_then(|v| v.as_str()).unwrap_or("").to_string(),
          image_path: n.get("image_path").and_then(|v| v.as_str()).map(|s| s.to_string()),
          duration_secs: n.get("duration_secs").and_then(|v| v.as_f64()),
          aspect_ratio: n.get("aspect_ratio").and_then(|v| v.as_str()).map(|s| s.to_string()),
          candidate_count: n.get("candidate_count").and_then(|v| v.as_f64()),
          provider_id: n.get("provider_id").and_then(|v| v.as_str()).map(|s| s.to_string()),
          account_uuid: n.get("account_uuid").and_then(|v| v.as_str()).map(|s| s.to_string()),
          pool_id: n.get("pool_id").and_then(|v| v.as_str()).map(|s| s.to_string()),
          status: "idle".to_string(),
          output: None,
          output_path: None,
          error: None,
          x: n.get("x").and_then(|v| v.as_f64()).unwrap_or(0.0),
          y: n.get("y").and_then(|v| v.as_f64()).unwrap_or(0.0),
        })
        .collect();
      let edges: Vec<StudioEdge> = args
        .get("edges")
        .and_then(|v| v.as_array())
        .map(|arr| {
          arr.iter().map(|e| StudioEdge {
            from: e.get("from").and_then(|v| v.as_str()).unwrap_or("").to_string(),
            to: e.get("to").and_then(|v| v.as_str()).unwrap_or("").to_string(),
            from_port: e.get("from_port").and_then(|v| v.as_str()).map(|s| s.to_string()),
            to_port: e.get("to_port").and_then(|v| v.as_str()).map(|s| s.to_string()),
          })
          .collect::<Vec<StudioEdge>>()
        })
        .unwrap_or_default();
      let auto_run = args.get("auto_run").and_then(|v| v.as_bool()).unwrap_or(false);
      auto_layout(&mut nodes);
      let id = uuid::Uuid::new_v4().simple().to_string();
      let now = now_ms();
      let project = StudioProject {
        id: id.clone(),
        name,
        nodes,
        edges,
        created_at_ms: now,
        updated_at_ms: now,
        running: false,
        last_run_id: None,
      };
      let mut store = load_store(app);
      store.projects.push(project);
      save_store(app, &store);
      let mut run_id: Option<String> = None;
      if auto_run {
        match run_project(app, mgr, &id).await {
          Ok(r) => run_id = Some(r.id),
          Err(e) => return Err(e),
        }
      }
      Ok(serde_json::json!({
        "ok": true,
        "name": store.projects.iter().find(|p| p.id == id).map(|p| p.name.clone()).unwrap_or_default(),
        "project_id": id,
        "run_id": run_id,
      }))
    }
    "multi_ai_studio_run_workflow" => {
      let project_id = args
        .get("project_id")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "缺少 project_id".to_string())?
        .to_string();
      let run = run_project(app, mgr, &project_id).await?;
      Ok(serde_json::json!({
        "ok": true,
        "project_id": project_id,
        "run_id": run.id,
        "status": run.status,
      }))
    }
    "multi_ai_studio_get_status" => {
      let project_id = args
        .get("project_id")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "缺少 project_id".to_string())?
        .to_string();
      let store = load_store(app);
      let project = find_project(&store, &project_id)?;
      let nodes: Vec<serde_json::Value> = project
        .nodes
        .iter()
        .map(|n| {
          serde_json::json!({
            "key": n.key,
            "kind": n.kind,
            "status": n.status,
            "output": n.output,
            "output_path": n.output_path,
            "error": n.error,
          })
        })
        .collect();
      Ok(serde_json::json!({
        "project_id": project_id,
        "running": project.running,
        "last_run_id": project.last_run_id,
        "nodes": nodes,
      }))
    }
    _ => Err(format!("未知创意工作台工具: {tool_name}")),
  }
}

pub struct RunOutcome {
  pub id: String,
  pub status: String,
}

pub async fn run_project(
  app: &AppHandle,
  mgr: &Arc<SessionManager>,
  project_id: &str,
) -> Result<RunOutcome, String> {
  let mut store = load_store(app);
  let idx = store
    .projects
    .iter()
    .position(|p| p.id == project_id)
    .ok_or_else(|| format!("未找到项目「{project_id}」"))?;
  store.projects[idx].running = true;
  store.projects[idx].updated_at_ms = now_ms();
  save_store(app, &store);

  let order = {
    let nodes = store.projects[idx].nodes.clone();
    let edges = store.projects[idx].edges.clone();
    topological_order(&nodes, &edges)?
  };

  let run_id = uuid::Uuid::new_v4().simple().to_string();
  store.projects[idx].last_run_id = Some(run_id.clone());

  // 逐节点执行（仅直属上游下传；失败只阻断下游，独立分支继续）
  let mut outputs: HashMap<String, String> = HashMap::new();
  let mut blocked: std::collections::HashSet<String> = std::collections::HashSet::new();
  for key in &order {
    let preds: Vec<String> = store.projects[idx].edges.iter().filter(|e| &e.to == key).map(|e| e.from.clone()).collect();
    if preds.iter().any(|k| blocked.contains(k)) {
      if let Some(n) = store.projects[idx].nodes.iter_mut().find(|n| &n.key == key) {
        n.status = "error".to_string();
        n.error = Some("上游节点未成，已跳过".to_string());
      }
      blocked.insert(key.clone());
      save_store(app, &store);
      continue;
    }
    let upstream = preds.iter().filter_map(|k| outputs.get(k).cloned()).collect::<Vec<_>>().join("\n\n");
    let node_pos = store.projects[idx]
      .nodes
      .iter()
      .position(|n| &n.key == key)
      .ok_or_else(|| format!("节点「{key}」不存在"))?;
    store.projects[idx].nodes[node_pos].status = "running".to_string();
    save_store(app, &store);
    let mut node = store.projects[idx].nodes[node_pos].clone();
    match run_node(app, mgr, &mut node, &upstream).await {
      Ok(()) => {
        store.projects[idx].nodes[node_pos].status = node.status.clone();
        store.projects[idx].nodes[node_pos].output = node.output.clone();
        store.projects[idx].nodes[node_pos].output_path = node.output_path.clone();
        store.projects[idx].nodes[node_pos].error = node.error.clone();
        if let Some(out) = &node.output {
          if !out.is_empty() { outputs.insert(key.clone(), out.clone()); }
        }
      }
      Err(e) => {
        store.projects[idx].nodes[node_pos].status = "error".to_string();
        store.projects[idx].nodes[node_pos].error = Some(e);
        blocked.insert(key.clone());
      }
    }
    save_store(app, &store);
  }

  store.projects[idx].running = false;
  store.projects[idx].updated_at_ms = now_ms();
  save_store(app, &store);
  let status = if store.projects[idx].nodes.iter().any(|n| n.status == "error") {
    "error".to_string()
  } else {
    "done".to_string()
  };
  Ok(RunOutcome { id: run_id, status })
}

// 前端造化坊与 MCP 共用同一存储：前端拉取合并、回写同步
#[tauri::command]
pub fn list_studio_projects(app: AppHandle) -> Vec<StudioProject> {
  load_store(&app).projects
}

#[tauri::command]
pub fn upsert_studio_project(app: AppHandle, project: StudioProject) {
  let mut store = load_store(&app);
  if let Some(existing) = store.projects.iter_mut().find(|p| p.id == project.id) {
    if existing.running && !project.running && project.updated_at_ms < existing.updated_at_ms {
      return;
    }
    *existing = project;
  } else {
    store.projects.insert(0, project);
  }
  save_store(&app, &store);
}
