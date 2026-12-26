import { createHash } from "node:crypto";

export const CONTENT_LOADER_HASH_LENGTH = 12;
export const UI_GUARD_REVISION_PLACEHOLDER = "__NAVSENTINEL_UI_GUARD_REVISION__";

const UI_GUARD_ATTRIBUTE = "data-navsentinel-ui-guard";

function uiGuardMarker(revision) {
  return `setAttribute('${UI_GUARD_ATTRIBUTE}','${revision}')`;
}

export function contentLoaderDigest(content) {
  return createHash("sha256")
    .update(content)
    .digest("hex")
    .slice(0, CONTENT_LOADER_HASH_LENGTH);
}

export function contentAddressedLoaderPath(loaderPath, content) {
  const normalized = loaderPath.replace(/\\/g, "/");
  const match = normalized.match(/^(.*-loader)-[^/]+(\.js)$/);
  if (!match) {
    throw new Error(`Content-script loader path is not hash-addressable: ${loaderPath}`);
  }
  return `${match[1]}-${contentLoaderDigest(content)}${match[2]}`;
}

export function assertContentAddressedLoader(loaderPath, content) {
  const expected = contentAddressedLoaderPath(loaderPath, content);
  if (loaderPath.replace(/\\/g, "/") !== expected) {
    throw new Error(
      `Final content-script loader bytes do not match their manifest URL: ` +
      `found ${loaderPath}, expected ${expected}`,
    );
  }
  return contentLoaderDigest(content);
}

/** Isolated-world global the focus fence publishes its record under (#1242). */
export const UI_FENCE_STATE = "__navsentinelUiFence";

// #1242: window blur/focus/visibility, recorded at document_start before any
// page script can register a capture listener that stops those events. The
// record lives in an isolated-world global: the page's JS realm cannot read or
// write it, and capture_isolated (near its cap) does not grow by another entry
// export, which the minified shared chunk would otherwise need.
// ui_action_visibility reads it; its own window state is a fallback for frames
// without this loader.
// #1244: Picture-in-Picture is asked, not pushed. The service worker asks every
// frame of the tab, and this frame answers from ground truth at query time.
// Page script cannot remove a chrome.runtime listener (document.open() erases
// only DOM listeners), and Chrome reports a detached video as
// pictureInPictureElement and a shadow-root one as its host.
// webNavigation.getAllFrames omits some frames that never navigated (a blob:
// frame, #1249 review), so the answer also covers every descendant frame this
// one can read; a cross-origin one throws here, but it navigated and answers itself.
// A sandboxed (opaque-origin) blob: frame is neither listed nor readable, so the
// worker also broadcasts {any:true} to every frame: only a frame that sees PiP
// replies, and a silent frame leaves the broadcast unanswered.
// #455: S.w is set when consent is withdrawn (storage_impl.ts). The answer is then 0:
// not "open" for the worker, and "nothing runs here" for the popup.
export const UI_FOCUS_FENCE =
  `const S={h:top===window||document.hasFocus(),u:-1/0,a:false};try{Object.defineProperty(globalThis,'${UI_FENCE_STATE}',{value:S})}catch(_){}` +
  "const fc=e=>{const t=e.type;if(t==='visibilitychange'){if(document.hidden)S.u=performance.now();return}if(e.target instanceof Node)return;S.h=true;if(t==='blur')S.a=!document.hasFocus();if(S.a)S.u=performance.now();if(t==='focus')S.a=false};for(const t of ['blur','focus','visibilitychange'])addEventListener(t,fc,true);" +
  "const pf=w=>{try{if(w.document.pictureInPictureElement||w.documentPictureInPicture?.window)return true}catch(_){}try{for(let i=0;i<w.length;i++)if(pf(w[i]))return true}catch(_){}return false};" +
  "chrome.runtime.onMessage.addListener((m,_,r)=>{if(m?.type==='ns-pip'){const o=pf(self);if(S.w)m.any||r(0);else if(o||!m.any)r(o)}});";

