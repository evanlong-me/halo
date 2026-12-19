fn main() {
    #[cfg(target_os = "macos")]
    {
        // Pure-Rust in-process macOS frameworks (CoreGraphics, CoreAudio, AudioToolbox, etc.)
        for fw in [
            "AppKit",
            "Carbon",
            "CoreGraphics",
            "CoreFoundation",
            "CoreMedia",
            "CoreVideo",
            "ApplicationServices",
            "CoreAudio",
            "AudioToolbox",
            "AVFoundation",
            "Foundation",
            "ImageIO",
            "ScreenCaptureKit",
            "UniformTypeIdentifiers",
            "QuickLookThumbnailing",
            "QuickLookUI",
        ] {
            println!("cargo:rustc-link-lib=framework={fw}");
        }

        let out_dir = std::env::var("OUT_DIR").expect("OUT_DIR not set");
        let out_path = std::path::Path::new(&out_dir);

        // 1. Minimal in-process static ObjC bridge (ScreenCaptureKit + AVCaptureDevice mic auth)
        //    Linked directly into halo-native with zero subprocess spawn.
        println!("cargo:rerun-if-changed=helper/halo_bridge.m");
        let bridge_obj = out_path.join("halo_bridge.o");
        let bridge_lib = out_path.join("libhalo_macos_bridge.a");
        let status = std::process::Command::new("/usr/bin/clang")
            .args(["-fobjc-arc", "-O2", "-c", "helper/halo_bridge.m", "-o"])
            .arg(&bridge_obj)
            .status()
            .expect("Failed to invoke clang to compile helper/halo_bridge.m");
        assert!(status.success(), "clang failed compiling helper/halo_bridge.m");

        let status = std::process::Command::new("/usr/bin/ar")
            .arg("rcs")
            .arg(&bridge_lib)
            .arg(&bridge_obj)
            .status()
            .expect("Failed to invoke ar to archive libhalo_macos_bridge.a");
        assert!(status.success(), "ar failed creating libhalo_macos_bridge.a");

        println!("cargo:rustc-link-search=native={out_dir}");
        println!("cargo:rustc-link-lib=static=halo_macos_bridge");

        // 2. Isolated 120Hz AppKit overlay cursor process (AppKit + Carbon + CoreGraphics + QuartzCore)
        println!("cargo:rerun-if-changed=helper/halo_cursor.m");
        let cursor_bin = out_path.join("halo-cursor");
        let status = std::process::Command::new("/usr/bin/clang")
            .args([
                "-fobjc-arc",
                "-O2",
                "-framework",
                "AppKit",
                "-framework",
                "Carbon",
                "-framework",
                "CoreGraphics",
                "-framework",
                "QuartzCore",
                "helper/halo_cursor.m",
                "-o",
            ])
            .arg(&cursor_bin)
            .status()
            .expect("Failed to invoke clang to compile halo-cursor helper");
        assert!(status.success(), "clang failed compiling helper/halo_cursor.m");

        // 3. Zero-dependency pure C Qwen3-ASR 0.6B inference engine (Accelerate BLAS + NEON)
        let qwen_dir = std::path::Path::new("vendor/qwen-asr");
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
            println!("cargo:rerun-if-changed=vendor/qwen-asr/{src}");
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
        cmd.arg("-I").arg(qwen_dir);
        for src in &qwen_srcs {
            cmd.arg(qwen_dir.join(src));
        }
        cmd.args(["-lm", "-lpthread", "-framework", "Accelerate", "-o"])
            .arg(&qwen_bin);
        let status = cmd
            .status()
            .expect("Failed to invoke clang to compile halo-qwen-asr");
        assert!(status.success(), "clang failed compiling vendor/qwen-asr");
    }
}
