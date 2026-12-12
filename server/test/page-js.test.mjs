// docs/page.js in a mock browser (vm + mini DOM): switching language and back, blocked storage,
// jump to top – what the text checks of the pages cannot see.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const src = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "docs", "page.js"), "utf8");

// Page with two texts under the same key (different content), one aria text, buttons and a jump to top
function page({ de = { a: "A-de", b: "B-de", nav: "Inhalt" }, toTop = true, storageThrows = false, lang = "", browser = "en-US" } = {}) {
  const el = (attrs) => {
    const a = { ...attrs };
    return { dataset: a.dataset || {}, innerHTML: a.html ?? "", getAttribute: (n) => a[n] ?? null, setAttribute: (n, v) => { a[n] = v; }, attrs: a,
             listeners: {}, addEventListener(t, f) { this.listeners[t] = f; }, classList: { set: new Set(), toggle(c, on) { on ? this.set.add(c) : this.set.delete(c); } } };
  };
  const texts = [el({ dataset: { i18n: "a" }, html: "A-en <code>x</code>" }), el({ dataset: { i18n: "a" }, html: "A-en other" }), el({ dataset: { i18n: "b" }, html: "B-en" })];
  const arias = [el({ dataset: { i18nAria: "nav" }, "aria-label": "Contents" })];
  const buttons = [el({ dataset: { lang: "en" } }), el({ dataset: { lang: "de" } })];
  const jump = el({});
  const win = { scroll: null };
  const storage = storageThrows ? { getItem() { throw new Error("blocked"); }, setItem() { throw new Error("blocked"); } }
                                : { values: {}, getItem(k) { return this.values[k] ?? null; }, setItem(k, v) { this.values[k] = v; } };
  const document = {
    documentElement: { lang: "en" },
    getElementById: (id) => (id === "i18n-de" ? { textContent: JSON.stringify(de) } : null),
    querySelectorAll: (s) => ({ "[data-i18n]": texts, "[data-i18n-aria]": arias, ".lang button": buttons })[s] || [],
    querySelector: (s) => (s === ".to-top" && toTop ? jump : null),
  };
  const ctx = { document, localStorage: storage, navigator: { language: browser }, location: { search: lang ? `?lang=${lang}` : "" },
                URLSearchParams, scrollY: 0, addEventListener: (t, f) => { win[t] = f; } };
  vm.runInNewContext(src, ctx);
  const click = (lang) => buttons.find((k) => k.dataset.lang === lang).listeners.click();
  return { texts, arias, buttons, jump, win, ctx, document, click, storage };
}

test("page.js: EN → DE → EN restores every text, also for the same key with different content; HTML stays HTML", () => {
  const p = page();
  assert.deepEqual(p.texts.map((e) => e.innerHTML), ["A-en <code>x</code>", "A-en other", "B-en"]);
  p.click("de");
  assert.deepEqual(p.texts.map((e) => e.innerHTML), ["A-de", "A-de", "B-de"]);
  assert.equal(p.arias[0].attrs["aria-label"], "Inhalt");
  assert.equal(p.document.documentElement.lang, "de");
  assert.equal(p.buttons[1].attrs["aria-pressed"], "true");
  assert.equal(p.storage.values.lang, "de");
  p.click("en");
  assert.deepEqual(p.texts.map((e) => e.innerHTML), ["A-en <code>x</code>", "A-en other", "B-en"]);
  assert.equal(p.arias[0].attrs["aria-label"], "Contents");
});

test("page.js: ?lang=de starts in German; a missing German text keeps the English one (no 'undefined')", () => {
  const p = page({ lang: "de", de: { a: "A-de" } });
  assert.deepEqual(p.texts.map((e) => e.innerHTML), ["A-de", "A-de", "B-en"]);
  assert.equal(p.arias[0].attrs["aria-label"], "Contents");
});

test("page.js: without a choice the browser language decides – German browser German, any other English", () => {
  assert.equal(page({ browser: "de-AT" }).document.documentElement.lang, "de");
  assert.equal(page({ browser: "fr-FR" }).document.documentElement.lang, "en");
});

test("page.js: blocked storage (private window) breaks nothing; without a jump to top no error on scrolling", () => {
  const p = page({ storageThrows: true });
  p.click("de");
  assert.equal(p.texts[2].innerHTML, "B-de");
  const without = page({ toTop: false });
  assert.equal(without.win.scroll, null); // no scroll handler at all
});

test("page.js: the jump to top appears only after some scrolling", () => {
  const p = page();
  assert.equal(p.jump.classList.set.has("visible"), false);
  p.ctx.scrollY = 900;
  p.win.scroll();
  assert.equal(p.jump.classList.set.has("visible"), true);
});