/**
 * Takes the MAIN guard's private port (#186), first one only, and passes on at once that this
 * page, or a frame of its own, submits a form while the module still loads (#1134, main_guard.ts
 * reportEarlySubmit). Cancelling the event tells the guard of a frame so. The page never holds this port,
 * so it cannot send or stop that event.
 * A frame of the page's own is one it made (about:, also once the page has written into it,
 * which gives it the page's address), or one that still shows the first page the
 * page above put in it, up to the tab's own page: such a frame can move the tab like the page
 * can. Every other frame is left alone, because that is where sign-ins and payments take their
 * steps: a bank's page, the shop's own page after the bank, or the answer to a form in the
 * frame. Those may post long after the person's last act, as after an approval on a phone. The
 * element of a frame can't be read from another site, and the marks are in this world only.
 */
export const EARLY_FRAME_SUBMIT =
  "if(location.protocol==='about:')self.nsMade=document;else if(frameElement){self.nsLater=frameElement.nsSeen;frameElement.nsSeen=1}" +
  "addEventListener('ns-main-port',e=>{if(!globalThis.nsMainPort)(globalThis.nsMainPort=e.ports[0])?.addEventListener('submit',v=>{try{" +
  "for(let w=self;w!==top;w=w.parent)if(w.nsMade!==w.document&&(w.nsLater||w.frameElement.src!==w.location.href))return;" +
  "chrome.runtime.sendMessage({type:'ns-submit'});if(top!==self)v.preventDefault()}catch(_){}})},true);";

/**
 * The synchronous document_start loader for capture_isolated. CRXJS loads the
 * bundled isolated entry through an async import, and the page can register
 * capture listeners during that gap. This loader runs in the extension's
 * isolated world, whose DOM prototypes are unreachable from page script, so it
 * needs no captured accessors. It fences trusted pointer, mouse, touch, click,
 * and keyboard input whose composed path includes the extension-owned toast
 * host before any page listener can observe it, then hands a press, click or
 * keyboard activation to the module in the same world (the press pins the
 * click to the pressed control, #1203). The module accepts the host only by
 * identity and resolves the control from its own WeakMap, so a page-forged host
 * or attribute never activates a real control.
 * It also receives the MAIN guard's private port (#186): this world is listed
 * first in the manifest, and the guard dispatches the event in the same
 * document_start pass, before page script can exist (main_guard.ts openBridge
 * names the one exception). Only the first one counts.
 * document.open() erases every listener this loader added (#1244 item 2); a
 * MutationObserver on the document survives it and re-adds them, as
 * persistent_listener.ts does. Re-adding an existing listener is a no-op. A page
 * listener written in the same task as the rewrite still precedes them (#1113).
 */
export function uiGuardLoaderTemplate(chunkPath) {
  return `(function(){'use strict';${EARLY_FRAME_SUBMIT}document.documentElement?.setAttribute('data-navsentinel-ui-guard','${UI_GUARD_REVISION_PLACEHOLDER}');let sink=null;const guard=e=>{if(!e.isTrusted)return;const path=e.composedPath();let host=null;for(let i=0;i<path.length;i++){const n=path[i];if(n instanceof Element&&n.id==='__navsentinel_toast_host'){host=n;break}}if(!host)return;const type=e.type,key=(type==='keydown'||type==='keyup')&&(e.key==='Enter'||e.key===' ');if(type==='click'||type==='auxclick'||type==='contextmenu'||key)e.preventDefault();e.stopImmediatePropagation();if(sink&&(type==='click'||type==='pointerdown'||type==='keyup'&&key))sink(host,path,e)};const arm=()=>{for(const type of ['pointerdown','pointerup','pointercancel','mousedown','mouseup','touchstart','touchend','touchcancel','click','dblclick','auxclick','contextmenu','keydown','keyup'])window.addEventListener(type,guard,{capture:true,passive:false})};arm();${UI_FOCUS_FENCE}new MutationObserver(()=>{arm();for(const t of ['blur','focus','visibilitychange'])addEventListener(t,fc,true)}).observe(document,{childList:true});const injectTime=performance.now();(async()=>{const m=await import(chrome.runtime.getURL(${JSON.stringify(chunkPath)}));sink=m.activateUiControl??null;m.onExecute?.({perf:{injectTime,loadTime:performance.now()-injectTime}})})().catch(console.error)})();\n`;
}

