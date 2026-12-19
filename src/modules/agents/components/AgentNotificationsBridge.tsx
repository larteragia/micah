import type { Tab } from "@/modules/tabs";
import { hasLeaf, leafIdForPty } from "@/modules/terminal";
import {
  clearClaudeResume,
  isClaudeSessionId,
} from "@/modules/terminal/lib/claudeResume";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useRef } from "react";
import { displayAgent } from "../lib/format";
import { maybeTriggerManagedReview } from "../lib/review";
import { routeAgentNotification } from "../lib/route";
import type { AgentSession, AgentSignal } from "../lib/types";
import { useWindowFocus } from "../lib/useWindowFocus";
import { useAgentStore } from "../store/agentStore";
import { useManagedAgentsStore } from "../store/managedAgentsStore";

type Activate = (tabId: number, leafId: number) => void;
type Ctx = {
  tabs: Tab[];
  activeId: number;
  focused: boolean;
  onActivate: Activate;
  setLeafResume: (leafId: number, sessionId: string | null) => void;
  /** Binds a terminal tab to a session (AI at Work amarra). */
  bindSessao: (tabId: number, session: string) => void;
};

function tabInfo(
  tabs: Tab[],
  leafId: number,
): { tabId: number; title: string } | null {
  for (const t of tabs) {
    if (t.kind === "terminal" && hasLeaf(t.paneTree, leafId)) {
      return { tabId: t.id, title: t.title };
    }
  }
  return null;
}

function route(
  session: AgentSession,
  kind: "attention" | "finished",
  ctx: Ctx,
): void {
  const info = tabInfo(ctx.tabs, session.leafId);
  const name = displayAgent(session.agent);
  const heading =
    kind === "attention" ? `${name} needs your input` : `${name} finished`;

  routeAgentNotification({
    source: "terminal",
    agent: session.agent,
    kind,
    title: heading,
    body: info?.title,
    focused: ctx.focused,
    visible: ctx.activeId === session.tabId,
    // Stop fires every turn, so finished only updates the bell; attention toasts.
    allowToast: kind === "attention",
    tabId: session.tabId,
    leafId: session.leafId,
    onActivate: () => ctx.onActivate(session.tabId, session.leafId),
  });
}

function handleSignal(sig: AgentSignal, ctx: Ctx): void {
  const leafId = leafIdForPty(sig.id);
  if (leafId === null) return;
  const store = useAgentStore.getState();

  switch (sig.kind) {
    case "started": {
      const info = tabInfo(ctx.tabs, leafId);
      if (!info) return;
      store.start(leafId, info.tabId, sig.agent ?? "agent");
      return;
    }
    case "working":
      store.setStatus(leafId, "working");
      return;
    case "attention": {
      store.setStatus(leafId, "waiting");
      const session = store.sessions[leafId];
      if (session) route(session, "attention", ctx);
      return;
    }
    case "finished": {
      store.setStatus(leafId, "waiting");
      const session = store.sessions[leafId];
      if (session) route(session, "finished", ctx);
      maybeTriggerManagedReview(leafId);
      return;
    }
    case "session": {
      // The shell wrapper announced the Claude session living in this pane.
      // Anchoring rides the paneTree so every persistence flush carries it;
      // a queued boot injection for this leaf is now moot.
      if (isClaudeSessionId(sig.session)) {
        clearClaudeResume(leafId);
        const session = sig.session.toLowerCase();
        ctx.setLeafResume(leafId, session);
        // The tab binding follows the pane's own announcement: AI at Work
        // re-anchors on this same-pane event (never on anything from
        // outside the tab).
        const info = tabInfo(ctx.tabs, leafId);
        const tab =
          info === null ? undefined : ctx.tabs.find((t) => t.id === info.tabId);
        if (
          ctx.bindSessao &&
          info !== null &&
          tab?.kind === "terminal" &&
          tab.sessao !== session
        ) {
          ctx.bindSessao(info.tabId, session);
        }
      }
      return;
    }
    case "exited": {
      // The anchor outlives the exit on purpose: quitting Claude ends the
      // process, not the conversation, so the pane still resumes it on the
      // next restore. Only a new session signal replaces the anchor.
      store.finish(leafId);
      useManagedAgentsStore.getState().remove(leafId);
      return;
    }
  }
}

export function AgentNotificationsBridge({
  tabs,
  activeId,
  onActivate,
  setLeafResume,
  bindSessao,
}: {
  tabs: Tab[];
  activeId: number;
  onActivate: Activate;
  setLeafResume: (leafId: number, sessionId: string | null) => void;
  bindSessao: (tabId: number, session: string) => void;
}) {
  const focused = useWindowFocus();
  const ctxRef = useRef<Ctx>({
    tabs,
    activeId,
    focused,
    onActivate,
    setLeafResume,
    bindSessao,
  });
  ctxRef.current = {
    tabs,
    activeId,
    focused,
    onActivate,
    setLeafResume,
    bindSessao,
  };

  useEffect(() => {
    let alive = true;
    let unlisten: (() => void) | undefined;
    listen<AgentSignal>("micah:agent-signal", (e) =>
      handleSignal(e.payload, ctxRef.current),
    )
      .then((u) => {
        if (alive) unlisten = u;
        else u();
      })
      .catch(() => {});
    return () => {
      alive = false;
      unlisten?.();
    };
  }, []);

  return null;
}
