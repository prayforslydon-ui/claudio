fn main() {
    // L'installateur embarque l'installeur NSIS de Claudio : il doit exister avant la compilation.
    let payload = std::path::Path::new("payload/claudio-app-setup.exe");
    println!("cargo:rerun-if-changed=payload/claudio-app-setup.exe");
    if !payload.exists() {
        panic!(
            "\n\n  payload/claudio-app-setup.exe introuvable.\n  Lance plutôt .\\build-installer.ps1 à la racine du projet : il compile Claudio puis l'installateur.\n\n"
        );
    }
    tauri_build::build()
}
