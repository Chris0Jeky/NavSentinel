/** The agent seat: loopback only, one random token per run. See ../AGENT.md. */
import http from "node:http";
import { randomBytes, timingSafeEqual } from "node:crypto";

const MAX_BODY = 4096;

export function createToken() {
  return randomBytes(24).toString("hex");
}

export function isAuthorized(header, token) {
  const given = Buffer.from(typeof header === "string" ? header : "");
  const wanted = Buffer.from(`Bearer ${token}`);
  return given.length === wanted.length && timingSafeEqual(given, wanted);
}

export function readBody(req, limit = MAX_BODY) {
  return new Promise((resolve) => {
    let body = "";
    req.on("data", (chunk) => {
      if (body.length <= limit) body += chunk;
    });
    req.on("end", () => {
      try {
        resolve(body.length <= limit ? JSON.parse(body) : null);
      } catch {
        resolve(null);
      }
    });
    req.on("error", () => resolve(null));
  });
}

export async function startControl({ session, record, sync = async () => {}, token = createToken(), port = 0 }) {
  const server = http.createServer(async (req, res) => {
    const reply = (status, value) => {
      res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(JSON.stringify(value));
    };
    // The Host check keeps a web page from reaching this through DNS rebinding.
    if (!/^127\.0\.0\.1:\d+$/.test(req.headers.host ?? "")) return reply(403, { error: "forbidden" });
    if (!isAuthorized(req.headers.authorization, token)) return reply(401, { error: "unauthorized" });
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const route = `${req.method} ${url.pathname}`;
    try {
      if (route === "GET /state") {
        await sync();
        return reply(200, session.state());
      }
      if (route === "GET /events") {
        await sync();
        const since = Number(url.searchParams.get("since") ?? 0) || 0;
        return reply(200, { events: record.events.filter((e) => e.seq > since) });
      }
      if (route === "GET /answers") return reply(200, { answers: record.answers });
      if (route === "POST /next") {
        const body = await readBody(req);
        return session.choose(body?.arm) ? reply(200, session.state()) : reply(400, { error: "unknown arm" });
      }
      if (route === "POST /ask") {
        const body = await readBody(req);
        const question = session.ask(body?.text, body?.choices);
        return question ? reply(200, question) : reply(400, { error: "text and 2 to 4 short choices" });
      }
      return reply(404, { error: "not found" });
    } catch {
      return reply(500, { error: "failed" });
    }
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  return {
    address: server.address().address,
    url: `http://127.0.0.1:${server.address().port}`,
    token,
    close: () => new Promise((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    }),
  };
}
