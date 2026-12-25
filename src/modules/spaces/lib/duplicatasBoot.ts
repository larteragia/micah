// Boot-time separation of a saved state where more than one tab cites the
// same Claude session: the owner rule decides once, before anything resumes,
// so the same conversation never enters the resume queue twice and no pane
// replays a conversation that is already on screen elsewhere. The backend is
// asked only about the conflicting tabs, for at most 4 s: a missing or late
// answer decides by anchor and saved order, and the boot is never held past
// that.

import { invoke } from "@tauri-apps/api/core";
import { abaTargets } from "@/modules/tabs/lib/abaAutoresumePlan";
import type { AbaStatus } from "@/modules/tabs/lib/abaGate";
import { collectLeafResumes } from "@/modules/terminal/lib/panes";
import { isClaudeSessionId } from "@/modules/terminal/lib/claudeResume";
import {
  resolveDuplicates,
  type Cedida,
} from "@/modules/tabs/lib/sessionOwner";
import type { Tab } from "@/modules/tabs/lib/useTabs";

export type ConsultarAba = (keys: string[]) => Promise<AbaStatus[]>;

export const consultarAbaStatus: ConsultarAba = (keys) =>
  invoke<AbaStatus[]>("pty_aba_status", { keys });

const LIMITE_MS = 4000;

// The lowercase session an id field names, or null for anything that is not
// one: the same poison rule the saved state hydrates under.
function citou(value: string | null | undefined): string | null {
  if (typeof value !== "string" || !isClaudeSessionId(value)) return null;
  return value.toLowerCase();
}

// The sessions a tab cites, each once: its sessao and every pane anchor.
function sessoesDe(tab: Tab): string[] {
  const out = new Set<string>();
  if (tab.kind !== "terminal") return [];
  const sessao = citou(tab.sessao);
  if (sessao) out.add(sessao);
  for (const r of collectLeafResumes(tab.paneTree)) {
    const resume = citou(r.resume);
    if (resume) out.add(resume);
  }
  return [...out];
}

// The sessions cited by more than one tab. A tab that names one session
// twice (two panes of a split) counts once: a conflict needs two tabs.
function conflitosDe(tabs: ReadonlyArray<Tab>): Set<string> {
  const citadas = new Map<string, number>();
  for (const tab of tabs) {
    for (const session of sessoesDe(tab)) {
      citadas.set(session, (citadas.get(session) ?? 0) + 1);
    }
  }
  const out = new Set<string>();
  for (const [session, n] of citadas) {
    if (n > 1) out.add(session);
  }
  return out;
}

// The answer, or null when it failed or took past the limit: the boot goes
// on either way, and a missing answer is not a missing claude.
function comLimite<T>(pedido: Promise<T>, ms: number): Promise<T | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), ms);
    pedido.then(
      (valor) => {
        clearTimeout(timer);
        resolve(valor);
      },
      () => {
        clearTimeout(timer);
        resolve(null);
      },
    );
  });
}

function nomeDa(tabs: ReadonlyArray<Tab>, id: number): string {
  const tab = tabs.find((t) => t.id === id);
  return tab && tab.kind === "terminal"
    ? (tab.customTitle ?? tab.title)
    : String(id);
}

export async function separarDuplicatas(
  tabs: ReadonlyArray<Tab>,
  consultar: ConsultarAba,
): Promise<{ tabs: Tab[]; cedidas: Cedida[] }> {
  const conflitos = conflitosDe(tabs);
  if (conflitos.size === 0) return { tabs: tabs as Tab[], cedidas: [] };

  // Only the keys of the conflicting tabs are asked about, each once, in
  // tree order; the answer is an array aligned with them.
  const chaves: string[] = [];
  const folhasDaChave = new Map<string, number[]>();
  for (const tab of tabs) {
    if (tab.kind !== "terminal") continue;
    if (!sessoesDe(tab).some((s) => conflitos.has(s))) continue;
    for (const alvo of abaTargets([tab])) {
      const folhas = folhasDaChave.get(alvo.key);
      if (folhas) folhas.push(alvo.leafId);
      else {
        folhasDaChave.set(alvo.key, [alvo.leafId]);
        chaves.push(alvo.key);
      }
    }
  }

  const live = new Map<number, string>();
  if (chaves.length > 0) {
    const resposta = await comLimite(consultar(chaves), LIMITE_MS);
    if (resposta) {
      for (let i = 0; i < chaves.length && i < resposta.length; i++) {
        const status = resposta[i];
        // Only the word of the process itself binds a live proof.
        if (!status?.claude_session_sure) continue;
        const id = citou(status.claude_session);
        if (id === null) continue;
        for (const leafId of folhasDaChave.get(chaves[i]) ?? []) {
          live.set(leafId, id);
        }
      }
    }
  }

  const resultado = resolveDuplicates(tabs, live);
  for (const c of resultado.cedidas) {
    console.info(
      `[micah] a sessão ${c.session.slice(0, 8)} citada pela aba "${nomeDa(tabs, c.tabId)}" fica na aba "${nomeDa(tabs, c.ownerTabId)}"`,
    );
  }
  return resultado;
}
