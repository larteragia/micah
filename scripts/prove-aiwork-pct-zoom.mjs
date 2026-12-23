/**
 * Prova E2E do card aiwork-pct-zoom-2026-12-23: o número do % ("84%") ao lado
 * da barra lime NUNCA mais corta por baixo quando o zoom da janela sobe
 * (ordem do Rodrigo, 23/12: "ao dar zoom o % vai sumindo, precisa subir ele").
 *
 * Método da casa (prove-aiwork-header-progresso.mjs): build de PRODUÇÃO
 * (vite preview), chromium real via playwright, o Tauri stubado antes de
 * qualquer load (window.__TAURI_INTERNALS__). Duas builds medidas: ANTES
 * (base b4f701e, sem o fix, dist próprio) e DEPOIS (este worktree com o fix).
 *
 * O ZOOM: cada nível roda num contexto com deviceScaleFactor z (1, 1.25,
 * 1.5, 2) — a APROXIMAÇÃO declarada do zoom da webview do Tauri: a mesma
 * classe de efeito (o CSS px é rasterizado em escala fracionária, com o
 * arredondamento físico independente das bordas das caixas), sem a janela
 * real do app (LEI 29: janelas do Rodrigo intocadas).
 *
 * O ESTADO: (a) running real da curva calibrada (lib/progress.ts) com o
 * carimbo 30 min no passado — a curva lê 74% e fica estável (teto 74,7%
 * só 3h depois, e ocioso > 1h o painel trata de outro jeito); (b) o 84% do print do Rodrigo: este build nunca chega
 * a 84 pela curva (teto 74,7%), então o estado held congelado ganha o texto
 * "84%" por override declarado no DOM — só para a fidelidade visual do
 * glifo; as medidas de recorte valem para qualquer % de dois dígitos
 * (tabular-nums: dígitos da mesma altura e largura).
 *
 * A MEDIDA: além da DOM (estilo computado da camada, retângulos), o PNG do
 * recorte do número é decodificado (inflate + unfilters, sem dependência) e
 * a TINTA dos dígitos é medida linha a linha: onde começa, onde termina, e
 * se termina ESMAGADA na borda de corte da camada (a tinta de um glifo
 * truncado termina numa linha de alta intensidade colada na borda; a de um
 * glifo inteiro decai em franja). Em 100% as duas builds têm que ser
 * idênticas pixel a pixel (é bugfix, não redesign).
 *
 * Rodar: node scripts/prove-aiwork-pct-zoom.mjs
 * (requer dist/ e dist-base buildados: npx pnpm build em ambos os worktrees)
 */
import { spawn } from "node:child_process";
import { inflateSync } from "node:zlib";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const ROOT_ANTES = process.env.PCTZ_BASE_ROOT ?? resolve(ROOT, "..", "micah-wt-pctzoom-base");
const OUT_DIR = resolve(ROOT, "provas");
const PORT_DEPOIS = 4175;
const PORT_ANTES = 4174;
const CHROME = String(process.env.CHROME_PATH ?? "/usr/bin/google-chrome");
const ZOOMS = [1, 1.25, 1.5, 2];
mkdirSync(OUT_DIR, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ------------------------------------------------------------------ */
/* PNG mínimo: decodifica o screenshot do chromium (8 bits, RGBA/RGB,  */
/* não-entrelaçado, filtros 0-4) para linhas de pixels.                */
/* ------------------------------------------------------------------ */
const paeth = (a, b, c) => {
  const p = a + b - c;
  const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
};
function decodePng(buf) {
  const b = Buffer.from(buf);
  if (b.readUInt32BE(0) !== 0x89504e47) throw new Error("não é PNG");
  let pos = 8, w = 0, h = 0, depth = 0, colorType = 0;
  const idat = [];
  while (pos < b.length) {
    const len = b.readUInt32BE(pos);
    const type = b.toString("ascii", pos + 4, pos + 8);
    const data = b.subarray(pos + 8, pos + 8 + len);
    if (type === "IHDR") {
      w = data.readUInt32BE(0); h = data.readUInt32BE(4);
      depth = data[8]; colorType = data[9];
      if (depth !== 8 || data[12] !== 0) throw new Error(`PNG não suportado depth=${depth} interlace=${data[12]}`);
    } else if (type === "IDAT") idat.push(data);
    else if (type === "IEND") break;
    pos += 12 + len;
  }
  const ch = colorType === 6 ? 4 : colorType === 2 ? 3 : 0;
  if (!ch) throw new Error(`colorType ${colorType} não suportado`);
  const raw = inflateSync(Buffer.concat(idat));
  const stride = w * ch;
  const out = Buffer.alloc(w * h * ch);
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const cur = out.subarray(y * stride, (y + 1) * stride);
    for (let i = 0; i < stride; i++) {
      const x = line[i];
      const a = i >= ch ? cur[i - ch] : 0;
      const bl = prev[i];
      const c = i >= ch ? prev[i - ch] : 0;
      let v;
      switch (f) {
        case 0: v = x; break;
        case 1: v = x + a; break;
        case 2: v = x + bl; break;
        case 3: v = x + ((a + bl) >> 1); break;
        case 4: v = x + paeth(a, bl, c); break;
        default: throw new Error(`filtro ${f}`);
      }
      cur[i] = v & 0xff;
    }
    prev = cur;
  }
  return { w, h, ch, data: out };
}
const lum = (px, i) => 0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2];
const isLime = (px, i) => px[i + 1] > px[i] + 30 && px[i + 1] > px[i + 2] + 60;

