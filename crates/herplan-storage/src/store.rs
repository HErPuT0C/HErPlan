//! Snapshots of a project (1.0, spec "ИИ-агенты", 3.4): every file is stored once by the hash of its
//! content, and a snapshot is a list "path → hash". Pictures change rarely, so fifty snapshots of a project with
//! 30 MB of pictures take tens of megabytes instead of the 1.5 GB fifty zips took.
//!
//! Layout, inside the project (the owner's choice) unless `settings.backups.dir` in `project.json` names another
//! folder:
//!
//! ```text
//! backups/objects/ab/cdef…            a file's content, zlib-compressed, named by its SHA-256
//! backups/snapshots/<time>.json       a snapshot: kind, reason, label, time and "path → {hash, size}"
//! backups/auto/, backups/manual/      zips of HErPlan before 1.0, until they are moved in (`migrate_zip`)
//! ```
//!
//! Objects are compressed, so a search over the project folder does not find old copies of documents.

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};

use flate2::read::ZlibDecoder;
use flate2::write::ZlibEncoder;
use flate2::Compression;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::archive::Archive;
use crate::atomic::write_atomic;
use crate::backup::{delete_legacy_zip, legacy_zip, swap_roots, work_dirs};
use crate::clock::Utc;
use crate::error::{AtPath, Result, StorageError};
use crate::layout::{ensure_layout, require_project};
use crate::model::{BackupInfo, BackupKind};
use crate::paths::{segments, PROJECT_FILE};
use crate::walk::project_content;

const SNAPSHOT_FORMAT: &str = "herplan-snapshot";

/// One file of a snapshot.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct SnapshotEntry {
    pub hash: String,
    pub size: u64,
}

/// `backups/snapshots/<name>.json`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Manifest {
    format: String,
    version: u32,
    kind: BackupKind,
    /// Why it was made: "interval", "close", "start", "outside", "migration", "restore", "zip"…
    #[serde(default)]
    reason: Option<String>,
    #[serde(default)]
    label: Option<String>,
    created_at: String,
    files: BTreeMap<String, SnapshotEntry>,
    /// Folders with nothing inside, kept like files.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    dirs: Vec<String>,
}

/// The folder of the snapshot store of the project in `dir`.
pub fn store_dir(dir: &Path) -> PathBuf {
    let custom = fs::read_to_string(dir.join(PROJECT_FILE))
        .ok()
        .and_then(|text| {
            serde_json::from_str::<serde_json::Value>(text.trim_start_matches('\u{feff}')).ok()
        })
        .and_then(|v| {
            v.pointer("/settings/backups/dir")
                .and_then(|d| d.as_str())
                .map(str::to_owned)
        })
        .filter(|d| !d.trim().is_empty());
    match custom {
        Some(d) if Path::new(&d).is_absolute() => PathBuf::from(d),
        Some(d) => dir.join(d),
        None => dir.join("backups"),
    }
}

fn objects_dir(store: &Path) -> PathBuf {
    store.join("objects")
}

fn snapshots_dir(store: &Path) -> PathBuf {
    store.join("snapshots")
}

fn object_path(store: &Path, hash: &str) -> PathBuf {
    objects_dir(store).join(&hash[..2]).join(&hash[2..])
}

fn hash_bytes(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    digest.iter().map(|b| format!("{b:02x}")).collect()
}

fn valid_hash(hash: &str) -> bool {
    hash.len() == 64
        && hash
            .bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
}

/// Stores `bytes` (once) and returns their hash.
fn put_object(store: &Path, bytes: &[u8]) -> Result<String> {
    let hash = hash_bytes(bytes);
    let path = object_path(store, &hash);
    if path.is_file() {
        return Ok(hash);
    }
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).at(parent)?;
    }
    let mut enc = ZlibEncoder::new(
        Vec::with_capacity(bytes.len() / 2 + 64),
        Compression::default(),
    );
    enc.write_all(bytes).at(&path)?;
    let packed = enc.finish().at(&path)?;
    write_atomic(&path, &packed).at(&path)?;
    Ok(hash)
}

