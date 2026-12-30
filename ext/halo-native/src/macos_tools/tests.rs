#[cfg(test)]
use super::annotate_notes::*;
#[cfg(test)]
use super::state::*;
#[cfg(test)]
use super::mouse_math::*;
#[cfg(test)]
use super::mouse_helpers::*;
#[cfg(test)]
use std::sync::atomic::Ordering;

#[cfg(test)]
mod takeover_tests {
    use super::*;

    #[test]
    fn suppresses_takeover_while_agent_mouse_op_is_active() {
        let suppressed = evaluate_human_takeover(
            1255.0,
            792.0,
            Some((756.0, 668.0)),
            180.0,
            true,
            false,
            true,
            12,
            false,
        );
        assert!(!suppressed.moved);
        assert_eq!(suppressed.distance, 0.0);

        let grace_suppressed = evaluate_human_takeover(
            1255.0,
            792.0,
            Some((756.0, 668.0)),
            180.0,
            false,
            true,
            true,
            12,
            false,
        );
        assert!(!grace_suppressed.moved);
        assert_eq!(grace_suppressed.distance, 0.0);

        // Fallback when HID event tap is unavailable
        let fallback_detected = evaluate_human_takeover(
            1255.0,
            792.0,
            Some((756.0, 668.0)),
            180.0,
            false,
            false,
            false,
            0,
            false,
        );
        assert!(fallback_detected.moved);
        assert!(fallback_detected.distance > 500.0);

        let guard = AgentMouseOpGuard::enter();
        assert!(AGENT_MOUSE_OP_DEPTH.load(Ordering::SeqCst) >= 1);
        drop(guard);
        assert_eq!(AGENT_MOUSE_OP_DEPTH.load(Ordering::SeqCst), 0);
        assert!(LAST_AGENT_OP_ENDED_MS.load(Ordering::SeqCst) > 0);
    }

    #[test]
    fn verifies_physical_hid_mouse_events_to_block_false_positives() {
        // OS/WindowServer warp with ZERO real physical mouse events -> NEVER false-triggers
        let os_warp = evaluate_human_takeover(
            1255.0,
            792.0,
            Some((756.0, 668.0)),
            180.0,
            false,
            false,
            true,
            0,
            false,
        );
        assert!(!os_warp.moved);
        assert!(os_warp.physical_event_verified);

        // Single stray jitter / tiny 2-event palm graze -> suppressed for task-pause threshold (>=80px)
        let single_jitter = evaluate_human_takeover(
            980.0,
            700.0,
            Some((756.0, 668.0)),
            180.0,
            false,
            false,
            true,
            2,
            false,
        );
        assert!(!single_jitter.moved);

        // Sustained deliberate physical mouse movement (>=4 events & >180px) -> detected
        let real_move = evaluate_human_takeover(
            980.0,
            700.0,
            Some((756.0, 668.0)),
            180.0,
            false,
            false,
            true,
            6,
            false,
        );
        assert!(real_move.moved);

        // Accidental tap-to-click at the exact same spot (<56px) -> suppressed
        let same_spot_tap = evaluate_human_takeover(
            760.0,
            670.0,
            Some((756.0, 668.0)),
            180.0,
            false,
            false,
            true,
            1,
            true,
        );
        assert!(!same_spot_tap.moved);

        // Deliberate physical click/drag at a displaced location (>=56px) -> detected
        let displaced_click = evaluate_human_takeover(
            840.0,
            670.0,
            Some((756.0, 668.0)),
            180.0,
            false,
            false,
            true,
            2,
            true,
        );
        assert!(displaced_click.moved);

        // Low-threshold dwell release (20px) still triggers on 1 genuine physical move event
        let dwell_release = evaluate_human_takeover(
            790.0,
            668.0,
            Some((756.0, 668.0)),
            20.0,
            false,
            false,
            true,
            1,
            false,
        );
        assert!(dwell_release.moved);
    }

    #[test]
    fn instant_execution_speed_warps_and_pastes_fast() {
        assert_eq!(
            compute_glide_duration_ms_with_speed(100.0, 100.0, 1200.0, 760.0, Some("instant")),
            0
        );
        assert_eq!(
            compute_glide_duration_ms_with_speed(100.0, 100.0, 1200.0, 760.0, Some("execution")),
            0
        );
        assert!(
            compute_glide_duration_ms_with_speed(100.0, 100.0, 1200.0, 760.0, Some("fast")) >= 72
        );
        assert!(should_use_transient_paste_for_speed("hello world", false, Some("instant")));
        assert!(should_use_transient_paste_for_speed("你好", false, Some("instant")));
        assert!(!should_use_transient_paste_for_speed("abc", false, Some("instant")));
        assert!(!should_use_transient_paste_for_speed("hello world", false, Some("fast")));
        assert!(!should_use_transient_paste_for_speed("hello world", true, Some("instant")));
    }

    #[test]
    fn screen_note_cards_split_long_text_without_truncation_and_scale_hold() {
        let short = "已完成操作。";
        assert_eq!(split_screen_note_cards(short, 145.0, 5, 8), vec![short.to_string()]);
        assert!(compute_screen_note_hold_seconds(short, 1) >= 8.0);

        let long_text = "第一部分：我们已经检查了当前的项目依赖、构建配置以及自动化测试流程，所有基础检查都已经正常通过。\n\
                         第二部分：接下来会对核心渲染模块进行重构，将原本单框平面矩形替换为原生毛玻璃浮窗，彻底消除裁切问题。\n\
                         第三部分：当内容超过单张卡片的舒适阅读容量时，会自动按段落与句读拆分成多张卡片并排展示，绝不截断文字。\n\
                         第四部分：停留时间会根据文字长度自动延长，鼠标悬停即可暂停消失并随时点击右上角关闭按钮收起。";
        let cards = split_screen_note_cards(long_text, 100.0, 3, 8);
        assert!(cards.len() >= 2, "long text should split into multiple cards: {cards:?}");
        let rejoined = cards.join("\n");
        assert!(rejoined.contains("第一部分"));
        assert!(rejoined.contains("第四部分"));
        assert!(!rejoined.contains('…'));
        let long_hold = compute_screen_note_hold_seconds(long_text, cards.len());
        assert!(long_hold >= 20.0 && long_hold <= 45.0, "adaptive hold should scale generously: {long_hold}");
    }

    #[test]
    fn non_intrusive_note_animation_triggers_for_instant_or_untrusted() {
        assert!(should_use_non_intrusive_note_animation(false, Some("balanced")));
        assert!(should_use_non_intrusive_note_animation(false, None));
        assert!(should_use_non_intrusive_note_animation(true, Some("instant")));
        assert!(should_use_non_intrusive_note_animation(true, Some("EXECUTION")));
        assert!(!should_use_non_intrusive_note_animation(true, Some("fast")));
        assert!(!should_use_non_intrusive_note_animation(true, Some("balanced")));
        assert!(!should_use_non_intrusive_note_animation(true, None));
    }

    #[test]
    fn auto_animate_card_ms_scales_and_clamps() {
        let tiny = compute_auto_animate_card_ms("好");
        let medium = compute_auto_animate_card_ms("这一段内容会先逐字写出来，然后再展示下一张卡片。");
        let huge = compute_auto_animate_card_ms(&"字".repeat(400));
        assert!(tiny >= 260 && tiny <= 2_200);
        assert!(medium > tiny && medium <= 2_200);
        assert_eq!(huge, 2_200);
    }
}
