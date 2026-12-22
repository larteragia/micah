import {
  type MediaTipo,
  nomeInicial,
  normalizarNome,
  ORIENTACOES,
  type Orientacao,
  TITULO_DA_ABA,
} from "@/modules/media/lib/edicao";
import { isClaudeSessionId } from "@/modules/terminal/lib/claudeResume";
import {
  isLeaf,
  newLeafKey,
  type PaneNode,
  type SplitDir,
} from "@/modules/terminal/lib/panes";
import type {
  EditorTab,
  MarkdownTab,
  MediaTab,
  PreviewTab,
  Tab,
  TerminalTab,
} from "@/modules/tabs/lib/useTabs";

export type SerializedNode =
  | {
      kind: "leaf";
      cwd?: string;
      active?: boolean;
      resume?: string;
      aba?: string;
    }
  | { kind: "split"; dir: SplitDir; children: SerializedNode[] };

// `pane` was written by builds up to 0.8.8, when the left panel hosted file
// tabs. It is still accepted on disk so those files load, ignored on hydrate
// (every tab comes back in the workspace) and never written again.
export type SerializedTab = (
  | {
      kind: "terminal";
      tree: SerializedNode;
      blocks?: boolean;
      customTitle?: string;
      /** Session the whole tab binds to (AI at Work). Written as a strict UUID or not at all. */
      sessao?: string;
    }
  | { kind: "editor"; path: string }
  | { kind: "preview"; url: string }
  | { kind: "markdown"; path: string }
  | {
      kind: "media";
      tipo: MediaTipo;
      nome: string;
      orientacao: Orientacao;
      /** Absent when the app closed before the project folder was created. */
      caminho?: string;
    }
) & { pane?: "left" };

function basename(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts.length ? parts[parts.length - 1] : path;
}

function titleFromUrl(url: string): string {
  try {
    return new URL(url).host || url;
  } catch {
    return url || "preview";
  }
}

function serializeNode(node: PaneNode, activeLeafId: number): SerializedNode {
  if (isLeaf(node)) {
    return {
      kind: "leaf",
      ...(node.cwd !== undefined && { cwd: node.cwd }),
      ...(node.id === activeLeafId && { active: true }),
      ...(node.resume !== undefined && { resume: node.resume }),
      ...(node.aba !== undefined && { aba: node.aba }),
    };
  }
  return {
    kind: "split",
    dir: node.dir,
    children: node.children.map((c) => serializeNode(c, activeLeafId)),
  };
}

export function isSerializableTab(tab: Tab): boolean {
  switch (tab.kind) {
    case "terminal":
      return !tab.private;
    case "editor":
    case "preview":
    case "markdown":
    case "media":
      return true;
    default:
      return false;
  }
}

function serializeTab(tab: Tab): SerializedTab | null {
  if (!isSerializableTab(tab)) return null;
  switch (tab.kind) {
    case "terminal":
      return {
        kind: "terminal",
        tree: serializeNode(tab.paneTree, tab.activeLeafId),
        ...(tab.blocks && { blocks: true }),
        ...(tab.customTitle !== undefined && { customTitle: tab.customTitle }),
        ...(isClaudeSessionId(tab.sessao) && { sessao: tab.sessao }),
      };
    case "editor":
      return { kind: "editor", path: tab.path };
    case "preview":
      return { kind: "preview", url: tab.url };
    case "markdown":
      return { kind: "markdown", path: tab.path };
    case "media":
      return {
        kind: "media",
        tipo: tab.tipo,
        nome: tab.nome,
        orientacao: tab.orientacao,
        ...(tab.caminho !== undefined && { caminho: tab.caminho }),
      };
    default:
      return null;
  }
}

export function serializeTabs(tabs: Tab[]): SerializedTab[] {
  const out: SerializedTab[] = [];
  for (const tab of tabs) {
    const s = serializeTab(tab);
    if (s) out.push(s);
  }
  return out;
}

/** Index of the active tab among the space's serializable tabs: what
 * `activeTabIndex` has always meant, in every build. -1 when the active tab
 * is not serializable (a private terminal) or is not in the group. */
export function activeTabIndexIn(group: Tab[], activeId: number): number {
  return group.filter(isSerializableTab).findIndex((t) => t.id === activeId);
}

/**
 * The tab to activate when a space is restored: the one its saved index points
 * at. The saved list and the restored list are the same serializable tabs in
 * the same order, so the index lands on the tab the user left. An index that
 * no longer resolves (file edited by hand, tab kind dropped) falls to the
 * space's last tab instead of to nothing.
 */
export function pickRestoredActiveTab(
  tabs: Tab[],
  spaceId: string,
  savedIndex: number | undefined,
): Tab | undefined {
  const inSpace = tabs.filter((t) => t.spaceId === spaceId);
  if (inSpace.length === 0) return undefined;
  const saved =
    savedIndex !== undefined && savedIndex >= 0
      ? inSpace[savedIndex]
      : undefined;
  return saved ?? inSpace[inSpace.length - 1];
}

type HydratedTree = {
  tree: PaneNode;
  activeLeafId: number;
  firstLeafCwd?: string;
};

