use super::config::*;
use super::event_tap::*;


mod tests {
    use super::*;

    #[test]
    fn live_toggle_and_ptt_hold_state_machines_coexist_cleanly() {
        // Clear any queued events
        let _ = poll();

        let mut st = TapState::default();
        // Default live_toggle = Option + Space (key_code 49, Alt 0x0008_0000)
        // Default ptt = Right Option (key_code 61)

        // 1. Holding Right Option presses PTT
        process_ptt_hold(
            &mut st,
            cg::K_CG_EVENT_FLAGS_CHANGED,
            61,
            cg::K_CG_EVENT_FLAG_MASK_ALTERNATE | cg::K_DEV_MASK_R_OPTION,
            0,
            1000,
        );
        assert!(st.ptt.is_pressed);

        // 2. Pressing Space while holding Option fires live_toggle and cancels PTT cleanly
        let fired = process_live_toggle(
            &mut st,
            cg::K_CG_EVENT_KEY_DOWN,
            49,
            cg::K_CG_EVENT_FLAG_MASK_ALTERNATE | cg::K_DEV_MASK_R_OPTION,
            0,
            1100,
        );
        assert!(fired);
        assert!(!st.ptt.is_pressed);

        // 3. Debounce ignores rapid second tap within 320ms, allows tap after 320ms
        let debounced = process_live_toggle(
            &mut st,
            cg::K_CG_EVENT_KEY_DOWN,
            49,
            cg::K_CG_EVENT_FLAG_MASK_ALTERNATE,
            0,
            1250,
        );
        assert!(!debounced);
        let second_toggle = process_live_toggle(
            &mut st,
            cg::K_CG_EVENT_KEY_DOWN,
            49,
            cg::K_CG_EVENT_FLAG_MASK_ALTERNATE,
            0,
            1500,
        );
        assert!(second_toggle);

        // 4. Single-modifier live_toggle ignores shortcuts like Cmd+C (had_other_key)
        st.live_toggle = SlotState::from_config(
            &PttHotkeyConfig {
                mode: "single_modifier".into(),
                key_code: 54,
                modifiers: 0,
                label: "右侧 Command".into(),
            },
            true,
        );
        assert!(!process_live_toggle(
            &mut st,
            cg::K_CG_EVENT_FLAGS_CHANGED,
            54,
            cg::K_CG_EVENT_FLAG_MASK_COMMAND | cg::K_DEV_MASK_R_COMMAND,
            0,
            2000,
        ));
        assert!(!process_live_toggle(
            &mut st,
            cg::K_CG_EVENT_KEY_DOWN,
            8, // 'C'
            cg::K_CG_EVENT_FLAG_MASK_COMMAND,
            0,
            2050,
        ));
        assert!(!process_live_toggle(
            &mut st,
            cg::K_CG_EVENT_FLAGS_CHANGED,
            54,
            0,
            0,
            2120,
        ));

        // Clean solo tap of Right Command toggles live call
        assert!(!process_live_toggle(
            &mut st,
            cg::K_CG_EVENT_FLAGS_CHANGED,
            54,
            cg::K_CG_EVENT_FLAG_MASK_COMMAND | cg::K_DEV_MASK_R_COMMAND,
            0,
            2600,
        ));
        assert!(process_live_toggle(
            &mut st,
            cg::K_CG_EVENT_FLAGS_CHANGED,
            54,
            0,
            0,
            2720,
        ));

        // 5. Custom window_toggle and stop_back slots fire cleanly without interfering with PTT
        st.window_toggle = SlotState::from_config(
            &PttHotkeyConfig {
                mode: "key_combo".into(),
                key_code: 4, // 'H'
                modifiers: cg::K_CG_EVENT_FLAG_MASK_COMMAND | cg::K_CG_EVENT_FLAG_MASK_SHIFT,
                label: "Cmd + Shift + H".into(),
            },
            true,
        );
        st.stop_back = SlotState::from_config(
            &PttHotkeyConfig {
                mode: "key_combo".into(),
                key_code: 47, // '.'
                modifiers: cg::K_CG_EVENT_FLAG_MASK_COMMAND,
                label: "Cmd + .".into(),
            },
            true,
        );
        assert!(process_window_toggle(
            &mut st,
            cg::K_CG_EVENT_KEY_DOWN,
            4,
            cg::K_CG_EVENT_FLAG_MASK_COMMAND | cg::K_CG_EVENT_FLAG_MASK_SHIFT,
            0,
            3200,
        ));
        assert!(process_stop_back(
            &mut st,
            cg::K_CG_EVENT_KEY_DOWN,
            47,
            cg::K_CG_EVENT_FLAG_MASK_COMMAND,
            0,
            3700,
        ));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn should_swallow_key_combo_event_matches_only_enabled_key_combo_keydowns() {
        let ctrl_space = SlotState::from_config(&default_window_toggle_config(), true);
        let opt_space = SlotState::from_config(&default_live_toggle_config(), true);
        let disabled_ctrl_space = SlotState::from_config(&default_window_toggle_config(), false);
        let single_mod = SlotState::from_config(&PttHotkeyConfig::default(), true);

        assert!(should_swallow_key_combo_event(
            &ctrl_space,
            cg::K_CG_EVENT_KEY_DOWN,
            49,
            cg::K_CG_EVENT_FLAG_MASK_CONTROL,
        ));
        assert!(should_swallow_key_combo_event(
            &opt_space,
            cg::K_CG_EVENT_KEY_DOWN,
            49,
            cg::K_CG_EVENT_FLAG_MASK_ALTERNATE | cg::K_DEV_MASK_R_OPTION,
        ));
        assert!(!should_swallow_key_combo_event(
            &ctrl_space,
            cg::K_CG_EVENT_KEY_UP,
            49,
            cg::K_CG_EVENT_FLAG_MASK_CONTROL,
        ));
        assert!(!should_swallow_key_combo_event(
            &ctrl_space,
            cg::K_CG_EVENT_FLAGS_CHANGED,
            59,
            cg::K_CG_EVENT_FLAG_MASK_CONTROL,
        ));
        assert!(!should_swallow_key_combo_event(
            &ctrl_space,
            cg::K_CG_EVENT_KEY_DOWN,
            49,
            cg::K_CG_EVENT_FLAG_MASK_CONTROL | cg::K_CG_EVENT_FLAG_MASK_SHIFT,
        ));
        assert!(!should_swallow_key_combo_event(
            &disabled_ctrl_space,
            cg::K_CG_EVENT_KEY_DOWN,
            49,
            cg::K_CG_EVENT_FLAG_MASK_CONTROL,
        ));
        assert!(!should_swallow_key_combo_event(
            &single_mod,
            cg::K_CG_EVENT_KEY_DOWN,
            61,
            cg::K_CG_EVENT_FLAG_MASK_ALTERNATE,
        ));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn default_ctrl_space_window_toggle_triggers_and_debounces() {
        let _ = poll();
        let mut st = TapState::default();
        st.window_toggle = SlotState::from_config(&default_window_toggle_config(), true);

        assert!(process_window_toggle(
            &mut st,
            cg::K_CG_EVENT_KEY_DOWN,
            49,
            cg::K_CG_EVENT_FLAG_MASK_CONTROL,
            0,
            10_000,
        ));
        assert!(!process_window_toggle(
            &mut st,
            cg::K_CG_EVENT_KEY_DOWN,
            49,
            cg::K_CG_EVENT_FLAG_MASK_CONTROL,
            0,
            10_200,
        ));
        assert!(process_window_toggle(
            &mut st,
            cg::K_CG_EVENT_KEY_DOWN,
            49,
            cg::K_CG_EVENT_FLAG_MASK_CONTROL,
            0,
            10_400,
        ));
    }
}
