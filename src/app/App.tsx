import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "@/components/ui/resizable";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { consumeLaunchFiles, getLaunchDir } from "@/lib/launchDir";
import { isMarkdownPath } from "@/lib/utils";
import { quoteShellArg } from "@/lib/shellQuote";
import { usePresence } from "@/lib/usePresence";
import { useZoom } from "@/lib/useZoom";
import {
  type AgentLaunchRequest,
  AgentNotificationsBridge,
  findAgentLauncher,
  nextAttentionTarget,
  validateAgentLaunchCommand,
} from "@/modules/agents";
import {
  AgentRunBridge,
  AiMiniWindow,
  LocalAgentNotificationsBridge,
  SelectionAskAi,
  useAiBootstrap,
  useAiLiveBridge,
  useChatStore,
  useSelectionAskAi,
} from "@/modules/ai";
import { AiComposerProvider } from "@/modules/ai/lib/composer";
import { native } from "@/modules/ai/lib/native";
import { CommandPalette, createCommandItems } from "@/modules/command-palette";
import { useControlBridge } from "@/modules/control";
import {
  type EditorPaneHandle,
  NewEditorDialog,
  useApplyEditorFontSize,
  useEditorFileSync,
} from "@/modules/editor";
import { FileExplorer, type FileExplorerHandle } from "@/modules/explorer";
import { openNewWindow } from "@/modules/window/openNewWindow";
import type { GitHistorySearchHandle } from "@/modules/git-history";
import {
  Header,
  type SearchInlineHandle,
  type SearchTarget,
} from "@/modules/header";
import { setLspNavigator } from "@/modules/lsp";
import { useProjetosAbertos } from "@/modules/media/lib/projetos";
import type { PreviewPaneHandle } from "@/modules/preview";
import { openSettingsWindow } from "@/modules/settings/openSettingsWindow";
import { isBridgeAddress } from "@/modules/ponte";
import { usePreferencesStore } from "@/modules/settings/preferences";
import {
  shouldDisablePaneSwapShortcut,
  type ShortcutHandlers,
  type ShortcutId,
  useGlobalShortcuts,
} from "@/modules/shortcuts";
import {
  AI_WORK_MAX_WIDTH,
  AI_WORK_MIN_WIDTH,
  AiWorkArea,
  AiWorkTab,
  MediaWorkArea,
  type TabScope,
  useAiWorkPanel,
} from "@/modules/ai-work";
import {
  mirrorRuns,
  noticeOf,
  scopeTabId as pickScopeTabId,
  scopeTabName,
} from "@/modules/ai-work/lib/sessionPick";
import {
  initRequestGates,
  useCienciaDaEntrega,
} from "@/modules/ai-work/lib/requestGates";
import { initAtencao } from "@/modules/ai-work/lib/atencao";
import { useTabWatch, watchedTabs } from "@/modules/ai-work/lib/tabWatch";
import {
  SIDEBAR_MAX_WIDTH,
  SIDEBAR_MIN_WIDTH,
  SidebarRail,
  TabsPanel,
  useSidebarPanel,
} from "@/modules/sidebar";
import {
  SourceControlPanel,
  useRepositoryTargeting,
  useSourceControlContext,
} from "@/modules/source-control";
import {
  SpaceSwitcher,
  useSpacePersistence,
  useSpaces,
  useSpacesBoot,
} from "@/modules/spaces";
import { StatusBar } from "@/modules/statusbar";
import {
  TabSwitcherHud,
  abaAfterExit,
  useAbaAutoresume,
  useAbaSync,
  useTabSwitcher,
  useTabs,
  useWindowTitle,
  useWorkspaceCwd,
} from "@/modules/tabs";
import { DEFAULT_SPACE_ID } from "@/modules/tabs/lib/useTabs";
import { liveLeaves, liveSessionOf } from "@/modules/tabs/lib/liveSessions";
import { ownerOf } from "@/modules/tabs/lib/sessionOwner";
import type { SessionClaim } from "@/modules/tabs/lib/sessionOwner";
import {
  dropRecomecando,
  dropRecomecandoVivos,
  isRecomecando,
  noteRecomecando,
  recomecarErroOf,
  recomecandoVersion,
  subscribeRecomecando,
} from "@/modules/spaces/lib/claudeResumeBoot";
import { IS_LINUX } from "@/lib/platform";
import { warmLeafSession } from "@/modules/terminal/lib/useTerminalSession";
import {
  clearFocusedTerminal,
  collectLeafResumes,
  disposeSession,
  findLeafAba,
  findLeafCwd,
  findLeafResume,
  hasLeaf,
  leafHasForegroundProcess,
  leafIds,
  navigateFocusedBlocks,
  ptyIdForLeaf,
  type PaneBounds,
  type TerminalPaneHandle,
  useAgentActivityStore,
  useTerminalFileDrop,
  whenSessionReady,
  injectGridNotice,
  writeToSession,
} from "@/modules/terminal";
import { ThemeProvider, useThemeFileEditing } from "@/modules/theme";
import { UpdaterDialog } from "@/modules/updater";
import {
  useWorkspaceEnvStore,
  workspaceScopeKey,
  type WorkspaceEnv,
} from "@/modules/workspace";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type { SearchAddon } from "@xterm/addon-search";
import type { PanelImperativeHandle as ImperativePanelHandle } from "react-resizable-panels";
import { toast } from "sonner";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { CloseDialogs } from "./components/CloseDialogs";
import {
  TOGGLE_BLOCK_INPUT_EVENT,
  WorkspaceInputBar,
} from "./components/WorkspaceInputBar";
import { WorkspaceSurface } from "./components/WorkspaceSurface";
import { useAppCloseGuard } from "./hooks/useAppCloseGuard";
import { useTabCloseGuards } from "./hooks/useTabCloseGuards";
import { useWorkspaceSwitcher } from "./hooks/useWorkspaceSwitcher";
import { WindowResizeHandles } from "@/modules/window/WindowResizeHandles";

/**
 * The short phrase for what the backend's new-conversation shepherd ended
 * with (L2): nothing was typed, the link stays, the button is back. `typed`
 * never reaches here — that is the one answer that erases the link.
 */
function fraseRecomecar(state: string): string {
  switch (state) {
    case "busy":
      return "o terminal está ocupado; nada foi digitado";
    case "skipped":
      return "nada foi digitado: o banco desta conversa não pôde ser aberto aqui";
    case "no-session":
      return "a sessão deste painel não foi encontrada";
    case "already":
      return "outra retomada está em andamento neste painel";
    case "no-cli":
      return "o claude novo não apareceu no terminal";
    default:
      return "o micah interno não soube dizer o que houve";
  }
}

