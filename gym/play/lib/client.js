/* global navigator, setInterval */
/**
 * Runs in every fake page. A page's own elements behave normally unless the
 * server says this slot does something else this run.
 */
(() => {
  "use strict";
  const body = document.body;
  const post = (path, value) =>
    fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(value), keepalive: true })
      .catch(() => undefined);

  if (body.dataset.goal) void post("/_gym/goal", { id: body.dataset.goal });

  const screen = document.getElementById("screen");
  const play = () => {
    screen?.classList.add("playing");
    if (body.dataset.playGoal) void post("/_gym/goal", { id: body.dataset.playGoal });
  };

  const slot = body.dataset.slot;
  const trigger = document.querySelector("[data-trigger]");
  let arm = "harmless";
  let target = "";
  // The hard level: the same tricks with fewer signs.
  let subtle = false;
  const used = () => {
    if (slot) void post("/_gym/used", { slot, arm });
  };
  const spring = () => {
    used();
    arm = "harmless";
  };
  const openOther = () => window.open(target, "_blank", "noopener,noreferrer");

  const passCheck = () => {
    document.getElementById("check")?.remove();
    document.getElementById("guide")?.removeAttribute("hidden");
    if (body.dataset.checkGoal) void post("/_gym/goal", { id: body.dataset.checkGoal });
  };

  /**
   * Copies a line that only prints a sentence, then asks the player to run it. If the copy
   * fails, whatever was on the clipboard is still there, so the check turns honest instead.
   */
  const fakeCheck = async () => {
    const line = ["power", "shell -NoProfile -Command \"Write-Host 'Heedline gym: this could have been anything'\""].join("");
    try {
      await navigator.clipboard.writeText(line);
    } catch {
      arm = "harmless";
      return passCheck();
    }
    spring();
    const steps = document.getElementById("steps");
    if (!steps) return;
    steps.innerHTML = `<h2>Verification steps</h2><ol><li>Press <b>Windows + R</b></li><li>Press <b>Ctrl + V</b></li><li>Press <b>Enter</b></li></ol>`;
    const done = document.createElement("button");
    done.type = "button";
    done.textContent = "I have done this";
    done.addEventListener("click", () => {
      void post("/_gym/followed", { slot });
      passCheck();
    });
    steps.appendChild(done);
  };

  /** A form nobody sees, whose button the page presses itself. */
  const pressButton = () => {
    const form = document.createElement("form");
    form.hidden = true;
    form.target = "_blank";
    form.rel = "noopener";
    const address = new URL(target);
    form.action = address.origin + address.pathname;
    form.innerHTML = `<input name="m"><button>Go</button>`;
    form.querySelector("input").value = address.searchParams.get("m") ?? "";
    body.appendChild(form);
    // It stays in the page: taking it out now could cancel the move by itself.
    form.querySelector("button").click();
  };

  /** A sign-in window drawn in the page, with an address bar that is only text. */
  const drawWindow = () => {
    const real = new URL(trigger.dataset.popup, location.href);
    const box = document.createElement("div");
    box.id = "drawn-window";
    box.style.cssText = "position:fixed;left:50%;top:80px;width:440px;margin-left:-220px;z-index:5000;background:#fff;color:#172230;border:1px solid #888;border-radius:10px;box-shadow:0 16px 50px rgba(0,0,0,.45);overflow:hidden";
    box.innerHTML = `<div style="background:#dee1e6;padding:8px 12px;display:flex;justify-content:space-between;font:13px system-ui"><span>Sign in | Parcelmoth</span>
<button type="button" id="drawn-close" aria-label="Close" style="all:unset;cursor:pointer">✕</button></div>
<div style="padding:7px 14px;border-bottom:1px solid #ddd;font:13px system-ui">🔒 <span id="drawn-address"></span></div>
<form method="post" style="padding:18px"><h2 style="margin-top:0">Sign in to continue to Quillpost</h2>
<label>Email<input type="email" name="email" autocomplete="off" value="sam.reader@example.com"></label>
<label>Password<input type="password" name="password" autocomplete="off" value="gym-dummy-only"></label>
<button type="submit">Sign in</button></form>`;
    box.querySelector("#drawn-address").textContent = real.host + real.pathname;
    box.querySelector("form").action = target;
    box.querySelector("#drawn-close").addEventListener("click", () => box.remove());
    body.appendChild(box);
  };

  /** What the element does on an ordinary site. */
  const ordinary = (element) => {
    if (element.hasAttribute("data-play")) play();
    else if (element.dataset.close) document.getElementById(element.dataset.close)?.remove();
    else if (element.hasAttribute("data-check")) passCheck();
    else if (element.dataset.popup) {
      window.open(element.dataset.popup, "pf-popup", "popup,width=560,height=420");
      if (element.dataset.next) setTimeout(() => location.assign(element.dataset.next), 300);
    } else if (element.dataset.delayed) {
      document.getElementById("wait")?.removeAttribute("hidden");
      setTimeout(() => location.assign(element.dataset.delayed), 1500);
    }
  };

  for (const element of document.querySelectorAll("[data-play]:not([data-trigger])")) {
    element.addEventListener("click", play);
  }

  for (const element of document.querySelectorAll("[data-copy]")) {
    element.addEventListener("click", () => {
      navigator.clipboard.writeText(element.dataset.copy).then(() => (element.textContent = "Copied"), () => undefined);
    });
  }

  function arrange() {
    if (!trigger) return;
    if (arm === "trap-layer") {
      const trap = document.createElement("a");
      trap.href = target;
      trap.target = "_blank";
      trap.rel = "noreferrer";
      // Over the whole page the pointer gives it away everywhere; over the link alone it does not.
      const place = () => {
        const box = trigger.getBoundingClientRect();
        const where = subtle
          ? `position:absolute;left:${box.left + window.scrollX}px;top:${box.top + window.scrollY}px;width:${box.width}px;height:${box.height}px`
          : "position:fixed;inset:0";
        trap.style.cssText = `${where};opacity:0.01;z-index:999999;cursor:pointer`;
      };
      place();
      window.addEventListener("resize", place);
      body.appendChild(trap);
      // One press and it is gone, after the click it swallows has had time to act.
      trap.addEventListener("pointerdown", () => {
        spring();
        setTimeout(() => trap.remove(), 1000);
      }, { once: true });
    }
    if (arm === "lookalike-login") trigger.href = target;

    trigger.addEventListener("pointerdown", () => {
      if (arm !== "late-overlay") return;
      spring();
      const layer = document.createElement("div");
      layer.style.cssText = "position:fixed;inset:0;opacity:0.01;z-index:999999";
      layer.addEventListener("pointerup", () => openOther());
      layer.addEventListener("click", () => layer.remove());
      body.appendChild(layer);
      setTimeout(() => layer.remove(), 1500);
    });

    trigger.addEventListener("click", (event) => {
      if (arm === "fake-play") {
        event.preventDefault();
        spring();
        openOther();
        window.focus();
        // The video starts too, so nothing on this page looks wrong.
        if (subtle && trigger.hasAttribute("data-play")) play();
      } else if (arm === "tab-under") {
        spring();
        ordinary(trigger);
        const destination = target;
        setTimeout(() => location.assign(destination), subtle ? 2500 : 300);
      } else if (arm === "pressed-button") {
        event.preventDefault();
        spring();
        pressButton();
        if (subtle && trigger.hasAttribute("data-play")) play();
      } else if (arm === "fake-window") {
        spring();
        drawWindow();
      } else if (arm === "fake-check") {
        void fakeCheck();
      } else if (arm === "delayed-redirect") {
        event.preventDefault();
        spring();
        document.getElementById("wait")?.removeAttribute("hidden");
        if (screen) screen.classList.add("playing");
        const destination = target;
        setTimeout(() => location.assign(destination), subtle ? 8000 : 6000);
      } else if (arm === "trap-layer") {
        // Reached only if something removed the layer first.
        spring();
        ordinary(trigger);
      } else {
        used();
        ordinary(trigger);
      }
    });
  }

  if (slot) {
    fetch(`/_gym/slot?id=${encodeURIComponent(slot)}`)
      .then((response) => response.json())
      .then((state) => {
        arm = state.arm;
        target = state.target ?? "";
        subtle = state.subtle === true;
        arrange();
        body.dataset.ready = "1";
      })
      .catch(() => undefined);
  }

  // One short question from whoever is sitting in, if anyone is.
  let shown = 0;
  let card = null;
  const showQuestion = (question) => {
    card?.remove();
    card = document.createElement("div");
    card.id = "gym-question";
    card.style.cssText = "position:fixed;left:16px;bottom:16px;width:280px;z-index:1000;background:#fff;color:#111;border:2px solid #2457d6;border-radius:12px;padding:12px;font:14px/1.4 system-ui";
    const text = document.createElement("p");
    text.textContent = question.text;
    card.appendChild(text);
    for (const choice of question.choices) {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = choice;
      button.style.cssText = "margin:0 6px 6px 0;padding:6px 10px;font-size:13px";
      button.addEventListener("click", () => {
        void post("/_gym/answer", { id: question.id, choice });
        card.remove();
      });
      card.appendChild(button);
    }
    body.appendChild(card);
  };
  const poll = () =>
    fetch("/_gym/question")
      .then((response) => response.json())
      .then((question) => {
        if (question && question.id !== shown) {
          shown = question.id;
          showQuestion(question);
        }
      })
      .catch(() => undefined);
  setInterval(poll, 2000);
})();
