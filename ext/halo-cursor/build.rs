fn main() {
    #[cfg(target_os = "macos")]
    {
        for fw in [
            "AppKit",
            "Carbon",
            "CoreFoundation",
            "CoreGraphics",
            "Foundation",
            "QuartzCore",
        ] {
            println!("cargo:rustc-link-lib=framework={fw}");
        }
    }
}
