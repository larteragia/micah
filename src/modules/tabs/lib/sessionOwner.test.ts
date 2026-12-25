import { isClaudeSessionId } from "@/modules/terminal/lib/claudeResume";
import { findLeafResume } from "@/modules/terminal/lib/panes";
import { afterEach, describe, expect, it } from "vitest";
import {
  liveLeaves,
  liveOrigem,
  noteLive,
  resetLiveSessions,
} from "./liveSessions";
import {
  claimSession,
  claudeGone,
  ownerOf,
  recomecar,
  resolveDuplicates,
  type SessionProof,
} from "./sessionOwner";
import type { EditorTab, Tab, TerminalTab } from "./useTabs";

/**
 * The owner rule of a Claude session between tabs, as pure functions: who
 * keeps a session two tabs name, what a claim grants, takes or refuses, and
 * how a saved state with duplicates is untangled without dropping a tab or
 * a chat.
 */

const X = "0a1b2c3d-1a2b-4c3d-8e4f-001122334455";
const Y = "9f8e7d6c-5a4b-4e3d-8c2b-1f0e9d8c7b6a";
const S = "11223344-5566-4777-8899-aabbccddeeff";

const leafId = (tabId: number, pane = 0): number => 100 + tabId * 10 + pane;

const mkTab = (
  id: number,
  o: {
    title?: string;
    sessao?: string;
    sessaoCedida?: string;
    panes?: Array<{ resume?: string; cwd?: string }>;
    active?: number;
    spaceId?: string;
  } = {},
): TerminalTab => {
  const panes = o.panes ?? [{}];
  const leaves = panes.map((p, i) => ({
    kind: "leaf" as const,
    id: leafId(id, i),
    ...(p.resume !== undefined && { resume: p.resume }),
    ...(p.cwd !== undefined && { cwd: p.cwd }),
  }));
  const paneTree =
    leaves.length === 1
      ? leaves[0]
      : {
          kind: "split" as const,
          id: 9000 + id,
          dir: "row" as const,
          children: leaves,
        };
  return {
    id,
    kind: "terminal",
    spaceId: o.spaceId ?? "s1",
    title: o.title ?? `aba ${id}`,
    paneTree,
    activeLeafId: leaves[o.active ?? 0].id,
    ...(o.sessao !== undefined && { sessao: o.sessao }),
    ...(o.sessaoCedida !== undefined && { sessaoCedida: o.sessaoCedida }),
  };
};

const liveOf = (...pairs: Array<[number, string]>): Map<number, string> =>
  new Map(pairs);

const liveX = (...ids: number[]): Map<number, string> =>
  liveOf(...ids.map((id) => [id, X] as [number, string]));

const claim = (
  tabs: Tab[],
  tabId: number,
  session: string,
  proof: SessionProof,
  live: ReadonlyMap<number, string> = new Map(),
): Tab[] => claimSession(tabs, { leafId: leafId(tabId), session, proof }, live);

const asTerm = (tabs: Tab[]): TerminalTab[] => tabs as TerminalTab[];

describe("ownerOf", () => {
  it("a live claude beats a resume, a resume beats the plain session", () => {
    const plain = mkTab(1, { sessao: X });
    const anchored = mkTab(2, { panes: [{ resume: X }] });
    const driven = mkTab(3, { sessao: X });
    const live = liveX(leafId(3));
    expect(ownerOf([plain, anchored, driven], X, live)).toBe(3);
    expect(ownerOf([plain, anchored], X, new Map())).toBe(2);
    expect(ownerOf([plain], X, new Map())).toBe(1);
  });

  it("a total tie goes to the first tab in the saved order", () => {
    const a = mkTab(1, { sessao: X });
    const b = mkTab(2, { sessao: X });
    expect(ownerOf([a, b], X, new Map())).toBe(1);
    expect(ownerOf([b, a], X, new Map())).toBe(2);
  });

  it("leaves one tab out of the question and refuses ids that are no session", () => {
    const a = mkTab(1, { sessao: X });
    const b = mkTab(2, { panes: [{ resume: X }] });
    expect(ownerOf([a, b], X, new Map(), 2)).toBe(1);
    expect(ownerOf([a, b], X, new Map(), 1)).toBe(2);
    expect(ownerOf([a, b], "main:0", new Map())).toBeNull();
    const upper = mkTab(3, { sessao: X.toUpperCase() });
    expect(ownerOf([upper], X, new Map())).toBe(3);
  });
});

