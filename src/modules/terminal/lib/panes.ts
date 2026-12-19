export type PaneId = number;

export type SplitDir = "row" | "col";
export type PaneDirection = "left" | "right" | "up" | "down";
export type PaneBounds = {
  id: PaneId;
  left: number;
  right: number;
  top: number;
  bottom: number;
};

export type PaneNode =
  | {
      kind: "leaf";
      id: PaneId;
      slotId?: PaneId;
      cwd?: string;
      /** Claude Code session id anchored to this pane, resumed on restore. */
      resume?: string;
      /** Identity of this pane's detached tmux session (socket micah-aba):
       * persisted so a restored tab reattaches to ITS session — a leaf id is
       * re-allocated every boot, this survives. */
      aba?: string;
    }
  | {
      kind: "split";
      id: PaneId;
      dir: SplitDir;
      children: PaneNode[];
    };

export function isLeaf(n: PaneNode): n is Extract<PaneNode, { kind: "leaf" }> {
  return n.kind === "leaf";
}

export function leafIds(n: PaneNode): PaneId[] {
  if (isLeaf(n)) return [n.id];
  return n.children.flatMap(leafIds);
}

export function firstLeafSlotId(n: PaneNode): PaneId {
  if (isLeaf(n)) return n.slotId ?? n.id;
  return firstLeafSlotId(n.children[0]);
}

export function findLeafCwd(n: PaneNode, id: PaneId): string | undefined {
  if (isLeaf(n)) return n.id === id ? n.cwd : undefined;
  for (const c of n.children) {
    const found = findLeafCwd(c, id);
    if (found !== undefined) return found;
  }
  return undefined;
}

export function setLeafCwd(n: PaneNode, id: PaneId, cwd: string): PaneNode {
  if (isLeaf(n)) {
    if (n.id !== id || n.cwd === cwd) return n;
    return { ...n, cwd };
  }
  let changed = false;
  const next = n.children.map((c) => {
    const u = setLeafCwd(c, id, cwd);
    if (u !== c) changed = true;
    return u;
  });
  return changed ? { ...n, children: next } : n;
}

/** Every leaf with a Claude session anchored, in tree order. */
export function collectLeafResumes(
  n: PaneNode,
): Array<{ leafId: PaneId; resume: string }> {
  if (isLeaf(n)) {
    return n.resume !== undefined ? [{ leafId: n.id, resume: n.resume }] : [];
  }
  return n.children.flatMap(collectLeafResumes);
}

export function findLeafResume(n: PaneNode, id: PaneId): string | undefined {
  if (isLeaf(n)) return n.id === id ? n.resume : undefined;
  for (const c of n.children) {
    const found = findLeafResume(c, id);
    if (found !== undefined) return found;
  }
  return undefined;
}

/** Anchor (or clear, with `null`) a leaf's Claude session id. Mirrors the
 * setLeafCwd identity-preserving shape so no-op updates never re-render. */
export function setLeafResume(
  n: PaneNode,
  id: PaneId,
  resume: string | null,
): PaneNode {
  if (isLeaf(n)) {
    if (n.id !== id) return n;
    if (resume === null) {
      if (n.resume === undefined) return n;
      const { resume: _dropped, ...rest } = n;
      return rest;
    }
    if (n.resume === resume) return n;
    return { ...n, resume };
  }
  let changed = false;
  const next = n.children.map((c) => {
    const u = setLeafResume(c, id, resume);
    if (u !== c) changed = true;
    return u;
  });
  return changed ? { ...n, children: next } : n;
}

/**
 * Insert a new leaf next to `targetId` in direction `dir`.
 *
 * If the target's enclosing split already runs in `dir`, the new leaf is
 * appended as a sibling there (avoids nested same-direction splits — keeps
 * the tree shallow and the resize handles aligned).
 */
export function splitLeaf(
  tree: PaneNode,
  targetId: PaneId,
  newSplitId: PaneId,
  newLeafId: PaneId,
  dir: SplitDir,
  newCwd?: string,
): PaneNode {
  if (tree.kind === "split" && tree.dir === dir) {
    const idx = tree.children.findIndex(
      (c) => c.kind === "leaf" && c.id === targetId,
    );
    if (idx >= 0) {
      const newLeaf: PaneNode = { kind: "leaf", id: newLeafId, cwd: newCwd };
      return {
        ...tree,
        children: [
          ...tree.children.slice(0, idx + 1),
          newLeaf,
          ...tree.children.slice(idx + 1),
        ],
      };
    }
  }
  if (isLeaf(tree)) {
    if (tree.id !== targetId) return tree;
    const newLeaf: PaneNode = { kind: "leaf", id: newLeafId, cwd: newCwd };
    return {
      kind: "split",
      id: newSplitId,
      dir,
      children: [tree, newLeaf],
    };
  }
  return {
    ...tree,
    children: tree.children.map((c) =>
      splitLeaf(c, targetId, newSplitId, newLeafId, dir, newCwd),
    ),
  };
}

