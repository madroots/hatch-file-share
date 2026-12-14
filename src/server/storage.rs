//! Where file contents live. One interface over local disk, S3 and every
//! S3-compatible service (MinIO, Cloudflare R2, Backblaze B2, Wasabi,
//! DigitalOcean Spaces, Garage, Ceph...), Google Cloud Storage and Azure Blob.

use crate::config::BootConfig;
use anyhow::{bail, Context};
use bytes::Bytes;
use futures::{stream::BoxStream, StreamExt, TryStreamExt};
use object_store::{path::Path as ObjPath, ObjectStore};
use std::path::Path;
use std::sync::Arc;
use tokio::io::AsyncWriteExt;

#[derive(Clone)]
pub struct Storage {
    store: Arc<dyn ObjectStore>,
    prefix: String,
    pub kind: String,
    pub description: String,
}

fn non_empty(v: String) -> Option<String> {
    let t = v.trim().to_string();
    (!t.is_empty()).then_some(t)
}

impl Storage {
    pub fn from_config(cfg: &BootConfig, data_dir: &Path) -> anyhow::Result<Self> {
        let kind = cfg.get("storage.backend").trim().to_lowercase();
        let prefix = cfg.get("storage.prefix").trim_matches('/').to_string();
        let bucket = non_empty(cfg.get("storage.bucket"));
        let (store, description): (Arc<dyn ObjectStore>, String) = match kind.as_str() {
            "local" | "" => {
                let dir = non_empty(cfg.get("storage.local_path"))
                    .map(std::path::PathBuf::from)
                    .unwrap_or_else(|| data_dir.join("files"));
                std::fs::create_dir_all(&dir).with_context(|| format!("creating {}", dir.display()))?;
                let dir = dir.canonicalize()?;
                let store = object_store::local::LocalFileSystem::new_with_prefix(&dir)?;
                (Arc::new(store), format!("Local folder {}", dir.display()))
            }
            "s3" | "minio" | "r2" | "b2" | "wasabi" | "spaces" => {
                let bucket = bucket.context("storage.bucket (APP_STORAGE_BUCKET) is required for s3")?;
                let mut b = object_store::aws::AmazonS3Builder::from_env().with_bucket_name(&bucket);
                if let Some(r) = non_empty(cfg.get("storage.region")) {
                    b = b.with_region(r);
                }
                let endpoint = non_empty(cfg.get("storage.endpoint"));
                if let Some(e) = &endpoint {
                    b = b.with_endpoint(e);
                }
                if let Some(k) = non_empty(cfg.get("storage.access_key")) {
                    b = b.with_access_key_id(k);
                }
                if let Some(s) = non_empty(cfg.get("storage.secret_key")) {
                    b = b.with_secret_access_key(s);
                }
                let path_style = cfg.get("storage.path_style") == "true" || kind == "minio";
                b = b.with_virtual_hosted_style_request(!path_style);
                if cfg.get("storage.allow_http") == "true" {
                    b = b.with_allow_http(true);
                }
                let store = b.build().context("configuring S3 storage")?;
                let where_ = endpoint.unwrap_or_else(|| "AWS".into());
                (Arc::new(store), format!("S3 bucket '{bucket}' at {where_}"))
            }
            "gcs" | "google" => {
                let bucket = bucket.context("storage.bucket is required for gcs")?;
                let mut b = object_store::gcp::GoogleCloudStorageBuilder::from_env().with_bucket_name(&bucket);
                if let Some(sa) = non_empty(cfg.get("storage.gcs_service_account")) {
                    b = b.with_service_account_path(sa);
                }
                (Arc::new(b.build().context("configuring Google Cloud Storage")?), format!("Google Cloud Storage bucket '{bucket}'"))
            }
            "azure" => {
                let container = bucket.context("storage.bucket (the container) is required for azure")?;
                let mut b = object_store::azure::MicrosoftAzureBuilder::from_env().with_container_name(&container);
                if let Some(a) = non_empty(cfg.get("storage.azure_account")) {
                    b = b.with_account(a);
                }
                if let Some(k) = non_empty(cfg.get("storage.azure_key")) {
                    b = b.with_access_key(k);
                }
                (Arc::new(b.build().context("configuring Azure Blob Storage")?), format!("Azure container '{container}'"))
            }
            "memory" => (Arc::new(object_store::memory::InMemory::new()), "Memory (lost on restart)".into()),
            other => bail!("Unknown storage backend '{other}' (use local, s3, gcs, azure or memory)"),
        };
        let kind = if kind.is_empty() { "local".into() } else { kind };
        Ok(Self { store, prefix, kind, description })
    }

    fn path(&self, key: &str) -> ObjPath {
        if self.prefix.is_empty() {
            ObjPath::from(key)
        } else {
            ObjPath::from(format!("{}/{}", self.prefix, key))
        }
    }

    pub fn file_key(share_id: &str, file_id: &str) -> String {
        format!("{share_id}/{file_id}")
    }
    pub fn zip_key(share_id: &str) -> String {
        format!("{share_id}/archive.zip")
    }

    /// Upload a local file (streamed, multipart for big files).
    pub async fn put_file(&self, key: &str, local: &Path) -> anyhow::Result<()> {
        let mut file = tokio::fs::File::open(local).await?;
        let mut writer = object_store::buffered::BufWriter::new(self.store.clone(), self.path(key));
        tokio::io::copy(&mut file, &mut writer).await?;
        writer.shutdown().await?;
        Ok(())
    }

    pub async fn put_bytes(&self, key: &str, data: Bytes) -> anyhow::Result<()> {
        self.store.put(&self.path(key), data.into()).await?;
        Ok(())
    }

    pub async fn get_stream(&self, key: &str) -> anyhow::Result<BoxStream<'static, std::io::Result<Bytes>>> {
        let res = self.store.get(&self.path(key)).await?;
        Ok(res.into_stream().map_err(std::io::Error::other).boxed())
    }

    pub async fn get_range(&self, key: &str, start: usize, end: usize) -> anyhow::Result<Bytes> {
        if end <= start {
            return Ok(Bytes::new());
        }
        Ok(self.store.get_range(&self.path(key), start..end).await?)
    }

    pub async fn delete(&self, key: &str) -> anyhow::Result<()> {
        match self.store.delete(&self.path(key)).await {
            Ok(()) | Err(object_store::Error::NotFound { .. }) => Ok(()),
            Err(e) => Err(e.into()),
        }
    }

    /// Delete every object of a share.
    pub async fn delete_share(&self, share_id: &str) -> anyhow::Result<()> {
        let prefix = self.path(share_id);
        let metas: Vec<_> = self.store.list(Some(&prefix)).try_collect().await.unwrap_or_default();
        for m in metas {
            let _ = self.store.delete(&m.location).await;
        }
        Ok(())
    }

    /// Write and read back a tiny object, to prove the backend works.
    pub async fn self_test(&self) -> anyhow::Result<()> {
        let key = format!(".healthcheck-{}", crate::util::random_id(6));
        self.put_bytes(&key, Bytes::from_static(b"ok")).await?;
        let back = self.get_range(&key, 0, 2).await?;
        self.delete(&key).await?;
        if &back[..] != b"ok" {
            bail!("storage returned unexpected data");
        }
        Ok(())
    }
}
