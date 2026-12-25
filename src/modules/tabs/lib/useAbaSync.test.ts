import { isClaudeSessionId } from "@/modules/terminal/lib/claudeResume";
import { afterEach, describe, expect, it } from "vitest";
import { abaTargets } from "./abaAutoresumePlan";
import type { AbaStatus } from "./abaGate";
import {
  liveLeaves,
  liveOrigem,
  noteLive,
  resetLiveSessions,
} from "./liveSessions";
import { claimSession, claudeGone } from "./sessionOwner";
import { observationsOf, settleRound } from "./useAbaSync";
import type { Tab, TerminalTab } from "./useTabs";

/**
 * The pure eye of the aba sync: per pane, what the backend's answer makes
 * the app observe, and the whole round built on it (the notes of the whole
 * batch first, then the claims in aba order) settling in one pass.
 */

const X = "0a1b2c3d-1a2b-4c3d-8e4f-001122334455";
const S = "11223344-5566-4777-8899-aabbccddeeff";

const status = (
  o: {
    session?: boolean;
    claude?: boolean;
    claude_session?: string | null;
    sure?: boolean;
  } = {},
): AbaStatus => ({
  session: o.session ?? true,
  claude: o.claude ?? true,
  claude_session: o.claude_session ?? null,
  ...(o.sure !== undefined && { claude_session_sure: o.sure }),
});

const mkTab = (
  id: number,
  o: { sessao?: string; sessaoCedida?: string } = {},
): TerminalTab => ({
  id,
  kind: "terminal",
  spaceId: "s1",
  title: `aba ${id}`,
  paneTree: { kind: "leaf", id: 100 + id, aba: `chave-${id}` },
  activeLeafId: 100 + id,
  ...(o.sessao !== undefined && { sessao: o.sessao }),
  ...(o.sessaoCedida !== undefined && { sessaoCedida: o.sessaoCedida }),
});

const leafId = (tabId: number): number => 100 + tabId;
const asTerm = (tabs: Tab[]): TerminalTab[] => tabs as TerminalTab[];

afterEach(() => {
  resetLiveSessions();
});

describe("observationsOf", () => {
  it("a process-grade id is noted and claimed as a process", () => {
    const tabs = [mkTab(1)];
    const obs = observationsOf(
      abaTargets(tabs),
      [status({ claude_session: X, sure: true })],
      liveOrigem,
    );
    expect(obs).toEqual([
      {
        leafId: leafId(1),
        note: X,
        gone: false,
        claim: { session: X, proof: "processo" },
      },
    ]);
  });

  it("an id claimed from the transcripts is only a guess: claimed, never noted", () => {
    const tabs = [mkTab(1)];
    const obs = observationsOf(
      abaTargets(tabs),
      [status({ claude_session: X })],
      liveOrigem,
    );
    expect(obs).toEqual([
      {
        leafId: leafId(1),
        note: undefined,
        gone: false,
        claim: { session: X, proof: "palpite" },
      },
    ]);
  });

  it("no tmux session, or a session whose claude is gone: the leaf is cleared", () => {
    const tabs = [mkTab(1), mkTab(2)];
    const obs = observationsOf(
      abaTargets(tabs),
      [status({ session: false }), status({ claude: false })],
      liveOrigem,
    );
    expect(obs).toEqual([
      { leafId: leafId(1), note: null, gone: true, claim: null },
      { leafId: leafId(2), note: null, gone: true, claim: null },
    ]);
  });

  it("a session:false answer never erases a pty-grade proof (E5)", () => {
    const tabs = [mkTab(1)];
    noteLive(leafId(1), S, "pty");
    const obs = observationsOf(
      abaTargets(tabs),
      [status({ session: false })],
      liveOrigem,
    );
    expect(obs).toEqual([
      { leafId: leafId(1), note: undefined, gone: false, claim: null },
    ]);
    // The aba's own earlier proof is still the aba's to overwrite.
    noteLive(leafId(1), S, "aba");
    const again = observationsOf(
      abaTargets(tabs),
      [status({ session: false })],
      liveOrigem,
    );
    expect(again).toEqual([
      { leafId: leafId(1), note: null, gone: true, claim: null },
    ]);
  });

  it("a claude alive that names no session makes no claim and notes nothing", () => {
    const tabs = [mkTab(1)];
    const obs = observationsOf(abaTargets(tabs), [status({})], liveOrigem);
    expect(obs).toEqual([
      { leafId: leafId(1), note: undefined, gone: false, claim: null },
    ]);
  });

  it("an answer that came short is ignored for what is missing", () => {
    const tabs = [mkTab(1), mkTab(2)];
    const obs = observationsOf(
      abaTargets(tabs),
      [status({ claude_session: X, sure: true })],
      liveOrigem,
    );
    expect(obs).toHaveLength(1);
    expect(obs[0].leafId).toBe(leafId(1));
  });

  it("ids are lowercase and real session ids", () => {
    const tabs = [mkTab(1)];
    const obs = observationsOf(
      abaTargets(tabs),
      [status({ claude_session: X.toUpperCase(), sure: true })],
      liveOrigem,
    );
    expect(obs[0].note).toBe(X);
    expect(obs[0].claim?.session).toBe(X);
    expect(isClaudeSessionId(obs[0].note)).toBe(true);
  });
});

