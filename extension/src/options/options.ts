import type { CredMode, EventLogEntry, SuiteSettings, SuiteSettingsPatch } from "../shared/storage";
import { classifyEventTone } from "../shared/event_tone";
import { renderCleanupStatus } from "../shared/cleanup_status";
import { icon, logoSentinel } from "../shared/icons";
import { getSegValue, initSegKeyboard, setSegValue } from "../shared/seg_control";
import {
  OptionsWriteCoordinator,
  computePromptOutcomeStats,
  computeOverlayAutoDismissStats,
  acceptExternalSettings,
  findSettingsConflicts,
  describeJsBehaviorCapability,
  fmtTime,
  ImportSizeLimitError,
  runClearBehaviouralData,
  runClearStats,
  runImportFlow,
  withReentrancyGuard,
} from "./options_model";
// RI-07: the bundler resolves this to the no-op monitor whenever the active
// release profile leaves `capabilities.jsBehaviorInstrumentation` false, so the
// options page reads the same capability value the content script runs with.
import { jsBehaviorInstrumentationEnabled } from "@navsentinel/js-behavior-monitor";
import {
  addTrustedDomainWithResult,
  deriveOptionsSettingsPatch,
  parseOptionsInt as parseIntSafe,
  rebaseOptionsSettingsDraft,
  appendEvent,
  clearEventLog,
  clearAdaptiveScores,
  clearPromptOutcomes,
  clearTrustedDomains,
  exportAll,
  getEventLog,
  getPromptOutcomes,
  getSuiteSettings,
  getTrustedDomains,
  importAll,
  onSuiteSettingsChange,
  PromptOutcomeDeliveryError,
  SuiteSettingsConflictError,
  removeTrustedDomain,
  updateSuiteSettings,
  type PromptOutcomeEntry
} from "../shared/storage";
import {
  clearAllowlist,
  getAllowlist,
  removeAllowlistEntry,
  type Allowlist
} from "../shared/allowlist";
import {
  clearDomainProfiles,
  getTopSuspiciousDomains,
  type DomainProfile,
} from "../shared/domain_profile";
import { clearBehaviouralData } from "../shared/behavioural_reset";

// Icons
document.getElementById("logoSlot")!.innerHTML = logoSentinel(30, true);
document.getElementById("downloadIcon")!.innerHTML = icon("download", 13);
document.getElementById("navShieldIcon")!.innerHTML = icon("shield", 14);
document.getElementById("navChartIcon")!.innerHTML = icon("chart", 14);
document.getElementById("navListIcon")!.innerHTML = icon("list", 14);
document.getElementById("navLockIcon")!.innerHTML = icon("lock", 14);
document.getElementById("navGlobeIcon")!.innerHTML = icon("globe", 14);
document.getElementById("sidebarLockIcon")!.innerHTML = icon("lock", 12, "var(--ns-green)");

// Version
const versionEl = document.getElementById("version") as HTMLSpanElement;
versionEl.textContent = `v${chrome.runtime.getManifest().version}`;

// Advanced instrumentation capability (RI-07) — read-only disclosure, no control.
{
  const capability = describeJsBehaviorCapability(jsBehaviorInstrumentationEnabled);
  const stateEl = document.getElementById("jsBehaviorCapabilityState") as HTMLSpanElement;
  const detailEl = document.getElementById("desc-jsBehaviorCapability") as HTMLDivElement;
  stateEl.textContent = capability.state;
  detailEl.textContent = capability.detail;
}

