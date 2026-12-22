/**
 * Prova viva (P4/E5) do card aiwork-header-progresso-2026-12-22: o header NOVO
 * do painel AI at Work, no build de PRODUÇÃO (vite preview), no chromium real.
 *
 * O Tauri é_stubado antes de qualquer load (window.__TAURI_INTERNALS__), e o
 * transcript lido pelo feed é o estado corrente em window.__prova.estado
 * ("running" | "done" | "error"), trocável por localStorage __prova_estado +
 * reload. Três estados, três screenshots, cada medida com esperado/obtido/
 * bateu em docs/ronda-planos/aiwork-header-progresso-2026-12-22/resultado-prova.json.
 *
 * Rodar: node scripts/prove-aiwork-header-progresso.mjs  (requer dist/ buildado:
 * npx pnpm build antes; o próprio script sobe `vite preview --port 4173`).
 */
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const OUT_DIR = resolve(
  ROOT,
  "docs/ronda-planos/aiwork-header-progresso-2026-12-22",
);
const PORT = 4173;
const URL_BASE = `http://localhost:${PORT}/`;

const CHROME = String(process.env.CHROME_PATH ?? "");
mkdirSync(OUT_DIR, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The stub of the harness, installed before any load (initScript). The three
    states of the proof, each one the transcript a real session would have:
    a finished turn of the past (so the session has a model), then the request
    of the person still open (running), answered (done) or dead by API error
    (error). The model exists in all three, as in life. */
const INIT = `
(() => {
  window.__prova = {
    estado: (localStorage && localStorage.getItem("__prova_estado")) || "running",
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
      type: "user", timestamp: iso(now - 4_000), cwd: "/home/rodrigo/projeto",
      sessionId: "9f4c1ab2-7d3e-4f5a-8b6c-1d2e3f4a5b6c", uuid: "u2", parentUuid: "a1",
      message: { role: "user", content: "confira o painel AI at Work com atencao" },
    });
    const doneAssistant = j({
      type: "assistant", timestamp: iso(now - 3_000), cwd: "/home/rodrigo/projeto",
      sessionId: "9f4c1ab2-7d3e-4f5a-8b6c-1d2e3f4a5b6c", uuid: "a2", parentUuid: "u2",
      message: { role: "assistant", model: "glm-5.3-flash", stop_reason: "end_turn",
        content: [{ type: "text", text: "Painel conferido, entrega completa." }] },
    });
    const errorAssistant = j({
      type: "assistant", isApiErrorMessage: true, timestamp: iso(now - 3_000),
      cwd: "/home/rodrigo/projeto",
      sessionId: "9f4c1ab2-7d3e-4f5a-8b6c-1d2e3f4a5b6c", uuid: "a3", parentUuid: "u2",
      message: { role: "assistant", model: "<synthetic>", stop_reason: "stop_sequence",
        content: [{ type: "text", text: "API Error: teste" }] },
    });
    const estado0 = estado || (window.__prova && window.__prova.estado) || "running";
    if (estado0 === "done")
      return { linhas: priorUser + priorAssistant + mainUser + doneAssistant, total: (priorUser + priorAssistant + mainUser + doneAssistant).length };
    if (estado0 === "error")
      return { linhas: priorUser + priorAssistant + mainUser + errorAssistant, total: (priorUser + priorAssistant + mainUser + errorAssistant).length };
    return { linhas: priorUser + priorAssistant + mainUser, total: (priorUser + priorAssistant + mainUser).length };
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
      const estado = (window.__prova && window.__prova.estado) || "running";
      if (cmd === "claude_sessions_recent") {
        return [{ session_id: "9f4c1ab2-7d3e-4f5a-8b6c-1d2e3f4a5b6c", mtime_ms: Date.now(), size_bytes: 8192 }];
      }
      if (cmd === "claude_session_tail") {
        const now = Date.now();
        // the mtime of a file that does not change between polls is THE SAME:
        // a fresh mtime every ask would tell the feed the file changed when
        // it did not (a reset a second, what production never has)
        window.__prova.mtimes = window.__prova.mtimes || {};
        const mtime = window.__prova.mtimes[estado] || (window.__prova.mtimes[estado] = now);
        const { linhas, total } = lines(estado, mtime);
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
      // the terminal side of the app (not the panel this card touched): the
      // places/files/secrets of the fresh tab. Empty and safe, never null —
      // a null here crashed that subtree and emptied the feed
      if (cmd === "fs_list_places") return [];
      if (cmd === "fs_read_dir") return [];
      if (cmd === "fs_canonicalize") return "/home/rodrigo/projeto";
      if (cmd === "cavalo_session_recent") return [];
      if (cmd === "secrets_get_all") return {};
      if (cmd === "git_resolve_repo") return null;
      if (cmd === "fs_watch_add") return 1;
      if (cmd === "pty_open") return { id: 1 };
      // shapes the app tolerates (their own nulls/objects), not the default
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
      // an empty array survives both iteration and .map; a null there crashed
      // subtrees of the app (the feed went empty). Property reads become
      // undefined, which the app tolerates
      return [];
    },
  };
  // the event plugin's own global (event.js _unlisten), outside __TAURI_INTERNALS__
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

/** One measure, shaped for the report and the JSON. */
const medidas = [];
/** Errors of the console and of the page, shared with the boot's diagnostic. */
const consoleErrors = [];
const mede = (medida, esperado, obtido, bateu) => {
  medidas.push({ medida, esperado, obtido, bateu: Boolean(bateu) });
  console.log(
    `${bateu ? "OK  " : "FALHA"} ${medida}\n     esperado: ${JSON.stringify(esperado)}\n     obtido:   ${JSON.stringify(obtido)}`,
  );
  return Boolean(bateu);
};

const abrePainel = async (page) => {
  const botao = page.locator('button[aria-label="AI at Work"]');
  try {
    await botao.waitFor({ state: "visible", timeout: 60_000 });
  } catch (e) {
    // diagnostic of the boot: what the console said, what commands the stub
    // did not know, and what the DOM has
    const diag = await page.evaluate(() => ({
      logs: (window.__prova?.log ?? []).slice(0, 30),
      title: document.title,
      hasInt: Boolean(window.__TAURI_INTERNALS__),
      body: document.body?.innerText?.slice(0, 400) ?? "(sem body)",
      roots: [...document.body?.children ?? []].map((el) => el.tagName + "#" + el.id + "." + el.className).slice(0, 8),
    })).catch((e2) => ({ diag_erro: e2.message }));
    console.log("[prova] BOOT NÃO MONTOU. diag:", JSON.stringify(diag, null, 2));
    console.log("[prova] console_errors:", JSON.stringify(consoleErrors.slice(0, 12), null, 2));
    const shot = await page.screenshot({ fullPage: true }).catch(() => null);
    if (shot) writeFileSync(resolve(OUT_DIR, "prova-boot-falhou.png"), shot);
    throw e;
  }
  const pressed = await botao.getAttribute("aria-pressed");
  if (pressed !== "true") await botao.click();
  await page.locator("[data-ai-work-header]").waitFor({ timeout: 30_000 });
};

const esperaEstado = (page, estado, timeout = 30_000) =>
  page
    .locator(`[data-ai-work-progress="${estado}"]`)
    .waitFor({ timeout })
    .catch(() => null);

/** The reading of the header, in one evaluate. */
const leHeader = (page) =>
  page.evaluate(() => {
    const r = (el) => {
      const b = el.getBoundingClientRect();
      return { x: b.x, y: b.y, w: b.width, h: b.height, right: b.right, bottom: b.bottom };
    };
    const header = document.querySelector("[data-ai-work-header]");
    const hb = header.getBoundingClientRect();
    const title = header.querySelector('[data-ai-work-layer="title"]');
    const h1 = title?.querySelector("h1");
    const model = header.querySelector("[data-ai-work-model-name]");
    const bar = header.querySelector("[data-ai-work-progress]");
    const text = header.querySelector("[data-ai-work-progress-text]");
    const fill = header.querySelector("[data-ai-work-progress-fill]");
    const estimate = header.querySelector("[data-ai-work-estimate]");
    const cs = fill ? getComputedStyle(fill) : null;
    const laranja = [...header.querySelectorAll("*")].filter((el) =>
      String(el.getAttribute("class") ?? "").includes("bg-orange"),
    ).length;
    return {
      header: r(header),
      h1: h1 ? r(h1) : null,
      model: model ? r(model) : null,
      modelName: model?.getAttribute("data-ai-work-model-name") ?? null,
      barState: bar?.getAttribute("data-ai-work-progress") ?? null,
      percent: bar?.getAttribute("data-ai-work-progress-percent") ?? null,
      ariaNow: bar?.getAttribute("aria-valuenow") ?? null,
      textHasPercent: text ? /\d+\s*%/.test(text.textContent ?? "") : false,
      textHasFill: Boolean(text?.querySelector("[data-ai-work-progress-fill]")),
      fill: fill ? r(fill) : null,
      // the AUTHORED width (inline style, e.g. "32%"): the binding the card
      // asks for. The rendered rect chases it through the linear transition
      // while the curve moves (~22 px/s in the fast knots), so the rect lags
      fillStyleWidth: fill?.style.width ?? null,
      fillContainer: fill?.parentElement ? r(fill.parentElement) : null,
      fillBg: cs?.backgroundColor ?? null,
      fillAnim: cs?.animationName ?? null,
      fillOpacity: cs?.opacity ?? null,
      estimate: estimate?.getAttribute("data-ai-work-estimate") ?? null,
      laranja,
    };
  });

const loadEstado = async (page, estado, domEstado = estado) => {
  await page.evaluate((e) => {
    localStorage.setItem("__prova_estado", e);
  }, estado);
  await page.reload({ waitUntil: "domcontentloaded" });
  await abrePainel(page);
  const ok = await esperaEstado(page, domEstado);
  return ok !== null;
};

const run = async () => {
  const { chromium } = await import("playwright");
  console.log("[prova] subindo vite preview…");
  const preview = spawn("npx", ["vite", "preview", "--port", String(PORT), "--strictPort"], {
    cwd: ROOT,
    stdio: ["ignore", "pipe", "pipe"],
    detached: true,
  });
  let previewLog = "";
  preview.stdout.on("data", (d) => (previewLog += d));
  preview.stderr.on("data", (d) => (previewLog += d));
  preview.on("error", (e) => (previewLog += `\nspawn error: ${e.message}`));
  preview.on("exit", (code) => (previewLog += `\npreview exit code=${code}`));

  const browser = await chromium.launch({
    headless: true,
    executablePath: CHROME || undefined,
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on("console", (m) => {
    if (m.type() === "error") consoleErrors.push(m.text().slice(0, 300));
  });
  page.on("pageerror", (e) =>
    consoleErrors.push(
      `pageerror: ${e.message} @ ${String(e.stack ?? "").split("\n")[1]?.trim() ?? "?"}`.slice(0, 300),
    ),
  );

  try {
    // wait for the preview to open its port
    const until = Date.now() + 60_000;
    let up = false;
    while (Date.now() < until && !up) {
      await sleep(300);
      up = previewLog.includes("Local:") || previewLog.includes(String(PORT));
    }
    if (!up) {
      // last resort: curl the port; the npx banner sometimes takes longer
      // than the banner itself
      const res = await fetch(URL_BASE).catch(() => null);
      if (!res || !res.ok) throw new Error(`vite preview não abriu:\n${previewLog}`);
    }

    await page.addInitScript(INIT);
    await page.goto(URL_BASE, { waitUntil: "domcontentloaded" });
    await abrePainel(page);

    // ============ ESTADO running ============
    if ((await esperaEstado(page, "running")) === null) {
      const boot = await page.screenshot({ fullPage: true });
      writeFileSync(resolve(OUT_DIR, "prova-boot-falhou.png"), boot);
      throw new Error(`painel não chegou em running. console: ${consoleErrors.slice(0, 8).join(" | ")} | cmds desconhecidos: ${(await page.evaluate(() => window.__prova.log)).join(",")}`);
    }
    const r1 = await leHeader(page);

    // M1 — o modelo no topo, à direita do título
    mede(
      'M1 modelo na layer title (existe)',
      '[data-ai-work-model-name] dentro de [data-ai-work-layer="title"]',
      r1.model ? `pill "${r1.modelName}"` : "ausente",
      Boolean(r1.model),
    );
    const m1pos = r1.model && r1.h1
      ? {
          direita: r1.model.x > r1.h1.x + r1.h1.w,
          mesmaLinha: Math.abs(r1.model.y - r1.h1.y) < 20,
          bordaDireitaPx: Math.round(r1.header.right - r1.model.right),
        }
      : null;
    mede(
      'M1 modelo à direita do h1',
      "model.x > h1.x + h1.width",
      m1pos,
      Boolean(m1pos?.direita),
    );
    mede(
      'M1 modelo na mesma linha do h1',
      "|model.y - h1.y| < 20",
      m1pos?.mesmaLinha ?? false,
      Boolean(m1pos?.mesmaLinha),
    );
    mede(
      "M1 borda direita do modelo a <= 40px da borda do painel",
      "header.right - model.right <= 40",
      m1pos?.bordaDireitaPx,
      (m1pos?.bordaDireitaPx ?? 999) <= 40,
    );

    // M2 — % e barra na mesma linha, 2px, largura = percent
    mede(
      "M2 progress-text tem a % e o fill na mesma linha",
      "texto da % + [data-ai-work-progress-fill] dentro de [data-ai-work-progress-text]",
      { textHasPercent: r1.textHasPercent, textHasFill: r1.textHasFill },
      r1.textHasPercent && r1.textHasFill,
    );
    const pct = Number(r1.percent);
    mede(
      "M2 fill tem 2px de altura",
      "|height - 2| <= 0.5",
      r1.fill?.h,
      r1.fill != null && Math.abs(r1.fill.h - 2) <= 0.5,
    );
    // the width=percent BINDING is the inline style (exact); the rendered rect
    // is proven by the card's own words ("a barra corre da esquerda pra
    // direita à medida que a % sobe"): two samples, the rect grows WITH the
    // percent (the transition chases the moving curve, so a px target is
    // timing-luck, not truth)
    const stylePct = r1.fillStyleWidth ? parseFloat(r1.fillStyleWidth) : null;
    mede(
      "M2 largura do fill = percent (style.width inline)",
      `style.width == ${pct}%`,
      r1.fillStyleWidth,
      stylePct !== null && Math.abs(stylePct - pct) <= 0.01,
    );
    await sleep(2000);
    const r1w = await leHeader(page);
    mede(
      "M2 a barra corre E→P: rect do fill cresce com o percent",
      `rect e percent sobem juntos (${Math.round(r1.fill?.w ?? 0)}px@${r1.percent}% → ?)`,
      `${Math.round(r1w.fill?.w ?? 0)}px@${r1w.percent}%`,
      r1w.fill != null && r1.fill != null &&
        r1w.fill.w > r1.fill.w && Number(r1w.percent) > Number(r1.percent),
    );
    mede(
      "M2 aria-valuenow == percent e < 100",
      "aria-valuenow === percent < 100",
      { ariaNow: r1.ariaNow, percent: r1.percent },
      r1.ariaNow === r1.percent && pct < 100,
    );

    // M3 — lime pulsante
    mede(
      'M3 fill lime #bef264',
      'backgroundColor com "190, 242, 100"',
      r1.fillBg,
      (r1.fillBg ?? "").includes("190, 242, 100"),
    );
    mede(
      'M3 animationName == "micah-request-breathe"',
      'micah-request-breathe',
      r1.fillAnim,
      r1.fillAnim === "micah-request-breathe",
    );
    const opacities = [];
    let fillMisses = 0;
    for (let i = 0; i < 3; i++) {
      if (i > 0) await sleep(700);
      // the feed re-reads between polls; if the sampling lands in the instant
      // of the re-read, the fill is briefly absent: retry, never lie
      let op = null;
      for (let t = 0; t < 12 && op === null; t++) {
        op = await page.evaluate(() => {
          const f = document.querySelector("[data-ai-work-progress-fill]");
          return f ? getComputedStyle(f).opacity : null;
        });
        if (op === null) {
          fillMisses++;
          await sleep(150);
        }
      }
      if (op === null) {
        const diag = await page.evaluate(() => {
          const header = document.querySelector("[data-ai-work-header]");
          const g = (n) => header?.getAttribute(n) ?? null;
          return {
            session: g("data-ai-work-session"),
            count: g("data-ai-work-count"),
            stages: g("data-ai-work-stages"),
            phase: g("data-ai-work-phase"),
            mirror: g("data-ai-work-mirror"),
            barState: header?.querySelector("[data-ai-work-progress]")?.getAttribute("data-ai-work-progress") ?? null,
            percent: header?.querySelector("[data-ai-work-progress]")?.getAttribute("data-ai-work-progress-percent") ?? null,
            model: header?.querySelector("[data-ai-work-model-name]")?.getAttribute("data-ai-work-model-name") ?? null,
            estimate: header?.querySelector("[data-ai-work-estimate]")?.getAttribute("data-ai-work-estimate") ?? null,
            lastReqState: header?.querySelector("[data-ai-work-last-request-state]")?.getAttribute("data-ai-work-last-request-state") ?? null,
            unknownCmds: (window.__prova?.log ?? []).slice(0, 12),
          };
        });
        throw new Error(`fill não voltou após o re-read do feed. diag: ${JSON.stringify(diag)} | console: ${consoleErrors.slice(0, 6).join(" | ")}`);
      }
      opacities.push(op);
    }
    const pulsos = new Set(opacities).size;
    if (fillMisses > 0)
      console.log(
        `[prova] fill ausente em ${fillMisses} tentativa(s) de amostragem (janela do re-read do feed)`,
      );
    mede(
      "M3 pulso vivo (opacity em 3 instantes, >=2 distintos)",
      ">= 2 valores distintos em ~700ms",
      opacities,
      pulsos >= 2,
    );
    await page.locator("[data-ai-work-header]").screenshot({
      path: resolve(OUT_DIR, "prova-running.png"),
    });

    // M4 — laranja fora
    mede(
      'M4 zero classe "bg-orange" no header',
      "0 elementos com bg-orange",
      r1.laranja,
      r1.laranja === 0,
    );

    // M5 — estimativa correndo, percent viva
    const est1 = r1.estimate;
    mede(
      'M5 estimativa "pronta em ~X"',
      "/^pronta em ~\\d+\\s?(s|min|h)/ (o formato do E1: ~12s, ~4 min)",
      est1,
      /^pronta em ~\d+\s?(s|min|h)/.test(est1 ?? ""),
    );
    const pct1 = r1.percent;
    await sleep(3200);
    const r1b = await leHeader(page);
    mede(
      "M5 percent muda em >=3s (atualizacao viva)",
      `percent != ${pct1}`,
      r1b.percent,
      r1b.percent !== pct1,
    );

    // ============ ESTADO done ============
    if (!(await loadEstado(page, "done"))) {
      throw new Error(`painel não chegou em done. console: ${consoleErrors.slice(0, 8).join(" | ")}`);
    }
    const r2 = await leHeader(page);
    mede(
      "D1 done: aria-valuenow == 100",
      "100",
      r2.ariaNow,
      r2.ariaNow === "100",
    );
    const w2 = r2.fill && r2.fillContainer ? r2.fill.w / r2.fillContainer.w : 0;
    mede(
      "D2 done: fill em 100% da largura",
      "~1.0",
      Math.round(w2 * 1000) / 1000,
      Math.abs(w2 - 1) <= 0.01,
    );
    mede(
      'D3 done: estimativa "pronta"',
      '"pronta"',
      r2.estimate,
      r2.estimate === "pronta",
    );
    mede(
      'D4 done: pulso para (animationName "none")',
      '"none"',
      r2.fillAnim,
      r2.fillAnim === "none",
    );
    mede(
      "D5 done: modelo segue no topo",
      "pill na layer title",
      r2.modelName,
      Boolean(r2.model),
    );
    await page.locator("[data-ai-work-header]").screenshot({
      path: resolve(OUT_DIR, "prova-done.png"),
    });

    // ============ ESTADO error ============
    // in the DOM the state of a stopped request is "held" (lib/progress.ts)
    if (!(await loadEstado(page, "error", "held"))) {
      throw new Error(`painel não chegou em error/held. console: ${consoleErrors.slice(0, 8).join(" | ")}`);
    }
    const r3 = await leHeader(page);
    mede(
      "E1 error: percent segurada, nunca 100",
      "aria-valuenow < 100",
      r3.ariaNow,
      r3.ariaNow !== null && Number(r3.ariaNow) < 100,
    );
    mede(
      "E2 error: estimativa ausente",
      "sem [data-ai-work-estimate]",
      r3.estimate,
      r3.estimate === null,
    );
    await page.locator("[data-ai-work-header]").screenshot({
      path: resolve(OUT_DIR, "prova-held.png"),
    });

    const total = medidas.length;
    const ok = medidas.filter((m) => m.bateu).length;
    const resultado = {
      gerado_em: new Date().toISOString(),
      card: "aiwork-header-progresso-2026-12-22",
      build: "vite preview (produção, dist/)",
      browser: "playwright chromium headless",
      suite: { total, bateram: ok, falharam: total - ok },
      console_errors: consoleErrors.slice(0, 10),
      screenshots: {
        running: "docs/ronda-planos/aiwork-header-progresso-2026-12-22/prova-running.png",
        done: "docs/ronda-planos/aiwork-header-progresso-2026-12-22/prova-done.png",
        held: "docs/ronda-planos/aiwork-header-progresso-2026-12-22/prova-held.png",
      },
      medidas,
    };
    writeFileSync(
      resolve(OUT_DIR, "resultado-prova.json"),
      JSON.stringify(resultado, null, 2) + "\n",
    );
    console.log(`\n[prova] ${ok}/${total} medidas bateram. JSON gravado.`);
    if (ok !== total) process.exitCode = 1;
  } finally {
    await browser.close().catch(() => {});
    // the whole tree of the preview (npx → vite): the pipes open keep node alive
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
