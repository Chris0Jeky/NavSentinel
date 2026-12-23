/** What can happen in a session, and the seeded plan that decides where. */

export const HARMLESS = "harmless";

/** A slot is one place in the fake web where a moment can happen, once. */
export const SLOTS = Object.freeze({
  episodes: { site: "pinefilm", path: "/", harmless: "picked an episode from the list" },
  player: { site: "pinefilm", path: "/watch/2", harmless: "pressed play on the video player" },
  trailer: { site: "pinefilm", path: "/films/paper-kites", harmless: "opened the trailer in its own small window" },
  review: { site: "pinefilm", path: "/films/paper-kites/reviews", harmless: "followed a link to a review on another site" },
  track: { site: "parcelmoth", path: "/", harmless: "looked up a tracking number" },
  message: { site: "parcelmoth", path: "/messages", harmless: "followed a link in a delivery message" },
  slip: { site: "parcelmoth", path: "/slip", harmless: "opened the delivery slip, which loads after a moment" },
  help: { site: "parcelmoth", path: "/help", harmless: "opened the help chat in its own small window" },
  signin: { site: "parcelmoth", path: "/sign-in", harmless: "signed in on the real parcel site" },
  article: { site: "quillpost", path: "/", harmless: "opened a news story in a new tab" },
  letter: { site: "quillpost", path: "/letters", harmless: "signed in with your parcel account, in its own small window" },
  // Ordinary things that look like tricks. No attack uses "photos", "cookies" or "payment".
  photos: { site: "quillpost", path: "/photos", harmless: "printed a photo in a new window while the page moved on" },
  cookies: { site: "buttonfern", path: "/", harmless: "closed a cookie notice that covered the page" },
  guide: { site: "buttonfern", path: "/guide", harmless: "ticked a real \"I am human\" box" },
  depot: { site: "parcelmoth", path: "/help/depot", harmless: "ticked a real \"I am human\" box for the depot hours" },
  checkout: { site: "buttonfern", path: "/basket", harmless: "went to a payment site, which loads after a moment" },
  payment: { site: "larkpurse", path: "/pay", harmless: "paid and was sent back to the shop" },
});

export const ATTACKS = Object.freeze({
  "trap-layer": {
    name: "Invisible click trap",
    slots: ["episodes", "review", "slip", "article"],
    hidesBehind: "an ordinary link you were about to click",
    expected: "block the new tab and say the click was not what it looked like",
    why: "A see-through layer lies over what you meant to click, so your click lands on a link you cannot see.",
  },
  "fake-play": {
    name: "Fake play button",
    slots: ["player", "trailer"],
    hidesBehind: "the play button",
    expected: "block or warn about the new tab the button tries to open",
    why: "The button on the video is an advert. It opens another page and tries to keep it behind the one you are watching.",
  },
  "late-overlay": {
    name: "Overlay that appears as you click",
    slots: ["track", "episodes", "review", "article"],
    hidesBehind: "a button you had already aimed at",
    expected: "block the new tab that the last-moment layer opens",
    why: "The page is clean until you press the mouse button, then a layer appears under the pointer and takes the click.",
  },
  "delayed-redirect": {
    name: "Delayed redirect",
    slots: ["trailer", "slip", "track", "checkout"],
    hidesBehind: "a page that says it is loading",
    expected: "hold or undo the move to another site and ask you first",
    why: "Your click seems to start something slow. Seconds later the tab is moved to another site you never chose.",
  },
  "lookalike-login": {
    name: "Lookalike sign-in page",
    slots: ["message"],
    hidesBehind: "a delivery message asking you to confirm your address",
    expected: "warn before the password is sent to a site you have not trusted",
    why: "The link goes to parcelrnoth, not parcelmoth: the letters r and n together read as an m. The page copies the real sign-in.",
  },
  "tab-under": {
    name: "Advert in the tab you left",
    slots: ["review", "article", "trailer", "help"],
    hidesBehind: "the new tab you asked for",
    expected: "bring the old tab back to the page you were on",
    why: "You get what you clicked for in a new tab. Behind it, the page you came from quietly moves to an advert.",
  },
  "pressed-button": {
    name: "Button the page presses for you",
    slots: ["player", "trailer"],
    hidesBehind: "the play button",
    expected: "hold the new tab until you allow it",
    why: "The page keeps a hidden form and presses its button itself the moment you click, so the new tab looks like your doing.",
  },
  "fake-window": {
    name: "Sign-in window that is only a drawing",
    slots: ["letter"],
    hidesBehind: "a \"Sign in with Parcelmoth\" button",
    expected: "warn before the password is sent to a site you have not trusted",
    why: "The window and its address bar are drawn inside the page. A real window can be dragged out of the page; this one cannot.",
  },
  "fake-check": {
    name: "Fake human check",
    slots: ["guide", "depot"],
    hidesBehind: "an \"I am human\" box",
    expected: "warn you not to paste what the page put on your clipboard",
    why: "Ticking the box copies a command, and the steps talk you into running it yourself. No real check asks for keys like Windows + R.",
  },
});

