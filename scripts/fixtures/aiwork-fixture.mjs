#!/usr/bin/env node
/**
 * Fixture da etapa E4 do card docs/ai-work-na-aba-ativa-2026-12-08.md: um HOME
 * sintetico com dois projetos reais e, em cada um, um transcript de sessao
 * Claude Code escrito aqui (pedido, leitura, edição com patch, escrita de
 * arquivo novo com patch vazio; num deles uma delegação com sub-agente).
 * Também sabe gravar o estado de espaços que o 0.8.8 deixaria ao atualizar
 * (abas com `pane:"left"`), para a prova escrever ANTES de subir o app.
 *
 * Regra do ancestral do painel (C3b do roteiro), uma pasta para cada lado:
 *   alpha/solta   diretorio solto (sem .git, sem sessao) DENTRO de um ancestral
 *                  com sessao que NAO e repositorio. A aba aqui tem de ficar sem
 *                  sessao: alpha NUNCA pode virar repositorio git, senao o caso
 *                  passa a testar a subida por repositorio.
 *   repo/sub       subdiretorio de um repositorio git (repo/, `git init` feito
 *                  aqui) com uma sessao lancada na raiz. A aba aqui MOSTRA a
 *                  sessao de repo. O repo e irmao de alpha de proposito: dentro
 *                  de alpha o diretorio do transcript dele (-...-alpha-repo)
 *                  estende o munge de alpha e concorreria pela aba alpha.
 *
 * Estado real dos agentes e hora de Brasilia (card
 * docs/ai-work-estado-real-e-horas-2026-12-09.md), no que a fixture muda:
 *   - toda linha `assistant` leva `message.id` (uma mensagem por chamada); o
 *     que e paralelo compartilha o id. Sem isso, duas chamadas seguidas seriam
 *     duas mensagens e a primeira viraria "interrompida" sem ter sido.
 *   - uma sexta aba, `parada`, com uma sessao cujo fluxo PAROU: o ultimo carimbo
 *     e o mtime do arquivo estao MINUTOS_PARADO minutos atras e a ultima linha e
 *     uma chamada sem resposta. E o caso "sem atividade" do C11 do roteiro de
 *     comportamento, e traz tambem duas linhas de ontem para o formato
 *     `ontem HH:MM:SS`.
 *   - daqui os roteiros tiram os sinais de fim de agente da regra 1 do card
 *     (notificacao `stopped`, `TaskStop`, aviso de interrupcao) e a delegacao
 *     que lanca cada sub-agente do C11.
 *
 * Nada aqui aponta para o HOME de quem roda: tudo nasce em <diretorio>.
 *
 *   node scripts/fixtures/aiwork-fixture.mjs <diretorio> [--spaces]
 *
 * `--spaces` grava tambem o micah-spaces.json. Sem ele so ficam os projetos e
 * os transcripts.
 *
 * `--sem-traco-inicial` (ou `{ semTracoInicial: true }`) escreve CADA transcript
 * uma segunda vez num diretorio cujo nome e o munge SEM o traco inicial. Nao e
 * o formato do Claude Code (que grava `-home-usuario-projeto`): e so para
 * exercitar o resto do painel enquanto o `collect_repo_sessions` do Rust
 * (src-tauri/src/modules/fs/claude_session.rs) perder a barra inicial do cwd.
 * Nunca use isto na prova do E4: esconde esse defeito.
 */
import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

/** Id de sub-agente no formato que o Rust aceita: `agent-` + 16 hex minusculos. */
export const AGENT_ID = "agent-0123456789abcdef";
/** Textos unicos de cada arquivo, para o roteiro saber O QUE abriu no editor. */
export const MARCAS = {
  leiaMe: "MARCO-LEIA-ME-ALPHA",
  leiaMeBeta: "MARCO-LEIA-ME-BETA",
  leiaMeRepo: "MARCO-LEIA-ME-REPO",
  rascunho: "MARCO-RASCUNHO",
  rascunhoParada: "MARCO-RASCUNHO-PARADA",
  app: "MARCO-APP-TS",
  novo: "MARCO-NOVO",
  legado: "MARCO-LEGADO",
  plano: "MARCO-PLANO",
};
export const MODELO = "glm-5.4";
export const PROMPT_DELEGACAO = "revise o plano detalhadamente";
export const DESCRICAO_DELEGACAO = "Revisa o plano";
/** Id da chamada `Agent`, com maiuscula de proposito: o meta.json tem de carregar igual. */
export const TOOL_USE_DELEGACAO = "toolu_T4aB";

