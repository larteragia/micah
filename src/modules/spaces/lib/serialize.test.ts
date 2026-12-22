import { describe, expect, it } from "vitest";
import type { PaneNode } from "@/modules/terminal/lib/panes";
import type { Tab } from "@/modules/tabs/lib/useTabs";
import {
  activeTabIndexIn,
  pickRestoredActiveTab,
  hydrateTabs,
  serializeTabs,
  type SerializedTab,
} from "./serialize";
import type { SpaceState } from "./store";

function counter(start = 100): () => number {
  let n = start;
  return () => n++;
}

function leafIdsOf(node: PaneNode): number[] {
  return node.kind === "leaf" ? [node.id] : node.children.flatMap(leafIdsOf);
}

function term(over: Partial<Extract<Tab, { kind: "terminal" }>>): Tab {
  return {
    id: 1,
    kind: "terminal",
    spaceId: "s1",
    title: "shell",
    paneTree: { kind: "leaf", id: 2, cwd: "/a" },
    activeLeafId: 2,
    ...over,
  } as Tab;
}

describe("serializeTabs", () => {
  it("drops private terminals and transient kinds", () => {
    const tabs: Tab[] = [
      term({ id: 1 }),
      term({ id: 3, private: true }),
      {
        id: 5,
        kind: "git-diff",
        spaceId: "s1",
        title: "d",
        path: "/a/x",
        repoRoot: "/a",
        mode: "+",
        originalPath: null,
        preview: true,
      },
      {
        id: 7,
        kind: "editor",
        spaceId: "s1",
        title: "x",
        path: "/a/x.ts",
        dirty: false,
        preview: false,
      },
    ];
    const out = serializeTabs(tabs);
    expect(out.map((t) => t.kind)).toEqual(["terminal", "editor"]);
  });

  it("marks the active leaf in a split tree", () => {
    const tree: PaneNode = {
      kind: "split",
      id: 10,
      dir: "row",
      children: [
        { kind: "leaf", id: 11, cwd: "/a" },
        { kind: "leaf", id: 12, cwd: "/b" },
      ],
    };
    const [s] = serializeTabs([term({ paneTree: tree, activeLeafId: 12 })]);
    const node = s as Extract<SerializedTab, { kind: "terminal" }>;
    expect(node.tree.kind).toBe("split");
    if (node.tree.kind === "split") {
      expect(node.tree.children[1]).toMatchObject({ cwd: "/b", active: true });
      expect(node.tree.children[0]).not.toHaveProperty("active");
    }
  });
});

