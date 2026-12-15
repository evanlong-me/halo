fn main() {
    #[cfg(target_os = "macos")]
    {
        println!("cargo:rustc-link-lib=framework=CoreGraphics");
        println!("cargo:rustc-link-lib=framework=CoreFoundation");
        println!("cargo:rustc-link-lib=framework=ApplicationServices");

        println!("cargo:rerun-if-changed=helper/halo_cursor.m");
        let out_dir = std::env::var("OUT_DIR").expect("OUT_DIR not set");
        let out_bin = std::path::Path::new(&out_dir).join("halo-cursor");
        let status = std::process::Command::new("/usr/bin/clang")
            .args([
                "-fobjc-arc",
                "-O2",
                "-framework",
                "AppKit",
                "-framework",
                "CoreGraphics",
                "-framework",
                "QuartzCore",
                "helper/halo_cursor.m",
                "-o",
            ])
            .arg(&out_bin)
            .status()
            .expect("Failed to invoke clang to compile halo-cursor helper");
        assert!(status.success(), "clang failed compiling helper/halo_cursor.m");
    }
}
