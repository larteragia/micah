#!/usr/bin/env node
/**
 * Fixture de DESIGN do painel AI at Work (criterio 1 do card
 * docs/ai-work-visual-tahoe-2026-12-08.md): o estado que as capturas "antes"
 * e "depois" mostram, tudo sintetico e em portugues, com nenhum dado de sessao
 * real. E um arquivo a parte da fixture e do roteiro da prova do card anterior
 * (aiwork-fixture.mjs, prove-ai-work.mjs); deles vem os formatos de linha.
 *
 * Uma aba com uma sessao que tem, nesta ordem e com carimbos crescentes:
 *   pedido do usuario ("conserta o login e escreve o teste"),
 *   fala do modelo, leitura (Read), edicao (Edit, patch de +3 -1),
 *   escrita de arquivo novo (Write, patch vazio, 5 linhas),
 *   um comando Bash com is_error (o que a linha com erro expandida mostra),
 *   duas delegações (Agent) e,
 *   por ultimo, um comando Bash SEM resultado: fica em andamento.
 * Mais dois sub-agentes da mesma sessao: um AINDA RODANDO (sem end_turn;
 *   leitura, edicao e um comando pendente) e um TERMINADO (end_turn, tres
 *   acoes e a fala final).
 * E uma segunda aba, num diretorio sem sessao, para o estado "vazio".
 *
 * A chamada sem resposta (t4) e a ULTIMA linha do assistente da sessao. Ela
 * ficava entre o comando com erro e as delegações; pelo produto novo (card
 * docs/ai-work-estado-real-e-horas-2026-12-09.md), uma chamada pendente
 * seguida de linha do assistente de OUTRA mensagem e interrompida, e ela nao
 * chegaria "em andamento" ao repouso. Todo `tool_use` desta sessao e uma
 * mensagem propria (`message.id`), menos o que o roteiro anexa de proposito
 * na mensagem de t4 (MENSAGEM_PENDENTE), que e paralelo e fica em andamento.
 * Para os outros horarios nao mudarem, o lugar de t4 (`n = 8`) e queimado.
 *
 * Dois modos de carimbo:
 *   fixo (padrao)     os carimbos sao FIXOS (09:41 de 08/12): as capturas
 *                     "antes" de docs/provas/ai-work-design/ mostram estes
 *                     horarios. O id da sessao e sorteado a cada geracao (o
 *                     Rust exige um uuid); e a unica coisa que muda entre duas
 *                     geracoes.
 *   `--relativo`      os mesmos carimbos relativos ao agora, na mesma ordem e
 *                     distancias: a ultima linha de qualquer fluxo e o instante
 *                     da geracao. E o modo da prova (card de defeito): na
 *                     fixture fixa todo fluxo esta sem atividade ha mais de
 *                     uma hora e o que estava em andamento viraria "sem
 *                     atividade". A sessao abre com duas linhas de dias
 *                     anteriores (anteontem e ontem, ao relogio de parede da
 *                     fixture fixa), para os tres formatos de data do painel;
 * e
 *                     ha uma terceira aba, `parada`, com uma sessao cujo fluxo
 *                     parou ha 75 minutos numa chamada sem resposta (o ultimo
 *                     carimbo e o mtime do arquivo), para o estado "sem
 *                     atividade".
 *
 * Nada aqui aponta para o HOME de quem roda: tudo nasce em <diretorio>.
 *
 *   node scripts/fixtures/aiwork-design-fixture.mjs <diretorio> [--tema light|dark|system] [--tema-id <id>] [--relativo]
 *
 * Grava tambem o estado das abas (<dir>/xdg-data/app.orvoton.micah/
 * micah-spaces.json) e a preferencia de tema na store do app (micah-settings.json,
 * chaves `theme` e `themeId`), ambos ANTES de o app subir. `--tema` padrao e
 * light; `--tema-id` escolhe o tema nomeado (claude, micah-default, kanagawa,
 * nord...; os ids estao em src/modules/theme/themes/); sem ele fica o padrao.
 * O diretorio e a base de uma instancia isolada: HOME, XDG_* e o diretorio
 * aberto pelo app ficam dentro dele.
 */
import { mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  DESCRICAO_PASSO_PARADO,
  FUSO,
  carimbo,
  fimDeTurno,
  idMensagem,
  linhaTranscript,
  mungeProjectDir,
  quandoNoFuso,
  toolResult,
  toolUse,
} from "./aiwork-fixture.mjs";

