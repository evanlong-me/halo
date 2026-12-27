//! macOS CoreGraphics, CoreFoundation, and ApplicationServices FFI bindings.

#![allow(non_upper_case_globals)]

#[cfg(target_os = "macos")]
mod ax_probe;
#[cfg(target_os = "macos")]
mod ax_tree;
#[cfg(target_os = "macos")]
mod bindings;
#[cfg(target_os = "macos")]
mod core_utils;
#[cfg(target_os = "macos")]
mod keyboard;
#[cfg(target_os = "macos")]
mod mouse_actions;
#[cfg(target_os = "macos")]
mod mouse_sketch;
#[cfg(target_os = "macos")]
mod mouse_glide;
#[cfg(target_os = "macos")]
mod mouse_trace;
#[cfg(target_os = "macos")]
mod mouse_scroll_sweep;

#[cfg(target_os = "macos")]
pub use ax_probe::*;
#[cfg(target_os = "macos")]
pub use ax_tree::*;
#[cfg(target_os = "macos")]
pub use bindings::*;
#[cfg(target_os = "macos")]
pub use core_utils::*;
#[cfg(target_os = "macos")]
pub use keyboard::*;
#[cfg(target_os = "macos")]
pub use mouse_actions::*;
#[cfg(target_os = "macos")]
pub use mouse_glide::*;
#[cfg(target_os = "macos")]
pub use mouse_scroll_sweep::*;