describe("settleRound", () => {
  const run = (statuses: AbaStatus[]) => {
    const gone: number[] = [];
    settleRound(
      observationsOf(
        abaTargets(statuses.map((_, i) => mkTab(i + 1))),
        statuses,
        liveOrigem,
      ),
      { claimSession: () => {}, claudeGone: (leaf) => gone.push(leaf) },
    );
    return gone;
  };

  it("a claude that ended is cleared and told, whoever noted it", () => {
    noteLive(leafId(1), X, "aba");
    noteLive(leafId(2), S, "pty");
    // The tmux session is there and says its claude is gone: that it sees.
    const gone = run([status({ session: false }), status({ claude: false })]);
    expect(liveLeaves().size).toBe(0);
    expect(gone).toEqual([leafId(1), leafId(2)]);
  });
});

describe("a whole round of the aba sync", () => {
  // The very function the hook runs, over a plain variable for the state.
  const volta = (tabs: Tab[], statuses: AbaStatus[]): Tab[] => {
    let cur = tabs;
    settleRound(observationsOf(abaTargets(tabs), statuses, liveOrigem), {
      claudeGone: (leafId) => {
        cur = claudeGone(cur, leafId);
      },
      claimSession: (claim) => {
        cur = claimSession(cur, claim, liveLeaves());
      },
    });
    return cur;
  };

  it("two new tabs claiming X in one batch: the first owns it, and the next round hands back the same reference", () => {
    const input = [mkTab(1), mkTab(2)];
    const statuses = [
      status({ claude_session: X, sure: true }),
      status({ claude_session: X, sure: true }),
    ];
    const once = asTerm(volta(input, statuses));
    expect(once[0].sessao).toBe(X);
    expect(once[1].sessaoCedida).toBe(X);
    expect(once[1].sessao).toBeUndefined();
    const twice = volta(once, statuses);
    expect(twice).toBe(once);
  });

  it("the notes of the batch come before its first claim: the live tab keeps X", () => {
    // Tab 1 only cites X and is asked first; tab 2 drives it too.
    const input = [mkTab(1), mkTab(2, { sessao: X })];
    const sure = status({ claude_session: X, sure: true });
    const once = asTerm(volta(input, [sure, sure]));
    expect(once[1].sessao).toBe(X);
    expect(once[0].sessao).toBeUndefined();
    expect(once[0].sessaoCedida).toBe(X);
  });

  it("a pty proof and a session:false answer: the pane keeps its session and a process claim of another tab is refused", () => {
    noteLive(leafId(2), S, "pty");
    const input = [mkTab(1), mkTab(2, { sessao: S })];
    // Tab 1's claude is alive but names nothing; tab 2's tmux session answers
    // gone (a panel without tmux does, every round).
    const statuses = [
      status({ claude_session: null }),
      status({ session: false }),
    ];
    const once = volta(input, statuses);
    expect(asTerm(once)[1].sessao).toBe(S);
    expect(once).toBe(input);
    // Another tab claiming S by process is refused: the pty proof holds.
    const refused = claimSession(
      once,
      { leafId: leafId(1), session: S, proof: "processo" },
      new Map([[leafId(2), S]]),
    );
    expect(asTerm(refused)[0].sessaoCedida).toBe(S);
    expect(asTerm(refused)[1].sessao).toBe(S);
  });
});
