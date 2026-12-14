use notepad_documents::{Format, Stamp};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

/// Increase when an older version of the application can't use the file without losing something.
pub const VERSION: u32 = 2;

/// The metadata of a tab. The contents are in a separate file.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Document {
    pub id: Uuid,
    /// Empty for a recovered document, whose title is not known.
    #[serde(default)]
    pub title: String,
    #[serde(default = "default_language")]
    pub language: String,
    /// The cursor, scroll and folding state. Only the editor knows the format.
    #[serde(default)]
    pub view_state: serde_json::Value,
    /// The file on the disk, if the document has one.
    #[serde(default)]
    pub path: Option<String>,
    /// How the file was stored when it was last read or written.
    #[serde(default)]
    pub stamp: Option<Stamp>,
    #[serde(flatten)]
    pub format: Format,
    /// The contents or the format differ from the file. Not used without a file.
    #[serde(default)]
    pub modified: bool,
    /// The file couldn't be decoded exactly, so saving it would damage it.
    #[serde(default)]
    pub lossy: bool,
}

fn default_language() -> String {
    "plaintext".into()
}

impl Document {
    pub fn new(title: String) -> Self {
        Self {
            id: Uuid::new_v4(),
            title,
            language: default_language(),
            view_state: serde_json::Value::Null,
            path: None,
            stamp: None,
            format: Format::default(),
            modified: false,
            lossy: false,
        }
    }

    pub fn recovered(id: Uuid) -> Self {
        Self {
            id,
            ..Self::new(String::new())
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClosedDocument {
    #[serde(flatten)]
    pub document: Document,
    /// Milliseconds since the Unix epoch.
    #[serde(default)]
    pub closed_at: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Manifest {
    pub version: u32,
    pub name: String,
    #[serde(default)]
    pub active: Option<Uuid>,
    pub tabs: Vec<Document>,
    /// The latest is first.
    #[serde(default)]
    pub closed: Vec<ClosedDocument>,
    /// The files opened or saved in this session. The latest is first.
    #[serde(default)]
    pub recent: Vec<String>,
}

pub enum ParseError {
    NewerVersion,
    Damaged,
}

impl Manifest {
    pub fn new(name: &str) -> Self {
        Self {
            version: VERSION,
            name: name.into(),
            active: None,
            tabs: Vec::new(),
            closed: Vec::new(),
            recent: Vec::new(),
        }
    }

    pub fn parse(bytes: &[u8]) -> Result<Self, ParseError> {
        // Read the version first, because a newer format may not fit the current structure at all.
        #[derive(Deserialize)]
        struct Version {
            version: u32,
        }
        let Version { version } = serde_json::from_slice(bytes).map_err(|_| ParseError::Damaged)?;
        if version > VERSION {
            return Err(ParseError::NewerVersion);
        }
        let mut manifest: Self = serde_json::from_slice(bytes).map_err(|_| ParseError::Damaged)?;
        // It is written in the current format the next time, which older versions must not open.
        manifest.version = VERSION;
        Ok(manifest)
    }

    pub fn to_bytes(&self) -> Vec<u8> {
        serde_json::to_vec_pretty(self).expect("the manifest has only string keys")
    }

    pub fn ids(&self) -> impl Iterator<Item = Uuid> + '_ {
        let closed = self.closed.iter().map(|closed| closed.document.id);
        self.tabs.iter().map(|tab| tab.id).chain(closed)
    }

    pub fn tab_index(&self, id: Uuid) -> Option<usize> {
        self.tabs.iter().position(|tab| tab.id == id)
    }
}