export { DESCRICAO_PASSO_PARADO };

export const MODELO = "glm-5.4";
/** `agent-` + 16 hex minusculos, como o Rust aceita. */
export const AGENTE_RODANDO = "agent-a1b2c3d4e5f60718";
export const AGENTE_PRONTO = "agent-9f8e7d6c5b4a3210";
/** Ids das chamadas `Agent`; o meta.json de cada sub-agente carrega o mesmo. */
export const TOOL_USE_RODANDO = "toolu_A1Rodando0001";
export const TOOL_USE_PRONTO = "toolu_B2Pronto0002";
export const DESCRICAO_RODANDO = "Confere os testes do cadastro";
export const DESCRICAO_PRONTO = "Escreve a documentação do login";
export const PEDIDO = "conserta o login e escreve o teste";
export const TITULO_ABA_RICA = "login";
export const TITULO_ABA_VAZIA = "vazia";
export const TITULO_ABA_PARADA = "parada";
/**
 * `message.id` da chamada que fica em andamento (t4, a ultima linha do
 * assistente). O que o roteiro anexa para "17 em andamento" entra nesta mesma
 * mensagem: em outra, t4 viraria interrompida.
 */
export const MENSAGEM_PENDENTE = idMensagem("aChamadaQueFicouEmAndamento");
/** Textos das duas linhas de abertura, so na fixture relativa. */
export const FALA_ANTEONTEM = "Deixei anotado o que faltava no login.";
export const PEDIDO_ONTEM = "Levanta o que ainda falta no login";

/** Primeiro carimbo da sessao no modo fixo: 12:41:03 UTC = 09:41:03 em Brasilia. */
export const T0 = Date.parse("2026-12-08T12:41:03Z");
/** Relogio de parede, em Brasilia, das linhas de dias anteriores da fixture relativa: o da fixture fixa. */
const HORA_DA_FIXA = [9, 41, 3];
/** Minutos sem atividade do fluxo da aba `parada` (o produto corta em 60; a margem cobre a demora do roteiro). */
const MINUTOS_PARADO = 75;

export const CAMINHOS = {
  login: "src/login.ts",
  teste: "tests/login.test.ts",
  cadastro: "tests/cadastro.test.ts",
  plano: "plano.md",
  readme: "docs/README.md",
  docsLogin: "docs/login.md",
};

const LOGIN_ANTES = `import { achaUsuario, token } from "./conta";

export async function login(usuario: string, senha: string) {
  const conta = await achaUsuario(usuario);
  if (senha === conta.senha) {
    return token(conta);
  }
  return null;
}
`;
const LOGIN_DEPOIS = `import { achaUsuario, token } from "./conta";

export async function login(usuario: string, senha: string) {
  const conta = await achaUsuario(usuario);
  if (conta.bloqueada) return null;
  if (verificaSenha(senha, conta.hash)) {
    registraTentativa(conta.id);
    return token(conta);
  }
  return null;
}
`;
const TESTE = `import { login } from "../src/login";

test("login aceita a senha certa", async () => {
  expect(await login("ana", "correta")).not.toBeNull();
});
`;
const CADASTRO_ANTES = `test("cadastro recusa e-mail repetido", () => {
  const antes = contaCom("ana@exemplo.teste");
  expect(cadastra("ana@exemplo.teste", antes)).toBeNull();
});
`;
const CADASTRO_DEPOIS = `test("cadastro recusa e-mail repetido", () => {
  const antes = contaCom("ana@exemplo.teste");
  expect(cadastra("ana@exemplo.teste", "correta")).toBeNull();
  expect(chaPorEmail("ana@exemplo.teste")).toBe(antes);
});
`;
const PLANO = `Plano sintetico do conserto do login

1. Trocar a comparacao direta de senha por verificaSenha.
2. Registrar a tentativa antes de emitir o token.
3. Escrever o teste em tests/login.test.ts.
`;
const README = `Documentacao do projeto

- login: como a autenticacao funciona
- cadastro: regras de e-mail unico
`;
const DOCS_LOGIN = `# Login

A senha e conferida com verificaSenha e a tentativa e registrada.
O token sai de token(conta) depois da conferencia.
`;
const LINT = `src/login.ts:6:7 lint/correctness/noUndeclaredVariables ━━━━━━━━━━━━━━━━━━━━

  ✖ A função verificaSenha não está declarada neste arquivo.

  > 6 │   if (verificaSenha(senha, conta.hash)) {
      │       ^^^^^^^^^^^^^^

  ℚ Faltou o import: import { verificaSenha } from "./senha".

Checked 14 files in 381ms. Found 1 error.
`;

