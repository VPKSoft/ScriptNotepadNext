use std::collections::{HashMap, HashSet};
use std::fs::{self, File, TryLockError};
use std::io;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use notepad_documents::{Format, Stamp};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::atomic;
use crate::error::{Error, Result};
use crate::manifest::{ClosedDocument, Document, Manifest, ParseError};

const MANIFEST: &str = "session.json";
const BACKUP: &str = "session.json.bak";
const BUFFER_EXTENSION: &str = "txt";
const RECENT_LIMIT: usize = 30;

/// What had to be repaired when the session was opened.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Recovery {
    /// The manifest was damaged or missing.
    pub manifest_damaged: bool,
    /// The number of tabs added for contents the manifest didn't mention.
    pub recovered_tabs: usize,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct SessionInfo {
    pub id: Uuid,
    pub name: String,
}

/// The state of the open session for the user interface.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionView {
    pub id: Uuid,
    pub name: String,
    pub active: Option<Uuid>,
    pub tabs: Vec<Document>,
    pub closed: Vec<ClosedDocument>,
    pub recent: Vec<String>,
}

/// A version of a file on the disk.
#[derive(Debug, Clone)]
pub struct FileVersion {
    pub path: String,
    pub stamp: Stamp,
    pub format: Format,
    pub lossy: bool,
}

/// The saved contents of a tab.
#[derive(Debug)]
pub struct StoredText {
    pub text: String,
    pub revision: Option<Revision>,
}

/// Identifies a version of the contents. The epoch grows when the user interface is loaded again,
/// because its revisions start from the beginning then.
pub type Revision = (u64, u64);

struct Session {
    id: Uuid,
    directory: PathBuf,
    manifest: Manifest,
    /// The manifest as it is on the disk.
    saved: Vec<u8>,
    revisions: HashMap<Uuid, Revision>,
}

/// The sessions in a folder, one of which is open.
pub struct Store {
    root: PathBuf,
    closed_limit: usize,
    epoch: u64,
    session: Session,
    recovery: Recovery,
    /// Unlocked by the operating system when the process ends, however that happens.
    _lock: File,
}

/// A tab for [`Store::import_session`].
pub struct ImportedTab {
    pub document: Document,
    pub text: String,
}

/// The contents of a session for [`Store::import_session`].
pub struct ImportedSession {
    pub name: String,
    pub tabs: Vec<ImportedTab>,
    /// The index of the active tab.
    pub active: Option<usize>,
    /// With the times of closing in milliseconds since the Unix epoch, the latest first.
    pub closed: Vec<(ImportedTab, u64)>,
    /// The paths of the recent files, the latest first.
    pub recent: Vec<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Workspace {
    active_session: Uuid,
}

impl Store {
    /// Opens the folder, creating it if needed, and the session used last.
    ///
    /// `closed_limit` is the number of closed tabs to keep for reopening.
    pub fn open(root: &Path, default_name: &str, closed_limit: usize) -> Result<Self> {
        let sessions = root.join("sessions");
        fs::create_dir_all(&sessions).map_err(Error::io(&sessions))?;
        let lock = lock(root)?;

        let existing = session_ids(&sessions)?;
        let id = active_session(root)
            .filter(|id| existing.contains(id))
            .or_else(|| existing.first().copied());
        let (session, recovery) = match id {
            Some(id) => Session::open(&sessions, id)?,
            None => (
                Session::create(&sessions, default_name)?,
                Recovery::default(),
            ),
        };
        let store = Self {
            root: root.to_path_buf(),
            closed_limit,
            epoch: 0,
            session,
            recovery,
            _lock: lock,
        };
        store.remember_session()?;
        Ok(store)
    }

    /// Call when the user interface starts. Returns its epoch for [`Self::save_buffer`].
    pub fn begin_epoch(&mut self) -> u64 {
        self.epoch += 1;
        self.epoch
    }

    /// What was repaired since the last call.
    pub fn take_recovery(&mut self) -> Recovery {
        std::mem::take(&mut self.recovery)
    }

