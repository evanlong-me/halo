use crate::*;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn coordinate_scaling_maps_retina_and_1x() {
        // 1280x800 screenshot on 1512x982 logical display
        let (x, y) = macos_tools::scale_point(640.0, 400.0, 1280.0, 800.0, 1512.0, 982.0);
        assert!((x - 756.0).abs() < 0.01);
        assert!((y - 491.0).abs() < 0.01);

        // Clamps out-of-bounds values cleanly
        let (cx, cy) = macos_tools::scale_point(9999.0, -20.0, 1280.0, 800.0, 1440.0, 900.0);
        assert_eq!(cx, 1440.0);
        assert_eq!(cy, 0.0);
    }

    #[test]
    fn parses_hotkeys_and_modifiers() {
        let (code, flags) =
            macos_tools::parse_modifiers_and_key(&["cmd".into(), "shift".into(), "4".into()]).unwrap();
        assert_eq!(code, 0x15);
        assert_ne!(flags, 0);

        let (space_code, ctrl_flags) =
            macos_tools::parse_modifiers_and_key(&["ctrl".into(), "space".into()]).unwrap();
        assert_eq!(space_code, 0x31);
        assert_ne!(ctrl_flags, 0);

        assert!(macos_tools::parse_modifiers_and_key(&["cmd".into()]).is_err());
        assert!(macos_tools::parse_modifiers_and_key(&["unknown_key_xyz".into()]).is_err());
    }

    #[test]
    fn permissions_probe_does_not_panic() {
        let perms = permissions::check_all_permissions();
        assert_eq!(perms.len(), 4);
        assert!(perms.iter().any(|p| p.id == "accessibility"));
        assert!(perms.iter().any(|p| p.id == "screen_recording"));
        assert!(perms.iter().any(|p| p.id == "microphone"));
        assert!(perms.iter().any(|p| p.id == "automation"));
        assert!(!perms.iter().any(|p| p.id == "full_disk_access"));
        assert!(!perms.iter().any(|p| p.id == "input_monitoring"));
        assert!(!perms.iter().any(|p| p.id == "camera"));
    }

    #[test]
    fn shell_exec_and_timeout_work() {
        let ok = macos_tools::run_shell("echo halo_ok", None, 5_000).unwrap();
        assert_eq!(ok.exit_code, 0);
        assert!(!ok.timed_out);
        assert!(ok.stdout.contains("halo_ok"));

        let timed = macos_tools::run_shell("sleep 2", None, 500).unwrap();
        assert!(timed.timed_out);

        // Grandchild background process holding stdout must be killed via process group without hanging
        let start = std::time::Instant::now();
        let pg_timed = macos_tools::run_shell("sleep 10 & wait", None, 500).unwrap();
        assert!(pg_timed.timed_out);
        assert!(start.elapsed() < std::time::Duration::from_secs(3));
    }

    #[test]
    fn frontmost_info_probe_does_not_panic() {
        let info = macos_tools::get_frontmost_info();
        assert!(info.pid >= 0);
        #[cfg(target_os = "macos")]
        {
            assert!(info.display_width > 0.0);
            assert!(info.display_height > 0.0);
        }
    }

    #[test]
    fn dispatch_rejects_unknown_action() {
        let err = dispatch("no_such_action", "{}").unwrap_err();
        assert!(err.contains("Unknown MacBridge action"));
    }

    #[test]
    fn virtual_cursor_dispatch_works_in_test_mode() {
        let ok = dispatch(
            "virtual_cursor",
            r#"{"cmd":"status","x":640,"y":360,"label":"思考中…"}"#,
        )
        .unwrap();
        assert!(ok.contains("true"));
        let mv = dispatch(
            "virtual_cursor",
            r#"{"cmd":"move","x":400,"y":280,"duration":0.36,"label":"点击按钮"}"#,
        )
        .unwrap();
        assert!(mv.contains("true"));
        let sc = dispatch(
            "virtual_cursor",
            r#"{"cmd":"scroll","x":400,"y":280,"dx":0,"dy":-240,"label":"向下滚动…"}"#,
        )
        .unwrap();
        assert!(sc.contains("true"));
        let hide = dispatch("virtual_cursor", r#"{"cmd":"hide"}"#).unwrap();
        assert!(hide.contains("true"));
        let clear = dispatch("virtual_cursor", r#"{"cmd":"clear_all"}"#).unwrap();
        assert!(clear.contains("true"));
        assert!(!audio_native::stream_audio_is_active());
    }

    #[test]
    fn annotation_trajectory_planner_and_dispatch_work_for_all_styles() {
        for style in [
            "circle",
            "underline",
            "box",
            "arrow",
            "bracket",
            "line",
            "highlight",
            "check",
            "cross",
            "star",
        ] {
            let strokes = macos_tools::plan_annotation_strokes(
                style, 720.0, 450.0, 140.0, 56.0, 0.0, 0.0, 1440.0, 900.0, 1.2,
            );
            assert!(!strokes.is_empty(), "style {style} should produce strokes");
            for s in &strokes {
                assert!(s.len() >= 10, "style {style} stroke should be dense for 120Hz cursor tracing");
                for &(x, y) in s {
                    assert!((12.0..=1428.0).contains(&x), "x={x} out of screen bounds for {style}");
                    assert!((12.0..=888.0).contains(&y), "y={y} out of screen bounds for {style}");
                }
            }
        }
        // Explicit endpoint arrow and freehand polyline produce smooth dense strokes
        let explicit_arrow = macos_tools::plan_annotation_strokes_ex(
            "arrow",
            220.0,
            240.0,
            Some(640.0),
            Some(420.0),
            None,
            80.0,
            40.0,
            0.0,
            0.0,
            1440.0,
            900.0,
            0.4,
        );
        assert_eq!(explicit_arrow.len(), 3);
        let freehand_pts = [(100.0, 100.0), (260.0, 180.0), (420.0, 120.0)];
        let freehand = macos_tools::plan_annotation_strokes_ex(
            "freehand",
            100.0,
            100.0,
            None,
            None,
            Some(&freehand_pts),
            80.0,
            40.0,
            0.0,
            0.0,
            1440.0,
            900.0,
            0.4,
        );
        assert_eq!(freehand.len(), 1);
        assert!(freehand[0].len() >= 20);

        // Multi-stroke styles emit separate subpaths for natural pen-up hops
        assert_eq!(
            macos_tools::plan_annotation_strokes("underline", 720.0, 450.0, 260.0, 36.0, 0.0, 0.0, 1440.0, 900.0, 0.5).len(),
            2
        );
        assert_eq!(
            macos_tools::plan_annotation_strokes("bracket", 720.0, 450.0, 80.0, 220.0, 0.0, 0.0, 1440.0, 900.0, 0.5).len(),
            2
        );
        assert_eq!(
            macos_tools::plan_annotation_strokes("cross", 720.0, 450.0, 64.0, 64.0, 0.0, 0.0, 1440.0, 900.0, 0.5).len(),
            2
        );
        assert_eq!(
            macos_tools::plan_annotation_strokes("arrow", 720.0, 450.0, 36.0, 36.0, 0.0, 0.0, 1440.0, 900.0, 0.5).len(),
            3
        );
        let fast = macos_tools::compute_annotation_draw_duration_ms(400.0, Some("fast"));
        let bal = macos_tools::compute_annotation_draw_duration_ms(400.0, Some("balanced"));
        let slow = macos_tools::compute_annotation_draw_duration_ms(400.0, Some("cinematic"));
        assert!(fast < bal && bal < slow);

        let res = dispatch(
            "annotate_screen",
            r#"{"x":640,"y":360,"width":120,"height":48,"style":"circle","label":"设置入口","holdSeconds":5.0,"speed":"balanced"}"#,
        )
        .unwrap();
        assert!(res.contains(r#""ok":true"#));
        assert!(res.contains(r#""style":"circle""#));

        let text_res = dispatch(
            "annotate_screen",
            r#"{"x":320,"y":200,"style":"text","text":"第一步：点击这里","color":"sky","keepExisting":true}"#,
        )
        .unwrap();
        assert!(text_res.contains(r#""ok":true"#));
        assert!(text_res.contains(r#""style":"text""#));

        let clear_res = dispatch("annotate_screen", r#"{"style":"clear"}"#).unwrap();
        assert!(clear_res.contains(r#""ok":true"#));
        assert!(clear_res.contains(r#""style":"clear""#));
    }

    #[test]
    fn canvas_sketch_planner_curves_slows_at_bends_and_preserves_endpoints() {
        // Multi-point curving horse-neck contour with a sharp bend
        let curved_input = vec![vec![
            (300.0, 420.0, None),
            (340.0, 320.0, None),
            (430.0, 290.0, Some(90)),
            (520.0, 360.0, None),
            (610.0, 330.0, None),
        ]];
        let planned_sketch = macos_tools::plan_canvas_sketch_strokes(
            &curved_input,
            Some("sketch"),
            Some("thoughtful"),
            Some("balanced"),
        );
        assert_eq!(planned_sketch.len(), 1);
        let st = &planned_sketch[0];
        assert!(st.samples.len() >= 40, "curved stroke should be densely sampled");

        // Exact start and end anchor points are preserved (sin(pi*u) contour envelope = 0 at endpoints)
        let first = st.samples.first().unwrap();
        let last = st.samples.last().unwrap();
        assert!((first.x - 300.0).abs() < 0.01 && (first.y - 420.0).abs() < 0.01);
        assert!((last.x - 610.0).abs() < 0.01 && (last.y - 330.0).abs() < 0.01);

        // Monotonic timestamps and smooth time interpolation
        for w in st.samples.windows(2) {
            assert!(w[1].t_ms >= w[0].t_ms);
        }
        let mid_pt = macos_tools::sample_planned_canvas_stroke(st, (st.total_ms as f64) * 0.5);
        assert!(mid_pt.0 > 320.0 && mid_pt.0 < 590.0);

        // Thoughtful sketching has genuine thinking pauses & slower pace than expressive
        let planned_expressive = macos_tools::plan_canvas_sketch_strokes(
            &curved_input,
            Some("sketch"),
            Some("expressive"),
            Some("balanced"),
        );
        assert!(st.total_ms > planned_expressive[0].total_ms);
        assert!(st.pre_aim_ms > planned_expressive[0].pre_aim_ms);
        assert!(st.post_think_ms > planned_expressive[0].post_think_ms);

        // 2-point stroke in "sketch" mode bows organically off the ruler line, while "precise" stays collinear
        let two_pt = vec![vec![(200.0, 300.0, None), (500.0, 300.0, None)]];
        let sketch_2pt = macos_tools::plan_canvas_sketch_strokes(&two_pt, Some("sketch"), Some("thoughtful"), None);
        let precise_2pt = macos_tools::plan_canvas_sketch_strokes(&two_pt, Some("precise"), Some("thoughtful"), None);
        let max_sketch_dev = sketch_2pt[0]
            .samples
            .iter()
            .map(|s| (s.y - 300.0).abs())
            .fold(0.0_f64, f64::max);
        let max_precise_dev = precise_2pt[0]
            .samples
            .iter()
            .map(|s| (s.y - 300.0).abs())
            .fold(0.0_f64, f64::max);
        assert!(max_sketch_dev >= 2.0, "sketch 2-pt stroke should have subtle organic bow");
        assert!(max_precise_dev < 0.05, "precise 2-pt stroke should stay strictly straight");

        // Tight bend slows down relative to a straight stroke of similar length
        let sharp_turn = vec![vec![
            (200.0, 400.0, None),
            (350.0, 400.0, None),
            (280.0, 260.0, None),
            (420.0, 260.0, None),
        ]];
        let straight_same_len = vec![vec![(200.0, 400.0, None), (650.0, 400.0, None)]];
        let p_turn = macos_tools::plan_canvas_sketch_strokes(&sharp_turn, Some("sketch"), Some("thoughtful"), None);
        let p_straight =
            macos_tools::plan_canvas_sketch_strokes(&straight_same_len, Some("sketch"), Some("thoughtful"), None);
        assert!(
            p_turn[0].total_ms > p_straight[0].total_ms,
            "sharp-bend contour ({}ms) should savor turns slower than straight line ({}ms)",
            p_turn[0].total_ms,
            p_straight[0].total_ms
        );
    }

    #[test]
    fn canvas_sketch_4d_pressure_differentiates_light_medium_heavy_and_soft_lift_dispatches() {
        let base_curve = vec![vec![
            (200.0, 400.0, None, None),
            (320.0, 320.0, None, None),
            (460.0, 350.0, None, None),
            (580.0, 300.0, None, None),
        ]];
        let light = macos_tools::plan_canvas_sketch_strokes_ex(
            &base_curve,
            Some("sketch"),
            Some("thoughtful"),
            Some("light"),
            None,
            None,
        );
        let medium = macos_tools::plan_canvas_sketch_strokes_ex(
            &base_curve,
            Some("sketch"),
            Some("thoughtful"),
            Some("medium"),
            None,
            None,
        );
        let heavy = macos_tools::plan_canvas_sketch_strokes_ex(
            &base_curve,
            Some("sketch"),
            Some("thoughtful"),
            Some("heavy"),
            None,
            None,
        );

        let (_, _, p_light_mid) =
            macos_tools::sample_planned_canvas_stroke_4d(&light[0], (light[0].total_ms as f64) * 0.5);
        let (_, _, p_med_mid) =
            macos_tools::sample_planned_canvas_stroke_4d(&medium[0], (medium[0].total_ms as f64) * 0.5);
        let (_, _, p_heavy_mid) =
            macos_tools::sample_planned_canvas_stroke_4d(&heavy[0], (heavy[0].total_ms as f64) * 0.5);

        assert!(p_light_mid < 0.42 && p_med_mid > p_light_mid + 0.15 && p_heavy_mid > p_med_mid + 0.15);
        assert!(light[0].entry_dwell_ms < medium[0].entry_dwell_ms && medium[0].entry_dwell_ms < heavy[0].entry_dwell_ms);
        assert!(light[0].total_ms < heavy[0].total_ms, "heavy brushwork should feel more deliberate than light sweep");

        // Entry taper (轻入锋) & exit lift-off taper (轻提收锋) are lighter than mid-stroke body
        let (_, _, p_entry) = macos_tools::sample_planned_canvas_stroke_4d(&medium[0], 0.0);
        let (_, _, p_exit) =
            macos_tools::sample_planned_canvas_stroke_4d(&medium[0], medium[0].total_ms as f64);
        assert!(p_entry < p_med_mid && p_exit < p_med_mid);

        // Explicit per-waypoint pressure curve (light -> heavy -> light) interpolates smoothly
        let sculpted = vec![vec![
            (200.0, 400.0, None, Some(0.20)),
            (350.0, 340.0, None, Some(0.95)),
            (500.0, 400.0, None, Some(0.18)),
        ]];
        let p_sculpted = macos_tools::plan_canvas_sketch_strokes_ex(
            &sculpted,
            Some("fluid"),
            Some("thoughtful"),
            Some("medium"),
            None,
            None,
        );
        let (_, _, ps_mid) = macos_tools::sample_planned_canvas_stroke_4d(
            &p_sculpted[0],
            (p_sculpted[0].total_ms as f64) * 0.5,
        );
        let (_, _, ps_end) = macos_tools::sample_planned_canvas_stroke_4d(
            &p_sculpted[0],
            p_sculpted[0].total_ms as f64,
        );
        assert!(ps_mid > 0.70 && ps_end < 0.25);

        let soft_res = dispatch("soft_finish_active_stroke", "{}").unwrap();
        assert!(soft_res.contains(r#""ok":true"#));
    }

}