describe("claimSession", () => {
  it("two tabs asking for X in one batch: the first concedes, the second is refused", () => {
    const a = mkTab(1);
    const b = mkTab(2);
    const first = asTerm(claim([a, b], 1, X, "processo", liveX(leafId(1))));
    expect(first[0].sessao).toBe(X);
    expect(findLeafResume(first[0].paneTree, leafId(1))).toBe(X);
    expect(first[0].sessaoCedida).toBeUndefined();
    expect(first[1]).toBe(b);

    const second = asTerm(
      claim(first, 2, X, "processo", liveOf([leafId(1), X], [leafId(2), X])),
    );
    expect(second[1].sessaoCedida).toBe(X);
    expect(second[1].sessao).toBeUndefined();
    expect(second[0]).toBe(first[0]);

    const firstB = asTerm(claim([a, b], 2, X, "processo", liveX(leafId(2))));
    const secondA = asTerm(
      claim(firstB, 1, X, "processo", liveOf([leafId(1), X], [leafId(2), X])),
    );
    expect(secondA[0].sessaoCedida).toBe(X);
    expect(secondA[1].sessao).toBe(X);

    const anchorA = asTerm(claim([a, b], 1, X, "ancora", liveX(leafId(1))));
    expect(findLeafResume(anchorA[0].paneTree, leafId(1))).toBeUndefined();
    expect(anchorA[0].sessao).toBe(X);
    expect(claim(anchorA, 2, X, "ancora", liveX(leafId(1)))).toBe(anchorA);
  });

  it("takes the session from an owner nobody drives any more", () => {
    const dona = mkTab(1, { sessao: X, panes: [{ resume: X }] });
    const claimant = mkTab(2);
    const out = asTerm(
      claim([dona, claimant], 2, X, "processo", liveX(leafId(2))),
    );
    expect(out[0].sessao).toBeUndefined();
    expect(out[0].sessaoCedida).toBe(X);
    expect(findLeafResume(out[0].paneTree, leafId(1))).toBeUndefined();
    expect(out[1].sessao).toBe(X);
    expect(findLeafResume(out[1].paneTree, leafId(2))).toBe(X);
    expect(out[1].sessaoCedida).toBeUndefined();

    const withSpare = mkTab(1, {
      sessao: X,
      panes: [{ resume: X }, { resume: Y }],
    });
    const spare = asTerm(
      claim([withSpare, claimant], 2, X, "processo", liveX(leafId(2))),
    );
    expect(spare[0].sessao).toBe(Y);
    expect(spare[0].sessaoCedida).toBe(X);
    expect(findLeafResume(spare[0].paneTree, leafId(1, 0))).toBeUndefined();
    expect(findLeafResume(spare[0].paneTree, leafId(1, 1))).toBe(Y);

    const activeHolds = mkTab(1, {
      sessao: X,
      panes: [{ resume: Y }, { resume: X }],
    });
    const held = asTerm(
      claim([activeHolds, claimant], 2, X, "processo", liveX(leafId(2))),
    );
    expect(held[0].sessao).toBe(Y);
    expect(findLeafResume(held[0].paneTree, leafId(1, 0))).toBe(Y);
  });

  it("refuses while the owner runs the session in its own claude", () => {
    const dona = mkTab(1, { sessao: X, panes: [{ resume: X }] });
    const claimant = mkTab(2, { sessao: S });
    const refused = asTerm(
      claim(
        [dona, claimant],
        2,
        X,
        "processo",
        liveOf([leafId(1), X], [leafId(2), Y]),
      ),
    );
    expect(refused[0]).toBe(dona);
    expect(refused[1].sessao).toBe(S);
    expect(refused[1].sessaoCedida).toBe(X);
    expect(claim(refused, 2, X, "processo", liveX(leafId(1)))).toBe(refused);
  });

  it("after a refusal claudeGone hands the tab back to its own session", () => {
    const dona = mkTab(1, { sessao: X, panes: [{ resume: X }] });
    const claimant = mkTab(2, { sessao: S });
    const refused = asTerm(
      claim([dona, claimant], 2, X, "processo", liveX(leafId(1))),
    );
    const back = asTerm(claudeGone(refused, leafId(2)));
    expect(back[1].sessao).toBe(S);
    expect(back[1].sessaoCedida).toBeUndefined();
    expect(back[0]).toBe(refused[0]);

    const warned = mkTab(2, { sessaoCedida: X });
    const input = [mkTab(1), warned];
    const kept = claudeGone(input, leafId(2));
    expect(asTerm(kept)[1]).toBe(warned);
    expect(asTerm(kept)[1].sessaoCedida).toBe(X);
    expect(claudeGone(input, 9999)).toBe(input);
    expect(claudeGone(input, leafId(1))).toBe(input);
  });

  it("a /clear from X to Y releases X and binds Y", () => {
    const tab = mkTab(1, { sessao: X, panes: [{ resume: X }] });
    const out = asTerm(claim([tab], 1, Y, "processo", liveOf([leafId(1), Y])));
    expect(out[0].sessao).toBe(Y);
    expect(findLeafResume(out[0].paneTree, leafId(1))).toBe(Y);
    expect(out[0].sessaoCedida).toBeUndefined();
    expect(ownerOf(out, X, new Map())).toBeNull();
    expect(ownerOf(out, Y, liveOf([leafId(1), Y]))).toBe(1);
  });

  it("two panes of one tab are no conflict", () => {
    const tab = mkTab(1, { panes: [{ resume: X }, { resume: X }], active: 1 });
    const input = [tab];
    const result = resolveDuplicates(input, new Map());
    expect(result.tabs).toBe(input);
    expect(result.cedidas).toEqual([]);

    const claimed = asTerm(
      claimSession(
        input,
        { leafId: leafId(1, 0), session: X, proof: "processo" },
        liveX(leafId(1, 0)),
      ),
    );
    expect(claimed[0].sessao).toBe(X);
    expect(findLeafResume(claimed[0].paneTree, leafId(1, 0))).toBe(X);
    expect(findLeafResume(claimed[0].paneTree, leafId(1, 1))).toBe(X);

    const second = claimSession(
      claimed,
      { leafId: leafId(1, 1), session: X, proof: "processo" },
      liveOf([leafId(1, 0), X], [leafId(1, 1), X]),
    );
    expect(second).toBe(claimed);
  });

  it("a guess never binds when another pane sits in the same folder", () => {
    const a = mkTab(1, { panes: [{ cwd: "/srv/pasta" }] });
    const b = mkTab(2, { panes: [{ cwd: "/srv/pasta/" }] });
    const input = [a, b];
    expect(claim(input, 2, X, "palpite")).toBe(input);

    const elsewhere = mkTab(2, { panes: [{ cwd: "/srv/outra" }] });
    const ok = asTerm(claim([a, elsewhere], 2, X, "palpite"));
    expect(ok[1].sessao).toBe(X);
    expect(findLeafResume(ok[1].paneTree, leafId(2))).toBe(X);
  });

  it("a tab with its own session keeps it against a guess", () => {
    const tab = mkTab(1, { sessao: S, panes: [{ cwd: "/srv/pasta" }] });
    const input = [tab];
    const out = claim(input, 1, X, "palpite");
    expect(out).toBe(input);
    expect(asTerm(out)[0].sessao).toBe(S);
  });

  it("a pick or an anchor never takes a session another tab names", () => {
    const dona = mkTab(1, { sessao: X, panes: [{ resume: X }] });
    const claimant = mkTab(2);
    const input = [dona, claimant];
    expect(claim(input, 2, X, "escolha")).toBe(input);
    expect(claim(input, 2, X, "ancora")).toBe(input);
    expect(claim(input, 2, X, "palpite")).toBe(input);
  });

  it("three tabs citing X: an uncontested claim takes it from both, a live one is respected", () => {
    const a = mkTab(1, { sessao: X });
    const b = mkTab(2, { sessao: X });
    const c = mkTab(3);
    const took = asTerm(claim([a, b, c], 3, X, "processo", liveX(leafId(3))));
    expect(took[0].sessao).toBeUndefined();
    expect(took[0].sessaoCedida).toBe(X);
    expect(took[1].sessaoCedida).toBe(X);
    expect(took[2].sessao).toBe(X);

    const input = [a, b, c];
    const refused = asTerm(
      claim(input, 3, X, "processo", liveOf([leafId(2), X], [leafId(3), X])),
    );
    expect(refused[0]).toBe(a);
    expect(refused[1]).toBe(b);
    expect(refused[2].sessaoCedida).toBe(X);
    expect(refused[2].sessao).toBeUndefined();
  });

  it("case does not matter: ids compare lowercase and are stored lowercase", () => {
    const dona = mkTab(1, {
      sessao: X.toUpperCase(),
      panes: [{ resume: X.toUpperCase() }],
    });
    const claimant = mkTab(2);
    const out = asTerm(
      claim([dona, claimant], 2, X, "processo", liveX(leafId(2))),
    );
    expect(out[0].sessaoCedida).toBe(X);
    expect(out[0].sessao).toBeUndefined();
    expect(findLeafResume(out[0].paneTree, leafId(1))).toBeUndefined();

    const tab = mkTab(1);
    const upper = asTerm(
      claim([tab], 1, X.toUpperCase(), "processo", liveX(leafId(1))),
    );
    expect(upper[0].sessao).toBe(X);
    expect(findLeafResume(upper[0].paneTree, leafId(1))).toBe(X);
  });

  it("ids that are no session and leaves of no terminal answer the input itself", () => {
    const tab = mkTab(1);
    const input = [tab];
    expect(claim(input, 1, "main:0", "processo", new Map())).toBe(input);
    expect(
      claimSession(
        input,
        { leafId: 4242, session: X, proof: "processo" },
        new Map(),
      ),
    ).toBe(input);
  });
});