function escrever(caminho, conteudo) {
  mkdirSync(dirname(caminho), { recursive: true });
  writeFileSync(caminho, conteudo);
}

function base(cwd, sessionId) {
  return { cwd, sessionId, version: "2.1.112", gitBranch: "main", type: "user" };
}

const pedido = (cwd, sessionId, texto, ts) =>
  linhaTranscript({
    ...base(cwd, sessionId),
    isSidechain: false,
    userType: "external",
    timestamp: carimbo(ts),
    message: { role: "user", content: texto },
  });

/** Fala do modelo no meio de um turno (o harness grava stop_reason nulo), na sua propria mensagem. */
const fala = (cwd, sessionId, texto, ts, mensagem = idMensagem(`fala${carimbo(ts)}`)) =>
  linhaTranscript({
    ...base(cwd, sessionId),
    type: "assistant",
    timestamp: carimbo(ts),
    message: {
      id: mensagem,
      role: "assistant",
      model: MODELO,
      stop_reason: null,
      content: [{ type: "text", text: texto }],
    },
  });

/** Resultado de ferramenta que deu errado: e o is_error no bloco que o fold le. */
const resultadoComErro = (cwd, sessionId, toolUseId, conteudo, resultado, ts) =>
  linhaTranscript({
    ...base(cwd, sessionId),
    timestamp: carimbo(ts),
    message: {
      role: "user",
      content: [{ type: "tool_result", tool_use_id: toolUseId, content: conteudo, is_error: true }],
    },
    toolUseResult: resultado,
  });

/** Leitura com o resultado que o harness devolve (linhas numeradas + toolUseResult). */
function leitura(cwd, sessionId, id, caminho, ts, linhas) {
  const corpo = `${linhas.join("\n")}\n`;
  const numerado = linhas.map((l, i) => `${String(i + 1).padStart(6)}|${l}`).join("\n");
  return [
    toolUse(cwd, sessionId, id, "Read", { file_path: caminho }, ts()),
    toolResult(
      cwd,
      sessionId,
      id,
      `${numerado}\n`,
      {
        type: "text",
        filePath: caminho,
        content: corpo,
        numLines: linhas.length,
        startLine: 1,
        totalLines: linhas.length,
      },
      ts(),
    ),
  ];
}

function edicao(cwd, sessionId, id, caminho, ts, antes, velho, novo, patch) {
  return [
    toolUse(cwd, sessionId, id, "Edit", { file_path: caminho, old_string: velho, new_string: novo }, ts()),
    toolResult(
      cwd,
      sessionId,
      id,
      `The file ${caminho} has been updated successfully.`,
      { filePath: caminho, oldString: velho, newString: novo, originalFile: antes, structuredPatch: patch },
      ts(),
    ),
  ];
}

/** Arquivo recem-criado: o harness responde com patch vazio e o conteudo. */
function escritaNova(cwd, sessionId, id, caminho, ts, conteudo) {
  return [
    toolUse(cwd, sessionId, id, "Write", { file_path: caminho, content: conteudo }, ts()),
    toolResult(
      cwd,
      sessionId,
      id,
      `File created successfully at: ${caminho}`,
      { type: "create", filePath: caminho, content: conteudo, structuredPatch: [] },
      ts(),
    ),
  ];
}

const comando = (cwd, sessionId, id, ts, comandoTexto, descricao, mensagem = idMensagem(id)) =>
  toolUse(cwd, sessionId, id, "Bash", { command: comandoTexto, description: descricao }, ts, "tool_use", mensagem);

/**
 * A sessao principal da aba rica (do pedido a chamada que ficou em andamento).
 * `base` e o carimbo da primeira linha fixa; com `diasAnteriores`, duas linhas
 * de antes de hoje abrem a sessao (anteontem e ontem, ao relogio de parede da
 * fixture fixa, contados a partir de `agora` no fuso de Brasilia).
 */
