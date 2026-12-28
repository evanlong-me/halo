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
        let crate_dir = if manifest_dir.join("vendor/qwen-asr/qwen_asr.c").exists() {
            manifest_dir
        } else if let Some(src_dir) = std::path::Path::new(file!())
            .parent()
            .filter(|p| p.join("vendor/qwen-asr/qwen_asr.c").exists())
        {
            src_dir.to_path_buf()
        } else {
            manifest_dir
                .ancestors()
                .find_map(|a| {
                    let cand = a.join("ext/halo-native");
                    cand.join("vendor/qwen-asr/qwen_asr.c")
                        .exists()
                        .then_some(cand)
                })
                .unwrap_or(manifest_dir)
        };
        let out_dir = std::env::var("OUT_DIR").expect("OUT_DIR not set");
        let out_path = std::path::Path::new(&out_dir);

        let is_release = std::env::var("PROFILE").as_deref() == Ok("release");

        // 1. Isolated pure-Rust 120Hz AppKit overlay cursor process (`ext/halo-cursor`)
        let halo_cursor_dir = crate_dir
            .parent()
            .expect("ext/halo-native parent dir")
            .join("halo-cursor");
        let halo_cursor_manifest = halo_cursor_dir.join("Cargo.toml");
        println!("cargo:rerun-if-changed={}", halo_cursor_manifest.display());
        println!(
            "cargo:rerun-if-changed={}",
            halo_cursor_dir.join("build.rs").display()
        );
        if let Ok(entries) = std::fs::read_dir(halo_cursor_dir.join("src")) {
            let mut srcs: Vec<_> = entries.filter_map(|e| e.ok()).map(|e| e.path()).collect();
            srcs.sort();
            for src in srcs {
                println!("cargo:rerun-if-changed={}", src.display());
            }
        }
        let cursor_target_dir = out_path.join("halo-cursor-target");
        let cargo_bin = std::env::var_os("CARGO").unwrap_or_else(|| "cargo".into());
        let mut cursor_cmd = std::process::Command::new(cargo_bin);
        cursor_cmd
            .arg("build")
            .arg("--manifest-path")
            .arg(&halo_cursor_manifest)
            .arg("--target-dir")
            .arg(&cursor_target_dir);
        if is_release {
            cursor_cmd.arg("--release");
        }
        let status = cursor_cmd
            .status()
            .expect("Failed to invoke cargo to compile ext/halo-cursor");
        assert!(status.success(), "cargo failed compiling ext/halo-cursor");
        let built_cursor = cursor_target_dir
            .join(if is_release { "release" } else { "debug" })
            .join("halo-cursor");
        let cursor_bin = out_path.join("halo-cursor");
        std::fs::copy(&built_cursor, &cursor_bin)
            .expect("Failed to copy built halo-cursor binary into OUT_DIR");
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

        // 4. Statically linked sherpa-onnx v1.12.9 C API (no-tts) for in-process SenseVoice ASR
        link_sherpa_onnx_static(out_path);
    }
}

#[cfg(target_os = "macos")]
fn link_sherpa_onnx_static(out_path: &std::path::Path) {
    const ARCHIVE_NAME: &str = "sherpa-onnx-v1.12.9-osx-universal2-static-no-tts";
    const ARCHIVE_URL: &str = "https://github.com/k2-fsa/sherpa-onnx/releases/download/v1.12.9/sherpa-onnx-v1.12.9-osx-universal2-static-no-tts.tar.bz2";
    const EXPECTED_SHA256: &str =
        "2cb705b3c243d7bacdbc5cd3ecfb6cfb5e345f5565c3542a0a37686203450490";

    let cache_parent = std::env::var_os("HOME")
        .map(|h| std::path::PathBuf::from(h).join("Library/Caches/halo"))
        .unwrap_or_else(|| out_path.to_path_buf());
    let cache_dir = cache_parent.join(ARCHIVE_NAME);
    let lib_dir = cache_dir.join("lib");

    let is_ready = |d: &std::path::Path| {
        d.join("lib/libsherpa-onnx-c-api.a").is_file() && d.join("lib/libonnxruntime.a").is_file()
    };

    if !is_ready(&cache_dir) {
        std::fs::create_dir_all(&cache_parent).unwrap_or_else(|e| {
            panic!("Failed to create sherpa-onnx cache dir {}: {e}", cache_parent.display())
        });
        let pid = std::process::id();
        let tmp_tar = cache_parent.join(format!(".sherpa-dl-{pid}.tar.bz2"));
        let stage_dir = cache_parent.join(format!(".sherpa-extract-{pid}"));
        let _ = std::fs::remove_file(&tmp_tar);
        let _ = std::fs::remove_dir_all(&stage_dir);

        let dl_status = std::process::Command::new("/usr/bin/curl")
            .args(["-fsSL", "--retry", "3", "-o"])
            .arg(&tmp_tar)
            .arg(ARCHIVE_URL)
            .status()
            .expect("Failed to invoke curl for sherpa-onnx static archive");
        assert!(dl_status.success(), "Failed to download {ARCHIVE_URL}");

        let sha_out = std::process::Command::new("/usr/bin/shasum")
            .args(["-a", "256"])
            .arg(&tmp_tar)
            .output()
            .expect("Failed to invoke shasum");
        assert!(sha_out.status.success(), "shasum failed on sherpa-onnx archive");
        let got_sha = String::from_utf8_lossy(&sha_out.stdout)
            .split_whitespace()
            .next()
            .unwrap_or("")
            .to_ascii_lowercase();
        if got_sha != EXPECTED_SHA256 {
            let _ = std::fs::remove_file(&tmp_tar);
            panic!("sherpa-onnx SHA256 mismatch: expected {EXPECTED_SHA256}, got {got_sha}");
        }

        std::fs::create_dir_all(&stage_dir).expect("Failed to create sherpa-onnx stage dir");
        let tar_status = std::process::Command::new("/usr/bin/tar")
            .args(["-xjf"])
            .arg(&tmp_tar)
            .arg("-C")
            .arg(&stage_dir)
            .status()
            .expect("Failed to invoke tar for sherpa-onnx archive");
        let _ = std::fs::remove_file(&tmp_tar);
        assert!(tar_status.success(), "Failed to extract sherpa-onnx archive");

        let extracted = stage_dir.join(ARCHIVE_NAME);
        if std::fs::rename(&extracted, &cache_dir).is_err() && !is_ready(&cache_dir) {
            let _ = std::fs::remove_dir_all(&stage_dir);
            panic!("Failed to install sherpa-onnx cache at {}", cache_dir.display());
        }
        let _ = std::fs::remove_dir_all(&stage_dir);
    }

    assert!(
        is_ready(&cache_dir),
        "sherpa-onnx static libs missing under {}",
        lib_dir.display()
    );

    println!("cargo:rustc-link-search=native={}", lib_dir.display());
    let mut libs = Vec::new();
    for entry in std::fs::read_dir(&lib_dir).expect("Failed to read sherpa-onnx lib dir") {
        let path = entry.expect("dir entry").path();
        if let Some(fname) = path.file_name().and_then(|s| s.to_str())
            && let Some(stem) = fname.strip_prefix("lib").and_then(|s| s.strip_suffix(".a"))
        {
            if stem.contains("cxx") || stem.contains("portaudio") {
                continue;
            }
            libs.push(stem.to_string());
        }
    }
    libs.sort();
    for lib in libs {
        println!("cargo:rustc-link-lib=static={lib}");
    }
    println!("cargo:rustc-link-lib=framework=CoreML");
    println!("cargo:rustc-link-lib=dylib=c++");
}
