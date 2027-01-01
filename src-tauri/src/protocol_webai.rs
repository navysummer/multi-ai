//! 网页内部接口原生协议引擎（配置表驱动）。
//! 鉴权复用账号已登录 cookie；失败统一 FallbackWebView 降级并带诊断。
//! 覆盖：chatgpt / claude / grok / perplexity / mistral / deepseek / kimi / chatglm。
//! 其余平台审计结论见 docs/native-protocol-audit.md（强签名/风控/需本地 token，暂网页通道）。

use crate::protocol_client::{
  build_protocol_http_client, format_reqwest_error, ProtocolOutcome, ProtocolReply, CHROME_UA,
  DirectUploadAttachment,
};
use reqwest::header::{HeaderMap, HeaderValue, ACCEPT, CONTENT_TYPE, COOKIE, ORIGIN, REFERER, USER_AGENT};
use serde_json::{json, Value};

pub const NATIVE_WEBAI_PROVIDERS: &[&str] = &[
  "chatgpt", "claude", "grok", "perplexity", "mistral", "deepseek", "kimi", "chatglm",
];

pub fn is_native_webai(provider_id: &str) -> bool {
  NATIVE_WEBAI_PROVIDERS.contains(&provider_id)
}

fn headers(cookie: &str, origin: &str, referer: &str) -> HeaderMap {
  let mut h = HeaderMap::new();
  h.insert(USER_AGENT, HeaderValue::from_static(CHROME_UA));
  h.insert(ACCEPT, HeaderValue::from_static("text/event-stream, application/json"));
  h.insert(CONTENT_TYPE, HeaderValue::from_static("application/json"));
  if let Ok(v) = HeaderValue::from_str(cookie) { h.insert(COOKIE, v); }
  if let Ok(v) = HeaderValue::from_str(origin) { h.insert(ORIGIN, v); }
  if let Ok(v) = HeaderValue::from_str(referer) { h.insert(REFERER, v); }
  h
}

fn cookie_value(cookie: &str, name: &str) -> Option<String> {
  cookie.split(';').filter_map(|p| {
    let (k, v) = p.trim().split_once('=')?;
    if k == name && !v.is_empty() { Some(v.to_string()) } else { None }
  }).next()
}

/// 从 SSE/NDJSON 文本中按平台提取增量文本（纯逻辑，logic-check 有镜像测试）。
pub fn extract_stream_text(provider: &str, raw: &str) -> String {
  let mut out = String::new();
  let mut last_full = String::new();
  for line in raw.lines() {
    let data = line.trim().strip_prefix("data:").map(|s| s.trim()).unwrap_or(line.trim());
    if data.is_empty() || data == "[DONE]" { continue; }
    let Ok(v) = serde_json::from_str::<Value>(data) else { continue };
    match provider {
      "chatgpt" => {
        if let Some(parts) = v.pointer("/message/content/parts").and_then(|p| p.as_array()) {
          if v.pointer("/message/author/role").and_then(|r| r.as_str()) == Some("assistant") {
            let full: String = parts.iter().filter_map(|p| p.as_str()).collect();
            if full.len() > last_full.len() { last_full = full; }
          }
        }
      }
      "claude" => {
        if let Some(t) = v.pointer("/delta/text").and_then(|t| t.as_str()) { out.push_str(t); }
        else if let Some(t) = v.get("completion").and_then(|t| t.as_str()) { out.push_str(t); }
      }
      "grok" => {
        if let Some(t) = v.pointer("/result/response/token").and_then(|t| t.as_str()) { out.push_str(t); }
        else if let Some(t) = v.pointer("/result/response/modelResponse/message").and_then(|t| t.as_str()) {
          if t.len() > last_full.len() { last_full = t.to_string(); }
        }
      }
      "deepseek" => {
        if let Some(t) = v.pointer("/choices/0/delta/content").and_then(|t| t.as_str()) { out.push_str(t); }
        else if let Some(t) = v.get("v").and_then(|t| t.as_str()) { out.push_str(t); }
      }
      "kimi" => {
        if v.get("event").and_then(|e| e.as_str()) == Some("cmpl") {
          if let Some(t) = v.get("text").and_then(|t| t.as_str()) { out.push_str(t); }
        }
      }
      "chatglm" => {
        if let Some(parts) = v.pointer("/parts").and_then(|p| p.as_array()) {
          for part in parts {
            if let Some(t) = part.pointer("/content/0/text").and_then(|t| t.as_str()) {
              if t.len() > last_full.len() { last_full = t.to_string(); }
            }
          }
        }
      }
      "perplexity" => {
        if let Some(t) = v.get("answer").and_then(|t| t.as_str()) {
          if t.len() > last_full.len() { last_full = t.to_string(); }
        }
      }
      "mistral" => {
        if let Some(t) = v.pointer("/choices/0/delta/content").and_then(|t| t.as_str()) { out.push_str(t); }
        else if let Some(t) = v.pointer("/message/content").and_then(|t| t.as_str()) {
          if t.len() > last_full.len() { last_full = t.to_string(); }
        }
      }
      _ => {}
    }
  }
  if out.is_empty() { last_full } else { out }
}