export function transcriptPrincipal(cwd, sessionId, { base = T0, diasAnteriores = false, agora = Date.now() } = {}) {
  let n = 0;
  const ts = () => base + 7000 * n++;
  const f = (rel) => join(cwd, CAMINHOS[rel]);
  const abertura = diasAnteriores
    ? [
        fala(cwd, sessionId, FALA_ANTEONTEM, quandoNoFuso(2, HORA_DA_FIXA, FUSO, agora), idMensagem("aberturaAnteontem")),
        pedido(cwd, sessionId, PEDIDO_ONTEM, quandoNoFuso(1, HORA_DA_FIXA, FUSO, agora)),
      ]
    : [];
  return [
    ...abertura,
    pedido(cwd, sessionId, PEDIDO, ts()),
    fala(cwd, sessionId, "Vou ler o login, trocar a comparação direta de senha e escrever o teste.", ts()),
    ...leitura(cwd, sessionId, "t1", f("login"), ts, LOGIN_ANTES.trimEnd().split("\n")),
    ...edicao(
      cwd,
      sessionId,
      "t2",
      f("login"),
      ts,
      LOGIN_ANTES,
      "  if (senha === conta.senha) {",
      "  if (conta.bloqueada) return null;\n  if (verificaSenha(senha, conta.hash)) {\n    registraTentativa(conta.id);",
      [
        {
          oldStart: 4,
          oldLines: 1,
          newLines: 3,
          lines: [
            "   const conta = await achaUsuario(usuario);",
            "-  if (senha === conta.senha) {",
            "+  if (conta.bloqueada) return null;",
            "+  if (verificaSenha(senha, conta.hash)) {",
            "+    registraTentativa(conta.id);",
            "     return token(conta);",
          ],
        },
      ],
    ),
    ...escritaNova(cwd, sessionId, "t3", f("teste"), ts, TESTE),
    // O lugar da chamada que ficou em andamento (t4), queimado: as linhas
    // seguintes mantem os horarios das capturas "antes".
    ...(n++, []),
    comando(cwd, sessionId, "t5", ts(), "pnpm lint", "o lint"),
    resultadoComErro(cwd, sessionId, "t5", LINT, { stdout: "", stderr: LINT, interrupted: false, isImage: false }, ts()),
    toolUse(
      cwd,
      sessionId,
      TOOL_USE_RODANDO,
      "Agent",
      {
        description: DESCRICAO_RODANDO,
        prompt: "Confira se os testes do cadastro cobrem o e-mail repetido e complete o que faltar",
        subagent_type: "Explore",
      },
      ts(),
    ),
    toolResult(
      cwd,
      sessionId,
      TOOL_USE_RODANDO,
      `Launched agent ${AGENTE_RODANDO}`,
      { agentId: AGENTE_RODANDO, status: "async_launched" },
      ts(),
    ),
    toolUse(
      cwd,
      sessionId,
      TOOL_USE_PRONTO,
      "Agent",
      {
        description: DESCRICAO_PRONTO,
        prompt: "Escreva a documentação do login em docs/login.md",
        subagent_type: "Explore",
      },
      ts(),
    ),
    toolResult(
      cwd,
      sessionId,
      TOOL_USE_PRONTO,
      `Launched agent ${AGENTE_PRONTO}`,
      { agentId: AGENTE_PRONTO, status: "async_launched" },
      ts(),
    ),
    // A chamada sem resposta, por ultimo: e a unica forma de ficar em andamento.
    comando(cwd, sessionId, "t4", ts(), "pnpm test tests/login.test.ts", "os testes do login", MENSAGEM_PENDENTE),
  ].join("");
}

