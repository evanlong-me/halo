//! Native macOS automation tools: screen capture, mouse/keyboard control,
//! Accessibility UI tree, AppleScript/JXA, shell execution, and clipboard.

mod annotate_geom;
mod mouse_canvas_types;
mod sweep_types;

mod annotate;
mod annotate_notes;
mod annotate_plan;
mod bridge;
mod capture;
mod frontmost;
mod keyboard;
mod mouse;
mod mouse_canvas;
mod mouse_helpers;
mod mouse_math;
mod overlays;
mod state;
mod sweep;
mod system;
mod ui_tree;

#[cfg(test)]
mod tests;

pub use annotate::*;
pub use annotate_notes::*;
pub use annotate_plan::*;
pub use capture::*;
pub use frontmost::*;
pub use keyboard::*;
pub use mouse::*;
pub use mouse_canvas::*;
pub use mouse_helpers::*;
pub use mouse_math::*;
pub use overlays::*;
pub use state::*;
pub use sweep::*;
pub use system::*;
pub use ui_tree::*;