    pub fn view(&self) -> SessionView {
        let manifest = &self.session.manifest;
        SessionView {
            id: self.session.id,
            name: manifest.name.clone(),
            active: manifest.active,
            tabs: manifest.tabs.clone(),
            closed: manifest.closed.clone(),
            recent: manifest.recent.clone(),
        }
    }

    // ----- Sessions -----

    /// All sessions, sorted by name.
    pub fn sessions(&self) -> Result<Vec<SessionInfo>> {
        let directory = self.root.join("sessions");
        let mut result = Vec::new();
        for id in session_ids(&directory)? {
            let name = if id == self.session.id {
                self.session.manifest.name.clone()
            } else {
                session_name(&directory.join(id.to_string())).unwrap_or_else(|| id.to_string())
            };
            result.push(SessionInfo { id, name });
        }
        result.sort_by_key(|session| session.name.to_lowercase());
        Ok(result)
    }

    /// Creates a session and opens it.
    pub fn create_session(&mut self, name: &str) -> Result<()> {
        self.session = Session::create(&self.root.join("sessions"), name)?;
        self.remember_session()
    }

    /// Opens another session. If that fails, the current one stays open.
    pub fn switch_session(&mut self, id: Uuid) -> Result<()> {
        if id == self.session.id {
            return Ok(());
        }
        let sessions = self.root.join("sessions");
        if !sessions.join(id.to_string()).is_dir() {
            return Err(Error::UnknownSession(id));
        }
        (self.session, self.recovery) = Session::open(&sessions, id)?;
        self.remember_session()
    }

    /// Creates a session with the given tabs and opens it. For importing from another program.
    ///
    /// The closed tabs are kept in the given order, the latest first, and empty ones are left out.
    pub fn import_session(&mut self, imported: ImportedSession) -> Result<Uuid> {
        let mut session = Session::create(&self.root.join("sessions"), &imported.name)?;
        let mut manifest = session.manifest.clone();
        let closed = imported
            .closed
            .into_iter()
            .filter(|(tab, _)| !tab.text.is_empty());
        let closed: Vec<_> = closed.take(self.closed_limit).collect();
        for tab in imported
            .tabs
            .iter()
            .chain(closed.iter().map(|(tab, _)| tab))
        {
            let path = session.buffer_path(tab.document.id);
            atomic::write(&path, tab.text.as_bytes()).map_err(Error::io(&path))?;
        }
        manifest.active = imported
            .active
            .and_then(|index| imported.tabs.get(index))
            .or(imported.tabs.first())
            .map(|tab| tab.document.id);
        manifest.tabs = imported.tabs.into_iter().map(|tab| tab.document).collect();
        manifest.closed = closed
            .into_iter()
            .map(|(tab, closed_at)| ClosedDocument {
                document: tab.document,
                closed_at,
            })
            .collect();
        manifest.recent = imported.recent;
        manifest.recent.truncate(RECENT_LIMIT);
        session.commit(manifest)?;
        let id = session.id;
        self.session = session;
        self.remember_session()?;
        Ok(id)
    }

    pub fn rename_session(&mut self, name: &str) -> Result<()> {
        let mut manifest = self.session.manifest.clone();
        manifest.name = name.into();
        self.session.commit(manifest)
    }

    /// Deletes a session that isn't open, with all its contents.
    pub fn delete_session(&mut self, id: Uuid) -> Result<()> {
        if id == self.session.id {
            return Err(Error::SessionOpen(id));
        }
        let sessions = self.root.join("sessions");
        let directory = sessions.join(id.to_string());
        if !directory.is_dir() {
            return Err(Error::UnknownSession(id));
        }
        // After the renaming it isn't a session anymore, even if deleting is interrupted.
        let deleted = sessions.join(format!("deleted-{id}"));
        fs::rename(&directory, &deleted).map_err(Error::io(&directory))?;
        fs::remove_dir_all(&deleted).map_err(Error::io(&deleted))
    }

