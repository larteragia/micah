import { getVersion } from "@tauri-apps/api/app";

let cached: Promise<string> | null = null;

/**
 * One read of the app version per webview session. Empty string when the
 * tauri API is absent (plain-browser dev, tests): the AI at Work chip just
 * shows the mark without a version.
 */
export function loadAppVersion(): Promise<string> {
  cached ??= getVersion()
    .then((v) => v.trim())
    .catch(() => "");
  return cached;
}