describe("resolveDuplicates", () => {
  it("EspelhoTui and Estacao5 exactly: the owner is Estacao5 in both orders, with or without live", () => {
    const espelho = mkTab(1, { title: "EspelhoTui", sessao: X });
    const estacao = mkTab(2, {
      title: "Estacao5",
      sessao: X,
      panes: [{ resume: X }],
    });
    const expected = [{ tabId: 1, session: X, ownerTabId: 2 }];
    for (const input of [
      [espelho, estacao],
      [estacao, espelho],
    ]) {
      const bare = asTerm(resolveDuplicates(input, new Map()).tabs);
      const dona = bare.find((t) => t.title === "Estacao5") as TerminalTab;
      const perdeu = bare.find((t) => t.title === "EspelhoTui") as TerminalTab;
      expect(resolveDuplicates(input, new Map()).cedidas).toEqual(expected);
      expect(dona.sessao).toBe(X);
      expect(findLeafResume(dona.paneTree, leafId(2))).toBe(X);
      expect(perdeu.id).toBe(1);
      expect(perdeu.title).toBe("EspelhoTui");
      expect(perdeu.sessao).toBeUndefined();
      expect(perdeu.sessaoCedida).toBe(X);
      expect(bare).toHaveLength(2);
    }
    for (const input of [
      [espelho, estacao],
      [estacao, espelho],
    ]) {
      expect(resolveDuplicates(input, liveX(leafId(2))).cedidas).toEqual(
        expected,
      );
    }
  });

  it("an even field leaves the session with the first tab of the saved order", () => {
    const a = mkTab(1, { sessao: X });
    const b = mkTab(2, { sessao: X });
    const first = resolveDuplicates([a, b], new Map());
    expect(first.cedidas).toEqual([{ tabId: 2, session: X, ownerTabId: 1 }]);
    expect(asTerm(first.tabs)[0].sessao).toBe(X);
    expect(asTerm(first.tabs)[1].sessaoCedida).toBe(X);
    expect(asTerm(first.tabs)[1].sessao).toBeUndefined();

    const second = resolveDuplicates([b, a], new Map());
    expect(second.cedidas).toEqual([{ tabId: 1, session: X, ownerTabId: 2 }]);
  });

  it("an editor tab in the middle is invisible to the rule", () => {
    const editor: EditorTab = {
      id: 2,
      kind: "editor",
      spaceId: "s1",
      title: "a.ts",
      path: "/a.ts",
      dirty: false,
      preview: false,
    };
    const a = mkTab(1, { sessao: X });
    const b = mkTab(3, { sessao: X });
    const input: Tab[] = [a, editor, b];
    expect(ownerOf(input, X, new Map())).toBe(1);
    const result = resolveDuplicates(input, new Map());
    expect(result.cedidas).toEqual([{ tabId: 3, session: X, ownerTabId: 1 }]);
    expect(result.tabs[1]).toBe(editor);
    expect(
      claimSession(
        input,
        { leafId: 2, session: X, proof: "processo" },
        new Map(),
      ),
    ).toBe(input);
  });

  it("applying twice hands back the same reference", () => {
    const espelho = mkTab(1, { sessao: X });
    const estacao = mkTab(2, { sessao: X, panes: [{ resume: X }] });
    const once = resolveDuplicates([espelho, estacao], new Map());
    const twice = resolveDuplicates(once.tabs, new Map());
    expect(twice.tabs).toBe(once.tabs);
    expect(twice.cedidas).toEqual([]);

    const tab = mkTab(1);
    const granted = claim([tab], 1, X, "processo", liveX(leafId(1)));
    expect(claim(granted, 1, X, "processo", liveX(leafId(1)))).toBe(granted);
  });
});