// DOM references
const navModeSeg = document.getElementById("navModeSeg") as HTMLDivElement;
const navDebugEl = document.getElementById("navDebug") as HTMLButtonElement;
const autoDismissOverlaysEl = document.getElementById("dismiss") as HTMLButtonElement;
const credModeSeg = document.getElementById("credModeSeg") as HTMLDivElement;
const blockHttpEl = document.getElementById("blockHttpPasswordSubmit") as HTMLButtonElement;
const warnPasteEl = document.getElementById("warnOnPaste") as HTMLButtonElement;
const promptUntrustedEl = document.getElementById("promptOnUntrustedDomain") as HTMLButtonElement;
const promptMediumEl = document.getElementById("promptOnMediumRisk") as HTMLButtonElement;
const mediumThresholdEl = document.getElementById("mediumRiskThreshold") as HTMLInputElement;
const similarityEnabledEl = document.getElementById("similarityEnabled") as HTMLButtonElement;
const similarityMaxDistEl = document.getElementById("similarityMaxDistance") as HTMLInputElement;
const logLimitEl = document.getElementById("logLimit") as HTMLInputElement;
const logUsageEl = document.getElementById("logUsage") as HTMLSpanElement;
const allowlistEl = document.getElementById("allowlist") as HTMLDivElement;
const clearAllowlistBtn = document.getElementById("clearAllowlist") as HTMLButtonElement;
const trustedInputEl = document.getElementById("trustedInput") as HTMLInputElement;
const addTrustedBtn = document.getElementById("addTrusted") as HTMLButtonElement;
const clearTrustedBtn = document.getElementById("clearTrusted") as HTMLButtonElement;
const trustedListEl = document.getElementById("trustedList") as HTMLDivElement;
const eventLogEl = document.getElementById("eventLog") as HTMLDivElement;
const refreshLogBtn = document.getElementById("refreshLog") as HTMLButtonElement;
const clearLogBtn = document.getElementById("clearLog") as HTMLButtonElement;
const exportBtn = document.getElementById("exportBtn") as HTMLButtonElement;
const importFileEl = document.getElementById("importFile") as HTMLInputElement;
const statusEl = document.getElementById("status") as HTMLSpanElement;
const saveBtn = document.getElementById("save") as HTMLButtonElement;
const autoSaveEl = document.getElementById("autoSave") as HTMLInputElement;
const discardBtn = document.getElementById("discard") as HTMLButtonElement;
const dirtyStatusEl = document.getElementById("dirtyStatus")!;
const conflictEl = document.getElementById("settingsConflict")!;
const conflictTextEl = document.getElementById("conflictText")!;
const saveStatusEl = document.getElementById("saveStatus") as HTMLSpanElement;
const statTotalEl = document.getElementById("statTotal") as HTMLDivElement;
const statAllowRateEl = document.getElementById("statAllowRate") as HTMLDivElement;
const statBlockRateEl = document.getElementById("statBlockRate") as HTMLDivElement;
const statTrustRateEl = document.getElementById("statTrustRate") as HTMLDivElement;
const statDismissRateEl = document.getElementById("statDismissRate") as HTMLDivElement;
const statAvgScoreAllowEl = document.getElementById("statAvgScoreAllow") as HTMLDivElement;
const statAvgScoreBlockEl = document.getElementById("statAvgScoreBlock") as HTMLDivElement;
const refreshStatsBtn = document.getElementById("refreshStats") as HTMLButtonElement;
const clearStatsBtn = document.getElementById("clearStats") as HTMLButtonElement;
const topDomainsEl = document.getElementById("topDomains") as HTMLDivElement;
const domainProfilesEl = document.getElementById("domainProfiles") as HTMLDivElement;
const refreshProfilesBtn = document.getElementById("refreshProfiles") as HTMLButtonElement;
const clearProfilesBtn = document.getElementById("clearProfiles") as HTMLButtonElement;
const clearBehaviouralBtn = document.getElementById("clearBehavioural") as HTMLButtonElement;
const sidebarNav = document.getElementById("sidebarNav") as HTMLElement;

// The last canonical settings object rendered into the form. Save compares the
// current controls to this baseline rather than reconstructing a complete
// settings object, so a popup write cannot be silently overwritten by a stale
// Options page. (#558)
let renderedSettings: SuiteSettings | null = null;
// Keep the requested draft separate from the settings the page originally
// displayed. A delayed successful response must preserve edits made after Save,
// while a storage notification during the request needs the original baseline
// to identify a competing same-field writer. (#647)
let submittedSettings: SuiteSettings | null = null;
let submittedBaseline: SuiteSettings | null = null;
let submittedPatch: SuiteSettingsPatch | null = null;
let settingsGeneration = 0;
let conflicts: string[] = [];
let autoSaveTimer: number | undefined;
let saveBusy = false;
let saveInFlight: Promise<void> | null = null;
const writes = new OptionsWriteCoordinator();
let importApplying = false;
let importIncoming: SuiteSettings | null = null;
let importIncomingRevision = 0;
const shell = document.querySelector<HTMLElement>(".shell")!;
const importProgress = document.createElement("p");
importProgress.className = "settings-state";
importProgress.setAttribute("role", "status");
importProgress.hidden = true;
shell.before(importProgress);
// Inert fences trusted UI activation. The capture fence also rejects synthetic
// events, rather than relying on a disabled button as a write-ordering lock.
for (const type of ["click", "input", "change", "keydown"]) {
  document.addEventListener(type, (event) => {
    if (writes.importPending && event.target instanceof Node && shell.contains(event.target)) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  }, true);
}
const numericControls = [mediumThresholdEl, similarityMaxDistEl, logLimitEl];

function validNumbers(): boolean {
  return numericControls.every(el => el.value.trim() !== "" && el.validity.valid);
}

function captureInvalidNumbers(): Array<[HTMLInputElement, string]> {
  return numericControls.filter(el => !el.value.trim() || !el.validity.valid).map(el => [el, el.value]);
}