function hydrateNode(
  node: SerializedNode,
  allocId: () => number,
  acc: { activeLeafId: number | null },
): PaneNode {
  if (node.kind === "leaf") {
    const id = allocId();
    if (node.active && acc.activeLeafId === null) acc.activeLeafId = id;
    return {
      kind: "leaf",
      id,
      ...(node.cwd !== undefined && { cwd: node.cwd }),
      // A poisoned spaces.json must never reach the shell: only a strict
      // UUID survives hydration.
      ...(isClaudeSessionId(node.resume) && { resume: node.resume }),
      // Same poison rule for the tmux identity; leaves from older builds
      // (no aba on disk) get a fresh key here and persist it on the next save.
      aba: isClaudeSessionId(node.aba) ? node.aba : newLeafKey(),
    };
  }
  const children = node.children.map((c) => hydrateNode(c, allocId, acc));
  if (children.length === 0) return { kind: "leaf", id: allocId() };
  if (children.length === 1) return children[0];
  return { kind: "split", id: allocId(), dir: node.dir, children };
}

function hydrateTree(
  tree: SerializedNode,
  allocId: () => number,
): HydratedTree {
  const acc: { activeLeafId: number | null } = { activeLeafId: null };
  const paneTree = hydrateNode(tree, allocId, acc);
  const leaves = collectLeaves(paneTree);
  const activeLeafId = acc.activeLeafId ?? leaves[0]?.id ?? allocId();
  const firstLeafCwd =
    leaves.find((l) => l.id === activeLeafId)?.cwd ?? leaves[0]?.cwd;
  return { tree: paneTree, activeLeafId, firstLeafCwd };
}

function collectLeaves(node: PaneNode): Array<{ id: number; cwd?: string }> {
  if (isLeaf(node)) return [{ id: node.id, cwd: node.cwd }];
  return node.children.flatMap(collectLeaves);
}

function hydrateTab(
  s: SerializedTab,
  spaceId: string,
  allocId: () => number,
): Tab | null {
  // The left panel no longer hosts tabs: a `pane` marker written by an older
  // build is ignored and the tab comes back in the workspace.
  switch (s.kind) {
    case "terminal": {
      const { tree, activeLeafId, firstLeafCwd } = hydrateTree(s.tree, allocId);
      const title =
        s.customTitle ??
        (firstLeafCwd ? basename(firstLeafCwd) : s.blocks ? "blocks" : "shell");
      return {
        id: allocId(),
        kind: "terminal",
        spaceId,
        cold: true,
        title,
        cwd: firstLeafCwd,
        paneTree: tree,
        activeLeafId,
        ...(s.blocks && { blocks: true }),
        ...(s.customTitle !== undefined && { customTitle: s.customTitle }),
        // The tab's session binding survives the same poison rule as a pane's
        // anchor: only a strict UUID reaches the app.
        ...(isClaudeSessionId(s.sessao) && { sessao: s.sessao.toLowerCase() }),
      } satisfies TerminalTab;
    }
    case "editor":
      return {
        id: allocId(),
        kind: "editor",
        spaceId,
        cold: true,
        title: basename(s.path),
        path: s.path,
        dirty: false,
        preview: false,
      } satisfies EditorTab;
    case "preview":
      return {
        id: allocId(),
        kind: "preview",
        spaceId,
        cold: true,
        title: titleFromUrl(s.url),
        url: s.url,
      } satisfies PreviewTab;
    case "markdown":
      return {
        id: allocId(),
        kind: "markdown",
        spaceId,
        cold: true,
        title: basename(s.path),
        path: s.path,
      } satisfies MarkdownTab;
    case "media": {
      // An unknown type has no screen to open; anything else is repaired here
      // and corrected by `edicao.json` once the project loads.
      if (s.tipo !== "video" && s.tipo !== "imagem") return null;
      const orientacoes = ORIENTACOES[s.tipo];
      return {
        id: allocId(),
        kind: "media",
        spaceId,
        cold: true,
        tipo: s.tipo,
        title: TITULO_DA_ABA[s.tipo],
        nome:
          (typeof s.nome === "string" && normalizarNome(s.nome)) ||
          nomeInicial(s.tipo),
        orientacao: orientacoes.includes(s.orientacao)
          ? s.orientacao
          : orientacoes[0],
        ...(typeof s.caminho === "string" && { caminho: s.caminho }),
      } satisfies MediaTab;
    }
    default:
      return null;
  }
}

export function freshTerminalTab(
  spaceId: string,
  cwd: string | null,
  allocId: () => number,
): TerminalTab {
  const leafId = allocId();
  return {
    id: allocId(),
    kind: "terminal",
    spaceId,
    cold: true,
    title: cwd ? basename(cwd) : "shell",
    cwd: cwd ?? undefined,
    paneTree: {
      kind: "leaf",
      id: leafId,
      aba: newLeafKey(),
      ...(cwd && { cwd }),
    },
    activeLeafId: leafId,
  };
}

export function hydrateTabs(
  serialized: SerializedTab[],
  spaceId: string,
  allocId: () => number,
): Tab[] {
  if (!Array.isArray(serialized)) return [];
  const out: Tab[] = [];
  for (const s of serialized) {
    try {
      const tab = hydrateTab(s, spaceId, allocId);
      if (tab) out.push(tab);
    } catch {
      // Skip corrupted entries rather than failing the whole restore.
    }
  }
  return out;
}