describe("liveSessions", () => {
  afterEach(() => {
    resetLiveSessions();
  });

  it("stores the last live session of a leaf and hands out a copy", () => {
    resetLiveSessions();
    noteLive(leafId(1), X, "pty");
    noteLive(leafId(2), Y, "aba");
    noteLive(leafId(1), Y, "pty");
    const leaves = liveLeaves();
    expect(leaves.get(leafId(1))).toBe(Y);
    expect(leaves.get(leafId(2))).toBe(Y);
    leaves.set(leafId(3), X);
    expect(liveLeaves().has(leafId(3))).toBe(false);

    noteLive(leafId(1), null, "pty");
    expect(liveLeaves().has(leafId(1))).toBe(false);
    noteLive(leafId(2), "not-a-session", "pty");
    expect(liveLeaves().get(leafId(2))).toBe(Y);
    noteLive(leafId(4), X.toUpperCase(), "pty");
    expect(liveLeaves().get(leafId(4))).toBe(X);
    expect(isClaudeSessionId(liveLeaves().get(leafId(4)))).toBe(true);
  });

  it("resets for tests", () => {
    resetLiveSessions();
    noteLive(leafId(1), X, "aba");
    resetLiveSessions();
    expect(liveLeaves().size).toBe(0);
  });

  it("a last write defines the origin of a leaf, a clear answers null", () => {
    resetLiveSessions();
    expect(liveOrigem(leafId(1))).toBeNull();
    noteLive(leafId(1), X, "aba");
    expect(liveOrigem(leafId(1))).toBe("aba");
    noteLive(leafId(1), Y, "pty");
    expect(liveOrigem(leafId(1))).toBe("pty");
    noteLive(leafId(1), null, "aba");
    expect(liveOrigem(leafId(1))).toBeNull();
  });
});