/// The content stored under `hash`, checked against it.
fn get_object(store: &Path, hash: &str) -> Result<Vec<u8>> {
    if !valid_hash(hash) {
        return Err(StorageError::invalid_path(hash));
    }
    let path = object_path(store, hash);
    let packed = fs::read(&path).at(&path)?;
    let mut out = Vec::new();
    ZlibDecoder::new(packed.as_slice())
        .read_to_end(&mut out)
        .map_err(|e| StorageError::bad_archive(format!("a damaged copy: {e}"), &path))?;
    if hash_bytes(&out) != hash {
        return Err(StorageError::bad_archive("a damaged copy", &path));
    }
    Ok(out)
}

/// What the project holds now: path → content hash (objects stored on the way when `store` is given).
fn current_files(
    dir: &Path,
    store: Option<&Path>,
) -> Result<(BTreeMap<String, SnapshotEntry>, Vec<String>)> {
    let mut files = BTreeMap::new();
    let mut dirs = Vec::new();
    // A store folder of another name inside the project is not part of it.
    let own = store_dir(dir);
    for found in project_content(dir)? {
        // Neither is git's own history: a restore never touches it, and copying it takes long.
        if found.abs.starts_with(&own) || found.rel.starts_with(".git/") {
            continue;
        }
        if found.is_dir {
            dirs.push(found.rel);
            continue;
        }
        let bytes = fs::read(&found.abs).at(&found.abs)?;
        let hash = match store {
            Some(store) => put_object(store, &bytes)?,
            None => hash_bytes(&bytes),
        };
        files.insert(
            found.rel,
            SnapshotEntry {
                hash,
                size: bytes.len() as u64,
            },
        );
    }
    Ok((files, dirs))
}

/// `stamp`, or `stamp-2`, `stamp-3`… if a snapshot with that name exists.
fn free_name(folder: &Path, stamp: &str) -> String {
    let taken = |name: &str| folder.join(format!("{name}.json")).exists();
    if !taken(stamp) {
        return stamp.to_owned();
    }
    (2u32..)
        .map(|n| format!("{stamp}-{n}"))
        .find(|name| !taken(name))
        .expect("some numbered name is free")
}

fn valid_name(name: &str) -> bool {
    name.len() >= 20
        && Utc::parse_file_stamp(&name[..20]).is_some()
        && name[20..].strip_prefix('-').map_or(name.len() == 20, |n| {
            !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit())
        })
}

fn write_manifest(store: &Path, name: &str, manifest: &Manifest) -> Result<()> {
    let folder = snapshots_dir(store);
    fs::create_dir_all(&folder).at(&folder)?;
    let path = folder.join(format!("{name}.json"));
    let mut text = serde_json::to_string_pretty(manifest).expect("a snapshot serializes");
    text.push('\n');
    write_atomic(&path, text.as_bytes()).at(&path)
}

fn read_manifest(store: &Path, name: &str) -> Result<Manifest> {
    if !valid_name(name) {
        return Err(StorageError::invalid_path(name));
    }
    let path = snapshots_dir(store).join(format!("{name}.json"));
    let text = fs::read_to_string(&path).at(&path)?;
    let manifest: Manifest = serde_json::from_str(text.trim_start_matches('\u{feff}'))
        .map_err(|e| StorageError::bad_archive(format!("a damaged snapshot: {e}"), &path))?;
    if manifest.format != SNAPSHOT_FORMAT {
        return Err(StorageError::bad_archive("not a snapshot", &path));
    }
    Ok(manifest)
}

fn info(name: &str, m: &Manifest) -> BackupInfo {
    BackupInfo {
        kind: m.kind,
        name: name.to_owned(),
        created_at: m.created_at.clone(),
        size: m.files.values().map(|e| e.size).sum(),
        label: m.label.clone(),
        reason: m.reason.clone(),
    }
}

/// Snapshots, newest first, with their manifests.
fn all_manifests(store: &Path) -> Result<Vec<(String, Manifest)>> {
    let folder = snapshots_dir(store);
    let entries = match fs::read_dir(&folder) {
        Ok(entries) => entries,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(StorageError::io(&e, &folder)),
    };
    let mut out = Vec::new();
    for entry in entries {
        let entry = entry.at(&folder)?;
        let file = entry.file_name().to_string_lossy().into_owned();
        let Some(name) = file.strip_suffix(".json") else {
            continue;
        };
        if let Ok(m) = read_manifest(store, name) {
            out.push((name.to_owned(), m));
        }
    }
    out.sort_by(|(a, ma), (b, mb)| {
        mb.created_at
            .cmp(&ma.created_at)
            .then_with(|| order(b).cmp(&order(a)))
    });
    Ok(out)
}

