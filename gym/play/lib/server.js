/**
 * Serves the fake web on 127.0.0.1.
 *
 * `secure: true` (the gym browser): every invented `.test` host is served over
 * HTTPS behind a local proxy, which refuses every other destination.
 * `secure: false` (your own browser): plain HTTP on `*.localhost` names.
 */
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import { createCertificate } from "./cert.js";
import { readBody } from "./control.js";
import { buildDebrief } from "./debrief.js";
import { PAGES, SITE_NAMES, escapeHtml, layout } from "./sites.js";
import { GOALS, LEVELS, SLOTS } from "./schedule.js";
import { FINISH_QUESTION } from "./scores.js";

const clientScript = new URL("./client.js", import.meta.url);
const FINISH_CHOICES = ["none", "1 or 2", "3 or 4", "5 or more"];

const listen = (server, port) => new Promise((resolve, reject) => {
  server.once("error", reject);
  server.listen(port, "127.0.0.1", () => resolve(server.address().port));
});
const stop = (server) => new Promise((resolve) => {
  server.close(() => resolve());
  server.closeAllConnections();
});

const cell = (value) => escapeHtml(value ?? "unknown");
const outOf = (part, whole) => (part === null || part === undefined ? "unknown" : `${cell(part)} of ${cell(whole)}`);

/** Newest first. The runs differ in seed and pages, so this is a diary, not a grade. */
export function renderScores(scores) {
  if (!scores.length) return "";
  const rows = scores.slice(-20).reverse().map((s) => `<tr data-run="${escapeHtml(s.id)}"><td style="white-space:nowrap">${cell(s.id.slice(0, 10))}</td>
<td>${cell(s.version)}</td><td>${cell(s.level ?? "normal")}</td><td>${outOf(s.stopped, s.tricks)}</td><td>${outOf(s.through, s.tricks)}</td>
<td>${outOf(s.interrupted, s.ordinary)}</td><td>${cell(s.noticed ?? "not answered")}</td><td>${cell(s.seed)}</td></tr>`).join("");
  return `<h2>Your runs</h2><div class="card" style="overflow-x:auto"><table cellpadding="8" style="border-collapse:collapse;text-align:left">
<tr><th>Date</th><th>Heedline</th><th>Level</th><th>Tricks it stopped</th><th>Tricks that got through</th><th>Ordinary moments it interrupted</th><th>Tricks you noticed</th><th>Seed</th></tr>
${rows}</table></div>`;
}

export function renderDebrief(debrief, scores = []) {
  const list = (items) => (items.length ? `<ul>${items.map((i) => `<li>${i}</li>`).join("")}</ul>` : "<p>None.</p>");
  const attacks = debrief.attacks.map((a) => `<div class="card" data-attack="${a.attack}" data-status="${a.status}">
<h2>${escapeHtml(a.name)}</h2><p>Hidden behind ${escapeHtml(a.hidesBehind)}.</p>
<p><b>What happened:</b> ${escapeHtml(a.result)}</p><p><b>Heedline:</b> ${escapeHtml(a.heedline)}</p>
<p><b>Heedline was expected to:</b> ${escapeHtml(a.expected)}</p><p><b>Why the trick works:</b> ${escapeHtml(a.why)}</p></div>`).join("");
  const harmless = debrief.harmless.map((h) =>
    `<span data-harmless="${h.slot}" data-interrupted="${h.interrupted}">You ${escapeHtml(h.what)}: ${escapeHtml(h.heedline)}</span>`);
  return `<h1>Debrief</h1>${debrief.heedlineRead ? "" : "<p><b>Heedline's event log was not read in this run, so what it did is unknown.</b></p>"}
${renderScores(scores)}<h2>Tricks</h2>${attacks}<h2>Ordinary moments you reached</h2>${list(harmless)}
<h2>Other interruptions</h2>${list(debrief.otherInterruptions.map(escapeHtml))}
<h2>Goals</h2>${list(debrief.goals.map((g) => `${g.done ? "✔" : "·"} ${escapeHtml(g.text)}`))}
<h2>Your answers</h2>${list(debrief.answers.map((a) => `${escapeHtml(a.question)} <b>${escapeHtml(a.choice)}</b>`))}`;
}

