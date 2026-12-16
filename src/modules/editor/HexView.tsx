import { currentWorkspaceEnv } from "@/modules/workspace";
import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useState } from "react";

type ByteWindow = { base64: string; offset: number; total: number };

/** 8 KB is 512 rows: one page renders instantly and still shows real structure
 *  (a PNG's chunks, an exe's DOS stub) without a virtualiser. */
const PAGE = 8 * 1024;
const COLS = 16;

function fromBase64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

const HEX = Array.from({ length: 256 }, (_, i) =>
  i.toString(16).padStart(2, "0"),
);

/** Printable ASCII only. Everything else is a dot — the classic gutter, and the
 *  only rendering that keeps the columns aligned. */
function ascii(b: number): string {
  return b >= 0x20 && b <= 0x7e ? String.fromCharCode(b) : ".";
}

function offsetLabel(n: number): string {
  return n.toString(16).padStart(8, "0");
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

type Props = { path: string };

/**
 * The floor under "this file has no preview": every byte of every file is
 * readable, one page at a time. A 300 MB image does not become an error
 * screen — it becomes a page count.
 */
export function HexView({ path }: Props) {
  const [page, setPage] = useState(0);
  const [win, setWin] = useState<ByteWindow | null>(null);
  const [error, setError] = useState<string | null>(null);

  // A new file starts at its first page, not at the last file's scroll depth.
  useEffect(() => {
    setPage(0);
  }, [path]);

  const load = useCallback(
    (p: number) => {
      let cancelled = false;
      invoke<ByteWindow>("fs_read_bytes", {
        path,
        offset: p * PAGE,
        len: PAGE,
        workspace: currentWorkspaceEnv(),
      })
        .then((w) => {
          if (cancelled) return;
          setWin(w);
          setError(null);
        })
        .catch((e) => {
          if (!cancelled) setError(String(e));
        });
      return () => {
        cancelled = true;
      };
    },
    [path],
  );

  useEffect(() => load(page), [load, page]);

  if (error) {
    return (
      <div className="flex h-full items-center justify-center px-6 text-center text-xs text-muted-foreground">
        {error}
      </div>
    );
  }
  if (!win) {
    return (
      <div className="flex h-full items-center justify-center text-xs text-muted-foreground">
        Reading bytes…
      </div>
    );
  }

  const bytes = fromBase64(win.base64);
  const rows: number[] = [];
  for (let i = 0; i < bytes.length; i += COLS) rows.push(i);
  const pages = Math.max(1, Math.ceil(win.total / PAGE));

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center gap-2 border-b border-border px-3 py-1 text-[11px] text-muted-foreground">
        <span>{formatBytes(win.total)}</span>
        <span className="opacity-50">·</span>
        <span className="font-mono">0x{offsetLabel(win.offset)}</span>
        {pages > 1 && (
          <>
            <span className="ml-auto">
              page {page + 1} / {pages}
            </span>
            <button
              type="button"
              disabled={page === 0}
              onClick={() => setPage((p) => Math.max(0, p - 1))}
              className="rounded border border-border px-1.5 py-0.5 hover:bg-accent disabled:opacity-40"
            >
              ←
            </button>
            <button
              type="button"
              disabled={page >= pages - 1}
              onClick={() => setPage((p) => Math.min(pages - 1, p + 1))}
              className="rounded border border-border px-1.5 py-0.5 hover:bg-accent disabled:opacity-40"
            >
              →
            </button>
          </>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-auto px-3 py-2 font-mono text-[11px] leading-[1.45]">
        {rows.map((start) => {
          const row = bytes.subarray(start, start + COLS);
          return (
            <div key={start} className="flex gap-4 whitespace-pre">
              <span className="text-muted-foreground/60">
                {offsetLabel(win.offset + start)}
              </span>
              <span className="text-foreground">
                {Array.from({ length: COLS }, (_, i) =>
                  i < row.length ? HEX[row[i]] : "  ",
                ).join(" ")}
              </span>
              <span className="text-muted-foreground">
                {Array.from(row, ascii).join("")}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