function restoreInvalidNumbers(values: Array<[HTMLInputElement, string]>): void {
  for (const [el, value] of values) el.value = value;
}

function updateDraftState(): void {
  const dirty = !!renderedSettings && (Object.keys(deriveOptionsSettingsPatch(renderedSettings, readSettingsDraft())).length > 0 || !validNumbers());
  dirtyStatusEl.textContent = conflicts.length ? "Conflicting changes — choose which values to keep." :
    !validNumbers() ? "Unsaved changes — enter valid numbers within the shown limits." :
    dirty ? "Unsaved changes" : "All changes saved";
  discardBtn.disabled = !dirty || saveBusy || writes.importPending;
  saveBtn.disabled = saveBusy || writes.importPending || conflicts.length > 0 || !validNumbers();
  conflictEl.hidden = conflicts.length === 0;
  conflictTextEl.textContent = `Changed in another window: ${conflicts.join(", ")}. Your edits have not been overwritten.`;
  // Report persisted behavior, even when the controls contain a manual draft.
  if (renderedSettings) {
    renderCleanupStatus(document.getElementById("cleanupStatus")!, renderedSettings.nav);
  }
}

function draftChanged(): void {
  updateDraftState();
  window.clearTimeout(autoSaveTimer);
  if (!writes.importPending && renderedSettings?.autoSave && !conflicts.length && validNumbers() && Object.keys(deriveOptionsSettingsPatch(renderedSettings, readSettingsDraft())).length) {
    autoSaveTimer = window.setTimeout(() => { void saveSettings(); }, 250);
  }
}

// Sidebar navigation
sidebarNav.addEventListener("click", (e) => {
  const btn = (e.target as HTMLElement).closest<HTMLButtonElement>(".nav-btn");
  if (!btn) return;
  const section = btn.dataset.section;
  if (!section) return;

  for (const b of Array.from(sidebarNav.querySelectorAll<HTMLButtonElement>(".nav-btn"))) {
    const isActive = b === btn;
    b.classList.toggle("active", isActive);
    if (isActive) {
      b.setAttribute("aria-current", "true");
    } else {
      b.removeAttribute("aria-current");
    }
  }

  const panes = document.querySelectorAll<HTMLElement>(".pane");
  for (const pane of Array.from(panes)) {
    pane.hidden = pane.id !== `pane-${section}`;
  }
});


navModeSeg.addEventListener("click", (e) => {
  const btn = (e.target as HTMLElement).closest<HTMLButtonElement>(".seg-btn");
  if (!btn || btn.getAttribute("aria-checked") === "true") return;
  setSegValue(navModeSeg, btn.dataset.value ?? "smart");
});

credModeSeg.addEventListener("click", (e) => {
  const btn = (e.target as HTMLElement).closest<HTMLButtonElement>(".seg-btn");
  if (!btn || btn.getAttribute("aria-checked") === "true") return;
  setSegValue(credModeSeg, btn.dataset.value ?? "smart");
});

initSegKeyboard(navModeSeg);
initSegKeyboard(credModeSeg);

// Toggle helpers
function setToggle(el: HTMLButtonElement, checked: boolean): void {
  el.setAttribute("aria-checked", String(checked));
}

function getToggle(el: HTMLButtonElement): boolean {
  return el.getAttribute("aria-checked") === "true";
}

function initToggle(el: HTMLButtonElement): void {
  el.addEventListener("click", () => {
    setToggle(el, !getToggle(el));
  });
}

initToggle(navDebugEl);
initToggle(autoDismissOverlaysEl);
initToggle(blockHttpEl);
initToggle(warnPasteEl);
initToggle(promptUntrustedEl);
initToggle(promptMediumEl);
initToggle(similarityEnabledEl);

// Status flash
const statusTimers = new WeakMap<HTMLElement, number>();

function flashStatus(
  el: HTMLElement,
  message: string,
  tone: "success" | "warning" | "error" = "success"
): void {
  const existing = statusTimers.get(el);
  if (existing !== undefined) window.clearTimeout(existing);
  el.textContent = message;
  el.dataset.tone = tone;
  const timer = window.setTimeout(() => {
    el.textContent = "";
    delete el.dataset.tone;
    statusTimers.delete(el);
  }, 1400);
  statusTimers.set(el, timer);
}

async function appendEventSafely(entry: Parameters<typeof appendEvent>[0]): Promise<void> {
  try {
    await appendEvent(entry);
  } catch (error) {
    console.warn("[NavSentinel] event log append failed:", error);
  }
}

// Rendering functions
function appendEmpty(container: HTMLElement, message: string): void {
  const empty = document.createElement("div");
  empty.className = "list-empty";
  empty.textContent = message;
  container.appendChild(empty);
}