fn fallback(provider: &str, stage: &str, status: u16, body: &str) -> ProtocolOutcome<ProtocolReply> {
  let detail: String = body.chars().take(300).collect();
  ProtocolOutcome::FallbackWebView(format!(
    "{provider} 原生协议暂不可用（{stage} HTTP {status}），已自动切换为网页通道，请继续在网页中操作。诊断：{detail}"
  ))
}

pub async fn send_and_stream_reply(
  provider_id: &str,
  proxy_url: Option<&url::Url>,
  cookie_header: &str,
  prompt: &str,
  attachments: &[DirectUploadAttachment],
  progress_tx: Option<tokio::sync::mpsc::UnboundedSender<String>>,
) -> ProtocolOutcome<ProtocolReply> {
  if !attachments.is_empty() {
    return ProtocolOutcome::FallbackWebView(format!(
      "{provider_id} 原生协议暂不支持附件，已自动切换为网页通道，请继续在网页中操作。"
    ));
  }
  let client = match build_protocol_http_client(proxy_url, 150) {
    Ok(c) => c,
    Err(e) => return ProtocolOutcome::FallbackWebView(e),
  };
  let result = send_inner(provider_id, &client, cookie_header, prompt).await;
  match result {
    Ok(text) if !text.trim().is_empty() => {
      if let Some(tx) = progress_tx { let _ = tx.send(text.clone()); }
      ProtocolOutcome::Ok(ProtocolReply { text, media: Vec::new(), thread_url: None })
    }
    Ok(_) => fallback(provider_id, "empty-reply", 200, "empty"),
    Err(outcome) => outcome,
  }
}

async fn post_text(
  provider: &str, client: &reqwest::Client, url: &str, hdrs: HeaderMap, body: Value,
) -> Result<String, ProtocolOutcome<ProtocolReply>> {
  let resp = client.post(url).headers(hdrs).json(&body).send().await
    .map_err(|e| ProtocolOutcome::FallbackWebView(format!(
      "{provider} 原生协议连接失败，已自动切换为网页通道。诊断：{}", format_reqwest_error(&e))))?;
  let status = resp.status().as_u16();
  let text = resp.text().await.unwrap_or_default();
  if status == 401 || status == 403 {
    return Err(ProtocolOutcome::NeedsAuth(format!("{provider} 登录状态失效（HTTP {status}），请重新登录")));
  }
  if !(200..300).contains(&status) { return Err(fallback(provider, "send", status, &text)); }
  Ok(text)
}

async fn get_json(
  provider: &str, client: &reqwest::Client, url: &str, hdrs: HeaderMap,
) -> Result<Value, ProtocolOutcome<ProtocolReply>> {
  let resp = client.get(url).headers(hdrs).send().await
    .map_err(|e| ProtocolOutcome::FallbackWebView(format!(
      "{provider} 原生协议连接失败，已自动切换为网页通道。诊断：{}", format_reqwest_error(&e))))?;
  let status = resp.status().as_u16();
  let text = resp.text().await.unwrap_or_default();
  if status == 401 || status == 403 {
    return Err(ProtocolOutcome::NeedsAuth(format!("{provider} 登录状态失效（HTTP {status}），请重新登录")));
  }
  if !(200..300).contains(&status) { return Err(fallback(provider, "session", status, &text)); }
  serde_json::from_str(&text).map_err(|_| fallback(provider, "session-parse", status, &text))
}

