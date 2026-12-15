use super::{PET_OVERLAY_WINDOW_LABEL, PET_OVERLAY_WINDOW_ROUTE};
use crate::pet_overlay::placement::{
    resolve_pet_overlay_parking_position, DesktopPetOverlayMonitorRect, DesktopPetOverlayPosition,
    Rect,
};
use tauri::utils::config::Color;
use tauri::{
    AppHandle, LogicalPosition, LogicalSize, Manager, PhysicalPosition, PhysicalSize, Runtime,
    WebviewUrl, WebviewWindow, WebviewWindowBuilder,
};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct DesktopPetOverlayMacMouseSettings {
    pub(crate) accept_first_mouse: bool,
    pub(crate) accepts_mouse_moved_events: bool,
}

pub(crate) fn resolve_pet_overlay_macos_mouse_settings(
    is_macos: bool,
) -> Option<DesktopPetOverlayMacMouseSettings> {
    if !is_macos {
        return None;
    }

    Some(DesktopPetOverlayMacMouseSettings {
        accept_first_mouse: true,
        accepts_mouse_moved_events: true,
    })
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct DesktopPetOverlayWindowSpec {
    pub label: &'static str,
    pub route: &'static str,
    pub title: &'static str,
    pub transparent: bool,
    pub visible: bool,
    pub decorations: bool,
    pub resizable: bool,
    pub skip_taskbar: bool,
    pub always_on_top: bool,
    /// The overlay appears while you work in another app and must not take its focus.
    pub focused: bool,
    pub background_color: Option<Color>,
}

pub(crate) fn build_pet_overlay_window_spec(always_on_top: bool) -> DesktopPetOverlayWindowSpec {
    DesktopPetOverlayWindowSpec {
        label: PET_OVERLAY_WINDOW_LABEL,
        route: PET_OVERLAY_WINDOW_ROUTE,
        title: "Happier Pet Overlay",
        transparent: true,
        visible: false,
        decorations: false,
        resizable: false,
        skip_taskbar: true,
        always_on_top,
        focused: false,
        background_color: Some(Color(0, 0, 0, 0)),
    }
}

/// `None` while the webview still reports `about:blank`: WebView2 on Windows shows that until it starts
/// the initial navigation to the overlay route, and a path set on it (`about:/desktop/...`) would replace
/// that navigation with a blank page.
pub(crate) fn build_pet_overlay_window_navigation_url(
    current_url: &tauri::Url,
) -> Result<Option<tauri::Url>, String> {
    if current_url.cannot_be_a_base() {
        return Ok(None);
    }
    let preserved_query_pairs: Vec<(String, String)> = current_url
        .query_pairs()
        .filter(|(key, _)| key != "desktopPetOverlayWindow")
        .map(|(key, value)| (key.into_owned(), value.into_owned()))
        .collect();
    let mut next = current_url.clone();
    next.set_path("/desktop/pet-overlay");
    next.set_query(None);
    {
        let mut query = next.query_pairs_mut();
        query.append_pair("desktopPetOverlayWindow", "1");
        for (key, value) in preserved_query_pairs {
            query.append_pair(&key, &value);
        }
    }
    Ok(Some(next))
}

pub(crate) fn resolve_pet_overlay_ignore_cursor_events(input_locked: bool) -> bool {
    input_locked
}

pub(crate) fn monitor_to_logical_rect(
    monitor: &tauri::Monitor,
    fallback_scale_factor: f64,
) -> Rect {
    let scale_factor = if monitor.scale_factor().is_finite() && monitor.scale_factor() > 0.000_1 {
        monitor.scale_factor()
    } else {
        fallback_scale_factor.max(0.000_1)
    };
    Rect {
        x: monitor.position().x as f64 / scale_factor,
        y: monitor.position().y as f64 / scale_factor,
        width: monitor.size().width as f64 / scale_factor,
        height: monitor.size().height as f64 / scale_factor,
    }
}

fn resolve_pet_overlay_monitor_id(monitor: &tauri::Monitor) -> String {
    let name = monitor
        .name()
        .map(|value| value.trim())
        .filter(|value| !value.is_empty())
        .unwrap_or("display");
    format!(
        "{}@{},{}:{}x{}:{:.4}",
        name,
        monitor.position().x,
        monitor.position().y,
        monitor.size().width,
        monitor.size().height,
        monitor.scale_factor(),
    )
}

fn monitor_to_overlay_monitor_rect(
    monitor: &tauri::Monitor,
    fallback_scale_factor: f64,
) -> DesktopPetOverlayMonitorRect {
    DesktopPetOverlayMonitorRect {
        id: resolve_pet_overlay_monitor_id(monitor),
        rect: monitor_to_logical_rect(monitor, fallback_scale_factor),
    }
}

pub(crate) fn resolve_pet_overlay_available_monitor_rects<R: Runtime>(
    app: &AppHandle<R>,
    overlay_window: &WebviewWindow<R>,
) -> Vec<DesktopPetOverlayMonitorRect> {
    let overlay_scale_factor = overlay_window.scale_factor().unwrap_or(1.0).max(0.000_1);
    let monitors = overlay_window
        .available_monitors()
        .or_else(|_| app.available_monitors())
        .unwrap_or_default();

    monitors
        .into_iter()
        .map(|monitor| monitor_to_overlay_monitor_rect(&monitor, overlay_scale_factor))
        .collect()
}

pub(crate) fn resolve_pet_overlay_monitor_rect_with_id<R: Runtime>(
    app: &AppHandle<R>,
    overlay_window: &WebviewWindow<R>,
    preferred_monitor_id: Option<&str>,
) -> DesktopPetOverlayMonitorRect {
    let available = resolve_pet_overlay_available_monitor_rects(app, overlay_window);
    if let Some(preferred_monitor_id) = preferred_monitor_id {
        if let Some(monitor) = available
            .iter()
            .find(|monitor| monitor.id == preferred_monitor_id)
        {
            return monitor.clone();
        }
    }

    DesktopPetOverlayMonitorRect {
        id: "current".to_string(),
        rect: resolve_pet_overlay_monitor_rect(app, overlay_window),
    }
}

pub(crate) fn resolve_pet_overlay_monitor_rect<R: Runtime>(
    app: &AppHandle<R>,
    overlay_window: &WebviewWindow<R>,
) -> Rect {
    let overlay_scale_factor = overlay_window.scale_factor().unwrap_or(1.0).max(0.000_1);
    let from_overlay_current = overlay_window
        .current_monitor()
        .ok()
        .flatten()
        .map(|monitor| monitor_to_logical_rect(&monitor, overlay_scale_factor));
    let from_overlay_primary = overlay_window
        .primary_monitor()
        .ok()
        .flatten()
        .map(|monitor| monitor_to_logical_rect(&monitor, overlay_scale_factor));

    let from_main = app.get_webview_window("main").and_then(|main| {
        let main_scale_factor = main
            .scale_factor()
            .unwrap_or(overlay_scale_factor)
            .max(0.000_1);
        main.current_monitor()
            .ok()
            .flatten()
            .map(|monitor| monitor_to_logical_rect(&monitor, main_scale_factor))
    });
    let from_main_primary = app.get_webview_window("main").and_then(|main| {
        let main_scale_factor = main
            .scale_factor()
            .unwrap_or(overlay_scale_factor)
            .max(0.000_1);
        main.primary_monitor()
            .ok()
            .flatten()
            .map(|monitor| monitor_to_logical_rect(&monitor, main_scale_factor))
    });

    from_overlay_current
        .or(from_main)
        .or(from_overlay_primary)
        .or(from_main_primary)
        .unwrap_or(Rect {
            x: 0.0,
            y: 0.0,
            width: 0.0,
            height: 0.0,
        })
}

/// The logical usable area (without Dock, menu bar or taskbar) of the monitor with this id.
pub(crate) fn resolve_pet_overlay_usable_area_for_monitor<R: Runtime>(
    app: &AppHandle<R>,
    overlay_window: &WebviewWindow<R>,
    monitor_id: &str,
) -> Option<Rect> {
    let overlay_scale_factor = overlay_window.scale_factor().unwrap_or(1.0).max(0.000_1);
    let monitors = overlay_window
        .available_monitors()
        .or_else(|_| app.available_monitors())
        .unwrap_or_default();
    let main_window = app.get_webview_window("main");
    // Same order as `resolve_pet_overlay_monitor_rect`, which supplies the "current" placeholder id.
    let monitor = monitors
        .into_iter()
        .find(|monitor| resolve_pet_overlay_monitor_id(monitor) == monitor_id)
        .or_else(|| overlay_window.current_monitor().ok().flatten())
        .or_else(|| {
            main_window
                .as_ref()
                .and_then(|main| main.current_monitor().ok().flatten())
        })
        .or_else(|| overlay_window.primary_monitor().ok().flatten())?;
    let scale_factor = if monitor.scale_factor().is_finite() && monitor.scale_factor() > 0.000_1 {
        monitor.scale_factor()
    } else {
        overlay_scale_factor
    };
    let area = monitor.work_area();
    Some(Rect {
        x: area.position.x as f64 / scale_factor,
        y: area.position.y as f64 / scale_factor,
        width: area.size.width as f64 / scale_factor,
        height: area.size.height as f64 / scale_factor,
    })
}

pub(crate) fn ensure_pet_overlay_window<R: Runtime>(
    app: &AppHandle<R>,
    always_on_top: bool,
) -> Result<WebviewWindow<R>, String> {
    if let Some(window) = app.get_webview_window(PET_OVERLAY_WINDOW_LABEL) {
        let _ = window.set_always_on_top(always_on_top);
        let _ = window.set_visible_on_all_workspaces(true);
        apply_pet_overlay_macos_mouse_settings(&window)?;
        navigate_pet_overlay_window_to_route(&window)?;
        return Ok(window);
    }

    let spec = build_pet_overlay_window_spec(always_on_top);
    let builder = WebviewWindowBuilder::new(app, spec.label, WebviewUrl::App(spec.route.into()))
        .title(spec.title)
        .decorations(spec.decorations)
        .resizable(spec.resizable)
        .always_on_top(spec.always_on_top)
        .focused(spec.focused)
        .visible_on_all_workspaces(true)
        .transparent(spec.transparent)
        .visible(spec.visible)
        .skip_taskbar(spec.skip_taskbar);

    #[cfg(target_os = "macos")]
    let builder = if let Some(settings) = resolve_pet_overlay_macos_mouse_settings(true) {
        builder.accept_first_mouse(settings.accept_first_mouse)
    } else {
        builder
    };

    let window = builder.build().map_err(|error| error.to_string())?;
    return_focus_to_main_window_on_app_switch(app, &window);

    window
        .set_background_color(spec.background_color)
        .map_err(|error| error.to_string())?;
    apply_pet_overlay_macos_mouse_settings(&window)?;
    navigate_pet_overlay_window_to_route(&window)?;
    Ok(window)
}

/// The overlay gets focus from a click (the chat box needs it) or because the app was switched to and it
/// was the last focused window. In the second case Happier should come forward, which hides the voice bar.
/// A click always has the pointer on the overlay; the mouse button state can already be released by the
/// time the focus event arrives, so it cannot tell the two apart.
pub(crate) fn should_return_focus_to_main_window(
    cursor: Option<PhysicalPosition<f64>>,
    overlay: (PhysicalPosition<i32>, PhysicalSize<u32>),
    main_visible: bool,
    main_minimized: bool,
) -> bool {
    let Some(cursor) = cursor else {
        return false;
    };
    let (position, size) = overlay;
    let pointer_on_overlay = cursor.x >= f64::from(position.x)
        && cursor.x <= f64::from(position.x) + f64::from(size.width)
        && cursor.y >= f64::from(position.y)
        && cursor.y <= f64::from(position.y) + f64::from(size.height);
    !pointer_on_overlay && main_visible && !main_minimized
}

fn return_focus_to_main_window_on_app_switch<R: Runtime>(
    app: &AppHandle<R>,
    window: &WebviewWindow<R>,
) {
    let app = app.clone();
    let overlay = window.clone();
    window.on_window_event(move |event| {
        if !matches!(event, tauri::WindowEvent::Focused(true)) {
            return;
        }
        let Some(main) = app.get_webview_window(super::MAIN_WINDOW_LABEL) else {
            return;
        };
        let (Ok(position), Ok(size)) = (overlay.outer_position(), overlay.outer_size()) else {
            return;
        };
        if should_return_focus_to_main_window(
            app.cursor_position().ok(),
            (position, size),
            main.is_visible().unwrap_or(false),
            main.is_minimized().unwrap_or(false),
        ) {
            let _ = main.set_focus();
        }
    });
}

#[cfg(target_os = "macos")]
fn apply_pet_overlay_macos_mouse_settings<R: Runtime>(
    window: &WebviewWindow<R>,
) -> Result<(), String> {
    let Some(settings) = resolve_pet_overlay_macos_mouse_settings(true) else {
        return Ok(());
    };
    let ns_window_ptr = window.ns_window().map_err(|error| error.to_string())?;
    let ns_window: &objc2_app_kit::NSWindow = unsafe { &*ns_window_ptr.cast() };
    ns_window.setAcceptsMouseMovedEvents(settings.accepts_mouse_moved_events);
    Ok(())
}

#[cfg(not(target_os = "macos"))]
fn apply_pet_overlay_macos_mouse_settings<R: Runtime>(
    _window: &WebviewWindow<R>,
) -> Result<(), String> {
    Ok(())
}

pub(crate) fn park_pet_overlay_window_offscreen<R: Runtime>(
    app: &AppHandle<R>,
    window: &WebviewWindow<R>,
) -> Result<(), String> {
    let parking =
        resolve_pet_overlay_parking_position(resolve_pet_overlay_monitor_rect(app, window));
    set_pet_overlay_window_frame(
        window,
        DesktopPetOverlayPosition {
            x: parking.x,
            y: parking.y,
        },
        1.0,
        1.0,
    )?;
    show_pet_overlay_window_if_hidden(window)
}

pub(crate) fn show_pet_overlay_window_if_hidden<R: Runtime>(
    window: &WebviewWindow<R>,
) -> Result<(), String> {
    let is_visible = window.is_visible().map_err(|error| error.to_string())?;
    if should_show_pet_overlay_window(is_visible) {
        show_pet_overlay_window_without_focus(window)?;
    }
    Ok(())
}

/// `show()` makes the window key, which pulls Happier in front of the app you just switched to.
#[cfg(target_os = "macos")]
fn show_pet_overlay_window_without_focus<R: Runtime>(
    window: &WebviewWindow<R>,
) -> Result<(), String> {
    let ns_window_ptr = window.ns_window().map_err(|error| error.to_string())?;
    let ns_window = MainThreadSafeNsWindow(ns_window_ptr);
    window
        .run_on_main_thread(move || {
            let holder = ns_window;
            let ns_window: &objc2_app_kit::NSWindow = unsafe { &*holder.0.cast() };
            ns_window.orderFrontRegardless();
        })
        .map_err(|error| error.to_string())
}

#[cfg(target_os = "macos")]
struct MainThreadSafeNsWindow(*mut std::ffi::c_void);

// The pointer is only dereferenced inside `run_on_main_thread`, where AppKit requires it.
#[cfg(target_os = "macos")]
unsafe impl Send for MainThreadSafeNsWindow {}

#[cfg(not(target_os = "macos"))]
fn show_pet_overlay_window_without_focus<R: Runtime>(
    window: &WebviewWindow<R>,
) -> Result<(), String> {
    window.show().map_err(|error| error.to_string())
}

fn should_show_pet_overlay_window(is_visible: bool) -> bool {
    !is_visible
}

pub(crate) fn set_pet_overlay_window_frame<R: Runtime>(
    window: &WebviewWindow<R>,
    position: DesktopPetOverlayPosition,
    width: f64,
    height: f64,
) -> Result<(), String> {
    window
        .set_size(LogicalSize::new(width.max(1.0), height.max(1.0)))
        .map_err(|error| error.to_string())?;
    window
        .set_position(LogicalPosition::new(position.x, position.y))
        .map_err(|error| error.to_string())
}

pub(crate) fn navigate_pet_overlay_window_to_route<R: Runtime>(
    window: &WebviewWindow<R>,
) -> Result<(), String> {
    let current_url = window.url().map_err(|error| error.to_string())?;
    let Some(target_url) = build_pet_overlay_window_navigation_url(&current_url)? else {
        return Ok(());
    };
    if current_url.as_str() == target_url.as_str() {
        return Ok(());
    }

    window
        .navigate(target_url)
        .map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, path::PathBuf};

    #[test]
    fn pet_overlay_window_spec_is_hidden_transparent_and_taskbarless() {
        let spec = build_pet_overlay_window_spec(true);

        assert_eq!(spec.label, "pet_overlay");
        assert_eq!(spec.route, "/desktop/pet-overlay?desktopPetOverlayWindow=1",);
        assert!(spec.transparent);
        assert!(!spec.visible);
        assert!(!spec.decorations);
        assert!(!spec.resizable);
        assert!(spec.skip_taskbar);
        assert!(spec.always_on_top);
        assert!(!spec.focused);
        assert_eq!(spec.background_color, Some(Color(0, 0, 0, 0)));
    }

    #[test]
    fn switching_to_happier_focuses_the_main_window_instead_of_the_overlay() {
        let overlay = (
            PhysicalPosition::new(2264, 1252),
            PhysicalSize::new(760, 112),
        );
        let away = PhysicalPosition::new(400.0, 300.0);
        let on_bar = PhysicalPosition::new(2900.0, 1300.0);
        // Cmd+Tab restores focus to the last focused window, which can be the overlay.
        assert!(should_return_focus_to_main_window(
            Some(away),
            overlay,
            true,
            false
        ));
        // Clicking the overlay focuses it on purpose, for the chat box and its buttons.
        assert!(!should_return_focus_to_main_window(
            Some(on_bar),
            overlay,
            true,
            false
        ));
        // Without a pointer reading, keep the overlay usable.
        assert!(!should_return_focus_to_main_window(
            None, overlay, true, false
        ));
        // Without a main window to show, the overlay keeps focus.
        assert!(!should_return_focus_to_main_window(
            Some(away),
            overlay,
            false,
            false
        ));
        assert!(!should_return_focus_to_main_window(
            Some(away),
            overlay,
            true,
            true
        ));
    }

    #[test]
    fn showing_the_overlay_does_not_take_focus_from_the_active_app() {
        let source_path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("src")
            .join("pet_overlay")
            .join("window_lifecycle.rs");
        let source = fs::read_to_string(&source_path).expect("lifecycle source");
        let production_source = source
            .split("#[cfg(test)]")
            .next()
            .expect("production code");

        assert!(production_source.contains(".focused(spec.focused)"));
        assert!(production_source.contains("orderFrontRegardless()"));
    }

    #[test]
    fn pet_overlay_window_joins_all_macos_spaces_when_visible() {
        let source_path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("src")
            .join("pet_overlay")
            .join("window_lifecycle.rs");
        let source = fs::read_to_string(&source_path).unwrap_or_else(|error| {
            panic!(
                "failed to read monitor lifecycle source {}: {error}",
                source_path.display()
            )
        });

        let production_source = source
            .split("#[cfg(test)]")
            .next()
            .expect("source should contain production code before tests");

        assert!(
            production_source.contains(".visible_on_all_workspaces(true)"),
            "new pet overlay windows should join all macOS Spaces",
        );
        assert!(
            production_source.contains("set_visible_on_all_workspaces(true)"),
            "reused pet overlay windows should re-assert all-Spaces visibility",
        );
    }

    #[test]
    fn pet_overlay_navigation_url_preserves_existing_query_and_targets_overlay_route() {
        let current_url =
            tauri::Url::parse("http://localhost:8081/sessions?serverId=srv-1").expect("valid URL");

        let target_url = build_pet_overlay_window_navigation_url(&current_url)
            .expect("navigation URL should build")
            .expect("an app URL is navigated to the overlay route");

        assert_eq!(target_url.path(), "/desktop/pet-overlay");
        assert_eq!(
            target_url.query(),
            Some("desktopPetOverlayWindow=1&serverId=srv-1"),
        );
    }

    #[test]
    fn pet_overlay_navigation_leaves_the_pending_initial_blank_page_alone() {
        let current_url = tauri::Url::parse("about:blank").expect("valid URL");

        assert_eq!(build_pet_overlay_window_navigation_url(&current_url), Ok(None));
    }

    #[test]
    fn input_locked_overlay_ignores_cursor_events_for_click_through() {
        assert!(resolve_pet_overlay_ignore_cursor_events(true));
        assert!(!resolve_pet_overlay_ignore_cursor_events(false));
    }

    #[test]
    fn visible_pet_overlay_does_not_need_a_second_show_call() {
        assert!(should_show_pet_overlay_window(false));
        assert!(!should_show_pet_overlay_window(true));
    }

    #[test]
    fn macos_pet_overlay_accepts_first_mouse_and_mouse_moved_events() {
        assert_eq!(
            resolve_pet_overlay_macos_mouse_settings(true),
            Some(DesktopPetOverlayMacMouseSettings {
                accept_first_mouse: true,
                accepts_mouse_moved_events: true,
            }),
        );
        assert_eq!(resolve_pet_overlay_macos_mouse_settings(false), None);
    }

    #[test]
    fn monitor_resolution_prefers_current_monitor_before_primary_monitor_fallback() {
        let source_path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("src")
            .join("pet_overlay")
            .join("window_lifecycle.rs");
        let source = fs::read_to_string(&source_path).unwrap_or_else(|error| {
            panic!(
                "failed to read monitor lifecycle source {}: {error}",
                source_path.display()
            )
        });

        let overlay_current = source
            .find("overlay_window\n        .current_monitor()")
            .expect("overlay current monitor lookup should exist");
        let main_current = source
            .find("main.current_monitor()")
            .expect("main current monitor lookup should exist");
        let overlay_primary = source
            .find("overlay_window.primary_monitor()")
            .expect("overlay primary monitor fallback should exist");
        let main_primary = source
            .find("main.primary_monitor()")
            .expect("main primary monitor fallback should exist");

        assert!(
            overlay_current < overlay_primary,
            "overlay current monitor should be consulted before overlay primary monitor fallback",
        );
        assert!(
            main_current < main_primary,
            "main current monitor should be consulted before main primary monitor fallback",
        );
        assert!(
            overlay_current < main_primary,
            "overlay current monitor should be part of the first resolution tier before primary fallback",
        );
    }
}
