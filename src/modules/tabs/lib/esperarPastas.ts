// The boot's single folder waiter. Cold tabs whose folder is not there yet
// (a NAS that takes minutes to mount) never enter the resume chain: ONE
// watcher holds every missing folder for the whole boot, probing each one
// every 5 s, each probe racing its own 10 s ceiling (`fs_stat` on a dead
// mount may never answer). The ceiling is for the WAITER only: the disk
// question itself is one per folder at a time and is never re-issued while
// it hangs — a dead mount holds at most one call for the whole boot, the
// sweep's classification included. All folders share ONE deadline; one that
// shows up in time sends its tabs to the END of the same chain; past it the
// tabs stay cold with their anchor intact (next boot, or a click with the
// folder present). No tmux session is ever created with `-c` of a missing
// folder.

import { invoke } from "@tauri-apps/api/core";
import type { Owing } from "./abaAutoresumePlan";

/** One shared ceiling for the whole boot: the NAS cure measured ~2 min 35 s,
 * so 180 s covers it and keeps a truly gone mount from holding the boot. */
export const NAS_WAIT_MS = 180_000;
/** The sweep's classification window: a probe that hangs (dead mount) gives
 * up fast, so a folder that exists NOW is never queued behind it. */
export const CLASSIFICACAO_MS = 2_000;
const TICK_MS = 5_000;
const STAT_MS = 10_000;

/** Race a promise against its own ceiling: the waiter above gives up on it,
 * and the promise itself keeps running untouched. */
function comPrazo<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("prazo estourado")), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      },
    );
  });
}

/** The disk questions in flight, one per folder: a second ask about the same
 * folder joins the pending one instead of opening another call. */
const emDisco = new Map<string, Promise<boolean>>();

/** One `fs_stat` per folder at a time. Settles only when the disk itself
 * answers — every ceiling lives in the caller's own race, never here — so a
 * hung call is never re-issued: the dead mount holds one call, not one per
 * tick. */
function consultaPasta(path: string): Promise<boolean> {
  const andamento = emDisco.get(path);
  if (andamento) return andamento;
  const consulta = invoke("fs_stat", { path }).then(
    () => true,
    () => false,
  );
  emDisco.set(path, consulta);
  void consulta.then(() => {
    if (emDisco.get(path) === consulta) emDisco.delete(path);
  });
  return consulta;
}

/** Does the folder exist right now? False on absence, on error, and on a
 * probe that never answers inside its ceiling. */
export async function pastaExiste(path: string): Promise<boolean> {
  try {
    return await comPrazo(consultaPasta(path), STAT_MS);
  } catch {
    return false;
  }
}

/** The sweep's classification answer: settled inside the short window, so a
 * folder that exists NOW is decided at once and a hung probe counts as
 * missing — the watcher keeps probing it either way. */
export function pastaExisteLogo(path: string): Promise<boolean> {
  return new Promise((resolve) => {
    void pastaExiste(path).then(resolve, () => resolve(false));
    setTimeout(() => resolve(false), CLASSIFICACAO_MS);
  });
}

export type EsperaOpts = {
  /** Test seam over `fs_stat` (settles only when the disk answers). */
  stat?: (path: string) => Promise<boolean>;
  log?: (line: string) => void;
};

/** Folders still missing, keyed by path; the leaves each one carries. */
let esperando = new Map<string, Owing[]>();
/** Leaves already owned by a watcher, so later sweeps never duplicate them. */
const naEspera = new Set<number>();
/** Folders this boot gave up on: one deadline per boot, never a second. */
const expiradas = new Set<string>();
/** The ONE watcher of this boot; later sweeps join it instead of spawning
 * another. */
let vigia: Promise<void> | null = null;

function limpar(): void {
  vigia = null;
  esperando = new Map();
  naEspera.clear();
}

/** Hand waiting tabs to the boot's single watcher. Resolves when the
 * deadline runs out or every folder settled; the resume chain stays free
 * the whole time — these tabs never entered it. */
export function esperarPastas(
  targets: Owing[],
  enfileirar: (prontas: Owing[]) => void,
  opts: EsperaOpts = {},
): Promise<void> {
  for (const t of targets) {
    if (t.cwd === undefined || naEspera.has(t.leafId)) continue;
    if (expiradas.has(t.cwd)) continue;
    const grupo = esperando.get(t.cwd);
    if (grupo) grupo.push(t);
    else esperando.set(t.cwd, [t]);
    naEspera.add(t.leafId);
  }
  if (esperando.size === 0) return vigia ?? Promise.resolve();
  if (vigia === null) vigia = vigiar(enfileirar, opts).finally(limpar);
  return vigia;
}

/** Test seam: the module-level state of one boot. */
export function resetEsperarPastasForTests(): void {
  limpar();
  expiradas.clear();
  emDisco.clear();
}

async function vigiar(
  enfileirar: (prontas: Owing[]) => void,
  opts: EsperaOpts,
): Promise<void> {
  // The probe settles when the disk answers; the 10 s ceiling below releases
  // only the waiter, never this bookkeeping — so a folder whose call is
  // stuck is not asked again: one stuck call per boot, not one per tick.
  const stat = opts.stat ?? consultaPasta;
  const log = opts.log ?? ((line: string) => console.log(`[micah] ${line}`));
  const prazo = Date.now() + NAS_WAIT_MS;
  /** One pending query per folder, released by the disk's own answer. */
  const emConsulta = new Set<string>();
  await new Promise<void>((done) => {
    const terminar = () => {
      clearInterval(timer);
      done();
    };
    const tick = () => {
      if (esperando.size === 0) return terminar();
      if (Date.now() >= prazo) {
        const resto = [...esperando.entries()];
        esperando.clear();
        for (const [cwd, grupo] of resto) {
          expiradas.add(cwd);
          for (const t of grupo)
            log(
              `pasta ainda ausente após 180 s; aba fria com âncora intacta: ${t.cwd}`,
            );
        }
        return terminar();
      }
      for (const [cwd] of esperando) {
        if (emConsulta.has(cwd)) continue;
        emConsulta.add(cwd);
        const resposta = stat(cwd);
        void resposta
          .catch(() => false)
          .finally(() => {
            emConsulta.delete(cwd);
          });
        void comPrazo(resposta, STAT_MS)
          .catch(() => false)
          .then((existe) => {
            const atual = esperando.get(cwd);
            if (!atual || !existe) return;
            esperando.delete(cwd);
            for (const t of atual) naEspera.delete(t.leafId);
            enfileirar(atual);
            if (esperando.size === 0) terminar();
          });
      }
    };
    const timer = setInterval(tick, TICK_MS);
    void tick();
  });
}
