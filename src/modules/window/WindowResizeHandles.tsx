import { getCurrentWindow } from "@tauri-apps/api/window";
import type { CSSProperties } from "react";

/**
 * Alcas para redimensionar a janela pelas bordas.
 *
 * Medido no display do usuario, na janela que ele usa:
 *
 *     xprop -id 0x02200003
 *       _NET_WM_STATE(ATOM) = _NET_WM_STATE_FOCUSED   (nem maximizada nem tiled)
 *       _NET_FRAME_EXTENTS:  not found
 *       _GTK_FRAME_EXTENTS:  not found
 *
 * Sem `_NET_FRAME_EXTENTS` nao ha moldura, e e a moldura que carrega as alcas do
 * sistema: o ponteiro atravessava a borda sem virar seta de redimensionar porque,
 * para o compositor, ali a janela ja acabou. O app tambem nao tinha alca propria
 * (`start_resize_dragging` saia da lista de comandos do build por nao ser usado),
 * entao mover a janela funcionava - `data-tauri-drag-region` no Header - e
 * redimensionar nao tinha dono.
 *
 * `mousedown`, nao `pointerdown`: este webkit2gtk nao emite pointer event para
 * mouse (medido no card da barra de rolagem, docs/barra-do-terminal-nao-arrasta).
 */
type Direction =
  | "North"
  | "South"
  | "East"
  | "West"
  | "NorthEast"
  | "NorthWest"
  | "SouthEast"
  | "SouthWest";

/** Espessura da borda e lado do canto, em px. */
const EDGE = 6;
const CORNER = 14;

const AREAS: { dir: Direction; cursor: string; style: CSSProperties }[] = [
  { dir: "North", cursor: "ns-resize", style: { top: 0, left: CORNER, right: CORNER, height: EDGE } },
  { dir: "South", cursor: "ns-resize", style: { bottom: 0, left: CORNER, right: CORNER, height: EDGE } },
  { dir: "West", cursor: "ew-resize", style: { left: 0, top: CORNER, bottom: CORNER, width: EDGE } },
  { dir: "East", cursor: "ew-resize", style: { right: 0, top: CORNER, bottom: CORNER, width: EDGE } },
  { dir: "NorthWest", cursor: "nwse-resize", style: { top: 0, left: 0, width: CORNER, height: CORNER } },
  { dir: "NorthEast", cursor: "nesw-resize", style: { top: 0, right: 0, width: CORNER, height: CORNER } },
  { dir: "SouthWest", cursor: "nesw-resize", style: { bottom: 0, left: 0, width: CORNER, height: CORNER } },
  { dir: "SouthEast", cursor: "nwse-resize", style: { bottom: 0, right: 0, width: CORNER, height: CORNER } },
];

export function WindowResizeHandles() {
  return (
    <>
      {AREAS.map(({ dir, cursor, style }) => (
        <div
          key={dir}
          aria-hidden
          data-micah-resize={dir}
          onMouseDown={(e) => {
            if (e.button !== 0) return;
            e.preventDefault();
            e.stopPropagation();
            void getCurrentWindow().startResizeDragging(dir);
          }}
          style={{
            position: "fixed",
            zIndex: 2147483000,
            cursor,
            // Sem cor: a alca e so area de gesto, a borda visivel continua sendo
            // a do proprio app.
            background: "transparent",
            ...style,
          }}
        />
      ))}
    </>
  );
}