/**
 * Holds a password form sent while the credential guard's module is still loading, and
 * sends it again once the guard listens, so it is checked like any other. A slow PC could
 * send it first, unchecked. requestSubmit fires a new trusted submit event, which the page
 * also sees only then. If the module fails to load, the form still goes out.
 * A button the page removed meanwhile cannot be named again. If it carried its own
 * destination or method the form stays: it would go to another address, or put the
 * password in the URL.
 * A submit from a click on the form's own button is reported as the person's, as capture_isolated would have done
 * (#898): the resent event no longer follows their click closely.
 */
export const CREDENTIAL_SUBMIT_HOLD =
  "let clicked=[],clickAt=0;addEventListener('click',e=>{if(e.isTrusted){clicked=e.composedPath();clickAt=performance.now()}},true);" +
  "const held=new Map(),fields=Object.getOwnPropertyDescriptor(HTMLFormElement.prototype,'elements').get,send=HTMLFormElement.prototype.requestSubmit;" +
  "const hold=e=>{const f=e.target;if(!e.isTrusted||!(f instanceof HTMLFormElement)||!held.has(f)&&!Array.from(fields.call(f)).some(i=>i instanceof HTMLInputElement&&i.type==='password'))return;e.preventDefault();e.stopImmediatePropagation();held.set(f,[e.submitter,clicked.includes(e.submitter)&&performance.now()-clickAt<1000])};" +
  "addEventListener('submit',hold,true);" +
  "const release=()=>{removeEventListener('submit',hold,true);for(const[f,[s,own]]of held){const live=f.isConnected;try{send.call(f,s)}catch(_){if(s?.matches('[formaction],[formmethod]'))continue;send.call(f)}if(own&&live)try{chrome.runtime.sendMessage({type:'ns-submit',own:true})}catch(_){}}};";

/** The document_start loader for credential_guard. */
export function credentialLoaderTemplate(chunkPath) {
  return `(function(){'use strict';${CREDENTIAL_SUBMIT_HOLD}const injectTime=performance.now();(async()=>{const m=await import(chrome.runtime.getURL(${JSON.stringify(chunkPath)}));m.onExecute?.({perf:{injectTime,loadTime:performance.now()-injectTime}})})().catch(console.error).finally(release)})();\n`;
}

export function assertCredentialSubmitHold(loader) {
  const text = String(loader);
  const at = text.indexOf(CREDENTIAL_SUBMIT_HOLD);
  if (at < 0 || at > text.indexOf(ASYNC_IMPORT) || !text.includes(".finally(release)")) {
    throw new Error("Credential-guard loader must hold early password forms before its async module import");
  }
}

/** The focus fence must appear exactly once and run before the async module import. */
export function assertUiFocusFence(loader) {
  const text = String(loader);
  const first = text.indexOf(UI_FOCUS_FENCE);
  if (first < 0) throw new Error("UI-guard loader is missing the focus/PiP fence");
  if (text.indexOf(UI_FOCUS_FENCE, first + UI_FOCUS_FENCE.length) >= 0) {
    throw new Error("UI-guard loader has more than one focus/PiP fence");
  }
  const asyncImport = text.indexOf(ASYNC_IMPORT);
  if (asyncImport < 0 || first > asyncImport) {
    throw new Error("UI-guard focus/PiP fence must run before the async module import");
  }
}

export function finalizeUiGuardLoader(loaderTemplate) {
  const placeholderMarker = uiGuardMarker(UI_GUARD_REVISION_PLACEHOLDER);
  if (loaderTemplate.split(placeholderMarker).length !== 2) {
    throw new Error("UI-guard loader must contain exactly one UI guard placeholder");
  }
  const revision = contentLoaderDigest(loaderTemplate);
  return {
    content: loaderTemplate.replace(placeholderMarker, uiGuardMarker(revision)),
    revision,
  };
}

