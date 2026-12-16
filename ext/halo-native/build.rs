fn main() {
    #[cfg(target_os = "macos")]
    {
        println!("cargo:rustc-link-lib=framework=CoreGraphics");
        println!("cargo:rustc-link-lib=framework=CoreFoundation");
        println!("cargo:rustc-link-lib=framework=ApplicationServices");

        let out_dir = std::env::var("OUT_DIR").expect("OUT_DIR not set");
        let out_path = std::path::Path::new(&out_dir);

        // 1. Independent virtual cursor daemon (AppKit + CoreGraphics + QuartzCore)
        println!("cargo:rerun-if-changed=helper/halo_cursor.m");
        let cursor_bin = out_path.join("halo-cursor");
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
            .arg(&cursor_bin)
            .status()
            .expect("Failed to invoke clang to compile halo-cursor helper");
        assert!(status.success(), "clang failed compiling helper/halo_cursor.m");

        // 2. Native macOS AVFoundation + CoreAudio microphone helper (WAV + live PCM16 streaming + built-in Mac mic priority)
        println!("cargo:rerun-if-changed=helper/halo_mic.m");
        let mic_bin = out_path.join("halo-mic");
        let status = std::process::Command::new("/usr/bin/clang")
            .args([
                "-fobjc-arc",
                "-O2",
                "-framework",
                "Foundation",
                "-framework",
                "AVFoundation",
                "-framework",
                "CoreAudio",
                "-framework",
                "AudioToolbox",
                "helper/halo_mic.m",
                "-o",
            ])
            .arg(&mic_bin)
            .status()
            .expect("Failed to invoke clang to compile halo-mic helper");
        assert!(status.success(), "clang failed compiling helper/halo_mic.m");

        // 3. ScreenCaptureKit zero-disk-IO multi-monitor capture helper (excludes Halo windows)
        println!("cargo:rerun-if-changed=helper/halo_capture.m");
        let capture_bin = out_path.join("halo-capture");
        let status = std::process::Command::new("/usr/bin/clang")
            .args([
                "-fobjc-arc",
                "-O2",
                "-framework",
                "AppKit",
                "-framework",
                "CoreGraphics",
                "-framework",
                "Foundation",
                "-framework",
                "ImageIO",
                "-framework",
                "ScreenCaptureKit",
                "-framework",
                "UniformTypeIdentifiers",
                "helper/halo_capture.m",
                "-o",
            ])
            .arg(&capture_bin)
            .status()
            .expect("Failed to invoke clang to compile halo-capture helper");
        assert!(status.success(), "clang failed compiling helper/halo_capture.m");

        // 4. Listen-only CGEventTap global Push-to-Talk & custom hotkey monitor daemon
        println!("cargo:rerun-if-changed=helper/halo_ptt.m");
        let ptt_bin = out_path.join("halo-ptt");
        let status = std::process::Command::new("/usr/bin/clang")
            .args([
                "-fobjc-arc",
                "-O2",
                "-framework",
                "AppKit",
                "-framework",
                "ApplicationServices",
                "-framework",
                "CoreGraphics",
                "-framework",
                "Foundation",
                "helper/halo_ptt.m",
                "-o",
            ])
            .arg(&ptt_bin)
            .status()
            .expect("Failed to invoke clang to compile halo-ptt helper");
        assert!(status.success(), "clang failed compiling helper/halo_ptt.m");

        // 5. Low-latency streaming PCM16 audio output daemon (AVAudioEngine + instant barge-in stop)
        println!("cargo:rerun-if-changed=helper/halo_audio_out.m");
        let audio_out_bin = out_path.join("halo-audio-out");
        let status = std::process::Command::new("/usr/bin/clang")
            .args([
                "-fobjc-arc",
                "-O2",
                "-framework",
                "Foundation",
                "-framework",
                "AVFoundation",
                "helper/halo_audio_out.m",
                "-o",
            ])
            .arg(&audio_out_bin)
            .status()
            .expect("Failed to invoke clang to compile halo-audio-out helper");
        assert!(status.success(), "clang failed compiling helper/halo_audio_out.m");

        // 6. Ultra-low-latency synthesized UI & tactile sound effects daemon (AVAudioEngine)
        println!("cargo:rerun-if-changed=helper/halo_sfx.m");
        let sfx_bin = out_path.join("halo-sfx");
        let status = std::process::Command::new("/usr/bin/clang")
            .args([
                "-fobjc-arc",
                "-O2",
                "-framework",
                "Foundation",
                "-framework",
                "AVFoundation",
                "helper/halo_sfx.m",
                "-o",
            ])
            .arg(&sfx_bin)
            .status()
            .expect("Failed to invoke clang to compile halo-sfx helper");
        assert!(status.success(), "clang failed compiling helper/halo_sfx.m");

        // 7. Zero-dependency pure C Qwen3-ASR 0.6B inference engine (Accelerate BLAS + NEON)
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
