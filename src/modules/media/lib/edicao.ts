export type MediaTipo = "video" | "imagem";
export type Orientacao = "16:9" | "9:16" | "4:5" | "1:1";
export type Rota = "nuvem-kling" | "local-h3";

export const FORMATO = 1;
export const SEM_CLIENTE = "sem-cliente";

/** The first one is the default. */
export const ORIENTACOES: Record<MediaTipo, readonly Orientacao[]> = {
  video: ["16:9", "9:16"],
  imagem: ["4:5", "1:1"],
};

/** Fixed title of the tab; the project name is its second line. */
export const TITULO_DA_ABA: Record<MediaTipo, string> = {
  video: "Vídeo / Filme",
  imagem: "Imagem",
};

export const ROTA_PADRAO: Rota = "nuvem-kling";

/** What each route is called in the `Rota:` field of the media card. */
export const ROTA_NO_CARD: Record<Rota, "externa" | "local-h3"> = {
  "nuvem-kling": "externa",
  "local-h3": "local-h3",
};

export type Edicao = {
  formato: typeof FORMATO;
  revisao: number;
  tipo: MediaTipo;
  nome: string;
  orientacao: Orientacao;
  rota: Rota;
  /** Fields from a newer Micah travel through a save untouched. */
  [extra: string]: unknown;
};

export type EdicaoPatch = Partial<Pick<Edicao, "nome" | "orientacao" | "rota">>;

export type ParseResult =
  | { ok: true; edicao: Edicao }
  | { ok: false; motivo: string };

const NOME_INICIAL: Record<MediaTipo, string> = {
  video: "Novo filme",
  imagem: "Novo carrossel",
};

const MAX_NOME = 120;
const MAX_SLUG = 60;
const RESERVADO_NO_WINDOWS = /^(con|prn|aux|nul|com\d|lpt\d)$/;

/** Collapses whitespace and control characters; null when nothing is left. */
export function normalizarNome(nome: string): string | null {
  const limpo = nome
    .normalize("NFC")
    .replace(/[\s\p{Cc}]+/gu, " ")
    .trim();
  return [...limpo].slice(0, MAX_NOME).join("").trim() || null;
}

export function nomeInicial(
  tipo: MediaTipo,
  emUso: Iterable<string> = [],
): string {
  const base = NOME_INICIAL[tipo];
  const usados = new Set(emUso);
  let nome = base;
  for (let n = 2; usados.has(nome); n++) nome = `${base} ${n}`;
  return nome;
}

/** Folder name for a project: plain ASCII, valid on Linux and Windows. */
export function slugDoNome(nome: string, tipo: MediaTipo): string {
  const slug = nome
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, MAX_SLUG)
    .replace(/^-+|-+$/g, "");
  if (!slug) return tipo;
  return RESERVADO_NO_WINDOWS.test(slug) ? `${tipo}-${slug}` : slug;
}

export function caminhoDoProjeto(
  nome: string,
  tipo: MediaTipo,
  cliente: string = SEM_CLIENTE,
): string {
  return `${cliente}/${slugDoNome(nome, tipo)}`;
}

export function novaEdicao(tipo: MediaTipo, nome: string): Edicao {
  return {
    formato: FORMATO,
    revisao: 1,
    tipo,
    nome: normalizarNome(nome) ?? NOME_INICIAL[tipo],
    orientacao: ORIENTACOES[tipo][0],
    rota: ROTA_PADRAO,
  };
}

/**
 * Absent orientation or route fall back to the default; a value this version
 * does not know is an error, so a newer document is never saved downgraded.
 */
export function lerEdicao(valor: unknown): ParseResult {
  if (typeof valor !== "object" || valor === null || Array.isArray(valor))
    return falha("o arquivo não é um objeto");
  const bruto = valor as Record<string, unknown>;
  const { formato, revisao, tipo, nome, rota = ROTA_PADRAO } = bruto;
  if (formato !== FORMATO) return falha(`formato ${mostrar(formato)}`);
  if (!Number.isSafeInteger(revisao) || (revisao as number) < 1)
    return falha(`revisão ${mostrar(revisao)}`);
  if (tipo !== "video" && tipo !== "imagem")
    return falha(`tipo ${mostrar(tipo)}`);
  const nomeLido = typeof nome === "string" ? normalizarNome(nome) : null;
  if (!nomeLido) return falha("projeto sem nome");
  const { orientacao = ORIENTACOES[tipo][0] } = bruto;
  if (!ORIENTACOES[tipo].includes(orientacao as Orientacao))
    return falha(`orientação ${mostrar(orientacao)} em ${tipo}`);
  if (typeof rota !== "string" || !Object.keys(ROTA_NO_CARD).includes(rota))
    return falha(`rota ${mostrar(rota)}`);
  return {
    ok: true,
    edicao: {
      ...bruto,
      formato: FORMATO,
      revisao: revisao as number,
      tipo,
      nome: nomeLido,
      orientacao: orientacao as Orientacao,
      rota: rota as Rota,
    },
  };
}

/** Returns the same object when the patch changes nothing worth saving. */
export function alterarEdicao(edicao: Edicao, patch: EdicaoPatch): Edicao {
  const nome =
    patch.nome === undefined ? edicao.nome : normalizarNome(patch.nome);
  const orientacao = patch.orientacao ?? edicao.orientacao;
  const proxima: Edicao = {
    ...edicao,
    nome: nome ?? edicao.nome,
    orientacao: ORIENTACOES[edicao.tipo].includes(orientacao)
      ? orientacao
      : edicao.orientacao,
    rota: patch.rota ?? edicao.rota,
  };
  const igual =
    proxima.nome === edicao.nome &&
    proxima.orientacao === edicao.orientacao &&
    proxima.rota === edicao.rota;
  return igual ? edicao : proxima;
}

function falha(motivo: string): ParseResult {
  return { ok: false, motivo };
}

function mostrar(valor: unknown): string {
  return valor === undefined ? "ausente" : JSON.stringify(valor).slice(0, 40);
}