describe("casos da auditoria P3", () => {
  // Uma volta do useAbaSync: noteLive do lote inteiro, depois os pedidos.
  const volta = (tabs: Tab[], obs: Array<[number, string | null]>): Tab[] => {
    const live = new Map(
      obs.filter((o): o is [number, string] => o[1] !== null),
    );
    return obs.reduce<Tab[]>(
      (t, [leaf, session]) =>
        session === null
          ? claudeGone(t, leaf)
          : claimSession(t, { leafId: leaf, session, proof: "processo" }, live),
      tabs,
    );
  };
  const dona = () => mkTab(1, { sessao: X, panes: [{ resume: X }] });

  it("a live owner stays the owner while another tab drives X, in both orders", () => {
    const obs: Array<[number, string]> = [
      [leafId(1), X],
      [leafId(2), X],
    ];
    for (const input of [
      [dona(), mkTab(2)],
      [mkTab(2), dona()],
    ]) {
      const order = input[0].id === 1 ? obs : [obs[1], obs[0]];
      const out = asTerm(volta(input, order));
      const a = out.find((t) => t.id === 1) as TerminalTab;
      const b = out.find((t) => t.id === 2) as TerminalTab;
      expect(a.sessao).toBe(X);
      expect(a.sessaoCedida).toBeUndefined();
      expect(b.sessaoCedida).toBe(X);
      expect(volta(out, order)).toBe(out);
    }
  });

  it("two new tabs driving X in one batch: the first one owns it", () => {
    const out = asTerm(
      volta(
        [mkTab(1), mkTab(2)],
        [
          [leafId(1), X],
          [leafId(2), X],
        ],
      ),
    );
    expect(out[0].sessao).toBe(X);
    expect(out[0].sessaoCedida).toBeUndefined();
    expect(out[1].sessao).toBeUndefined();
    expect(out[1].sessaoCedida).toBe(X);
  });

  it("a split settles: the notice follows the active pane only", () => {
    for (const [active, second, cedida, sessao] of [
      [0, Y, X, S],
      [1, Y, undefined, Y],
      [0, null, X, S],
    ] as const) {
      const obs: Array<[number, string | null]> = [
        [leafId(1), X],
        [leafId(2, 0), X],
        [leafId(2, 1), second],
      ];
      const split = mkTab(2, { sessao: S, panes: [{}, {}], active });
      const once = volta([dona(), split], obs);
      const out = asTerm(volta(once, obs));
      expect(volta(out, obs)).toBe(out);
      expect(out[1].sessaoCedida).toBe(cedida);
      expect(out[1].sessao).toBe(sessao);
    }
  });

  it("a refused tab stops naming the session", () => {
    const input = [mkTab(1, { sessao: X }), mkTab(2, { sessao: X })];
    const out = asTerm(claim(input, 2, X, "processo", liveX(leafId(1))));
    expect(out[1].sessao).toBeUndefined();
    expect(out[1].sessaoCedida).toBe(X);
  });

  it("losing a side anchor does not hide the tab's own conversation", () => {
    const other = mkTab(2, {
      sessao: S,
      panes: [{ resume: S }, { resume: X }],
    });
    const out = asTerm(resolveDuplicates([dona(), other], new Map()).tabs);
    expect(out[1].sessao).toBe(S);
    expect(findLeafResume(out[1].paneTree, leafId(2, 1))).toBeUndefined();
    expect(out[1].sessaoCedida).toBeUndefined();
  });

  it("a guess needs a known folder, read from the pane or its tab", () => {
    const unknown = [mkTab(1, { panes: [{ cwd: "/a" }] }), mkTab(2)];
    expect(claim(unknown, 2, X, "palpite")).toBe(unknown);
    const byTab = [
      { ...mkTab(1), cwd: "/a" },
      mkTab(2, { panes: [{ cwd: "/a" }] }),
    ];
    expect(claim(byTab, 2, X, "palpite")).toBe(byTab);
  });

  it("an announcement takes like a process, and the grant clears the notice", () => {
    const input = [dona(), mkTab(2, { sessaoCedida: X })];
    const out = asTerm(claim(input, 2, X, "anuncio", liveX(leafId(2))));
    expect(out[0].sessao).toBeUndefined();
    expect(out[1].sessao).toBe(X);
    expect(out[1].sessaoCedida).toBeUndefined();
  });

  it("a background pane anchors itself without moving the tab", () => {
    const tab = mkTab(1, { sessao: S, panes: [{ resume: S }, {}] });
    const out = asTerm(
      claimSession(
        [tab],
        { leafId: leafId(1, 1), session: Y, proof: "processo" },
        new Map([[leafId(1, 1), Y]]),
      ),
    );
    expect(out[0].sessao).toBe(S);
    expect(findLeafResume(out[0].paneTree, leafId(1, 1))).toBe(Y);
  });

  it("a pick binds the tab and leaves the anchor alone", () => {
    const out = asTerm(claim([mkTab(1)], 1, X, "escolha"));
    expect(out[0].sessao).toBe(X);
    expect(findLeafResume(out[0].paneTree, leafId(1))).toBeUndefined();
  });

  it("the loser falls back to its active pane before the first one", () => {
    const loser = mkTab(1, {
      sessao: X,
      panes: [{ resume: S }, { resume: Y }],
      active: 1,
    });
    const out = asTerm(
      claim([loser, mkTab(2)], 2, X, "processo", liveX(leafId(2))),
    );
    expect(out[0].sessao).toBe(Y);
  });

  it("in a conflict the owner keeps one anchor, the active pane's", () => {
    const owner = mkTab(1, {
      sessao: X,
      panes: [{ resume: X }, { resume: X }],
      active: 1,
    });
    const out = asTerm(
      resolveDuplicates([owner, mkTab(2, { sessao: X })], new Map()).tabs,
    );
    expect(findLeafResume(out[0].paneTree, leafId(1, 0))).toBeUndefined();
    expect(findLeafResume(out[0].paneTree, leafId(1, 1))).toBe(X);
  });
});