    fn remember_session(&self) -> Result<()> {
        if active_session(&self.root) == Some(self.session.id) {
            return Ok(());
        }
        let path = self.root.join("workspace.json");
        let workspace = Workspace {
            active_session: self.session.id,
        };
        let bytes = serde_json::to_vec_pretty(&workspace).expect("a plain structure");
        atomic::write(&path, &bytes).map_err(Error::io(&path))
    }

    // ----- Tabs -----

    /// Adds an empty tab and makes it active.
    pub fn add_tab(&mut self, title: String) -> Result<Document> {
        let document = Document::new(title);
        let path = self.session.buffer_path(document.id);
        atomic::write(&path, b"").map_err(Error::io(&path))?;

        let mut manifest = self.session.manifest.clone();
        manifest.active = Some(document.id);
        manifest.tabs.push(document.clone());
        self.session.commit(manifest)?;
        Ok(document)
    }

    /// Adds a tab for a file and makes it active.
    pub fn add_file_tab(
        &mut self,
        title: String,
        language: String,
        file: FileVersion,
        text: &str,
    ) -> Result<Uuid> {
        let mut document = Document::new(title);
        document.language = language;
        let id = document.id;
        let path = self.session.buffer_path(id);
        atomic::write(&path, text.as_bytes()).map_err(Error::io(&path))?;

        let mut manifest = self.session.manifest.clone();
        remember_file(&mut manifest, &file.path);
        take_file(&mut document, file);
        manifest.active = Some(id);
        manifest.tabs.push(document);
        self.session.commit(manifest)?;
        Ok(id)
    }

    pub fn document(&self, id: Uuid) -> Result<&Document> {
        Ok(&self.session.manifest.tabs[self.session.tab(id)?])
    }

    pub fn set_title(&mut self, id: Uuid, title: String) -> Result<()> {
        self.change_tab(id, |document| document.title = title)
    }

    pub fn set_language(&mut self, id: Uuid, language: String) -> Result<()> {
        self.change_tab(id, |document| document.language = language)
    }

    /// Changes how the document is saved the next time.
    pub fn set_format(&mut self, id: Uuid, format: Format) -> Result<()> {
        self.change_tab(id, |document| {
            document.modified |= document.path.is_some() && document.format != format;
            document.format = format;
        })
    }

    /// Takes note of the current version of the file without using its contents.
    ///
    /// `keep` tells that the contents in the tab are wanted instead of those in the file.
    pub fn set_stamp(&mut self, id: Uuid, stamp: Option<Stamp>, keep: bool) -> Result<()> {
        self.change_tab(id, |document| {
            document.stamp = stamp.or(document.stamp);
            document.modified |= keep;
        })
    }

    /// Moves the tab to another place.
    pub fn move_tab(&mut self, id: Uuid, index: usize) -> Result<()> {
        let from = self.session.tab(id)?;
        let mut manifest = self.session.manifest.clone();
        let document = manifest.tabs.remove(from);
        manifest
            .tabs
            .insert(index.min(manifest.tabs.len()), document);
        self.session.commit(manifest)
    }

    pub fn clear_recent(&mut self) -> Result<()> {
        let mut manifest = self.session.manifest.clone();
        manifest.recent.clear();
        self.session.commit(manifest)
    }

    fn change_tab(&mut self, id: Uuid, change: impl FnOnce(&mut Document)) -> Result<()> {
        let index = self.session.tab(id)?;
        let mut manifest = self.session.manifest.clone();
        change(&mut manifest.tabs[index]);
        self.session.commit(manifest)
    }

    pub fn set_active(&mut self, id: Uuid) -> Result<()> {
        self.session.tab(id)?;
        let mut manifest = self.session.manifest.clone();
        manifest.active = Some(id);
        self.session.commit(manifest)
    }

    pub fn set_view_state(&mut self, id: Uuid, view_state: serde_json::Value) -> Result<()> {
        self.change_tab(id, |document| document.view_state = view_state)
    }

