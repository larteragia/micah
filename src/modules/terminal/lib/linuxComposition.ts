/**
 * Dead keys on Linux: who owns the composition commit.
 *
 * Micah's webview commits a dead key with a lone `compositionend`, with no
 * `compositionstart` and no `compositionupdate` before it (measured, see
 * docs/provas/0825-micah-composicao-eventos.log). xterm only advances its
 * composition anchor inside `compositionstart`, so the anchor stays at 0 and
 * the helper textarea is never cleared: every commit sends `value.substring(0)`
 * back to the PTY, and a line typed as `a` `b` `e` with accents arrived as
 * `abaecaeo`.
 *
 * The rule below is deliberately narrow. When the engine DOES send a
 * `compositionstart` (a real IME: pinyin, mozc, hangul, and the same webkit2gtk
 * under MiniBrowser), xterm's anchor is correct and xterm stays the owner:
 * taking over there would replace its careful `textarea` read with
 * `compositionend.data`, which upstream documents as unreliable for the Korean
 * case where a final consonant migrates into the next syllable.
 */

export type LinuxCompositionState = {
  /** The engine opened this composition the way xterm expects. */
  sawNativeStart: boolean;
};

export type LinuxCompositionCommit = {
  /** Text Micah writes to the PTY, or null to write nothing. */
  write: string | null;
  /**
   * Whether to blank the helper textarea. Only ever true when Micah owns the
   * commit: the blanking is what turns xterm's own queued send into the empty
   * string, and doing it when xterm is the owner would swallow the character.
   */
  clearTextarea: boolean;
};

export function createLinuxCompositionState(): LinuxCompositionState {
  return { sawNativeStart: false };
}

/** Slot handed to another leaf, or the terminal lost focus. */
export function resetLinuxComposition(state: LinuxCompositionState): void {
  state.sawNativeStart = false;
}

export function noteNativeCompositionStart(
  state: LinuxCompositionState,
): void {
  state.sawNativeStart = true;
}

export function linuxCompositionCommit(
  state: LinuxCompositionState,
  data: string | null,
): LinuxCompositionCommit {
  const xtermOwnsIt = state.sawNativeStart;
  state.sawNativeStart = false;
  if (xtermOwnsIt) return { write: null, clearTextarea: false };
  return { write: data ? data : null, clearTextarea: true };
}
