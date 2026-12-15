fn main() {
    // The C# host is installed with the program from this folder (see "resources" in tauri.conf.json). It is built
    // with "npm run build-csharp-host", which needs the .NET SDK. Without it the program is built without C#
    // scripts, which then tell how to get them.
    let host = std::path::Path::new("../target/csharp-host");
    if let Err(error) = std::fs::create_dir_all(host) {
        println!("cargo:warning=Couldn't create {}: {error}", host.display());
    }
    tauri_build::build()
}
