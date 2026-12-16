#!/usr/bin/env node
/**
 * Make the WebKitGTK inspector look like the discovery endpoint Playwright
 * expects, so the app's own webview can be driven in a proof (see
 * scripts/prove-terminal-width.mjs).
 *
 * WebKitGTK speaks its own protocol and publishes targets as an HTML page,
 * not as `/json/list`, so nothing on the Playwright side can find them. This
 * translates one into the other and changes nothing about the app.
 *
 * The inspector is opt-in and off by default: it only exists when the app was
 * started with `WEBKIT_INSPECTOR_HTTP_SERVER=127.0.0.1:<port>`. That flag is a
 * debugging door: while it is open, any local process can read and drive every
 * webview in the app, including the app's own UI. Never ship it on.
 *
 *   WEBKIT_INSPECTOR_HTTP_SERVER=127.0.0.1:9222 micah &
 *   node scripts/wk-inspector-shim.mjs --inspector 127.0.0.1:9222 --port 9991 --include-app
 */

import http from "node:http";

const args = process.argv.slice(2);
function arg(name, fallback) {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
}

const INSPECTOR = arg("inspector", "127.0.0.1:9222");
const PORT = Number(arg("port", "9991"));
/**
 * Targets that are the app itself, not a page the panel is showing. Publishing
 * them would point a validation run at Micah's own UI — the run would go green
 * against the wrong document, which is worse than failing.
 *
 * `--include-app` opts back in, for the one case where Micah's own UI IS the
 * thing under test (a sidebar, a panel, a menu). It has to be explicit: a run
 * that meant to read a page and silently got the app back is exactly the false
 * green this filter exists to prevent.
 */
const APP_ORIGINS = ["tauri://localhost", "tauri.localhost", "localhost:1420"];
const INCLUDE_APP = args.includes("--include-app");

/** The inspector page escapes what it prints; titles carry `&amp;` otherwise. */
function unescapeHtml(value) {
  return value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");
}

/** Scrape the inspector's target list. Returns [] when it is not listening. */
export async function readTargets(inspector = INSPECTOR) {
  const html = await new Promise((resolve, reject) => {
    const req = http.get(`http://${inspector}/`, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => {
        body += chunk;
      });
      res.on("end", () => resolve(body));
    });
    req.on("error", reject);
    req.setTimeout(4000, () => req.destroy(new Error("inspector timeout")));
  });

  const targets = [];
  // The page has no links: the socket path lives inside the Inspect button's
  // onclick, as `.../socket/<connection>/<target>/WebPage`.
  const re =
    /targetname"[^>]*>([^<]*)<\/div>\s*<div class="targeturl"[^>]*>([^<]*)<\/div>[\s\S]*?['"]\/(socket\/[^'"]+)['"]/g;
  for (const match of html.matchAll(re)) {
    const title = unescapeHtml(match[1].trim());
    const url = unescapeHtml(match[2].trim());
    const socket = match[3];
    if (!INCLUDE_APP && APP_ORIGINS.some((origin) => url.includes(origin))) continue;
    targets.push({
      id: socket,
      type: "page",
      title,
      url,
      webSocketDebuggerUrl: `ws://${inspector}/${socket}`,
      devtoolsFrontendUrl: "",
    });
  }
  return targets;
}

function serve() {
  const server = http.createServer(async (req, res) => {
    // A throw here reaches Playwright as an opaque 500 from the proxy, so the
    // failure has to name itself instead.
    try {
      if (req.url === "/json" || req.url === "/json/list") {
        const targets = await readTargets();
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(targets));
        return;
      }
      if (req.url === "/json/version") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ Browser: "WebKitGTK", "Protocol-Version": "1.3" }));
        return;
      }
      res.writeHead(404).end("not found");
    } catch (error) {
      res.writeHead(503, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: String(error?.message ?? error) }));
    }
  });
  server.listen(PORT, "127.0.0.1", () => {
    console.log(`shim on http://127.0.0.1:${PORT}/json  <-  inspector ${INSPECTOR}`);
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  if (args.includes("--once")) {
    readTargets()
      .then((targets) => {
        console.log(JSON.stringify(targets, null, 2));
        process.exit(targets.length > 0 ? 0 : 1);
      })
      .catch((error) => {
        console.error(String(error?.message ?? error));
        process.exit(1);
      });
  } else {
    serve();
  }
}