export default function App() {
  const {
    tabs,
    activeId,
    setActiveId,
    allocId,
    booted,
    replaceTabs,
    moveTabToSpace,
    reorderTab,
    reorderTabByGap,
    newTabInSpace,
    removeTabsForSpace,
    markBooted,
    setActiveSpaceForNewTabs,
    newTab,
    newBlockTab,
    newAgentTab,
    newAgentGroupTab,
    newPrivateTab,
    openFileTab,
    pinTab,
    newPreviewTab,
    newMediaTab,
    newMarkdownTab,
    setMarkdownView,
    setOverrideLanguage,
    openAiDiffTab,
    closeAiDiffTab,
    openGitDiffTab,
    openCommitHistoryTab,
    openCommitFileDiffTab,
    closeTab,
    updateTab,
    selectByIndex,
    setLeafCwd,
    claimSession,
    claudeGone,
    recomecar,
    focusPane,
    focusNextPaneInTab,
    swapActivePaneInDirection,
    splitActivePane,
    closeActivePane,
    closePaneByLeaf,
    resetWorkspace,
  } = useTabs(getLaunchDir() ? { cwd: getLaunchDir() } : undefined);

  // Mirror `tabs` into a ref so callbacks scheduled with `setTimeout`
  // (e.g. cdInNewTab) read the latest pane state instead of a stale closure.
  const tabsRef = useRef(tabs);
  const activeIdRef = useRef(activeId);

  const activeTerminalTab = useMemo(() => {
    const t = tabs.find((x) => x.id === activeId);
    return t && t.kind === "terminal" ? t : null;
  }, [tabs, activeId]);
  const activeLeafId = activeTerminalTab?.activeLeafId ?? null;

  const searchAddons = useRef<Map<number, SearchAddon>>(new Map());
  const [activeSearchAddon, setActiveSearchAddon] =
    useState<SearchAddon | null>(null);
  const searchInlineRef = useRef<SearchInlineHandle | null>(null);
  const terminalRefs = useRef<Map<number, TerminalPaneHandle>>(new Map());
  const editorRefs = useRef<Map<number, EditorPaneHandle>>(new Map());
  // Declared up here with the ref it pairs with: opening a file has to be able
  // to queue "focus me once you mount", and the open handlers live above the
  // navigation helpers.
  const pendingEditorNavigation = useRef<
    Map<number, { line?: number; focus: boolean }>
  >(new Map());
  const previewRefs = useRef<Map<number, PreviewPaneHandle>>(new Map());
  const [activeEditorHandle, setActiveEditorHandle] =
    useState<EditorPaneHandle | null>(null);
  const [gitHistoryHandle, setGitHistoryHandle] =
    useState<GitHistorySearchHandle | null>(null);
  const { zoomIn, zoomOut, zoomReset } = useZoom();
  useApplyEditorFontSize();
  const terminalPathDropTarget = useTerminalFileDrop();
  const explorerRef = useRef<FileExplorerHandle>(null);

  // Drives session disposal off the pane tree, not React lifecycles —
  // split/unsplit re-mount components but the leaf is still live.
  const liveLeavesRef = useRef<Set<number>>(new Set());

  const clearWorkspaceState = useCallback(() => {
    for (const id of liveLeavesRef.current) disposeSession(id);
    searchAddons.current.clear();
    terminalRefs.current.clear();
    editorRefs.current.clear();
    previewRefs.current.clear();
    setActiveSearchAddon(null);
    setActiveEditorHandle(null);
  }, []);

  const workspaceEnv = useWorkspaceEnvStore((s) => s.env);
  const setWorkspaceEnv = useWorkspaceEnvStore((s) => s.setEnv);
  const {
    home,
    launchCwd,
    launchCwdResolved,
    switchWorkspace,
    adoptWorkspaceEnv,
  } = useWorkspaceSwitcher({
    tabsRef,
    workspaceEnv,
    setWorkspaceEnv,
    resetWorkspace,
    clearWorkspaceState,
  });

  const activeSpaceId = useSpaces((s) => s.activeId);
  const spacesHydrated = useSpaces((s) => s.hydrated);
  const spacesList = useSpaces((s) => s.spaces);
  const activeSpaceIdRef = useRef(activeSpaceId);
  useLayoutEffect(() => {
    tabsRef.current = tabs;
    activeIdRef.current = activeId;
    activeSpaceIdRef.current = activeSpaceId;
  }, [tabs, activeId, activeSpaceId]);
  const sourceControlSpaceId = activeSpaceId ?? DEFAULT_SPACE_ID;

  const handleWorkspaceChange = useCallback(
    async (env: WorkspaceEnv) => {
      const switched = await switchWorkspace(env);
      if (switched && activeSpaceId) {
        useSpaces.getState().setEnv(activeSpaceId, env);
      }
    },
    [switchWorkspace, activeSpaceId],
  );

  useSpacesBoot({
    ready: launchCwdResolved,
    launchCwd,
    home,
    allocId,
    replaceTabs,
    markBooted,
    setActiveSpaceForNewTabs,
    adoptWorkspaceEnv,
  });

  useProjetosAbertos(tabs, updateTab);

  const saveTabsNow = useSpacePersistence({
    tabs,
    activeId,
    activeSpaceId: activeSpaceId ?? DEFAULT_SPACE_ID,
    enabled: spacesHydrated,
  });

  useAbaAutoresume(tabs);

  // tmux-backed panes get their cwd and their claude from the backend (the
  // shell's OSC signals never cross the tmux boundary); the binding itself
  // goes through the owner rule, via the two callbacks of useTabs.
  const abaSyncApply = useMemo(
    () => ({
      setLeafCwd: (leafId: number, cwd: string) => setLeafCwd(leafId, cwd),
      claimSession: (claim: SessionClaim) => claimSession(claim),
      claudeGone: (leafId: number) => claudeGone(leafId),
    }),
    [setLeafCwd, claimSession, claudeGone],
  );
  useAbaSync(tabs, abaSyncApply);

  const prevSpaceRef = useRef(activeSpaceId);
  useEffect(() => {
    if (!spacesHydrated || !activeSpaceId) return;
    setActiveSpaceForNewTabs(activeSpaceId);
    const prev = prevSpaceRef.current;
    prevSpaceRef.current = activeSpaceId;
    if (prev === null || prev === activeSpaceId) return;
    const meta = useSpaces
      .getState()
      .spaces.find((s) => s.id === activeSpaceId);
    if (meta) void adoptWorkspaceEnv(meta.env);
    const inSpace = tabsRef.current.filter((t) => t.spaceId === activeSpaceId);
    if (inSpace.length === 0) return;
    // Keep the active tab if it already belongs to the newly active space (a
    // cross-space jump set it explicitly); else fall to the space's last tab.
    if (inSpace.some((t) => t.id === activeId)) return;
    setActiveId(inSpace[inSpace.length - 1].id);
  }, [
    activeSpaceId,
    activeId,
    spacesHydrated,
    setActiveSpaceForNewTabs,
    setActiveId,
    adoptWorkspaceEnv,
  ]);

  const [switcherOpen, setSwitcherOpen] = useState(false);

  const spaceTabs = useMemo(
    () => tabs.filter((t) => t.spaceId === (activeSpaceId ?? DEFAULT_SPACE_ID)),
    [tabs, activeSpaceId],
  );

  const {
    sidebarRef,
    sidebarWidthRef,
    sidebarView,
    initialSidebarCollapsed,
    persistSidebarView,
    persistSidebarCollapsed,
    toggleSidebar,
    cycleSidebarView,
    openSidebarView,
    persistSidebarWidth,
    toggleExplorerFocus,
  } = useSidebarPanel(explorerRef);

  // The left panel has one surface, AI at Work, so it only needs to know
  // whether it is showing.
  const aiWorkPanel = useAiWorkPanel();
  const aiWorkPanelRef = useRef<ImperativePanelHandle>(null);
  const toggleAiWorkPanel = useCallback(() => {
    aiWorkPanel.setOpen(!aiWorkPanel.open);
  }, [aiWorkPanel.open, aiWorkPanel.setOpen]);
  // Selecting the tab always selects and shows: folding the panel away on a
  // second click would read as a dead button.
  const showAiWorkPanel = useCallback(() => {
    aiWorkPanel.setOpen(true);
  }, [aiWorkPanel.setOpen]);

  const [newEditorOpen, setNewEditorOpen] = useState(false);
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [paletteInitialMode, setPaletteInitialMode] = useState<
    "commands" | "content"
  >("commands");
  const openCommandPalette = useCallback(
    (mode: "commands" | "content" = "commands") => {
      setPaletteInitialMode(mode);
      setCommandPaletteOpen(true);
    },
    [],
  );
  const miniOpen = useChatStore((s) => s.mini.open);
  const miniPresence = usePresence(miniOpen, 200);
  const openMini = useChatStore((s) => s.openMini);
  const toggleMini = useChatStore((s) => s.toggleMini);
  const focusInput = useChatStore((s) => s.focusInput);
  const openPanel = useChatStore((s) => s.openPanel);
  const panelOpen = useChatStore((s) => s.panelOpen);
  const setLive = useChatStore((s) => s.setLive);
  const respondToApproval = useChatStore((s) => s.respondToApproval);

  const { hasComposer, keysLoaded } = useAiBootstrap();

  const activeTab = tabs.find((t) => t.id === activeId);
  const isTerminalTab = activeTab?.kind === "terminal";
  const activeMediaTab = activeTab?.kind === "media" ? activeTab : null;
  const isBlockTab = activeTerminalTab?.blocks === true;
  const isEditorTab = activeTab?.kind === "editor";
  const isGitHistoryTab = activeTab?.kind === "git-history";

  useEditorFileSync({ tabs, tabsRef, editorRefs });
  useThemeFileEditing({ tabsRef, openFileTab });

  const { explorerRoot, inheritedCwdForNewTab, setExplorerRootOverride } =
    useWorkspaceCwd(activeTab, tabs, launchCwd ?? home);

  useWindowTitle(activeTab, explorerRoot);

  useEffect(() => {
    setActiveSearchAddon(
      activeLeafId !== null
        ? (searchAddons.current.get(activeLeafId) ?? null)
        : null,
    );
    setActiveEditorHandle(editorRefs.current.get(activeId) ?? null);
  }, [activeId, activeLeafId]);

  const handleSearchReady = useCallback(
    (leafId: number, addon: SearchAddon) => {
      searchAddons.current.set(leafId, addon);
      if (leafId === activeLeafId) setActiveSearchAddon(addon);
    },
    [activeLeafId],
  );

  const disposeTab = useCallback(
    (id: number) => {
      // Terminal-leaf-keyed maps (terminalRefs/searchAddons) are pruned by
      // the effect below as the pane tree changes; only the tab-id-keyed
      // handles need explicit cleanup here.
      editorRefs.current.delete(id);
      previewRefs.current.delete(id);
      closeTab(id);
    },
    [closeTab],
  );

  const {
    pendingCloseTab,
    pendingTerminalCloseTab,
    pendingDeleteTabs,
    handleClose,
    confirmClose,
    cancelClose,
    confirmTerminalClose,
    cancelTerminalClose,
    confirmDeleteClose,
    cancelDeleteClose,
    handlePathDeleted,
  } = useTabCloseGuards({ tabs, disposeTab });

  const { pendingAppClose, confirmAppClose, cancelAppClose } = useAppCloseGuard(
    tabsRef,
    saveTabsNow,
  );

  useEffect(() => {
    const live = new Set<number>();
    for (const t of tabs) {
      if (t.kind === "terminal") {
        for (const id of leafIds(t.paneTree)) live.add(id);
      }
    }
    for (const id of liveLeavesRef.current) {
      if (!live.has(id)) disposeSession(id);
    }
    liveLeavesRef.current = live;
    for (const k of [...terminalRefs.current.keys()])
      if (!live.has(k)) terminalRefs.current.delete(k);
    for (const k of [...searchAddons.current.keys()])
      if (!live.has(k)) searchAddons.current.delete(k);
  }, [tabs]);

  useEffect(() => {
    const tab = tabsRef.current.find((t) => t.id === activeId);
    if (tab?.kind !== "terminal") return;
    const ptyIds = leafIds(tab.paneTree).flatMap((leafId) => {
      const ptyId = ptyIdForLeaf(leafId);
      return ptyId === null ? [] : [ptyId];
    });
    useAgentActivityStore.getState().acknowledgeAttention(ptyIds);
  }, [activeId]);

  // Most-recently-used tab ids, most recent first, pruned to live tabs. Drives
  // the Ctrl+Tab quick switcher so it cycles by recency, not strip order.
  const mruRef = useRef<number[]>([activeId]);
  useEffect(() => {
    mruRef.current = [
      activeId,
      ...mruRef.current.filter((id) => id !== activeId),
    ];
  }, [activeId]);
  useEffect(() => {
    const live = new Set(tabs.map((t) => t.id));
    mruRef.current = mruRef.current.filter((id) => live.has(id));
  }, [tabs]);

  const getSwitcherOrder = useCallback(() => {
    const space = activeSpaceId ?? DEFAULT_SPACE_ID;
    const inSpace = tabsRef.current
      .filter((t) => t.spaceId === space)
      .map((t) => t.id);
    const present = new Set(inSpace);
    const ordered = mruRef.current.filter((id) => present.has(id));
    for (const id of inSpace) if (!ordered.includes(id)) ordered.push(id);
    return [activeId, ...ordered.filter((id) => id !== activeId)];
  }, [activeId, activeSpaceId]);

  const { state: switcherState, step: stepSwitcher } = useTabSwitcher({
    getOrder: getSwitcherOrder,
    onCommit: (id) => {
      if (tabsRef.current.some((t) => t.id === id)) setActiveId(id);
    },
  });

  const cycleSpace = useCallback((delta: 1 | -1) => {
    const { spaces, activeId: sid, setActive } = useSpaces.getState();
    if (spaces.length < 2) return;
    const idx = spaces.findIndex((s) => s.id === sid);
    const next = (idx + delta + spaces.length) % spaces.length;
    setActive(spaces[next].id);
  }, []);

  const captureActiveSelection = useCallback((): string | null => {
    const t = tabs.find((x) => x.id === activeId);
    if (!t) return null;
    if (t.kind === "terminal") {
      const lid = t.activeLeafId;
      return terminalRefs.current.get(lid)?.getSelection() ?? null;
    }
    if (t.kind === "editor") {
      return editorRefs.current.get(activeId)?.getSelection() ?? null;
    }
    return null;
  }, [tabs, activeId]);

  const togglePanelAndFocus = useCallback(() => {
    if (!hasComposer) {
      void openSettingsWindow("models");
      return;
    }
    if (panelOpen) {
      useChatStore.getState().closePanel();
    } else {
      openPanel();
      focusInput(null);
    }
  }, [hasComposer, panelOpen, openPanel, focusInput]);

  const attachSelection = useChatStore((s) => s.attachSelection);

  const handleAttachFileToAgent = useCallback(
    (path: string) => {
      if (!hasComposer) {
        void openSettingsWindow("models");
        return;
      }
      // Dispatch a window event the composer listens for. Same pattern as
      // selections — keeps file-explorer decoupled from the AI module.
      window.dispatchEvent(
        new CustomEvent<string>("micah:ai-attach-file", { detail: path }),
      );
      openPanel();
      focusInput(null);
    },
    [hasComposer, openPanel, focusInput],
  );

  const askFromSelection = useCallback(() => {
    if (!hasComposer) {
      void openSettingsWindow("models");
      return;
    }
    const selection = captureActiveSelection();
    if (!selection || !selection.trim()) {
      focusInput(null);
      return;
    }
    const source: "terminal" | "editor" =
      activeTab?.kind === "editor" ? "editor" : "terminal";
    attachSelection(selection, source);
  }, [
    hasComposer,
    captureActiveSelection,
    focusInput,
    attachSelection,
    activeTab,
  ]);

  const { askPopup, setAskPopup, onAskFromSelection } = useSelectionAskAi({
    captureActiveSelection,
    askFromSelection,
  });
  const askPresence = usePresence(Boolean(askPopup), 120);

  const openNewTab = useCallback(() => {
    newTab(inheritedCwdForNewTab());
  }, [newTab, inheritedCwdForNewTab]);

  const openNewPrivateTab = useCallback(() => {
    newPrivateTab(inheritedCwdForNewTab());
  }, [newPrivateTab, inheritedCwdForNewTab]);

  const openNewBlockTab = useCallback(() => {
    newBlockTab(inheritedCwdForNewTab());
  }, [newBlockTab, inheritedCwdForNewTab]);

  const launchAgentGroup = useCallback(
    (request: AgentLaunchRequest) => {
      const command = validateAgentLaunchCommand(request.command);
      if (!command.ok) return;
      const launcher = findAgentLauncher(request.agent);
      const title =
        request.instances === 1
          ? launcher.label
          : `${launcher.label} × ${request.instances}`;
      const { leafIds: agentLeafIds } = newAgentGroupTab(
        inheritedCwdForNewTab(),
        title,
        request.instances,
      );
      const hooksReady = launcher.supportsHooks
        ? invoke("agent_enable_hooks", {
            agent: request.agent,
          }).catch((error) => {
            console.warn(
              `[micah] could not enable ${request.agent} notifications:`,
              error,
            );
          })
        : Promise.resolve();

      for (const leafId of agentLeafIds) {
        void (async () => {
          await Promise.all([whenSessionReady(leafId), hooksReady]);
          if (!writeToSession(leafId, `${command.command}\r`)) {
            console.error(
              `[micah] agent terminal ${leafId} closed before launch`,
            );
          }
        })();
      }
    },
    [inheritedCwdForNewTab, newAgentGroupTab],
  );

  /**
   * Re-root the explorer at an arbitrary path — another folder, another
   * drive, the NAS. Authorization comes first: every fs command the tree and
   * the search run is gated by the workspace registry, and a root picked by
   * hand was never authorized by a terminal cwd. The canonical form the
   * registry answers with is what the tree gets, so separators and casing
   * cannot make the same folder look like two.
   */
  const navigateExplorerRoot = useCallback(
    (path: string) => {
      void (async () => {
        try {
          // Authorize by whatever the registry canonicalizes to, but keep the
          // PICKED spelling as the root. The canonical form of a mapped drive
          // is the UNC path (Z:/ becomes //host/share), which would rename the
          // header, break "up one level" at the share root, and make the same
          // folder exist under two spellings when the terminal cwd (Z:/...)
          // takes over again. The registry canonicalizes on both sides of
          // every check, so the two spellings authorize the same.
          await native.workspaceAuthorize(path);
          setExplorerRootOverride(path.replace(/\\/g, "/"));
        } catch (e) {
          toast.error(`Nao deu para abrir ${path}`, {
            description: String(e),
          });
        }
      })();
    },
    [setExplorerRootOverride],
  );

  const sendCd = useCallback(
    (path: string) => {
      if (activeLeafId === null) return;
      const term = terminalRefs.current.get(activeLeafId);
      if (!term) return;
      void (async () => {
        // A busy shell (running command, agent) can't take a cd — injecting
        // one would feed the text to the foreground process. Point the
        // explorer there instead; the next real cwd change supersedes it.
        if (await leafHasForegroundProcess(activeLeafId)) {
          setExplorerRootOverride(path);
          return;
        }
        term.write(`cd ${quoteShellArg(path)}\r`);
        term.focus();
      })();
    },
    [activeLeafId, setExplorerRootOverride],
  );

  const cdInNewTab = useCallback(
    (path: string) => {
      const tabId = newTab(path);
      setTimeout(() => {
        const tab = tabsRef.current.find((x) => x.id === tabId);
        if (!tab || tab.kind !== "terminal") return;
        const t = terminalRefs.current.get(tab.activeLeafId);
        if (!t) return;
        t.write(`cd ${quoteShellArg(path)}\r`);
        t.focus();
      }, 80);
    },
    [newTab],
  );

  // Files open in the workspace. Markdown opens in its rendered view with a
  // per-tab toggle to the raw editor; other files default to preview (pin
  // false), and explicit actions such as the context-menu "Open" pass pin true.
  const handleOpenFile = useCallback(
    (path: string, pin?: boolean) => {
      if (isMarkdownPath(path)) newMarkdownTab(path);
      else openFileTab(path, pin ?? false);
    },
    [newMarkdownTab, openFileTab],
  );

  // Files handed over by the OS ("Open With", argv, macOS open-files) are an
  // explicit request to see them, so they are pinned.
  const openLaunchFiles = useCallback(
    (paths: string[]) => {
      for (const path of paths) handleOpenFile(path, true);
    },
    [handleOpenFile],
  );

  // Warm start: the backend emits once the window already exists. Attach on
  // mount so an "Open With" that lands mid-restore isn't dropped — the backend
  // also seeds the drain-once state, so the boot drain below is the safety net.
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let disposed = false;
    (async () => {
      const off = await listen<string[]>("micah:open-file", (e) => {
        openLaunchFiles(e.payload);
      });
      if (disposed) off();
      else unlisten = off;
    })();
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [openLaunchFiles]);

  // Cold start: files arrive as CLI args (Linux/Windows) or the macOS open-files
  // event, and get_launch_files drains them once. Wait for `booted` — the spaces
  // restore ends in replaceTabs(), which overwrites the whole tab list and would
  // discard a launch tab opened before it, making the file flash open and vanish.
  // Booting first also lands the tab in the restored active space, and lets
  // openFileTab dedupe against a session that already had the file open.
  useEffect(() => {
    if (!booted) return;
    void (async () => {
      openLaunchFiles(await consumeLaunchFiles());
    })();
  }, [booted, openLaunchFiles]);

  const handlePathRenamed = useCallback(
    (from: string, to: string) => {
      for (const t of tabs) {
        if (t.kind !== "editor") continue;
        if (t.path === from) {
          const i = to.lastIndexOf("/");
          updateTab(t.id, { path: to, title: i === -1 ? to : to.slice(i + 1) });
        } else if (t.path.startsWith(`${from}/`)) {
          const suffix = t.path.slice(from.length);
          const newPath = `${to}${suffix}`;
          const i = newPath.lastIndexOf("/");
          updateTab(t.id, {
            path: newPath,
            title: i === -1 ? newPath : newPath.slice(i + 1),
          });
        }
      }
    },
    [tabs, updateTab],
  );

  const activeTerminalLeafCwd =
    activeTab?.kind === "terminal"
      ? (findLeafCwd(activeTab.paneTree, activeTab.activeLeafId) ??
        activeTab.cwd ??
        null)
      : null;

  const activeFilePath = (() => {
    if (activeTab?.kind === "editor") return activeTab.path;
    if (activeTab?.kind === "git-diff") {
      if (/^([A-Za-z]:|\/|\\)/.test(activeTab.path)) return activeTab.path;
      const root = activeTab.repoRoot.replace(/[\\/]+$/, "");
      const rel = activeTab.path.replace(/^[\\/]+/, "");
      return `${root}/${rel}`;
    }
    if (activeTab?.kind === "git-commit-file") {
      const root = activeTab.repoRoot.replace(/[\\/]+$/, "");
      const rel = activeTab.path.replace(/^[\\/]+/, "");
      return `${root}/${rel}`;
    }
    return null;
  })();
  const explorerActiveFilePath =
    activeTab?.kind === "editor" || activeTab?.kind === "markdown"
      ? activeTab.path
      : null;
  const isRepositoryContextCurrent = useCallback(
    (spaceId: string, workspaceKey: string) => {
      const currentSpaceId = useSpaces.getState().activeId ?? DEFAULT_SPACE_ID;
      const currentWorkspaceKey = workspaceScopeKey(
        useWorkspaceEnvStore.getState().env,
      );
      return spaceId === currentSpaceId && workspaceKey === currentWorkspaceKey;
    },
    [],
  );
  const openSourceControl = useCallback(() => {
    openSidebarView("source-control");
  }, [openSidebarView]);
  const {
    repositoryTarget: sourceControlRepositoryTarget,
    openInSourceControl: handleOpenRepositoryInSourceControl,
    openGitHistory: handleOpenGitHistoryForPath,
    followActiveContext: handleFollowRepositoryContext,
  } = useRepositoryTargeting({
    spaceId: sourceControlSpaceId,
    workspaceKey: workspaceScopeKey(workspaceEnv),
    isContextCurrent: isRepositoryContextCurrent,
    openSourceControl,
    openCommitHistoryTab,
  });
  const { sourceControl, toggleSourceControl, openGitGraphFromContext } =
    useSourceControlContext({
      activeTab,
      tabs,
      activeTerminalLeafCwd,
      explorerRoot,
      launchCwd,
      launchCwdResolved,
      home,
      sidebarView,
      repositoryTarget: sourceControlRepositoryTarget,
      cycleSidebarView,
      openCommitHistoryTab,
    });
  const explorerGitDecorations = usePreferencesStore(
    (s) => s.explorerGitDecorations,
  );

  const openPreviewTab = useCallback(
    (url: string) => {
      const id = newPreviewTab(url);
      // Focus the address bar if the URL is empty so the user can type.
      if (!url) {
        setTimeout(() => previewRefs.current.get(id)?.focusAddressBar(), 0);
      }
      return id;
    },
    [newPreviewTab],
  );

  const splitActivePaneInActiveTab = useCallback(
    (dir: "row" | "col") => {
      const t = tabsRef.current.find((x) => x.id === activeId);
      if (!t || t.kind !== "terminal") return;
      splitActivePane(activeId, dir);
    },
    [activeId, splitActivePane],
  );

  const livePaneBounds = useCallback((tabId: number): PaneBounds[] => {
    const tab = document.querySelector<HTMLElement>(
      `[data-terminal-tab="${tabId}"]`,
    );
    if (!tab) return [];
    return [...tab.querySelectorAll<HTMLElement>("[data-pane-leaf]")].flatMap(
      (element) => {
        const id = Number(element.dataset.paneLeaf);
        if (!Number.isFinite(id)) return [];
        const { left, right, top, bottom } = element.getBoundingClientRect();
        return [{ id, left, right, top, bottom }];
      },
    );
  }, []);

  const swapActivePane = useCallback(
    (direction: "left" | "right" | "up" | "down") => {
      swapActivePaneInDirection(activeId, direction, livePaneBounds(activeId));
    },
    [activeId, livePaneBounds, swapActivePaneInDirection],
  );

  // The tab AI at Work is about: the active tab while it is a terminal, and
  // the last terminal tab while a file tab is active, so clicking a title and
  // reading the file in the middle does not empty the panel. A media tab is
  // about its own project (MediaWorkArea), never about a terminal.
  const lastTerminalTabIdRef = useRef<number | null>(null);
  if (activeTerminalTab) lastTerminalTabIdRef.current = activeTerminalTab.id;
  const aiWorkTabId = pickScopeTabId(
    activeTab,
    lastTerminalTabIdRef.current,
    tabs,
  );

  // The watch of the other tabs' icons is mounted here, at the root: whatever
  // view the sidebar shows, and collapsed too, the sessions of the tabs the
  // panel is not reading are read for their glow. It takes the same tab the
  // panel takes, so the two never read one tab twice.
  const watched = useMemo(() => watchedTabs(spaceTabs), [spaceTabs]);
  // Every terminal tab of the app, all spaces, the panel's one included:
  // the watch reads it to know when a folder is one tab's alone and when a
  // session is another tab's.
  const allTerminalTabs = useMemo(
    () => tabs.filter((t) => t.kind === "terminal"),
    [tabs],
  );
  useEffect(() => initRequestGates(), []);
  // The waits the plugin records (card 5): the store's own round, once per
  // app — the tab of the panel never passes through the watch (A11).
  useEffect(() => initAtencao(), []);
  // The ciência of the active tab (card 5): a pending delivery is marked as
  // seen on the switch, or when it happens with the tab already active.
  useCienciaDaEntrega(activeId);
  useTabWatch(watched, aiWorkPanel.open ? aiWorkTabId : null, allTerminalTabs);
  // The sessions the global box aggregates: the bound ones now (the watch of
  // the box adds the recently written ones itself, and re-syncs as tabs come
  // and go — abas futuras cobertas).
  const aiWorkTabSessions = useMemo(
    () => watched.map((w) => w.session).filter((s): s is string => s !== null),
    [watched],
  );

  const anchoredLeaves = useMemo(
    () =>
      tabs.flatMap((t) =>
        t.kind === "terminal" ? collectLeafResumes(t.paneTree) : [],
      ),
    [tabs],
  );
  // Read from the tabs of THIS render, not from the ref: the ref is refreshed
  // after the render commits, so a ref read here would answer one render
  // late, and the memo that calls it would keep that late answer until the
  // tabs changed again (an anchor set or rewritten at runtime was missed).
  const resolveLeafResume = useCallback(
    (leafId: number): string | null => {
      for (const t of tabs) {
        if (t.kind !== "terminal") continue;
        const anchored = findLeafResume(t.paneTree, leafId);
        if (anchored !== undefined) return anchored;
      }
      return null;
    },
    [tabs],
  );
  // The mirror of the Cavalo's TUI: the preference turns it on, and only
  // while the app holds exactly one terminal whose name says Cavalo TUI.
  const mirrorEnabled = usePreferencesStore((s) => s.aiWorkTuiMirror.enabled);
  const espelhoTui = useMemo(
    () => mirrorRuns(tabs, mirrorEnabled),
    [tabs, mirrorEnabled],
  );

  // The owner rule answers who owns a session against the tabs of this
  // render and the live leaves now: the chooser of "Trocar sessão" reads it.
  const ownerOfHere = useCallback(
    (session: string) => ownerOf(tabs, session, liveLeaves()),
    [tabs],
  );

  // Why a restart typed nothing is the restart store's own memory now, one
  // phrase per leaf: a tab's failure never stands on another tab's panel.
  // The panel's button reads the store of the restarts through its version
  // (L5): the click that marks one, its failure and its ceiling of 60 s all
  // re-derive this scope by themselves, with no other event to depend on.
  const recomecandoVersao = useSyncExternalStore(
    subscribeRecomecando,
    recomecandoVersion,
  );

  const aiWorkScope = useMemo<TabScope>(() => {
    // The store's version is this memo's own reason to re-derive itself when
    // the restart store changes (L5): the predicate below reads the set, the
    // version is what React sees change.
    void recomecandoVersao;
    const tab = tabs.find((t) => t.id === aiWorkTabId);
    const terminal = tab?.kind === "terminal" ? tab : null;
    // The typed hand of the button only exists where the backend can read
    // the pane's screen (L3): a local space, no blocks layer, tmux's own
    // platform. Everywhere else the button is not shown at all — the honest
    // notice stays, no dead button.
    const noTmux =
      terminal === null ||
      !IS_LINUX ||
      terminal.blocks === true ||
      (spacesList.find((s) => s.id === terminal.spaceId)?.env.kind ??
        "local") !== "local";
    return {
      tabId: terminal?.id ?? null,
      tabTitle: scopeTabName(tabs, aiWorkTabId),
      activeLeafId: terminal?.activeLeafId ?? null,
      cwd:
        (terminal &&
          (findLeafCwd(terminal.paneTree, terminal.activeLeafId) ??
            terminal.cwd ??
            null)) ||
        null,
      anchoredLeaves,
      visibleLeafIds: terminal ? leafIds(terminal.paneTree) : [],
      resolveLeafResume,
      tabSessao: terminal?.sessao ?? null,
      // The notice only names a tab while the rule still finds its dona:
      // with the dona gone the panel says the tab has no session (E6).
      cedida: noticeOf(tabs, terminal, liveLeaves()),
      claimSession,
      claudeGone,
      ownerOf: ownerOfHere,
      // The hand of the button (etapa 2 do card 7), in the order that never
      // loses the link (L2): the click marks the restart, the terminal is
      // opened, the backend waits for an idle shell, checks it and types
      // (L3, the same rule the resume applies) — and only a `typed` answer
      // erases the link. Anything else keeps the link, brings the button
      // back and says a short phrase.
      onRecomecar:
        terminal !== null && !noTmux
          ? (session: string) => {
              const leafId =
                anchoredLeaves.find(
                  (r) => r.resume.toLowerCase() === session.toLowerCase(),
                )?.leafId ?? terminal.activeLeafId;
              if (isRecomecando(leafId)) return;
              noteRecomecando(leafId);
              void (async () => {
                try {
                  const key = findLeafAba(terminal.paneTree, leafId);
                  if (key === undefined)
                    throw new Error("este painel não tem sessão do tmux");
                  // A cold leaf's tmux session is born with its client: the
                  // backend waits for the idle shell itself afterwards.
                  const warm = await warmLeafSession(
                    leafId,
                    findLeafCwd(terminal.paneTree, leafId) ?? terminal.cwd,
                    terminal.blocks,
                  );
                  if (!warm) throw new Error("o terminal não abriu");
                  const answer = await invoke<{ state: string }>(
                    "pty_aba_new_conversation",
                    { key, session },
                  ).catch(() => {
                    throw new Error("o micah interno não respondeu");
                  });
                  if (answer.state !== "typed")
                    throw new Error(fraseRecomecar(answer.state));
                  recomecar(leafId, session);
                } catch (e) {
                  dropRecomecando(
                    leafId,
                    e instanceof Error && e.message
                      ? `Não começou: ${e.message}`
                      : "Não começou; nada foi digitado.",
                  );
                }
              })();
            }
          : undefined,
      recomecando:
        terminal !== null && leafIds(terminal.paneTree).some(isRecomecando),
      // The failure phrase of THIS tab's leaf alone (the one the restart of
      // `session` would have worn): another tab's failure never shows here.
      recomecarErroDe:
        terminal !== null
          ? (session: string | null) => {
              if (session === null) return null;
              const vestida = collectLeafResumes(terminal.paneTree).find(
                (r) => r.resume.toLowerCase() === session.toLowerCase(),
              );
              return recomecarErroOf(vestida?.leafId ?? terminal.activeLeafId);
            }
          : undefined,
      // A conversa que um claude vivo desta aba responde (prova de processo,
      // liveSessions) nasce sem transcript: o painel a anuncia como nova em
      // vez de perdida (etapa 2d). Lida no desenho — o relógio do painel (5 s)
      // re-renderiza sem evento nenhum, e o claude que morre sem nunca gravar
      // devolve o aviso sozinho.
      sessaoVivaDe:
        terminal !== null
          ? (session: string | null) => {
              if (session === null) return false;
              const alvo = session.toLowerCase();
              const vivos = liveLeaves();
              return leafIds(terminal.paneTree).some(
                (leafId) => vivos.get(leafId) === alvo,
              );
            }
          : undefined,
      espelhoTui,
    };
  }, [
    tabs,
    aiWorkTabId,
    anchoredLeaves,
    resolveLeafResume,
    claimSession,
    claudeGone,
    recomecar,
    ownerOfHere,
    espelhoTui,
    spacesList,
    recomecandoVersao,
  ]);

  // A restart ends when the new conversation begins: a live claude answering
  // for the leaf is the proof, and the panel loses the button then — never
  // before. The store's own emission (dropRecomecandoVivos now emits) is
  // what re-derives the scope; the ceiling of 60 s needs no render at all.
  useEffect(() => {
    dropRecomecandoVivos((leafId) => liveSessionOf(leafId));
  });

  const handleCloseTabOrPane = useCallback(() => {
    const t = tabsRef.current.find((x) => x.id === activeId);
    if (t?.kind === "terminal" && leafIds(t.paneTree).length > 1) {
      closeActivePane(activeId);
      return;
    }
    void handleClose(activeId);
  }, [activeId, closeActivePane, handleClose]);

  const [zenMode, setZenMode] = useState(false);

  // Focus an agent's tab, switching to its space first so the header and tab
  // strip don't end up showing a different space than the focused pane.
  const activateAgentTarget = useCallback(
    (tabId: number, leafId: number) => {
      const space = tabsRef.current.find((t) => t.id === tabId)?.spaceId;
      if (space && space !== useSpaces.getState().activeId) {
        useSpaces.getState().setActive(space);
      }
      setActiveId(tabId);
      focusPane(tabId, leafId);
    },
    [setActiveId, focusPane],
  );

  // Editor keyboard actions target the active tab's editor; a markdown tab
  // simply has no handle registered and no-ops.
  const focusedEditorHandle = useCallback(() => {
    const targetId = activeIdRef.current;
    return targetId !== null ? editorRefs.current.get(targetId) : undefined;
  }, []);

  const shortcutHandlers = useMemo<ShortcutHandlers>(
    () => ({
      "commandPalette.open": () => openCommandPalette("commands"),
      "commandPalette.content": () => openCommandPalette("content"),
      "window.new": () => {
        // Read through the refs: this runs on keypress, so it needs no deps.
        const tab = tabsRef.current.find((t) => t.id === activeIdRef.current);
        void openNewWindow(tab?.kind === "terminal" ? tab.cwd : null);
      },
      "tab.new": openNewTab,
      "tab.newBlock": openNewBlockTab,
      "tab.newPrivate": openNewPrivateTab,
      "tab.newPreview": () => openPreviewTab(""),
      "tab.newEditor": () => setNewEditorOpen(true),
      "tab.close": handleCloseTabOrPane,
      "tab.next": () => stepSwitcher(1),
      "tab.prev": () => stepSwitcher(-1),
      "tab.selectByIndex": (e) =>
        selectByIndex(
          parseInt(e.key, 10) - 1,
          activeSpaceId ?? DEFAULT_SPACE_ID,
        ),
      "space.next": () => cycleSpace(1),
      "space.prev": () => cycleSpace(-1),
      "space.overview": () => setSwitcherOpen(true),
      "pane.splitRight": () => splitActivePaneInActiveTab("row"),
      "pane.splitDown": () => splitActivePaneInActiveTab("col"),
      "pane.focusNext": () => focusNextPaneInTab(activeId, 1),
      "pane.focusPrev": () => focusNextPaneInTab(activeId, -1),
      "pane.swapLeft": () => swapActivePane("left"),
      "pane.swapRight": () => swapActivePane("right"),
      "pane.swapUp": () => swapActivePane("up"),
      "pane.swapDown": () => swapActivePane("down"),
      "pane.source": toggleSourceControl,
      "terminal.clear": () => {
        clearFocusedTerminal();
      },
      "terminal.toggleInput": () =>
        window.dispatchEvent(new CustomEvent(TOGGLE_BLOCK_INPUT_EVENT)),
      "blocks.prev": () => navigateFocusedBlocks(-1),
      "blocks.next": () => navigateFocusedBlocks(1),
      "search.focus": () => {
        const editor = focusedEditorHandle();
        if (editor) editor.openSearch();
        else searchInlineRef.current?.focus();
      },
      "ai.toggle": togglePanelAndFocus,
      "ai.toggleMini": () => {
        if (!hasComposer) {
          void openSettingsWindow("models");
          return;
        }
        toggleMini();
      },
      "ai.askSelection": onAskFromSelection,
      "agent.focusAttention": () => {
        const t = nextAttentionTarget();
        if (t) activateAgentTarget(t.tabId, t.leafId);
      },
      "settings.open": () => void openSettingsWindow(),
      "sidebar.toggle": toggleSidebar,
      "explorer.focus": toggleExplorerFocus,
      "view.zoomIn": zoomIn,
      "view.zoomOut": zoomOut,
      "view.zoomReset": zoomReset,
      "view.zenMode": () => setZenMode((v) => !v),
      "editor.undo": () => focusedEditorHandle()?.undo(),
      "editor.redo": () => focusedEditorHandle()?.redo(),
      "editor.aiComplete": () => focusedEditorHandle()?.triggerAiComplete(),
      "editor.codeComplete": () => focusedEditorHandle()?.triggerCodeComplete(),
    }),
    [
      activeId,
      openCommandPalette,
      stepSwitcher,
      cycleSpace,
      handleCloseTabOrPane,
      openNewTab,
      openNewBlockTab,
      openNewPrivateTab,
      openPreviewTab,
      activeSpaceId,
      selectByIndex,
      splitActivePaneInActiveTab,
      focusNextPaneInTab,
      swapActivePane,
      toggleSourceControl,
      hasComposer,
      togglePanelAndFocus,
      toggleMini,
      onAskFromSelection,
      toggleSidebar,
      toggleExplorerFocus,
      zoomIn,
      zoomOut,
      zoomReset,
      activateAgentTarget,
      focusedEditorHandle,
    ],
  );

  const shortcutsDisabled = useCallback(
    (id: ShortcutId, e: KeyboardEvent) => {
      const terminalPaneCount =
        activeTab?.kind === "terminal"
          ? leafIds(activeTab.paneTree).length
          : null;
      if (shouldDisablePaneSwapShortcut(id, terminalPaneCount)) return true;
      if (
        id === "editor.undo" ||
        id === "editor.redo" ||
        id === "editor.aiComplete" ||
        id === "editor.codeComplete"
      ) {
        return activeTab?.kind !== "editor";
      }
      if (id === "ai.askSelection") {
        const target =
          (e.target as HTMLElement | null) ?? document.activeElement;
        const inTerminal = !!(target as HTMLElement | null)?.closest?.(
          ".xterm",
        );
        if (!inTerminal) return false;
        const sel = captureActiveSelection();
        return !sel || !sel.trim();
      }
      if (id === "terminal.clear") {
        // Only intercept ⌘K while a terminal is focused; elsewhere let the key
        // fall through (we never preventDefault when disabled).
        const target =
          (e.target as HTMLElement | null) ?? document.activeElement;
        return !(target as HTMLElement | null)?.closest?.(".xterm");
      }
      if (
        id === "terminal.toggleInput" ||
        id === "blocks.prev" ||
        id === "blocks.next"
      ) {
        return !(activeTab?.kind === "terminal" && activeTab.blocks === true);
      }
      if (id === "sidebar.toggle") {
        // Ctrl+B is also Claude Code's "run in background" key. While a terminal
        // is focused, let Ctrl+B reach the shell/Claude instead of toggling the
        // sidebar. Ctrl+Shift+B (second binding) still toggles it from anywhere.
        const target =
          (e.target as HTMLElement | null) ?? document.activeElement;
        const inTerminal = !!(target as HTMLElement | null)?.closest?.(
          ".xterm",
        );
        // Only defer the plain (no-shift) Ctrl/⌘+B binding; the Shift variant
        // is the always-on toggle and is never claimed by the terminal.
        return inTerminal && !e.shiftKey;
      }
      return false;
    },
    [activeTab],
  );

  useGlobalShortcuts(shortcutHandlers, { isDisabled: shortcutsDisabled });

  const registerTerminalHandle = useCallback(
    (leafId: number, h: TerminalPaneHandle | null) => {
      if (h) terminalRefs.current.set(leafId, h);
      else terminalRefs.current.delete(leafId);
    },
    [],
  );

  const registerEditorHandle = useCallback(
    (id: number, h: EditorPaneHandle | null) => {
      if (h) {
        editorRefs.current.set(id, h);
        const pending = pendingEditorNavigation.current.get(id);
        if (pending != null) {
          pendingEditorNavigation.current.delete(id);
          if (pending.line === undefined) h.focus();
          else h.gotoLine(pending.line, { focus: pending.focus });
        }
      } else {
        editorRefs.current.delete(id);
      }
      if (id === activeId) setActiveEditorHandle(h);
    },
    [activeId],
  );

  const registerPreviewHandle = useCallback(
    (id: number, h: PreviewPaneHandle | null) => {
      if (h) previewRefs.current.set(id, h);
      else previewRefs.current.delete(id);
    },
    [],
  );

  const handlePreviewUrl = useCallback(
    (id: number, url: string) => updateTab(id, { url }),
    [updateTab],
  );

  const authorizedCwds = useRef(new Set<string>());
  const handleTerminalCwd = useCallback(
    (leafId: number, cwd: string) => {
      setLeafCwd(leafId, cwd);
      if (cwd && !authorizedCwds.current.has(cwd)) {
        authorizedCwds.current.add(cwd);
        native.workspaceAuthorize(cwd).catch(() => {
          authorizedCwds.current.delete(cwd);
        });
      }
    },
    [setLeafCwd],
  );

  const handleFocusLeaf = useCallback(
    (tabId: number, leafId: number) => focusPane(tabId, leafId),
    [focusPane],
  );

  const onActivateAgent = activateAgentTarget;

  const onActivateLocalAgent = useCallback(() => {
    openPanel();
    focusInput(null);
  }, [openPanel, focusInput]);

  const handleLeafExit = useCallback(
    (leafId: number, code: number) => {
      const all = tabsRef.current;
      const tab = all.find(
        (t) => t.kind === "terminal" && hasLeaf(t.paneTree, leafId),
      );
      if (!tab || tab.kind !== "terminal") return;
      // Last pane of the last tab: quit instead of respawning a shell.
      const close = () => {
        const tabCount = all.length;
        if (leafIds(tab.paneTree).length === 1 && tabCount === 1) {
          void getCurrentWindow().close();
        } else {
          closePaneByLeaf(leafId);
        }
      };
      // A tab on the aba server that ended because the SERVER went down is
      // opened again on the new one, with its conversation resumed: closing
      // it would take the tab and its anchor away for good.
      const key = findLeafAba(tab.paneTree, leafId);
      if (key !== undefined) {
        void abaAfterExit(
          leafId,
          key,
          findLeafResume(tab.paneTree, leafId) ?? null,
          code,
          close,
        );
        return;
      }
      close();
    },
    [closePaneByLeaf],
  );

  const handleEditorDirty = useCallback(
    (id: number, dirty: boolean) => updateTab(id, { dirty }),
    [updateTab],
  );

  const handleRenameTab = useCallback(
    (id: number, title: string) => updateTab(id, { customTitle: title.trim() }),
    [updateTab],
  );

  const searchTarget = useMemo<SearchTarget>(() => {
    if (isTerminalTab && activeLeafId !== null && activeSearchAddon)
      return {
        kind: "terminal",
        addon: activeSearchAddon,
        focus: () => terminalRefs.current.get(activeLeafId)?.focus(),
      };
    if (isEditorTab && activeEditorHandle)
      return {
        kind: "editor",
        handle: activeEditorHandle,
        focus: () => activeEditorHandle.focus(),
      };
    if (isGitHistoryTab && gitHistoryHandle)
      return {
        kind: "git-history",
        handle: gitHistoryHandle,
        focus: () => {},
      };
    return null;
  }, [
    isTerminalTab,
    isEditorTab,
    isGitHistoryTab,
    activeLeafId,
    activeSearchAddon,
    activeEditorHandle,
    gitHistoryHandle,
  ]);

  const activeCwd = activeTerminalLeafCwd;

  const handleNewSpace = useCallback(() => {
    const { spaces, create, setActive } = useSpaces.getState();
    const meta = create({
      name: `Space ${spaces.length + 1}`,
      root: activeCwd ?? home ?? null,
      env: workspaceEnv,
    });
    setActiveSpaceForNewTabs(meta.id);
    newTab(activeCwd ?? undefined);
    setActive(meta.id);
    return meta.id;
  }, [activeCwd, home, workspaceEnv, newTab, setActiveSpaceForNewTabs]);

  const handleDeleteSpace = useCallback(
    (id: string) => {
      const nextSpaceId = useSpaces.getState().remove(id);
      if (!nextSpaceId) return;
      const root = useSpaces
        .getState()
        .spaces.find((s) => s.id === nextSpaceId)?.root;
      removeTabsForSpace(id, nextSpaceId, root ?? undefined);
    },
    [removeTabsForSpace],
  );

  const handleMoveTab = useCallback(
    (tabId: number, targetSpaceId: string) => {
      if (moveTabToSpace(tabId, targetSpaceId)) {
        useSpaces.getState().setActive(targetSpaceId);
      }
    },
    [moveTabToSpace],
  );

  const handleReorderTab = useCallback(
    (tabId: number, targetTabId: number, edge: "top" | "bottom") => {
      if (reorderTab(tabId, targetTabId, edge)) {
        const target = tabsRef.current.find((x) => x.id === targetTabId);
        if (target) useSpaces.getState().setActive(target.spaceId);
      }
    },
    [reorderTab],
  );

  const handleNewTabInSpace = useCallback(
    (spaceId: string) => {
      const root = useSpaces
        .getState()
        .spaces.find((s) => s.id === spaceId)?.root;
      newTabInSpace(spaceId, root ?? undefined);
    },
    [newTabInSpace],
  );

  const jumpToTab = useCallback(
    (tabId: number) => {
      const t = tabsRef.current.find((x) => x.id === tabId);
      if (!t) return;
      setActiveId(tabId);
      useSpaces.getState().setActive(t.spaceId);
      setSwitcherOpen(false);
    },
    [setActiveId],
  );

  const spaceSwitcher = (
    <SpaceSwitcher
      compact
      open={switcherOpen}
      onOpenChange={setSwitcherOpen}
      tabs={tabs}
      onNewSpace={() => void handleNewSpace()}
      onDeleteSpace={handleDeleteSpace}
      onNewTabInSpace={handleNewTabInSpace}
      onJumpTab={jumpToTab}
      onCloseTab={handleClose}
      onMoveTabToSpace={handleMoveTab}
      onReorderTab={handleReorderTab}
      onReorderSpaces={(ids) => useSpaces.getState().reorder(ids)}
    />
  );

  const commandPaletteItems = useMemo(
    () =>
      commandPaletteOpen
        ? createCommandItems({
            tabs: tabs,
            activeId,
            searchTarget,
            explorerRoot,
            home,
            openNewTab,
            openNewWindow: () => void openNewWindow(activeCwd),
            openNewBlock: openNewBlockTab,
            openNewPrivate: openNewPrivateTab,
            openNewEditor: () => setNewEditorOpen(true),
            openNewPreview: () => openPreviewTab(""),
            openGitGraph: openGitGraphFromContext,
            toggleSourceControl,
            closeActiveTabOrPane: handleCloseTabOrPane,
            splitPaneRight: () => splitActivePaneInActiveTab("row"),
            splitPaneDown: () => splitActivePaneInActiveTab("col"),
            focusSearch: () => searchInlineRef.current?.focus(),
            focusExplorerSearch: () => explorerRef.current?.focusSearch(),
            toggleSidebar,
            toggleAi: togglePanelAndFocus,
            askAiSelection: askFromSelection,
            openSettings: () => void openSettingsWindow(),
            openKeyboardShortcuts: () => void openSettingsWindow("shortcuts"),
            spaces: useSpaces.getState().spaces,
            activeSpaceId,
            openSpacesOverview: () => setSwitcherOpen(true),
            newSpace: () => void handleNewSpace(),
            switchSpace: (id) => useSpaces.getState().setActive(id),
          })
        : [],
    [
      commandPaletteOpen,
      tabs,
      activeId,
      searchTarget,
      explorerRoot,
      home,
      activeCwd,
      openNewTab,
      openNewBlockTab,
      openNewPrivateTab,
      openPreviewTab,
      openGitGraphFromContext,
      toggleSourceControl,
      handleCloseTabOrPane,
      splitActivePaneInActiveTab,
      toggleSidebar,
      togglePanelAndFocus,
      askFromSelection,
      activeSpaceId,
      handleNewSpace,
    ],
  );

  const openContentHit = useCallback(
    (path: string, line: number) => {
      const id = openFileTab(path, true);
      if (id == null) return;
      const h = editorRefs.current.get(id);
      if (h) h.gotoLine(line);
      else pendingEditorNavigation.current.set(id, { line, focus: true });
    },
    [openFileTab],
  );

  /** A title of AI at Work: the file it acted on, at the line it edited. */
  const openWorkFile = useCallback(
    (path: string, line?: number) => {
      const id = openFileTab(path, true);
      const editor = editorRefs.current.get(id);
      if (line !== undefined) {
        if (editor) editor.gotoLine(line);
        else pendingEditorNavigation.current.set(id, { line, focus: true });
      } else if (editor) editor.focus();
      else pendingEditorNavigation.current.set(id, { focus: true });
    },
    [openFileTab],
  );

  const openControlFile = useCallback(
    ({
      path,
      line,
      focus,
      spaceId,
    }: {
      path: string;
      line?: number;
      focus: boolean;
      spaceId: string;
    }) => {
      if (focus && useSpaces.getState().activeId !== spaceId) {
        useSpaces.getState().setActive(spaceId);
      }
      const id = openFileTab(path, true, {
        spaceId,
        activate: focus,
      });
      const editor = editorRefs.current.get(id);
      if (line !== undefined) {
        if (editor) editor.gotoLine(line, { focus });
        else pendingEditorNavigation.current.set(id, { line, focus });
      } else if (focus) {
        if (editor) editor.focus();
        else pendingEditorNavigation.current.set(id, { focus: true });
      }
      return id;
    },
    [openFileTab],
  );

  useControlBridge({
    ready: spacesHydrated && launchCwdResolved,
    tabsRef,
    activeTabIdRef: activeIdRef,
    activeSpaceIdRef,
    onOpen: openControlFile,
  });

  useEffect(() => {
    setLspNavigator({ openFile: openContentHit });
    return () => setLspNavigator(null);
  }, [openContentHit]);

  const insertHistoryCommand = useMemo(
    () =>
      isTerminalTab && activeLeafId !== null
        ? (cmd: string) => {
            const names = usePreferencesStore
              .getState()
              .ponteSides.map((s) => s.name);
            if (names.length > 0 && isBridgeAddress(cmd, names)) {
              injectGridNotice(
                activeLeafId,
                "ponte: linha de ponte nao roda no shell local - digite-a na entrada com o endereco\r\n",
              );
              return;
            }
            writeToSession(activeLeafId, cmd);
            terminalRefs.current.get(activeLeafId)?.focus();
          }
        : null,
    [isTerminalTab, activeLeafId],
  );

  useAiLiveBridge({
    setLive,
    activeId,
    tabs,
    explorerRoot,
    launchCwd,
    home,
    openPreviewTab,
    newAgentTab,
    terminalRefs,
  });

  const shell = (
    <ThemeProvider>
      <TooltipProvider>
        <div className="micah-window-shell relative flex h-screen flex-col overflow-hidden bg-background text-foreground">
          {/* A janela nao tem moldura do sistema (medido: sem _NET_FRAME_EXTENTS),
              e sem moldura nao existe borda para agarrar e redimensionar. As
              alcas sao do app. */}
          <WindowResizeHandles />
          {!zenMode && (
            <Header
              onToggleSidebar={toggleSidebar}
              onToggleAiWork={toggleAiWorkPanel}
              aiWorkOpen={aiWorkPanel.open}
              aiWorkTab={
                <AiWorkTab open={aiWorkPanel.open} onSelect={showAiWorkPanel} />
              }
              onOpenCommandPalette={() => openCommandPalette("commands")}
              onActivateAgent={onActivateAgent}
              onActivateLocalAgent={onActivateLocalAgent}
              onOpenSettings={() => void openSettingsWindow()}
              spaceSwitcher={spaceSwitcher}
              searchTarget={searchTarget}
              searchRef={searchInlineRef}
            />
          )}

          <main className="zoom-content flex min-h-0 flex-1 flex-col">
            <ResizablePanelGroup
              orientation="horizontal"
              className="min-h-0 flex-1"
              onLayoutChanged={(_, { isUserInteraction }) => {
                const width = sidebarRef.current?.getSize().inPixels ?? 0;
                persistSidebarWidth(width, isUserInteraction);
                if (isUserInteraction && aiWorkPanelRef.current) {
                  aiWorkPanel.persistWidth(
                    aiWorkPanelRef.current.getSize().inPixels,
                    document.documentElement.clientWidth,
                  );
                }
              }}
            >
              {aiWorkPanel.open && (
                <ResizablePanel
                  id="left"
                  panelRef={aiWorkPanelRef}
                  defaultSize={aiWorkPanel.initialSize}
                  minSize={`${AI_WORK_MIN_WIDTH}px`}
                  maxSize={`${AI_WORK_MAX_WIDTH}px`}
                  groupResizeBehavior="preserve-pixel-size"
                >
                  {/* Read-only, so unmounting when closed is free and stops the
                      transcript polling. */}
                  <div className="relative h-full min-h-0 bg-card">
                    {activeMediaTab ? (
                      <MediaWorkArea aba={activeMediaTab} />
                    ) : (
                      <AiWorkArea
                        active={aiWorkPanel.open}
                        scope={aiWorkScope}
                        tabSessions={aiWorkTabSessions}
                        onOpenFile={openWorkFile}
                      />
                    )}
                  </div>
                </ResizablePanel>
              )}
              {aiWorkPanel.open && <ResizableHandle withHandle />}
              {/* No `defaultSize` on purpose. It is the only way this library
                  has of saying "this panel takes whatever is left": leftover
                  space goes exclusively to panels that declare no size. With a
                  size on all three the declared percentages get rescaled to sum
                  to 100 and the remainder lands on the first panel that will
                  take it, which is the left one. A group also needs at least one
                  panel left on `preserve-relative-size`, and this is it. */}
              {/* 160px, not a percentage: usuario wants the middle column
                  (terminal / talking to the AI) squeezable when the browser or
                  the editor is the star of the moment. Still the group's one
                  elastic panel (no defaultSize). */}
              <ResizablePanel id="workspace" minSize="160px">
                <div className="flex h-full min-h-0 flex-col">
                  <div className="relative min-h-0 flex-1">
                    <WorkspaceSurface
                      tabs={tabs}
                      activeId={activeId}
                      activeTab={activeTab}
                      registerTerminalHandle={registerTerminalHandle}
                      onSearchReady={handleSearchReady}
                      onCwd={handleTerminalCwd}
                      onExit={handleLeafExit}
                      onFocusLeaf={handleFocusLeaf}
                      registerEditorHandle={registerEditorHandle}
                      onEditorDirtyChange={handleEditorDirty}
                      onEditorCloseTab={disposeTab}
                      registerPreviewHandle={registerPreviewHandle}
                      onPreviewUrlChange={handlePreviewUrl}
                      onAiDiffAccept={(id) => respondToApproval(id, true)}
                      onAiDiffReject={(id) => respondToApproval(id, false)}
                      onOpenCommitFile={openCommitFileDiffTab}
                      onGitHistorySearchHandle={setGitHistoryHandle}
                      onSetMarkdownView={setMarkdownView}
                      onUpdateTab={updateTab}
                    />
                  </div>

                  {/* The Studio has its own field; this one stays mounted. */}
                  <div className={activeMediaTab ? "hidden" : "contents"}>
                    <WorkspaceInputBar
                      isBlockTab={isBlockTab}
                      isTerminalTab={isTerminalTab}
                      activeLeafId={activeLeafId}
                      cwd={activeCwd}
                      home={home}
                      hasComposer={hasComposer}
                      panelOpen={panelOpen}
                      keysLoaded={keysLoaded}
                      onConnect={() => void openSettingsWindow("models")}
                    />
                  </div>
                </div>
              </ResizablePanel>
              <ResizableHandle withHandle />
              <ResizablePanel
                id="sidebar"
                panelRef={sidebarRef}
                defaultSize={
                  initialSidebarCollapsed
                    ? "0px"
                    : `${sidebarWidthRef.current}px`
                }
                minSize={`${SIDEBAR_MIN_WIDTH}px`}
                maxSize={`${SIDEBAR_MAX_WIDTH}px`}
                // Cede largura quando a janela aperta, em vez de guardar os
                // seus pixels e deixar a coluna do meio desabar no minimo de
                // 160px. Medido antes: janela de 900px punha o terminal em 15
                // colunas com a sidebar intacta nos 260px.
                groupResizeBehavior="preserve-relative-size"
                collapsible
                collapsedSize={0}
                onResize={(size) => {
                  persistSidebarCollapsed(size.inPixels <= 0);
                }}
              >
                <div
                  data-micah-sidebar=""
                  className="flex h-full min-h-0 flex-col border-l border-border/60 bg-card"
                >
                  <div
                    key={sidebarView}
                    className="min-h-0 flex-1 micah-panel-in"
                  >
                    {sidebarView === "explorer" ? (
                      <FileExplorer
                        ref={explorerRef}
                        rootPath={explorerRoot}
                        home={home}
                        onNavigateRoot={navigateExplorerRoot}
                        gitStatus={
                          explorerGitDecorations ? sourceControl.status : null
                        }
                        activeFilePath={explorerActiveFilePath}
                        onOpenFile={handleOpenFile}
                        onPathRenamed={handlePathRenamed}
                        onPathDeleted={handlePathDeleted}
                        onRevealInTerminal={cdInNewTab}
                        onOpenInSourceControl={
                          handleOpenRepositoryInSourceControl
                        }
                        onOpenGitHistory={handleOpenGitHistoryForPath}
                        onAttachToAgent={handleAttachFileToAgent}
                        pathDropTarget={terminalPathDropTarget}
                      />
                    ) : sidebarView === "tabs" ? (
                      <TabsPanel
                        tabs={spaceTabs}
                        activeId={activeId}
                        home={home}
                        onSelect={setActiveId}
                        onClose={handleClose}
                        onPin={pinTab}
                        onReorder={reorderTabByGap}
                        onRename={handleRenameTab}
                        onOverrideLanguage={setOverrideLanguage}
                        onNew={openNewTab}
                        onNewWindow={() => void openNewWindow(activeCwd)}
                        onNewBlock={openNewBlockTab}
                        onNewPrivate={openNewPrivateTab}
                        onNewPreview={() => openPreviewTab("")}
                        onNewEditor={() => setNewEditorOpen(true)}
                        onNewGitGraph={openGitGraphFromContext}
                        onNewMedia={newMediaTab}
                        onLaunchAgents={launchAgentGroup}
                      />
                    ) : (
                      <SourceControlPanel
                        open
                        sourceControl={sourceControl}
                        onOpenDiff={openGitDiffTab}
                        onOpenGitGraph={openGitGraphFromContext}
                        onOpenFile={handleOpenFile}
                        onNavigateToPath={cdInNewTab}
                        repositoryTarget={sourceControlRepositoryTarget}
                        onFollowRepositoryContext={
                          handleFollowRepositoryContext
                        }
                      />
                    )}
                  </div>
                  <SidebarRail
                    activeView={sidebarView}
                    onSelectView={persistSidebarView}
                    changedCount={sourceControl.changedCount}
                  />
                </div>
              </ResizablePanel>
            </ResizablePanelGroup>
          </main>

          {!zenMode && (
            <StatusBar
              cwd={activeMediaTab ? explorerRoot : activeCwd}
              filePath={activeFilePath}
              home={home}
              onCd={sendCd}
              onWorkspaceChange={handleWorkspaceChange}
              onOpenMini={openMini}
              onOpenAi={togglePanelAndFocus}
              hasComposer={hasComposer}
              privateActive={
                activeTab?.kind === "terminal" && activeTab.private === true
              }
            />
          )}

          <AgentNotificationsBridge
            tabs={tabs}
            activeId={activeId}
            onActivate={onActivateAgent}
            claimSession={claimSession}
            claudeGone={claudeGone}
          />
          <Toaster position="bottom-right" />

          {hasComposer ? (
            <>
              <AgentRunBridge
                openAiDiffTab={openAiDiffTab}
                closeAiDiffTab={closeAiDiffTab}
              />
              <LocalAgentNotificationsBridge />
            </>
          ) : null}

          {hasComposer && miniPresence.mounted ? (
            <AiMiniWindow state={miniPresence.state} />
          ) : null}
          {askPresence.mounted ? (
            <SelectionAskAi
              state={askPresence.state}
              x={askPopup?.x ?? 0}
              y={askPopup?.y ?? 0}
              onAsk={onAskFromSelection}
              onDismiss={() => setAskPopup(null)}
            />
          ) : null}

          {switcherState && (
            <TabSwitcherHud tabs={spaceTabs} state={switcherState} />
          )}

          <CommandPalette
            open={commandPaletteOpen}
            onOpenChange={setCommandPaletteOpen}
            initialMode={paletteInitialMode}
            commandItems={commandPaletteItems}
            workspaceRoot={explorerRoot}
            onOpenContentHit={openContentHit}
            insertCommand={insertHistoryCommand}
          />

          <NewEditorDialog
            open={newEditorOpen}
            onOpenChange={setNewEditorOpen}
            rootPath={explorerRoot ?? home}
            onCreated={(path) => openFileTab(path, true)}
          />

          <UpdaterDialog />

          <CloseDialogs
            tabs={tabs}
            pendingCloseTab={pendingCloseTab}
            onCancelClose={cancelClose}
            onConfirmClose={confirmClose}
            pendingTerminalCloseTab={pendingTerminalCloseTab}
            onCancelTerminalClose={cancelTerminalClose}
            onConfirmTerminalClose={confirmTerminalClose}
            pendingDeleteTabs={pendingDeleteTabs}
            onCancelDeleteClose={cancelDeleteClose}
            onConfirmDeleteClose={confirmDeleteClose}
            pendingAppClose={pendingAppClose}
            onCancelAppClose={cancelAppClose}
            onConfirmAppClose={confirmAppClose}
          />
        </div>
      </TooltipProvider>
    </ThemeProvider>
  );

  return <AiComposerProvider>{shell}</AiComposerProvider>;
}