function createRemovableHostRow(
  host: string,
  removeLabel: string,
  onRemove: () => Promise<void>,
): HTMLDivElement {
  const row = document.createElement("div");
  row.className = "list-host";
  const label = document.createElement("span");
  label.className = "list-host-label";
  label.textContent = host;
  const removeBtn = document.createElement("button");
  removeBtn.className = "btn btn--xs btn--danger";
  removeBtn.textContent = "Remove";
  removeBtn.setAttribute("aria-label", removeLabel);
  removeBtn.addEventListener("click", () => void onRemove());
  row.append(label, removeBtn);
  return row;
}

function createProfileRow(domain: string, details: string): HTMLDivElement {
  const row = document.createElement("div");
  row.className = "profile-row";
  const head = document.createElement("div");
  head.className = "profile-head";
  const name = document.createElement("span");
  name.className = "profile-domain";
  name.textContent = domain;
  const stats = document.createElement("span");
  stats.className = "profile-stats";
  stats.textContent = details;
  head.append(name, stats);
  row.appendChild(head);
  return row;
}

function renderAllowlist(list: Allowlist): void {
  allowlistEl.innerHTML = "";
  const sites = Object.keys(list).sort();
  clearAllowlistBtn.disabled = sites.length === 0;

  if (sites.length === 0) {
    appendEmpty(allowlistEl, "No allowlist entries yet.");
    return;
  }

  for (const site of sites) {
    const siteRow = document.createElement("div");
    siteRow.className = "list-site";

    const title = document.createElement("div");
    title.className = "list-site-title";
    title.textContent = site;

    const hostList = document.createElement("div");
    hostList.className = "list-hosts";

    for (const host of (list[site] ?? []).slice().sort()) {
      hostList.appendChild(createRemovableHostRow(host, `Remove ${host} from allowlist`, async () => {
        await removeAllowlistEntry(site, host);
        await appendEventSafely({ kind: "nav_allowlist_remove", site, destHost: host });
        await refreshAllowlist();
        flashStatus(saveStatusEl, "Allowlist updated.");
      }));
    }

    siteRow.appendChild(title);
    siteRow.appendChild(hostList);
    allowlistEl.appendChild(siteRow);
  }
}

async function refreshAllowlist(): Promise<void> {
  renderAllowlist(await getAllowlist());
}

function renderTrusted(domains: string[]): void {
  trustedListEl.innerHTML = "";
  const list = (domains ?? []).slice().sort();
  clearTrustedBtn.disabled = list.length === 0;

  if (list.length === 0) {
    appendEmpty(trustedListEl, "No trusted domains yet.");
    return;
  }

  const wrap = document.createElement("div");
  wrap.className = "list-hosts";
  for (const domain of list) {
    wrap.appendChild(createRemovableHostRow(domain, `Remove ${domain} from trusted`, async () => {
      await removeTrustedDomain(domain);
      await appendEventSafely({ kind: "cred_untrust_domain", site: domain });
      await refreshTrusted();
      flashStatus(saveStatusEl, "Trusted list updated.");
    }));
  }

  trustedListEl.appendChild(wrap);
}

async function refreshTrusted(): Promise<void> {
  renderTrusted(await getTrustedDomains());
}

function renderEventLog(log: EventLogEntry[]): void {
  eventLogEl.innerHTML = "";
  const list = (log ?? []).slice().reverse();
  logUsageEl.textContent = `${list.length}/${logLimitEl.value || "300"}`;

  if (list.length === 0) {
    appendEmpty(eventLogEl, "No events yet.");
    return;
  }

  for (const event of list) {
    const tone = classifyEventTone(event.kind);
    const row = document.createElement("div");
    row.className = "event-row-opt";

    const badge = document.createElement("span");
    badge.className = `event-badge event-badge--${tone}`;
    badge.textContent = event.kind;

    const meta = document.createElement("span");
    meta.className = "event-meta";
    const parts: string[] = [];
    if (event.pageSite && event.pageSite !== event.site) parts.push(`page=${event.pageSite}`);
    if (event.site) parts.push(event.site);
    if (event.destHost) parts.push(`→ ${event.destHost}`);
    if (typeof event.score === "number") parts.push(`score=${event.score}`);
    if (event.reasons?.length) {
      parts.push(event.reasons.slice(0, 4).join(", "));
    }
    const cleanupOutcome = event.extra?.overlayCleanupOutcome;
    if (typeof cleanupOutcome === "string") {
      parts.push(`cleanup=${cleanupOutcome}`);
    }
    const cleanupActive = event.extra?.overlayCleanupActive;
    if (typeof cleanupActive === "number" && Number.isFinite(cleanupActive)) {
      parts.push(`tracked=${cleanupActive}`);
    }
    meta.textContent = parts.join(" · ");

    const time = document.createElement("span");
    time.className = "event-time-opt";
    time.textContent = fmtTime(event.ts);

    row.appendChild(badge);
    row.appendChild(meta);
    row.appendChild(time);
    eventLogEl.appendChild(row);
  }
}

