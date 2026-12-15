/*
 * COMEDY ATLAS -- live cancelled / postponed status for STATIC pages
 * (site/comedy-atlas/live-status.js)
 *
 * WHY THIS EXISTS (2026-12-15). Event pages and the date lists on show / venue /
 * comic / org pages are static HTML rebuilt by the publish pipeline (daily 07:30,
 * plus a queue whose release gate takes ~30-60 minutes). A booker who cancels a
 * date is known to the API at once (event_instances.status), but the page kept
 * showing the show -- with a live "Official tickets" button -- until the next
 * release. This script asks GET /public/cancelled-events (public, ids only,
 * Cache-Control 60 s) and corrects the page in the browser, so a cancellation
 * shows within about a minute with no publish. atlas-common.js does the same for
 * the JSON-driven listings (fetchEvents).
 *
 * The page is only ever made MORE cautious: never hides a cancellation, never
 * "un-cancels" anything. FAIL OPEN: any failure (network, CORS, bad JSON, 2.5 s
 * timeout) leaves the page exactly as the generator built it.
 *
 * Markup contract (emitted by scripts/generate_entity_pages.py):
 *   [data-atlas-live-event="<id>"]  the <main> of an event page; a banner is put
 *                                   at its top, the ticket links of its FIRST
 *                                   .card (the ticket card) are disabled, and the
 *                                   document title is prefixed.
 *   .event-card[data-atlas-event-id="<id>"]  a date in a list (show, venue, comic,
 *                                   org pages): greyed, struck through, badge, and
 *                                   its "View & tickets" link removed.
 *
 * Host mapping is the same as atlas-common.js / atlas-auth.js. The API's CORS
 * allow-list names comedyatlas.app, www.comedyatlas.app and pariscomedy.com.
 */
(function (global) {
  "use strict";
  // Included by every page that renders event cards (some include it twice):
  // run once.
  if (global.AtlasLiveStatus) return;

  var TIMEOUT_MS = 2500;
  var WORDS = { cancelled: "cancelled", postponed: "postponed" };

  function apiBase() {
    var h = "";
    try { h = (global.location && global.location.hostname) || ""; } catch (e) { h = ""; }
    if (h === "atlas-api.pariscomedy.com" || h === "api.comedyatlas.app") return "";
    if (h === "comedyatlas.app" || h === "www.comedyatlas.app") return "https://api.comedyatlas.app";
    return "https://atlas-api.pariscomedy.com";
  }

  function fetchStatuses() {
    var timer = null;
    var ctl = (typeof AbortController !== "undefined") ? new AbortController() : null;
    var timeout = new Promise(function (resolve) {
      timer = setTimeout(function () {
        if (ctl) { try { ctl.abort(); } catch (e) { /* ignore */ } }
        resolve(null);
      }, TIMEOUT_MS);
    });
    var request;
    try {
      request = fetch(apiBase() + "/public/cancelled-events?days=14", ctl ? { signal: ctl.signal } : {})
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (doc) {
          if (!doc || !Array.isArray(doc.ids)) return null;
          var out = {};
          doc.ids.forEach(function (id) {
            var st = doc.statuses && doc.statuses[String(id)];
            out[String(id)] = WORDS[st] ? st : "cancelled";
          });
          return out;
        })
        .catch(function () { return null; });
    } catch (e) {
      request = Promise.resolve(null);
    }
    return Promise.race([request, timeout]).then(function (v) {
      if (timer) clearTimeout(timer);
      return v;
    });
  }

  function disableTicketLinks(root) {
    var links = root.querySelectorAll("a.ticket-link");
    for (var i = 0; i < links.length; i++) {
      var span = document.createElement("span");
      span.className = "ticket-link disabled";
      span.textContent = "Tickets no longer available";
      links[i].parentNode.replaceChild(span, links[i]);
    }
  }

  function applyEventPage(statuses) {
    var main = document.querySelector("[data-atlas-live-event]");
    if (!main) return;
    var st = statuses[String(main.getAttribute("data-atlas-live-event"))];
    if (!st) return;
    var word = WORDS[st] || "cancelled";
    if (!document.querySelector("[data-atlas-live-banner]")) {
      var b = document.createElement("div");
      b.setAttribute("data-atlas-live-banner", word);
      b.setAttribute("role", "alert");
      b.style.cssText = "background:#7a1f1f;color:#fff;font-weight:700;font-size:1.05rem;" +
        "padding:14px 18px;border-radius:8px;margin:0 0 14px;text-align:center";
      b.textContent = "This show has been " + word;
      main.insertBefore(b, main.firstChild);
    }
    var cta = main.querySelector(".card");
    if (cta) disableTicketLinks(cta);
    var prefix = word === "postponed" ? "POSTPONED: " : "CANCELLED: ";
    if (document.title.indexOf(prefix) !== 0) document.title = prefix + document.title;
  }

  function applyCards(statuses) {
    var cards = document.querySelectorAll(".event-card[data-atlas-event-id]");
    for (var i = 0; i < cards.length; i++) {
      var card = cards[i];
      var st = statuses[String(card.getAttribute("data-atlas-event-id"))];
      if (!st || card.getAttribute("data-atlas-live-applied")) continue;
      var word = WORDS[st] || "cancelled";
      card.setAttribute("data-atlas-live-applied", word);
      card.style.opacity = "0.55";
      var title = card.querySelector(".event-title");
      if (title) {
        title.style.textDecoration = "line-through";
        var badge = document.createElement("span");
        badge.className = "atlas-live-badge";
        badge.style.cssText = "display:inline-block;margin-left:8px;padding:1px 8px;border-radius:10px;" +
          "background:#7a1f1f;color:#fff;font-size:.75rem;font-weight:700;text-decoration:none";
        badge.textContent = word === "postponed" ? "Postponed" : "Cancelled";
        title.appendChild(badge);
      }
      disableTicketLinks(card);
    }
  }

  function apply(statuses) {
    if (!statuses) return;
    applyEventPage(statuses);
    applyCards(statuses);
  }

  function run() {
    if (!document.querySelector("[data-atlas-live-event], .event-card[data-atlas-event-id]")) return;
    fetchStatuses().then(apply).catch(function () { /* fail open */ });
  }

  global.AtlasLiveStatus = { apply: apply, fetchStatuses: fetchStatuses, apiBase: apiBase };

  if (typeof document !== "undefined") {
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", run);
    else run();
  }
})(typeof window !== "undefined" ? window : this);