/// Sequence of a name: "…Z" is 1, "…Z-2" is 2.
fn order(name: &str) -> u32 {
    name.get(21..).and_then(|n| n.parse().ok()).unwrap_or(1)
}

/// Makes a snapshot of the project now.
pub fn create_snapshot(
    dir: &Path,
    kind: BackupKind,
    label: Option<&str>,
    reason: Option<&str>,
) -> Result<BackupInfo> {
    require_project(dir)?;
    let store = store_dir(dir);
    let (files, dirs) = current_files(dir, Some(&store))?;
    let now = Utc::now();
    let manifest = Manifest {
        format: SNAPSHOT_FORMAT.into(),
        version: 1,
        kind,
        reason: reason.map(str::to_owned),
        label: label.map(str::to_owned),
        created_at: now.iso(),
        files,
        dirs,
    };
    let name = free_name(&snapshots_dir(&store), &now.file_stamp());
    write_manifest(&store, &name, &manifest)?;
    Ok(info(&name, &manifest))
}

/// An automatic snapshot, only when the files differ from the newest snapshot (on start: the changes made by
/// agents while HErPlan was closed get into a snapshot; before an outside change is taken in).
pub fn snapshot_if_changed(dir: &Path, reason: &str) -> Result<Option<BackupInfo>> {
    require_project(dir)?;
    let store = store_dir(dir);
    let newest = all_manifests(&store)?.into_iter().next();
    let (files, dirs) = current_files(dir, None)?;
    if let Some((_, m)) = &newest {
        if m.files == files && m.dirs == dirs {
            return Ok(None);
        }
    }
    create_snapshot(dir, BackupKind::Auto, None, Some(reason)).map(Some)
}

/// All snapshots, newest first.
pub fn list_snapshots(dir: &Path) -> Result<Vec<BackupInfo>> {
    let store = store_dir(dir);
    Ok(all_manifests(&store)?
        .iter()
        .map(|(name, m)| info(name, m))
        .collect())
}

/// True when `name` is a snapshot of the project (rather than a zip of HErPlan before 1.0).
pub fn is_snapshot(dir: &Path, name: &str) -> bool {
    valid_name(name)
        && snapshots_dir(&store_dir(dir))
            .join(format!("{name}.json"))
            .is_file()
}

/// The content of one file in a snapshot (to show what changed, to take back one file); `None` when the
/// snapshot does not hold it.
pub fn snapshot_file(dir: &Path, name: &str, rel: &str) -> Result<Option<Vec<u8>>> {
    let store = store_dir(dir);
    let manifest = read_manifest(&store, name)?;
    match manifest.files.get(rel) {
        Some(entry) => get_object(&store, &entry.hash).map(Some),
        None => Ok(None),
    }
}

/// The content stored under a hash (the "seen" versions of files point at them, stage 2).
pub fn stored_object(dir: &Path, hash: &str) -> Result<Vec<u8>> {
    get_object(&store_dir(dir), hash)
}

/// Stores contents (versions of files the owner has seen) so they can be shown or taken back later; returns
/// their hashes in order.
pub fn store_objects(dir: &Path, contents: &[Vec<u8>]) -> Result<Vec<String>> {
    let store = store_dir(dir);
    contents.iter().map(|c| put_object(&store, c)).collect()
}

/// Which automatic snapshots a policy keeps: the newest `keep`, the newest of each of the last 30 days and the
/// newest of each week. Manual ones are always kept; `keep: None` keeps everything.
fn kept_names(all: &[(String, Manifest)], keep: Option<u32>, now: Utc) -> BTreeSet<String> {
    let mut kept = BTreeSet::new();
    let Some(keep) = keep else {
        kept.extend(all.iter().map(|(n, _)| n.clone()));
        return kept;
    };
    let today = days_of(&now.iso()).unwrap_or(0);
    let mut days = BTreeSet::new();
    let mut weeks = BTreeSet::new();
    let mut autos = 0u32;
    for (name, m) in all {
        if m.kind == BackupKind::Manual {
            kept.insert(name.clone());
            continue;
        }
        autos += 1;
        let day = days_of(&m.created_at).unwrap_or(0);
        // 1970-01-01 was a Thursday: weeks counted from Monday.
        let week = (day + 3).div_euclid(7);
        let recent = autos <= keep;
        let daily = today - day < 30 && days.insert(day);
        let weekly = weeks.insert(week);
        if recent || daily || weekly {
            kept.insert(name.clone());
        }
    }
    kept
}