export function assertUiGuardRevision(content) {
  const markerPattern = new RegExp(
    `setAttribute\\('${UI_GUARD_ATTRIBUTE}','([0-9a-f]{${CONTENT_LOADER_HASH_LENGTH}})'\\)`,
    "g",
  );
  const matches = [...String(content).matchAll(markerPattern)];
  if (matches.length !== 1 || !matches[0]?.[1]) {
    throw new Error("UI-guard loader must contain exactly one valid UI guard revision");
  }
  const revision = matches[0][1];
  const loaderTemplate = String(content).replace(
    uiGuardMarker(revision),
    uiGuardMarker(UI_GUARD_REVISION_PLACEHOLDER),
  );
  const expected = contentLoaderDigest(loaderTemplate);
  if (revision !== expected) {
    throw new Error(
      `UI-guard loader revision is stale: found ${revision}, expected ${expected}`,
    );
  }
  return revision;
}

// #877/#942: the MAIN-world guard loader captures Date.now before its async
// module import, so an early inline page script cannot replace the guard's
// clock. defineProperty leaves it read-only. The capture is guarded: a second evaluation of the loader in the same
// realm (the property already exists) must not throw and kill the loader before
// the guard import.
export const EARLY_MAIN_CLOCK =
  "try{const earlyNow=Date.now.bind(Date);Object.defineProperty(globalThis,'__navsentinelMainDateNow',{value:earlyNow})}catch(_){}";

// #900: the platform `Node.prototype.baseURI` getter, captured the same way.
// The guard resolves relative form actions and window.open URLs against the
// base URL; a getter an early page script replaced could report one base while
// the browser submits against another. Bind the invoker before page tampering.
export const EARLY_MAIN_BASE_URI =
  "try{const baseGetter=Object.getOwnPropertyDescriptor(Node.prototype,'baseURI').get;if(typeof baseGetter==='function'){const read=Function.prototype.call.bind(baseGetter);Object.defineProperty(globalThis,'__navsentinelMainBaseURI',{value:read})}}catch(_){}";

// #1055: the platform HTMLFormElement target getter, captured before the async
// guard import. The subframe self-exemption must not trust a getter an early
// page script replaced. Bind the invoker before page tampering.
export const EARLY_MAIN_FORM_TARGET =
  "try{const targetGetter=Object.getOwnPropertyDescriptor(HTMLFormElement.prototype,'target').get;if(typeof targetGetter==='function'){const read=Function.prototype.call.bind(targetGetter);Object.defineProperty(globalThis,'__navsentinelMainFormTarget',{value:read})}}catch(_){}";

// #1061: Element.prototype.getAttribute, captured before the async guard import.
// Action and method decisions must not trust a method an early page script replaced.
export const EARLY_MAIN_GET_ATTRIBUTE =
  "try{const getAttribute=Element.prototype.getAttribute;if(typeof getAttribute==='function')Object.defineProperty(globalThis,'__navsentinelMainGetAttribute',{value:Function.prototype.call.bind(getAttribute)})}catch(_){}";

// #1063: popup-intent ancestry must use the document-start method and invoker,
// including when the page replaces Function.prototype.call during the import.
export const EARLY_MAIN_CLOSEST =
  "try{const closest=Element.prototype.closest;if(typeof closest==='function')Object.defineProperty(globalThis,'__navsentinelMainClosest',{value:Function.prototype.call.bind(closest)})}catch(_){}";