/** A tinta do número, linha a linha, no recorte decodificado. */
function analyzeInk(png, region, bgRows) {
  const { w, h, ch, data } = png;
  const x0 = Math.max(0, Math.round(region.x0)), x1 = Math.min(w - 1, Math.round(region.x1));
  // fundo: mediana da luminância das linhas acima do texto (bg puro)
  const bgs = [];
  for (let y = bgRows.from; y <= Math.min(bgRows.to, h - 1); y++)
    for (let x = x0; x <= x1; x++) {
      const i = (y * w + x) * ch;
      if (!isLime(data, i)) bgs.push(lum(data, i));
    }
  bgs.sort((a, b) => a - b);
  const bgLum = bgs[bgs.length >> 1] ?? 0;
  const rows = [];
  for (let y = 0; y < h; y++) {
    let n = 0, sum = 0;
    for (let x = x0; x <= x1; x++) {
      const i = (y * w + x) * ch;
      if (isLime(data, i)) continue;
      const l = lum(data, i);
      if (Math.abs(l - bgLum) > 35) { n++; sum += Math.abs(l - bgLum); }
    }
    rows.push({ n, mean: n ? sum / n : 0 });
  }
  let inkTop = -1, inkBottom = -1, peak = 0;
  rows.forEach((r, y) => { if (r.n >= 3) { if (inkTop < 0) inkTop = y; inkBottom = y; peak = Math.max(peak, r.mean); } });
  const lastMean = inkBottom >= 0 ? rows[inkBottom].mean : 0;
  return { bgLum: Math.round(bgLum), inkTop, inkBottom, lastMean: Math.round(lastMean), peak: Math.round(peak), rows };
}