/**
 * Remove a leaf and collapse single-child splits left in its wake. Returns
 * `null` when the entire subtree is gone.
 */
export function removeLeaf(tree: PaneNode, targetId: PaneId): PaneNode | null {
  if (isLeaf(tree)) return tree.id === targetId ? null : tree;
  const newChildren: PaneNode[] = [];
  for (const c of tree.children) {
    const r = removeLeaf(c, targetId);
    if (r !== null) newChildren.push(r);
  }
  if (newChildren.length === 0) return null;
  if (newChildren.length === 1) return newChildren[0];
  return { ...tree, children: newChildren };
}

export function nextLeafId(
  tree: PaneNode,
  currentId: PaneId,
  delta: 1 | -1,
): PaneId {
  const ids = leafIds(tree);
  if (ids.length === 0) return currentId;
  const idx = ids.indexOf(currentId);
  if (idx < 0) return ids[0];
  return ids[(idx + delta + ids.length) % ids.length];
}

// Closest neighbor of `leafId` within its enclosing split — prefer the
// next sibling, fall back to the previous. Used to pick the new focus
// when a pane closes (so focus stays in the same neighborhood instead of
// snapping to the first pane in the tree).
export function siblingLeafOf(tree: PaneNode, leafId: PaneId): PaneId | null {
  if (isLeaf(tree)) return null;
  for (let i = 0; i < tree.children.length; i++) {
    const c = tree.children[i];
    if (isLeaf(c) && c.id === leafId) {
      const sibling = tree.children[i + 1] ?? tree.children[i - 1];
      if (!sibling) return null;
      return leafIds(sibling)[0] ?? null;
    }
  }
  for (const c of tree.children) {
    if (!isLeaf(c)) {
      const r = siblingLeafOf(c, leafId);
      if (r !== null) return r;
    }
  }
  return null;
}

export function hasLeaf(tree: PaneNode, id: PaneId): boolean {
  return leafIds(tree).includes(id);
}

type PaneRect = {
  id: PaneId;
  x: number;
  y: number;
  width: number;
  height: number;
};

function paneRects(
  node: PaneNode,
  x = 0,
  y = 0,
  width = 1,
  height = 1,
): PaneRect[] {
  if (isLeaf(node)) return [{ id: node.id, x, y, width, height }];
  const count = node.children.length;
  return node.children.flatMap((child, index) =>
    node.dir === "row"
      ? paneRects(child, x + (width * index) / count, y, width / count, height)
      : paneRects(
          child,
          x,
          y + (height * index) / count,
          width,
          height / count,
        ),
  );
}

function directionalTarget(
  rects: PaneRect[],
  active: PaneRect,
  direction: PaneDirection,
): PaneId | null {
  const horizontal = direction === "left" || direction === "right";
  const forward = direction === "right" || direction === "down";
  const center = (r: PaneRect) =>
    horizontal ? r.x + r.width / 2 : r.y + r.height / 2;
  const crossCenter = (r: PaneRect) =>
    horizontal ? r.y + r.height / 2 : r.x + r.width / 2;
  const crossStart = (r: PaneRect) => (horizontal ? r.y : r.x);
  const crossEnd = (r: PaneRect) =>
    horizontal ? r.y + r.height : r.x + r.width;
  const overlaps = (r: PaneRect) =>
    crossStart(r) < crossEnd(active) && crossEnd(r) > crossStart(active);
  const others = rects.filter((r) => r.id !== active.id && overlaps(r));
  if (others.length === 0) return null;

  const ahead = others.filter((r) =>
    forward ? center(r) > center(active) : center(r) < center(active),
  );
  const candidates = ahead.length > 0 ? ahead : others;
  candidates.sort((a, b) => {
    const axisA =
      ahead.length > 0
        ? Math.abs(center(a) - center(active))
        : forward
          ? center(a)
          : -center(a);
    const axisB =
      ahead.length > 0
        ? Math.abs(center(b) - center(active))
        : forward
          ? center(b)
          : -center(b);
    return (
      axisA - axisB ||
      Math.abs(crossCenter(a) - crossCenter(active)) -
        Math.abs(crossCenter(b) - crossCenter(active))
    );
  });
  return candidates[0]?.id ?? null;
}

function findLeaf(
  node: PaneNode,
  id: PaneId,
): Extract<PaneNode, { kind: "leaf" }> | null {
  if (isLeaf(node)) return node.id === id ? node : null;
  for (const child of node.children) {
    const found = findLeaf(child, id);
    if (found) return found;
  }
  return null;
}