/**
 * Fuso de todo horario do painel (criterio 5 do card de defeito): o produto
 * fixa este no codigo, e os roteiros conferem contra ele sem depender do fuso
 * da maquina nem do processo.
 */
export const FUSO = "America/Sao_Paulo";
/**
 * Quantos minutos sem atividade tem o fluxo da aba `parada`. O produto corta em
 * 60; a fixture deixa margem dos dois lados, para o rotulo ser "1 h" (de 61 a
 * 119 minutos) mesmo se o roteiro demorar para chegar ate a aba.
 */
export const MINUTOS_PARADO = 75;
/** Texto com que o harness grava, no transcript, que a pessoa interrompeu o turno. */
export const AVISO_DE_INTERRUPCAO = "[Request interrupted by user]";
/** Pedido de ontem e o passo sem resposta da aba `parada`. */
export const PEDIDO_ONTEM_PARADA = "Levanta o que ainda falta antes de seguir";
export const DESCRICAO_PASSO_PARADO = "o passo que nunca respondeu";

const MINUTO = 60_000;

/** Mesma conta do Rust (`munge_project_dir`): nao alfanumerico ASCII vira `-`. */
export function mungeProjectDir(cwd) {
  return Array.from(cwd)
    .map((c) => (/^[A-Za-z0-9]$/.test(c) ? c : "-"))
    .join("");
}

export function carimbo(ms) {
  return new Date(ms).toISOString();
}

// ---------------------------------------------------------------------------
// Horario de Brasilia no Node: as contas do roteiro, para conferir o painel
// ---------------------------------------------------------------------------

const p2 = (n) => String(n).padStart(2, "0");