describe("hydrateTabs", () => {
  it("round-trips structure, cwd, blocks and active leaf", () => {
    const tree: PaneNode = {
      kind: "split",
      id: 10,
      dir: "col",
      children: [
        { kind: "leaf", id: 11, cwd: "/a" },
        { kind: "leaf", id: 12, cwd: "/b" },
      ],
    };
    const tabs: Tab[] = [
      term({
        paneTree: tree,
        activeLeafId: 12,
        blocks: true,
        customTitle: "x",
      }),
    ];
    const serialized = serializeTabs(tabs);
    const [restored] = hydrateTabs(serialized, "s2", counter());
    expect(restored.kind).toBe("terminal");
    if (restored.kind !== "terminal") return;

    expect(restored.spaceId).toBe("s2");
    expect(restored.cold).toBe(true);
    expect(restored.blocks).toBe(true);
    expect(restored.customTitle).toBe("x");
    expect(restored.paneTree.kind).toBe("split");

    const leaves = leafIdsOf(restored.paneTree);
    expect(new Set(leaves).size).toBe(2);
    expect(leaves).toContain(restored.activeLeafId);
    // active leaf was the second one, which carried /b
    expect(restored.cwd).toBe("/b");
  });

  it("allocates fresh, unique, monotonic ids across all tabs and leaves", () => {
    const tree: PaneNode = {
      kind: "split",
      id: 10,
      dir: "row",
      children: [
        { kind: "leaf", id: 11, cwd: "/a" },
        { kind: "leaf", id: 12, cwd: "/b" },
      ],
    };
    const serialized = serializeTabs([
      term({ id: 1, paneTree: tree, activeLeafId: 11 }),
      term({ id: 2 }),
    ]);
    const restored = hydrateTabs(serialized, "s1", counter(100));

    const ids: number[] = [];
    for (const t of restored) {
      ids.push(t.id);
      if (t.kind === "terminal") ids.push(...leafIdsOf(t.paneTree));
    }
    expect(new Set(ids).size).toBe(ids.length);
    expect(Math.min(...ids)).toBeGreaterThanOrEqual(100);
  });

  it("returns empty for corrupted input without throwing", () => {
    expect(hydrateTabs([] as SerializedTab[], "s1", counter())).toEqual([]);
    expect(
      hydrateTabs(null as unknown as SerializedTab[], "s1", counter()),
    ).toEqual([]);
  });

  it("round-trips the resume anchor per leaf", () => {
    const uuid = "3f8a1c2e-9b4d-4f6a-8e2c-1a5d7b9c0e42";
    const other = "94144000-8101-401c-808b-f7c2291aa747";
    const tree: PaneNode = {
      kind: "split",
      id: 10,
      dir: "row",
      children: [
        { kind: "leaf", id: 11, cwd: "/a", resume: uuid },
        { kind: "leaf", id: 12, cwd: "/b", resume: other },
        { kind: "leaf", id: 13, cwd: "/c" },
      ],
    };
    const serialized = serializeTabs([
      term({ paneTree: tree, activeLeafId: 11 }),
    ]);
    const [restored] = hydrateTabs(serialized, "s1", counter());
    if (restored.kind !== "terminal" || restored.paneTree.kind !== "split")
      throw new Error("bad shape");
    expect(restored.paneTree.children[0]).toMatchObject({ resume: uuid });
    expect(restored.paneTree.children[1]).toMatchObject({ resume: other });
    expect(restored.paneTree.children[2]).not.toHaveProperty("resume");
  });

  it("drops a poisoned resume field on hydrate", () => {
    for (const bad of [
      "claude --resume x; rm -rf ~",
      "3f8a1c2e-9b4d-4f6a-8e2c-1a5d7b9c0e4",
      "",
      42,
      { evil: true },
    ]) {
      const serialized = [
        {
          kind: "terminal",
          tree: { kind: "leaf", cwd: "/a", resume: bad },
        },
      ] as unknown as SerializedTab[];
      const [restored] = hydrateTabs(serialized, "s1", counter());
      if (restored.kind !== "terminal") throw new Error("bad shape");
      expect(restored.paneTree).not.toHaveProperty("resume");
    }
  });

  it("hydrates editor/preview/markdown as cold with derived titles", () => {
    const serialized: SerializedTab[] = [
      { kind: "editor", path: "/a/foo.ts" },
      { kind: "preview", url: "http://localhost:5173/x" },
      { kind: "markdown", path: "/a/README.md" },
    ];
    const out = hydrateTabs(serialized, "s1", counter());
    expect(out.every((t) => t.cold === true)).toBe(true);
    expect(out.map((t) => t.title)).toEqual([
      "foo.ts",
      "localhost:5173",
      "README.md",
    ]);
  });

  it("brings back tabs an older build saved for the left panel as workspace tabs", () => {
    const serialized = [
      { kind: "terminal", tree: { kind: "leaf" } },
      { kind: "editor", path: "/a/x.ts", pane: "left" },
      { kind: "markdown", path: "/a/README.md", pane: "left" },
      { kind: "preview", url: "http://localhost:5173", pane: "left" },
      { kind: "editor", path: "/a/y.ts" },
    ] as unknown as SerializedTab[];
    const restored = hydrateTabs(serialized, "s1", counter());
    expect(restored.map((t) => t.kind)).toEqual([
      "terminal",
      "editor",
      "markdown",
      "preview",
      "editor",
    ]);
    for (const tab of restored) expect(tab).not.toHaveProperty("pane");
    // and a round trip through the new writer never puts the marker back
    for (const tab of serializeTabs(restored))
      expect(tab).not.toHaveProperty("pane");
  });

  it("drops a poisoned pane value on hydrate", () => {
    for (const bad of ["right", "LEFT", 1, {}, ""]) {
      const serialized = [
        { kind: "editor", path: "/a/x.ts", pane: bad },
      ] as unknown as SerializedTab[];
      const [restored] = hydrateTabs(serialized, "s1", counter());
      expect(restored).not.toHaveProperty("pane");
    }
  });
});

