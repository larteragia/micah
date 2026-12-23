/**
 * Prova de VISÃO dos chips dos portões (validar/entregar/testar) — card
 * aiwork-chips-2026-12-23. O print do dono mostra os chips empelotados
 * (sobrepostos, ilegíveis) na largura real do painel (~550px). Esta prova
 * pinta o estado "done" (requisição respondida, os 3 portões abertos) no
 * build de produção (vite preview), no chromium, em três janelas:
 * 550x600, 800x600 e 550x600 a 150% (deviceScaleFactor 1.5, a mesma
 * aproximação do zoom que o card do % usou). Cada janela rende screenshot
 * da página inteira e do header, mais a leitura das caixas (bounding boxes)
 * dos chips, da linha do % e da estimativa — a sobreposição é medida por
 * interseção de caixas e por elementFromPoint (o que está pintado de fato
 * no centro de cada chip). A visão (abrir a imagem) manda; as caixas
 * complementam.
 *
 * Rodar: node scripts/prove-aiwork-chips.mjs
 * Env:   CHIPS_SERVE_ROOT (repo cujo dist/ será servido; default: este
 *        worktree) · CHIPS_OUT (default provas/chips) · CHIPS_TAG (sufixo
 *        dos arquivos, ex.: ANTES / DEPOIS) · CHROME_PATH.
 */
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..");
const SERVE_ROOT = resolve(process.env.CHIPS_SERVE_ROOT ?? ROOT);
const OUT_DIR = resolve(process.env.CHIPS_OUT ?? resolve(ROOT, "provas", "chips"));
const TAG = process.env.CHIPS_TAG ?? "atual";
const PORT = 4199;
const URL_BASE = `http://localhost:${PORT}/`;
const CHROME = String(process.env.CHROME_PATH ?? "");
mkdirSync(OUT_DIR, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The same stub the header-progresso proof uses (Tauri absent in chromium):
    a session with a prior turn and one answered request (done) — done with
    open gates is exactly the state of the owner's print. */
const INIT = `
(() => {
  window.__prova = {
    estado: (localStorage && localStorage.getItem("__prova_estado")) || "done",
    log: [],
  };
  const lines = (estado, now) => {
    const j = (o) => JSON.stringify(o) + "\\n";
    const iso = (ms) => new Date(ms).toISOString();
    const priorUser = j({
      type: "user", timestamp: iso(now - 25 * 60_000), cwd: "/home/rodrigo/projeto",
      sessionId: "9f4c1ab2-7d3e-4f5a-8b6c-1d2e3f4a5b6c", uuid: "u1",
      message: { role: "user", content: "abre o painel e confere o header" },
    });
    const priorAssistant = j({
      type: "assistant", timestamp: iso(now - 20 * 60_000), cwd: "/home/rodrigo/projeto",
      sessionId: "9f4c1ab2-7d3e-4f5a-8b6c-1d2e3f4a5b6c", uuid: "a1", parentUuid: "u1",
      message: { role: "assistant", model: "glm-5.3-flash", stop_reason: "end_turn",
        content: [{ type: "text", text: "Painel aberto." }] },
    });
    const mainUser = j({
      type: "user", timestamp: iso(now - 40_000), cwd: "/home/rodrigo/projeto",
      sessionId: "9f4c1ab2-7d3e-4f5a-8b6c-1d2e3f4a5b6c", uuid: "u2", parentUuid: "a1",
      message: { role: "user", content: "confira o painel AI at Work com atencao" },
    });
    const doneAssistant = j({
      type: "assistant", timestamp: iso(now - 30_000), cwd: "/home/rodrigo/projeto",
      sessionId: "9f4c1ab2-7d3e-4f5a-8b6c-1d2e3f4a5b6c", uuid: "a2", parentUuid: "u2",
      message: { role: "assistant", model: "glm-5.3-flash", stop_reason: "end_turn",
        content: [{ type: "text", text: "Painel conferido, entrega completa." }] },
    });
    const todas = priorUser + priorAssistant + mainUser + doneAssistant;
    return { linhas: todas, total: todas.length };
  };
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
    unregisterCallback: () => {},
    convertFileSrc: (p, proto) =>
      (window.location.origin + "/" + (proto || "asset") + "/" + encodeURIComponent(String(p))),
    transformCallback: (cb) => {
      window.__cb = window.__cb || [];
      window.__cb.push(cb);
      return window.__cb.length - 1;
    },
    invoke: async (cmd, args) => {
      if (cmd === "claude_sessions_recent") {
        return [{ session_id: "9f4c1ab2-7d3e-4f5a-8b6c-1d2e3f4a5b6c", mtime_ms: Date.now(), size_bytes: 8192 }];
      }
      if (cmd === "claude_session_tail") {
        const now = Date.now();
        window.__prova.mtimes = window.__prova.mtimes || {};
        const mtime = window.__prova.mtimes.__um || (window.__prova.mtimes.__um = now);
        const { linhas, total } = lines("done", mtime);
        const offset = args && typeof args.offset === "number" ? args.offset : null;
        if (offset !== null && offset >= linhas.length) {
          return { found: true, data: "", next_offset: offset, has_more: false, clipped: false, total, mtime_ms: mtime };
        }
        const data = offset !== null ? linhas.slice(offset) : linhas;
        return { found: true, data, next_offset: linhas.length, has_more: false, clipped: false, total, mtime_ms: mtime };
      }
      if (cmd === "claude_session_subagents") return [];
      if (cmd === "claude_executors") return [];
      if (cmd === "claude_task_output") return { output: "" };
      if (cmd === "plugin:event|listen") return 1;
      if (cmd === "plugin:event|unlisten") return null;
      if (cmd === "plugin:app|version") return "0.8.40";
      if (cmd === "pty_aba_status") return { running: false };
      if (cmd === "plugin:path|resolve_directory") return "/home/rodrigo/projeto";
      if (cmd === "plugin:path|home_dir") return "/home/rodrigo";
      if (cmd === "get_launch_dir") return "/home/rodrigo/projeto";
      if (cmd === "workspace_current_dir") return "/home/rodrigo/projeto";
      if (cmd === "pty_shell_name") return "bash";
      if (cmd === "fs_list_places") return [];
      if (cmd === "fs_read_dir") return [];
      if (cmd === "fs_canonicalize") return "/home/rodrigo/projeto";
      if (cmd === "cavalo_session_recent") return [];
      if (cmd === "secrets_get_all") return {};
      if (cmd === "git_resolve_repo") return null;
      if (cmd === "fs_watch_add") return 1;
      if (cmd === "pty_open") return { id: 1 };
      if (cmd === "aba_scroll_state") return null;
      if (cmd === "git_panel_snapshot") return { repo: null, status: null };
      if (cmd === "plugin:store|entries") return [];
      if (cmd === "plugin:store|keys") return [];
      if (cmd === "plugin:store|values") return [];
      if (cmd === "plugin:store|length") return 0;
      if (cmd.startsWith("plugin:store|")) return null;
      if (cmd === "plugin:window|scale_factor") return 1;
      if (cmd.startsWith("plugin:")) return null;
      window.__prova.log.push(cmd);
      return [];
    },
  };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
    unregisterListener: () => {},
    registerListener: (event, cb) => {
      window.__cb = window.__cb || [];
      window.__cb.push(cb);
      return window.__cb.length - 1;
    },
  };
})();
`;

/** The boxes of the chips' neighbourhood, and what is painted at each
    chip's centre (elementFromPoint sees the CLIP, the rect does not). */
const leCena = (page) =>
  page.evaluate(() => {
    const r = (el) => {
      if (!el) return null;
      const b = el.getBoundingClientRect();
      const ar = (v) => Math.round(v * 10) / 10;
      return { x: ar(b.x), y: ar(b.y), w: ar(b.width), h: ar(b.height), right: ar(b.right), bottom: ar(b.bottom) };
    };
    const header = document.querySelector("[data-ai-work-header]");
    const layer = header?.querySelector('[data-ai-work-layer="progress"]');
    const chips = [...(header?.querySelectorAll("[data-ai-work-gate]") ?? [])];
    const chipEls = chips.map((el) => ({
      gate: el.getAttribute("data-ai-work-gate"),
      texto: (el.textContent ?? "").trim(),
      caixa: r(el),
      pintadoNoCentro: (() => {
        const b = el.getBoundingClientRect();
        if (b.width === 0 || b.height === 0) return "caixa-vazia";
        const alvo = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2);
        if (!alvo) return "nada";
        return alvo === el || el.contains(alvo) || alvo.contains(el)
          ? "proprio"
          : (alvo.getAttribute("data-ai-work-gate") ??
              alvo.tagName.toLowerCase() + ":" + (alvo.textContent ?? "").trim().slice(0, 24));
      })(),
    }));
    const inter = (a, b) => {
      if (!a || !b) return 0;
      const x = Math.max(0, Math.min(a.right, b.right) - Math.max(a.x, b.x));
      const y = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.y, b.y));
      return Math.round(x * y * 10) / 10;
    };
    const pctText = header?.querySelector("[data-ai-work-progress-text]");
    const estimate = header?.querySelector("[data-ai-work-estimate]");
    const gatesRow = header?.querySelector("[data-ai-work-gates]");
    return {
      header: r(header),
      layerProgress: r(layer),
      gatesRow: r(gatesRow),
      chips: chipEls,
      pctText: r(pctText),
      pctTexto: (pctText?.textContent ?? "").trim().slice(0, 40),
      estimate: r(estimate),
      estimateTexto: (estimate?.textContent ?? "").trim(),
      sobreposicoes: (() => {
        const caixas = [
          ["pct", r(pctText)],
          ["estimativa", r(estimate)],
          ["gatesRow", r(gatesRow)],
          ...chipEls.map((c) => [`chip:${c.gate}`, c.caixa]),
        ].filter(([, b]) => b);
        const pares = [];
        for (let i = 0; i < caixas.length; i++)
          for (let j = i + 1; j < caixas.length; j++) {
            const a = inter(caixas[i][1], caixas[j][1]);
            if (a > 0.5) pares.push(`${caixas[i][0]}x${caixas[j][0]}=${a}px2`);
          }
        return pares;
      })(),
    };
  });