async function refreshEventLog(): Promise<void> {
  // Another tab can change the log between reads. Derive both views from the
  // same snapshot rather than reading and normalizing the whole log twice.
  const log = await getEventLog();
  renderEventLog(log);
  renderOverlayStats(log);
}

function renderStats(outcomes: PromptOutcomeEntry[]): void {
  const stats = computePromptOutcomeStats(outcomes);
  statTotalEl.textContent = String(stats.total);
  document.getElementById("choiceHistory")!.textContent = stats.historySummary;
  statAllowRateEl.textContent = stats.allowRate;
  statBlockRateEl.textContent = stats.blockRate;
  statTrustRateEl.textContent = stats.trustRate;
  statDismissRateEl.textContent = stats.dismissRate;
  statAvgScoreAllowEl.textContent = stats.avgScoreAllow;
  statAvgScoreBlockEl.textContent = stats.avgScoreBlock;

  const domainCounts = new Map<string, number>();
  for (const e of outcomes) {
    domainCounts.set(e.domain, (domainCounts.get(e.domain) ?? 0) + 1);
  }
  const top5 = [...domainCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5);

  topDomainsEl.innerHTML = "";
  if (top5.length === 0) {
    appendEmpty(topDomainsEl, "No recorded choices yet.");
    return;
  }

  for (const [domain, count] of top5) {
    topDomainsEl.appendChild(createProfileRow(domain, `${count} recorded choice${count === 1 ? "" : "s"}`));
  }
}

function renderOverlayStats(log: EventLogEntry[]): void {
  const stats = computeOverlayAutoDismissStats(log) as unknown as Record<string, unknown>;
  document.querySelectorAll("#overlayStats [data-ov]").forEach((node) => {
    const value = stats[(node as HTMLElement).dataset.ov ?? ""];
    if (typeof value === "number") node.textContent = `${value}`;
  });
}

async function refreshChoiceStats(): Promise<void> {
  renderStats(await getPromptOutcomes());
}

async function refreshStats(): Promise<void> {
  await refreshChoiceStats();
  renderOverlayStats(await getEventLog());
}

function renderDomainProfiles(profiles: DomainProfile[]): void {
  domainProfilesEl.innerHTML = "";

  if (profiles.length === 0) {
    appendEmpty(domainProfilesEl, "No domain profiles recorded yet.");
    return;
  }

  for (const p of profiles) {
    const avgNRS = p.visits > 0 ? (p.totalNRS / p.visits).toFixed(1) : "0";
    const row = createProfileRow(p.domain, `visits=${p.visits} avgNRS=${avgNRS} triggers=${p.triggerCount}`);

    const topFactors = Object.entries(p.factors)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([k, v]) => `${k}(${v})`)
      .join(", ");
    if (topFactors) {
      const factors = document.createElement("div");
      factors.className = "profile-factors";
      factors.textContent = topFactors;
      row.appendChild(factors);
    }

    domainProfilesEl.appendChild(row);
  }
}

async function refreshDomainProfiles(): Promise<void> {
  renderDomainProfiles(await getTopSuspiciousDomains(10));
}

function renderSettings(settings: SuiteSettings): void {
  autoSaveEl.checked = settings.autoSave;
  setSegValue(navModeSeg, settings.nav.defaultMode);
  setToggle(navDebugEl, settings.nav.debug);
  setToggle(autoDismissOverlaysEl, settings.nav.autoDismissOverlays);
  setSegValue(credModeSeg, settings.credential.mode);
  setToggle(blockHttpEl, settings.credential.blockHttpPasswordSubmit);
  setToggle(warnPasteEl, settings.credential.warnOnPaste);
  setToggle(promptUntrustedEl, settings.credential.promptOnUntrustedDomain);
  setToggle(promptMediumEl, settings.credential.promptOnMediumRisk);
  mediumThresholdEl.value = String(settings.credential.mediumRiskThreshold);
  setToggle(similarityEnabledEl, settings.credential.similarity.enabled);
  similarityMaxDistEl.value = String(settings.credential.similarity.maxDistance);
  logLimitEl.value = String(settings.logLimit);
}