// Capture invokers before the async import, including the bridge's listener
// setter: calling a page replacement with the genuine port leaks its authority.
// Freeze the record, not browser prototypes. Public invokers confer no port.
export const EARLY_MAIN_NATIVES = `try{const bind=fn=>Function.prototype.call.bind(fn),get=(p,k)=>bind(Object.getOwnPropertyDescriptor(p,k).get),define=Reflect.defineProperty,push=(a,v)=>{define(a,a.length,{value:v,writable:true,enumerable:true,configurable:true});return a.length},port=MessagePort.prototype,U=URL,M=Map,W=WeakSet,keys=bind(M.prototype.keys),next=bind(Object.getPrototypeOf(new M().keys()).next),exec=bind(RegExp.prototype.exec),indexOf=bind(String.prototype.indexOf),slice=bind(String.prototype.slice),href=get(U.prototype,'href'),origin=get(U.prototype,'origin'),pathname=get(U.prototype,'pathname'),protocol=get(U.prototype,'protocol');Object.defineProperty(globalThis,'__navsentinelMainNatives',{value:Object.freeze({apply:Reflect.apply,lower:bind(String.prototype.toLowerCase),trim:bind(String.prototype.trim),includes:bind(String.prototype.includes),starts:bind(String.prototype.startsWith),split:(s,sep)=>{if(sep==='')return[s];const a=[];let i=0,j;while((j=indexOf(s,sep,i))>=0){push(a,slice(s,i,j));i=j+sep.length}push(a,slice(s,i));return a},define,push,setHas:bind(Set.prototype.has),test:(r,s)=>exec(r,s)!==null,map:()=>new M(),mapGet:bind(M.prototype.get),mapSet:bind(M.prototype.set),mapDelete:bind(M.prototype.delete),mapEach:bind(M.prototype.forEach),mapSize:get(M.prototype,'size'),oldest:m=>next(keys(m)),weak:()=>new W(),weakHas:bind(W.prototype.has),weakAdd:bind(W.prototype.add),weakDelete:bind(W.prototype.delete),finite:Number.isFinite,min:Math.min,max:Math.max,parseFloat:Number.parseFloat,decode:decodeURIComponent,url:(s,b)=>{const u=b===undefined?new U(s):new U(s,b);return{href:href(u),origin:origin(u),pathname:pathname(u),protocol:protocol(u)}},post:bind(port.postMessage),start:bind(port.start),listen:bind(Object.getOwnPropertyDescriptor(port,'onmessage').set),data:get(MessageEvent.prototype,'data'),on:bind(EventTarget.prototype.addEventListener)})})}catch(_){} `;

/** Every early native capture, in order: installed and asserted as one block. */
export const EARLY_MAIN_PRELUDE = `${EARLY_MAIN_CLOCK}${EARLY_MAIN_BASE_URI}${EARLY_MAIN_FORM_TARGET}${EARLY_MAIN_GET_ATTRIBUTE}${EARLY_MAIN_CLOSEST}${EARLY_MAIN_NATIVES}`;

