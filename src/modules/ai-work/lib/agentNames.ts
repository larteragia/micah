/**
 * The name each agent wears. The app gives it once, when the agent is first
 * seen, and keeps it on disk (Rust `agent_names.rs`): it does not change when
 * another agent ends, nor when the app reopens, and no two at work share one.
 */
import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState, useSyncExternalStore } from "react";
import type { Stage } from "./fold";

export type Birth = { id: string; alias?: string; at: number };
type Names = ReadonlyMap<string, string>;

/**
 * Names already given, by the id of the card, for every tab of the window. A
 * new map at each claim: the React compiler keeps what a render read off a
 * map that changes in place, and the claim would be made forever.
 */
let given: Names = new Map();
const readers = new Set<() => void>();
const read = () => given;
const subscribe = (reader: () => void) => {
  readers.add(reader);
  return () => {
    readers.delete(reader);
  };
};
/** A claim that failed (a locked file, a full disk) is made again. */
const RETRY_MS = 5000;

/** Adds the names of a claim to the ones this window knows. */
export function learnNames(names: Record<string, string>): void {
  given = new Map([...given, ...Object.entries(names)]);
  for (const reader of readers) reader();
}

/** The agents of a list that still have no name, the oldest first. */
export function unnamedOf(
  stages: readonly Stage[],
  names: Names,
  nowMs: number,
): Birth[] {
  return stages
    .filter((stage) => !names.has(stage.agent))
    .map((stage) => {
      const pid = stage.worker?.pid;
      const at = Date.parse(stage.worker?.since ?? stage.items[0]?.ts ?? "");
      return {
        id: stage.agent,
        ...(pid === undefined ? {} : { alias: `exec-pid-${pid}` }),
        at: Number.isFinite(at) && at > 0 ? at : nowMs,
      };
    })
    .sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1));
}

export function useAgentNames(
  session: string | null,
  stages: readonly Stage[],
): Names {
  const names = useSyncExternalStore(subscribe, read, read);
  const [tries, setTries] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `tries` is the retry
  useEffect(() => {
    const births = unnamedOf(stages, names, Date.now());
    if (births.length === 0 || session === null) return;
    let gone = false;
    let timer: number | undefined;
    const later = () => {
      if (!gone)
        timer = window.setTimeout(() => setTries((n) => n + 1), RETRY_MS);
    };
    invoke<Record<string, string>>("agent_names_claim", { session, births })
      .then((answer) => {
        // Nothing of what was asked: no news to the store, or it would ask
        // again at once.
        if (births.some((b) => typeof answer?.[b.id] === "string"))
          learnNames(answer);
        else later();
      })
      .catch(later);
    return () => {
      gone = true;
      window.clearTimeout(timer);
    };
  }, [session, stages, names, tries]);
  return names;
}
