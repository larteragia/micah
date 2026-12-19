/**
 * The description of the session in the header: the name the person gave it,
 * else the session's first request, truncated. Clicking it edits the name;
 * Enter saves, Esc gives up. The name is per session and survives restarts.
 */
import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import type { KeyboardEvent } from "react";
import type { Palette } from "./lib/palette";
import { truncate } from "./lib/titles";

const DESC_MAX = 90;

export type SessionDescriptionProps = {
  session: string | null;
  firstPrompt: string | null;
  namedTitle: string | null;
  palette: Palette;
  onSave: (session: string, title: string | null) => void;
};

export function SessionDescription({
  session,
  firstPrompt,
  namedTitle,
  palette,
  onSave,
}: SessionDescriptionProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const shown =
    namedTitle ?? (firstPrompt !== null ? truncate(firstPrompt, DESC_MAX) : "");
  const empty = shown === "";

  useEffect(() => {
    if (editing) inputRef.current?.focus();
  }, [editing]);

  if (session === null) {
    return (
      <span
        data-ai-work-desc=""
        className={cn("min-w-0 flex-1 truncate text-xs", palette.metaSurface)}
      >
        {empty ? "sem sessão" : shown}
      </span>
    );
  }

  if (editing) {
    const commit = () => {
      setEditing(false);
      const text = draft.trim();
      onSave(session, text === "" ? null : text);
    };
    const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
      if (e.key === "Enter") {
        e.preventDefault();
        commit();
      } else if (e.key === "Escape") {
        e.preventDefault();
        setEditing(false);
      }
    };
    return (
      <input
        ref={inputRef}
        data-ai-work-desc-editing="1"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={onKeyDown}
        placeholder={namedTitle ?? "descrição da sessão"}
        className={cn(
          "min-w-0 flex-1 rounded-md border border-border bg-card px-1.5 py-0.5 text-xs text-foreground outline-none focus-visible:ring-2 focus-visible:ring-primary/40",
        )}
      />
    );
  }

  return (
    <button
      type="button"
      data-ai-work-desc={shown}
      title={namedTitle ?? firstPrompt ?? ""}
      onClick={() => {
        setDraft(namedTitle ?? "");
        setEditing(true);
      }}
      className={cn(
        "min-w-0 flex-1 cursor-pointer truncate text-left text-xs outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-primary/40",
        empty ? palette.metaSurface : "font-medium text-foreground",
      )}
    >
      {empty ? "sem descrição" : shown}
    </button>
  );
}