async fn send_inner(
  provider: &str, client: &reqwest::Client, cookie: &str, prompt: &str,
) -> Result<String, ProtocolOutcome<ProtocolReply>> {
  match provider {
    "chatgpt" => {
      let session = get_json(provider, client, "https://chatgpt.com/api/auth/session",
        headers(cookie, "https://chatgpt.com", "https://chatgpt.com/")).await?;
      let token = session.get("accessToken").and_then(|t| t.as_str()).ok_or_else(||
        ProtocolOutcome::NeedsAuth("ChatGPT 登录状态失效，请重新登录".to_string()))?;
      let mut h = headers(cookie, "https://chatgpt.com", "https://chatgpt.com/");
      if let Ok(v) = HeaderValue::from_str(&format!("Bearer {token}")) {
        h.insert(reqwest::header::AUTHORIZATION, v);
      }
      let body = json!({
        "action": "next",
        "messages": [{"id": uuid::Uuid::new_v4().to_string(), "author": {"role": "user"},
          "content": {"content_type": "text", "parts": [prompt]}}],
        "parent_message_id": uuid::Uuid::new_v4().to_string(),
        "model": "auto", "timezone_offset_min": -480,
        "history_and_training_disabled": false, "conversation_mode": {"kind": "primary_assistant"},
        "force_paragen": false, "force_rate_limit": false, "websocket_request_id": uuid::Uuid::new_v4().to_string()
      });
      let raw = post_text(provider, client, "https://chatgpt.com/backend-api/conversation", h, body).await?;
      Ok(extract_stream_text(provider, &raw))
    }
    "claude" => {
      let orgs = get_json(provider, client, "https://claude.ai/api/organizations",
        headers(cookie, "https://claude.ai", "https://claude.ai/")).await?;
      let org = orgs.as_array().and_then(|a| a.first())
        .and_then(|o| o.get("uuid")).and_then(|u| u.as_str())
        .ok_or_else(|| ProtocolOutcome::NeedsAuth("Claude 登录状态失效，请重新登录".to_string()))?
        .to_string();
      let conv = post_text(provider, client,
        &format!("https://claude.ai/api/organizations/{org}/chat_conversations"),
        headers(cookie, "https://claude.ai", "https://claude.ai/"),
        json!({"uuid": uuid::Uuid::new_v4().to_string(), "name": ""})).await?;
      let conv_id = serde_json::from_str::<Value>(&conv).ok()
        .and_then(|v| v.get("uuid").and_then(|u| u.as_str()).map(|s| s.to_string()))
        .ok_or_else(|| fallback(provider, "create-conversation", 200, &conv))?;
      let raw = post_text(provider, client,
        &format!("https://claude.ai/api/organizations/{org}/chat_conversations/{conv_id}/completion"),
        headers(cookie, "https://claude.ai", "https://claude.ai/"),
        json!({"prompt": prompt, "parent_message_uuid": uuid::Uuid::nil().to_string(),
          "timezone": "Asia/Shanghai", "attachments": [], "files": [], "sync_sources": [],
          "rendering_mode": "messages"})).await?;
      Ok(extract_stream_text(provider, &raw))
    }
    "grok" => {
      let body = json!({
        "temporary": false, "modelName": "grok-4", "message": prompt,
        "fileAttachments": [], "imageAttachments": [], "disableSearch": false,
        "enableImageGeneration": true, "returnImageBytes": false, "returnRawGrokInXaiRequest": false,
        "enableImageStreaming": true, "imageGenerationCount": 2, "forceConcise": false,
        "toolOverrides": {}, "enableSideBySide": true, "sendFinalMetadata": true,
        "isReasoning": false, "webpageUrls": [], "disableTextFollowUps": false
      });
      let raw = post_text(provider, client, "https://grok.com/rest/app-chat/conversations/new",
        headers(cookie, "https://grok.com", "https://grok.com/"), body).await?;
      Ok(extract_stream_text(provider, &raw))
    }
    "perplexity" => {
      let body = json!({
        "params": {"attachments": [], "language": "zh-CN", "timezone": "Asia/Shanghai",
          "search_focus": "internet", "sources": ["web"], "model_preference": "turbo",
          "is_related_query": false, "is_sponsored": false, "prompt_source": "user",
          "query_source": "home", "version": "2.18"},
        "query_str": prompt
      });
      let raw = post_text(provider, client, "https://www.perplexity.ai/rest/sse/perplexity_ask",
        headers(cookie, "https://www.perplexity.ai", "https://www.perplexity.ai/"), body).await?;
      Ok(extract_stream_text(provider, &raw))
    }
    "mistral" => {
      let body = json!({"chatId": null, "content": prompt, "files": [], "mode": "chat"});
      let raw = post_text(provider, client, "https://chat.mistral.ai/api/chat",
        headers(cookie, "https://chat.mistral.ai", "https://chat.mistral.ai/chat"), body).await?;
      Ok(extract_stream_text(provider, &raw))
    }
    "deepseek" => {
      let token = cookie_value(cookie, "userToken")
        .or_else(|| cookie_value(cookie, "ds_session_id"))
        .ok_or_else(|| ProtocolOutcome::FallbackWebView(
          "DeepSeek 原生协议需要网页登录 token（当前 cookie 中未找到），已自动切换为网页通道，请继续在网页中操作。".to_string()))?;
      let mut h = headers(cookie, "https://chat.deepseek.com", "https://chat.deepseek.com/");
      if let Ok(v) = HeaderValue::from_str(&format!("Bearer {token}")) {
        h.insert(reqwest::header::AUTHORIZATION, v);
      }
      let session = post_text(provider, client, "https://chat.deepseek.com/api/v0/chat_session/create",
        h.clone(), json!({"character_id": null})).await?;
      let session_id = serde_json::from_str::<Value>(&session).ok()
        .and_then(|v| v.pointer("/data/biz_data/id").and_then(|i| i.as_str()).map(|s| s.to_string()))
        .ok_or_else(|| fallback(provider, "create-session", 200, &session))?;
      let raw = post_text(provider, client, "https://chat.deepseek.com/api/v0/chat/completion", h,
        json!({"chat_session_id": session_id, "parent_message_id": null, "prompt": prompt,
          "ref_file_ids": [], "thinking_enabled": false, "search_enabled": false})).await?;
      Ok(extract_stream_text(provider, &raw))
    }
    "kimi" => {
      let token = cookie_value(cookie, "kimi-auth")
        .or_else(|| cookie_value(cookie, "access_token"))
        .ok_or_else(|| ProtocolOutcome::FallbackWebView(
          "Kimi 原生协议需要网页登录 token（当前 cookie 中未找到），已自动切换为网页通道，请继续在网页中操作。".to_string()))?;
      let mut h = headers(cookie, "https://www.kimi.com", "https://www.kimi.com/");
      if let Ok(v) = HeaderValue::from_str(&format!("Bearer {token}")) {
        h.insert(reqwest::header::AUTHORIZATION, v);
      }
      let chat = post_text(provider, client, "https://www.kimi.com/api/chat", h.clone(),
        json!({"name": "未命名会话", "born_from": "home", "kimiplus_id": "kimi", "is_example": false, "source": "web", "tags": []})).await?;
      let chat_id = serde_json::from_str::<Value>(&chat).ok()
        .and_then(|v| v.get("id").and_then(|i| i.as_str()).map(|s| s.to_string()))
        .ok_or_else(|| fallback(provider, "create-chat", 200, &chat))?;
      let raw = post_text(provider, client,
        &format!("https://www.kimi.com/api/chat/{chat_id}/completion/stream"), h,
        json!({"kimiplus_id": "kimi", "extend": {"sidebar": true}, "model": "k2",
          "messages": [{"role": "user", "content": prompt}], "refs": [], "history": [],
          "scene_labels": [], "use_search": false, "born_from": "home"})).await?;
      Ok(extract_stream_text(provider, &raw))
    }
    "chatglm" => {
      let token = cookie_value(cookie, "chatglm_refresh_token")
        .or_else(|| cookie_value(cookie, "access_token"))
        .ok_or_else(|| ProtocolOutcome::FallbackWebView(
          "智谱清言原生协议需要网页登录 token（当前 cookie 中未找到），已自动切换为网页通道，请继续在网页中操作。".to_string()))?;
      let mut h = headers(cookie, "https://chatglm.cn", "https://chatglm.cn/main/alltoolsdetail");
      if let Ok(v) = HeaderValue::from_str(&format!("Bearer {token}")) {
        h.insert(reqwest::header::AUTHORIZATION, v);
      }
      let raw = post_text(provider, client, "https://chatglm.cn/chatglm/backend-api/assistant/stream", h,
        json!({"assistant_id": "65940acff94777010aa6b796", "conversation_id": "",
          "project_id": "", "chat_type": "user_chat",
          "messages": [{"role": "user", "content": [{"type": "text", "text": prompt}]}],
          "meta_data": {"channel": "", "draft_id": "", "if_plus_model": false, "input_question_type": "xxxx", "is_test": false, "platform": "pc"}})).await?;
      Ok(extract_stream_text(provider, &raw))
    }
    _ => Err(ProtocolOutcome::FallbackWebView(format!(
      "{provider} 为网页通道，请在网页中操作。"))),
  }
}
