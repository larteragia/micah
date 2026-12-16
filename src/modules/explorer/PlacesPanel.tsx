import {
  Add01Icon,
  ArrowDown01Icon,
  ArrowRight01Icon,
  Clock01Icon,
  ComputerIcon,
  Delete02Icon,
  Download01Icon,
  File01Icon,
  Folder01Icon,
  GlobeIcon,
  HardDriveIcon,
  Home03Icon,
  Image01Icon,
  MusicNote01Icon,
  StarIcon,
  Video01Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { memo, useCallback, useEffect, useMemo, useState } from "react";
import { cn } from "@/lib/utils";
import {
  EXPLORER_STARRED_CAP,
  setExplorerPlacesCollapsed,
  setExplorerStarredPaths,
} from "@/modules/settings/store";
import { usePreferencesStore } from "@/modules/settings/preferences";
import {
  EMPTY_PLACES,
  isSamePath,
  loadPlaces,
  type PlaceEntry,
  type PlacesSnapshot,
  pathLabel,
  resolveGvfsPlace,
  toggleInList,
} from "./lib/places";
import { forgetRecentFile } from "./lib/recentFiles";

type Props = {
  rootPath: string;
  /** Recent lives in localStorage; the owner passes the current list down. */
  recentFiles: string[];
  onRecentFilesChange: (next: string[]) => void;
  /** Bumped to re-read the places (the explorer's Refresh button). */
  reloadToken: number;
  /** Re-root the explorer. Authorizes the path before the tree reads it. */
  onNavigateRoot: (path: string) => void;
  /**
   * Opens WITHOUT recording a new "most recent". Opening from this list must
   * not reorder it under the pointer — the row the user is about to click twice
   * would become a different file between the clicks.
   */
  onOpenFile: (path: string, pin?: boolean) => void;
  /** Named so a click on an unmounted share can say what is missing. */
  onUnavailable: (title: string, description: string) => void;
};

type IconRef = Parameters<typeof HugeiconsIcon>[0]["icon"];

/** `/`, `C:`, `C:/`, `//` — anything whose subtree is the whole machine. */
function isFilesystemRoot(path: string): boolean {
  const normalized = path.replace(/\\/g, "/").trim();
  const trimmed = normalized.replace(/\/+$/, "");
  return trimmed === "" || /^[A-Za-z]:$/.test(trimmed);
}

/** Nautilus' own icon per user dir, keyed by the id the backend hands back. */
const USER_ICONS: Record<string, IconRef> = {
  home: Home03Icon,
  desktop: ComputerIcon,
  documents: File01Icon,
  downloads: Download01Icon,
  music: MusicNote01Icon,
  pictures: Image01Icon,
  videos: Video01Icon,
  trash: Delete02Icon,
};

function PlaceRow({
  icon,
  label,
  title,
  active,
  muted,
  indent = 0,
  onClick,
  expandable,
  expanded,
  action,
}: {
  icon: IconRef;
  label: string;
  title?: string;
  active?: boolean;
  muted?: boolean;
  indent?: number;
  onClick: () => void;
  expandable?: boolean;
  expanded?: boolean;
  /** A second, independent action on the row — never nested in the button. */
  action?: { label: string; onSelect: () => void };
}) {
  return (
    <div
      className={cn(
        "group flex h-[26px] w-full min-w-0 items-center rounded-sm transition-colors",
        active
          ? "bg-foreground/[0.09] text-foreground"
          : "text-foreground/80 hover:bg-foreground/[0.05] hover:text-foreground",
        muted && "text-muted-foreground",
      )}
    >
      <button
        type="button"
        title={title ?? label}
        aria-current={active ? "true" : undefined}
        aria-expanded={expandable ? !!expanded : undefined}
        onClick={onClick}
        style={{ paddingLeft: 8 + indent * 14 }}
        className={cn(
          "flex h-full min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-sm pr-2 text-left text-[12px] outline-none",
          "focus-visible:ring-2 focus-visible:ring-primary/40",
        )}
      >
        {expandable ? (
          <HugeiconsIcon
            icon={expanded ? ArrowDown01Icon : ArrowRight01Icon}
            size={11}
            strokeWidth={2}
            className="shrink-0 opacity-60"
          />
        ) : null}
        <HugeiconsIcon
          icon={icon}
          size={14}
          strokeWidth={1.75}
          className="shrink-0"
        />
        <span className="min-w-0 flex-1 truncate">{label}</span>
      </button>
      {action ? (
        <button
          type="button"
          title={action.label}
          aria-label={action.label}
          onClick={action.onSelect}
          className="mr-1 shrink-0 cursor-pointer rounded-sm px-1 text-[13px] leading-none text-muted-foreground/0 outline-none transition-colors group-hover:text-muted-foreground/80 hover:!text-foreground focus-visible:text-foreground focus-visible:ring-2 focus-visible:ring-primary/40"
        >
          ×
        </button>
      ) : null}
    </div>
  );
}

/**
 * The desktop file manager's quick-access list, pinned above the tree.
 *
 * The order is the one the user already knows from Files/Nautilus and is not
 * negotiable: Recent, Starred, Home, the XDG user dirs, Trash — then the GTK
 * bookmarks, then everything else that is mounted. `Recent` and `Starred` are
 * Micah's own (files opened here, folders starred here): the desktop's versions
 * live in `recently-used.xbel` and the Tracker index, which are about the whole
 * session, not about this editor.
 */
function PlacesPanelImpl({
  rootPath,
  recentFiles,
  onRecentFilesChange,
  reloadToken,
  onNavigateRoot,
  onOpenFile,
  onUnavailable,
}: Props) {
  const [places, setPlaces] = useState<PlacesSnapshot>(EMPTY_PLACES);
  const [openSection, setOpenSection] = useState<
    "recent" | "starred" | "other" | null
  >(null);
  const [manualPath, setManualPath] = useState("");

  const starred = usePreferencesStore((s) => s.explorerStarredPaths);
  const collapsed = usePreferencesStore((s) => s.explorerPlacesCollapsed);
  const prefsHydrated = usePreferencesStore((s) => s.hydrated);

  // `loadPlaces` is cached for the app run and invalidated by the explorer's
  // Refresh button, so a remount costs nothing. `reloadToken` re-reads without
  // remounting — remounting would throw away which section is open and what the
  // user had typed in the path field.
  useEffect(() => {
    // `reloadToken` is the trigger, not an input: reading it here is what makes
    // the dependency honest instead of a lint suppression.
    void reloadToken;
    let alive = true;
    void loadPlaces().then((snapshot) => {
      if (alive) setPlaces(snapshot);
    });
    return () => {
      alive = false;
    };
  }, [reloadToken]);

  const navigate = useCallback(
    (entry: PlaceEntry) => {
      if (entry.path) {
        onNavigateRoot(entry.path);
        return;
      }
      // A bookmark with no path is a gvfs location. Whether it is mounted is
      // only knowable by reading the gvfs dir, and that read is done here — on
      // the click — instead of during the listing, where a wedged `gvfsd` would
      // hang the whole sidebar.
      if (!entry.uri) return;
      void resolveGvfsPlace(entry.uri).then((path) => {
        if (path) {
          onNavigateRoot(path);
          return;
        }
        onUnavailable(
          `${entry.label} nao esta montado`,
          `Monte ${entry.uri} no gerenciador de arquivos (gvfs) e clique em Refresh.`,
        );
      });
    },
    [onNavigateRoot, onUnavailable],
  );

  const toggleSection = useCallback(
    (section: "recent" | "starred" | "other") =>
      setOpenSection((current) => (current === section ? null : section)),
    [],
  );

  const submitManualPath = useCallback(() => {
    const path = manualPath.trim();
    if (!path) return;
    // Re-rooting authorizes the path as a workspace root, and authorization is
    // a prefix test that is never revoked: `/` would hand the rest of the
    // session every path on the machine. The mounted-volumes list above is
    // deliberately free of `/` for the same reason — a text field must not be
    // the way back in.
    if (isFilesystemRoot(path)) {
      onUnavailable(
        "Raiz do sistema nao pode virar raiz do explorer",
        "Abrir `/` autorizaria o disco inteiro como workspace. Escolha uma pasta.",
      );
      return;
    }
    onNavigateRoot(path);
    setManualPath("");
  }, [manualPath, onNavigateRoot, onUnavailable]);

  const unstar = useCallback(
    (path: string) => {
      // Before hydration `starred` is the empty default, and writing from there
      // would erase the saved list.
      if (!prefsHydrated) return;
      void setExplorerStarredPaths(
        toggleInList(starred, path, EXPLORER_STARRED_CAP),
      );
    },
    [prefsHydrated, starred],
  );

  const forgetRecent = useCallback(
    (path: string) => onRecentFilesChange(forgetRecentFile(path)),
    [onRecentFilesChange],
  );

  const rows = useMemo(
    () => [...places.user, ...places.bookmarks],
    [places.bookmarks, places.user],
  );

  if (collapsed) {
    return (
      <div
        data-explorer-places=""
        className="shrink-0 border-b border-border/60 px-1 py-1"
      >
        <PlaceRow
          icon={Folder01Icon}
          label="Places"
          muted
          expandable
          expanded={false}
          onClick={() => void setExplorerPlacesCollapsed(false)}
        />
      </div>
    );
  }

  // The height cap is 60%: the whole list (Recent..Trash + the bookmarks +
  // Other Locations) is ~16 rows, and at 45% the last rows fell below the fold
  // — a section the user has to scroll to find is not "at the top of
  // everything". Past that height it scrolls on its own instead of eating the
  // tree.
  return (
    <div
      data-explorer-places=""
      data-micah-scroll=""
      className="max-h-[60%] shrink-0 overflow-y-auto overflow-x-hidden border-b border-border/60 px-1 py-1"
    >
      <PlaceRow
        icon={Clock01Icon}
        label="Recent"
        expandable
        expanded={openSection === "recent"}
        onClick={() => toggleSection("recent")}
      />
      {openSection === "recent" ? (
        recentFiles.length ? (
          recentFiles.map((path) => (
            <PlaceRow
              key={`recent:${path}`}
              icon={File01Icon}
              label={pathLabel(path)}
              title={path}
              indent={1}
              onClick={() => onOpenFile(path, true)}
              action={{
                label: "Remover dos recentes",
                onSelect: () => forgetRecent(path),
              }}
            />
          ))
        ) : (
          <EmptyHint text="Nenhum arquivo aberto ainda" />
        )
      ) : null}

      <PlaceRow
        icon={StarIcon}
        label="Starred"
        expandable
        expanded={openSection === "starred"}
        onClick={() => toggleSection("starred")}
      />
      {openSection === "starred" ? (
        starred.length ? (
          starred.map((path) => (
            <PlaceRow
              key={`starred:${path}`}
              icon={Folder01Icon}
              label={pathLabel(path)}
              title={path}
              indent={1}
              active={isSamePath(rootPath, path)}
              onClick={() => onNavigateRoot(path)}
              action={{ label: "Desfavoritar", onSelect: () => unstar(path) }}
            />
          ))
        ) : (
          <EmptyHint text="Favorite uma pasta pelo menu de contexto" />
        )
      ) : null}

      {places.user.map((entry) => (
        <PlaceRow
          key={entry.id}
          icon={USER_ICONS[entry.id] ?? Folder01Icon}
          label={entry.label}
          title={entry.path ?? entry.label}
          active={isSamePath(rootPath, entry.path)}
          onClick={() => navigate(entry)}
        />
      ))}

      {places.error ? (
        <div className="px-2 py-1 pl-8 text-[11px] text-destructive">
          Nao deu para ler os locais: {places.error}
        </div>
      ) : rows.length === 0 ? (
        <EmptyHint text="Nenhum local encontrado neste sistema" />
      ) : null}

      {places.bookmarks.length ? (
        <div className="my-1 border-t border-border/50" />
      ) : null}
      {places.bookmarks.map((entry) => (
        <PlaceRow
          key={entry.id}
          icon={entry.kind === "remote" ? GlobeIcon : Folder01Icon}
          label={entry.label}
          title={entry.path ?? entry.uri ?? entry.label}
          muted={entry.kind === "remote"}
          active={isSamePath(rootPath, entry.path)}
          onClick={() => navigate(entry)}
        />
      ))}

      <div className="my-1 border-t border-border/50" />
      <PlaceRow
        icon={Add01Icon}
        label="Other Locations"
        expandable
        expanded={openSection === "other"}
        onClick={() => toggleSection("other")}
      />
      {openSection === "other" ? (
        <>
          {places.mounts.map((entry) => (
            <PlaceRow
              key={entry.id}
              icon={HardDriveIcon}
              label={entry.label}
              title={entry.path ?? entry.label}
              indent={1}
              active={isSamePath(rootPath, entry.path)}
              onClick={() => navigate(entry)}
            />
          ))}
          <div className="px-2 py-1" style={{ paddingLeft: 22 }}>
            <input
              value={manualPath}
              onChange={(e) => setManualPath(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  submitManualPath();
                }
                // The explorer owns arrows/letters for tree navigation; the
                // field must keep its own keystrokes.
                e.stopPropagation();
              }}
              placeholder="Ir para o caminho…"
              spellCheck={false}
              className="h-6 w-full rounded-sm border border-border/60 bg-background/60 px-1.5 text-[11px] outline-none focus:border-primary/50"
            />
          </div>
        </>
      ) : null}

      <div className="my-1 border-t border-border/50" />
      <PlaceRow
        icon={Folder01Icon}
        label="Hide places"
        muted
        expandable
        expanded
        onClick={() => void setExplorerPlacesCollapsed(true)}
      />
    </div>
  );
}

function EmptyHint({ text }: { text: string }) {
  return (
    <div className="px-2 py-1 pl-8 text-[11px] text-muted-foreground">{text}</div>
  );
}

export const PlacesPanel = memo(PlacesPanelImpl);