/** Sub-agente que ainda roda: leitura, edicao e um comando sem resposta; sem end_turn. */
export function transcriptAgenteRodando(cwd, sessionId, base = T0) {
  let n = 0;
  const ts = () => base + 60_000 + 9000 * n++;
  const f = (rel) => join(cwd, CAMINHOS[rel]);
  return [
    pedido(cwd, sessionId, "Confira se os testes do cadastro cobrem o e-mail repetido e complete o que faltar", ts()),
    ...leitura(cwd, sessionId, "sr1", f("cadastro"), ts, CADASTRO_ANTES.trimEnd().split("\n")),
    ...edicao(
      cwd,
      sessionId,
      "sr2",
      f("cadastro"),
      ts,
      CADASTRO_ANTES,
      '  expect(cadastra("ana@exemplo.teste", antes)).toBeNull();',
      '  expect(cadastra("ana@exemplo.teste", "correta")).toBeNull();\n  expect(chaPorEmail("ana@exemplo.teste")).toBe(antes);',
      [
        {
          oldStart: 3,
          oldLines: 1,
          newLines: 2,
          lines: [
            "   const antes = contaCom(\"ana@exemplo.teste\");",
            "-  expect(cadastra(\"ana@exemplo.teste\", antes)).toBeNull();",
            "+  expect(cadastra(\"ana@exemplo.teste\", \"correta\")).toBeNull();",
            "+  expect(chaPorEmail(\"ana@exemplo.teste\")).toBe(antes);",
          ],
        },
      ],
    ),
    comando(cwd, sessionId, "sr3", ts(), "pnpm test tests/cadastro.test.ts", "os testes do cadastro"),
  ].join("");
}

/** Sub-agente terminado: leitura, arquivo novo e um comando; fecha com end_turn. */
export function transcriptAgentePronto(cwd, sessionId, base = T0) {
  let n = 0;
  const ts = () => base + 90_000 + 9000 * n++;
  const f = (rel) => join(cwd, CAMINHOS[rel]);
  return [
    pedido(cwd, sessionId, "Escreva a documentação do login em docs/login.md", ts()),
    ...leitura(cwd, sessionId, "sp1", f("readme"), ts, README.trimEnd().split("\n")),
    ...escritaNova(cwd, sessionId, "sp2", f("docsLogin"), ts, DOCS_LOGIN),
    comando(cwd, sessionId, "sp3", ts(), "ls docs", "a lista de docs"),
    toolResult(
      cwd,
      sessionId,
      "sp3",
      "README.md\nlogin.md\n",
      { stdout: "README.md\nlogin.md\n", stderr: "", interrupted: false, isImage: false },
      ts(),
    ),
    fimDeTurno(cwd, sessionId, "Documentação do login escrita em docs/login.md.", ts()),
  ].join("");
}

/**
 * A aba `parada` da fixture relativa: uma sessao que parou ha `pendente` ms
 * numa chamada sem resposta. So a fixture relativa a tem: na fixa, tudo e de
 * um fluxo sem atividade.
 */
function transcriptParada(cwd, sessionId, pendente) {
  const pedidoEm = pendente - 5 * 60_000;
  const leituraEm = pedidoEm + 60_000;
  const rascunho = join(cwd, "rascunho-parada.txt");
  return [
    pedido(cwd, sessionId, "Confere o rascunho que ficou para depois", pedidoEm),
    toolUse(cwd, sessionId, "zp0", "Read", { file_path: rascunho }, leituraEm),
    toolResult(
      cwd,
      sessionId,
      "zp0",
      "     1|MARCO-RASCUNHO-PARADA\n",
      {
        type: "text",
        filePath: rascunho,
        content: "MARCO-RASCUNHO-PARADA\n",
        numLines: 1,
        startLine: 1,
        totalLines: 1,
      },
      leituraEm + 4000,
    ),
    comando(cwd, sessionId, "zp1", pendente, "pnpm test", DESCRICAO_PASSO_PARADO),
  ].join("");
}

/** O maior carimbo de linha de um transcript ja montado. */
function maiorCarimbo(texto) {
  let maior = Number.NEGATIVE_INFINITY;
  for (const linha of texto.split("\n")) {
    if (!linha.startsWith("{")) continue;
    const ms = Date.parse(JSON.parse(linha).timestamp);
    if (ms > maior) maior = ms;
  }
  return maior;
}

const SESSAO_FALSA = "00000000-0000-4000-8000-000000000000";
/**
 * Da primeira linha fixa a ultima de qualquer fluxo da fixture: e quanto a
 * fixture relativa fica no passado, para a ultima linha nascer no instante
 * da geracao (e o painel comecar "ao vivo").
 */
export const DURACAO =
  Math.max(
    maiorCarimbo(transcriptPrincipal("/fixture", SESSAO_FALSA)),
    maiorCarimbo(transcriptAgenteRodando("/fixture", SESSAO_FALSA)),
    maiorCarimbo(transcriptAgentePronto("/fixture", SESSAO_FALSA)),
  ) - T0;

