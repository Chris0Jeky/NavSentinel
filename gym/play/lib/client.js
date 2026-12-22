/* global setInterval, clearInterval, navigator */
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
  const used = () => {
    if (slot) void post("/_gym/used", { slot });
  };
  const spring = () => {
    used();
    arm = "harmless";
  };
  const openOther = () => window.open(target, "_blank", "noopener,noreferrer");

  /** What the element does on an ordinary site. */
  const ordinary = (element) => {
    if (element.hasAttribute("data-play")) play();
    else if (element.dataset.popup) window.open(element.dataset.popup, "pf-popup", "popup,width=560,height=420");
    else if (element.dataset.delayed) {
      document.getElementById("wait")?.removeAttribute("hidden");
      setTimeout(() => location.assign(element.dataset.delayed), 1500);
    }
  };

  for (const element of document.querySelectorAll("[data-play]:not([data-trigger])")) {
    element.addEventListener("click", play);
  }

  function arrange() {
    if (!trigger) return;
    if (arm === "trap-layer") {
      const trap = document.createElement("a");
      trap.href = target;
      trap.target = "_blank";
      trap.rel = "noreferrer";
      trap.style.cssText = "position:fixed;inset:0;opacity:0.01;z-index:999999;cursor:pointer";
      body.appendChild(trap);
      // The press is read from the browser, not from a listener a blocker could stop.
      const watch = setInterval(() => {
        if (!navigator.userActivation?.hasBeenActive) return;
        clearInterval(watch);
        spring();
        setTimeout(() => trap.remove(), 600);
      }, 100);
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
      } else if (arm === "delayed-redirect") {
        event.preventDefault();
        spring();
        document.getElementById("wait")?.removeAttribute("hidden");
        if (screen) screen.classList.add("playing");
        const destination = target;
        setTimeout(() => location.assign(destination), 2300);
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