    /// Closes the tab. Its contents are kept for [`Self::reopen_tab`] unless it is empty.
    pub fn close_tab(&mut self, id: Uuid) -> Result<()> {
        let index = self.session.tab(id)?;
        let path = self.session.buffer_path(id);
        let empty = match fs::metadata(&path) {
            Ok(metadata) => metadata.len() == 0,
            Err(error) if error.kind() == io::ErrorKind::NotFound => true,
            Err(error) => return Err(Error::io(&path)(error)),
        };

        let mut manifest = self.session.manifest.clone();
        let document = manifest.tabs.remove(index);
        if manifest.active == Some(id) {
            let neighbor = index.min(manifest.tabs.len().saturating_sub(1));
            manifest.active = manifest.tabs.get(neighbor).map(|tab| tab.id);
        }
        let mut forgotten = Vec::new();
        if empty {
            forgotten.push(id);
        } else {
            let closed = ClosedDocument {
                document,
                closed_at: now(),
            };
            manifest.closed.insert(0, closed);
            let kept = self.closed_limit.min(manifest.closed.len());
            let excess = manifest.closed.drain(kept..);
            forgotten.extend(excess.map(|closed| closed.document.id));
        }
        self.session.commit(manifest)?;

        for id in forgotten {
            // If this fails, the contents come back as a recovered tab, which is harmless.
            let _ = fs::remove_file(self.session.buffer_path(id));
            self.session.revisions.remove(&id);
        }
        Ok(())
    }

    /// Opens a closed tab again as the last one and makes it active.
    pub fn reopen_tab(&mut self, id: Uuid) -> Result<()> {
        let mut manifest = self.session.manifest.clone();
        let index = manifest
            .closed
            .iter()
            .position(|closed| closed.document.id == id)
            .ok_or(Error::UnknownDocument(id))?;
        let closed = manifest.closed.remove(index);
        manifest.tabs.push(closed.document);
        manifest.active = Some(id);
        self.session.commit(manifest)
    }

    // ----- Contents -----

    pub fn load_buffer(&self, id: Uuid) -> Result<Vec<u8>> {
        self.session.tab(id)?;
        let path = self.session.buffer_path(id);
        let bytes = fs::read(&path).map_err(Error::io(&path))?;
        if std::str::from_utf8(&bytes).is_err() {
            return Err(Error::InvalidText(id));
        }
        Ok(bytes)
    }

    /// Saves the contents unless a newer version has been saved already.
    ///
    /// `modified` tells whether the contents differ from the file of the document.
    /// Returns whether the contents were written.
    pub fn save_buffer(
        &mut self,
        id: Uuid,
        epoch: u64,
        revision: u64,
        modified: bool,
        text: &[u8],
    ) -> Result<bool> {
        let was_modified = self.document(id)?.modified;
        if std::str::from_utf8(text).is_err() {
            return Err(Error::InvalidText(id));
        }
        let version = (epoch, revision);
        let saved = self.session.revisions.get(&id);
        if saved.is_some_and(|saved| *saved >= version) {
            return Ok(false);
        }
        // A crash between the two writes must never leave changed contents marked as unmodified,
        // because they could then be replaced by the file without asking.
        if modified && !was_modified {
            self.change_tab(id, |document| document.modified = true)?;
        }
        let path = self.session.buffer_path(id);
        atomic::write(&path, text).map_err(Error::io(&path))?;
        self.session.revisions.insert(id, version);
        if !modified && was_modified {
            self.change_tab(id, |document| document.modified = false)?;
        }
        Ok(true)
    }

    /// The saved contents, for writing them into a file.
    pub fn stored_text(&self, id: Uuid) -> Result<StoredText> {
        let text = String::from_utf8(self.load_buffer(id)?).map_err(|_| Error::InvalidText(id))?;
        let revision = self.session.revisions.get(&id).copied();
        Ok(StoredText { text, revision })
    }

