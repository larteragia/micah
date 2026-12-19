// Bringing each tab's Claude back with nobody at the keyboard.
//
// The backend does the delicate part (which bank, which keys, which screen
// is a dialog): this hook only decides WHEN a leaf is handed over and keeps
// each anchor a single shot.
//   - boot: one status call for every tab (where the backend also learns
//     each bank's launcher from the live Claudes), then a live Claude stuck
//     on a known screen has it answered, then the anchors whose turn was cut
//     resume at once, one at a time, cold tabs included: the work goes on
//     even if nobody ever clicks the tab;
//   - activation: a warm tab with an anchor still owing resumes.
// A session alive with its Claude is never typed into.
//
// When the server of the tabs goes down with the app open, every client ends
// with it: instead of closing the panes (the tabs and their anchors would be
// gone for good), each one is opened again on the new server and its
// conversation resumed.

import {
  claudeResumeCommand,
  clearClaudeResume,
  isClaudeSessionId,
  peekClaudeResume,
} from "@/modules/terminal/lib/claudeResume";
import { indexLeafAbas } from "@/modules/terminal/lib/panes";
import {
  respawnSession,
  submitToLeaf,
  warmLeafSession,
  whenSessionReady,
  writeToSession,
} from "@/modules/terminal/lib/useTerminalSession";
import { invoke } from "@tauri-apps/api/core";
import { useEffect } from "react";
import { abaTargets, leavesOwing, type Owing } from "./abaAutoresumePlan";
import { type AbaStatus, restoreGate } from "./abaGate";
import type { Tab } from "./useTabs";

/** Leaves already handed over in this app run: each anchor is a single shot. */
const inFlight = new Set<number>();
/** Boot resumes go one at a time: each waits for the one before it. */
let bootChain: Promise<void> = Promise.resolve();
/** The exit codes the backend sends when a tab's client ended because the
 * server went down, or because only the client went away. */
const EXIT_SERVER_LOST = 250;
const EXIT_CLIENT_LOST = 251;
/** The aba keys this app run already asked the backend about. */
const sweptKeys = new Set<string>();

function take(leafId: number): boolean {
  if (inFlight.has(leafId)) return false;
  inFlight.add(leafId);
  return true;
}

/** The resume of a tab with no tmux (Windows, WSL, blocks): the plain
 * replay of before, and only for an anchor the backend placed in the bank
 * `claude` uses there. */
async function plainResume(target: Owing): Promise<void> {
  const pending = peekClaudeResume(target.leafId);
  clearClaudeResume(target.leafId);
  if (!pending?.plainDefault) return;
  const command = claudeResumeCommand(pending.sessionId);
  if (command === null) return;
  await whenSessionReady(target.leafId, 8000);
  if (target.blocks) submitToLeaf(target.leafId, command);
  else writeToSession(target.leafId, `${command}\r`);
}

/**
 * Hand one leaf to the backend. A cold tab has no PTY yet: it is opened
 * first (the client creates or attaches the aba session), and the resume
 * waits for its own end so the boot queue stays one at a time. A warm tab
 * is handed over at once: the client may still be creating the session.
 */
async function restore(target: Owing): Promise<void> {
  const pending = peekClaudeResume(target.leafId);
  if (!pending) return;
  if (target.key === null) {
    await plainResume(target);
    return;
  }
  const gate = await restoreGate(target.key);
  if (gate.state !== "free") {
    // The session outlived the app with its Claude: the reattach shows the
    // live context, so no replay. No answer in time: hands off all the same.
    if (gate.state === "live") clearClaudeResume(target.leafId);
    return;
  }
  clearClaudeResume(target.leafId);
  if (target.cold) {
    // Nobody is looking at a cold tab: if its client ends while it is still
    // cold, this is the only place that can open it again.
    const warm = await warmLeafSession(
      target.leafId,
      target.cwd,
      target.blocks,
      (code) =>
        void abaAfterExit(
          target.leafId,
          target.key ?? "",
          pending.sessionId,
          code,
        ),
    );
    if (!warm) return;
  }
  // Not waited for the session to be "ready": that signal is the shell's
  // own, and it never crosses tmux. The shepherd waits for the session and
  // its idle prompt itself.
  await invoke("pty_aba_resume", {
    key: target.key,
    session: pending.sessionId,
    wait: target.cold,
  }).catch(() => null);
}

