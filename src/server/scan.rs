//! Optional virus scan through a ClamAV daemon (clamd INSTREAM protocol).

use super::storage::Storage;
use super::AppState;
use futures::StreamExt;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

/// Scan every file of a share; if one is infected the share is emptied and
/// marked removed with a reason visitors will see.
pub async fn scan_share(state: &AppState, share_id: &str) {
    let addr = state.setting("scan.clamd");
    for f in state.db.files(share_id).unwrap_or_default() {
        match scan_object(state, &addr, &Storage::file_key(share_id, &f.id)).await {
            Ok(None) => {}
            Ok(Some(virus)) => {
                tracing::warn!("share {share_id}: '{}' is infected ({virus}); removing", f.name);
                let _ = state.storage.delete_share(share_id).await;
                if let Ok(Some(mut s)) = state.db.share(share_id) {
                    s.removed_reason = Some("This share was removed because a file failed the virus scan.".into());
                    let _ = state.db.update_share(&s);
                }
                return;
            }
            Err(e) => tracing::warn!("virus scan of {share_id}/{} failed: {e:#}", f.name),
        }
    }
}

async fn scan_object(state: &AppState, addr: &str, key: &str) -> anyhow::Result<Option<String>> {
    let mut sock = tokio::net::TcpStream::connect(addr).await?;
    sock.write_all(b"zINSTREAM\0").await?;
    let mut stream = state.storage.get_stream(key).await?;
    while let Some(chunk) = stream.next().await {
        let chunk = chunk?;
        for part in chunk.chunks(1 << 20) {
            sock.write_all(&(part.len() as u32).to_be_bytes()).await?;
            sock.write_all(part).await?;
        }
    }
    sock.write_all(&0u32.to_be_bytes()).await?;
    let mut reply = String::new();
    sock.read_to_string(&mut reply).await?;
    let reply = reply.trim_end_matches('\0').trim();
    if reply.ends_with("OK") {
        Ok(None)
    } else if let Some(found) = reply.strip_suffix("FOUND") {
        Ok(Some(found.trim_start_matches("stream:").trim().to_string()))
    } else {
        anyhow::bail!("clamd answered: {reply}")
    }
}