function readSettingsDraft(): SuiteSettings {
  return {
    autoSave: autoSaveEl.checked,
    nav: {
      defaultMode: getSegValue(navModeSeg) as SuiteSettings["nav"]["defaultMode"],
      debug: getToggle(navDebugEl),
      autoDismissOverlays: getToggle(autoDismissOverlaysEl),
    },
    credential: {
      mode: getSegValue(credModeSeg) as CredMode,
      promptOnUntrustedDomain: getToggle(promptUntrustedEl),
      promptOnMediumRisk: getToggle(promptMediumEl),
      mediumRiskThreshold: parseIntSafe(mediumThresholdEl.value, 40),
      blockHttpPasswordSubmit: getToggle(blockHttpEl),
      warnOnPaste: getToggle(warnPasteEl),
      similarity: {
        enabled: getToggle(similarityEnabledEl),
        maxDistance: parseIntSafe(similarityMaxDistEl.value, 2),
      },
    },
    logLimit: parseIntSafe(logLimitEl.value, 300),
  };
}

function settingsMatchPatch(settings: unknown, patch: unknown): boolean {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) return Object.is(settings, patch);
  if (!settings || typeof settings !== "object" || Array.isArray(settings)) return false;
  return Object.entries(patch).every(([key, value]) =>
    settingsMatchPatch((settings as Record<string, unknown>)[key], value),
  );
}

function rebaseIncomingSettings(incoming: SuiteSettings, baselineOverride?: SuiteSettings | null): void {
  const baseline = baselineOverride ?? submittedSettings ?? renderedSettings;
  const draft = readSettingsDraft();
  if (baseline) {
    conflicts = [...new Set([...conflicts, ...findSettingsConflicts(baseline, draft, incoming)])];
  }
  // Preserve invalid/incomplete numeric text too; parsing it into a fallback
  // during an unrelated storage event would silently erase the user's input.
  const invalid = captureInvalidNumbers();
  const rebasedDraft = baseline
    ? rebaseOptionsSettingsDraft(baseline, draft, incoming)
    : incoming;
  renderedSettings = incoming;
  renderSettings(rebasedDraft);
  if (baseline) restoreInvalidNumbers(invalid);
  updateDraftState();
}

async function init(replaceDraft = false): Promise<void> {
  if (replaceDraft) {
    settingsGeneration++;
    submittedSettings = submittedBaseline = submittedPatch = renderedSettings = null;
    conflicts = [];
  }
  const s = await getSuiteSettings();
  // A storage change may have supplied fresher settings while this read was pending.
  if (!renderedSettings) renderSettings(renderedSettings = s);
  updateDraftState();
  await refreshAllowlist();
  await refreshTrusted();
  await refreshEventLog();
  await refreshChoiceStats();
  await refreshDomainProfiles();
}

async function saveSettingsInner(): Promise<void> {
  if (saveBusy || conflicts.length || !validNumbers()) return;
  let saved = false;
  saveBusy = true;
  updateDraftState();
  // Keep one transaction in flight. Edits made while saving remain a draft,
  // and a successful autosave schedules the next dirty patch in finally.
  try {
    // Reconcile pending external changes before deriving the narrow patch.
    rebaseIncomingSettings(await getSuiteSettings());
    if (conflicts.length) return;
    const baseline = renderedSettings!;
    const draft = readSettingsDraft();
    const patch = deriveOptionsSettingsPatch(baseline, draft);
    if (!Object.keys(patch).length) {
      flashStatus(saveStatusEl, "No changes.");
      return;
    }

    const generation = settingsGeneration;
    // Storage notifications use the original displayed baseline to detect a
    // competing same-field writer. Response rebases use the submitted draft so
    // they preserve edits made while this request was in flight.
    submittedSettings = draft;
    submittedBaseline = baseline;
    submittedPatch = patch;
    try {
      const persisted = await updateSuiteSettings(patch, baseline);
      if (generation === settingsGeneration) rebaseIncomingSettings(persisted);
      saved = generation === settingsGeneration;
    } catch (error) {
      if (error instanceof SuiteSettingsConflictError) {
        if (generation === settingsGeneration) rebaseIncomingSettings(error.settings, submittedBaseline);
        flashStatus(saveStatusEl, "Settings changed in another window.", "warning");
        return;
      }
      throw error;
    } finally {
      submittedSettings = null;
      submittedBaseline = null;
      submittedPatch = null;
    }
    await appendEventSafely({ kind: "suite_config_update", extra: { patch } });
    flashStatus(saveStatusEl, "Saved.");
  } catch (e) {
    console.warn("[NavSentinel] settings save failed:", e);
    flashStatus(saveStatusEl, "Save failed.", "error");
  } finally {
    saveBusy = false;
    updateDraftState();
    if (saved && renderedSettings?.autoSave && Object.keys(deriveOptionsSettingsPatch(renderedSettings, readSettingsDraft())).length) draftChanged();
  }
}

function saveSettings(): Promise<void> {
  if (saveInFlight) return saveInFlight;
  const pending = writes.write(saveSettingsInner);
  saveInFlight = pending;
  void pending.finally(() => {
    if (saveInFlight === pending) saveInFlight = null;
  });
  return pending;
}

