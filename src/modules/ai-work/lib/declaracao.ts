/**
 * What the AI of the tab declares of its own work, with the tool the app's
 * plugin gives the session (Rust `modules/painel.rs`): the summary of the
 * request, its steps, how much is ready, how long it still takes, and the
 * grade of each agent that ended. The call sits in the session's transcript,
 * so it is of that session and of no other.
 *
 * It is text of a model and is trusted with nothing: bounded, masked, shown
 * as plain text, and never enough for the 100%, which is the person's.
 */
import { asRecord } from "./transcript";
import { maskSecrets, truncate } from "./titles";

export const DECLARAR = "mcp__plugin_micah_painel__declarar";

/**
 * The ceiling of what the AI can say of its own work: a declaration is
 * clamped here, and the delivery the tile's orange answers to (H3) reads
 * this same number — 100 is the person's, never the AI's.
 */
export const PORCENTO_TETO = 99;

export type Declarado = {
  resumo?: string;
  etapas?: { nome: string; feita: boolean }[];
  /** 0 to 99. */
  porcento?: number;
  /** What it said before, when the newest percent is lower. */
  recuouDe?: number;
  /** When it said it would be ready, counted from the declaration itself. */
  fimMs?: number;
  /** When it last declared anything. */
  atMs: number | null;
};

/** The grade the host gave an agent, by the name the app gave the agent. */
export type Nota = { nota: number; motivo?: string };
export type Notas = ReadonlyMap<string, Nota>;

const RESUMO_MAX = 280;
const ETAPA_MAX = 80;
const ETAPAS_MAX = 12;
const NOTAS_MAX = 50;
const DIAS_7_MIN = 7 * 24 * 60;

/** One line of plain text. What does not print goes first: inside a key, it would hide it from the mask. */
function texto(value: unknown, max: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const visivel = value.replace(/[\p{Cc}\p{Cf}\p{DI}\u2800]/gu, (c) =>
    /\s/.test(c) ? c : "",
  );
  const linha = maskSecrets(visivel).replace(/\s+/g, " ").trim();
  return linha === "" ? undefined : truncate(linha, max);
}

/** A number from 0 to `max`, or a text that is one ("40%", "8,5"). */
function numero(value: unknown, max: number): number | undefined {
  const n =
    typeof value === "string" && value.trim() !== ""
      ? Number(value.trim().replace(/\s*%$/, "").replace(",", "."))
      : value;
  return typeof n === "number" && n >= 0 && n <= max ? n : undefined;
}

/** A list, also when it came as the text of one. */
function lista(value: unknown): unknown[] | undefined {
  if (typeof value !== "string") return Array.isArray(value) ? value : undefined;
  try {
    return lista(JSON.parse(value) ?? undefined);
  } catch {
    return undefined;
  }
}

/** The declaration of a request after one more call: what it does not say stays. */
export function declarar(
  antes: Declarado | undefined,
  input: Record<string, unknown>,
  atMs: number | null,
): Declarado | undefined {
  const novo: Partial<Declarado> = {};
  const resumo = texto(input.resumo, RESUMO_MAX);
  if (resumo !== undefined) novo.resumo = resumo;
  const etapas = lista(input.etapas)
    ?.slice(0, ETAPAS_MAX)
    .flatMap((item) => {
      const nome = texto(asRecord(item)?.nome ?? item, ETAPA_MAX);
      const feita = asRecord(item)?.feita;
      return nome === undefined
        ? []
        : [{ nome, feita: feita === true || feita === "true" }];
    });
  if (etapas !== undefined && etapas.length > 0) novo.etapas = etapas;
  const dito = numero(input.porcento, 100);
  if (dito !== undefined) {
    const porcento = Math.min(PORCENTO_TETO, Math.round(dito));
    const era = antes?.porcento;
    novo.porcento = porcento;
    novo.recuouDe = era !== undefined && era > porcento ? era : undefined;
  }
  const faltam = numero(input.faltam_min, DIAS_7_MIN);
  if (faltam !== undefined)
    novo.fimMs =
      faltam === 0 || atMs === null ? undefined : atMs + faltam * 60_000;
  return Object.keys(novo).length === 0 ? antes : { ...antes, ...novo, atMs };
}

const chave = (agente: string) => agente.trim().toLowerCase();

/** Adds the grades of a call to the ones given before; the last one counts. */
export function darNotas(
  notas: Map<string, Nota>,
  input: Record<string, unknown>,
): void {
  for (const item of lista(input.notas)?.slice(0, NOTAS_MAX) ?? []) {
    const dada = asRecord(item);
    const nota = numero(dada?.nota, 10);
    if (typeof dada?.agente !== "string" || nota === undefined) continue;
    const motivo = texto(dada.motivo, RESUMO_MAX);
    notas.set(chave(dada.agente), {
      nota: Math.round(nota * 10) / 10,
      ...(motivo === undefined ? {} : { motivo }),
    });
  }
}

export const notaDe = (notas: Notas, nome: string | null): Nota | undefined =>
  nome === null ? undefined : notas.get(chave(nome));

/** "nota 8,5/10" */
export const notaTexto = ({ nota }: Nota): string =>
  `nota ${String(nota).replace(".", ",")}/10`;