const abrePainel = async (page) => {
  const botao = page.locator('button[aria-label="AI at Work"]');
  await botao.waitFor({ state: "visible", timeout: 60_000 });
  const pressed = await botao.getAttribute("aria-pressed");
  if (pressed !== "true") await botao.click();
  await page.locator("[data-ai-work-header]").waitFor({ timeout: 30_000 });
  await page
    .locator("[data-ai-work-progress='done'], [data-ai-work-progress='held'], [data-ai-work-progress='running']")
    .first()
    .waitFor({ timeout: 30_000 })
    .catch(() => {});
  await page.locator("[data-ai-work-gate]").first().waitFor({ timeout: 30_000 }).catch(() => {});
};

const run = async () => {
  const { chromium } = await import("playwright");
  console.log(`[prova] servindo dist de ${SERVE_ROOT} em :${PORT}`);
  const preview = spawn("npx", ["vite", "preview", "--port", String(PORT), "--strictPort"], {
    cwd: SERVE_ROOT,
    stdio: ["ignore", "pipe", "pipe"],
    detached: true,
  });
  let previewLog = "";
  preview.stdout.on("data", (d) => (previewLog += d));
  preview.stderr.on("data", (d) => (previewLog += d));
  preview.on("error", (e) => (previewLog += `\nspawn error: ${e.message}`));
  preview.on("exit", (code) => (previewLog += `\npreview exit code=${code}`));

  const browser = await chromium.launch({ headless: true, executablePath: CHROME || undefined });
  const janelas = [
    { nome: "550", width: 550, height: 600, dsf: 1 },
    { nome: "800", width: 800, height: 600, dsf: 1 },
    { nome: "550-z150", width: 550, height: 600, dsf: 1.5 },
  ];
  const cenas = {};
  const consoleErrors = [];

  try {
    const until = Date.now() + 60_000;
    let up = false;
    while (Date.now() < until && !up) {
      await sleep(300);
      up = previewLog.includes("Local:") || previewLog.includes(String(PORT));
    }
    if (!up) {
      const res = await fetch(URL_BASE).catch(() => null);
      if (!res || !res.ok) throw new Error(`vite preview não abriu:\n${previewLog}`);
    }

    for (const j of janelas) {
      const context = await browser.newContext({
        viewport: { width: j.width, height: j.height },
        deviceScaleFactor: j.dsf,
      });
      const page = await context.newPage();
      page.on("console", (m) => {
        if (m.type() === "error") consoleErrors.push(`[${j.nome}] ${m.text().slice(0, 200)}`);
      });
      await page.addInitScript(INIT);
      await page.goto(URL_BASE, { waitUntil: "domcontentloaded" });
      try {
        await abrePainel(page);
      } catch (e) {
        const shot = await page.screenshot({ fullPage: true }).catch(() => null);
        if (shot) writeFileSync(resolve(OUT_DIR, `boot-falhou-${j.nome}-${TAG}.png`), shot);
        throw new Error(`[${j.nome}] painel não abriu: ${e.message}`);
      }
      await sleep(1200);
      const cena = await leCena(page);
      if (process.env.CHIPS_DEBUG) {
        cena.domProgress = await page.evaluate(() => {
          const layer = document.querySelector('[data-ai-work-layer="progress"]');
          const header = document.querySelector("[data-ai-work-header]");
          return {
            layer: layer ? layer.outerHTML.slice(0, 900) : null,
            headerClasses: header?.className ?? null,
            headerRect: (() => {
              const b = header?.getBoundingClientRect();
              return b ? { x: b.x, y: b.y, w: b.width, h: b.height, bottom: b.bottom } : null;
            })(),
          };
        });
        console.log(`[prova][debug] ${j.nome} header=`, JSON.stringify(cena.domProgress.headerRect), cena.domProgress.headerClasses);
        console.log(`[prova][debug] ${j.nome} layer=`, cena.domProgress.layer);
      }
      await page.screenshot({ fullPage: true, path: resolve(OUT_DIR, `pagina-${j.nome}-${TAG}.png`) });
      await page
        .locator("[data-ai-work-header]")
        .screenshot({ path: resolve(OUT_DIR, `header-${j.nome}-${TAG}.png`) })
        .catch(() => null);
      cenas[j.nome] = cena;
      console.log(
        `[prova] ${j.nome}: chips=${cena.chips.length} sobreposicoes=${JSON.stringify(cena.sobreposicoes)} pintado=${JSON.stringify(cena.chips.map((c) => c.pintadoNoCentro))}`,
      );
      await context.close();
    }

    const resultado = {
      gerado_em: new Date().toISOString(),
      tag: TAG,
      servido_de: SERVE_ROOT,
      janelas: "550x600 · 800x600 · 550x600@1.5x (zoom 150%)",
      estado: "done com os 3 portoes abertos",
      cenas,
      console_errors: consoleErrors.slice(0, 10),
    };
    writeFileSync(resolve(OUT_DIR, `resultado-chips-${TAG}.json`), JSON.stringify(resultado, null, 2) + "\n");
    console.log(`[prova] JSON gravado em ${OUT_DIR}/resultado-chips-${TAG}.json`);
  } finally {
    await browser.close().catch(() => {});
    try {
      process.kill(-preview.pid, "SIGKILL");
    } catch {
      /* already gone */
    }
  }
};

run().catch((e) => {
  console.error("[prova] FALHOU:", e.message);
  process.exitCode = 1;
});