saveBtn.addEventListener("click", () => { void saveSettings(); });
for (const el of [navModeSeg, credModeSeg, navDebugEl, autoDismissOverlaysEl, blockHttpEl, warnPasteEl, promptUntrustedEl, promptMediumEl, similarityEnabledEl]) {
  el.addEventListener("click", draftChanged);
}
for (const el of numericControls) el.addEventListener("input", draftChanged);

autoSaveEl.addEventListener("change", () => {
  if (writes.importPending) return;
  window.clearTimeout(autoSaveTimer);
  autoSaveEl.disabled = true;
  const enabled = autoSaveEl.checked;
  void writes.write(async () => {
    try {
      const incoming = await updateSuiteSettings({ autoSave: enabled });
      rebaseIncomingSettings(incoming);
      autoSaveEl.checked = incoming.autoSave;
      draftChanged();
    } catch {
      autoSaveEl.checked = renderedSettings?.autoSave ?? true;
      flashStatus(saveStatusEl, "Could not save auto-save preference.", "error");
    } finally {
      autoSaveEl.disabled = false;
      updateDraftState();
    }
  });
});

discardBtn.addEventListener("click", () => {
  window.clearTimeout(autoSaveTimer);
  conflicts = [];
  if (renderedSettings) renderSettings(renderedSettings);
  updateDraftState();
});
document.getElementById("keepDraft")!.addEventListener("click", () => {
  conflicts = [];
  draftChanged();
});
document.getElementById("useExternal")!.addEventListener("click", () => {
  const invalid = captureInvalidNumbers();
  if (renderedSettings) renderSettings(acceptExternalSettings(readSettingsDraft(), renderedSettings, conflicts));
  restoreInvalidNumbers(invalid);
  conflicts = [];
  draftChanged();
});

clearAllowlistBtn.addEventListener("click", async () => {
  await clearAllowlist();
  await appendEventSafely({ kind: "nav_allowlist_remove", extra: { cleared: true } });
  await refreshAllowlist();
  flashStatus(saveStatusEl, "Allowlist cleared.");
});

addTrustedBtn.addEventListener("click", async () => {
  const result = await addTrustedDomainWithResult(trustedInputEl.value);
  if (!result) {
    flashStatus(saveStatusEl, "Enter a valid domain.", "warning");
    return;
  }
  const { normalized } = result;
  trustedInputEl.value = "";
  await appendEventSafely({ kind: "cred_trust_domain", site: normalized });
  await refreshTrusted();
  flashStatus(saveStatusEl, "Trusted domain added.");
});

clearTrustedBtn.addEventListener("click", async () => {
  await clearTrustedDomains();
  await appendEventSafely({ kind: "cred_untrust_domain", extra: { cleared: true } });
  await refreshTrusted();
  flashStatus(saveStatusEl, "Trusted list cleared.");
});

refreshLogBtn.addEventListener("click", async () => {
  await refreshEventLog();
  flashStatus(statusEl, "Refreshed.");
});

clearLogBtn.addEventListener("click", async () => {
  await clearEventLog();
  await refreshEventLog();
  flashStatus(statusEl, "Cleared.");
});