describe("activeTabIndexIn", () => {
  const ed = (id: number): Tab =>
    ({
      id,
      kind: "editor",
      spaceId: "s1",
      title: "x",
      path: `/x/${id}.ts`,
      dirty: false,
      preview: false,
    }) as Tab;

  it("counts every serializable tab, so the index is the same one an old build wrote", () => {
    expect(activeTabIndexIn([ed(1), ed(9), ed(2), ed(8)], 2)).toBe(2);
    expect(activeTabIndexIn([ed(1), ed(9), ed(2), ed(8)], 8)).toBe(3);
  });

  it("skips private terminals the way the serialized list does", () => {
    const priv = {
      id: 5,
      kind: "terminal",
      spaceId: "s1",
      private: true,
      title: "p",
      paneTree: { kind: "leaf", id: 50 },
      activeLeafId: 50,
    } as Tab;
    expect(activeTabIndexIn([priv, ed(1), ed(9)], 1)).toBe(0);
    expect(activeTabIndexIn([priv, ed(1)], 5)).toBe(-1);
  });
});

describe("pickRestoredActiveTab", () => {
  const term = (id: number, spaceId: string): Tab =>
    ({
      id,
      kind: "terminal",
      spaceId,
      title: "t",
      paneTree: { kind: "leaf", id: id * 10 },
      activeLeafId: id * 10,
    }) as Tab;
  const file = (id: number, spaceId: string): Tab =>
    ({
      id,
      kind: "editor",
      spaceId,
      title: "x",
      path: `/x/${id}.ts`,
      dirty: false,
      preview: false,
    }) as Tab;

  it("opens on the terminal that was active, even with a file saved before it", () => {
    // What 0.8.8 wrote for [T0, E1 (left panel), T2] with T2 active: the
    // index counts all three. E1 now hydrates into the same list.
    const serialized = [
      { kind: "terminal", tree: { kind: "leaf" } },
      { kind: "editor", path: "/a/x.ts", pane: "left" },
      { kind: "terminal", tree: { kind: "leaf" } },
    ] as unknown as SerializedTab[];
    const restored = hydrateTabs(serialized, "s1", counter());
    expect(pickRestoredActiveTab(restored, "s1", 2)?.kind).toBe("terminal");
    expect(pickRestoredActiveTab(restored, "s1", 1)?.kind).toBe("editor");
    // The per-pane index the same file carried is never consulted: with it,
    // `workspace: 1` would land on the file that was on the left.
    const stateWrittenBy088 = {
      tabs: serialized,
      activeTabIndex: 2,
      activeTabIndexByPane: { workspace: 1, left: 0 },
    } as unknown as SpaceState;
    expect(
      pickRestoredActiveTab(
        hydrateTabs(stateWrittenBy088.tabs, "s1", counter()),
        "s1",
        stateWrittenBy088.activeTabIndex,
      )?.kind,
    ).toBe("terminal");
    // and what this build writes back carries no pane marker at all
    const rewritten = JSON.stringify(serializeTabs(restored));
    expect(rewritten).not.toContain("pane");
  });

  it("falls to the space's last tab when the index no longer resolves", () => {
    const tabs = [term(1, "s1"), file(2, "s1"), term(3, "s1")];
    expect(pickRestoredActiveTab(tabs, "s1", 7)?.id).toBe(3);
    expect(pickRestoredActiveTab(tabs, "s1", -1)?.id).toBe(3);
    expect(pickRestoredActiveTab(tabs, "s1", undefined)?.id).toBe(3);
    expect(pickRestoredActiveTab(tabs, "other", 0)).toBeUndefined();
  });
});

