/* COMEDY ATLAS first-visit coach-mark tour (2026-12-10).
   Tiny vanilla JS, no library, no network request of any kind. Loaded lazily
   by atlas-feedback.js (the one script on every Atlas page), which also adds
   the footer "Show me around" replay link.

   2027-01-02 (Robert: remove the noise): the tour NEVER starts by itself
   (AUTO_START = false). It starts only on purpose: the footer "Show me
   around" link, ?tour=1, ?forcetour=1 or window.AtlasTour.start().

   Rules (from the onboarding research): 3 steps max, always skippable,
   always replayable. The auto-run rules below apply only if AUTO_START is
   switched back on:
     - auto-run once per page type: localStorage atlas_tour_done_<pagetype>
     - never auto-run when atlas_tour_skipped is set (written by /start/),
       on /start/ or /p/ pages, when navigator.webdriver is true, or when the
       URL has ?notour
     - ?tour=1 or ?forcetour=1 starts it and lifts every auto-run guard
     - waits ~800 ms after load, and only runs when at least 2 steps have a
       visible target; steps whose target is missing are skipped silently
       (signed-in portals are retried for a few seconds while they load)
   Public API: window.AtlasTour.start(pagetype, {force:true}) */
(function () {
  "use strict";
  if (window.AtlasTour) return;

  var AUTO_START = false;   // the switch: true = show once per page type again
  var DONE_PREFIX = "atlas_tour_done_";
  var SKIPPED_KEY = "atlas_tour_skipped";
  var MAX_STEPS = 3;
  var IDLE_MS = 800;
  var RETRY_MS = 1000;
  var RETRY_MAX = 8;

  // ---- tours: one block per page type, max 3 steps, fallback selectors ----
  var SEARCH = ["#atlas-q", "form.atlas-search", "#atlas-nav-q", "form.atlas-nav-search", "input[type=search]"];
  var SHOWCARD = [".event-group", "a.event-card", ".event-card", "a[href*='/comedy-atlas/event/']"];
  var STARTLINK = ["[data-atlas-start-link]", "a[href='/comedy-atlas/start/']", "a[href*='login.html']"];
  var BROWSE = [
    { sel: SEARCH, en: "Find shows near you", fr: "Trouvez des spectacles près de chez vous" },
    { sel: SHOWCARD, en: "Tap a show for dates and tickets", fr: "Touchez un spectacle pour les dates et la billetterie" },
    { sel: STARTLINK, en: "Comic or running a show? It's free — start here", fr: "Humoriste ou organisateur ? C'est gratuit — commencez ici" }
  ];
  var TOURS = {
    home: BROWSE,
    city: BROWSE,
    comic: [
      { sel: ["#public-page", "#profile"], en: "This is your public page — add a photo and bio", fr: "Voici votre page publique — ajoutez une photo et une bio" },
      { sel: ["#availability"], en: "Mark the nights you're free so bookers can book you", fr: "Indiquez vos soirs libres pour que les programmateurs puissent vous réserver" },
      { sel: ["#influences-section", "#demo_reel_url", "#bio"], en: "Add your influences and a reel — bookers read this", fr: "Ajoutez vos influences et une vidéo — les programmateurs les lisent" }
    ],
    booker: [
      { sel: [".tab2[data-t='shows']", "#no-shows-cta", "#new-show-name"], en: "Add your show and dates", fr: "Ajoutez votre spectacle et vos dates" },
      { sel: [".tab2[data-t='lineups']", "#invite-tray", "#send-invite"], en: "Invite comics or share your dates link", fr: "Invitez des humoristes ou partagez votre lien de dates" },
      { sel: ["#open-booking-card", "#open-booking-app", "#invites-list"], en: "Watch who confirmed here", fr: "Suivez ici qui a confirmé" }
    ]
  };

  var UI = {
    en: { next: "Next", back: "Back", skip: "Skip", done: "Done", close: "Close tour", of: "of", label: "Page tour", none: "Nothing to point out here yet. Sign in first, then try again." },
    fr: { next: "Suivant", back: "Retour", skip: "Passer", done: "Terminer", close: "Fermer la visite", of: "sur", label: "Visite de la page", none: "Rien à montrer ici pour l'instant. Connectez-vous, puis réessayez." }
  };

  function lang() {
    return String(document.documentElement.getAttribute("lang") || "en").slice(0, 2).toLowerCase() === "fr" ? "fr" : "en";
  }

  // ---- safe storage (private mode / blocked storage must never throw) ----
  function lsGet(k) { try { return window.localStorage.getItem(k); } catch (e) { return null; } }
  function lsSet(k, v) { try { window.localStorage.setItem(k, v); } catch (e) { /* ignore */ } }

  function pageType() {
    var p = location.pathname;
    if (/^\/comedy-atlas\/(start|p)\//.test(p)) return null;
    if (/^\/comedy-atlas\/(index\.html)?$/.test(p)) return "home";
    if (/^\/comedy-atlas\/city\//.test(p) || /^\/comedy-atlas\/city\.html$/.test(p)) return "city";
    if (/^\/comedy-atlas\/comic\.html$/.test(p)) return "comic";
    if (/^\/comedy-atlas\/booker\.html$/.test(p)) return "booker";
    return null;
  }

  // ---- target resolution: first VISIBLE match of the first selector that has one ----
  function visible(el) {
    if (!el || !el.getBoundingClientRect) return false;
    var r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return false;
    var cs = window.getComputedStyle(el);
    return cs.visibility !== "hidden" && cs.display !== "none" && cs.opacity !== "0";
  }
  function findTarget(sels) {
    for (var i = 0; i < sels.length; i++) {
      var list;
      try { list = document.querySelectorAll(sels[i]); } catch (e) { continue; }
      for (var j = 0; j < list.length && j < 200; j++) {
        if (visible(list[j])) return list[j];
      }
    }
    return null;
  }
  function resolveSteps(type) {
    var defs = (TOURS[type] || []).slice(0, MAX_STEPS), out = [], L = lang();
    for (var i = 0; i < defs.length; i++) {
      var el = findTarget(defs[i].sel);
      if (el) out.push({ el: el, text: defs[i][L] || defs[i].en });
    }
    return out;
  }

  // ---- CSS, injected once ----
  function injectCss() {
    if (document.getElementById("atlas-tour-css")) return;
    var s = document.createElement("style");
    s.id = "atlas-tour-css";
    s.textContent =
      ".at-ring{position:fixed;z-index:10000;pointer-events:none;border-radius:12px;" +
        "box-shadow:0 0 0 3px #9d5ff5,0 0 0 9999px rgba(10,14,26,.2)}" +
      ".at-bubble{position:fixed;z-index:10001;box-sizing:border-box;width:300px;max-width:calc(100vw - 24px);" +
        "background:var(--card,#111827);color:var(--text,#f0f0f0);border:1px solid var(--purple-light,#9d5ff5);" +
        "border-radius:14px;padding:14px 16px 12px;box-shadow:0 10px 32px rgba(0,0,0,.45);" +
        "font:15px/1.45 -apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;animation:at-in .2s ease}" +
      "@keyframes at-in{from{opacity:0}to{opacity:1}}" +
      ".at-bubble:focus{outline:none}" +
      ".at-text{margin:0 24px 10px 0;font-weight:600}" +
      ".at-x{position:absolute;top:6px;right:6px;width:36px;height:36px;border:0;border-radius:8px;background:transparent;" +
        "color:var(--muted,#8899aa);font-size:22px;line-height:1;cursor:pointer}" +
      ".at-row{display:flex;align-items:center;gap:8px}" +
      ".at-count{color:var(--muted,#8899aa);font-size:13px;margin-right:auto}" +
      ".at-btn{min-height:44px;min-width:44px;padding:0 14px;border-radius:10px;border:1px solid var(--border,#1e2a3a);" +
        "background:transparent;color:var(--text,#f0f0f0);font:600 14px inherit;font-family:inherit;cursor:pointer}" +
      ".at-btn.at-primary{background:var(--purple,#7c3aed);border-color:var(--purple,#7c3aed);color:#fff}" +
      ".at-btn.at-link{border-color:transparent;color:var(--muted,#8899aa)}" +
      ".at-btn:focus-visible,.at-x:focus-visible{outline:3px solid var(--gold-light,#e8c96a);outline-offset:2px}" +
      ".at-arrow{position:absolute;width:14px;height:14px;background:var(--card,#111827);transform:rotate(45deg);" +
        "border:1px solid var(--purple-light,#9d5ff5)}" +
      ".at-arrow.at-up{top:-8px;border-right:0;border-bottom:0}" +
      ".at-arrow.at-down{bottom:-8px;border-left:0;border-top:0}" +
      ".at-dock{left:12px!important;right:12px;top:auto!important;bottom:calc(12px + env(safe-area-inset-bottom,0px));width:auto;max-width:none}" +
      ".at-dock .at-arrow{display:none}" +
      "@media (prefers-reduced-motion:reduce){.at-bubble{animation:none}}";
    document.head.appendChild(s);
  }

  // ---- the running tour (only one at a time) ----
  var cur = null;

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function reduced() {
    try { return window.matchMedia("(prefers-reduced-motion: reduce)").matches; } catch (e) { return false; }
  }
  function isMobile() { return window.innerWidth <= 600; }

  function stop(action) {
    if (!cur) return;
    var c = cur; cur = null;
    document.removeEventListener("keydown", c.onKey, true);
    window.removeEventListener("resize", c.onMove);
    window.removeEventListener("scroll", c.onMove, true);
    if (c.raf) window.cancelAnimationFrame(c.raf);
    if (c.ring.parentNode) c.ring.parentNode.removeChild(c.ring);
    if (c.bubble.parentNode) c.bubble.parentNode.removeChild(c.bubble);
    if (c.spacer && c.spacer.parentNode) c.spacer.parentNode.removeChild(c.spacer);
    try {
      document.dispatchEvent(new CustomEvent("atlas-tour", { detail: { type: c.type, step: c.i + 1, action: action } }));
    } catch (e) { /* ignore */ }
    if (c.prevFocus && c.prevFocus.focus && document.contains(c.prevFocus)) {
      try { c.prevFocus.focus(); } catch (e) { /* ignore */ }
    }
  }

  function dock(b, inset) {
    b.classList.add("at-dock");
    b.style.top = ""; b.style.left = "";
    if (inset) b.style.bottom = (inset + 12) + "px";
  }

  function position(c) {
    var step = c.steps[c.i], b = c.bubble, ring = c.ring;
    var r = step.el.getBoundingClientRect();
    ring.style.left = (r.left - 6) + "px";
    ring.style.top = (r.top - 6) + "px";
    ring.style.width = (r.width + 12) + "px";
    ring.style.height = (r.height + 12) + "px";
    var vw = window.innerWidth, vh = window.innerHeight, arrow = c.arrow;
    arrow.className = "at-arrow";
    var inset = bottomInset();
    b.style.bottom = "";
    if (isMobile()) { dock(b, inset); return; }
    b.classList.remove("at-dock");
    var bw = b.offsetWidth, bh = b.offsetHeight, below = vh - inset - r.bottom, above = r.top;
    var top, up;
    if (below >= bh + 24) { top = r.bottom + 14; up = true; }
    else if (above >= bh + 24) { top = r.top - bh - 14; up = false; }
    else { dock(b, inset); return; }
    var left = Math.max(12, Math.min(r.left + r.width / 2 - bw / 2, vw - bw - 12));
    b.style.top = top + "px";
    b.style.left = left + "px";
    var ax = Math.max(16, Math.min(r.left + r.width / 2 - left - 7, bw - 30));
    arrow.className = "at-arrow " + (up ? "at-up" : "at-down");
    arrow.style.left = ax + "px";
  }

  // The analytics consent banner (atlas-track.js) is a fixed bottom bar on a
  // first visit: keep the bubble and the scrolled target clear of it.
  function bottomInset() {
    var b = document.getElementById("atlas-consent-banner");
    if (!b) return 0;
    var r = b.getBoundingClientRect(), cs = window.getComputedStyle(b);
    if (cs.display === "none" || cs.visibility === "hidden" || r.height < 2) return 0;
    return r.top > window.innerHeight / 2 ? Math.max(0, window.innerHeight - r.top) : 0;
  }

  function topSafe() {
    var y = 12, list = document.querySelectorAll("nav, header");
    for (var i = 0; i < list.length && i < 12; i++) {
      var cs = window.getComputedStyle(list[i]);
      if (cs.position !== "sticky" && cs.position !== "fixed") continue;
      var r = list[i].getBoundingClientRect();
      if (r.height > 0 && r.top <= 1 && r.bottom < window.innerHeight / 3) y = Math.max(y, r.bottom + 12);
    }
    return y;
  }

  function reveal(c) {
    var t = c.steps[c.i].el, r = t.getBoundingClientRect(), vh = window.innerHeight;
    var bh = c.bubble.offsetHeight || 150;
    var inset = bottomInset(), lo = topSafe(), hi = vh - inset - (isMobile() ? bh + 24 : 24);
    if (c.spacer) c.spacer.style.height = (isMobile() ? bh + inset + 40 : inset + 8) + "px";
    var want = (r.height >= hi - lo) ? lo : lo + ((hi - lo) - r.height) / 2;
    var delta = r.top - want;
    if (Math.abs(delta) < 4) return;
    var smooth = !reduced() && Math.abs(delta) < 600;
    try { window.scrollBy({ top: delta, left: 0, behavior: smooth ? "smooth" : "auto" }); }
    catch (e) { window.scrollBy(0, delta); }
  }

  function settle(c) {
    var r = c.steps[c.i].el.getBoundingClientRect(), vh = window.innerHeight;
    var lo = topSafe(), hi = vh - bottomInset() - (isMobile() ? c.bubble.offsetHeight + 24 : 24);
    var tall = r.height >= hi - lo;
    if (tall ? (r.top > hi || r.bottom < lo) : (r.top < lo - 4 || r.bottom > hi + 4)) reveal(c);
  }

  function render(c, refocus) {
    var L = UI[lang()], n = c.steps.length, last = c.i === n - 1;
    c.text.textContent = c.steps[c.i].text;
    c.count.textContent = (c.i + 1) + " " + L.of + " " + n;
    c.back.style.display = c.i === 0 ? "none" : "";
    c.next.textContent = last ? L.done : L.next;
    c.skip.style.display = last ? "none" : "";
    reveal(c);
    position(c);
    if (refocus) c.next.focus();
  }

  function run(type, steps) {
    injectCss();
    stop("replaced");
    var L = UI[lang()], c = { type: type, steps: steps, i: 0, prevFocus: document.activeElement };
    c.ring = el("div", "at-ring");
    c.ring.setAttribute("aria-hidden", "true");
    c.bubble = el("div", "at-bubble");
    c.bubble.setAttribute("role", "dialog");
    c.bubble.setAttribute("aria-label", L.label);
    c.bubble.setAttribute("tabindex", "-1");
    c.arrow = el("div", "at-arrow");
    c.arrow.setAttribute("aria-hidden", "true");
    c.text = el("p", "at-text");
    c.text.setAttribute("aria-live", "polite");
    c.x = el("button", "at-x", "×");
    c.x.type = "button";
    c.x.setAttribute("aria-label", L.close);
    c.count = el("span", "at-count");
    c.skip = el("button", "at-btn at-link", L.skip);
    c.back = el("button", "at-btn", L.back);
    c.next = el("button", "at-btn at-primary", L.next);
    [c.skip, c.back, c.next].forEach(function (b) { b.type = "button"; });
    var row = el("div", "at-row");
    row.appendChild(c.count); row.appendChild(c.skip); row.appendChild(c.back); row.appendChild(c.next);
    c.bubble.appendChild(c.arrow); c.bubble.appendChild(c.text); c.bubble.appendChild(c.x); c.bubble.appendChild(row);

    c.spacer = el("div"); c.spacer.setAttribute("aria-hidden", "true");
    c.spacer.style.cssText = "height:0;pointer-events:none";
    document.body.appendChild(c.spacer);
    document.body.appendChild(c.ring);
    document.body.appendChild(c.bubble);

    c.onMove = function () {
      if (c.raf) return;
      c.raf = window.requestAnimationFrame(function () { c.raf = 0; if (cur === c) position(c); });
    };
    c.onKey = function (e) {
      if (e.key === "Escape" || e.key === "Esc") { e.preventDefault(); stop("esc"); return; }
      if (e.key === "Tab") {   // keep Tab inside the bubble
        var f = [c.x, c.skip, c.back, c.next].filter(function (b) { return b.style.display !== "none"; });
        var a = document.activeElement, idx = f.indexOf(a);
        if (!c.bubble.contains(a)) { e.preventDefault(); f[0].focus(); }
        else if (e.shiftKey && idx <= 0) { e.preventDefault(); f[f.length - 1].focus(); }
        else if (!e.shiftKey && idx === f.length - 1) { e.preventDefault(); f[0].focus(); }
      }
    };
    c.x.addEventListener("click", function () { stop("close"); });
    c.skip.addEventListener("click", function () { stop("skip"); });
    c.back.addEventListener("click", function () { if (c.i > 0) { c.i--; render(c, true); } });
    c.next.addEventListener("click", function () {
      if (c.i >= c.steps.length - 1) { stop("done"); } else { c.i++; render(c, true); }
    });
    document.addEventListener("keydown", c.onKey, true);
    window.addEventListener("resize", c.onMove);
    window.addEventListener("scroll", c.onMove, true);
    cur = c;
    render(c, true);
    // layout can settle after the first scroll (lazy images, smooth scroll):
    // re-check twice and nudge the target back into the clear band if it drifted
    [450, 1300].forEach(function (ms) {
      window.setTimeout(function () { if (cur === c) { settle(c); position(c); } }, ms);
    });
    return c;
  }

  function notice(type) {   // forced replay on a page with nothing to point at
    injectCss(); stop("replaced");
    var L = UI[lang()], c = { type: type, steps: [{ el: document.body, text: L.none }], i: 0, prevFocus: document.activeElement };
    c.ring = el("div", "at-ring"); c.ring.style.display = "none";
    c.bubble = el("div", "at-bubble at-dock");
    c.bubble.setAttribute("role", "dialog"); c.bubble.setAttribute("aria-label", L.label); c.bubble.setAttribute("tabindex", "-1");
    var p = el("p", "at-text", L.none); p.setAttribute("aria-live", "polite");
    var ok = el("button", "at-btn at-primary", L.done); ok.type = "button";
    c.x = ok; c.arrow = el("div", "at-arrow");
    c.bubble.appendChild(p); c.bubble.appendChild(ok);
    document.body.appendChild(c.ring); document.body.appendChild(c.bubble);
    c.onMove = function () {};
    c.onKey = function (e) { if (e.key === "Escape" || e.key === "Esc") { e.preventDefault(); stop("esc"); } };
    ok.addEventListener("click", function () { stop("done"); });
    document.addEventListener("keydown", c.onKey, true);
    cur = c; ok.focus();
  }

  // ---- public start ----
  function start(type, opts) {
    opts = opts || {};
    type = type || pageType();
    if (!type || !TOURS[type]) return false;
    var steps = resolveSteps(type);
    if (steps.length < 2) {
      if (opts.force) notice(type);
      return false;
    }
    if (!opts.force) lsSet(DONE_PREFIX + type, "1");   // "shown once": mark when shown
    run(type, steps);
    return true;
  }

  // ---- auto-run on first visit ----
  function typingNow() {
    var a = document.activeElement, t = a && a.tagName;
    return !!(a && (t === "INPUT" || t === "TEXTAREA" || t === "SELECT" || a.isContentEditable));
  }
  function autoRun() {
    var type = pageType(), q = location.search || "";
    if (!type) return;
    if (/[?&]notour(=|&|$)/.test(q)) return;
    var force = /[?&](forcetour|tour)=1(&|$)/.test(q);
    if (!force) {
      if (!AUTO_START) return;
      if (navigator.webdriver) return;
      if (lsGet(SKIPPED_KEY) !== null) return;
      if (lsGet(DONE_PREFIX + type) !== null) return;
    }
    var tries = 0;
    function attempt() {
      if (cur) return;
      if (typingNow() && !force && tries < RETRY_MAX) { tries++; window.setTimeout(attempt, RETRY_MS); return; }
      if (resolveSteps(type).length >= 2) { start(type, force ? { force: true } : {}); return; }
      if (++tries <= RETRY_MAX) window.setTimeout(attempt, RETRY_MS);   // portals render after sign-in check
    }
    function go() { window.setTimeout(attempt, IDLE_MS); }
    if (document.readyState === "complete") go();
    else window.addEventListener("load", go);
  }

  window.AtlasTour = {
    start: start,
    stop: function () { stop("api"); },
    pageType: pageType,
    _tours: TOURS,
    _max: MAX_STEPS
  };
  autoRun();
})();