/// Days since 1970-01-01 of an ISO time "YYYY-MM-DDT…".
fn days_of(iso: &str) -> Option<i64> {
    let y: i64 = iso.get(0..4)?.parse().ok()?;
    let m: i64 = iso.get(5..7)?.parse().ok()?;
    let d: i64 = iso.get(8..10)?.parse().ok()?;
    // Howard Hinnant's days_from_civil.
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let mp = (m + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    Some(era * 146_097 + doe - 719_468)
}

/// Deletes automatic snapshots the policy does not keep (`keep: None`: none), then the stored contents no
/// snapshot uses any more. Returns how many snapshots were deleted.
pub fn prune_snapshots(dir: &Path, keep: Option<u32>) -> Result<u32> {
    prune_at(dir, keep, Utc::now())
}

fn prune_at(dir: &Path, keep: Option<u32>, now: Utc) -> Result<u32> {
    let store = store_dir(dir);
    let all = all_manifests(&store)?;
    let kept = kept_names(&all, keep, now);
    let mut deleted = 0;
    for (name, _) in &all {
        if kept.contains(name) {
            continue;
        }
        let path = snapshots_dir(&store).join(format!("{name}.json"));
        match fs::remove_file(&path) {
            Ok(()) => deleted += 1,
            Err(e) if e.kind() == io::ErrorKind::NotFound => {}
            Err(e) => return Err(StorageError::io(&e, &path)),
        }
    }
    if deleted > 0 {
        collect_garbage(dir, &store)?;
    }
    Ok(deleted)
}

/// Removes stored contents that no snapshot and no "seen" version uses.
fn collect_garbage(dir: &Path, store: &Path) -> Result<()> {
    let mut used: BTreeSet<String> = all_manifests(store)?
        .into_iter()
        .flat_map(|(_, m)| m.files.into_values().map(|e| e.hash))
        .collect();
    used.extend(kept_hashes(dir, "seen.json", "files"));
    used.extend(kept_hashes(dir, "briefs.json", "briefs"));
    let objects = objects_dir(store);
    let Ok(prefixes) = fs::read_dir(&objects) else {
        return Ok(());
    };
    for prefix in prefixes.flatten() {
        let name = prefix.file_name().to_string_lossy().into_owned();
        let Ok(files) = fs::read_dir(prefix.path()) else {
            continue;
        };
        for file in files.flatten() {
            let rest = file.file_name().to_string_lossy().into_owned();
            let hash = format!("{name}{rest}");
            if valid_hash(&hash) && !used.contains(&hash) {
                let _ = fs::remove_file(file.path());
            }
        }
    }
    Ok(())
}

/// Hashes a file of `.herplan` points at, so they stay stored: the "seen" versions (`seen.json`, stage 2) and
/// what was told to an agent last time (`briefs.json`, "Задание для Claude", stage 5).
fn kept_hashes(dir: &Path, file: &str, key: &str) -> Vec<String> {
    let Ok(text) = fs::read_to_string(dir.join(".herplan").join(file)) else {
        return Vec::new();
    };
    let Ok(value) = serde_json::from_str::<serde_json::Value>(&text) else {
        return Vec::new();
    };
    value
        .get(key)
        .and_then(|f| f.as_object())
        .map(|files| {
            files
                .values()
                .filter_map(|v| {
                    v.as_str()
                        .or_else(|| v.get("hash").and_then(|h| h.as_str()))
                })
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default()
}

/// Replaces the project content with a snapshot. A manual safety snapshot labelled `safety_label` is made
/// first, so a restore can itself be undone; its info is returned. Pictures come back too.
pub fn restore_snapshot(dir: &Path, name: &str, safety_label: &str) -> Result<BackupInfo> {
    require_project(dir)?;
    let store = store_dir(dir);
    let manifest = read_manifest(&store, name)?;
    // Every content must be there before anything is touched.
    for entry in manifest.files.values() {
        if !object_path(&store, &entry.hash).is_file() {
            return Err(StorageError::bad_archive(
                "the snapshot misses a file",
                &object_path(&store, &entry.hash),
            ));
        }
    }
    let safety = create_snapshot(dir, BackupKind::Manual, Some(safety_label), Some("restore"))?;
    let cache = dir.join(".herplan");
    fs::create_dir_all(&cache).at(&cache)?;
    // Unpacked next to the project, then each managed root is swapped in by a rename (backup.rs); folders
    // left by a crash are removed the next time the project is opened.
    let (restored, replaced) = work_dirs(&cache);
    fs::create_dir(&restored).at(&restored)?;
    let result = fs::create_dir(&replaced)
        .at(&replaced)
        .and_then(|()| unpack(&store, &manifest, &restored))
        .and_then(|()| swap_roots(dir, &restored, &replaced));
    let _ = fs::remove_dir_all(&restored);
    if result.is_ok() {
        let _ = fs::remove_dir_all(&replaced);
    } else {
        let _ = fs::remove_dir(&replaced);
    }
    result?;
    ensure_layout(dir)?;
    Ok(safety)
}

fn unpack(store: &Path, manifest: &Manifest, into: &Path) -> Result<()> {
    for (rel, entry) in &manifest.files {
        let parts = segments(rel).ok_or_else(|| StorageError::invalid_path(rel))?;
        let out: PathBuf = into.join(parts.iter().collect::<PathBuf>());
        if let Some(parent) = out.parent() {
            fs::create_dir_all(parent).at(parent)?;
        }
        fs::write(&out, get_object(store, &entry.hash)?).at(&out)?;
    }
    for rel in &manifest.dirs {
        let parts = segments(rel).ok_or_else(|| StorageError::invalid_path(rel))?;
        let out: PathBuf = into.join(parts.iter().collect::<PathBuf>());
        fs::create_dir_all(&out).at(&out)?;
    }
    Ok(())
}

/// Moves a zip backup of HErPlan before 1.0 into the store as a snapshot with the zip's time and label, checks
/// that every file of the zip came in, then deletes the zip (and the label file of a manual version). The zip
/// is read straight into the store: unpacking it into files first took seconds per copy on Windows.
pub fn migrate_zip(dir: &Path, kind: BackupKind, name: &str) -> Result<BackupInfo> {
    require_project(dir)?;
    let store = store_dir(dir);
    let (zip_path, created_at, label) = legacy_zip(dir, kind, name)?;
    let mut archive = Archive::open(&zip_path)?;
    let depth = archive
        .project_depth()
        .ok_or_else(|| StorageError::bad_archive("the backup has no project.json", &zip_path))?;
    let mut files = BTreeMap::new();
    let dirs = archive.read_files(depth, |rel, bytes| {
        let hash = put_object(&store, bytes)?;
        let size = bytes.len() as u64;
        files.insert(rel, SnapshotEntry { hash, size });
        Ok(())
    })?;
    for hash in files.values().map(|e| &e.hash).collect::<BTreeSet<_>>() {
        get_object(&store, hash)?;
    }
    let manifest = Manifest {
        format: SNAPSHOT_FORMAT.into(),
        version: 1,
        kind,
        reason: Some("zip".into()),
        label,
        created_at,
        files,
        dirs,
    };
    let stamp = name.get(..20).unwrap_or(name);
    let target = match moved_before(&store, stamp, &manifest) {
        Some(existing) => existing,
        None => {
            let target = free_name(&snapshots_dir(&store), stamp);
            write_manifest(&store, &target, &manifest)?;
            read_manifest(&store, &target)?;
            target
        }
    };
    delete_legacy_zip(dir, kind, name)?;
    Ok(info(&target, &manifest))
}

/// The snapshot a zip already became: HErPlan was closed, or the zip could not be deleted, right after the
/// snapshot was written.
fn moved_before(store: &Path, stamp: &str, manifest: &Manifest) -> Option<String> {
    std::iter::once(stamp.to_owned())
        .chain((2u32..).map(|n| format!("{stamp}-{n}")))
        .map_while(|name| read_manifest(store, &name).ok().map(|m| (name, m)))
        .find(|(_, m)| m == manifest)
        .map(|(name, _)| name)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::FileText;
    use crate::write::write_project;

    fn file(path: &str, text: &str) -> FileText {
        FileText {
            path: path.into(),
            text: text.into(),
        }
    }

    fn project() -> tempfile::TempDir {
        let tmp = tempfile::tempdir().unwrap();
        crate::layout::create_project(
            tmp.path(),
            &[
                file("project.json", "{\"v\":1}"),
                file("data/entities/a.json", "{\"id\":\"a\"}"),
                file("documents/Диздок.md", "# v1"),
            ],
        )
        .unwrap();
        fs::write(tmp.path().join("assets/big.png"), vec![7u8; 200_000]).unwrap();
        tmp
    }

    fn store_size(dir: &Path) -> u64 {
        fn walk(p: &Path) -> u64 {
            fs::read_dir(p)
                .map(|rd| {
                    rd.flatten()
                        .map(|e| {
                            let m = e.metadata().unwrap();
                            if m.is_dir() {
                                walk(&e.path())
                            } else {
                                m.len()
                            }
                        })
                        .sum()
                })
                .unwrap_or(0)
        }
        walk(&store_dir(dir))
    }

    #[test]
    fn keeps_the_versions_seen_and_briefs_point_at_when_old_snapshots_go() {
        let tmp = project();
        let dir = tmp.path();
        let hashes = store_objects(
            dir,
            &[
                b"seen before".to_vec(),
                b"told to the agent".to_vec(),
                b"lost".to_vec(),
            ],
        )
        .unwrap();
        fs::write(
            dir.join(".herplan/seen.json"),
            format!(
                "{{\"version\":1,\"files\":{{\"documents/a.md\":{{\"hash\":\"{}\"}}}}}}",
                hashes[0]
            ),
        )
        .unwrap();
        fs::write(
            dir.join(".herplan/briefs.json"),
            format!(
                "{{\"version\":1,\"briefs\":{{\"task:t1\":{{\"hash\":\"{}\"}}}}}}",
                hashes[1]
            ),
        )
        .unwrap();
        for i in 0..3 {
            write_project(dir, &[file("documents/Диздок.md", &format!("# v{i}"))], &[]).unwrap();
            create_snapshot(dir, BackupKind::Auto, None, Some("interval")).unwrap();
        }
        assert!(prune_snapshots(dir, Some(1)).unwrap() > 0);
        assert_eq!(stored_object(dir, &hashes[0]).unwrap(), b"seen before");
        assert_eq!(
            stored_object(dir, &hashes[1]).unwrap(),
            b"told to the agent"
        );
        assert!(stored_object(dir, &hashes[2]).is_err());
    }

    #[test]
    fn stores_a_picture_once_for_many_snapshots() {
        let tmp = project();
        let dir = tmp.path();
        for i in 0..20 {
            write_project(dir, &[file("documents/Диздок.md", &format!("# v{i}"))], &[]).unwrap();
            create_snapshot(dir, BackupKind::Auto, None, Some("interval")).unwrap();
        }
        assert_eq!(list_snapshots(dir).unwrap().len(), 20);
        // 200 KB of picture (well compressed here) once, not twenty times.
        assert!(store_size(dir) < 200_000, "{}", store_size(dir));
        let info = &list_snapshots(dir).unwrap()[0];
        assert_eq!(info.reason.as_deref(), Some("interval"));
        assert!(info.size > 200_000);
    }

    #[test]
    fn makes_a_start_snapshot_only_after_a_change() {
        let tmp = project();
        let dir = tmp.path();
        assert!(snapshot_if_changed(dir, "start").unwrap().is_some());
        assert!(snapshot_if_changed(dir, "start").unwrap().is_none());
        // An agent changed a file while HErPlan was closed.
        fs::write(dir.join("data/entities/a.json"), "{\"id\":\"a\",\"x\":1}").unwrap();
        let made = snapshot_if_changed(dir, "start").unwrap().unwrap();
        let text = snapshot_file(dir, &made.name, "data/entities/a.json")
            .unwrap()
            .unwrap();
        assert_eq!(text, b"{\"id\":\"a\",\"x\":1}");
    }

    #[test]
    fn restores_the_whole_project_with_pictures() {
        let tmp = project();
        let dir = tmp.path();
        let first = create_snapshot(dir, BackupKind::Manual, Some("до"), None).unwrap();
        fs::write(dir.join("assets/big.png"), b"other").unwrap();
        fs::write(dir.join("assets/new.png"), b"new").unwrap();
        write_project(dir, &[file("documents/Диздок.md", "# v2")], &[]).unwrap();
        let safety = restore_snapshot(dir, &first.name, "Перед восстановлением").unwrap();
        assert_eq!(safety.kind, BackupKind::Manual);
        assert_eq!(
            fs::read(dir.join("assets/big.png")).unwrap(),
            vec![7u8; 200_000]
        );
        assert!(!dir.join("assets/new.png").exists());
        assert_eq!(
            fs::read_to_string(dir.join("documents/Диздок.md")).unwrap(),
            "# v1"
        );
        // The safety snapshot holds what was there before.
        let back = snapshot_file(dir, &safety.name, "assets/new.png").unwrap();
        assert_eq!(back.as_deref(), Some(&b"new"[..]));
        assert!(!dir.join(".herplan").read_dir().unwrap().any(|e| e
            .unwrap()
            .file_name()
            .to_string_lossy()
            .starts_with("re")));
    }

    #[test]
    fn keeps_recent_daily_and_weekly_snapshots() {
        let tmp = project();
        let dir = tmp.path();
        let store = store_dir(dir);
        let base = Manifest {
            format: SNAPSHOT_FORMAT.into(),
            version: 1,
            kind: BackupKind::Auto,
            reason: None,
            label: None,
            created_at: String::new(),
            files: BTreeMap::new(),
            dirs: vec![],
        };
        // Four snapshots a day for 100 days up to 2026-12-21, and one manual version long ago.
        for day in 0..100i64 {
            for hour in [9, 12, 15, 18] {
                let secs = (days_of("2026-12-21T00:00:00Z").unwrap() - day) * 86_400 + hour * 3600;
                let utc = Utc::from_system(
                    std::time::UNIX_EPOCH + std::time::Duration::from_secs(secs as u64),
                );
                let m = Manifest {
                    created_at: utc.iso(),
                    ..base.clone()
                };
                write_manifest(&store, &utc.file_stamp(), &m).unwrap();
            }
        }
        let manual = Manifest {
            kind: BackupKind::Manual,
            created_at: "2025-01-01T00:00:00Z".into(),
            ..base.clone()
        };
        write_manifest(&store, "2025-01-01T00-00-00Z", &manual).unwrap();
        let now = Utc::parse_file_stamp("2026-12-21T20-00-00Z").unwrap();
        // Never deleting keeps all.
        assert_eq!(prune_at(dir, None, now).unwrap(), 0);
        prune_at(dir, Some(50), now).unwrap();
        let left = all_manifests(&store).unwrap();
        let autos = left
            .iter()
            .filter(|(_, m)| m.kind == BackupKind::Auto)
            .count();
        // 50 newest (12.5 days) + one a day for the rest of 30 days + about one a week for the other 70 days.
        assert!((50 + 17..=50 + 17 + 11).contains(&autos), "{autos}");
        assert!(left.iter().any(|(_, m)| m.kind == BackupKind::Manual));
    }

    #[test]
    fn deletes_contents_no_snapshot_uses() {
        let tmp = project();
        let dir = tmp.path();
        let first = create_snapshot(dir, BackupKind::Auto, None, None).unwrap();
        fs::write(dir.join("assets/big.png"), vec![9u8; 1000]).unwrap();
        create_snapshot(dir, BackupKind::Auto, None, None).unwrap();
        let old = snapshot_file(dir, &first.name, "assets/big.png")
            .unwrap()
            .unwrap();
        let hash = hash_bytes(&old);
        assert!(object_path(&store_dir(dir), &hash).is_file());
        prune_at(dir, Some(1), Utc::now()).unwrap_or(0);
        // Both are of today: the daily rule keeps one, the newest.
        assert_eq!(list_snapshots(dir).unwrap().len(), 1);
        assert!(!object_path(&store_dir(dir), &hash).exists());
    }

    #[test]
    fn moves_old_zips_in_and_deletes_them() {
        let tmp = project();
        let dir = tmp.path();
        let zip =
            crate::backup::create_backup(dir, BackupKind::Manual, Some("Перед главой 3")).unwrap();
        let moved = migrate_zip(dir, BackupKind::Manual, &zip.name).unwrap();
        assert_eq!(moved.label.as_deref(), Some("Перед главой 3"));
        assert_eq!(moved.created_at, zip.created_at);
        assert!(crate::backup::list_backups(dir).unwrap().is_empty());
        let text = snapshot_file(dir, &moved.name, "documents/Диздок.md")
            .unwrap()
            .unwrap();
        assert_eq!(text, b"# v1");
        write_project(dir, &[file("documents/Диздок.md", "# v9")], &[]).unwrap();
        restore_snapshot(dir, &moved.name, "safety").unwrap();
        assert_eq!(
            fs::read_to_string(dir.join("documents/Диздок.md")).unwrap(),
            "# v1"
        );
    }

    #[test]
    fn a_moved_zip_holds_what_the_project_held() {
        let tmp = project();
        let dir = tmp.path();
        fs::create_dir_all(dir.join("documents/Пустая/Глубже")).unwrap();
        fs::write(dir.join("assets/a.bin"), [0u8, 1, 2, 255]).unwrap();
        let now = create_snapshot(dir, BackupKind::Auto, None, None).unwrap();
        let zip = crate::backup::create_backup(dir, BackupKind::Manual, Some("v")).unwrap();
        let moved = migrate_zip(dir, BackupKind::Manual, &zip.name).unwrap();
        let store = store_dir(dir);
        let (a, b) = (
            read_manifest(&store, &now.name).unwrap(),
            read_manifest(&store, &moved.name).unwrap(),
        );
        assert_eq!(a.files, b.files);
        assert_eq!(a.dirs, b.dirs);
        assert!(b.dirs.contains(&"documents/Пустая/Глубже".to_owned()));
        // Nothing is unpacked beside the project on the way.
        assert_eq!(fs::read_dir(dir.join(".herplan")).unwrap().count(), 0);
    }

    #[test]
    fn a_zip_moved_twice_makes_one_snapshot() {
        let tmp = project();
        let dir = tmp.path();
        let zip = crate::backup::create_backup(dir, BackupKind::Auto, None).unwrap();
        let path = dir.join("backups/auto").join(format!("{}.zip", zip.name));
        let bytes = fs::read(&path).unwrap();
        let first = migrate_zip(dir, BackupKind::Auto, &zip.name).unwrap();
        // The program was closed after the snapshot was written and before the zip was deleted.
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, bytes).unwrap();
        let again = migrate_zip(dir, BackupKind::Auto, &zip.name).unwrap();
        assert_eq!(first, again);
        assert_eq!(list_snapshots(dir).unwrap().len(), 1);
        assert!(!path.exists());
    }

    #[test]
    fn leaves_a_damaged_zip_where_it_is() {
        let tmp = project();
        let dir = tmp.path();
        let path = dir.join("backups/auto/2026-10-18T09-40-00Z.zip");
        fs::write(&path, b"not a zip").unwrap();
        assert!(migrate_zip(dir, BackupKind::Auto, "2026-10-18T09-40-00Z").is_err());
        assert!(path.exists());
        assert!(list_snapshots(dir).unwrap().is_empty());
    }

    #[test]
    fn leaves_git_history_out_of_snapshots() {
        let tmp = project();
        let dir = tmp.path();
        fs::create_dir_all(dir.join(".git/objects/ab")).unwrap();
        fs::write(dir.join(".git/objects/ab/cd"), b"object").unwrap();
        fs::write(dir.join(".gitignore"), b"backups/").unwrap();
        let first = create_snapshot(dir, BackupKind::Auto, None, None).unwrap();
        let of = |rel: &str| snapshot_file(dir, &first.name, rel).unwrap();
        assert!(of(".git/objects/ab/cd").is_none());
        assert!(of(".gitignore").is_some());
        // A commit alone makes no new snapshot.
        fs::write(dir.join(".git/objects/ab/ef"), b"another").unwrap();
        assert!(snapshot_if_changed(dir, "start").unwrap().is_none());
    }

    #[test]
    fn follows_the_folder_set_in_the_project() {
        let tmp = project();
        let outside = tempfile::tempdir().unwrap();
        let settings = format!(
            "{{\"settings\":{{\"backups\":{{\"dir\":{}}}}}}}",
            serde_json::to_string(&outside.path().display().to_string()).unwrap()
        );
        fs::write(tmp.path().join("project.json"), settings).unwrap();
        create_snapshot(tmp.path(), BackupKind::Auto, None, None).unwrap();
        assert!(outside.path().join("snapshots").is_dir());
        assert!(!tmp.path().join("backups/snapshots").exists());
    }
}
