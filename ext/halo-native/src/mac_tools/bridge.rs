#![allow(dead_code)]

#[cfg(target_os = "macos")]
unsafe extern "C" {
    pub(super) fn halo_ensure_windows_shareable() -> i32;
    pub(super) fn halo_capture_screens_json(
        max_width: i32,
        quality: f64,
        cursor_only: i32,
        aspect_align: i32,
        show_cursor: i32,
        exclude_pid: i32,
        cursor_pid: i32,
        use_stream_cache: i32,
        prev_frame_hash: u64,
        skip_if_unchanged: i32,
        require_fresh_after_action: i32,
        fresh_wait_budget_ms: i32,
        max_frame_age_ms: i32,
        compose_multi_display: i32,
    ) -> *mut std::ffi::c_char;
    pub(super) fn halo_capture_stream_stop();
    pub(super) fn halo_capture_stream_mark_baseline();
    pub(super) fn halo_capture_stream_pulse_json() -> *mut std::ffi::c_char;
    pub(super) fn halo_stream_grab_fresh_cgimage(
        prev_hash: u64,
        wait_budget_ms: i32,
        out_hash: *mut u64,
        out_changed: *mut i32,
    ) -> *mut std::ffi::c_void;
    pub(super) fn halo_release_cgimage(img: *mut std::ffi::c_void);
    pub(super) fn halo_compose_contact_sheet_json(
        images: *const *const std::ffi::c_void,
        labels: *const *const std::ffi::c_char,
        count: i32,
        tile_w: i32,
        quality: f64,
    ) -> *mut std::ffi::c_char;
    pub(super) fn halo_capture_mark_action_start(expect_window_change: i32);
    pub(super) fn halo_capture_mark_action_start_at(
        expect_window_change: i32,
        target_x: f64,
        target_y: f64,
    );
    pub(super) fn halo_capture_mark_action_end();
    pub(super) fn halo_capture_reset_action_epoch();
    pub(super) fn halo_frontmost_app_json(exclude_pid: i32, cursor_pid: i32) -> *mut std::ffi::c_char;
    pub(super) fn halo_window_at_point_json(
        x: f64,
        y: f64,
        self_pid: i32,
        cursor_pid: i32,
    ) -> *mut std::ffi::c_char;
    pub(super) fn halo_activate_app_pid(pid: i32) -> i32;
    pub(super) fn halo_active_system_overlays_json(
        exclude_pid: i32,
        cursor_pid: i32,
        target_app_hint: *const std::ffi::c_char,
    ) -> *mut std::ffi::c_char;
    pub(super) fn halo_bridge_free_str(ptr: *mut std::ffi::c_char);
    pub(super) fn halo_clipboard_read_text() -> *mut std::ffi::c_char;
    pub(super) fn halo_clipboard_write_text(utf8_text: *const std::ffi::c_char) -> i32;
    pub(super) fn halo_clipboard_write_media(
        image_path: *const std::ffi::c_char,
        file_paths_json: *const std::ffi::c_char,
    ) -> i32;
    pub(super) fn halo_quicklook_preview(path: *const std::ffi::c_char) -> i32;
    pub(super) fn halo_reveal_in_finder(path: *const std::ffi::c_char) -> i32;
}

#[cfg(unix)]
unsafe extern "C" {
    pub(super) fn setpgid(pid: i32, pgid: i32) -> i32;
    pub(super) fn kill(pid: i32, sig: i32) -> i32;
}

#[cfg(target_os = "macos")]
pub(super) fn take_bridge_string(ptr: *mut std::ffi::c_char) -> Option<String> {
    if ptr.is_null() {
        return None;
    }
    let s = unsafe { std::ffi::CStr::from_ptr(ptr) }
        .to_string_lossy()
        .into_owned();
    unsafe {
        halo_bridge_free_str(ptr);
    }
    Some(s)
}

