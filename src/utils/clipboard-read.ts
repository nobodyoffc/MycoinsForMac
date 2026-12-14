import {invoke} from '@tauri-apps/api/core';

/**
 * The clipboard's text, '' if none. Read by the app (Rust), not the web view:
 * `navigator.clipboard.readText` makes macOS show a "Paste" button to click
 * first. The web view's read is only the fallback.
 */
export async function readClipboardText(): Promise<string> {
  try {
    return (await invoke<string | null>('read_clipboard_text')) ?? '';
  } catch {
    try {
      return await navigator.clipboard.readText();
    } catch {
      return '';
    }
  }
}
