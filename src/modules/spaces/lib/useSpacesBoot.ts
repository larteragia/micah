import { native } from "@/modules/ai/lib/native";
import { usePreferencesStore } from "@/modules/settings/preferences";
import type { Tab } from "@/modules/tabs";
import { DEFAULT_SPACE_ID } from "@/modules/tabs/lib/useTabs";
import { isLeaf, type PaneNode } from "@/modules/terminal/lib/panes";
import { parseWorkspaceScopeKey, type WorkspaceEnv } from "@/modules/workspace";
import { useEffect, useRef } from "react";
import { activeSpaceEnv, freshTabCwd } from "./activeSpace";
import {
  consultarAbaStatus,
  separarDuplicatas,
} from "./duplicatasBoot";
import { prepareClaudeResumes } from "./claudeResumeBoot";
import {
  freshTerminalTab,
  hydrateTabs,
  pickRestoredActiveTab,
} from "./serialize";
import { loadAll, type SpaceMeta, saveActiveId, saveSpacesList } from "./store";
import { useSpaces } from "./useSpaces";

type Params = {
  ready: boolean;
  launchCwd: string | null;
  home: string | null;
  allocId: () => number;
  replaceTabs: (tabs: Tab[], activeId: number) => void;
  markBooted: () => void;
  setActiveSpaceForNewTabs: (id: string) => void;
  adoptWorkspaceEnv: (env: WorkspaceEnv) => Promise<string | null>;
};

function uniqueCwds(tabs: Tab[]): string[] {
  const set = new Set<string>();
  const walk = (n: PaneNode) => {
    if (isLeaf(n)) {
      if (n.cwd) set.add(n.cwd);
      return;
    }
    for (const c of n.children) walk(c);
  };
  for (const t of tabs) if (t.kind === "terminal") walk(t.paneTree);
  return [...set];
}

export function useSpacesBoot({
  ready,
  launchCwd,
  home,
  allocId,
  replaceTabs,
  markBooted,
  setActiveSpaceForNewTabs,
  adoptWorkspaceEnv,
}: Params) {
  const done = useRef(false);

  useEffect(() => {
    if (!ready || done.current) return;
    done.current = true;

    void (async () => {
      try {
        const { spaces, activeId, states } = await loadAll();

        if (spaces.length === 0) {
          const root = launchCwd ?? home ?? null;
          // Hydrate prefs before reading the saved workspace env.
          await usePreferencesStore
            .getState()
            .init()
            .catch(() => {});
          const meta: SpaceMeta = {
            id: DEFAULT_SPACE_ID,
            name: "Default",
            root,
            env: parseWorkspaceScopeKey(
              usePreferencesStore.getState().defaultWorkspaceEnv,
            ),
            createdAt: Date.now(),
            updatedAt: Date.now(),
          };
          await saveSpacesList([meta]);
          await saveActiveId(DEFAULT_SPACE_ID);
          setActiveSpaceForNewTabs(DEFAULT_SPACE_ID);
          useSpaces.getState().hydrate([meta], DEFAULT_SPACE_ID);
          return;
        }

        const restored: Tab[] = [];
        for (const space of spaces) {
          const st = states.get(space.id);
          if (!st) continue;
          restored.push(...hydrateTabs(st.tabs, space.id, allocId));
        }

        const active =
          activeId && spaces.some((s) => s.id === activeId)
            ? activeId
            : spaces[0].id;
        setActiveSpaceForNewTabs(active);

        // Apply the space's env+home before the fresh-tab fallback and spawns
        // below; env is set synchronously so cwd resolution picks WSL vs local.
        const env = activeSpaceEnv(spaces, active);
        const restoredHome = await adoptWorkspaceEnv(env);

        // The active space must never be empty, else the center shows nothing.
        if (
          !restored.some(
            (t) => t.spaceId === active,
          )
        ) {
          const cwd = freshTabCwd(env, restoredHome, launchCwd, home);
          restored.push(freshTerminalTab(active, cwd, allocId));
        }

        await Promise.allSettled(
          uniqueCwds(restored).map((cwd) => native.workspaceAuthorize(cwd)),
        );

        // Duplicates of the saved state settle before anything resumes: the
        // loser's anchor is dropped, so the conversation enters the resume
        // queue once. It runs with the resume preference off too, and the
        // 4 s ceiling of the backend question is the longest it can hold
        // the boot.
        let tabsToMount = restored;
        try {
          tabsToMount = (
            await separarDuplicatas(restored, consultarAbaStatus)
          ).tabs;
        } catch (e) {
          console.warn("[micah] duplicate sessions boot failed:", e);
        }

        // Prune dead Claude anchors and queue live ones for injection on
        // first activation. Pref off degrades to today's shell-only restore.
        await usePreferencesStore
          .getState()
          .init()
          .catch(() => {});
        if (usePreferencesStore.getState().resumeClaudeTabs) {
          try {
            tabsToMount = await prepareClaudeResumes(tabsToMount, home, (id) => {
              const env = spaces.find((s) => s.id === id)?.env;
              return !env || env.kind === "local";
            });
          } catch (e) {
            console.warn("[micah] claude resume prep failed:", e);
          }
        }

        const initialActiveIndex: Record<string, number> = {};
        for (const [id, st] of states) initialActiveIndex[id] = st.activeTabIndex;
        useSpaces.getState().hydrate(spaces, active, initialActiveIndex);

        const st = states.get(active);
        const activeTab =
          pickRestoredActiveTab(tabsToMount, active, st?.activeTabIndex) ??
          tabsToMount[0];
        replaceTabs(tabsToMount, activeTab.id);
      } catch (e) {
        console.error("[micah] spaces boot failed:", e);
      } finally {
        markBooted();
      }
    })();
  }, [
    ready,
    launchCwd,
    home,
    allocId,
    replaceTabs,
    markBooted,
    setActiveSpaceForNewTabs,
    adoptWorkspaceEnv,
  ]);
}
