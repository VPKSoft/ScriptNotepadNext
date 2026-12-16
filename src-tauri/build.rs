fn main() {
    // The Windows installers include the importer of the old program's data from this folder (see
    // tauri.windows.conf.json), built by "npm run build-importer".
    let folder = std::path::Path::new("../target/importer");
    if let Err(error) = std::fs::create_dir_all(folder) {
        println!("cargo:warning=Couldn't create {}: {error}", folder.display());
    }
    tauri_build::build()
}