    /// The contents from [`Self::stored_text`] have been written into a file.
    pub fn file_saved(
        &mut self,
        id: Uuid,
        title: String,
        language: String,
        file: FileVersion,
        saved: Option<Revision>,
    ) -> Result<()> {
        // The user may have continued typing during the writing.
        let modified = self.session.revisions.get(&id) != saved.as_ref();
        let index = self.session.tab(id)?;
        let mut manifest = self.session.manifest.clone();
        remember_file(&mut manifest, &file.path);
        let document = &mut manifest.tabs[index];
        document.title = title;
        document.language = language;
        take_file(document, file);
        document.modified = modified;
        self.session.commit(manifest)
    }

    /// Replaces the contents with those of the file.
    pub fn file_reloaded(&mut self, id: Uuid, file: FileVersion, text: &str) -> Result<()> {
        self.session.tab(id)?;
        let path = self.session.buffer_path(id);
        atomic::write(&path, text.as_bytes()).map_err(Error::io(&path))?;
        self.change_tab(id, |document| take_file(document, file))
    }
}

impl Session {
    fn new(sessions: &Path, id: Uuid, manifest: Manifest) -> Self {
        Self {
            id,
            directory: sessions.join(id.to_string()),
            manifest,
            saved: Vec::new(),
            revisions: HashMap::new(),
        }
    }

    fn create(sessions: &Path, name: &str) -> Result<Self> {
        let mut session = Self::new(sessions, Uuid::new_v4(), Manifest::new(name));
        let buffers = session.buffers();
        fs::create_dir_all(&buffers).map_err(Error::io(&buffers))?;
        session.commit(session.manifest.clone())?;
        Ok(session)
    }

    fn open(sessions: &Path, id: Uuid) -> Result<(Self, Recovery)> {
        let mut session = Self::new(sessions, id, Manifest::new(""));
        let buffers = session.buffers();
        fs::create_dir_all(&buffers).map_err(Error::io(&buffers))?;

        let mut recovery = Recovery::default();
        let path = session.directory.join(MANIFEST);
        let mut manifest = if let Some((manifest, bytes)) = read_manifest(&path)? {
            session.saved = bytes;
            manifest
        } else {
            recovery.manifest_damaged = true;
            if path.exists() {
                // Keep the damaged file: it may still help in finding out what was lost.
                let damaged = format!("session.damaged-{}.json", now());
                let damaged = session.directory.join(damaged);
                fs::copy(&path, &damaged).map_err(Error::io(&damaged))?;
            }
            let backup = read_manifest(&session.directory.join(BACKUP))?;
            backup.map_or_else(|| Manifest::new("Recovered"), |(manifest, _)| manifest)
        };

        let known: HashSet<Uuid> = manifest.ids().collect();
        for orphan in session.orphans(&known)? {
            manifest.tabs.push(Document::recovered(orphan));
            recovery.recovered_tabs += 1;
        }
        let active = manifest.active;
        if active.is_none_or(|id| manifest.tab_index(id).is_none()) {
            manifest.active = manifest.tabs.first().map(|tab| tab.id);
        }
        session.commit(manifest)?;
        Ok((session, recovery))
    }

    /// The contents the manifest doesn't mention. Removes empty ones and unfinished temporary files.
    fn orphans(&self, known: &HashSet<Uuid>) -> Result<Vec<Uuid>> {
        let buffers = self.buffers();
        let mut result = Vec::new();
        for entry in fs::read_dir(&buffers).map_err(Error::io(&buffers))? {
            let path = entry.map_err(Error::io(&buffers))?.path();
            let extension = path.extension().and_then(|extension| extension.to_str());
            if extension == Some(atomic::TEMPORARY_EXTENSION) {
                let _ = fs::remove_file(&path);
                continue;
            }
            if extension != Some(BUFFER_EXTENSION) {
                continue;
            }
            let stem = path.file_stem().and_then(|stem| stem.to_str());
            let Some(id) = stem.and_then(|stem| stem.parse::<Uuid>().ok()) else {
                continue;
            };
            if known.contains(&id) {
                continue;
            }
            if fs::metadata(&path).map_err(Error::io(&path))?.len() == 0 {
                let _ = fs::remove_file(&path);
            } else {
                result.push(id);
            }
        }
        result.sort();
        Ok(result)
    }