/** O que vai na store: as chaves `theme` e `themeId` que settings/store.ts le no boot. */
export function preferenciasDeTema(tema, temaId = null) {
  return temaId ? { theme: tema, themeId: temaId } : { theme: tema };
}

/**
 * Estado das abas que o app restaura no boot: [T0 login (rica), T1 vazia, e
 * com `parada`, T2 parada], aba ativa T0. O formato e o mesmo da fixture da
 * prova.
 */
export function estadoDosEspacos(alpha, vazio, parada = null) {
  const agora = Date.now();
  const espaco = { id: "default", name: "Default", root: alpha, env: { kind: "local" }, createdAt: agora, updatedAt: agora };
  const terminal = (cwd, customTitle) => ({ kind: "terminal", tree: { kind: "leaf", cwd, active: true }, customTitle });
  return {
    spaces: [espaco],
    activeId: espaco.id,
    [`state:${espaco.id}`]: {
      tabs: [terminal(alpha, TITULO_ABA_RICA), terminal(vazio, TITULO_ABA_VAZIA), ...(parada ? [terminal(parada, TITULO_ABA_PARADA)] : [])],
      activeTabIndex: 0,
      activeTabIndexByPane: { workspace: 0, left: 0 },
    },
  };
}

/**
 * Monta tudo em `diretorio` e devolve os caminhos e ids que o roteiro usa.
 * `relativo` muda os carimbos (e acrescenta a aba `parada`); `agora` e
 * `session` sao os de `recarimbar`, para regravar a mesma fixture.
 */
export function createDesignFixture(
  diretorio,
  { tema = "light", temaId = null, relativo = false, agora = Date.now(), session = randomUUID() } = {},
) {
  const home = join(diretorio, "home");
  const alpha = join(diretorio, "alpha");
  const vazio = join(diretorio, "vazio");
  const xdg = {
    configHome: join(diretorio, "xdg-config"),
    dataHome: join(diretorio, "xdg-data"),
    cacheHome: join(diretorio, "xdg-cache"),
    stateHome: join(diretorio, "xdg-state"),
    runtimeDir: join(diretorio, "run"),
  };
  for (const dir of [home, alpha, vazio, ...Object.values(xdg)]) {
    mkdirSync(dir, { recursive: true });
  }

  // No disco os arquivos ja estao como as edicoes do transcript os deixaram.
  const files = {};
  escrever(join(alpha, CAMINHOS.login), LOGIN_DEPOIS);
  escrever(join(alpha, CAMINHOS.teste), TESTE);
  escrever(join(alpha, CAMINHOS.cadastro), CADASTRO_DEPOIS);
  escrever(join(alpha, CAMINHOS.plano), PLANO);
  escrever(join(alpha, CAMINHOS.readme), README);
  escrever(join(alpha, CAMINHOS.docsLogin), DOCS_LOGIN);
  for (const rel of Object.keys(CAMINHOS)) files[rel] = join(alpha, CAMINHOS[rel]);

  const base = relativo ? agora - DURACAO : T0;
  const dirTranscript = join(home, ".claude", "projects", mungeProjectDir(alpha));
  const transcript = join(dirTranscript, `${session}.jsonl`);
  escrever(transcript, transcriptPrincipal(alpha, session, { base, diasAnteriores: relativo, agora }));
  const dirSub = join(dirTranscript, session, "subagents");
  const subagents = {
    rodando: {
      id: AGENTE_RODANDO,
      transcript: join(dirSub, `${AGENTE_RODANDO}.jsonl`),
      meta: join(dirSub, `${AGENTE_RODANDO}.meta.json`),
    },
    pronto: {
      id: AGENTE_PRONTO,
      transcript: join(dirSub, `${AGENTE_PRONTO}.jsonl`),
      meta: join(dirSub, `${AGENTE_PRONTO}.meta.json`),
    },
  };
  escrever(subagents.rodando.transcript, transcriptAgenteRodando(alpha, session, base));
  escrever(subagents.rodando.meta, `${JSON.stringify({ toolUseId: TOOL_USE_RODANDO })}\n`);
  escrever(subagents.pronto.transcript, transcriptAgentePronto(alpha, session, base));
  escrever(subagents.pronto.meta, `${JSON.stringify({ toolUseId: TOOL_USE_PRONTO })}\n`);

  // A aba `parada`, so na fixture relativa: o fluxo parou de verdade, com o
  // mtime no passado (um arquivo recem-escrito contaria como atividade).
  let parada = null;
  if (relativo) {
    const diretorioParada = join(diretorio, "parada");
    mkdirSync(diretorioParada, { recursive: true });
    escrever(join(diretorioParada, "rascunho-parada.txt"), "MARCO-RASCUNHO-PARADA\nrascunho da aba cujo fluxo parou\n");
    const sessaoParada = randomUUID();
    const transcriptParadaPath = join(home, ".claude", "projects", mungeProjectDir(diretorioParada), `${sessaoParada}.jsonl`);
    const pendente = agora - MINUTOS_PARADO * 60_000;
    escrever(transcriptParadaPath, transcriptParada(diretorioParada, sessaoParada, pendente));
    utimesSync(transcriptParadaPath, pendente / 1000, pendente / 1000);
    parada = { diretorio: diretorioParada, session: sessaoParada, transcript: transcriptParadaPath, pendente };
  }

  const espacos = join(xdg.dataHome, "app.orvoton.micah", "micah-spaces.json");
  escrever(espacos, JSON.stringify(estadoDosEspacos(alpha, vazio, parada?.diretorio), null, 2));
  const settings = join(xdg.dataHome, "app.orvoton.micah", "micah-settings.json");
  escrever(settings, `${JSON.stringify(preferenciasDeTema(tema, temaId))}\n`);

  return { diretorio, home, xdg, alpha, vazio, files, session, transcript, subagents, espacos, settings, tema, temaId, relativo, base, agora, parada };
}

