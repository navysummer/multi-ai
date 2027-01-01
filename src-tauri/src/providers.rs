use serde::{Deserialize, Serialize};
use std::sync::{OnceLock, RwLock};
use url::Url;

#[derive(Debug, Clone, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(transparent)]
pub struct ProviderId(String);

impl ProviderId {
  pub fn muse() -> Self {
    Self("muse".to_string())
  }

  pub fn hark() -> Self {
    Self("hark".to_string())
  }

  pub fn cue() -> Self {
    Self("cue".to_string())
  }

  pub fn xiaodou() -> Self {
    Self("xiaodou".to_string())
  }

  pub fn dot() -> Self {
    Self("dot".to_string())
  }

  pub fn gemini() -> Self {
    Self("gemini".to_string())
  }

  pub fn api() -> Self {
    Self("api".to_string())
  }

  pub fn cli() -> Self {
    Self("cli".to_string())
  }

  pub fn as_str(&self) -> &str {
    &self.0
  }

  pub fn is_muse(&self) -> bool {
    self.0 == "muse"
  }

  pub fn is_hark(&self) -> bool {
    self.0 == "hark"
  }

  pub fn is_cue(&self) -> bool {
    self.0 == "cue"
  }

  pub fn is_xiaodou(&self) -> bool {
    self.0 == "xiaodou"
  }

  pub fn is_dot(&self) -> bool {
    self.0 == "dot"
  }

  pub fn is_gemini(&self) -> bool {
    self.0 == "gemini"
  }

  pub fn is_grok(&self) -> bool {
    self.0 == "grok"
  }

  pub fn is_instinct(&self) -> bool {
    self.0 == "instinct"
  }

  pub fn is_api(&self) -> bool {
    self.0 == "api"
  }

  pub fn is_cli(&self) -> bool {
    self.0 == "cli"
  }

  #[cfg_attr(not(desktop), allow(dead_code))]
  pub fn is_external(&self) -> bool {
    self.is_api() || self.is_cli()
  }

  pub fn is_builtin(&self) -> bool {
    matches!(
      self.as_str(),
      "muse" | "hark" | "cue" | "xiaodou" | "dot" | "gemini" | "instinct" | "grok" | "chatgpt" | "claude" | "metaai" | "copilot" | "perplexity" | "mistral" | "doubao" | "deepseek" | "qianwen" | "yuanbao" | "kimi" | "yiyan" | "xinghuo" | "chatglm" | "hailuo"
    )
  }

  pub fn is_custom(&self) -> bool {
    self.0.starts_with("custom-") && self.0.len() > "custom-".len()
  }

  pub fn is_plugin(&self) -> bool {
    self.0.starts_with("plugin.") && self.0.len() > "plugin.".len()
  }

  pub fn plugin_id(&self) -> Option<&str> {
    self.0.strip_prefix("plugin.")
  }

  pub fn from_plugin_id(plugin_id: &str) -> Option<Self> {
    let clean = plugin_id.trim().to_ascii_lowercase();
    if is_valid_plugin_id(&clean) {
      Some(Self(format!("plugin.{clean}")))
    } else {
      None
    }
  }

  pub fn parse(value: &str) -> Option<Self> {
    let clean = value.trim().to_ascii_lowercase();
    let id = Self(clean);
    if id.is_builtin() || id.is_external() {
      Some(id)
    } else if let Some(suffix) = id.as_str().strip_prefix("custom-") {
      if (2..=40).contains(&suffix.len())
        && suffix
          .bytes()
          .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-' || b == b'_')
      {
        Some(id)
      } else {
        None
      }
    } else if let Some(plugin_id) = id.as_str().strip_prefix("plugin.") {
      if is_valid_plugin_id(plugin_id) {
        Some(id)
      } else {
        None
      }
    } else {
      None
    }
  }
}

