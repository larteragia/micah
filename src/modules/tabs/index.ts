export { TabIcon, tabPtyIds } from "./TabIcon";
export { NewTabMenu } from "./NewTabMenu";
export { TabSwitcherHud } from "./TabSwitcherHud";
export {
  useTabSwitcher,
  type TabSwitcherState,
} from "./lib/useTabSwitcher";
export { labelFor } from "./lib/tabLabel";
export { tabSignal, type TabWork } from "./lib/tabGlow";
export { LOOP_MINIMO, TRAVADO_SEG, semaforo } from "./lib/semaforo";
export { useTabWorkStore } from "./lib/tabWorkStore";
export {
  MAX_PANES_PER_TAB,
  DEFAULT_SPACE_ID,
  useTabs,
  nextActiveInSpace,
  type Tab,
  type TerminalTab,
  type EditorTab,
  type PreviewTab,
  type MarkdownTab,
  type AiDiffTab,
  type GitDiffTab,
  type GitHistoryTab,
  type GitCommitFileDiffTab,
  type MediaTab,
  type AiDiffStatus,
  type TabPatch,
} from "./lib/useTabs";
export { abaAfterExit, useAbaAutoresume } from "./lib/useAbaAutoresume";
export { useAbaSync } from "./lib/useAbaSync";
export { useWorkspaceCwd } from "./lib/useWorkspaceCwd";
export { useWindowTitle } from "./lib/useWindowTitle";
