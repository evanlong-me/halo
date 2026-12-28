//! Pure-Rust floating macOS QuickLook preview panel & Finder reveal.
//! Replaces `halo_quicklook_preview` and `halo_reveal_in_finder` in `bridge_clipboard_ql.m`.

use super::dispatch_main_async;
use super::pasteboard::expand_tilde_path;
use objc2::rc::Retained;
use objc2::runtime::ProtocolObject;
use objc2::{define_class, msg_send, DefinedClass, MainThreadOnly};
use objc2_app_kit::{
    NSApplication, NSAutoresizingMaskOptions, NSBackingStoreType, NSEvent, NSFloatingWindowLevel,
    NSPanel, NSWindowCollectionBehavior, NSWindowSharingType, NSWindowStyleMask, NSWorkspace,
};
use objc2_foundation::{MainThreadMarker, NSArray, NSPoint, NSRect, NSSize, NSString, NSURL};
use objc2_quick_look_ui::{QLPreviewItem, QLPreviewView, QLPreviewViewStyle};
use std::cell::RefCell;

struct QuickLookIvars {
    ql_view: Retained<QLPreviewView>,
}

define_class!(
    #[unsafe(super(NSPanel))]
    #[thread_kind = MainThreadOnly]
    #[ivars = QuickLookIvars]
    struct HaloQuickLookPanel;

    impl HaloQuickLookPanel {
        #[unsafe(method(keyDown:))]
        fn key_down(&self, event: &NSEvent) {
            let code = event.keyCode();
            // Escape (53) or Space (49) closes the preview panel cleanly
            if code == 53 || code == 49 {
                self.orderOut(None);
                return;
            }
            let _: () = unsafe { msg_send![super(self), keyDown: event] };
        }

        #[unsafe(method(canBecomeKeyWindow))]
        fn can_become_key_window(&self) -> bool {
            true
        }
    }
);

thread_local! {
    static QUICKLOOK_PANEL: RefCell<Option<Retained<HaloQuickLookPanel>>> = const { RefCell::new(None) };
}

fn ensure_quicklook_panel(mtm: MainThreadMarker) -> Retained<HaloQuickLookPanel> {
    QUICKLOOK_PANEL.with(|cell| {
        if let Some(existing) = cell.borrow().as_ref() {
            return existing.clone();
        }
        let frame = NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(860.0, 640.0));
        let style = NSWindowStyleMask::Titled
            | NSWindowStyleMask::Closable
            | NSWindowStyleMask::Resizable
            | NSWindowStyleMask::UtilityWindow;
        let content_bounds = frame;
        let ql_view = unsafe {
            let alloc = QLPreviewView::alloc(mtm);
            QLPreviewView::initWithFrame_style(alloc, content_bounds, QLPreviewViewStyle::Normal)
                .expect("QLPreviewView init")
        };
        ql_view.setAutoresizingMask(
            NSAutoresizingMaskOptions::ViewWidthSizable
                | NSAutoresizingMaskOptions::ViewHeightSizable,
        );
        unsafe { ql_view.setAutostarts(true) };

        let panel_alloc = HaloQuickLookPanel::alloc(mtm).set_ivars(QuickLookIvars {
            ql_view: ql_view.clone(),
        });
        let panel: Retained<HaloQuickLookPanel> = unsafe {
            msg_send![
                super(panel_alloc),
                initWithContentRect: frame,
                styleMask: style,
                backing: NSBackingStoreType::Buffered,
                defer: false
            ]
        };
        unsafe { panel.setReleasedWhenClosed(false) };
        panel.setSharingType(NSWindowSharingType::ReadOnly);
        panel.setFloatingPanel(true);
        panel.setLevel(NSFloatingWindowLevel);
        panel.setCollectionBehavior(
            NSWindowCollectionBehavior::CanJoinAllSpaces
                | NSWindowCollectionBehavior::FullScreenAuxiliary,
        );
        if let Some(cv) = panel.contentView() {
            ql_view.setFrame(cv.bounds());
            cv.addSubview(&ql_view);
        }
        *cell.borrow_mut() = Some(panel.clone());
        panel
    })
}

pub(crate) fn quicklook_preview(path: &str) -> Result<(), String> {
    let expanded = expand_tilde_path(path);
    if !expanded.exists() {
        return Err(format!("Quick Look could not open: {path}"));
    }
    let path_str = expanded.to_string_lossy().into_owned();
    dispatch_main_async(move || {
        let Some(mtm) = MainThreadMarker::new() else {
            return;
        };
        let panel = ensure_quicklook_panel(mtm);
        let url = NSURL::fileURLWithPath(&NSString::from_str(&path_str));
        let title = url
            .lastPathComponent()
            .unwrap_or_else(|| NSString::from_str("Quick Look"));
        panel.setTitle(&title);
        let item: &ProtocolObject<dyn QLPreviewItem> = ProtocolObject::from_ref(&*url);
        unsafe { panel.ivars().ql_view.setPreviewItem(Some(item)) };
        if !panel.isVisible() {
            panel.center();
        }
        panel.makeKeyAndOrderFront(None);
        let app = NSApplication::sharedApplication(mtm);
        #[allow(deprecated)]
        app.activateIgnoringOtherApps(true);
    });
    Ok(())
}

pub(crate) fn reveal_in_finder(path: &str) -> Result<(), String> {
    let expanded = expand_tilde_path(path);
    if !expanded.exists() {
        return Err(format!("Cannot reveal in Finder: {path}"));
    }
    let path_str = expanded.to_string_lossy().into_owned();
    dispatch_main_async(move || {
        let url = NSURL::fileURLWithPath(&NSString::from_str(&path_str));
        let urls = NSArray::from_slice(&[&*url]);
        NSWorkspace::sharedWorkspace().activateFileViewerSelectingURLs(&urls);
    });
    Ok(())
}
