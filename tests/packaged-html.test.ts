// @vitest-environment happy-dom

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
// @ts-expect-error Build helpers are plain ESM and intentionally ship without runtime TypeScript.
import { compactKnownOptionsHtml, dropNeedlessQuotes } from "../scripts/packaged-html.mjs";

const OPTIONS_PATH = "options/options.html";
const SAFE_STYLES = new Map([
  ["/assets/tokens-test.css", ":root{color-scheme:dark}.label{white-space:normal}"],
  ["/assets/options-test.css", ".row{display:flex}.value{white-space:nowrap}"],
]);

function optionsDocument(body: string, script = '<script type="module" crossorigin src="/assets/options.html-test.js"></script>'): string {
  return `<!doctype html>
<html lang="en">
  <head>
    <link rel="stylesheet" href="/assets/tokens-test.css">
    <link rel="stylesheet" href="/assets/options-test.css">
  </head>
  <body>
    ${body}
    ${script}
  </body>
</html>
`;
}

function semanticSnapshot(html: string): unknown {
  const parsed = new DOMParser().parseFromString(html, "text/html");
  return Array.from(parsed.querySelectorAll("*")).map((element) => ({
    tag: element.tagName,
    attributes: Array.from(element.attributes)
      .map(({ name, value }): [string, string] => [name, value])
      .sort(([left], [right]) => left.localeCompare(right)),
    text: (element.textContent ?? "").replace(/\s+/g, " ").trim(),
  }));
}