exportBtn.addEventListener("click", async () => {
  const payload = await exportAll();
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `heedline-suite-export-${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  flashStatus(statusEl, "Exported.");
});

/** Read persistence even when a failed import emitted no storage notification. */
async function refreshImportedSettings(replaceDraft = false): Promise<void> {
  const revision = importIncomingRevision;
  const loaded = await getSuiteSettings();
  const incoming = revision !== importIncomingRevision && importIncoming ? importIncoming : loaded;
  if (replaceDraft) {
    settingsGeneration++;
    submittedSettings = submittedBaseline = submittedPatch = null;
    conflicts = [];
    renderSettings(renderedSettings = incoming);
  } else {
    // The draft and invalid numeric text stayed untouched while the import ran.
    // Rebase them over actual persistence and retain same-leaf conflicts.
    rebaseIncomingSettings(incoming);
  }
  importIncoming = null;
  updateDraftState();
  await refreshAllowlist();
  await refreshTrusted();
  await refreshEventLog();
  await refreshChoiceStats();
  await refreshDomainProfiles();
}

/**
 * Upper bound on the import payload read before JSON.parse (~16MB).
 * Must admit any backup the extension itself could have produced: a suite
 * export carries up to 5,000 event-log entries at ~17KB worst-case each
 * (5 x 2048-char string fields + 4KiB extra + 32 x 80-char reasons), and is
 * ultimately bounded by what chrome.storage.local can persist (QUOTA_BYTES,
 * 10MiB default) plus JSON framing -- so a 5MB cap rejects valid large
 * histories and breaks export/import round-tripping. 16MiB clears that
 * ceiling with headroom while still rejecting hostile hundred-MB files
 * before they can stall the page in the parser. (#974 R1)
 */
const MAX_IMPORT_FILE_BYTES = 16 * 1024 * 1024;

importFileEl.addEventListener("change", async () => {
  const f = importFileEl.files?.[0];
  if (!f || writes.importPending) return;
  window.clearTimeout(autoSaveTimer);
  const previousInert = shell.inert;
  const previousBusy = shell.getAttribute("aria-busy");
  shell.inert = true;
  shell.setAttribute("aria-busy", "true");
  importProgress.textContent = "Importing — settings controls are temporarily unavailable.";
  importProgress.hidden = false;
  try {
    await writes.import(async () => {
      // Both Save and auto-save preference writes admitted earlier have drained.
      settingsGeneration++;
      importApplying = true;
      importIncoming = null;
      await runImportFlow({
        importPayload: async () => {
          // Guard JSON.parse against oversized files: reject past the cap before
          // parsing so a huge file cannot stall the page in the parser. The File
          // size check avoids the read entirely; the text-length check covers
          // blobs that misreport size. Either rejection is classified as a
          // size-limit failure via runImportFlow, leaving the draft untouched.
          if (typeof f.size === "number" && f.size > MAX_IMPORT_FILE_BYTES) {
            throw new ImportSizeLimitError();
          }
          const text = await f.text();
          if (text.length > MAX_IMPORT_FILE_BYTES) {
            throw new ImportSizeLimitError();
          }
          return importAll(JSON.parse(text));
        },
        refresh: refreshImportedSettings,
        flash: (msg, tone) => flashStatus(statusEl, msg, tone),
        isDeliveryFailure: (e) => e instanceof PromptOutcomeDeliveryError,
      });
    });
  } finally {
    importApplying = false;
    if (importIncoming) rebaseIncomingSettings(importIncoming);
    importIncoming = null;
    shell.inert = previousInert;
    if (previousBusy === null) shell.removeAttribute("aria-busy");
    else shell.setAttribute("aria-busy", previousBusy);
    importProgress.hidden = true;
    importFileEl.value = "";
    // A rejected import must not strand the cancelled dirty autosave. This also
    // keeps conflicts, manual-save mode and incomplete numbers unscheduled.
    draftChanged();
  }
});

refreshStatsBtn.addEventListener("click", async () => {
  await refreshStats();
  flashStatus(statusEl, "Stats refreshed.");
});

clearStatsBtn.addEventListener("click", () =>
  // Thin adapter: orchestration (scoped failure handling so a half-clear is never
  // reported, adaptive scores cleared only on success) lives in runClearStats.
  runClearStats({
    clearOutcomes: clearPromptOutcomes,
    clearAdaptive: clearAdaptiveScores,
    refresh: refreshStats,
    flash: (msg, tone) => flashStatus(statusEl, msg, tone),
  }),
);

refreshProfilesBtn.addEventListener("click", async () => {
  await refreshDomainProfiles();
  flashStatus(statusEl, "Profiles refreshed.");
});

clearProfilesBtn.addEventListener("click", async () => {
  await clearDomainProfiles();
  await refreshDomainProfiles();
  flashStatus(statusEl, "Domain profiles cleared.");
});

// RI-06 (#474): the unified clear-all goes through the single service-worker-owned
// entry point rather than firing each per-lane clear from this page, so ordering,
// the restart marker, and partial-failure reporting stay in one place.
clearBehaviouralBtn.addEventListener(
  "click",
  withReentrancyGuard(
    () => clearBehaviouralBtn.disabled,
    (busy) => { clearBehaviouralBtn.disabled = busy; },
    () =>
      runClearBehaviouralData({
        confirm: () =>
          window.confirm(
            "Clear all behavioural data?\n\nThis erases the event log, prompt outcomes, " +
            "adaptive scores, domain risk profiles, site-category counts, and " +
            "paused \"Always allow\" suggestions.\n\nYour settings, allowlist, and " +
            "trusted domains are kept."
          ),
        reset: clearBehaviouralData,
        refresh: init,
        flash: (msg, tone) => flashStatus(statusEl, msg, tone),
      }),
  ),
);

// Changes from the popup and other extension contexts arrive through the same
// canonical storage channel. Clean controls update immediately; dirty fields
// remain visible for the user to save intentionally. (#558)
onSuiteSettingsChange((incoming) => {
  if (importApplying) {
    importIncoming = incoming;
    importIncomingRevision++;
    return;
  }
  rebaseIncomingSettings(
    incoming,
    submittedPatch && settingsMatchPatch(incoming, submittedPatch) ? submittedSettings : submittedBaseline,
  );
});

void init();
