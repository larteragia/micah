export type BridgeMatch = {
  /** Canonical side name as configured. */
  side: string;
  /** The message after the address; empty string when the caller must warn
   * (an address with nothing to send is not a bridge call). */
  message: string;
};

const SIDE_RE = /^@([A-Za-z0-9_-]+)(?:[ \t]+([\s\S]*))?$/;

/** Matches a leading `@<name>` address whose name is configured, with the
 * rest of the text as the message. Returns null for anything that is not an
 * address or names an unknown side: those lines belong to the shell. */
export function parseBridgeInput(
  text: string,
  names: readonly string[],
): BridgeMatch | null {
  const canonical = new Map(names.map((n) => [n.toLowerCase(), n]));
  if (canonical.size === 0) return null;
  const m = SIDE_RE.exec(text.trim());
  if (!m) return null;
  const side = canonical.get(m[1].toLowerCase());
  if (side === undefined) return null;
  return { side, message: (m[2] ?? "").trim() };
}

export type RemoteCwd = {
  /** Path to `cd` into on the far side, or null to run in the remote home. */
  path: string | null;
};

/** Maps this machine's cwd to the far side's path through the side's cwdMap
 * (first "from" prefix wins). No rule matched, or the result would be empty:
 * the call runs in the remote home. */
export function mapRemoteCwd(
  cwd: string | null,
  rules: readonly { from: string; to: string }[],
): RemoteCwd {
  if (cwd === null || cwd === "") return { path: null };
  for (const rule of rules) {
    if (rule.from === "" || rule.to === "") continue;
    if (cwd === rule.from || cwd.startsWith(rule.from)) {
      const rest = cwd.slice(rule.from.length);
      const path = `${rule.to.replace(/[\\/]+$/, "")}${rest}`;
      if (path.trim() !== "") return { path };
    }
  }
  return { path: null };
}

/** Characters that would break out of the single-quoted remote `cd` argument
 * (bash or PowerShell 5.1). A cwd containing any of them is not quoted into
 * the command; the call falls back to the remote home. */
const CWD_UNSAFE_RE = /['"`$;&|<>()!{}[\]\r\n\\*?]/;

export function isSafeRemoteCwd(path: string): boolean {
  return path !== "" && !CWD_UNSAFE_RE.test(path);
}

/** True when the text is a bridge address for one of the configured sides.
 * The gate for the secondary entry doors (history insert, run-again): a
 * bridge line replayed through those must not reach the shell either. */
export function isBridgeAddress(
  text: string,
  names: readonly string[],
): boolean {
  return parseBridgeInput(text, names) !== null;
}
