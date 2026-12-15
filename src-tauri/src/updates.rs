//! Where the updater looks for new versions.
//!
//! `plugins.updater.endpoints` in tauri.conf.json names `latest.json` of the latest GitHub release. The tests set
//! [`ENDPOINT_VARIABLE`] to a server on this computer instead. The update must still be signed with the private key
//! of the public key in tauri.conf.json, which can't be changed here, so the variable can't bring in other programs.

use tauri::{Context, Runtime};

/// Replaces the address of `latest.json`, for tests.
pub const ENDPOINT_VARIABLE: &str = "SCRIPTNOTEPAD_UPDATE_URL";

/// The context with the endpoint of [`ENDPOINT_VARIABLE`], if it is set to an address on this computer.
pub fn context<R: Runtime>(mut context: Context<R>) -> Context<R> {
    if let Some(endpoint) = std::env::var(ENDPOINT_VARIABLE).ok().filter(|url| local(url)) {
        if let Some(updater) = context
            .config_mut()
            .plugins
            .0
            .get_mut("updater")
            .and_then(|value| value.as_object_mut())
        {
            updater.insert("endpoints".into(), serde_json::json!([endpoint]));
            // A test server has no certificate.
            updater.insert("dangerousInsecureTransportProtocol".into(), true.into());
        }
    }
    context
}

/// Whether `url` is on this computer, the only place the variable may point to.
fn local(url: &str) -> bool {
    ["http://127.0.0.1:", "http://localhost:"]
        .iter()
        .any(|start| url.starts_with(start))
}

#[cfg(test)]
mod tests {
    use super::local;

    #[test]
    fn only_this_computer_replaces_the_endpoint() {
        assert!(local("http://127.0.0.1:8123/latest.json"));
        assert!(local("http://localhost:8123/latest.json"));
        assert!(!local("https://example.com/latest.json"));
        assert!(!local("http://127.0.0.1.example.com/latest.json"));
        assert!(!local("http://localhost.example.com:80/latest.json"));
    }
}