pub fn is_valid_plugin_id(plugin_id: &str) -> bool {
  let Some((ns, slug)) = plugin_id.split_once('.') else {
    return false;
  };
  if slug.contains('.') {
    return false;
  }
  let ns_ok = (2..=25).contains(&ns.len())
    && ns
      .bytes()
      .next()
      .is_some_and(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
    && ns
      .bytes()
      .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-');
  let slug_ok = (2..=33).contains(&slug.len())
    && slug
      .bytes()
      .next()
      .is_some_and(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
    && slug
      .bytes()
      .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-' || b == b'_');
  ns_ok && slug_ok
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PluginBrowser {
  Both,
  Webview,
  Fingerprint,
}

impl PluginBrowser {
  pub fn allows_webview(self) -> bool {
    self != Self::Fingerprint
  }

  pub fn allows_fingerprint(self) -> bool {
    self != Self::Webview
  }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PluginSettingOption {
  pub value: String,
  pub label: String,
  #[serde(default, skip_serializing_if = "std::ops::Not::not")]
  pub disabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PluginSettingField {
  pub key: String,
  pub label: String,
  #[serde(default = "default_plugin_setting_field_type", rename = "type")]
  pub field_type: String,
  #[serde(default)]
  pub description: String,
  #[serde(default)]
  pub placeholder: String,
  #[serde(default)]
  pub default_value: Option<String>,
  #[serde(default)]
  pub required: bool,
  #[serde(default)]
  pub options: Vec<PluginSettingOption>,
}

fn default_plugin_setting_field_type() -> String {
  "text".to_string()
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderInfo {
  pub id: ProviderId,
  pub name: String,
  pub short_name: String,
  pub enabled: bool,
  pub status_text: String,
  pub entry_url: String,
  pub homepage_url: String,
  pub callback_origins: Vec<String>,
  pub verified_methods: Vec<String>,
  #[serde(default)]
  pub is_custom: bool,
  #[serde(default)]
  pub is_plugin: bool,
  #[serde(skip_serializing_if = "Option::is_none")]
  pub plugin_mode: Option<String>,
  #[serde(skip_serializing_if = "Option::is_none")]
  pub plugin_auth_type: Option<String>,
  #[serde(default, skip_serializing_if = "Option::is_none")]
  pub plugin_browser: Option<PluginBrowser>,
  #[serde(skip_serializing_if = "Option::is_none")]
  pub login_url: Option<String>,
  #[serde(default)]
  pub prefers_fingerprint_browser: bool,
  #[serde(default)]
  pub require_fingerprint_browser: bool,
  #[serde(skip_serializing_if = "Option::is_none")]
  pub icon_data_url: Option<String>,
  #[serde(skip_serializing_if = "Option::is_none")]
  pub icon_dark_data_url: Option<String>,
  #[serde(skip_serializing_if = "Option::is_none")]
  pub icon_full_bleed: Option<bool>,
  #[serde(default)]
  pub icon_mono_dark: bool,
  #[serde(skip_serializing_if = "Option::is_none")]
  pub accent_color: Option<String>,
  #[serde(default)]
  pub pin_to_sidebar: bool,
  #[serde(default, skip_serializing_if = "Vec::is_empty")]
  pub plugin_settings_schema: Vec<PluginSettingField>,
}

#[derive(Debug, Clone)]
pub struct ProviderSpec {
  pub info: ProviderInfo,
  pub allowed_hosts: Vec<String>,
  pub cookie_hosts_override: Option<Vec<String>>,
}

impl ProviderSpec {
  pub fn cookie_hosts(&self) -> Vec<String> {
    if let Some(ref hosts) = self.cookie_hosts_override {
      return hosts.clone();
    }
    let mut hosts = self.allowed_hosts.clone();
    if Url::parse(&self.info.entry_url).is_ok_and(|url| url.host_str() == Some("gemini.google.com"))
      && !hosts.iter().any(|host| host == "google.com")
    {
      hosts.push("google.com".to_string());
    }
    hosts
  }
}

fn builtin_web_provider(
  id: &str,
  name: &str,
  entry: &str,
  allowed_hosts: &[&str],
  callback_origins: &[&str],
  verified_methods: &[&str],
) -> ProviderSpec {
  let entry_url = Url::parse(entry).expect("valid built-in provider entry");
  let callbacks = if callback_origins.is_empty() {
    vec![entry_url.origin().ascii_serialization()]
  } else {
    callback_origins.iter().map(ToString::to_string).collect()
  };
  let methods = if verified_methods.is_empty() {
    vec!["cookie".to_string()]
  } else {
    verified_methods.iter().map(ToString::to_string).collect()
  };
  ProviderSpec {
    info: ProviderInfo {
      id: ProviderId(id.to_string()),
      name: name.to_string(),
      short_name: name.to_string(),
      enabled: true,
      status_text: "网页隔离".to_string(),
      entry_url: entry.to_string(),
      homepage_url: entry.to_string(),
      callback_origins: callbacks,
      verified_methods: methods,
      is_custom: false,
      is_plugin: false,
      plugin_mode: None,
      plugin_auth_type: None,
      plugin_browser: None,
      login_url: None,
      prefers_fingerprint_browser: false,
      require_fingerprint_browser: false,
      icon_data_url: None,
      icon_dark_data_url: None,
      icon_full_bleed: None,
      icon_mono_dark: false,
      accent_color: None,
      pin_to_sidebar: false,
      plugin_settings_schema: Vec::new(),
    },
    allowed_hosts: allowed_hosts.iter().map(ToString::to_string).collect(),
    cookie_hosts_override: None,
  }
}

pub fn builtin_provider_specs() -> Vec<ProviderSpec> {
  vec![
    ProviderSpec {
      info: ProviderInfo {
        id: ProviderId::muse(),
        name: "Muse · Meta".to_string(),
        short_name: "Muse".to_string(),
        enabled: true,
        status_text: "已启用".to_string(),
        entry_url: "https://muse.ai/".to_string(),
        homepage_url: "https://muse.ai/".to_string(),
        callback_origins: vec![
          "https://muse.ai".to_string(),
          "https://www.muse.ai".to_string(),
        ],
        verified_methods: vec!["email".to_string(), "phone".to_string()],
        is_custom: false,
        is_plugin: false,
        plugin_mode: None,
        plugin_auth_type: None,
        plugin_browser: None,
        login_url: None,
        prefers_fingerprint_browser: false,
        require_fingerprint_browser: false,
        icon_data_url: None,
        icon_dark_data_url: None,
        icon_full_bleed: None,
        icon_mono_dark: false,
        accent_color: None,
        pin_to_sidebar: false,
        plugin_settings_schema: Vec::new(),
      },
      allowed_hosts: vec![
        "muse.ai".to_string(),
        "metaaivm.com".to_string(),
        "hatch.ai".to_string(),
        "meta.com".to_string(),
        "meta.ai".to_string(),
        "metaaiusercontent.com".to_string(),
        "ecto1usercontent.com".to_string(),
        "meta-agents-apps.workers.dev".to_string(),
        "d2wd4rtwmj1kpu.cloudfront.net".to_string(),
        "museai.com".to_string(),
        "novnc.com".to_string(),
        "livekit.cloud".to_string(),
        "browserbase.com".to_string(),
        "e2b.dev".to_string(),
        "e2b.app".to_string(),
        "daytona.io".to_string(),
        "youtube.com".to_string(),
        "youtube-nocookie.com".to_string(),
        "facebook.com".to_string(),
        "fbsbx.com".to_string(),
        "fbcdn.net".to_string(),
        "instagram.com".to_string(),
        "cdninstagram.com".to_string(),
        "fb.com".to_string(),
        "oculus.com".to_string(),
        "messenger.com".to_string(),
        "whatsapp.com".to_string(),
        "threads.net".to_string(),
        "appleid.apple.com".to_string(),
        "idmsa.apple.com".to_string(),
      ],
      cookie_hosts_override: None,
    },
    builtin_web_provider(
      "instinct",
      "Instinct",
      "https://app.instinct.com/",
      &[
        "instinct.com",
        "accounts.google.com",
        "appleid.apple.com",
        "idmsa.apple.com",
        "github.com",
      ],
      &[
        "https://app.instinct.com",
        "https://instinct.com",
        "https://www.instinct.com",
      ],
      &["cookie", "email", "google", "apple", "github"],
    ),
    builtin_web_provider(
      "grok",
      "Grok Bot",
      "https://grok.com/",
      &[
        "grok.com",
        "www.grok.com",
        "accounts.x.ai",
        "x.com",
        "twitter.com",
        "x.ai",
        "cursor.com",
        "accounts.google.com",
        "appleid.apple.com",
        "idmsa.apple.com",
        "github.com",
      ],
      &[
        "https://x.com",
        "https://twitter.com",
        "https://grok.com",
        "https://www.grok.com",
      ],
      &["cookie", "email", "google", "apple", "github"],
    ),
    builtin_web_provider(
      "chatgpt",
      "ChatGPT",
      "https://chatgpt.com/",
      &["chatgpt.com", "openai.com", "auth.openai.com", "auth0.openai.com", "accounts.google.com", "appleid.apple.com", "idmsa.apple.com", "github.com", "login.microsoftonline.com"],
      &["https://chatgpt.com"],
      &["cookie", "email", "google", "apple", "microsoft"],
    ),
    builtin_web_provider(
      "claude",
      "Claude",
      "https://claude.ai/",
      &["claude.ai", "anthropic.com", "accounts.google.com", "appleid.apple.com", "idmsa.apple.com"],
      &["https://claude.ai"],
      &["cookie", "email", "google"],
    ),
    builtin_web_provider(
      "metaai",
      "Meta AI",
      "https://www.meta.ai/",
      &["meta.ai", "facebook.com", "instagram.com", "accounts.google.com", "appleid.apple.com", "idmsa.apple.com"],
      &["https://www.meta.ai", "https://meta.ai"],
      &["cookie", "email"],
    ),
    builtin_web_provider(
      "copilot",
      "Copilot",
      "https://copilot.microsoft.com/",
      &["copilot.microsoft.com", "copilot.com", "microsoft.com", "login.microsoftonline.com", "login.live.com", "login.microsoft.com", "account.microsoft.com", "account.live.com", "accounts.google.com", "appleid.apple.com", "idmsa.apple.com"],
      &["https://copilot.microsoft.com", "https://copilot.com", "https://www.copilot.com"],
      &["cookie", "microsoft", "google", "apple"],
    ),
    builtin_web_provider(
      "perplexity",
      "Perplexity",
      "https://www.perplexity.ai/",
      &["perplexity.ai", "accounts.google.com", "appleid.apple.com", "idmsa.apple.com", "github.com"],
      &["https://www.perplexity.ai", "https://perplexity.ai"],
      &["cookie", "email", "google", "apple"],
    ),
    builtin_web_provider(
      "mistral",
      "Mistral",
      "https://chat.mistral.ai/",
      &["chat.mistral.ai", "mistral.ai", "auth.mistral.ai", "accounts.google.com", "appleid.apple.com", "idmsa.apple.com", "github.com", "login.microsoftonline.com"],
      &["https://chat.mistral.ai"],
      &["cookie", "email", "google", "microsoft"],
    ),
    builtin_web_provider(
      "doubao",
      "豆包",
      "https://www.doubao.com/chat/",
      &["doubao.com", "bytedance.com", "open.weixin.qq.com", "passport.bytedance.com"],
      &["https://www.doubao.com"],
      &["cookie", "phone", "wechat"],
    ),
    builtin_web_provider(
      "deepseek",
      "DeepSeek",
      "https://chat.deepseek.com/",
      &["deepseek.com", "open.weixin.qq.com"],
      &["https://chat.deepseek.com"],
      &["cookie", "phone", "wechat", "email"],
    ),
    builtin_web_provider(
      "qianwen",
      "千问",
      "https://www.qianwen.com/",
      &["qianwen.com", "tongyi.aliyun.com", "aliyun.com", "passport.aliyun.com", "open.weixin.qq.com"],
      &["https://www.qianwen.com"],
      &["cookie", "phone", "wechat"],
    ),
    builtin_web_provider(
      "yuanbao",
      "元宝",
      "https://yuanbao.tencent.com/",
      &["yuanbao.tencent.com", "tencent.com", "open.weixin.qq.com", "graph.qq.com"],
      &["https://yuanbao.tencent.com"],
      &["cookie", "wechat", "qq"],
    ),
    builtin_web_provider(
      "kimi",
      "Kimi",
      "https://www.kimi.com/",
      &["kimi.com", "moonshot.cn", "open.weixin.qq.com"],
      &["https://www.kimi.com", "https://kimi.com"],
      &["cookie", "phone", "wechat"],
    ),
    builtin_web_provider(
      "yiyan",
      "文心一言",
      "https://yiyan.baidu.com/",
      &["yiyan.baidu.com", "baidu.com", "passport.baidu.com", "open.weixin.qq.com"],
      &["https://yiyan.baidu.com"],
      &["cookie", "phone", "wechat"],
    ),
    builtin_web_provider(
      "xinghuo",
      "讯飞星火",
      "https://xinghuo.xfyun.cn/",
      &["xinghuo.xfyun.cn", "xfyun.cn", "open.weixin.qq.com"],
      &["https://xinghuo.xfyun.cn"],
      &["cookie", "phone", "wechat"],
    ),
    builtin_web_provider(
      "chatglm",
      "智谱清言",
      "https://chatglm.cn/",
      &["chatglm.cn", "zhipuai.cn", "bigmodel.cn", "open.weixin.qq.com"],
      &["https://chatglm.cn"],
      &["cookie", "phone", "wechat"],
    ),
    builtin_web_provider(
      "hailuo",
      "MiniMax海螺",
      "https://hailuoai.com/",
      &["hailuoai.com", "minimax.io", "minimaxi.com", "open.weixin.qq.com"],
      &["https://hailuoai.com"],
      &["cookie", "phone", "wechat"],
    ),
    ProviderSpec {
      info: ProviderInfo {
        id: ProviderId::hark(),
        name: "Hark".to_string(),
        short_name: "Hark".to_string(),
        enabled: true,
        status_text: "已启用".to_string(),
        entry_url: "https://app.hark.com/".to_string(),
        homepage_url: "https://hark.com/".to_string(),
        callback_origins: vec![
          "https://app.hark.com".to_string(),
          "https://hark.com".to_string(),
        ],
        verified_methods: vec![
          "email".to_string(),
          "phone".to_string(),
          "apple".to_string(),
        ],
        is_custom: false,
        is_plugin: false,
        plugin_mode: None,
        plugin_auth_type: None,
        plugin_browser: None,
        login_url: None,
        prefers_fingerprint_browser: false,
        require_fingerprint_browser: false,
        icon_data_url: None,
        icon_dark_data_url: None,
        icon_full_bleed: None,
        icon_mono_dark: false,
        accent_color: None,
        pin_to_sidebar: false,
        plugin_settings_schema: Vec::new(),
      },
      allowed_hosts: vec![
        "app.hark.com".to_string(),
        "hark.com".to_string(),
        "hark.ai".to_string(),
        "assets.hark.com".to_string(),
        "e2b.dev".to_string(),
        "e2b.app".to_string(),
        "daytona.io".to_string(),
        "browserbase.com".to_string(),
        "livekit.cloud".to_string(),
        "novnc.com".to_string(),
        "appleid.apple.com".to_string(),
        "idmsa.apple.com".to_string(),
      ],
      cookie_hosts_override: None,
    },
    ProviderSpec {
      info: ProviderInfo {
        id: ProviderId::cue(),
        name: "Cue · Manus".to_string(),
        short_name: "Cue".to_string(),
        enabled: true,
        status_text: "已启用".to_string(),
        entry_url: "https://cue.im/login?from=desktop&type=signIn&desktopAgents=1&redirectUrl=https%3A%2F%2Fcue.im%2Flogin-success%3FdesktopAgents%3D1%26agentsScheme%3Dcuedev".to_string(),
        homepage_url: "https://cue.im/".to_string(),
        callback_origins: vec![
          "https://cue.im".to_string(),
          "https://www.cue.im".to_string(),
          "https://manus.im".to_string(),
          "https://www.manus.im".to_string(),
        ],
        verified_methods: vec![
          "email".to_string(),
          "google".to_string(),
          "apple".to_string(),
        ],
        is_custom: false,
        is_plugin: false,
        plugin_mode: None,
        plugin_auth_type: None,
        plugin_browser: None,
        login_url: None,
        prefers_fingerprint_browser: false,
        require_fingerprint_browser: false,
        icon_data_url: None,
        icon_dark_data_url: None,
        icon_full_bleed: None,
        icon_mono_dark: false,
        accent_color: None,
        pin_to_sidebar: false,
        plugin_settings_schema: Vec::new(),
      },
      allowed_hosts: vec![
        "cue.im".to_string(),
        "manus.im".to_string(),
        "api.manus.im".to_string(),
        "manuscdn.com".to_string(),
        "manus.space".to_string(),
        "appleid.apple.com".to_string(),
        "idmsa.apple.com".to_string(),
      ],
      cookie_hosts_override: None,
    },
    ProviderSpec {
      info: ProviderInfo {
        id: ProviderId::xiaodou(),
        name: "小豆 · 豆包".to_string(),
        short_name: "小豆".to_string(),
        enabled: true,
        status_text: "已启用".to_string(),
        entry_url: "https://www.doubao.com/".to_string(),
        homepage_url: "https://www.doubao.com/".to_string(),
        callback_origins: vec![
          "https://www.doubao.com".to_string(),
          "https://doubao.com".to_string(),
        ],
        verified_methods: vec![
          "phone".to_string(),
          "douyin".to_string(),
          "cookie".to_string(),
        ],
        is_custom: false,
        is_plugin: false,
        plugin_mode: None,
        plugin_auth_type: None,
        plugin_browser: None,
        login_url: None,
        prefers_fingerprint_browser: false,
        require_fingerprint_browser: false,
        icon_data_url: None,
        icon_dark_data_url: None,
        icon_full_bleed: None,
        icon_mono_dark: false,
        accent_color: None,
        pin_to_sidebar: false,
        plugin_settings_schema: Vec::new(),
      },
      allowed_hosts: vec![
        "doubao.com".to_string(),
        "bytedance.com".to_string(),
        "snssdk.com".to_string(),
        "feishu.cn".to_string(),
        "douyin.com".to_string(),
        "byteimg.com".to_string(),
        "bytednsdoc.com".to_string(),
        "bytegecko.com".to_string(),
        "cmpassport.com".to_string(),
        "zjbyte.com".to_string(),
        "zijieapi.com".to_string(),
        "toutiao.com".to_string(),
      ],
      cookie_hosts_override: None,
    },
    ProviderSpec {
      info: ProviderInfo {
        id: ProviderId::dot(),
        name: "ChatGPT · Dot".to_string(),
        short_name: "Dot".to_string(),
        enabled: true,
        status_text: "已启用".to_string(),
        entry_url: "https://chatgpt.com/dots".to_string(),
        homepage_url: "https://chatgpt.com/dots".to_string(),
        callback_origins: vec![
          "https://chatgpt.com".to_string(),
          "https://chat.openai.com".to_string(),
        ],
        verified_methods: vec![
          "email".to_string(),
          "google".to_string(),
          "apple".to_string(),
          "cookie".to_string(),
        ],
        is_custom: false,
        is_plugin: false,
        plugin_mode: None,
        plugin_auth_type: None,
        plugin_browser: None,
        login_url: None,
        prefers_fingerprint_browser: false,
        require_fingerprint_browser: false,
        icon_data_url: None,
        icon_dark_data_url: None,
        icon_full_bleed: None,
        icon_mono_dark: false,
        accent_color: None,
        pin_to_sidebar: false,
        plugin_settings_schema: Vec::new(),
      },
      allowed_hosts: vec![
        "chatgpt.com".to_string(),
        "chat.openai.com".to_string(),
        "openai.com".to_string(),
        "auth.openai.com".to_string(),
        "auth0.openai.com".to_string(),
        "codex-cloud-backend.chatgpt.com".to_string(),
        "oaistatic.com".to_string(),
        "oaiusercontent.com".to_string(),
        "cdn.oaistatic.com".to_string(),
        "appleid.apple.com".to_string(),
        "idmsa.apple.com".to_string(),
      ],
      cookie_hosts_override: None,
    },
  ]
}

static CUSTOM_PROVIDERS_REGISTRY: OnceLock<RwLock<Vec<ProviderSpec>>> = OnceLock::new();
static PLUGIN_PROVIDERS_REGISTRY: OnceLock<RwLock<Vec<ProviderSpec>>> = OnceLock::new();

fn custom_registry() -> &'static RwLock<Vec<ProviderSpec>> {
  CUSTOM_PROVIDERS_REGISTRY.get_or_init(|| RwLock::new(Vec::new()))
}

fn plugin_registry() -> &'static RwLock<Vec<ProviderSpec>> {
  PLUGIN_PROVIDERS_REGISTRY.get_or_init(|| RwLock::new(Vec::new()))
}

#[cfg_attr(not(all(has_local_extensions, feature = "pro-plugins")), allow(dead_code))]
pub fn sync_plugin_providers(specs: Vec<ProviderSpec>) {
  if let Ok(mut guard) = plugin_registry().write() {
    *guard = specs;
  }
}

pub fn sync_custom_providers(records: &[crate::storage::CustomProviderRecord]) {
  let specs = records
    .iter()
    .filter_map(|rec| {
      let id = ProviderId::parse(&rec.id).filter(|p| p.is_custom())?;
      let parsed = Url::parse(rec.entry_url.trim()).ok()?;
      if parsed.scheme() != "https" {
        return None;
      }
      let host = parsed.host_str()?.trim().to_ascii_lowercase();
      if host.is_empty() {
        return None;
      }
      let origin = parsed.origin().ascii_serialization();
      let mut allowed = vec![host];
      for extra in &rec.allowed_hosts {
        let clean = extra.trim().trim_start_matches('.').to_ascii_lowercase();
        if !clean.is_empty() && !allowed.contains(&clean) {
          allowed.push(clean);
        }
      }
      if !allowed.iter().any(|h| h == "*") {
        allowed.push("*".to_string());
      }
      let short_name = if rec.short_name.trim().is_empty() {
        rec.name.trim().to_string()
      } else {
        rec.short_name.trim().to_string()
      };
      Some(ProviderSpec {
        info: ProviderInfo {
          id,
          name: rec.name.trim().to_string(),
          short_name,
          enabled: true,
          status_text: "自定义站点".to_string(),
          entry_url: parsed.to_string(),
          homepage_url: origin.clone(),
          callback_origins: vec![origin],
          verified_methods: vec!["email".to_string(), "cookie".to_string()],
          is_custom: true,
        is_plugin: false,
        plugin_mode: None,
        plugin_auth_type: None,
        plugin_browser: None,
        login_url: None,
        prefers_fingerprint_browser: false,
        require_fingerprint_browser: false,
        icon_data_url: None,
        icon_dark_data_url: None,
        icon_full_bleed: None,
        icon_mono_dark: false,
        accent_color: None,
        pin_to_sidebar: false,
        plugin_settings_schema: Vec::new(),
        },
        allowed_hosts: allowed,
      cookie_hosts_override: None,
      })
    })
    .collect::<Vec<_>>();
  if let Ok(mut guard) = custom_registry().write() {
    *guard = specs;
  }
}

pub fn resolve_provider(id: &ProviderId) -> Option<ProviderSpec> {
  if id.is_builtin() {
    return builtin_provider_specs()
      .into_iter()
      .find(|p| &p.info.id == id);
  }
  if id.is_custom() {
    if let Ok(guard) = custom_registry().read() {
      return guard.iter().find(|p| &p.info.id == id).cloned();
    }
  }
  if id.is_plugin() {
    if let Ok(guard) = plugin_registry().read() {
      return guard.iter().find(|p| &p.info.id == id).cloned();
    }
  }
  None
}

pub fn all_provider_infos() -> Vec<ProviderInfo> {
  let mut list: Vec<ProviderInfo> = builtin_provider_specs()
    .into_iter()
    .map(|p| p.info)
    .collect();
  if let Ok(guard) = custom_registry().read() {
    list.extend(guard.iter().map(|p| p.info.clone()));
  }
  if let Ok(guard) = plugin_registry().read() {
    list.extend(guard.iter().map(|p| p.info.clone()));
  }
  list
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NavigationDecision {
  AllowBlank,
  AllowHttps,
  ExternalGoogleOAuth,
  Deny,
}

pub fn host_matches(host: &str, domain: &str) -> bool {
  if host.eq_ignore_ascii_case(domain) {
    return true;
  }
  let suffix = format!(".{}", domain.to_ascii_lowercase());
  host.to_ascii_lowercase().ends_with(&suffix)
}

pub(crate) const EMBEDDED_WIDGET_HOSTS: &[&str] = &[
  "challenges.cloudflare.com",
  "turnstile.cloudflare.com",
  "hcaptcha.com",
  "recaptcha.net",
  "recaptcha.google.com",
  "gstatic.com",
  "fbsbx.com",
  "arkoselabs.com",
  "funcaptcha.com",
  "friendlycaptcha.com",
  "geetest.com",
  "captcha-delivery.com",
  "firebaseapp.com",
  "stripe.com",
  "stripecdn.com",
];

fn is_embedded_widget_url(url: &Url, host: &str) -> bool {
  if EMBEDDED_WIDGET_HOSTS.iter().any(|allowed| host_matches(host, allowed)) {
    return true;
  }
  (host.eq_ignore_ascii_case("www.google.com") || host.eq_ignore_ascii_case("google.com"))
    && url.path().starts_with("/recaptcha")
}

pub fn classify_top_level_url(spec: &ProviderSpec, url: &Url, allow_blank: bool) -> NavigationDecision {
  let raw = url.as_str();
  if raw == "about:srcdoc"
    || raw.starts_with("blob:https://")
    || raw.starts_with("blob:null/")
  {
    return NavigationDecision::AllowBlank;
  }
  if allow_blank && raw == "about:blank" {
    return NavigationDecision::AllowBlank;
  }
  if url.scheme() != "https" {
    return NavigationDecision::Deny;
  }
  let Some(host) = url.host_str() else {
    return NavigationDecision::Deny;
  };
  if host_matches(host, "accounts.google.com") {
    let allows_embedded_google = spec.info.id.is_grok() || spec.info.id.is_instinct();
    if !allows_embedded_google {
      return NavigationDecision::ExternalGoogleOAuth;
    }
  }
  if spec
    .allowed_hosts
    .iter()
    .any(|allowed| allowed == "*" || host_matches(host, allowed))
    || is_embedded_widget_url(url, host)
  {
    NavigationDecision::AllowHttps
  } else {
    NavigationDecision::Deny
  }
}

pub fn is_verified_callback_origin(spec: &ProviderSpec, url: &Url) -> bool {
  if url.scheme() != "https" {
    return false;
  }
  let origin = url.origin().ascii_serialization();
  spec
    .info
    .callback_origins
    .iter()
    .any(|allowed| allowed.eq_ignore_ascii_case(&origin))
}

/// Grok / Instinct 入阁探测的纯逻辑结果（与前端 IDENTITY_PROBE_JS 和 logic-check 保持同契）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WebLoginProbeOutcome {
  Authenticated,
  LoginPage,
  ThirdPartyLogin,
  Loading,
}

pub fn is_grok_host(host: &str) -> bool {
  let host = host.to_ascii_lowercase();
  matches!(
    host.as_str(),
    "x.com" | "www.x.com" | "twitter.com" | "www.twitter.com" | "mobile.twitter.com" | "grok.com" | "www.grok.com"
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
    "accounts.google.com" | "appleid.apple.com" | "idmsa.apple.com" | "github.com" | "www.github.com" | "login.microsoftonline.com" | "login.live.com" | "login.microsoft.com"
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

pub fn grok_login_outcome(url: &Url, cookie_header: &str) -> WebLoginProbeOutcome {
  let Some(host) = url.host_str() else {
    return WebLoginProbeOutcome::Loading;
  };
  if is_third_party_login_host(host) {
    return WebLoginProbeOutcome::ThirdPartyLogin;
  }
  if !is_grok_host(host) {
    return WebLoginProbeOutcome::Loading;
  }
  if is_web_login_path(url.path()) {
    return WebLoginProbeOutcome::LoginPage;
  }
  if x_cookie_authed(cookie_header) {
    WebLoginProbeOutcome::Authenticated
  } else {
    WebLoginProbeOutcome::Loading
  }
}

pub fn instinct_login_outcome(url: &Url, cookie_header: &str) -> WebLoginProbeOutcome {
  let Some(host) = url.host_str() else {
    return WebLoginProbeOutcome::Loading;
  };
  if is_third_party_login_host(host) {
    return WebLoginProbeOutcome::ThirdPartyLogin;
  }
  if !is_instinct_host(host) {
    return WebLoginProbeOutcome::Loading;
  }
  if is_web_login_path(url.path()) {
    return WebLoginProbeOutcome::LoginPage;
  }
  if instinct_cookie_authed(cookie_header) {
    WebLoginProbeOutcome::Authenticated
  } else {
    WebLoginProbeOutcome::Loading
  }
}

pub struct WebProviderLoginRule {
  pub id: &'static str,
  pub chat_host_suffixes: &'static [&'static str],
  pub chat_path_prefixes: &'static [&'static str],
  pub chat_target: &'static str,
}
pub const WEB_PROVIDER_LOGIN_RULES: &[WebProviderLoginRule] = &[
  WebProviderLoginRule { id: "grok", chat_host_suffixes: &["grok.com"], chat_path_prefixes: &["/"], chat_target: "https://grok.com/" },
  WebProviderLoginRule { id: "instinct", chat_host_suffixes: &["instinct.com"], chat_path_prefixes: &["/"], chat_target: "https://app.instinct.com/" },
  WebProviderLoginRule { id: "chatgpt", chat_host_suffixes: &["chatgpt.com"], chat_path_prefixes: &["/"], chat_target: "https://chatgpt.com/" },
  WebProviderLoginRule { id: "claude", chat_host_suffixes: &["claude.ai"], chat_path_prefixes: &["/"], chat_target: "https://claude.ai/" },
  WebProviderLoginRule { id: "metaai", chat_host_suffixes: &["www.meta.ai"], chat_path_prefixes: &["/"], chat_target: "https://www.meta.ai/" },
  WebProviderLoginRule { id: "copilot", chat_host_suffixes: &["copilot.microsoft.com", "copilot.com"], chat_path_prefixes: &["/"], chat_target: "https://copilot.microsoft.com/" },
  WebProviderLoginRule { id: "perplexity", chat_host_suffixes: &["www.perplexity.ai"], chat_path_prefixes: &["/"], chat_target: "https://www.perplexity.ai/" },
  WebProviderLoginRule { id: "mistral", chat_host_suffixes: &["chat.mistral.ai"], chat_path_prefixes: &["/"], chat_target: "https://chat.mistral.ai/" },
  WebProviderLoginRule { id: "doubao", chat_host_suffixes: &["www.doubao.com"], chat_path_prefixes: &["/"], chat_target: "https://www.doubao.com/chat/" },
  WebProviderLoginRule { id: "deepseek", chat_host_suffixes: &["chat.deepseek.com"], chat_path_prefixes: &["/"], chat_target: "https://chat.deepseek.com/" },
  WebProviderLoginRule { id: "qianwen", chat_host_suffixes: &["www.qianwen.com"], chat_path_prefixes: &["/"], chat_target: "https://www.qianwen.com/" },
  WebProviderLoginRule { id: "yuanbao", chat_host_suffixes: &["yuanbao.tencent.com"], chat_path_prefixes: &["/"], chat_target: "https://yuanbao.tencent.com/" },
  WebProviderLoginRule { id: "kimi", chat_host_suffixes: &["www.kimi.com"], chat_path_prefixes: &["/"], chat_target: "https://www.kimi.com/" },
  WebProviderLoginRule { id: "yiyan", chat_host_suffixes: &["yiyan.baidu.com"], chat_path_prefixes: &["/"], chat_target: "https://yiyan.baidu.com/" },
  WebProviderLoginRule { id: "xinghuo", chat_host_suffixes: &["xinghuo.xfyun.cn"], chat_path_prefixes: &["/"], chat_target: "https://xinghuo.xfyun.cn/" },
  WebProviderLoginRule { id: "chatglm", chat_host_suffixes: &["chatglm.cn"], chat_path_prefixes: &["/"], chat_target: "https://chatglm.cn/" },
  WebProviderLoginRule { id: "hailuo", chat_host_suffixes: &["hailuoai.com"], chat_path_prefixes: &["/"], chat_target: "https://hailuoai.com/" },
];
pub fn web_provider_login_rule(provider: &ProviderId) -> Option<&'static WebProviderLoginRule> {
  WEB_PROVIDER_LOGIN_RULES.iter().find(|r| r.id == provider.as_str())
}
pub fn web_provider_chat_target(provider: &ProviderId) -> Option<&'static str> {
  web_provider_login_rule(provider).map(|r| r.chat_target)
}

pub fn is_web_provider_chat_url(provider: &ProviderId, url: &Url) -> bool {
  let Some(host) = url.host_str() else { return false; };
  if is_web_login_path(url.path()) || is_third_party_login_host(host) {
    return false;
  }
  let Some(rule) = web_provider_login_rule(provider) else { return false; };
  let host_l = host.to_ascii_lowercase();
  let host_ok = rule.chat_host_suffixes.iter().any(|suf| {
    host_l == *suf || host_l.ends_with(&format!(".{suf}"))
  }) || (provider.is_grok() && (host_l == "x.com" || host_l.ends_with(".x.com")));
  if !host_ok {
    return false;
  }
  if provider.is_grok() && host_l.ends_with("x.com") {
    return url.path().to_ascii_lowercase().starts_with("/i/grok");
  }
  let path = url.path().to_ascii_lowercase();
  rule.chat_path_prefixes.iter().any(|p| path.starts_with(p))
}