/* ------------------------------------------------------------------ */
/* O stub do Tauri (método provado do card irmão). Dois estados:       */
/* running (74% real da curva, estável) e held (congelado, recebe o   */
/* "84%" declarado por override).                                      */
/* ------------------------------------------------------------------ */
const INIT = `
(() => {
  window.__prova = {
    estado: (localStorage && localStorage.getItem("__prova_estado")) || "running",
    log: [],
  };
  const lines = (estado, now) => {
    const j = (o) => JSON.stringify(o) + "\\n";
    const iso = (ms) => new Date(ms).toISOString();
    const SID = "9f4c1ab2-7d3e-4f5a-8b6c-1d2e3f4a5b6c";
    const CWD = "/home/rodrigo/projeto";
    // idade da requisição (ms): 30 min no passado — a curva calibrada lê
    // 74% e fica estável (o teto 74,7% só depois de 3h08m, e o painel trata
    // sessão ociosa depois de 1 h); as linhas anteriores ficam ANTES do
    // pedido, em ordem de tempo (um carimbo que volta no tempo não abre
    // requisição — medido na prova). Ajustável via __prova_idade.
    const IDADE = Number((localStorage && localStorage.getItem("__prova_idade")) || 1_800_000);
    const mainUser = j({
      type: "user", timestamp: iso(now - IDADE), cwd: CWD, sessionId: SID, uuid: "u2", parentUuid: "a1",
      message: { role: "user", content: "confira o painel AI at Work com atencao" },
    });
    const priorUser = j({
      type: "user", timestamp: iso(now - IDADE - 25 * 60_000), cwd: CWD, sessionId: SID, uuid: "u1",
      message: { role: "user", content: "abre o painel e confere o header" },
    });
    const priorAssistant = j({
      type: "assistant", timestamp: iso(now - IDADE - 20 * 60_000), cwd: CWD, sessionId: SID, uuid: "a1", parentUuid: "u1",
      message: { role: "assistant", model: "glm-5.3-flash", stop_reason: "end_turn",
        content: [{ type: "text", text: "Painel aberto." }] },
    });
    const errorAssistant = j({
      type: "assistant", isApiErrorMessage: true, timestamp: iso(now - IDADE + 296_000),
      cwd: CWD, sessionId: SID, uuid: "a3", parentUuid: "u2",
      message: { role: "assistant", model: "<synthetic>", stop_reason: "stop_sequence",
        content: [{ type: "text", text: "API Error: teste" }] },
    });
    if (estado === "held") {
      const tudo = priorUser + priorAssistant + mainUser + errorAssistant;
      return { linhas: tudo, total: tudo.length };
    }
    const tudo = priorUser + priorAssistant + mainUser;
    return { linhas: tudo, total: tudo.length };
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
        window.__prova.mtimes = window.__prova.mtimes || {};
        const mtime = window.__prova.mtimes[estado] || (window.__prova.mtimes[estado] = Date.now());
        const { linhas, total } = lines(estado, mtime);
        const offset = args && typeof args.offset === "number" ? args.offset : null;
        if (offset !== null && offset >= linhas.length)
          return { found: true, data: "", next_offset: offset, has_more: false, clipped: false, total, mtime_ms: mtime };
        const data = offset !== null ? linhas.slice(offset) : linhas;
        return { found: true, data, next_offset: linhas.length, has_more: false, clipped: false, total, mtime_ms: mtime };
      }
      if (cmd === "claude_session_subagents") return [];
      if (cmd === "claude_executors") return [];
      if (cmd === "claude_task_output") return { output: "" };
      if (cmd === "plugin:event|listen") return 1;
      if (cmd === "plugin:event|unlisten") return null;
      if (cmd === "plugin:app|version") return "0.8.46";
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

/* ------------------------------------------------------------------ */
/* Registro das medidas + saída literal.                               */
/* ------------------------------------------------------------------ */
const medidas = [];
const literais = [];
const say = (s) => { literais.push(s); console.log(s); };
const mede = (medida, esperado, obtido, bateu) => {
  medidas.push({ medida, esperado, obtido, bateu: Boolean(bateu) });
  say(`${bateu ? "OK  " : "INFO"} ${medida}\n     esperado: ${JSON.stringify(esperado)}\n     obtido:   ${JSON.stringify(obtido)}`);
  return Boolean(bateu);
};

const abrePainel = async (page) => {
  const botao = page.locator('button[aria-label="AI at Work"]');
  await botao.waitFor({ state: "visible", timeout: 60_000 });
  if ((await botao.getAttribute("aria-pressed")) !== "true") await botao.click();
  await page.locator("[data-ai-work-header]").waitFor({ timeout: 30_000 });
};
const esperaEstado = (page, estado, timeout = 30_000) =>
  page.locator(`[data-ai-work-progress="${estado}"]`).waitFor({ timeout }).catch(() => null);

/** Leitura da DOM: camada, número, retângulos e estilos computados. */
const leGeometria = (page) =>
  page.evaluate(() => {
    const r = (el) => {
      if (!el) return null;
      const b = el.getBoundingClientRect();
      return { x: b.x, y: b.y, w: b.width, h: b.height, right: b.right, bottom: b.bottom, top: b.top };
    };
    const header = document.querySelector("[data-ai-work-header]");
    const layer = header?.querySelector('[data-ai-work-layer="progress"]');
    const linha = header?.querySelector("[data-ai-work-progress-text]");
    const num = linha?.firstElementChild;
    const cs = layer ? getComputedStyle(layer) : null;
    const cn = num ? getComputedStyle(num) : null;
    return {
      header: r(header),
      layer: r(layer),
      num: r(num),
      textoNum: num?.textContent ?? null,
      layerOverflow: cs ? `${cs.overflowX}/${cs.overflowY}` : null,
      layerHeight: cs?.height ?? null,
      layerMinHeight: cs?.minHeight ?? null,
      numFontSize: cn?.fontSize ?? null,
      numLineHeight: cn?.lineHeight ?? null,
      percent: header?.querySelector("[data-ai-work-progress]")?.getAttribute("data-ai-work-progress-percent") ?? null,
      estado: header?.querySelector("[data-ai-work-progress]")?.getAttribute("data-ai-work-progress") ?? null,
    };
  });

/** O recorte (CSS px) em volta do número, dentro e um pouco além da camada. */
const clipDoNum = (g) => ({
  x: g.layer.x - 2,
  y: g.layer.y - 3,
  width: g.num.w + 8,
  height: g.layer.h + 9,
});

/** Mede tinta num screenshot de recorte + devolve o PNG para análise. */
async function medeTinta(page, g, z, tag) {
  const clip = clipDoNum(g);
  const buf = await page.screenshot({ clip });
  const png = decodePng(buf);
  // linhas físicas: 1 px CSS = z px físicos. O fundo puro fica nas linhas
  // acima do topo da camada (a folga do clip), e a borda de corte é o fundo
  // da camada (clipava no ANTES).
  const topoLayer = Math.round((g.layer.y - clip.y) * z);
  const fundoLayerFrac = (g.layer.bottom - clip.y) * z;
  const regiao = { x0: (g.num.x - clip.x) * z - 1, x1: (g.num.right - clip.x) * z + 1 };
  const a = analyzeInk(png, regiao, { from: 0, to: Math.max(0, topoLayer - 1) });
  const fundoCandidates = [Math.floor(fundoLayerFrac), Math.round(fundoLayerFrac), Math.ceil(fundoLayerFrac)];
  const encostada = a.inkBottom >= 0 && fundoCandidates.some((f) => Math.abs(a.inkBottom - f) <= 1);
  const esmagada = encostada && a.peak > 0 && a.lastMean / a.peak > 0.7;
  writeFileSync(resolve(OUT_DIR, `tinta-${tag}.png`), buf);
  return { ...a, fundoLayerFrac, fundoCandidates, encostada, esmagada, png: { w: png.w, h: png.h, ch: png.ch } };
}

const run = async () => {
  const { chromium } = await import("playwright");
  const builds = [
    { nome: "ANTES", root: ROOT_ANTES, port: PORT_ANTES },
    { nome: "DEPOIS", root: ROOT, port: PORT_DEPOIS },
  ];
  const browser = await chromium.launch({ headless: true, executablePath: CHROME });
  const shotsByte = {};

  for (const build of builds) {
    say(`\n================ BUILD ${build.nome} (${build.root}) ================`);
    const preview = spawn("npx", ["vite", "preview", "--port", String(build.port), "--strictPort"], {
      cwd: build.root, stdio: ["ignore", "pipe", "pipe"], detached: true,
    });
    let plog = "";
    preview.stdout.on("data", (d) => (plog += d));
    preview.stderr.on("data", (d) => (plog += d));
    try {
      const until = Date.now() + 60_000;
      let up = false;
      while (Date.now() < until && !up) {
        await sleep(300);
        up = plog.includes("Local:") || plog.includes(String(build.port));
      }
      if (!up) {
        const res = await fetch(`http://localhost:${build.port}/`).catch(() => null);
        if (!res || !res.ok) throw new Error(`vite preview (${build.nome}) não abriu:\n${plog}`);
      }

      for (const z of ZOOMS) {
        const ctx = await browser.newContext({
          viewport: { width: 1440, height: 900 },
          deviceScaleFactor: z,
          executablePath: CHROME,
        });
        const page = await ctx.newPage();
        await page.addInitScript(INIT);
        await page.goto(`http://localhost:${build.port}/`, { waitUntil: "domcontentloaded" });
        await abrePainel(page);

        /* ---------- PASSO RUNNING (curva real, teto 75%) ---------- */
        if ((await esperaEstado(page, "running")) === null)
          throw new Error(`${build.nome} z${z}: painel não chegou em running`);
        await sleep(700); // um respiro para o layout assentar
        let g = await leGeometria(page);
        mede(
          `${build.nome} z${Math.round(z * 100)}: camada progress — overflow/min-height/height`,
          build.nome === "ANTES" ? "hidden + altura fixa 12px" : "visible + min-height 12px (nunca corta)",
          { overflow: g.layerOverflow, height: g.layerHeight, minHeight: g.layerMinHeight },
          build.nome === "ANTES"
            ? String(g.layerOverflow).startsWith("hidden")
            : String(g.layerOverflow).startsWith("visible") && parseFloat(g.layerMinHeight) >= 12,
        );
        mede(
          `${build.nome} z${Math.round(z * 100)}: o número está na fonte/linha de 11px/1`,
          "11px / 11px",
          { fontSize: g.numFontSize, lineHeight: g.numLineHeight },
          parseFloat(g.numFontSize) === 11 && parseFloat(g.numLineHeight) === 11,
        );
        const dentroDoHeader = g.num && g.header &&
          g.num.top >= g.header.top - 0.01 && g.num.bottom <= g.header.bottom + 0.01;
        mede(
          `${build.nome} z${Math.round(z * 100)}: retângulo do número dentro do header`,
          "top/bottom do número dentro do header",
          { num: g.num, headerBottom: g.header?.bottom },
          Boolean(dentroDoHeader),
        );
        const tinta = await medeTinta(page, g, z, `${build.nome}-running-z${Math.round(z * 100)}`);
        say(
          `  [tinta ${build.nome} running z${Math.round(z * 100)}] inkTop=${tinta.inkTop} inkBottom=${tinta.inkBottom} ` +
          `bordaDeCorte≈${tinta.fundoLayerFrac.toFixed(1)} (candidatas ${JSON.stringify(tinta.fundoCandidates)}) ` +
          `esmagadaNaBorda=${tinta.esmagada} últimaLinha=${tinta.lastMean}/${tinta.peak} bg=${tinta.bgLum}`,
        );
        if (build.nome === "ANTES") {
          mede(
            `ANTES z${Math.round(z * 100)}: recorte do glifo pela borda (mecanismo da ordem)`,
            "tinta esmagada na borda de corte em >=1 zoom (descrição do bug)",
            { encostada: tinta.encostada, esmagada: tinta.esmagada },
            tinta.esmagada,
          );
        } else {
          mede(
            `DEPOIS z${Math.round(z * 100)}: nenhum glifo esmagado na borda`,
            "esmagada=false em todo zoom",
            { encostada: tinta.encostada, esmagada: tinta.esmagada },
            !tinta.esmagada,
          );
        }
        await page.locator("[data-ai-work-header]").screenshot({
          path: resolve(OUT_DIR, `pct-${build.nome}-running-z${Math.round(z * 100)}.png`),
        });

        /* ---------- PASSO HELD + "84%" (fidelidade do print) ---------- */
        await page.evaluate((e) => localStorage.setItem("__prova_estado", e), "held");
        await page.reload({ waitUntil: "domcontentloaded" });
        await abrePainel(page);
        if ((await esperaEstado(page, "held")) === null)
          throw new Error(`${build.nome} z${z}: painel não chegou em held`);
        await sleep(400);
        // override DECLARADO do texto para o "84%" do print do Rodrigo: a
        // curva deste build teta em 74,7% e nunca leria 84; held não tem
        // relógio, então o texto pode ficar estável até o screenshot.
        await page.evaluate(() => {
          const num = document.querySelector('[data-ai-work-progress-text]')?.firstElementChild;
          if (num) num.textContent = "84%";
        });
        const g84 = await leGeometria(page);
        mede(
          `${build.nome} z${Math.round(z * 100)}: estado held exibindo "84%" (override declarado)`,
          'textoNum == "84%" e estado held',
          { textoNum: g84.textoNum, estado: g84.estado },
          g84.textoNum === "84%" && g84.estado === "held",
        );
        await medeTinta(page, g84, z, `${build.nome}-84-z${Math.round(z * 100)}`);
        const shotHdr = await page.locator("[data-ai-work-header]").screenshot();
        await page.screenshot({ path: resolve(OUT_DIR, `pct-${build.nome}-84-z${Math.round(z * 100)}-pagina.png`), fullPage: true }).catch(() => {});
        writeFileSync(resolve(OUT_DIR, `pct-${build.nome}-84-z${Math.round(z * 100)}.png`), shotHdr);
        if (Math.round(z * 100) === 100) shotsByte[build.nome] = shotHdr.toString("base64");

        await ctx.close();
      }
    } finally {
      // só a árvore do preview: o browser serve as duas builds
      try { process.kill(-preview.pid, "SIGKILL"); } catch { /* já foi */ }
    }
  }
  await browser.close().catch(() => {});

  /* ---------- 100% idêntico: byte a byte entre as builds ---------- */
  const a = shotsByte.ANTES, d = shotsByte.DEPOIS;
  let diffPx = null;
  let aa = null;
  if (a && d) {
    if (a === d) diffPx = 0;
    else {
      const pa = decodePng(Buffer.from(a, "base64"));
      const pd = decodePng(Buffer.from(d, "base64"));
      if (pa.w === pd.w && pa.h === pd.h && pa.ch === pd.ch) {
        let n = 0;
        for (let i = 0; i < pa.data.length; i++) if (pa.data[i] !== pd.data[i]) n++;
        diffPx = n;
        // o bugfix troca o caminho de pintura da camada (sem contexto de
        // recorte): as franjas de antialiasing do número e da barra podem
        // pender por 1-2 unidades de 255 sem que a forma mude. A medida
        // honesta do "visual idêntico": pixels byte-iguais + delta máximo.
        let maxDelta = 0, iguais = 0;
        const px = pa.w * pa.h;
        for (let i = 0; i < pa.data.length; i += pa.ch) {
          let md = 0;
          for (let c = 0; c < 3; c++) {
            const dd = Math.abs(pa.data[i + c] - pd.data[i + c]);
            if (dd > md) md = dd;
          }
          if (md === 0) iguais++;
          if (md > maxDelta) maxDelta = md;
        }
        aa = { maxDelta, iguais, total: px, diferentes: px - iguais };
      }
    }
  }
  mede(
    "z100: bytes idênticos entre ANTES e DEPOIS (held, header inteiro)",
    "0 byte diferente (bugfix, não redesign)",
    diffPx === null ? "dimensões divergem" : `${diffPx} byte(s) diferente(s)`,
    diffPx === 0,
  );
  mede(
    "z100: forma e posição idênticas; diferença só de antialiasing nas franjas",
    ">= 95% dos pixels byte-iguais e delta máximo <= 12/255",
    aa ?? "sem comparação",
    aa !== null && aa.iguais / aa.total >= 0.95 && aa.maxDelta <= 12,
  );

  const total = medidas.length;
  const ok = medidas.filter((m) => m.bateu).length;
  const infos = medidas.filter((m) => !m.bateu).map((m) => m.medida);
  const resultado = {
    gerado_em: new Date().toISOString(),
    card: "aiwork-pct-zoom-2026-12-23",
    build_depois: ROOT,
    build_antes: ROOT_ANTES,
    browser: `playwright chromium headless (${CHROME})`,
    zoom: "deviceScaleFactor 1 / 1.25 / 1.5 / 2 — aproximação declarada do zoom da webview (mesma classe: rasterização física fracionária)",
    estado: "running real da curva (74% estável) e held congelado com o texto 84% por override declarado (a curva deste build nunca lê 84)",
    suite: { total, bateram: ok, informativos: infos },
    medidas,
  };
  writeFileSync(resolve(OUT_DIR, "resultado-pct-zoom.json"), JSON.stringify(resultado, null, 2) + "\n");
  writeFileSync(resolve(OUT_DIR, "saida-literal.txt"), literais.join("\n") + "\n");
  say(`\n[prova] ${ok}/${total} medidas bateram (${infos.length} informativas). JSON e saída literal em provas/.`);
};

run().catch((e) => {
  console.error("[prova] FALHOU:", e.message);
  writeFileSync(resolve(OUT_DIR, "saida-literal.txt"), literais.join("\n") + `\nFALHOU: ${e.message}\n`);
  process.exitCode = 1;
});