describe("known Options artifact HTML compaction", () => {
  it("preserves the real page's structure, attributes, and text", () => {
    const source = fs.readFileSync(path.resolve("extension/src/options/options.html"), "utf8")
      .replace(/\r\n?/g, "\n")
      .replace(/<!--(?!\[if\b)[\s\S]*?-->/gi, "")
      .replace(
        '<link rel="stylesheet" href="../shared/design_tokens.css" />',
        '<link rel="stylesheet" href="/assets/tokens-test.css">',
      )
      .replace(
        '<link rel="stylesheet" href="./options.css" />',
        '<link rel="stylesheet" href="/assets/options-test.css">',
      )
      .replace(
        '<script type="module" src="./options.ts"></script>',
        '<script type="module" crossorigin src="/assets/options.html-test.js"></script>',
      );

    const compacted = compactKnownOptionsHtml(OPTIONS_PATH, source, SAFE_STYLES);
    expect(Buffer.byteLength(source) - Buffer.byteLength(compacted)).toBeGreaterThan(4_000);
    expect(semanticSnapshot(compacted)).toEqual(semanticSnapshot(source));
  });

  it.each([
    ["pre", "<pre>\r\n  <span>x</span>\r\n</pre>"],
    ["textarea", "<textarea>\r\n  <span>x</span>\r\n</textarea>"],
    ["script", "<script>\r\n  const x = '<span>x</span><!--keep-->';\r\n</script>"],
    ["style", "<style>\r\n  .x::before { content: '<span>x</span>'; }\r\n</style>"],
  ])("leaves %s content byte-for-byte unchanged", (_name, fragment) => {
    const html = optionsDocument(fragment);
    expect(compactKnownOptionsHtml(OPTIONS_PATH, html, SAFE_STYLES)).toBe(html);
  });

  it.each([
    ["inline style", '<div style="white-space:pre">\n  <span>x</span>\n</div>'],
    ["XML whitespace", '<div xml:space="preserve">\n  <span>x</span>\n</div>'],
  ])("leaves %s markup byte-for-byte unchanged", (_name, fragment) => {
    const html = optionsDocument(fragment);
    expect(compactKnownOptionsHtml(OPTIONS_PATH, html, SAFE_STYLES)).toBe(html);
  });

  it.each([
    "white-space:pre",
    "white-space:pre-wrap",
    "white-space:break-spaces",
    "white-space:inherit",
    "white-space:var(--mode)",
    "white-space-collapse:preserve",
    "@import url('/assets/more.css')",
    ".broken{display:block",
  ])("leaves HTML unchanged when CSS is unsafe or unresolved: %s", (css) => {
    const html = optionsDocument("<div>\n      <span>x</span>\n    </div>");
    const styles = new Map(SAFE_STYLES);
    styles.set("/assets/options-test.css", css);
    expect(compactKnownOptionsHtml(OPTIONS_PATH, html, styles)).toBe(html);
  });

  it("leaves HTML unchanged when a linked stylesheet is missing or malformed", () => {
    const missing = optionsDocument("<div>\n      <span>x</span>\n    </div>");
    expect(compactKnownOptionsHtml(OPTIONS_PATH, missing, new Map())).toBe(missing);

    const malformed = missing.replace(
      'href="/assets/options-test.css"',
      "href=/assets/options-test.css",
    );
    expect(compactKnownOptionsHtml(OPTIONS_PATH, malformed, SAFE_STYLES)).toBe(malformed);
  });

  it("leaves HTML unchanged when a character reference conceals a stylesheet relation", () => {
    const html = optionsDocument("<div>\n      <span>x</span>\n    </div>").replace(
      "</head>",
      '    <link rel="style&#x73;heet" href="/assets/uninspected.css">\n  </head>',
    );
    const parsed = new DOMParser().parseFromString(html, "text/html");
    const concealedLink = parsed.querySelector('link[href="/assets/uninspected.css"]');

    expect(concealedLink?.getAttribute("rel")).toBe("stylesheet");
    expect(compactKnownOptionsHtml(OPTIONS_PATH, html, SAFE_STYLES)).toBe(html);
  });

  it.each([
    ["inline", "<script>const x = 1;</script>"],
    ["nonempty external", '<script type="module" crossorigin src="/assets/options.html-test.js"> </script>'],
    ["unexpected external", '<script type="module" src="/assets/other.js"></script>'],
  ])("leaves HTML unchanged for an %s script", (_name, script) => {
    const html = optionsDocument("<div>\n      <span>x</span>\n    </div>", script);
    expect(compactKnownOptionsHtml(OPTIONS_PATH, html, SAFE_STYLES)).toBe(html);
  });

  it("never compacts another extension page", () => {
    const html = optionsDocument("<div>\n      <span>x</span>\n    </div>");
    expect(compactKnownOptionsHtml("popup/popup.html", html, SAFE_STYLES)).toBe(html);
  });
});

describe("needless attribute quotes", () => {
  // Every node in order, with exact attribute values and exact text.
  const nodes = (html: string): unknown[] => {
    const walk = (node: Node): unknown[] => [
      node.nodeName,
      node.nodeType === 1
        ? Array.from((node as Element).attributes).map(({ name, value }) => [name, value])
        : node.nodeValue,
      ...Array.from(node.childNodes).map(walk),
    ];
    return walk(new DOMParser().parseFromString(html, "text/html"));
  };

  const pages = ["evidence/evidence", "onboarding/onboarding", "options/options", "popup/popup", "review/review"];
  it.each(pages)("leaves every node of the %s page as it was", (page) => {
    const source = fs.readFileSync(path.resolve(`extension/src/${page}.html`), "utf8").replace(/<!--[\s\S]*?-->/g, "");
    const plainer = dropNeedlessQuotes(source);
    expect(plainer.length).toBeLessThan(source.length);
    expect(nodes(plainer)).toEqual(nodes(source));
  });

  it("keeps quotes that the value needs", () => {
    for (const html of [
      '<p title="">x</p>',
      '<p title="two words">x</p>',
      '<a href="/?a=1">x</a>',
      '<a href="/a&amp;b">x</a>',
      `<p title="it's">x</p>`,
      '<p title="a>b">x</p>',
      '<p title="a<b">x</p>',
      '<p title="`">x</p>',
      '<input value="x"/>',
    ]) expect(dropNeedlessQuotes(html), html).toBe(html);
    expect(dropNeedlessQuotes('<input value="x" checked />')).toBe('<input value=x checked />');
  });

  it("does not touch text that looks like an attribute", () => {
    expect(dropNeedlessQuotes('<p id="a">set id="b" here</p>')).toBe('<p id=a>set id="b" here</p>');
    const inside = `<p title=" a='b' id=" class="">x</p>`;
    expect(dropNeedlessQuotes(inside)).toBe(inside);
  });

  it.each([
    ["a comment", '<!-- <p id="a"> --><p id="b">x</p>'],
    ["a bogus comment", '<!x <p id="a">><p id="b">x</p>'],
    ["a processing instruction", '<?xml <p id="a">?><p id="b">x</p>'],
    ["a single-quoted value", `<p class=x title='<b id="c">'>x</p><p id="b">x</p>`],
    ["spaces around the equals sign", `<p title = '<b id="c">'>x</p><p id="b">x</p>`],
    ["an odd attribute name", `<p @click='<b id="c">'>x</p><p id="b">x</p>`],
    ["a no-break space between attributes", '<p title="x"\u00a0id="y">x</p><p id="b">x</p>'],
    ["a tag inside a script", '<script>const a = \'<p id="a">\';</script><p id="b">x</p>'],
    ["a tag inside a textarea", '<textarea placeholder="></textarea>"><p id="a"></textarea><p id="b">x</p>'],
    ["a tag inside a title", '<title>About <p id="a"></title><p id="b">x</p>'],
    ["a tag inside noscript", '<noscript><p id="a"></p></noscript><p id="b">x</p>'],
    ["a tag inside a style", '<style>/* <p id="a"> */</style><p id="b">x</p>'],
    ["a tag inside an iframe", '<iframe><p id="a"></iframe><p id="b">x</p>'],
    ["a bare less-than sign", '<p id="b">1 < 2</p>'],
    ["plaintext", '<plaintext><p id="a">'],
  ])("leaves a page with %s alone", (_name, html) => {
    expect(dropNeedlessQuotes(html)).toBe(html);
  });
});
