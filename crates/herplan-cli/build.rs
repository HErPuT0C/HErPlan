// The core script comes from the interface build (`npm run build` in app/ writes app/dist-cli/herplan-core.js).

use std::path::PathBuf;

fn main() {
    let manifest =
        PathBuf::from(std::env::var("CARGO_MANIFEST_DIR").expect("cargo sets the manifest dir"));
    let core = manifest.join("../../app/dist-cli/herplan-core.js");
    println!("cargo:rerun-if-changed={}", core.display());
    if !core.exists() {
        panic!(
            "{} is missing: build the interface first (cd app && npm ci && npm run build)",
            core.display()
        );
    }
    println!(
        "cargo:rustc-env=HERPLAN_CORE_JS={}",
        core.canonicalize().expect("the core exists").display()
    );
}