/** Ano, mes, dia, hora, minuto e segundo de um instante, no fuso, por `Intl.DateTimeFormat`. */
export function partesNoFuso(ms, fuso = FUSO) {
  const partes = new Intl.DateTimeFormat("en-US", {
    timeZone: fuso,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(ms));
  return Object.fromEntries(
    partes
      .filter((x) => x.type !== "literal")
      .map((x) => [x.type, Number(x.value)]),
  );
}

/**
 * O instante (ms) em que, no fuso, eram `hora` ([h, m, s]) do dia que esta
 * `diasAtras` de `agora` (0 = o proprio dia de `agora` no fuso). "Ontem" e
 * conta de calendario no fuso, nao "agora menos 24 h".
 */
export function quandoNoFuso(diasAtras, hora, fuso = FUSO, agora = Date.now()) {
  const offsetEm = (ms) => {
    const p = partesNoFuso(ms, fuso);
    return ms - Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  };
  const hoje = partesNoFuso(agora, fuso);
  const parede = Date.UTC(hoje.year, hoje.month - 1, hoje.day - diasAtras, ...hora);
  // Duas voltas: a primeira supoe o offset de agora, a segunda o do instante ja convertido.
  return parede + offsetEm(parede + offsetEm(agora));
}

/**
 * O texto que o painel mostra para um carimbo (criterio 5 do card): hoje
 * `HH:MM:SS`; ontem `ontem HH:MM:SS`; antes `dd/mm HH:MM:SS`, sempre no fuso de
 * Brasilia e com "hoje" contado por `agora`. E o que os roteiros comparam com
 * o que leem no DOM; null para carimbo invalido.
 */
export function relogioDe(ts, agora = Date.now(), fuso = FUSO) {
  const ms = typeof ts === "number" ? ts : Date.parse(ts);
  if (ms === null || ms === undefined || Number.isNaN(ms)) return null;
  const a = partesNoFuso(ms, fuso);
  const b = partesNoFuso(agora, fuso);
  const dia = (x) => Date.UTC(x.year, x.month - 1, x.day);
  const dias = Math.round((dia(b) - dia(a)) / 86_400_000);
  const hmss = `${p2(a.hour)}:${p2(a.minute)}:${p2(a.second)}`;
  if (dias <= 0) return { formato: "hoje", texto: hmss, hmss, dias };
  if (dias === 1) return { formato: "ontem", texto: `ontem ${hmss}`, hmss, dias };
  return { formato: "antes", texto: `${p2(a.day)}/${p2(a.month)} ${hmss}`, hmss, dias };
}

/** True para um texto nos tres formatos do painel. */
export function eRelogio(texto) {
  return /^(?:\d{2}:\d{2}:\d{2}|ontem \d{2}:\d{2}:\d{2}|\d{2}\/\d{2} \d{2}:\d{2}:\d{2})$/.test(
    String(texto ?? "").trim(),
  );
}

/**
 * O maior carimbo de linha `user`/`assistant` de um conjunto de transcripts: e
 * dele que o painel tira o horario da pilula "ultima acao". Linhas ilegiveis
 * (transcript no meio de uma escrita) sao puladas.
 */
export function maiorCarimboDosFluxos(caminhos) {
  let maior = null;
  for (const caminho of caminhos) {
    let texto = "";
    try {
      texto = readFileSync(caminho, "utf8");
    } catch {
      continue;
    }
    for (const linha of texto.split("\n")) {
      if (!linha.startsWith("{")) continue;
      try {
        const r = JSON.parse(linha);
        if (r?.type !== "user" && r?.type !== "assistant") continue;
        const ms = Date.parse(r.timestamp);
        if (!Number.isNaN(ms) && (maior === null || ms > maior)) maior = ms;
      } catch {}
    }
  }
  return maior;
}

/** Uma linha JSONL do transcript, com `cwd` logo no comeco (e onde o Rust olha). */
export function linhaTranscript(registro) {
  const { cwd, ...resto } = registro;
  return `${JSON.stringify({ cwd, ...resto })}\n`;
}

/**
 * Id de mensagem do assistente, como o harness grava em `message.id`: `msg_` e
 * 22 letras e numeros. Cada mensagem da fixture tem o seu; o que e paralelo
 * recebe o mesmo id de proposito.
 */
export const idMensagem = (sufijo) =>
  `msg_${String(sufijo).replace(/[^A-Za-z0-9]/g, "").slice(0, 22).padEnd(22, "x")}`;

function escrever(caminho, conteudo) {
  mkdirSync(join(caminho, ".."), { recursive: true });
  writeFileSync(caminho, conteudo);
}

function base(cwd, sessionId) {
  return {
    cwd,
    sessionId,
    version: "2.1.112",
    gitBranch: "main",
    type: "user",
  };
}

/** Um pedido da pessoa (ou o primeiro pedido de um sub-agente, que e como o fold o amarra a delegacao). */
export function pedido(cwd, sessionId, texto, ts) {
  return linhaTranscript({
    ...base(cwd, sessionId),
    isSidechain: false,
    userType: "external",
    timestamp: carimbo(ts),
    message: { role: "user", content: texto },
  });
}

/** Uma linha do assistente: uma mensagem, com o `message.id` dela. */
function linhaDeAssistente(cwd, sessionId, ts, stop, content, mensagem) {
  return linhaTranscript({
    ...base(cwd, sessionId),
    type: "assistant",
    timestamp: carimbo(ts),
    message: { id: mensagem, role: "assistant", model: MODELO, stop_reason: stop, content },
  });
}

/** Um `tool_use` de assistente; `stop` decide se o turno parou em ferramenta ou acabou. */
export function toolUse(
  cwd,
  sessionId,
  id,
  nome,
  input,
  ts,
  stop = "tool_use",
  mensagem = idMensagem(id),
) {
  return linhaDeAssistente(
    cwd,
    sessionId,
    ts,
    stop,
    [{ type: "tool_use", id, name: nome, input }],
    mensagem,
  );
}

/**
 * Chamadas paralelas: mais de um `tool_use` no MESMO `content[]` de uma linha
 * `assistant` (a mesma `message.id`). Enquanto nenhum resultado chega, todas
 * ficam em andamento: uma nao prova interrupcao da outra.
 */
export function toolUsesParalelos(
  cwd,
  sessionId,
  chamadas,
  ts,
  mensagem = idMensagem(chamadas[0]?.id ?? "paralelos"),
) {
  return linhaDeAssistente(
    cwd,
    sessionId,
    ts,
    "tool_use",
    chamadas.map(({ id, nome, input }) => ({ type: "tool_use", id, name: nome, input })),
    mensagem,
  );
}

/** O `tool_result` que responde a um `tool_use`; `resultado` e o toolUseResult do harness. */
export function toolResult(cwd, sessionId, toolUseId, conteudo, resultado, ts) {
  return linhaTranscript({
    ...base(cwd, sessionId),
    timestamp: carimbo(ts),
    message: {
      role: "user",
      content: [{ type: "tool_result", tool_use_id: toolUseId, content: conteudo }],
    },
    ...(resultado === undefined ? {} : { toolUseResult: resultado }),
  });
}

/** Turno final de assistente, sem chamada pendente: e isto que assenta um sub-agente. */
export function fimDeTurno(cwd, sessionId, texto, ts, mensagem = idMensagem(`fim${carimbo(ts)}`)) {
  return linhaDeAssistente(cwd, sessionId, ts, "end_turn", [{ type: "text", text: texto }], mensagem);
}

/** Fala do modelo no meio de um turno (o harness grava `stop_reason` nulo), na sua propria mensagem. */
export function fala(cwd, sessionId, texto, ts, mensagem = idMensagem(`fala${carimbo(ts)}`)) {
  return linhaDeAssistente(cwd, sessionId, ts, null, [{ type: "text", text: texto }], mensagem);
}

/**
 * Linha `user` que o harness escreveu (notificacao de tarefa, aviso de
 * interrupcao): nao e pedido da pessoa e o painel nao a lista.
 */
export function linhaDoHarness(cwd, sessionId, texto, ts) {
  return linhaTranscript({
    ...base(cwd, sessionId),
    timestamp: carimbo(ts),
    message: { role: "user", content: texto },
  });
}

/**
 * Texto da notificacao de fim de tarefa, como o harness grava numa linha `user`
 * da sessao. `id` e o do agente SEM o prefixo `agent-`.
 */
export function notificacaoDeTarefa({ id, status, resumo, ferramenta = null, resultado = null }) {
  const miolo = [
    ferramenta ? `<tool-use-id>${ferramenta}</tool-use-id>` : "",
    resultado ? `<result>${resultado}</result>` : "",
  ].filter(Boolean).join("");
  return `<task-notification><task-id>${id}</task-id><status>${status}</status>${miolo}<summary>${resumo}</summary></task-notification>`;
}

/** O harness avisa na sessao que a tarefa do agente foi parada: sinal (b) da regra 1. */
export function tarefaParada(cwd, sessionId, idDoAgente, resumo, ts) {
  return linhaDoHarness(
    cwd,
    sessionId,
    notificacaoDeTarefa({ id: idDoAgente.replace(/^agent-/, ""), status: "stopped", resumo }),
    ts,
  );
}

/**
 * `TaskStop` com sucesso (sinal (c) da regra 1): a chamada do assistente e o
 * `tool_result` em texto JSON, sem `is_error`. Como o harness grava uma saída
 * que e um objeto, o texto vai duas vezes: no `content` do `tool_result` (e o
 * que o modelo leu) e, ja como objeto, no `toolUseResult` da linha (e o que o
 * fold do produto le). Assim a fixture serve a produto que le um ou outro.
 */
export function paradaPorTaskStop(cwd, sessionId, idDoAgente, descricao, ts, id = "taskstop") {
  const simples = idDoAgente.replace(/^agent-/, "");
  const corpo = {
    message: `Successfully stopped task: ${simples} (${descricao})`,
    task_id: simples,
    task_type: "local_agent",
  };
  return (
    toolUse(cwd, sessionId, id, "TaskStop", { task_id: simples }, ts) +
    toolResult(cwd, sessionId, id, JSON.stringify(corpo), corpo, ts + 500)
  );
}

/** A ultima linha do transcript de um agente que a pessoa interrompeu: sinal (a) da regra 1. */
export function avisoDeInterrupcao(cwd, sessionId, ts) {
  return linhaDoHarness(cwd, sessionId, AVISO_DE_INTERRUPCAO, ts);
}

/**
 * As duas linhas de uma delegacao `Agent` que o harness responde "launched": a
 * chamada e o resultado que nomeia o agente. Sem `ferramenta`, o id da chamada
 * sai do id do agente.
 */
export function delegacao(cwd, sessionId, { ferramenta, descricao, prompt, agente }, ts) {
  const id = ferramenta ?? `toolu_${agente.replace(/^agent-/, "").slice(0, 12)}D`;
  return (
    toolUse(
      cwd,
      sessionId,
      id,
      "Agent",
      { description: descricao, prompt, subagent_type: "Explore" },
      ts,
    ) +
    toolResult(
      cwd,
      sessionId,
      id,
      `Launched agent ${agente}`,
      { agentId: agente, status: "async_launched" },
      ts + 500,
    )
  );
}

/**
 * Monta o fixture. Devolve os caminhos que o roteiro usa; os transcripts sao
 * dos dois diretorios que o Rust sonda (`~/.claude/projects` e
 * `~/.claude-micah/projects`), um em cada, para as duas raizes serem exercitadas.
 */
export function createFixture(
  diretorio = mkdtempSync(join(tmpdir(), "aiwork-")),
  { semTracoInicial = false } = {},
) {
  const home = join(diretorio, "home");
  const alpha = join(diretorio, "alpha");
  const beta = join(diretorio, "beta");
  const solta = join(alpha, "solta");
  const repo = join(diretorio, "repo");
  const repoSub = join(repo, "sub");
  const parada = join(diretorio, "parada");
  const xdg = {
    configHome: join(diretorio, "xdg-config"),
    dataHome: join(diretorio, "xdg-data"),
    cacheHome: join(diretorio, "xdg-cache"),
    stateHome: join(diretorio, "xdg-state"),
    runtimeDir: join(diretorio, "run"),
  };
  for (const dir of [home, alpha, beta, solta, repoSub, parada, ...Object.values(xdg)]) {
    mkdirSync(dir, { recursive: true });
  }
  chmodSync(xdg.runtimeDir, 0o700);
  execFileSync("git", ["init", "--quiet", repo]);

  const files = {
    leiaMe: join(alpha, "leia-me.txt"),
    leiaMeBeta: join(beta, "leia-me.txt"),
    rascunho: join(alpha, "rascunho.txt"),
    rascunhoParada: join(parada, "rascunho-parada.txt"),
    app: join(alpha, "src", "app.ts"),
    novo: join(alpha, "docs", "novo.txt"),
    legado: join(alpha, "legado.txt"),
    plano: join(alpha, "plano.md"),
  };
  escrever(files.leiaMe, `${MARCAS.leiaMe}\nArquivo do projeto alpha para o clique no explorer.\n`);
  escrever(files.leiaMeBeta, `${MARCAS.leiaMeBeta}\nArquivo do projeto beta para o clique no explorer.\n`);
  escrever(
    join(repo, "leia-me.txt"),
    `${MARCAS.leiaMeRepo}\nArquivo do repositorio repo, lido pela sessao lancada na raiz.\n`,
  );
  escrever(files.rascunho, `${MARCAS.rascunho}\nrascunho para a prova do Ctrl+S\n`);
  escrever(files.rascunhoParada, `${MARCAS.rascunhoParada}\nrascunho da aba cujo fluxo parou\n`);
  // No disco o arquivo ja esta como a edicao do transcript o deixou (linha 3: x virou y).
  escrever(files.app, `const a = 1;\n\ny\n// ${MARCAS.app}\n`);
  escrever(files.novo, `${MARCAS.novo}\na\nb\n`);
  escrever(files.legado, `${MARCAS.legado}\naba que o 0.8.8 deixaria aberta no editor da esquerda\n`);
  escrever(files.plano, `${MARCAS.plano}\nplano sintetico da sessao\n`);

  const sessions = { alpha: randomUUID(), beta: randomUUID(), repo: randomUUID(), parada: randomUUID() };
  const transcripts = {
    alpha: join(home, ".claude", "projects", mungeProjectDir(alpha), `${sessions.alpha}.jsonl`),
    beta: join(home, ".claude-micah", "projects", mungeProjectDir(beta), `${sessions.beta}.jsonl`),
    repo: join(home, ".claude", "projects", mungeProjectDir(repo), `${sessions.repo}.jsonl`),
    parada: join(home, ".claude", "projects", mungeProjectDir(parada), `${sessions.parada}.jsonl`),
  };
  for (const caminho of Object.values(transcripts)) {
    mkdirSync(join(caminho, ".."), { recursive: true });
  }
  writeFileSync(transcripts.alpha, transcriptAlpha(alpha, sessions.alpha));
  writeFileSync(transcripts.beta, transcriptBeta(beta, sessions.beta));
  writeFileSync(transcripts.repo, transcriptRepo(repo, sessions.repo));
  const agora = Date.now();
  const carimbosParada = {
    ontem: quandoNoFuso(1, [9, 41, 3], FUSO, agora),
    pedido: agora - (MINUTOS_PARADO + 5) * MINUTO,
    pendente: agora - MINUTOS_PARADO * MINUTO,
  };
  writeFileSync(transcripts.parada, transcriptParada(parada, sessions.parada, carimbosParada));
  // O fluxo parou de verdade: um arquivo recem-escrito tem o mtime de agora, e
  // o maior entre o mtime e o ultimo carimbo e o que diz se ha atividade.
  utimesSync(transcripts.parada, carimbosParada.pendente / 1000, carimbosParada.pendente / 1000);

  if (semTracoInicial) {
    // Link simbolico do diretorio inteiro (nao copia): o que a prova anexar no
    // transcript verdadeiro aparece tambem por este caminho, e os sub-agentes
    // ficam no mesmo lugar.
    for (const [cwd, caminho, raiz] of [
      [alpha, transcripts.alpha, join(home, ".claude", "projects")],
      [beta, transcripts.beta, join(home, ".claude-micah", "projects")],
    ]) {
      symlinkSync(
        dirname(caminho),
        join(raiz, mungeProjectDir(cwd).replace(/^-/, "")),
      );
    }
  }

  const dirSub = join(transcripts.alpha, "..", sessions.alpha, "subagents");
  mkdirSync(dirSub, { recursive: true });
  const subagent = {
    id: AGENT_ID,
    transcript: join(dirSub, `${AGENT_ID}.jsonl`),
    meta: join(dirSub, `${AGENT_ID}.meta.json`),
  };
  // O sub-agente NAO terminou: o ultimo turno parou em tool_use, sem end_turn.
  // A prova fecha o cartao anexando o turno final (appendFimSubagente).
  writeFileSync(subagent.transcript, transcriptSubagente(alpha, sessions.alpha));
  writeFileSync(subagent.meta, `${JSON.stringify({ toolUseId: TOOL_USE_DELEGACAO })}\n`);

  return {
    diretorio,
    home,
    xdg,
    alpha,
    beta,
    solta,
    repo,
    repoSub,
    parada,
    files,
    sessions,
    transcripts,
    carimbosParada,
    subagent,
    espacos: join(xdg.dataHome, "app.orvoton.micah", "micah-spaces.json"),
  };
}

/** A sessao do projeto alpha: leitura, edição, arquivo novo e uma delegação viva. */
function transcriptAlpha(cwd, sessionId) {
  const t = Date.now() - 30 * MINUTO;
  const passo = 4000;
  let n = 0;
  const ts = () => t + passo * n++;
  return [
    pedido(cwd, sessionId, "Arruma o app.ts e cria a documentacao", ts()),
    toolUse(cwd, sessionId, "t1", "Read", { file_path: join(cwd, "src", "app.ts") }, ts()),
    toolResult(
      cwd,
      sessionId,
      "t1",
      "     1|const a = 1;\n     2|\n     3|x\n",
      {
        type: "text",
        filePath: join(cwd, "src", "app.ts"),
        content: "const a = 1;\n\nx\n",
        numLines: 3,
        startLine: 1,
        totalLines: 3,
      },
      ts(),
    ),
    toolUse(
      cwd,
      sessionId,
      "t2",
      "Edit",
      {
        file_path: join(cwd, "src", "app.ts"),
        old_string: "x",
        new_string: "y",
      },
      ts(),
    ),
    toolResult(
      cwd,
      sessionId,
      "t2",
      "The file /alpha/src/app.ts has been updated successfully.",
      {
        filePath: join(cwd, "src", "app.ts"),
        oldString: "x",
        newString: "y",
        originalFile: "const a = 1;\n\nx\n",
        structuredPatch: [{ oldStart: 3, oldLines: 1, newLines: 1, lines: [" ctx", "-x", "+y"] }],
      },
      ts(),
    ),
    toolUse(
      cwd,
      sessionId,
      "t3",
      "Write",
      { file_path: join(cwd, "docs", "novo.txt"), content: "a\nb\n" },
      ts(),
    ),
    // Arquivo recem-criado: o harness responde com patch vazio e o conteudo.
    toolResult(
      cwd,
      sessionId,
      "t3",
      "File created successfully at: /alpha/docs/novo.txt",
      {
        type: "create",
        filePath: join(cwd, "docs", "novo.txt"),
        content: "a\nb\n",
        structuredPatch: [],
      },
      ts(),
    ),
    toolUse(
      cwd,
      sessionId,
      TOOL_USE_DELEGACAO,
      "Agent",
      {
        description: DESCRICAO_DELEGACAO,
        prompt: PROMPT_DELEGACAO,
        subagent_type: "Explore",
      },
      ts(),
    ),
    toolResult(
      cwd,
      sessionId,
      TOOL_USE_DELEGACAO,
      `Launched agent ${AGENT_ID}`,
      { agentId: AGENT_ID, status: "async_launched" },
      ts(),
    ),
  ].join("");
}

/** A sessao do projeto beta: mesmo que a de alpha, sem delegação. */
function transcriptBeta(cwd, sessionId) {
  const t = Date.now() - 20 * MINUTO;
  const passo = 4000;
  let n = 0;
  const ts = () => t + passo * n++;
  return [
    pedido(cwd, sessionId, "Confere o leia-me do beta", ts()),
    toolUse(cwd, sessionId, "b1", "Read", { file_path: join(cwd, "leia-me.txt") }, ts()),
    toolResult(
      cwd,
      sessionId,
      "b1",
      "     1|MARCAS\n",
      {
        type: "text",
        filePath: join(cwd, "leia-me.txt"),
        content: "MARCO-LEIA-ME-BETA\n",
        numLines: 1,
        startLine: 1,
        totalLines: 1,
      },
      ts(),
    ),
    toolUse(
      cwd,
      sessionId,
      "b2",
      "Write",
      { file_path: join(cwd, "saida.txt"), content: "beta\n" },
      ts(),
    ),
    toolResult(
      cwd,
      sessionId,
      "b2",
      "File created successfully at: /beta/saida.txt",
      {
        type: "create",
        filePath: join(cwd, "saida.txt"),
        content: "beta\n",
        structuredPatch: [],
      },
      ts(),
    ),
  ].join("");
}

/** A sessao lancada na raiz do repositorio `repo`: um pedido, uma leitura, fim. */
function transcriptRepo(cwd, sessionId) {
  const t = Date.now() - 10 * MINUTO;
  const passo = 4000;
  let n = 0;
  const ts = () => t + passo * n++;
  return [
    pedido(cwd, sessionId, "Confere o leia-me do repo", ts()),
    toolUse(cwd, sessionId, "r1", "Read", { file_path: join(cwd, "leia-me.txt") }, ts()),
    toolResult(
      cwd,
      sessionId,
      "r1",
      `     1|${MARCAS.leiaMeRepo}\n`,
      {
        type: "text",
        filePath: join(cwd, "leia-me.txt"),
        content: `${MARCAS.leiaMeRepo}\n`,
        numLines: 1,
        startLine: 1,
        totalLines: 1,
      },
      ts(),
    ),
    fimDeTurno(cwd, sessionId, "Nada a corrigir no repo.", ts()),
  ].join("");
}

/**
 * A sessao da aba `parada`: comecou ontem, voltou a trabalhar e parou numa
 * chamada sem resposta. A ultima linha e o mtime carregam o mesmo carimbo, de
 * MINUTOS_PARADO minutos atras: e o fluxo "sem atividade" da regra 4 do card.
 */
function transcriptParada(cwd, sessionId, { ontem, pedido: tsPedido, pendente }) {
  const leitura = tsPedido + 4000;
  const rascunho = join(cwd, "rascunho-parada.txt");
  return [
    pedido(cwd, sessionId, PEDIDO_ONTEM_PARADA, ontem),
    fala(cwd, sessionId, "Anotei o que faltava e parei aí.", ontem + 7000),
    pedido(cwd, sessionId, "Confere o rascunho que ficou para depois", tsPedido),
    toolUse(cwd, sessionId, "pp1", "Read", { file_path: rascunho }, leitura),
    toolResult(
      cwd,
      sessionId,
      "pp1",
      `     1|${MARCAS.rascunhoParada}\n     2|rascunho da aba cujo fluxo parou\n`,
      {
        type: "text",
        filePath: rascunho,
        content: `${MARCAS.rascunhoParada}\nrascunho da aba cujo fluxo parou\n`,
        numLines: 2,
        startLine: 1,
        totalLines: 2,
      },
      leitura + 4000,
    ),
    toolUse(
      cwd,
      sessionId,
      "pp2",
      "Bash",
      { command: "echo parada", description: DESCRICAO_PASSO_PARADO },
      pendente,
    ),
  ].join("");
}

/** O sub-agente leu o plano e nao parou em end_turn: segue em segundo plano. */
function transcriptSubagente(cwd, sessionId) {
  const t = Date.now() - 29 * MINUTO;
  const passo = 4000;
  let n = 0;
  const ts = () => t + passo * n++;
  return [
    // Primeira linha: o prompt da delegação, que e como o fold o amarra a chamada.
    pedido(cwd, sessionId, PROMPT_DELEGACAO, ts()),
    toolUse(cwd, sessionId, "sa1", "Read", { file_path: join(cwd, "plano.md") }, ts()),
    toolResult(
      cwd,
      sessionId,
      "sa1",
      "     1|MARCO-PLANO\n     2|plano sintetico da sessao\n",
      {
        type: "text",
        filePath: join(cwd, "plano.md"),
        content: "MARCO-PLANO\nplano sintetico da sessao\n",
        numLines: 2,
        startLine: 1,
        totalLines: 2,
      },
      ts(),
    ),
  ].join("");
}

// ---------------------------------------------------------------------------
// Anexos que a prova faz com o app rodando
// ---------------------------------------------------------------------------

function append(caminho, texto) {
  appendFileSync(caminho, texto);
}

/** Anexa um `tool_use` de leitura ao transcript da sessao e devolve o caminho lido. */
export function appendLeitura(transcript, cwd, sessionId, arquivo, id) {
  append(transcript, toolUse(cwd, sessionId, id, "Read", { file_path: arquivo }, Date.now()));
  return arquivo;
}

/** Anexa o resultado de uma leitura, para ela nao ficar pendurada como rodando. */
export function appendResultado(transcript, cwd, sessionId, id, conteudo, arquivo) {
  append(
    transcript,
    toolResult(
      cwd,
      sessionId,
      id,
      conteudo,
      { type: "text", filePath: arquivo, content: conteudo, numLines: 1, startLine: 1, totalLines: 1 },
      Date.now(),
    ),
  );
}

/** Fecha o sub-agente: turno final com stop_reason end_turn e sem chamada pendente. */
export function appendFimSubagente(transcript, cwd, sessionId, texto) {
  append(transcript, fimDeTurno(cwd, sessionId, texto, Date.now()));
}

/** Anexa a delegacao que lanca um sub-agente (chamada `Agent` e o "Launched agent ..."). */
export function appendDelegacao(transcript, cwd, sessionId, dados, ts = Date.now()) {
  append(transcript, delegacao(cwd, sessionId, dados, ts));
}

/**
 * Estado que o 0.8.8 gravaria: [T0 alpha, E1 no editor da esquerda, T2 beta],
 * aba ativa T2, e o indice por painel de quando a esquerda hospedava abas.
 * Deve ser gravado ANTES de o app subir. Vem depois, fora do estado do 0.8.8 e
 * sem mudar a aba ativa, as abas da regra do ancestral (T3 solta, T4 repo-sub;
 * veja o topo do arquivo) e a aba `parada` do C11.
 */
export function writeSpacesState(fx) {
  const agora = Date.now();
  const espaco = {
    id: "default",
    name: "Default",
    root: fx.alpha,
    env: { kind: "local" },
    createdAt: agora,
    updatedAt: agora,
  };
  const terminal = (cwd, customTitle) => ({
    kind: "terminal",
    tree: { kind: "leaf", cwd, active: true },
    customTitle,
  });
  const estado = {
    tabs: [
      terminal(fx.alpha, "alpha"),
      { kind: "editor", path: fx.files.legado, pane: "left" },
      terminal(fx.beta, "beta"),
      terminal(fx.solta, "solta"),
      terminal(fx.repoSub, "repo-sub"),
      terminal(fx.parada, "parada"),
    ],
    activeTabIndex: 2,
    activeTabIndexByPane: { workspace: 1, left: 0 },
  };
  const json = {
    spaces: [espaco],
    activeId: espaco.id,
    [`state:${espaco.id}`]: estado,
  };
  mkdirSync(join(fx.espacos, ".."), { recursive: true });
  writeFileSync(fx.espacos, JSON.stringify(json, null, 2));
  return {
    espacos: fx.espacos,
    rotulos: ["alpha", "legado.txt", "beta", "solta", "repo-sub", "parada"],
    ativa: "beta",
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const diretorio = args.find((a) => !a.startsWith("-"));
  const fx = createFixture(diretorio, { semTracoInicial: args.includes("--sem-traco-inicial") });
  const saida = {
    diretorio: fx.diretorio,
    home: fx.home,
    alpha: fx.alpha,
    beta: fx.beta,
    solta: fx.solta,
    repo: fx.repo,
    repoSub: fx.repoSub,
    parada: fx.parada,
    sessaoAlpha: fx.sessions.alpha,
    sessaoBeta: fx.sessions.beta,
    sessaoRepo: fx.sessions.repo,
    sessaoParada: fx.sessions.parada,
    transcriptAlpha: fx.transcripts.alpha,
    transcriptBeta: fx.transcripts.beta,
    transcriptRepo: fx.transcripts.repo,
    transcriptParada: fx.transcripts.parada,
    carimbosParada: fx.carimbosParada,
    subagente: fx.subagent.transcript,
    meta: fx.subagent.meta,
  };
  if (args.includes("--spaces")) saida.espacos = writeSpacesState(fx);
  console.log(JSON.stringify(saida, null, 2));
}