const STRICT_MARKER = "'use strict';";
const ASYNC_IMPORT = "await import(";
const DYNAMIC_IMPORT = /\bimport\s*\(/;

/** Present once in the final guard script: the same-realm re-evaluation stop. */
export const MAIN_GUARD_ONCE =
  "const once=Symbol.for('main');if(window[once])return;Object.defineProperty(window,once,{value:1});";

/**
 * Wrap the bundled guard into one classic document_start script (#1219).
 *
 * The guard used to be fetched by an async import(), so inline page script ran
 * first and could keep the browser's own window.open, which no later patch can
 * see. A classic content script runs before any page script in the document.
 *
 * `globalThis` is shadowed by a private object: the prelude's captures and the
 * guard's reads of them meet there, and the page gets no new window globals.
 * Same-origin navigation away from an initial about:blank reuses the Window, so
 * a second evaluation in one realm must be a no-op (the module map used to do
 * this). The neutral sourceURL keeps chrome-extension:// and the extension id
 * out of stack traces that page script can read.
 */
export function composeMainGuardScript(bundle) {
  const body = String(bundle).trim();
  if (!body || /\bimport\s*\(|^\s*(?:import|export)\b|;(?:import|export)\b/.test(body)) {
    throw new Error("MAIN-world guard bundle must be one self-contained script");
  }
  const script =
    `(function(globalThis){${STRICT_MARKER}\n${EARLY_MAIN_PRELUDE}\n${MAIN_GUARD_ONCE}\n${body}\n})(Object.create(null));\n` +
    "//# sourceURL=<anonymous>\n";
  assertEarlyMainPrelude(script);
  return script;
}

/**
 * The whole prelude must appear exactly once, directly after 'use strict', in a
 * script with no async import; each capture must appear exactly once too, so
 * a stray second copy elsewhere in the loader is rejected (#900, #942).
 */
export function assertEarlyMainPrelude(loader) {
  assertEarlyMainClock(loader);
  const nativesFirst = loader.indexOf(EARLY_MAIN_NATIVES);
  if (nativesFirst < 0 || loader.indexOf(EARLY_MAIN_NATIVES, nativesFirst + EARLY_MAIN_NATIVES.length) >= 0) {
    throw new Error("MAIN-world guard loader needs exactly one early natives capture");
  }
  const baseFirst = loader.indexOf(EARLY_MAIN_BASE_URI);
  if (baseFirst < 0) throw new Error("MAIN-world guard loader is missing early baseURI capture");
  if (loader.indexOf(EARLY_MAIN_BASE_URI, baseFirst + EARLY_MAIN_BASE_URI.length) >= 0) {
    throw new Error("MAIN-world guard loader has more than one early baseURI capture");
  }
  const targetFirst = loader.indexOf(EARLY_MAIN_FORM_TARGET);
  if (targetFirst < 0) throw new Error("MAIN-world guard loader is missing early form target capture");
  if (loader.indexOf(EARLY_MAIN_FORM_TARGET, targetFirst + EARLY_MAIN_FORM_TARGET.length) >= 0) {
    throw new Error("MAIN-world guard loader has more than one early form target capture");
  }
  if (targetFirst < baseFirst) {
    throw new Error("MAIN-world early form target capture must follow the baseURI capture");
  }
  const attrFirst = loader.indexOf(EARLY_MAIN_GET_ATTRIBUTE);
  if (attrFirst < 0) throw new Error("MAIN-world guard loader is missing early getAttribute capture");
  if (loader.indexOf(EARLY_MAIN_GET_ATTRIBUTE, attrFirst + EARLY_MAIN_GET_ATTRIBUTE.length) >= 0) {
    throw new Error("MAIN-world guard loader has more than one early getAttribute capture");
  }
  if (attrFirst < targetFirst) {
    throw new Error("MAIN-world early getAttribute capture must follow the form target capture");
  }
  const closestFirst = loader.indexOf(EARLY_MAIN_CLOSEST);
  if (closestFirst < 0) throw new Error("MAIN-world guard loader is missing early closest capture");
  if (loader.indexOf(EARLY_MAIN_CLOSEST, closestFirst + EARLY_MAIN_CLOSEST.length) >= 0) {
    throw new Error("MAIN-world guard loader has more than one early closest capture");
  }
  if (closestFirst < attrFirst) {
    throw new Error("MAIN-world early closest capture must follow the getAttribute capture");
  }
  const strict = loader.indexOf(STRICT_MARKER);
  const prelude = loader.indexOf(EARLY_MAIN_PRELUDE);
  if (prelude < 0 || loader.slice(strict + STRICT_MARKER.length, prelude).trim() !== "") {
    throw new Error("MAIN-world early native prelude must directly follow 'use strict', in order");
  }
  const once = loader.indexOf(MAIN_GUARD_ONCE);
  if (once < prelude) throw new Error("MAIN-world guard script must stop a second evaluation after the prelude");
}

/**
 * The capture must appear exactly once, directly after 'use strict', and the
 * script must import nothing: an async gap lets page script run first (#942, #1219).
 */
export function assertEarlyMainClock(loader) {
  const first = loader.indexOf(EARLY_MAIN_CLOCK);
  if (first < 0) throw new Error("MAIN-world guard loader is missing early clock capture");
  if (loader.indexOf(EARLY_MAIN_CLOCK, first + EARLY_MAIN_CLOCK.length) >= 0) {
    throw new Error("MAIN-world guard loader has more than one early clock capture");
  }
  const strict = loader.indexOf(STRICT_MARKER);
  if (strict < 0 || loader.slice(strict + STRICT_MARKER.length, first).trim() !== "") {
    throw new Error("MAIN-world early clock capture must directly follow 'use strict'");
  }
  // #1219: any import() reopens the gap in which page script runs unguarded.
  if (DYNAMIC_IMPORT.test(loader)) {
    throw new Error("MAIN-world guard script must not load anything asynchronously");
  }
}