describe("aba identity (tmux da aba sobrevive ao app)", () => {
  const KEY = "3f8a1c2e-9b4d-4f6a-8e2c-1a5d7b9c0e42";

  it("round-trips a valid key through save and hydrate", () => {
    const tabs = hydrateTabs(
      [{ kind: "terminal", tree: { kind: "leaf", aba: KEY, cwd: "/a" } }],
      "s1",
      counter(),
    );
    const node = (tabs[0] as { paneTree: { aba?: string } }).paneTree;
    expect(node.aba).toBe(KEY);
    const written = JSON.parse(
      JSON.stringify(serializeTabs(tabs as never)),
    ) as Array<{ tree: { aba?: string } }>;
    expect(written[0].tree.aba).toBe(KEY);
  });

  it("poisoned keys never reach the tree: they are replaced by fresh uuids", () => {
    const tabs = hydrateTabs(
      [
        {
          kind: "terminal",
          tree: { kind: "leaf", aba: "../../etc; tmux send-keys", cwd: "/a" },
        },
      ],
      "s1",
      counter(),
    );
    const node = (tabs[0] as { paneTree: { aba?: string } }).paneTree;
    expect(node.aba).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
    expect(node.aba).not.toContain(";");
  });

  it("leaves from older builds get a key on hydrate (tmux from then on)", () => {
    const tabs = hydrateTabs(
      [{ kind: "terminal", tree: { kind: "leaf", cwd: "/a" } }],
      "s1",
      counter(),
    );
    const node = (tabs[0] as { paneTree: { aba?: string } }).paneTree;
    expect(typeof node.aba).toBe("string");
    expect(node.aba).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe("a amarra da aba (sessao no micah-spaces.json)", () => {
  const UUID = "aaaaaaaa-1111-4222-8333-444444444444";

  it("a sessão da aba é gravada e volta na hidratação", () => {
    const tabs: Tab[] = [term({ id: 1, sessao: UUID })];
    const out = serializeTabs(tabs);
    expect((out[0] as { sessao?: string }).sessao).toBe(UUID);
    const restored = hydrateTabs(out as SerializedTab[], "s1", counter());
    const back = restored[0] as Extract<Tab, { kind: "terminal" }>;
    expect(back.sessao).toBe(UUID);
  });

  it("lixo no arquivo não chega ao app: sessão sem formato de UUID é descartada", () => {
    const written = serializeTabs([term({ id: 1, sessao: UUID })]);
    const poisoned = written[0] as { sessao?: string };
    poisoned.sessao = "; rm -rf /";
    const restored = hydrateTabs(written as SerializedTab[], "s1", counter());
    const back = restored[0] as Extract<Tab, { kind: "terminal" }>;
    expect(back.sessao).toBeUndefined();
  });

  it("aba sem amarra não escreve a chave", () => {
    const out = serializeTabs([term({ id: 1 })]);
    expect("sessao" in (out[0] as Record<string, unknown>)).toBe(false);
  });
});

describe("media tabs", () => {
  const filme: Tab = {
    id: 20,
    kind: "media",
    spaceId: "s1",
    tipo: "video",
    title: "Vídeo / Filme",
    nome: "Natal em casa",
    orientacao: "9:16",
    caminho: "sem-cliente/novo-filme",
  };
  const semPasta: Tab = {
    id: 21,
    kind: "media",
    spaceId: "s1",
    tipo: "imagem",
    title: "Imagem",
    nome: "Novo carrossel",
    orientacao: "4:5",
  };
  const noDisco = (tabs: Tab[]) =>
    JSON.parse(JSON.stringify(serializeTabs(tabs))) as SerializedTab[];

  it("come back with type, name, orientation and folder, cold", () => {
    const volta = hydrateTabs(noDisco([filme, semPasta]), "s1", counter(50));
    expect(volta).toEqual([
      { ...filme, id: 50, cold: true },
      { ...semPasta, id: 51, cold: true },
    ]);
    expect(volta[1]).not.toHaveProperty("caminho");
  });

  it("keep the order and the active tab with private terminals around them", () => {
    const tabs = [
      term({ id: 1 }),
      term({ id: 2, private: true }),
      filme,
      term({ id: 3 }),
      semPasta,
    ];
    for (const ativa of [filme.id, 3, semPasta.id]) {
      const indice = activeTabIndexIn(tabs, ativa);
      const volta = hydrateTabs(noDisco(tabs), "s1", counter(50));
      expect(volta.map((t) => t.kind)).toEqual([
        "terminal",
        "media",
        "terminal",
        "media",
      ]);
      const original = tabs.find((t) => t.id === ativa);
      const aberta = pickRestoredActiveTab(volta, "s1", indice);
      expect(aberta?.kind).toBe(original?.kind);
      if (aberta?.kind === "media" && original?.kind === "media")
        expect(aberta.nome).toBe(original.nome);
    }
  });

  it("repair damaged fields and drop a type this build does not know", () => {
    const sujo = [
      { kind: "media", tipo: "audio", nome: "x", orientacao: "16:9" },
      { kind: "media", tipo: "toString", nome: "x", orientacao: "16:9" },
      { kind: "media", tipo: "video", nome: " \n ", orientacao: "4:5", caminho: 7 },
      { kind: "media", tipo: "imagem" },
      { kind: "media", tipo: "video", nome: { a: 1 }, orientacao: "9:16" },
    ] as unknown as SerializedTab[];
    const volta = hydrateTabs(sujo, "s1", counter(50));
    expect(volta).toMatchObject([
      { tipo: "video", nome: "Novo filme", orientacao: "16:9" },
      { tipo: "imagem", nome: "Novo carrossel", orientacao: "4:5" },
      { tipo: "video", nome: "Novo filme", orientacao: "9:16" },
    ]);
    expect(volta[0]).not.toHaveProperty("caminho");
  });
});
