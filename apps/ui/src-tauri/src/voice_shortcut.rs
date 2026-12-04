//! System-wide voice shortcut. The desktop owns the OS registration and forwards key-down/key-up to
//! the main window, whose voice runtime decides what the press means.

use std::sync::Mutex;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, Runtime, State, Window};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutEvent, ShortcutState};

pub(crate) const VOICE_SHORTCUT_EVENT: &str = "desktop_voice_shortcut";
const MAIN_WINDOW_LABEL: &str = "main";

/// Option+Space on macOS. Windows reserves Alt+Space for the window menu (and PowerToys Run uses
/// it), and Ctrl+Space is editor autocomplete and IME switching, so other platforms add Ctrl.
#[cfg(target_os = "macos")]
pub(crate) const DEFAULT_VOICE_SHORTCUT: &str = "Alt+Space";
#[cfg(not(target_os = "macos"))]
pub(crate) const DEFAULT_VOICE_SHORTCUT: &str = "Ctrl+Alt+Space";

#[derive(Default)]
pub(crate) struct VoiceShortcutState(Mutex<Option<Shortcut>>);

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct VoiceShortcutRegistration {
    pub enabled: bool,
    pub accelerator: Option<String>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub(crate) struct VoiceShortcutEventPayload {
    pub state: &'static str,
}

pub(crate) fn voice_shortcut_event_payload(state: ShortcutState) -> VoiceShortcutEventPayload {
    VoiceShortcutEventPayload {
        state: match state {
            ShortcutState::Pressed => "pressed",
            ShortcutState::Released => "released",
        },
    }
}

pub(crate) fn handle_voice_shortcut<R: Runtime>(app: &AppHandle<R>, shortcut: &Shortcut, event: ShortcutEvent) {
    let registered = app
        .try_state::<VoiceShortcutState>()
        .and_then(|state| state.0.lock().ok().and_then(|current| *current));
    if registered.as_ref() != Some(shortcut) {
        return;
    }
    let _ = app.emit_to(MAIN_WINDOW_LABEL, VOICE_SHORTCUT_EVENT, voice_shortcut_event_payload(event.state));
}

#[tauri::command]
pub(crate) fn desktop_set_voice_shortcut_enabled<R: Runtime>(
    app: AppHandle<R>,
    window: Window<R>,
    state: State<'_, VoiceShortcutState>,
    enabled: bool,
) -> Result<VoiceShortcutRegistration, String> {
    if window.label() != MAIN_WINDOW_LABEL {
        return Err("voice_shortcut_main_window_only".to_string());
    }
    let mut current = state.0.lock().map_err(|_| "voice_shortcut_state_poisoned".to_string())?;
    if let Some(previous) = current.take() {
        let _ = app.global_shortcut().unregister(previous);
    }
    if !enabled {
        return Ok(VoiceShortcutRegistration { enabled: false, accelerator: None, error: None });
    }
    let shortcut: Shortcut = DEFAULT_VOICE_SHORTCUT
        .parse()
        .map_err(|error| format!("voice_shortcut_invalid: {error}"))?;
    match app.global_shortcut().register(shortcut) {
        Ok(()) => {
            *current = Some(shortcut);
            Ok(VoiceShortcutRegistration {
                enabled: true,
                accelerator: Some(DEFAULT_VOICE_SHORTCUT.to_string()),
                error: None,
            })
        }
        // Another app already owns the combination; report it instead of failing voice.
        Err(error) => Ok(VoiceShortcutRegistration {
            enabled: false,
            accelerator: Some(DEFAULT_VOICE_SHORTCUT.to_string()),
            error: Some(error.to_string()),
        }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_shortcut_parses_on_this_platform() {
        assert!(DEFAULT_VOICE_SHORTCUT.parse::<Shortcut>().is_ok());
    }

    #[test]
    fn key_states_map_to_main_window_payloads() {
        assert_eq!(voice_shortcut_event_payload(ShortcutState::Pressed).state, "pressed");
        assert_eq!(voice_shortcut_event_payload(ShortcutState::Released).state, "released");
    }
}