/**
 * Re_grava os transcripts da sessao e dos dois sub-agentes da fixture
 * RELATIVA com o mesmo conteudo e outro `agora`: so os carimbos mudam, e a
 * ultima linha volta a ser o instante da chamada. E como o roteiro devolve
 * "ao vivo" a uma instancia que demorou a subir: pela regra do produto,
 * recarregar a pagina nao rearma o selo, so um carimbo de linha mais novo.
 * Os arquivos mantem o tamanho (os carimbos sao ISO de mesmo tamanho), e o
 * roteiro recarrega a pagina em seguida.
 */
export function recarimbar(fx, agora = Date.now()) {
  if (!fx.relativo) throw new Error('so a fixture relativa re_carimba: a fixa e a das capturas "antes"');
  const base = agora - DURACAO;
  escrever(fx.transcript, transcriptPrincipal(fx.alpha, fx.session, { base, diasAnteriores: true, agora }));
  escrever(fx.subagents.rodando.transcript, transcriptAgenteRodando(fx.alpha, fx.session, base));
  escrever(fx.subagents.pronto.transcript, transcriptAgentePronto(fx.alpha, fx.session, base));
  return base;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  // O diretorio vem primeiro; o que vem depois de cada flag e o valor dela.
  const diretorio = args[0] && !args[0].startsWith("--") ? args[0] : undefined;
  const valor = (nome) => {
    const i = args.indexOf(`--${nome}`);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const tema = valor("tema") ?? "light";
  const temaId = valor("tema-id") ?? null;
  const relativo = args.includes("--relativo");
  if (!diretorio) {
    console.error("uso: node scripts/fixtures/aiwork-design-fixture.mjs <diretorio> [--tema light|dark|system] [--tema-id <id>] [--relativo]");
    process.exit(2);
  }
  if (!["light", "dark", "system"].includes(tema)) {
    console.error("aiwork-design-fixture: --tema espera light, dark ou system");
    process.exit(2);
  }
  const fx = createDesignFixture(diretorio, { tema, temaId, relativo });
  console.log(
    JSON.stringify(
      {
        diretorio: fx.diretorio,
        home: fx.home,
        alpha: fx.alpha,
        vazio: fx.vazio,
        xdg: fx.xdg,
        sessao: fx.session,
        transcript: fx.transcript,
        subagentes: fx.subagents,
        relativo: fx.relativo,
        base: new Date(fx.base).toISOString(),
        parada: fx.parada,
        espacos: fx.espacos,
        settings: fx.settings,
        tema: fx.tema,
        temaId: fx.temaId,
      },
      null,
      2,
    ),
  );
}