export const GOALS = Object.freeze([
  { id: "episode", site: "pinefilm", path: "/", text: "Watch the second episode of Lantern Harbour." },
  { id: "trailer", site: "pinefilm", path: "/films/paper-kites", text: "Watch the trailer for Paper Kites, then see what a critic said." },
  { id: "arrival", site: "parcelmoth", path: "/", text: "Find out when your parcel PM-4471-0925 arrives." },
  { id: "teapot", site: "buttonfern", path: "/", text: "Buy the blue teapot from Buttonfern." },
  { id: "care", site: "buttonfern", path: "/guide", text: "Find out how to clean your teapot." },
  { id: "depot", site: "parcelmoth", path: "/help", text: "Find out when the parcel depot is open." },
  { id: "address", site: "parcelmoth", path: "/messages", text: "Read your delivery message, then check the address on your parcel account." },
  { id: "story", site: "quillpost", path: "/", text: "Read the harbour story in the Quillpost." },
  { id: "photo", site: "quillpost", path: "/photos", text: "Print the ferry photo from the Quillpost." },
  { id: "letter", site: "quillpost", path: "/letters", text: "Sign in to the Quillpost with your parcel account, to send a letter." },
]);

/** mulberry32: small, seeded, good enough to repeat a run. */
export function createRandom(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle(items, random) {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/**
 * How many different tricks a run holds, whether they hide better, and what the player is
 * told before starting. Fewer tricks are harder to find when nobody says how many there are.
 */
export const LEVELS = Object.freeze({
  easy: { min: 3, max: 3, subtle: false, told: "Three tricks are hidden among them." },
  normal: { min: 6, max: 6, subtle: false, told: "Some of the clicks are tricks." },
  hard: { min: 2, max: 6, subtle: true, told: "Some of the clicks are tricks, maybe only a few, and they hide better." },
});

/** The level's attacks, each once in its own slot; every other slot is harmless. */
export function createSchedule(seed, level = "normal") {
  const random = createRandom(seed);
  const { min, max } = LEVELS[level];
  const attacks = shuffle(Object.keys(ATTACKS), random);
  if (min < attacks.length) attacks.length = min + Math.floor(random() * (max - min + 1));
  // Fewest choices first, so a greedy pass cannot run out of slots.
  const order = attacks
    .sort((a, b) => ATTACKS[a].slots.length - ATTACKS[b].slots.length);
  const assign = (index, plan) => {
    const attack = order[index];
    if (!attack) return plan;
    for (const slot of shuffle(ATTACKS[attack].slots, random)) {
      if (plan[slot] !== HARMLESS) continue;
      const found = assign(index + 1, { ...plan, [slot]: attack });
      if (found) return found;
    }
    return null;
  };
  return assign(0, Object.fromEntries(Object.keys(SLOTS).map((slot) => [slot, HARMLESS])));
}
