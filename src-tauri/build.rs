fn main() {
    // The C# host is installed with the program from this folder (see "resources" in tauri.conf.json). It is built
    // with "npm run build-csharp-host", which needs the .NET SDK. Without it the program is built without C#
    // scripts, which then tell how to get them.
    // The Windows installers also include the importer of the old program's data from this folder (see
    // tauri.windows.conf.json), built by "npm run build-importer".
    for folder in ["../target/csharp-host", "../target/importer"] {
        let folder = std::path::Path::new(folder);
        if let Err(error) = std::fs::create_dir_all(folder) {
            println!("cargo:warning=Couldn't create {}: {error}", folder.display());
        }
    }
    tauri_build::build()
}