function swapLeaves(
  node: PaneNode,
  first: Extract<PaneNode, { kind: "leaf" }>,
  second: Extract<PaneNode, { kind: "leaf" }>,
): PaneNode {
  if (isLeaf(node)) {
    const slotId = node.slotId ?? node.id;
    if (node.id === first.id) return { ...second, slotId };
    if (node.id === second.id) return { ...first, slotId };
    return node;
  }
  return {
    ...node,
    children: node.children.map((child) => swapLeaves(child, first, second)),
  };
}

function rectsFromBounds(bounds: PaneBounds[]): PaneRect[] {
  return bounds
    .filter((rect) => rect.right > rect.left && rect.bottom > rect.top)
    .map((rect) => ({
      id: rect.id,
      x: rect.left,
      y: rect.top,
      width: rect.right - rect.left,
      height: rect.bottom - rect.top,
    }));
}

export function swapLeafInDirection(
  tree: PaneNode,
  activeId: PaneId,
  direction: PaneDirection,
  liveBounds?: PaneBounds[],
): PaneNode {
  const liveRects = liveBounds ? rectsFromBounds(liveBounds) : [];
  const liveIds = new Set(liveRects.map((rect) => rect.id));
  const hasCompleteLiveLayout = leafIds(tree).every((id) => liveIds.has(id));
  const rects = hasCompleteLiveLayout ? liveRects : paneRects(tree);
  const active = rects.find((rect) => rect.id === activeId);
  if (!active || rects.length < 2) return tree;
  const targetId = directionalTarget(rects, active, direction);
  if (targetId === null) return tree;
  const first = findLeaf(tree, activeId);
  const second = findLeaf(tree, targetId);
  return first && second ? swapLeaves(tree, first, second) : tree;
}

/** New tmux-session identity for a leaf (uuid; aba.rs drops anything else). */
export function newLeafKey(): string {
  return crypto.randomUUID();
}

export function findLeafAba(n: PaneNode, id: PaneId): string | undefined {
  if (isLeaf(n)) return n.id === id ? n.aba : undefined;
  for (const c of n.children) {
    const found = findLeafAba(c, id);
    if (found !== undefined) return found;
  }
  return undefined;
}

/** Every leaf with an aba key, in tree order. */
export function collectLeafAbas(
  n: PaneNode,
): Array<{ leafId: PaneId; aba: string }> {
  if (isLeaf(n)) {
    return n.aba !== undefined ? [{ leafId: n.id, aba: n.aba }] : [];
  }
  return n.children.flatMap(collectLeafAbas);
}

/** Give a keyless leaf its identity (existing keys are kept untouched). */
export function ensureLeafAba(n: PaneNode, id: PaneId): { tree: PaneNode; aba: string } {
  const existing = findLeafAba(n, id);
  if (existing !== undefined) return { tree: n, aba: existing };
  const aba = newLeafKey();
  return { tree: setLeafAba(n, id, aba), aba };
}

/** Keys for every keyless leaf of a tree (new splits, agent grids, older
 * saved states): identity-preserving, so callers can apply it everywhere. */
export function ensureAllLeafAbas(n: PaneNode): PaneNode {
  if (isLeaf(n)) {
    return n.aba !== undefined ? n : { ...n, aba: newLeafKey() };
  }
  let changed = false;
  const next = n.children.map((c) => {
    const u = ensureAllLeafAbas(c);
    if (u !== c) changed = true;
    return u;
  });
  return changed ? { ...n, children: next } : n;
}

export function setLeafAba(n: PaneNode, id: PaneId, aba: string | null): PaneNode {
  if (isLeaf(n)) {
    if (n.id !== id) return n;
    if (aba === null) {
      if (n.aba === undefined) return n;
      const { aba: _dropped, ...rest } = n;
      return rest;
    }
    if (n.aba === aba) return n;
    return { ...n, aba };
  }
  let changed = false;
  const next = n.children.map((c) => {
    const u = setLeafAba(c, id, aba);
    if (u !== c) changed = true;
    return u;
  });
  return changed ? { ...n, children: next } : n;
}

// leafId -> aba, refreshed from the live tabs on every render: pty_open needs
// the key at spawn time and the session code only has the leafId.
const abaByLeafId = new Map<PaneId, string>();

export function indexLeafAbas(tabs: ReadonlyArray<unknown>): void {
  const next = new Map<PaneId, string>();
  for (const t of tabs as Array<{ kind?: string; paneTree?: PaneNode }>) {
    if (t?.kind !== "terminal" || !t.paneTree) continue;
    for (const { leafId, aba } of collectLeafAbas(t.paneTree)) {
      next.set(leafId, aba);
    }
  }
  abaByLeafId.clear();
  for (const [k, v] of next) abaByLeafId.set(k, v);
}

/** The leaf's tmux identity for pty_open, or null (plain shell spawn). */
export function peekLeafAba(leafId: PaneId): string | null {
  return abaByLeafId.get(leafId) ?? null;
}
