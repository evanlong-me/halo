fn main() {
    #[cfg(target_os = "macos")]
    {
        // Pure-Rust in-process macOS frameworks (CoreGraphics, CoreAudio, AudioToolbox, etc.)
        for fw in [
            "AppKit",
            "Carbon",
            "CoreGraphics",
            "CoreFoundation",
            "CoreServices",
            "CoreMedia",
            "CoreVideo",
            "ApplicationServices",
            "CoreAudio",
            "AudioToolbox",
            "AVFoundation",
            "CFNetwork",
            "Foundation",
            "ImageIO",
            "IOKit",
            "Security",
            "ScreenCaptureKit",
            "SystemConfiguration",
            "UniformTypeIdentifiers",
            "QuickLookThumbnailing",
            "QuickLookUI",
        ] {
            println!("cargo:rustc-link-lib=framework={fw}");
        }

        let manifest_dir = std::path::PathBuf::from(
            std::env::var("CARGO_MANIFEST_DIR").expect("CARGO_MANIFEST_DIR not set"),
        );
        let crate_dir = if manifest_dir.join("helper/halo_bridge.m").exists() {
            manifest_dir
        } else if let Some(src_dir) = std::path::Path::new(file!())
            .parent()
            .filter(|p| p.join("helper/halo_bridge.m").exists())
        {
            src_dir.to_path_buf()
        } else {
            manifest_dir
                .ancestors()
                .find_map(|a| {
                    let cand = a.join("ext/halo-native");
                    cand.join("helper/halo_bridge.m").exists().then_some(cand)
                })
                .unwrap_or(manifest_dir)
        };
        let out_dir = std::env::var("OUT_DIR").expect("OUT_DIR not set");
        let out_path = std::path::Path::new(&out_dir);

        let is_release = std::env::var("PROFILE").as_deref() == Ok("release");

        // 1. Minimal in-process static ObjC bridge (ScreenCaptureKit + AVCaptureDevice mic auth)
        //    Linked directly into halo-native with zero subprocess spawn.
        let bridge_src = crate_dir.join("helper/halo_bridge.m");
        let security_src = crate_dir.join("helper/halo_security.m");
        println!("cargo:rerun-if-changed={}", bridge_src.display());
        println!("cargo:rerun-if-changed={}", security_src.display());
        let bridge_obj = out_path.join("halo_bridge.o");
        let security_obj = out_path.join("halo_security.o");
        let bridge_lib = out_path.join("libhalo_macos_bridge.a");
        let mut bridge_cmd = std::process::Command::new("/usr/bin/clang");
        bridge_cmd.args(["-fobjc-arc", "-O2"]);
        if is_release {
            bridge_cmd.arg("-fvisibility=hidden");
        }
        bridge_cmd
            .arg("-c")
            .arg(&bridge_src)
            .arg("-o")
            .arg(&bridge_obj);
        let status = bridge_cmd
            .status()
            .expect("Failed to invoke clang to compile helper/halo_bridge.m");
        assert!(status.success(), "clang failed compiling helper/halo_bridge.m");

        let mut sec_cmd = std::process::Command::new("/usr/bin/clang");
        sec_cmd.args(["-fobjc-arc", "-O2"]);
        if is_release {
            sec_cmd.arg("-fvisibility=hidden");
        }
        sec_cmd
            .arg("-c")
            .arg(&security_src)
            .arg("-o")
            .arg(&security_obj);
        let status = sec_cmd
            .status()
            .expect("Failed to invoke clang to compile helper/halo_security.m");
        assert!(status.success(), "clang failed compiling helper/halo_security.m");

        let status = std::process::Command::new("/usr/bin/ar")
            .arg("rcs")
            .arg(&bridge_lib)
            .arg(&bridge_obj)
            .arg(&security_obj)
            .status()
            .expect("Failed to invoke ar to archive libhalo_macos_bridge.a");
        assert!(status.success(), "ar failed creating libhalo_macos_bridge.a");

        println!("cargo:rustc-link-search=native={out_dir}");
        println!("cargo:rustc-link-lib=static=halo_macos_bridge");

        // 2. Isolated 120Hz AppKit overlay cursor process (AppKit + Carbon + CoreGraphics + QuartzCore)
        let cursor_src = crate_dir.join("helper/halo_cursor.m");
        println!("cargo:rerun-if-changed={}", cursor_src.display());
        let cursor_bin = out_path.join("halo-cursor");
        let mut cursor_cmd = std::process::Command::new("/usr/bin/clang");
        cursor_cmd.args(["-fobjc-arc", "-O2"]);
        if is_release {
            cursor_cmd.arg("-fvisibility=hidden");
        }
        cursor_cmd
            .args([
                "-framework",
                "AppKit",
                "-framework",
                "Carbon",
                "-framework",
                "CoreGraphics",
                "-framework",
                "QuartzCore",
            ])
            .arg(&cursor_src)
            .arg("-o")
            .arg(&cursor_bin);
        let status = cursor_cmd
            .status()
            .expect("Failed to invoke clang to compile halo-cursor helper");
        assert!(status.success(), "clang failed compiling helper/halo_cursor.m");
        if is_release {
            let _ = std::process::Command::new("/usr/bin/strip")
                .args(["-x"])
                .arg(&cursor_bin)
                .status();
        }

        // 3. Zero-dependency pure C Qwen3-ASR 0.6B inference engine (Accelerate BLAS + NEON)
        let qwen_dir = crate_dir.join("vendor/qwen-asr");
        let qwen_srcs = [
            "main.c",
            "qwen_asr.c",
            "qwen_asr_kernels.c",
            "qwen_asr_kernels_generic.c",
            "qwen_asr_kernels_neon.c",
            "qwen_asr_kernels_avx.c",
            "qwen_asr_audio.c",
            "qwen_asr_encoder.c",
            "qwen_asr_decoder.c",
            "qwen_asr_tokenizer.c",
            "qwen_asr_safetensors.c",
        ];
        for src in &qwen_srcs {
            println!("cargo:rerun-if-changed={}", qwen_dir.join(src).display());
        }
        let qwen_bin = out_path.join("halo-qwen-asr");
        let mut cmd = std::process::Command::new("/usr/bin/clang");
        cmd.args([
            "-O3",
            "-ffast-math",
            "-DUSE_BLAS",
            "-DACCELERATE_NEW_LAPACK",
            "-Wno-unused-function",
            "-Wno-unused-parameter",
            "-Wno-deprecated-declarations",
        ]);
        if is_release {
            cmd.arg("-fvisibility=hidden");
        }
        cmd.arg("-I").arg(&qwen_dir);
        for src in &qwen_srcs {
            cmd.arg(qwen_dir.join(src));
        }
        cmd.args(["-lm", "-lpthread", "-framework", "Accelerate", "-o"])
            .arg(&qwen_bin);
        let status = cmd
            .status()
            .expect("Failed to invoke clang to compile halo-qwen-asr");
        assert!(status.success(), "clang failed compiling vendor/qwen-asr");
        if is_release {
            let _ = std::process::Command::new("/usr/bin/strip")
                .args(["-x"])
                .arg(&qwen_bin)
                .status();
        }
    }
}