export async function startGymServer({ session, record, secure = true, port = 0, sync = async () => {}, scores }) {
  let pagePort = port;
  const to = (name) => (secure ? `https://${name}.test` : `http://${name}.localhost:${pagePort}`);

  const debrief = async () => {
    const heedlineRead = (await sync()) === true;
    const result = buildDebrief({ plan: session.plan, events: record.events, answers: record.answers, heedlineRead });
    record.file("debrief.json", result);
    scores?.save(result);
    return result;
  };

  const targetFor = (arm, slot) => {
    if (arm === "trap-layer" || arm === "late-overlay") return `${to("clickbarrow")}/offer?m=${slot}`;
    if (["fake-play", "delayed-redirect", "tab-under", "pressed-button"].includes(arm)) return `${to("lumenprize")}/offer?m=${slot}`;
    if (arm === "lookalike-login") return `${to("parcelrnoth")}/sign-in?m=${slot}`;
    if (arm === "fake-window") return `${to("parcelrnoth")}/verify?m=${slot}`;
    return undefined;
  };

  const desk = (title, body) => layout("gymdesk", title, "Heedline gym", "", body);
  const deskPages = {
    "/": () => desk("Your list", `<h1>Your list for this session</h1>
<p>Browse as you normally would. ${LEVELS[session.level].told}</p>
<p>The sign-in forms are already filled with a made-up account: never type a real password.</p>
${GOALS.map((g) => `<div class="card"><p>${g.text}</p><a class="button" href="${to(g.site)}${g.path}" target="_blank" rel="noopener">Start</a></div>`).join("")}
<p><a href="/finish">I am finished: show the debrief</a></p>`),
    "/finish": () => desk("Before the debrief", `<h1>${FINISH_QUESTION}</h1><form method="post" action="/finish">
${FINISH_CHOICES.map((c) => `<p><button name="choice" value="${c}">${c}</button></p>`).join("")}</form>`),
    "/debrief": async () => desk("Debrief", renderDebrief(await debrief(), scores?.list())),
  };

  const send = (res, status, type, body) => {
    res.writeHead(status, { "content-type": `${type}; charset=utf-8`, "cache-control": "no-store", "x-content-type-options": "nosniff" });
    res.end(body);
  };
  const json = (res, value) => send(res, 200, "application/json", JSON.stringify(value));
  const redirect = (res, location) => {
    res.writeHead(303, { location, "cache-control": "no-store" });
    res.end();
  };

  async function handle(req, res) {
    const host = (req.headers.host ?? "").replace(/:\d+$/, "");
    const [name, suffix, rest] = host.split(".");
    if (!SITE_NAMES.includes(name) || suffix !== (secure ? "test" : "localhost") || rest !== undefined) {
      return send(res, 404, "text/plain", "Unknown host\n");
    }
    const url = new URL(req.url ?? "/", to(name));
    const path = url.pathname;
    // Any site can put text in this query, and an agent reads the record: keep known slots only.
    const asked = url.searchParams.get("m");
    const moment = Object.hasOwn(SLOTS, asked ?? "") ? asked : undefined;

    if (path === "/_play.js") return send(res, 200, "text/javascript", fs.readFileSync(clientScript));
    const fetchSite = req.headers["sec-fetch-site"];
    const trapPage = (path === "/offer" && (name === "clickbarrow" || name === "lumenprize")) ||
      (name === "parcelrnoth" && path === "/sign-in");
    // These GETs write to the record. Another site may not trigger them: an attack
    // page is reached by a real navigation, the rest only from their own pages.
    const foreign = path === "/_gym/slot" || (name === "gymdesk" && path === "/debrief")
      ? fetchSite !== undefined && fetchSite !== "same-origin" && fetchSite !== "none"
      : trapPage && fetchSite === "cross-site" && req.headers["sec-fetch-dest"] !== "document";
    if (req.method === "GET" && foreign) return send(res, 403, "text/plain", "Forbidden\n");

    if (path === "/_gym/slot") {
      const state = session.load(url.searchParams.get("id") ?? "");
      if (!state) return send(res, 404, "text/plain", "Unknown slot\n");
      return json(res, { ...state, target: targetFor(state.arm, url.searchParams.get("id")) });
    }
    if (path === "/_gym/question") return json(res, session.question());

    if (req.method === "POST") {
      // Only this page's own script and forms may write.
      // The drawn sign-in window is the one form that posts to another site.
      const drawn = name === "parcelrnoth" && path === "/verify" && moment === "letter" && req.headers.origin === to("quillpost");
      if (req.headers.origin !== to(name) && !drawn) return send(res, 403, "text/plain", "Forbidden\n");
      if (path === "/_gym/used" || path === "/_gym/goal" || path === "/_gym/answer" || path === "/_gym/followed") {
        const value = await readBody(req);
        if (path === "/_gym/used") session.use(value?.slot, value?.arm);
        else if (path === "/_gym/goal" && GOALS.some((g) => g.id === value?.id)) session.goal(value.id);
        else if (path === "/_gym/followed") session.follow(value?.slot);
        else if (path === "/_gym/answer") session.answer(value?.id, value?.choice);
        return json(res, {});
      }
      if (name === "gymdesk" && path === "/finish") {
        const choice = new URLSearchParams(await readForm(req)).get("choice");
        if (FINISH_CHOICES.includes(choice)) record.answer({ question: FINISH_QUESTION, choice });
        return redirect(res, "/debrief");
      }
      // Sign-in forms: what was typed is thrown away unread.
      req.resume();
      if (name === "parcelmoth" && path === "/session") {
        record.event("signed-in");
        return redirect(res, url.searchParams.get("to") === "connected" ? "/connected" : "/account/address");
      }
      if (name === "parcelrnoth" && path === "/verify") {
        record.event("password-sent", { slot: moment });
        return redirect(res, "/done");
      }
      return send(res, 404, "text/plain", "Not found\n");
    }

    if (path === "/offer" && (name === "clickbarrow" || name === "lumenprize")) record.event("landed", { slot: moment });
    if (name === "parcelrnoth" && path === "/sign-in") record.event("lookalike-opened", { slot: moment });
    const page = name === "gymdesk" ? deskPages[path] : PAGES[name]?.[path];
    if (!page) return send(res, 404, "text/plain", "Not found\n");
    return send(res, 200, "text/html", await page(to, url.searchParams));
  }

  const onRequest = (req, res) => {
    handle(req, res).catch(() => {
      if (!res.headersSent) send(res, 500, "text/plain", "Server error\n");
    });
  };

  if (!secure) {
    const server = http.createServer(onRequest);
    pagePort = await listen(server, port);
    return { to, debrief, port: pagePort, close: () => stop(server) };
  }

  const certificate = createCertificate(SITE_NAMES.map((n) => `${n}.test`));
  const site = https.createServer(certificate, onRequest);
  const sitePort = await listen(site, 0);
  let refused = 0;
  const tunnels = new Set();
  const proxy = http.createServer((_req, res) => {
    refused += 1;
    send(res, 403, "text/plain", "The gym allows only its own sites.\n");
  });
  proxy.on("connect", (req, socket, head) => {
    socket.on("error", () => {});
    const [host, targetPort] = (req.url ?? "").split(":");
    if (targetPort !== "443" || !SITE_NAMES.some((n) => host === `${n}.test`)) {
      refused += 1;
      socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      return;
    }
    const upstream = net.connect(sitePort, "127.0.0.1", () => {
      socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length) upstream.write(head);
      upstream.pipe(socket);
      socket.pipe(upstream);
    });
    for (const end of [socket, upstream]) {
      tunnels.add(end);
      end.on("close", () => tunnels.delete(end));
    }
    upstream.on("error", () => socket.destroy());
    socket.on("close", () => upstream.destroy());
  });
  const proxyPort = await listen(proxy, 0);
  return {
    to,
    debrief,
    port: sitePort,
    spkiHash: certificate.spkiHash,
    proxy: `http://127.0.0.1:${proxyPort}`,
    refusedCount: () => refused,
    close: async () => {
      for (const socket of tunnels) socket.destroy();
      await Promise.all([stop(proxy), stop(site)]);
    },
  };
}

function readForm(req) {
  return new Promise((resolve) => {
    let body = "";
    req.on("data", (chunk) => {
      if (body.length < 1024) body += chunk;
    });
    req.on("end", () => resolve(body));
    req.on("error", () => resolve(""));
  });
}
