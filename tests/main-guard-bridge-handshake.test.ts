// @vitest-environment happy-dom
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { installMainWorldNatives, takeGuardPort } from "./helpers/main-world-natives";

/**
 * The real main_guard bridge (#186). The guard creates the channel and hands
 * one end to the isolated loader before page script exists, so it must take
 * nothing from the window: no forged init, replay or re-pin. The browser side
 * of the handover is proved in tests/e2e/bridge-peer-takeover.spec.ts.
 */
const NS_SOURCE = "__navsentinel__";
const SESSION = "main-guard-suite";

type BridgeMessage = { type?: string; session?: string; [key: string]: unknown };
const received: BridgeMessage[] = [];
const handovers: Event[] = [];
let port: MessagePort;

const send = (message: BridgeMessage, session = SESSION): void =>
  port.postMessage({ source: NS_SOURCE, v: 1, session, ...message });
const types = () => received.map((message) => message.type);

async function waitFor(condition: () => boolean, label: string): Promise<void> {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > 2000) throw new Error(`timed out waiting for ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 100));

beforeAll(async () => {
  await installMainWorldNatives();
  if (typeof document.execCommand !== "function") {
    (document as unknown as { execCommand: () => boolean }).execCommand = () => false;
  }
  window.addEventListener("ns-main-port", (event) => handovers.push(event), true);
  port = await takeGuardPort(() => import("../extension/src/content/main_guard"));
  port.onmessage = (event: MessageEvent) => received.push(event.data as BridgeMessage);
  port.start();
});

afterAll(() => port.close());

// One handshake, step by step: the port opens once and keeps its first session.
describe("main_guard bridge (real guard)", { shuffle: false }, () => {
  it("offers the port once, during its own synchronous start", () => {
    expect(handovers).toHaveLength(1);
  });

  it("says and obeys nothing until the isolated world opens the bridge", async () => {
    send({ type: "ns-ping" });
    send({ type: "ns-bridge-open" }, "");
    await settle();
    expect(received).toEqual([]);
  });

  it("opens, announces itself and flushes what it buffered", async () => {
    send({ type: "ns-bridge-open" });
    await waitFor(() => types().includes("ns-main-guard-ready"), "buffered ns-main-guard-ready");
    expect(types()[0]).toBe("ns-bridge-ready");
    expect(received[0]!.session).toBe(SESSION);
  });

  it("keeps the first session: a second open or another session changes nothing", async () => {
    received.length = 0;
    send({ type: "ns-bridge-open" }, "other");
    send({ type: "ns-ping" }, "other");
    await settle();
    expect(received).toEqual([]);
    send({ type: "ns-ping" });
    await waitFor(() => types().includes("ns-pong"), "ns-pong");
  });

  it("ignores every message and handover event from the page", async () => {
    received.length = 0;
    const forged = new MessageChannel();
    const answers: unknown[] = [];
    forged.port1.onmessage = (event) => answers.push(event.data);
    for (const type of ["message", "ns-main-port"]) {
      const event = new MessageEvent(type, {
        data: { source: NS_SOURCE, type: "ns-port-init", v: 1, session: SESSION }, source: window,
      });
      Object.defineProperty(event, "ports", { value: [forged.port2] });
      window.dispatchEvent(event);
    }
    forged.port1.postMessage({ source: NS_SOURCE, type: "ns-bridge-open", v: 1, session: SESSION });
    forged.port1.postMessage({ source: NS_SOURCE, type: "ns-config", v: 1, session: SESSION, mode: "off" });
    await settle();
    expect(answers).toEqual([]);
    send({ type: "ns-ping" });
    await waitFor(() => types().includes("ns-pong"), "ns-pong after the forged init");
    forged.port1.close();
  });

  it("does not expose the port or session to a page replacement of postMessage", async () => {
    received.length = 0;
    const proto = Object.getPrototypeOf(port) as MessagePort;
    const post = proto.postMessage;
    const stolen: unknown[] = [];
    try {
      proto.postMessage = function (message: BridgeMessage) {
        if (this !== port) stolen.push(message);
        Reflect.apply(post, this, [message]);
      };
      send({ type: "ns-ping" });
      await waitFor(() => types().includes("ns-pong"), "native pong");
    } finally {
      proto.postMessage = post;
    }
    expect(stolen).toEqual([]);
  });
});