/**
 * A tab's client ended. When the server went down (250) or only the client
 * went away (251), the tab is opened again on the server the unit brought
 * back and its anchor is resumed, cut turn or not. Any other end is the
 * person closing the shell: `close` does what it always did.
 */
export async function abaAfterExit(
  leafId: number,
  key: string,
  anchor: string | null,
  code: number,
  close: () => void = () => {},
): Promise<void> {
  if (code !== EXIT_SERVER_LOST && code !== EXIT_CLIENT_LOST) {
    close();
    return;
  }
  const session = isClaudeSessionId(anchor) ? anchor : null;
  inFlight.delete(leafId);
  await respawnSession(leafId);
  if (session === null) return;
  await invoke("pty_aba_resume", {
    key,
    session,
    wait: true,
  }).catch(() => null);
}

/**
 * The sweep of the tabs this app run has not asked about yet. Resolves when
 * the backend has answered for them: that answer is where each bank's
 * launcher is learned from the live Claudes, so no resume may be built
 * before it. The cut-turn queue then runs on its own (`abaBootQueue`).
 */
export async function abaBootSweep(tabs: ReadonlyArray<Tab>): Promise<void> {
  const targets = abaTargets(tabs).filter((t) => !sweptKeys.has(t.key));
  const keys = [...new Set(targets.map((t) => t.key))];
  for (const key of keys) sweptKeys.add(key);
  let status: AbaStatus[] | null = null;
  if (keys.length > 0) {
    try {
      status = await invoke<AbaStatus[]>("pty_aba_status", { keys });
    } catch {
      status = null;
    }
  }
  if (status) {
    const answered = new Set<string>();
    for (const target of targets) {
      const answer = status[keys.indexOf(target.key)];
      if (!answer?.session) continue;
      // Alive with its Claude: the reattach shows the live context and
      // there is nothing to replay.
      if (!answer.claude) continue;
      clearClaudeResume(target.leafId);
      // Parked on a known screen (a resume the app was closed in the
      // middle of, a session recovered by hand): have it answered, once
      // per session.
      if (answered.has(target.key)) continue;
      answered.add(target.key);
      await invoke<string>("pty_aba_answer", { key: target.key }).catch(
        () => null,
      );
    }
  }
  for (const target of leavesOwing(tabs, "cold-cut")) {
    if (!take(target.leafId)) continue;
    bootChain = bootChain.then(() => restore(target));
  }
}

/** The boot queue: resolved when every cut-turn resume of the boot has ended. */
export function abaBootQueue(): Promise<void> {
  return bootChain;
}

/** The warm tabs that still owe a resume: each handed over once. */
export function abaResumeWarm(tabs: ReadonlyArray<Tab>): void {
  for (const target of leavesOwing(tabs, "warm")) {
    if (!take(target.leafId)) continue;
    void restore(target);
  }
}

export function useAbaAutoresume(tabs: Tab[]): void {
  // Feeds pty_open for this commit's spawns; idempotent, also called by App.
  indexLeafAbas(tabs);
  useEffect(() => {
    // The tabs of a boot arrive after the first render: the sweep follows
    // every tab this run has not asked about yet, and no resume of a warm
    // tab goes before the launchers are learned.
    void abaBootSweep(tabs).then(() => abaResumeWarm(tabs));
  }, [tabs]);
}

/** Whether a leaf is still waiting for its hand-over in this app run. */
export function resumeInFlight(leafId: number): boolean {
  return inFlight.has(leafId);
}

/** Test seam: the module-level state of one app run. */
export function resetAbaAutoresumeForTests(): void {
  inFlight.clear();
  bootChain = Promise.resolve();
  sweptKeys.clear();
}
