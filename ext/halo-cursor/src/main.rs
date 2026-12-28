#[cfg(target_os = "macos")]
mod cg;
#[cfg(target_os = "macos")]
mod commands;
#[cfg(target_os = "macos")]
mod commands_annotate;
#[cfg(target_os = "macos")]
mod controller_core;
#[cfg(target_os = "macos")]
mod controller_notes;
#[cfg(target_os = "macos")]
mod controller_tick;
#[cfg(target_os = "macos")]
mod controller_window;
#[cfg(target_os = "macos")]
mod cursor_view;
#[cfg(target_os = "macos")]
mod cursor_view_draw;
#[cfg(target_os = "macos")]
mod geometry;
#[cfg(target_os = "macos")]
mod notes;
#[cfg(target_os = "macos")]
mod overlay_draw;
#[cfg(target_os = "macos")]
mod overlay_draw_active;
#[cfg(target_os = "macos")]
mod overlay_pill;
#[cfg(target_os = "macos")]
mod overlay_state;
#[cfg(target_os = "macos")]
mod types;

#[cfg(target_os = "macos")]
fn main() {
    use std::cell::RefCell;
    use std::io::{BufRead, BufReader};
    use std::rc::Rc;
    use std::sync::{Arc, Mutex};

    use dispatch2::DispatchQueue;
    use objc2::MainThreadMarker;
    use objc2_app_kit::{
        NSAppearance, NSAppearanceNameAqua, NSAppearanceNameDarkAqua, NSApplication,
        NSApplicationActivationPolicy,
    };

    use crate::cg::is_system_dark_mode;
    use crate::controller_core::AppState;
    use crate::types::WireCmd;

    let mtm = MainThreadMarker::new().expect("halo-cursor must run on the main thread");
    let app = NSApplication::sharedApplication(mtm);
    app.setActivationPolicy(NSApplicationActivationPolicy::Accessory);
    let boot_dark = is_system_dark_mode(mtm);
    let app_name = unsafe {
        if boot_dark {
            NSAppearanceNameDarkAqua
        } else {
            NSAppearanceNameAqua
        }
    };
    app.setAppearance(NSAppearance::appearanceNamed(app_name).as_deref());

    let state_rc: Rc<RefCell<AppState>> = AppState::create(mtm);
    // Keep AppState reachable strictly on the main thread via thread_local!
    thread_local! {
        static MAIN_STATE: RefCell<Option<Rc<RefCell<AppState>>>> = const { RefCell::new(None) };
    }
    MAIN_STATE.with(|slot| *slot.borrow_mut() = Some(state_rc));

    struct BatchQueue {
        items: Vec<WireCmd>,
        flush_scheduled: bool,
    }
    let queue = Arc::new(Mutex::new(BatchQueue {
        items: Vec::with_capacity(16),
        flush_scheduled: false,
    }));
    let queue_bg = Arc::clone(&queue);

    std::thread::spawn(move || {
        let stdin = std::io::stdin();
        let reader = BufReader::new(stdin.lock());
        for line in reader.lines() {
            let Ok(line) = line else { break };
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            let Ok(cmd) = serde_json::from_str::<WireCmd>(trimmed) else {
                continue;
            };
            let need_schedule = {
                let Ok(mut q) = queue_bg.lock() else {
                    continue;
                };
                let replace_last = q.items.last().is_some_and(|last| {
                    let same_mirror = cmd.mirror_system_cursor == last.mirror_system_cursor;
                    (cmd.cmd == "audio_level" && last.cmd == "audio_level")
                        || (cmd.cmd == "status" && last.cmd == "status")
                        || (cmd.cmd == "drag_move" && last.cmd == "drag_move" && same_mirror)
                        || (cmd.cmd == "glide_step" && last.cmd == "glide_step" && same_mirror)
                });
                if replace_last {
                    if let Some(last) = q.items.last_mut() {
                        *last = cmd;
                    }
                } else {
                    q.items.push(cmd);
                }
                if !q.flush_scheduled {
                    q.flush_scheduled = true;
                    true
                } else {
                    false
                }
            };
            if need_schedule {
                let q_flush = Arc::clone(&queue_bg);
                DispatchQueue::main().exec_async(move || {
                    let batch = {
                        let Ok(mut q) = q_flush.lock() else {
                            return;
                        };
                        q.flush_scheduled = false;
                        std::mem::take(&mut q.items)
                    };
                    MAIN_STATE.with(|slot| {
                        if let Some(ref rc) = *slot.borrow() {
                            for item in &batch {
                                AppState::handle_payload(rc, item);
                            }
                        }
                    });
                });
            }
        }
        DispatchQueue::main().exec_async(|| {
            if let Some(mtm) = MainThreadMarker::new() {
                let app = NSApplication::sharedApplication(mtm);
                app.terminate(None);
            }
        });
    });

    app.run();
    MAIN_STATE.with(|slot| {
        *slot.borrow_mut() = None;
    });
}

#[cfg(not(target_os = "macos"))]
fn main() {}
