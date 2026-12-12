// Shared by docs/handbook.html and docs/report.html: language switch EN/DE and jump to top.
// English is in the markup, German as a dictionary in <script type="application/json" id="i18n-de">.
// Language: ?lang=de in the link, else the last choice, else the browser language
(() => {
  const DE = JSON.parse(document.getElementById("i18n-de").textContent);
  // remember the English per element (the same key can appear in several places); if German is missing, English stays
  const texts = [...document.querySelectorAll("[data-i18n]")].map((el) => [el, el.dataset.i18n, el.innerHTML]);
  const arias = [...document.querySelectorAll("[data-i18n-aria]")].map((el) => [el, el.dataset.i18nAria, el.getAttribute("aria-label") ?? ""]);
  const buttons = document.querySelectorAll(".lang button");

  function apply(lang) {
    const T = (k, en) => (lang === "de" ? DE[k] ?? en : en);
    for (const [el, k, en] of texts) el.innerHTML = T(k, en);
    for (const [el, k, en] of arias) el.setAttribute("aria-label", T(k, en));
    document.documentElement.lang = lang;
    for (const b of buttons) b.setAttribute("aria-pressed", String(b.dataset.lang === lang));
    try { localStorage.setItem("lang", lang); } catch {}
  }
  for (const b of buttons) b.addEventListener("click", () => apply(b.dataset.lang));
  let start = new URLSearchParams(location.search).get("lang");
  if (!start) try { start = localStorage.getItem("lang"); } catch {}
  if (!start) start = (navigator.language || "en").startsWith("de") ? "de" : "en";
  apply(start === "de" ? "de" : "en");

  // Jump to top: visible only after scrolling a bit
  const top = document.querySelector(".to-top");
  if (!top) return;
  const show = () => top.classList.toggle("visible", scrollY > 600);
  addEventListener("scroll", show, { passive: true });
  show();
})();