describe("recomecar (o botão, etapa 2 do card 7)", () => {
  it("erases the anchor and the binding of the same session, and nothing else", () => {
    const dona = mkTab(1, { sessao: X, panes: [{ resume: X }] });
    const outra = mkTab(2, { sessao: Y, panes: [{ resume: Y }, {}] });
    const out = asTerm(recomecar([dona, outra], leafId(1), X));
    expect(findLeafResume(out[0].paneTree, leafId(1))).toBeUndefined();
    expect(out[0].sessao).toBeUndefined();
    // The other tab is the very same reference: recomecar is not a writer
    // of anything but the leaf and the binding it was asked for.
    expect(out[1]).toBe(outra);
  });

  it("a binding to another session survives the restart of this leaf's", () => {
    const dona = mkTab(1, { sessao: Y, panes: [{ resume: X }] });
    const out = asTerm(recomecar([dona], leafId(1), X));
    expect(findLeafResume(out[0].paneTree, leafId(1))).toBeUndefined();
    expect(out[0].sessao).toBe(Y);
  });

  it("an anchor of ANOTHER conversation survives the restart asked for (L4)", () => {
    // The pane's anchor names X, but the button asked for Y (the session the
    // notice named): only the binding to Y goes — X is somebody's real
    // conversation and the pane keeps it.
    const dona = mkTab(1, { sessao: Y, panes: [{ resume: X }] });
    const out = asTerm(recomecar([dona], leafId(1), Y));
    expect(findLeafResume(out[0].paneTree, leafId(1))).toBe(X);
    expect(out[0].sessao).toBeUndefined();
  });

  it("nothing to change hands back the very same tabs", () => {
    const dona = mkTab(1);
    expect(recomecar([dona], leafId(1), X)).toStrictEqual([dona]);
    expect(recomecar([dona], leafId(9), X)).toStrictEqual([dona]);
    expect(recomecar([dona], leafId(1), "not-a-session")).toStrictEqual([dona]);
  });
});