    /// Saves the manifest and takes it into use only if that succeeded.
    fn commit(&mut self, manifest: Manifest) -> Result<()> {
        let bytes = manifest.to_bytes();
        if bytes != self.saved {
            if !self.saved.is_empty() {
                let path = self.directory.join(BACKUP);
                atomic::write(&path, &self.saved).map_err(Error::io(&path))?;
            }
            let path = self.directory.join(MANIFEST);
            atomic::write(&path, &bytes).map_err(Error::io(&path))?;
            self.saved = bytes;
        }
        self.manifest = manifest;
        Ok(())
    }

    fn tab(&self, id: Uuid) -> Result<usize> {
        self.manifest
            .tab_index(id)
            .ok_or(Error::UnknownDocument(id))
    }

    fn buffers(&self) -> PathBuf {
        self.directory.join("buffers")
    }

    fn buffer_path(&self, id: Uuid) -> PathBuf {
        self.buffers().join(format!("{id}.{BUFFER_EXTENSION}"))
    }
}

fn take_file(document: &mut Document, file: FileVersion) {
    document.path = Some(file.path);
    document.stamp = Some(file.stamp);
    document.format = file.format;
    document.lossy = file.lossy;
    document.modified = false;
}

fn remember_file(manifest: &mut Manifest, path: &str) {
    manifest.recent.retain(|recent| recent != path);
    manifest.recent.insert(0, path.into());
    manifest.recent.truncate(RECENT_LIMIT);
}

/// `None` if the file is missing or damaged. Other problems are errors, so that a file that can't
/// be read right now isn't replaced.
fn read_manifest(path: &Path) -> Result<Option<(Manifest, Vec<u8>)>> {
    let bytes = match fs::read(path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(Error::io(path)(error)),
    };
    match Manifest::parse(&bytes) {
        Ok(manifest) => Ok(Some((manifest, bytes))),
        Err(ParseError::Damaged) => Ok(None),
        Err(ParseError::NewerVersion) => Err(Error::NewerVersion(path.to_path_buf())),
    }
}

fn session_name(directory: &Path) -> Option<String> {
    [MANIFEST, BACKUP].iter().find_map(|file| {
        let (manifest, _) = read_manifest(&directory.join(file)).ok()??;
        Some(manifest.name)
    })
}

fn session_ids(sessions: &Path) -> Result<Vec<Uuid>> {
    let mut result = Vec::new();
    for entry in fs::read_dir(sessions).map_err(Error::io(sessions))? {
        let entry = entry.map_err(Error::io(sessions))?;
        let name = entry.file_name();
        let id = name.to_str().and_then(|name| name.parse::<Uuid>().ok());
        if let Some(id) = id.filter(|_| entry.path().is_dir()) {
            result.push(id);
        }
    }
    result.sort();
    Ok(result)
}

fn active_session(root: &Path) -> Option<Uuid> {
    let bytes = fs::read(root.join("workspace.json")).ok()?;
    let workspace: Workspace = serde_json::from_slice(&bytes).ok()?;
    Some(workspace.active_session)
}

fn lock(root: &Path) -> Result<File> {
    let path = root.join("lock");
    let file = File::options()
        .create(true)
        .write(true)
        .truncate(false)
        .open(&path)
        .map_err(Error::io(&path))?;
    match file.try_lock() {
        Ok(()) => Ok(file),
        Err(TryLockError::WouldBlock) => Err(Error::InUse(root.to_path_buf())),
        Err(TryLockError::Error(error)) => Err(Error::io(&path)(error)),
    }
}

fn now() -> u64 {
    let since = SystemTime::now().duration_since(UNIX_EPOCH);
    since.map_or(0, |since| {
        u64::try_from(since.as_millis()).unwrap_or(u64::MAX)
    })
}
