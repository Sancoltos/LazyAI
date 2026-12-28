//! Quick sanity check of a model file before handing it to the engine.

use std::{fs::File, io::Read, path::Path};

pub fn check(path: &Path) -> Result<(), String> {
    let mut file = File::open(path).map_err(|e| match e.kind() {
        std::io::ErrorKind::NotFound => {
            "That file no longer exists. Has it been moved or deleted?".to_string()
        }
        std::io::ErrorKind::PermissionDenied => {
            "LazyAI isn't allowed to read that file.".to_string()
        }
        _ => format!("That file couldn't be opened ({e})."),
    })?;
    let mut head = [0u8; 8];
    if file.read_exact(&mut head).is_err() || &head[..4] != b"GGUF" {
        return Err("That isn't a GGUF model file. If you just downloaded it, the download may not have finished.".into());
    }
    let version = u32::from_le_bytes([head[4], head[5], head[6], head[7]]);
    if !(2..=3).contains(&version) {
        return Err(format!(
            "This model uses GGUF version {version}, which LazyAI doesn't support."
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn check_bytes(name: &str, bytes: &[u8]) -> Result<(), String> {
        let path = std::env::temp_dir().join(format!("lazyai-{}-{name}", std::process::id()));
        std::fs::write(&path, bytes).unwrap();
        let result = check(&path);
        std::fs::remove_file(&path).unwrap();
        result
    }

    #[test]
    fn accepts_supported_versions() {
        assert!(check_bytes("v3", b"GGUF\x03\0\0\0rest").is_ok());
        assert!(check_bytes("v2", b"GGUF\x02\0\0\0rest").is_ok());
    }

    #[test]
    fn rejects_everything_else() {
        assert!(check_bytes("html", b"<!DOCTYPE html>")
            .unwrap_err()
            .contains("isn't a GGUF"));
        assert!(check_bytes("empty", b"")
            .unwrap_err()
            .contains("isn't a GGUF"));
        assert!(check_bytes("v9", b"GGUF\x09\0\0\0")
            .unwrap_err()
            .contains("version 9"));
        assert!(check(Path::new("no-such-file.gguf"))
            .unwrap_err()
            .contains("no longer exists"));
    }
}
