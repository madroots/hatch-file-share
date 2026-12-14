//! Small helpers used across the server.

use rand::{distributions::Alphanumeric, Rng};
use sha2::{Digest, Sha256};

pub fn now() -> i64 {
    chrono::Utc::now().timestamp()
}

/// Random URL-safe identifier made of lowercase letters and digits.
pub fn random_id(len: usize) -> String {
    const CHARS: &[u8] = b"abcdefghijkmnopqrstuvwxyz23456789";
    let mut rng = rand::thread_rng();
    (0..len).map(|_| CHARS[rng.gen_range(0..CHARS.len())] as char).collect()
}

pub fn random_secret(len: usize) -> String {
    rand::thread_rng().sample_iter(&Alphanumeric).take(len).map(char::from).collect()
}

pub fn sha256_hex(data: &[u8]) -> String {
    hex::encode(Sha256::digest(data))
}

/// Parse a relative duration ("30m", "12h", "7d", "2w", "3mo", "1y", "1-day", "never")
/// or an absolute RFC 3339 date into a unix timestamp. `Ok(0)` means "never expires".
pub fn parse_expiration(input: &str) -> Result<i64, String> {
    let s = input.trim().to_lowercase();
    if s.is_empty() || s == "never" || s == "0" || s == "none" {
        return Ok(0);
    }
    if let Ok(dt) = chrono::DateTime::parse_from_rfc3339(input.trim()) {
        return Ok(dt.timestamp());
    }
    let secs = parse_duration_secs(&s)?;
    Ok(now() + secs)
}

/// Parse a duration into seconds; 0 for "0"/"never"/empty.
pub fn parse_duration_secs(input: &str) -> Result<i64, String> {
    let s = input.trim().to_lowercase().replace(['-', ' '], "");
    if s.is_empty() || s == "0" || s == "never" || s == "none" {
        return Ok(0);
    }
    let digits: String = s.chars().take_while(|c| c.is_ascii_digit()).collect();
    let unit = &s[digits.len()..];
    let n: i64 = digits.parse().map_err(|_| format!("Invalid duration '{input}'"))?;
    let mult = match unit {
        "s" | "sec" | "secs" | "second" | "seconds" => 1,
        "m" | "min" | "mins" | "minute" | "minutes" => 60,
        "h" | "hr" | "hrs" | "hour" | "hours" => 3600,
        "d" | "day" | "days" | "" => 86_400,
        "w" | "week" | "weeks" => 7 * 86_400,
        "mo" | "month" | "months" => 30 * 86_400,
        "y" | "year" | "years" => 365 * 86_400,
        _ => return Err(format!("Unknown time unit in '{input}' (use m, h, d, w, mo, y or never)")),
    };
    Ok(n * mult)
}

/// Parse a size like "1GB", "500 MB", "1048576" into bytes.
pub fn parse_size(input: &str) -> Result<u64, String> {
    let s = input.trim().to_lowercase().replace(' ', "");
    let digits: String = s.chars().take_while(|c| c.is_ascii_digit() || *c == '.').collect();
    let unit = &s[digits.len()..];
    let n: f64 = digits.parse().map_err(|_| format!("Invalid size '{input}'"))?;
    let mult: f64 = match unit {
        "" | "b" => 1.0,
        "k" | "kb" => 1e3,
        "kib" => 1024.0,
        "m" | "mb" => 1e6,
        "mib" => 1024.0 * 1024.0,
        "g" | "gb" => 1e9,
        "gib" => 1024.0 * 1024.0 * 1024.0,
        "t" | "tb" => 1e12,
        _ => return Err(format!("Unknown size unit in '{input}'")),
    };
    Ok((n * mult) as u64)
}

pub fn human_size(bytes: u64) -> String {
    const UNITS: [&str; 5] = ["B", "KB", "MB", "GB", "TB"];
    let mut v = bytes as f64;
    let mut i = 0;
    while v >= 1000.0 && i < UNITS.len() - 1 {
        v /= 1000.0;
        i += 1;
    }
    if i == 0 {
        format!("{bytes} B")
    } else {
        format!("{v:.1} {}", UNITS[i])
    }
}

/// "in 3 days", "2 hours ago", "never".
pub fn relative_time(ts: i64) -> String {
    if ts == 0 {
        return "never".into();
    }
    let diff = ts - now();
    let abs = diff.abs();
    let (n, unit) = if abs < 60 {
        (abs, "second")
    } else if abs < 3600 {
        (abs / 60, "minute")
    } else if abs < 86_400 {
        (abs / 3600, "hour")
    } else if abs < 30 * 86_400 {
        (abs / 86_400, "day")
    } else if abs < 365 * 86_400 {
        (abs / (30 * 86_400), "month")
    } else {
        (abs / (365 * 86_400), "year")
    };
    let plural = if n == 1 { "" } else { "s" };
    if diff >= 0 {
        format!("in {n} {unit}{plural}")
    } else {
        format!("{n} {unit}{plural} ago")
    }
}

/// Lowercase slug, used for folder names derived from a product name.
pub fn slug(s: &str) -> String {
    let mut out = String::new();
    for c in s.chars() {
        if c.is_ascii_alphanumeric() {
            out.push(c.to_ascii_lowercase());
        } else if !out.ends_with('-') && !out.is_empty() {
            out.push('-');
        }
    }
    out.trim_end_matches('-').to_string()
}

/// Make a file name safe to store and to put in a header.
pub fn clean_file_name(name: &str) -> String {
    let base = name.rsplit(['/', '\\']).next().unwrap_or(name);
    let cleaned: String = base
        .chars()
        .filter(|c| !c.is_control())
        .collect::<String>()
        .trim()
        .to_string();
    if cleaned.is_empty() || cleaned == "." || cleaned == ".." {
        "file".into()
    } else {
        cleaned.chars().take(255).collect()
    }
}

pub fn valid_share_id(id: &str) -> bool {
    (3..=64).contains(&id.len())
        && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn durations() {
        assert_eq!(parse_duration_secs("7d").unwrap(), 7 * 86400);
        assert_eq!(parse_duration_secs("1-day").unwrap(), 86400);
        assert_eq!(parse_duration_secs("3 months").unwrap(), 90 * 86400);
        assert_eq!(parse_duration_secs("never").unwrap(), 0);
        assert_eq!(parse_size("1GB").unwrap(), 1_000_000_000);
        assert_eq!(parse_size("10 MiB").unwrap(), 10 * 1024 * 1024);
    }
}
