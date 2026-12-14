//! Outgoing email (SMTP): share recipients and upload-link notifications.

use super::db::{Share, User};
use super::AppState;
use crate::util;
use lettre::{
    message::header::ContentType, transport::smtp::authentication::Credentials, AsyncSmtpTransport,
    AsyncTransport, Message, Tokio1Executor,
};
use std::sync::Arc;

fn fill(template: &str, pairs: &[(&str, String)]) -> String {
    let mut out = template.replace("\\n", "\n");
    for (k, v) in pairs {
        out = out.replace(&format!("{{{k}}}"), v);
    }
    out
}

fn expires_text(ts: i64) -> String {
    if ts == 0 {
        "never".into()
    } else {
        chrono::DateTime::from_timestamp(ts, 0)
            .map(|d| d.format("%Y-%m-%d %H:%M UTC").to_string())
            .unwrap_or_else(|| util::relative_time(ts))
    }
}

pub fn recipient_mail(state: &AppState, share: &Share, creator: Option<&User>) -> (String, String) {
    let who = creator.map(|u| format!("{} ({})", u.shown_name(), u.email)).unwrap_or_else(|| "Someone".into());
    let pairs = [
        ("creator", who),
        ("creatorEmail", creator.map(|u| u.email.clone()).unwrap_or_default()),
        ("shareUrl", state.share_url(&share.id)),
        ("expires", expires_text(share.expires_at)),
        ("desc", share.description.clone()),
        ("appName", state.app_name()),
    ];
    (
        fill(&state.setting("email.recipients_subject"), &pairs),
        fill(&state.setting("email.recipients_message"), &pairs),
    )
}

pub fn reverse_share_mail(state: &AppState, share: &Share) -> (String, String) {
    let pairs = [("shareUrl", state.share_url(&share.id)), ("appName", state.app_name())];
    (
        fill(&state.setting("email.reverse_subject"), &pairs),
        fill(&state.setting("email.reverse_message"), &pairs),
    )
}

pub async fn send(state: &AppState, to: &str, subject: &str, body: &str) -> anyhow::Result<()> {
    if !state.flag("smtp.enabled") {
        anyhow::bail!("Email is turned off (smtp.enabled)");
    }
    let host = state.setting("smtp.host");
    let port = state.number("smtp.port") as u16;
    let mut from = state.setting("smtp.from");
    if from.trim().is_empty() {
        from = state.setting("smtp.username");
    }
    let builder = match state.setting("smtp.security").as_str() {
        "tls" | "ssl" => AsyncSmtpTransport::<Tokio1Executor>::relay(&host)?,
        "none" | "plain" => AsyncSmtpTransport::<Tokio1Executor>::builder_dangerous(&host),
        _ => AsyncSmtpTransport::<Tokio1Executor>::starttls_relay(&host)?,
    };
    let mut builder = builder.port(port);
    let user = state.setting("smtp.username");
    if !user.is_empty() {
        builder = builder.credentials(Credentials::new(user, state.setting("smtp.password")));
    }
    let mailer = builder.build();
    let msg = Message::builder()
        .from(from.parse()?)
        .to(to.parse()?)
        .subject(subject)
        .header(ContentType::TEXT_PLAIN)
        .body(body.to_string())?;
    mailer.send(msg).await?;
    Ok(())
}

/// Send in the background; failures are logged.
pub fn send_later(state: Arc<AppState>, to: String, subject: String, body: String) {
    tokio::spawn(async move {
        if let Err(e) = send(&state, &to, &subject, &body).await {
            tracing::warn!("email to {to} failed: {e:#}");
        }
    });
}
