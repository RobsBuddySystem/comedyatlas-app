/*
 * COMEDY ATLAS — shared client helpers (site/comedy-atlas/atlas-common.js)
 *
 * Loaded by both index.html (hub) and city.html (per-city view). No build
 * step, no external CDN — plain script tag, same-origin fetch only.
 *
 * Data contract: data/comedy-atlas/upcoming_events.json + MANIFEST.json,
 * published by scripts/publish_atlas_data.py from the public_upcoming_events
 * view. That view is NOT city-scoped — it carries every city's approved
 * upcoming events, so both pages read the exact same file.
 *
 * Language policy (2026-07-19, Robert's decision, option (b) — docs/
 * atlas-ops/LANGUAGE_POLICY_ANALYSIS_2026-07-19.md): migration
 * 0102_language_label_not_gate dropped the view's old `language = 'en'`
 * publish gate. `language` is now a LABEL on every row, not a filter — the
 * data here can (and does) include real non-English shows and unconfirmed
 * (`language: null`) ones. Nothing is hidden here in atlas-common.js either;
 * `matchesLanguage`/`languageLabel`/`languageTag` below give every page a
 * shared all-languages default with optional explicit language filters,
 * never a silent drop.
 */
(function (global) {
  "use strict";

  var DATA_URL = "../data/comedy-atlas/upcoming_events.json";
  var MANIFEST_URL = "../data/comedy-atlas/MANIFEST.json";
  var CITIES_URL = "../data/comedy-atlas/cities.json";
  var FESTIVALS_URL = "../data/comedy-atlas/festivals.json";

  // 2026-09-23 P1 fix: this file is now loaded from TWO origins -- the
  // bare root homepage (site/root/index.html, served at "/") and the Atlas
  // hub/city pages (served under "/comedy-atlas/"). Every event/show link
  // this file builds used to be relative ("event/<slug>/"), which resolves
  // correctly against the page URL on /comedy-atlas/ but resolves to a
  // bare, unprefixed "/event/<slug>/" (a live 404) on the root homepage.
  // SITE_BASE makes every such link absolute-from-root so it is correct on
  // both origins.
  var SITE_BASE = "/comedy-atlas/";

  function escapeHtml(s) {
    if (s === null || s === undefined) return "";
    return String(s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  /* A show's time belongs to ITS OWN city, not to Paris.

     Bug this fixes (live until 2026-07-26): every date and time on the site
     was formatted with a hardcoded timeZone: "Europe/Paris". A Montreal show
     at 20:00 Sunday rendered as "Monday 02:00" — wrong time and wrong DAY —
     and London shows ran an hour late against their own titles. 2,007 London
     + 1,550 Toronto/Montreal events were affected; only Paris was right, by
     coincidence. upcoming_events.json ships each event's IANA `timezone`
     (migration 0125) plus a correctly-offset starts_at, so the zone is
     already in hand wherever an event is rendered.

     PARIS_TZ stays as the fallback for the rare row with no timezone, so
     behaviour there is unchanged rather than newly wrong in some other way. */
  var PARIS_TZ = "Europe/Paris";

  function eventZone(ev) {
    var tz = ev && ev.timezone;
    // Guard against a bad value reaching Intl (it throws a RangeError, which
    // would take out the whole listing render).
    if (typeof tz !== "string" || tz.indexOf("/") === -1) return PARIS_TZ;
    try {
      new Date().toLocaleString("en-GB", { timeZone: tz });
      return tz;
    } catch (e) {
      return PARIS_TZ;
    }
  }

  function fmtDayHeading(d, zone) {
    return d.toLocaleDateString("en-GB", {
      weekday: "long", day: "numeric", month: "long",
      timeZone: zone || PARIS_TZ
    });
  }

  function fmtTime(d, zone) {
    return d.toLocaleTimeString("en-GB", {
      hour: "2-digit", minute: "2-digit", timeZone: zone || PARIS_TZ
    });
  }

  // Price 0 always renders as "Free" — true both for Paris free open-mics
  // and for every Edinburgh Free Fringe / Laughing Horse show (donation
  // model, price_min = 0.00 in the data, never a real currency amount).
  //
  // 2026-07-18 (Chuck's editorial desk + daily-blog-build audit, "fans
  // can't tell what's free"): `is_free` (migration 0094 view column,
  // derived from event_instances.audience_payment_type — a SOURCED signal,
  // Eventbrite's own top-level is_free boolean, see pipeline/parse.py's
  // EventbriteApiEventsParser 1.3) is checked FIRST, before price_min/
  // price_max. Root cause this closes: a genuinely free Eventbrite show
  // (most of Paris's real organizers) never carried a $0 ticket_classes
  // entry at all, so price_min/price_max stayed NULL — indistinguishable
  // from "price unknown" — and this function returned null (no badge shown)
  // even though the show WAS free. is_free is a real, independent,
  // source-declared fact, not derived from price being absent.
  // 2026-10-17 (TRUST_AUDIT_2026-10-17): the homepage "tonight" list printed
  // "9.95 EUR". Mirror of scripts/seo_common.format_price: a known currency
  // renders as its symbol ("€9.95", "£5–10"), whole amounts drop the decimals,
  // an unknown currency falls back to "12 PLN".
  var CURRENCY_SYMBOL = { EUR: "€", GBP: "£", USD: "$", CAD: "CA$", AUD: "A$", NZD: "NZ$" };

  function fmtAmount(n) {
    var x = Number(n);
    if (!isFinite(x)) return String(n);
    return x === Math.round(x) ? String(Math.round(x)) : x.toFixed(2);
  }

  function fmtMoney(lo, hi, currency) {
    var cur = String(currency || "").trim().toUpperCase();
    var sym = CURRENCY_SYMBOL[cur];
    if (hi == null || Number(hi) === Number(lo)) {
      return sym ? sym + fmtAmount(lo) : fmtAmount(lo) + (cur ? " " + cur : "");
    }
    if (Number(lo) === 0) return "Free–" + (sym ? sym + fmtAmount(hi) : fmtAmount(hi) + (cur ? " " + cur : ""));
    return sym ? sym + fmtAmount(lo) + "–" + fmtAmount(hi)
               : fmtAmount(lo) + "–" + fmtAmount(hi) + (cur ? " " + cur : "");
  }

  function fmtPrice(ev) {
    if (ev.is_free === true) return "Free";
    if (ev.price_min == null && ev.price_max == null) return null;
    var lo = ev.price_min != null ? ev.price_min : ev.price_max;
    var hi = (ev.price_min != null && ev.price_max != null) ? ev.price_max : null;
    if (Number(lo) === 0 && (hi == null || Number(hi) === 0)) return "Free";
    return fmtMoney(lo, hi, ev.currency);
  }

  // Badge logic inverted 2026-07-19 (Robert: a blanket "Verified" pill on
  // every single row was never a real signal -- it rendered unconditionally
  // for anything that wasn't cancelled/sold out, so it claimed a confidence
  // level the data never actually carried). Default state now shows NOTHING;
  // a tag only appears where there's a genuine, documented reason for doubt.
  // Today that's `venue_name` missing -- an umbrella festival listing
  // (Edinburgh PBH/Laughing Horse) stands in an organizer name for a real
  // physical venue (see the data-gaps note in city.html's header comment),
  // so we can't vouch for the location the way we can for a venued show.
  function statusBadge(ev) {
    if (ev.status === "cancelled") return '<span class="badge cancelled">Cancelled</span>';
    if (ev.sold_out_status === "sold_out") return '<span class="badge soldout">Sold out</span>';
    if (!ev.venue_name) return '<span class="badge unverified">Unverified — check the ticket page</span>';
    return "";
  }

  // 2026-07-20 (Robert: "the site has no graphics or anything interesting"):
  // migration 0105 added `photo_url`/`photo_source_name` to
  // public_upcoming_events(_incl_improv), so upcoming_events.json now
  // carries a real, verified (pipeline.photos.url_exists -- never the
  // Laughing Horse listing page's onerror-masked-404 default) photo for
  // some rows. NULL-safe by construction: an event with no photo_url
  // returns "" here, so every card without a photo renders byte-identical
  // to before this feature -- same convention as
  // scripts/generate_entity_pages.py's render_event_thumb (mirrors it
  // exactly, just in JS for the client-rendered pages). No width/height
  // attributes for the same reason that function's docstring gives: this
  // schema has no intrinsic-dimension column for any photo, so the fixed
  // 64x64 CSS box (`.event-thumb`, `object-fit:cover`) is what actually
  // prevents layout shift, not a fabricated attribute. `onerror` removes
  // the element outright so a dead hotlinked third-party image (this repo
  // never rehosts photo bytes, see pipeline/photos.py) never leaves a
  // broken-icon glyph on the card.
  function eventThumbHtml(ev) {
    if (!ev.photo_url) return "";
    return '<img class="event-thumb" src="' + escapeHtml(ev.photo_url) + '" alt="" ' +
      'loading="lazy" onerror="this.remove()">';
  }

  // --- Language: a LABEL, not a gate (2026-07-19, option (b)) -------------
  // Replaces the old dropFrench() -- that function unconditionally REMOVED
  // every French-labeled row from every page's data before any filter even
  // ran, which is exactly the client-side mirror of the view-level gate
  // migration 0102 removed from the database. A real French/Italian/etc.
  // show is real, wanted data now; nothing in this file drops it. The
  // default EXPERIENCE stays English-first: matchesLanguage below is what
  // every page's filter calls, defaulting to "en" unless the visitor (or a
  // page that deliberately shows everything) asks for "all" or a specific
  // other code.
  var LANGUAGE_LABELS = {
    en: "English", fr: "Français", it: "Italiano", es: "Español",
    de: "Deutsch", nl: "Nederlands", pt: "Português", pl: "Polski",
    ca: "Català"
  };

  function languageLabel(code) {
    if (!code) return null;
    return LANGUAGE_LABELS[code] || (String(code).charAt(0).toUpperCase() + String(code).slice(1));
  }

  // 2026-10-03 (Robert): the Atlas lists EVERY show worldwide, so the DEFAULT is
  // all languages. lang: "" or "all" (the default) -> every language, including
  // unconfirmed (null); "en" -> English only; any other value -> exact code match.
  function matchesLanguage(ev, lang) {
    if (!lang || lang === "all") return true;
    if (lang === "en") return ev.language === "en";
    return ev.language === lang;
  }

  // Small badge, same idiom as statusBadge below — appears ONLY on a row
  // whose language is genuinely unconfirmed (null), never claims "English"
  // or any other value it doesn't have. A known non-English language is
  // shown as plain text in the card meta line (renderEventCards /
  // renderGroupedEventCards), not as a badge, to match the existing
  // "English" meta-text convention those functions already used.
  function languageTag(ev) {
    if (ev.language) return "";
    return '<span class="badge lang-unconfirmed">Language not confirmed</span>';
  }

  // --- Format derivation (Phase-3 listing-filtering-ux, 2026-07-14) -------
  // The canonical `genre` column is populated for a minority of rows today
  // (see docs/research/listing-filtering-ux-2026-07-14.md — Edinburgh export
  // is ~23% "standup", the rest "unknown"; this is a DATA GAP in the
  // upstream pipeline, not something this client-side code can fully close).
  // We derive a best-effort format from genre + title keywords so the format
  // filter/grid has real, non-fabricated buckets. Anything we can't place
  // goes in "unclassified" rather than being guessed into "Stand-up" —
  // never invent a fact the data doesn't support.
  var FORMAT_LABELS = {
    standup: "Stand-up",
    improv: "Improv",
    showcase: "Showcase",
    openmic: "Open Mic",
    sketch: "Sketch / Variety",
    unclassified: "Unclassified"
  };

  function deriveFormat(ev) {
    var title = (ev.title || "").toLowerCase();
    if (/\bopen mic\b/.test(title)) return "openmic";
    if (/\bimprov/.test(title)) return "improv";
    if (/\bshowcase\b/.test(title)) return "showcase";
    if (/\bsketch\b/.test(title)) return "sketch";
    if (ev.genre === "standup") return "standup";
    return "unclassified";
  }

  // --- Duration derivation (Phase 3b deliverable #6, 2026-07-17) ----------
  // event_instances.ends_at is real, source-parsed data (never a fabricated
  // default -- pipeline/parse.py leaves it NULL rather than guess a bad one)
  // and is populated for ~100% of upcoming rows today. BUT: for umbrella
  // festival listings where venue_name is null (Edinburgh PBH/Laughing Horse
  // -- the organizer's whole run stands in for a venue, see ev.is_festival/
  // groupFestivals below), starts_at/ends_at span
  // the ENTIRE announced run (verified: median ~90min for venued rows vs.
  // multi-day spans for umbrella rows) -- using that span as a per-show
  // duration would be actively misleading, not just imprecise. So duration
  // is derived ONLY for events with a real venue_name; umbrella rows return
  // null (excluded from the facet entirely, never bucketed into a wrong
  // guess) rather than fabricate a number the data doesn't support.
  var DURATION_LABELS = {
    under45: "Under 45 min",
    "45to90": "45–90 min",
    over90: "Over 90 min"
  };

  function deriveDurationBucket(ev) {
    if (!ev.venue_name) return null; // umbrella listing -- span is unreliable
    if (!ev.starts_at || !ev.ends_at) return null;
    var start = new Date(ev.starts_at);
    var end = new Date(ev.ends_at);
    if (isNaN(start.getTime()) || isNaN(end.getTime())) return null;
    var minutes = (end.getTime() - start.getTime()) / 60000;
    if (minutes <= 0) return null; // degenerate/equal timestamps -- unknown, not zero
    if (minutes <= 45) return "under45";
    if (minutes <= 90) return "45to90";
    return "over90";
  }

  // --- Time-bucket helpers --------------------------------------------
  // All bucketing is done against Europe/Paris wall-clock "now", matching
  // the existing day-heading convention in renderEventCards. This does NOT
  // correct the upstream offset quirk visible in some Edinburgh starts_at
  // values (data-quality issue, out of scope here) — it only keeps "today" /
  // "this weekend" consistent with what the page already renders.
  function parisNow() {
    var s = new Date().toLocaleString("en-US", { timeZone: "Europe/Paris" });
    return new Date(s);
  }

  function parisDateKey(d) {
    return d.toLocaleDateString("en-GB", { timeZone: "Europe/Paris" });
  }

  function parisHour(d) {
    return Number(d.toLocaleString("en-GB", { timeZone: "Europe/Paris", hour: "2-digit", hour12: false }));
  }

  // Returns { tonight: fn, weekend: fn, week: fn, day: fn(dateKey) } — each
  // fn(date) -> bool, evaluated against a fixed "now" so every card in one
  // render pass is judged against the same instant.
  function makeTimeBuckets(now) {
    now = now || parisNow();
    // Weekend = the Fri/Sat/Sun containing "now" if now is already Fri-Sun,
    // else the coming Fri-Sun. JS getDay(): 0=Sun..6=Sat.
    var dow = now.getDay();
    var daysToFriday = (5 - dow + 7) % 7; // 0 if today is already Friday
    if (dow === 6) daysToFriday = -1; // Saturday: weekend already started
    if (dow === 0) daysToFriday = -2; // Sunday: weekend already started
    var friStart = new Date(now.getTime());
    friStart.setDate(friStart.getDate() + daysToFriday);
    friStart.setHours(0, 0, 0, 0);
    var sunEnd = new Date(friStart.getTime());
    sunEnd.setDate(sunEnd.getDate() + 2);
    sunEnd.setHours(23, 59, 59, 999);

    var weekEnd = new Date(now.getTime());
    weekEnd.setDate(weekEnd.getDate() + 7);

    // "Tonight" cutoff (Robert, 2026-07-18): extends past midnight to 4am,
    // a standard nightlife-industry convention -- a show starting at 1am is
    // still "tonight" to a real visitor, not "tomorrow". Mirrors the exact
    // same anchor logic as apps/atlas_api/main.py's /shows/near default
    // window so the UI and API never disagree: if it's already past 4am,
    // tonight's window runs through 4am TOMORROW; if it's still before 4am,
    // tonight already started yesterday evening and its window closes at
    // 4am TODAY (no reset to a "new tonight" at midnight).
    var tonightCutoff = new Date(now.getTime());
    if (parisHour(now) < 4) {
      tonightCutoff.setHours(4, 0, 0, 0);
    } else {
      tonightCutoff.setDate(tonightCutoff.getDate() + 1);
      tonightCutoff.setHours(4, 0, 0, 0);
    }

    return {
      tonight: function (d) { return d.getTime() >= now.getTime() && d.getTime() < tonightCutoff.getTime(); },
      weekend: function (d) { return d.getTime() >= friStart.getTime() && d.getTime() <= sunEnd.getTime() && d.getTime() >= now.getTime(); },
      week: function (d) { return d.getTime() >= now.getTime() && d.getTime() <= weekEnd.getTime(); },
      day: function (d, dateKey) { return parisDateKey(d) === dateKey; },
      timeOfDay: function (d, bucket) {
        var h = parisHour(d);
        if (bucket === "morning") return h >= 4 && h < 12;
        if (bucket === "afternoon") return h >= 12 && h < 17;
        if (bucket === "evening") return h >= 17 && h < 21;
        if (bucket === "late") return h >= 21 || h < 4;
        return true;
      }
    };
  }

  /* Drop events whose start time has already passed.
   *
   * WHY THIS EXISTS (2026-07-29). upcoming_events.json is a SNAPSHOT. It is
   * correct when written and decays every minute afterwards, because "upcoming"
   * is a claim measured against the reader's clock, not against publish time.
   *
   * On 2026-07-29 the live homepage headlined "HAPPENING SOON — TUESDAY 28 JULY"
   * and listed four shows from the previous evening. Nothing was broken in the
   * usual sense: the database was right, the export was right when generated,
   * and the page rendered exactly what it was given. The file was simply six
   * hours old and nobody re-checked the time on the way in.
   *
   * Rows with a missing or unparseable start time are KEPT. A missing timestamp
   * is not evidence that a show is over, and silently deleting real listings is
   * the opposite failure and just as dishonest.
   */
  function dropExpired(rows, now) {
    var cutoff = (now || new Date()).getTime();
    return rows.filter(function (ev) {
      if (!ev || !ev.starts_at) return true;
      var t = new Date(ev.starts_at).getTime();
      if (isNaN(t)) return true;
      return t >= cutoff;
    });
  }

  /* Live cancellations -- the part of the listing that cannot wait for a release.
   *
   * WHY THIS EXISTS (2026-12-15). upcoming_events.json is rebuilt by the publish
   * pipeline (daily 07:30, plus a queue whose release gate takes ~30-60 minutes).
   * When a booker cancels a date the API knows at once (event_instances.status =
   * 'cancelled', via DELETE /booker/shows/{series}/occurrences/{event}) but this
   * static site went on listing -- and selling -- the show until the next
   * release. GET /public/cancelled-events is a tiny, public, read-only list of
   * ids (Cache-Control 60 s), so a cancellation reaches the page within about a
   * minute without a publish.
   *
   * FAIL OPEN, ALWAYS. The snapshot is the baseline truth for the page; the live
   * list only ever REMOVES rows. A slow, down, blocked or malformed endpoint
   * returns null and the snapshot is shown unchanged -- the opposite choice
   * (hiding everything until the API answers) would let an API outage blank the
   * whole public site. The wait is capped at LIVE_TIMEOUT_MS so a hung request
   * cannot delay first paint either.
   *
   * Same host mapping as atlas-auth.js: comedyatlas.app -> api.comedyatlas.app,
   * the API's own hosts -> same-origin, anything else (pariscomedy.com, previews)
   * -> atlas-api.pariscomedy.com. The API's CORS allow-list already names
   * comedyatlas.app, www.comedyatlas.app and pariscomedy.com.
   */
  var LIVE_TIMEOUT_MS = 2500;
  var LIVE_DAYS = 14;

  function liveApiBase() {
    var h = "";
    try { h = (typeof location !== "undefined" && location.hostname) || ""; } catch (e) { h = ""; }
    if (h === "atlas-api.pariscomedy.com" || h === "api.comedyatlas.app") return "";
    if (h === "comedyatlas.app" || h === "www.comedyatlas.app") return "https://api.comedyatlas.app";
    return "https://atlas-api.pariscomedy.com";
  }

  // -> Promise<{ [id: string]: "cancelled" | "postponed" } | null>; never rejects.
  function fetchLiveCancelled() {
    var timer = null;
    var ctl = (typeof AbortController !== "undefined") ? new AbortController() : null;
    var timeout = new Promise(function (resolve) {
      timer = setTimeout(function () {
        if (ctl) { try { ctl.abort(); } catch (e) { /* ignore */ } }
        resolve(null);
      }, LIVE_TIMEOUT_MS);
    });
    var request;
    try {
      request = fetch(liveApiBase() + "/public/cancelled-events?days=" + LIVE_DAYS,
        ctl ? { signal: ctl.signal } : {}).then(function (r) {
        if (!r.ok) return null;
        return r.json();
      }).then(function (doc) {
        if (!doc || !Array.isArray(doc.ids)) return null;
        var out = {};
        doc.ids.forEach(function (id) {
          var st = doc.statuses && doc.statuses[String(id)];
          out[String(id)] = st || "cancelled";
        });
        return out;
      }).catch(function () { return null; });
    } catch (e) {
      request = Promise.resolve(null);
    }
    return Promise.race([request, timeout]).then(function (v) {
      if (timer) clearTimeout(timer);
      return v;
    });
  }

  // Remove rows whose id the live list marks cancelled/postponed. null/empty = no-op.
  function dropCancelled(rows, live) {
    if (!live) return rows;
    return rows.filter(function (ev) {
      return !(ev && ev.id != null && Object.prototype.hasOwnProperty.call(live, String(ev.id)));
    });
  }

  function fetchEvents() {
    return fetch(DATA_URL, { cache: "no-store" }).then(function (r) {
      if (!r.ok) throw new Error("HTTP " + r.status);
      return r.json();
    }).then(function (data) {
      if (!Array.isArray(data)) throw new Error("unexpected payload shape");
      // 2026-07-19: no language filtering happens here any more (see the
      // module docstring) — every page decides its OWN default via
      // matchesLanguage, so a page that wants everything (or a specific
      // non-English default) isn't forced through an English-only fetch.
      //
      // 2026-07-29: expired rows ARE dropped here, for every page at once.
      // This is the right layer for it -- the file is re-fetched on every page
      // view, so filtering on arrival re-applies the truth test at the moment a
      // human is actually looking, however far behind the publish job has
      // fallen. It also corrects the derived counts ("N shows"), which were
      // being computed over expired rows.
      //
      // 2026-12-15: then the LIVE cancelled list is applied (see the block above
      // fetchEvents) so a date a booker just cancelled disappears from every
      // listing within ~a minute instead of at the next release.
      var rows = dropExpired(data);
      return fetchLiveCancelled().then(function (live) {
        return dropCancelled(rows, live);
      });
    });
  }

  function fetchManifest() {
    return fetch(MANIFEST_URL, { cache: "no-store" })
      .then(function (r) { if (!r.ok) throw new Error("no manifest"); return r.json(); })
      .catch(function () { return null; });
  }

  // Location filters (Phase 3b, 2026-07-18): cities.json carries every
  // known city's centroid lat/lon (117 rows today) -- published alongside
  // upcoming_events.json by the same publish_atlas_data.py, same MANIFEST.
  // Used for the "Near me" city-level fallback: venue coordinate coverage
  // is only ~64% overall (Paris ~complete; Berlin/London/Edinburgh mostly
  // missing -- see BUILD_STATE.md), so a per-VENUE distance check alone
  // would silently drop most shows in those cities even when the user is
  // obviously in the right city. Degrades to null (never throws) so a
  // fetch failure just disables city-level near-me fallback, not the page.
  function fetchCities() {
    return fetch(CITIES_URL, { cache: "no-store" })
      .then(function (r) { if (!r.ok) throw new Error("no cities"); return r.json(); })
      .catch(function () { return null; });
  }

  // festivals.json (published by the same publish_atlas_data.py run, from the
  // public_festivals view) is the ONLY complete list of festivals. The
  // upcoming_events feed can only ever reveal a festival whose ORGANIZER row
  // is linked to it AND has upcoming events on our calendar -- 5 of the 78
  // public festivals as of 2026-07-26. The other 73 are real, verified
  // records with a name, a description and an official website but no
  // programme here; they exist only in this file. Degrades to null (never
  // throws) so a fetch failure just means the homepage shows the
  // programme-bearing festivals and nothing else, rather than breaking.
  function fetchFestivals() {
    return fetch(FESTIVALS_URL, { cache: "no-store" })
      .then(function (r) { if (!r.ok) throw new Error("no festivals"); return r.json(); })
      .catch(function () { return null; });
  }

  // One row per FESTIVAL from festivals.json, keyed by slug. public_festivals
  // LEFT JOINs festival_editions, so a festival with several editions on
  // record appears once per edition -- keep the highest edition_year so no
  // surface ever mixes two editions' dates. Rows without a `slug` are dropped
  // entirely: with no slug there is no /comedy-atlas/festival/<slug>/ page to
  // link to, and deriving one from the name would produce a dead or
  // wrong-target link (festival slugs are assigned in the DB, migration 0127,
  // and can carry a disambiguating suffix on collision).
  function festivalsBySlug(festivalsJson) {
    var out = {};
    if (!Array.isArray(festivalsJson)) return out;
    festivalsJson.forEach(function (f) {
      if (!f || !f.slug) return;
      var prev = out[f.slug];
      if (!prev || (Number(f.edition_year) || 0) > (Number(prev.edition_year) || 0)) {
        out[f.slug] = f;
      }
    });
    return out;
  }

  // Haversine great-circle distance in km. Standard formula, no dependency.
  function distanceKm(lat1, lon1, lat2, lon2) {
    var R = 6371;
    var dLat = (lat2 - lat1) * Math.PI / 180;
    var dLon = (lon2 - lon1) * Math.PI / 180;
    var a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
      Math.sin(dLon / 2) * Math.sin(dLon / 2);
    var c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return R * c;
  }

  function setFreshness(dotEl, textEl, manifest) {
    if (!manifest || !manifest.generated_at) {
      textEl.textContent = "Freshness unknown.";
      dotEl.classList.add("stale");
      return;
    }
    var when = new Date(manifest.generated_at);
    if (isNaN(when.getTime())) {
      textEl.textContent = "Freshness unknown.";
      dotEl.classList.add("stale");
      return;
    }
    var ageHours = (Date.now() - when.getTime()) / 36e5;
    if (ageHours > 48) dotEl.classList.add("stale");
    textEl.textContent = "Data updated " + when.toLocaleString("en-GB", {
      timeZone: "Europe/Paris", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit"
    }) + " (Paris time).";
  }

  // citiesByName is an optional { "Riga": {country_name, country_iso2, ...}, ... }
  // lookup built from cities.json (fetchCities()). When present, each returned
  // entry carries `country` -- Robert's 2026-07-19 feedback ("I don't know
  // where Riga is") is honored by ALWAYS attaching the country when known,
  // not just for cities judged "not major": consistency beats a subjective
  // major-city list, and it costs nothing for the cities everyone already
  // recognizes (Paris, London).
  // A recurring show (a weekly night) is ONE show with many dated showtimes.
  // Counting raw rows made Montreal read "1282 shows" when it has ~39 (the
  // rest are that handful of nights expanded out to 2029). The honest,
  // more-useful count is UNIQUE shows: a recurring show's series slug, or
  // title+venue for a one-off. `count` is now unique shows; `showtimes`
  // keeps the raw instance count for anywhere that wants it.
  function showKey(ev) {
    return ev.show_series_slug ||
      ((ev.title || "") + "|" + (ev.venue_name || "") + "|" + (ev.city_name || ""));
  }

  function uniqueShowCount(events) {
    var seen = {};
    events.forEach(function (ev) { seen[showKey(ev)] = 1; });
    return Object.keys(seen).length;
  }

  function groupByCity(events, citiesByName) {
    var shows = {}, showtimes = {};
    events.forEach(function (ev) {
      var city = ev.city_name || "Unknown";
      showtimes[city] = (showtimes[city] || 0) + 1;
      if (!shows[city]) shows[city] = {};
      shows[city][showKey(ev)] = 1;
    });
    return Object.keys(shows).map(function (city) {
      var country = null;
      if (citiesByName && citiesByName[city]) {
        country = citiesByName[city].country_name || citiesByName[city].country_iso2 || null;
      }
      return { city: city, count: Object.keys(shows[city]).length,
               showtimes: showtimes[city], country: country };
    }).sort(function (a, b) { return b.count - a.count; });
  }

  // Builds a { cityName: cityRow } lookup from cities.json's array shape
  // (fetchCities()'s resolved value). Returns {} for null/non-array input
  // rather than throwing, so a fetch failure just means no country labels.
  function citiesByName(citiesArray) {
    var map = {};
    if (!Array.isArray(citiesArray)) return map;
    citiesArray.forEach(function (c) {
      if (c && c.name) map[c.name] = c;
    });
    return map;
  }

  // Data-driven (2026-07-25, replaces the old hardcoded FESTIVAL_ORGS name
  // array -- Robert's report: the homepage was silently capped at whatever
  // 2 orgs happened to be in that JS list while the real `festivals` table
  // grew to 144 rows, 76 of them public, completely disconnected from it).
  // `ev.is_festival` is a real column on public_upcoming_events (migration
  // 0121): EXISTS(SELECT 1 FROM festivals WHERE organization_id =
  // ev.organization_id AND visibility='public'), computed in the DB view
  // and shipped in upcoming_events.json -- no client-side name matching.
  //
  // `allFree` (2026-07-25): unlike the old 2-org set (both donation-model
  // Edinburgh free-fringe promoters), a real `festivals` row can be a
  // ticketed festival (e.g. Camden Fringe, price_min 5-18) -- an entry is
  // only flagged allFree when EVERY event counted has ev.is_free === true
  // (never inferred from a NULL/unconfirmed price), so festivalCard()
  // can show an honest "Free entry" tag instead of mislabeling a paid show.
  // `orgId`/`orgSlug` (2026-07-26): the organizer's id, and its real
  // organizations.slug straight from public_upcoming_events.organization_slug
  // (migration 0126). The slug is the ONLY authoritative way to build
  // /comedy-atlas/org/<slug>/, and the id is the only safe key for matching a
  // festival record to this group. NEVER slugify(organization_name) as a
  // substitute and never match festivals on a name string: two orgs can
  // slugify to the same value, and the page directory is written from the DB
  // column, so a guessed slug can resolve to the WRONG org's page or 404.
  // `orgSlug` stays null on a stale export predating 0126, which callers must
  // treat as "no org page to link to" rather than guessing one.
  //
  // `firstDate`/`lastDate` are the ISO DATE PORTIONS (YYYY-MM-DD) of the
  // earliest/latest starts_at in the group, found by STRING comparison.
  // Deliberately not new Date(): the exporter already re-expresses starts_at
  // in the event's OWN timezone (generate_public_exports.localize_event_times),
  // so parsing it into a Date and reformatting would re-render an Edinburgh
  // run date in the VISITOR's timezone and can shift it by a full day. That
  // is not hypothetical -- a hardcoded Europe/Paris put 3,500+ Montreal and
  // Toronto shows on the WRONG DAY live. Slicing the string keeps the
  // festival's own local run dates exactly as published.
  function groupFestivals(events) {
    var counts = {};
    events.forEach(function (ev) {
      if (!ev.is_festival) return;
      var key = ev.organization_name + "||" + (ev.city_name || "");
      if (!counts[key]) {
        counts[key] = {
          org: ev.organization_name, city: ev.city_name, count: 0, allFree: true,
          orgId: ev.organization_id || null,
          orgSlug: ev.organization_slug || null,
          firstDate: null, lastDate: null
        };
      }
      var entry = counts[key];
      entry.count += 1;
      if (ev.is_free !== true) entry.allFree = false;
      if (!entry.orgId && ev.organization_id) entry.orgId = ev.organization_id;
      if (!entry.orgSlug && ev.organization_slug) entry.orgSlug = ev.organization_slug;
      var day = ev.starts_at ? String(ev.starts_at).slice(0, 10) : null;
      if (day && /^\d{4}-\d{2}-\d{2}$/.test(day)) {
        if (!entry.firstDate || day < entry.firstDate) entry.firstDate = day;
        if (!entry.lastDate || day > entry.lastDate) entry.lastDate = day;
      }
    });
    return Object.keys(counts).map(function (k) { return counts[k]; })
      .sort(function (a, b) { return b.count - a.count; });
  }

  // "6 Aug 2026" / "3-30 Aug 2026" / "21 Oct - 13 Nov 2026" from the two
  // YYYY-MM-DD strings groupFestivals produces. Assembled from the string
  // parts by hand, never via new Date(), for the timezone reason documented
  // above. Returns "" unless BOTH ends are present and well-formed -- a
  // partial or malformed range is omitted rather than half-guessed.
  var MONTH_ABBR = ["Jan", "Feb", "Mar", "Apr", "May", "Jun",
                    "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

  function fmtDateRange(firstDate, lastDate) {
    var re = /^(\d{4})-(\d{2})-(\d{2})$/;
    var a = re.exec(firstDate || ""), b = re.exec(lastDate || "");
    if (!a || !b) return "";
    var y1 = a[1], m1 = MONTH_ABBR[Number(a[2]) - 1], d1 = String(Number(a[3]));
    var y2 = b[1], m2 = MONTH_ABBR[Number(b[2]) - 1], d2 = String(Number(b[3]));
    if (!m1 || !m2) return "";
    if (firstDate === lastDate) return d1 + " " + m1 + " " + y1;
    if (y1 !== y2) return d1 + " " + m1 + " " + y1 + " \u2013 " + d2 + " " + m2 + " " + y2;
    if (m1 !== m2) return d1 + " " + m1 + " \u2013 " + d2 + " " + m2 + " " + y2;
    return d1 + "\u2013" + d2 + " " + m2 + " " + y2;
  }

  // Groups already-filtered events into day-buckets in chronological order,
  // then returns the HTML for the shared event-card list markup. Used by
  // both the hub's "recently verified" strip (small N) and the full
  // per-city view (all matching events).
  //
  // opts (2026-07-19, Robert: "there needs to be a better way of organising
  // the shows" on the homepage strip, which mixed every city into one flat
  // list):
  //   showCityBadge -- prepend each card's meta row with a small city chip
  //     (homepage strip spans many cities; a per-city page already knows
  //     its own city and doesn't need this).
  //   maxPerDay -- cap how many cards render per day-group (the rest are
  //     simply not shown here, same "organization not redesign" spirit as
  //     the day grouping itself; full listings remain on /city/<slug>/).
  //   maxDays -- cap how many day-groups render at all.
  function renderEventCards(events, opts) {
    opts = opts || {};
    var withDates = events.map(function (ev) {
      return { ev: ev, d: new Date(ev.starts_at), tz: eventZone(ev) };
    }).filter(function (x) {
      return !isNaN(x.d.getTime());
    }).sort(function (a, b) { return a.d - b.d; });

    var groups = [];
    var lastKey = null;
    withDates.forEach(function (x) {
      // Group by the event's OWN local calendar day: a New York 19:00 show
      // belongs under its own Sunday, not under Paris's Monday.
      var key = x.d.toLocaleDateString("en-GB", { timeZone: x.tz });
      if (key !== lastKey) {
        groups.push({ key: key, day: x.d, tz: x.tz, items: [] });
        lastKey = key;
      }
      groups[groups.length - 1].items.push(x);
    });

    if (opts.maxDays) groups = groups.slice(0, opts.maxDays);

    var html = "";
    groups.forEach(function (g) {
      // Listing diversity (2026-07-19): when a day's items get capped by
      // maxPerDay (the homepage "Recently verified" strip caps at 3/day
      // across every city), pick which ones survive the cap via a
      // round-robin over venue/organizer FIRST -- otherwise a single busy
      // venue with several same-day shows fills the whole cap and a
      // different venue on the same day never appears. Seeded by the
      // day's own key so the pick is stable for that day. No-op when
      // maxPerDay isn't set (full per-city listings keep every item).
      var dayItems = opts.maxPerDay
        ? roundRobinByKey(g.items, function (x) {
            return x.ev.venue_name || x.ev.organization_name || "";
          }, g.key)
        : g.items;
      var items = opts.maxPerDay ? dayItems.slice(0, opts.maxPerDay) : dayItems;
      html += '<section class="day-group">';
      html += '<div class="day-heading">' + escapeHtml(fmtDayHeading(g.day, g.tz)) + '</div>';
      items.forEach(function (x) {
        var ev = x.ev;
        var venueBit = ev.venue_name ? escapeHtml(ev.venue_name) : null;
        var orgBit = ev.organization_name ? escapeHtml(ev.organization_name) : null;
        var price = fmtPrice(ev);
        var metaParts = [];
        if (opts.showCityBadge && ev.city_name) {
          metaParts.push('<span class="badge city-badge">' + escapeHtml(ev.city_name) + '</span>');
        }
        if (venueBit) metaParts.push(venueBit);
        if (orgBit && orgBit !== venueBit) metaParts.push(orgBit);
        if (ev.language && ev.language !== "en") metaParts.push(languageLabel(ev.language));
        if (price) metaParts.push(price);
        var meta = metaParts.join(' <span class="sep">·</span> ');

        // 2026-07-18, Robert (5th report of this exact bug class, this time
        // on the homepage "Recently verified" strip -- rendered by this
        // SAME function, since index.html calls A.renderEventCards too):
        // a listing card's ONLY destination is the event's own dedicated
        // page (spec/phase-3b-fan-experience.md's Standing rules #1). The
        // 2026-07-18-earlier fix added the title link but LEFT the
        // "Official tickets" exit button on the card as a "secondary
        // action" -- that was itself still a policy violation: the
        // Official-tickets link exists ONLY on the event's own page
        // (go.html's tracked choke point, reached from there), never on a
        // card, not even as a secondary control. No ticket link/button of
        // any kind on cards now -- matches scripts/generate_entity_pages.py's
        // related-events card (render_event_card), which has always done
        // this correctly (single link to /comedy-atlas/event/<slug>/, no
        // separate ticket exit). The whole card is the click target when a
        // slug exists (same <a class="place-card"> idiom this file's own
        // cityCard/festivalCard already use in index.html); a card with no
        // slug yet renders as a plain, non-clickable block rather than
        // fabricate a link or fall back to a raw ticket exit.
        var eventHref = ev.slug ? SITE_BASE + "event/" + encodeURIComponent(ev.slug) + "/" : null;
        var titleText = escapeHtml(ev.title || "Untitled show");
        var cardTag = eventHref ? "a" : "div";
        var cardHrefAttr = eventHref ? ' href="' + escapeHtml(eventHref) + '"' : "";

        html += "<" + cardTag + ' class="event-card"' + cardHrefAttr + ">";
        html += '  <div class="event-card-inner">';
        html += eventThumbHtml(ev);
        html += '  <div class="event-card-body">';
        html += '  <div class="event-top">';
        html += '    <div class="event-title">' + titleText + "</div>";
        html += '    <div class="event-time">' + escapeHtml(fmtTime(x.d, x.tz)) + "</div>";
        html += "  </div>";
        html += '  <div class="event-meta">' + meta + " " + statusBadge(ev) + languageTag(ev) + "</div>";
        html += "  </div>";
        html += "  </div>";
        html += "</" + cardTag + ">";
      });
      html += "</section>";
    });
    return html;
  }

  // --- Recurring-show grouping (Phase 3b refinement, 2026-07-18) ---------
  // A single show_series (the recurring show, e.g. "Laughing Spree Comedy")
  // can have dozens of individual event_instances (dated occurrences) live
  // at once -- confirmed live on Berlin's city page: 64 listed events, only
  // 10 distinct show titles, one show appearing as 21 separate full-width
  // duplicate cards with no grouping (BUILD_STATE.md frontend-audit finding,
  // 2026-07-17). Groups an already-filtered event list into one entry per
  // recurring show -- keyed by show_series_id (migration 0079/0086, already
  // present on public_upcoming_events / upcoming_events.json) when present,
  // falling back to organization_name+title when no series relationship
  // exists yet (e.g. some Edinburgh umbrella listings) so those rows still
  // consolidate with their own same-org/same-title duplicates rather than
  // silently skip grouping. Each group's member events are sorted
  // chronologically; groups themselves are sorted by their EARLIEST
  // upcoming occurrence -- a single-occurrence show sorts exactly where it
  // would have before this change.
  function groupEventsByShow(events) {
    var groups = {};
    var order = [];
    events.forEach(function (ev) {
      var key = ev.show_series_id != null
        ? "series:" + ev.show_series_id
        : "orgtitle:" + (ev.organization_name || "") + "||" + (ev.title || "");
      if (!groups[key]) {
        groups[key] = {
          key: key,
          title: ev.show_series_name || ev.title || "Untitled show",
          events: []
        };
        order.push(key);
      }
      groups[key].events.push(ev);
    });
    var result = order.map(function (key) { return groups[key]; });
    result.forEach(function (g) {
      g.events.sort(function (a, b) { return new Date(a.starts_at) - new Date(b.starts_at); });
      g.earliest = new Date(g.events[0].starts_at);
    });
    result.sort(function (a, b) { return a.earliest - b.earliest; });
    return result;
  }

  // --- Listing diversity / fair interleaving (2026-07-19) ----------------
  // Robert: "JK Comedy Club Soho has the only visibility for London --
  // there needs to be a way to show other venues/shows." Verified live
  // against exports/upcoming_events.json before writing this: London has
  // 1010 upcoming rows across only 47 distinct show_series, and JK Comedy
  // Club's three rooms (Leicester Square/Soho/Covent Garden) account for
  // 44 of those 47 groups -- the other 3 groups (Comedy Carnival Covent
  // Garden, x1; The Comedy Store, x1) are real, live, ticketable shows
  // that a strict "earliest date first" sort (groupEventsByShow's own
  // ordering) buries: Comedy Carnival's earliest occurrence sorts behind
  // ~17 JK groups, and The Comedy Store's two rows are the LAST two of
  // 47 by date (October, months out) -- so a plain chronological list's
  // first 12+ cards are 100% JK regardless of page size.
  //
  // A per-calendar-day round-robin (bucket by day, diversify within each
  // bucket) was tried first and rejected: verified against the same real
  // data that most individual days in this dataset only ever have ONE
  // distinct venue's shows on them (e.g. Sunday is JK Covent Garden only,
  // Tuesday is JK Soho only) -- diversifying WITHIN a single-venue day
  // bucket is a no-op, so that approach would never have surfaced Comedy
  // Carnival or The Comedy Store at all. What actually works, verified
  // against this same data: a GLOBAL round-robin across organizer/venue
  // queues (each queue internally still date-ascending), so every
  // distinct venue gets a turn before any one venue gets a second card --
  // round 1 alone guarantees all 5 London venues appear somewhere in the
  // first 5 cards, comfortably inside "first 12".
  //
  // Deterministic, never Math.random (repo convention -- reproducible
  // output for tests and for two visitors loading the same page the same
  // day): `seed` rotates WHICH venue leads the rotation, string-hashed so
  // it changes from one calendar day to the next (per Robert's "stable
  // per day" ask -- a venue that led yesterday doesn't necessarily lead
  // today) but is byte-identical for every request on the same day.
  function _seedOffset(seed, modulus) {
    if (!seed || modulus <= 1) return 0;
    var h = 0;
    for (var i = 0; i < seed.length; i++) {
      h = (h * 31 + seed.charCodeAt(i)) >>> 0;
    }
    return h % modulus;
  }

  // Generic building block: stable round-robin over `items`, keyed by
  // keyFn(item) -- preserves each key's own relative order (its queue is
  // just a filter of the original array, in original order), only the
  // INTERLEAVING across keys is reordered. `seed` (any string) picks a
  // deterministic starting key so repeated calls with the same seed
  // produce byte-identical output (tests rely on this), and different
  // seeds (e.g. a different calendar day) rotate which key leads.
  function roundRobinByKey(items, keyFn, seed) {
    var order = [];
    var buckets = {};
    items.forEach(function (it) {
      var k = keyFn(it) || "";
      if (!Object.prototype.hasOwnProperty.call(buckets, k)) {
        buckets[k] = [];
        order.push(k);
      }
      buckets[k].push(it);
    });
    if (order.length <= 1) return items.slice();

    var offset = _seedOffset(seed, order.length);
    var rotated = order.slice(offset).concat(order.slice(0, offset));

    var result = [];
    var remaining = items.length;
    while (remaining > 0) {
      for (var i = 0; i < rotated.length; i++) {
        var bucket = buckets[rotated[i]];
        if (bucket.length) {
          result.push(bucket.shift());
          remaining -= 1;
        }
      }
    }
    return result;
  }

  // Applies roundRobinByKey to groupEventsByShow()'s output specifically --
  // key = venue_name, falling back to organization_name (same convention
  // as city.html's own venueKey()), then the group's own key so a group
  // with neither still gets its own bucket rather than colliding with
  // every other unattributed group into one giant "" bucket.
  function interleaveGroupsByVenue(groups, seed) {
    return roundRobinByKey(groups, function (g) {
      var primary = g.events[0];
      return primary.venue_name || primary.organization_name || g.key;
    }, seed);
  }

  // Renders groupEventsByShow()'s output: one card per show, its earliest
  // occurrence's venue/price/language as the card's headline meta, and a
  // compact date list (first 3 dates inline, the rest behind a native
  // <details> disclosure) instead of N duplicate cards. Single-occurrence
  // groups render exactly like the old renderEventCards per-event card
  // (title, date/time, meta, ticket link) -- only a genuinely recurring
  // show gets the date-list treatment.
  var GROUPED_VISIBLE_DATES = 3;

  function renderGroupedEventCards(groups) {
    var html = "";
    groups.forEach(function (g) {
      var primary = g.events[0];
      var venueBit = primary.venue_name ? escapeHtml(primary.venue_name) : null;
      var orgBit = primary.organization_name ? escapeHtml(primary.organization_name) : null;
      var price = fmtPrice(primary);
      var metaParts = [];
      if (venueBit) metaParts.push(venueBit);
      if (orgBit && orgBit !== venueBit) metaParts.push(orgBit);
      if (primary.language && primary.language !== "en") metaParts.push(languageLabel(primary.language));
      if (price) metaParts.push(price);
      var meta = metaParts.join(' <span class="sep">·</span> ');

      // 2026-07-18: the group's title links to the SHOW's own page
      // (public_upcoming_events.show_series_slug, migration 0090) when a
      // real show identity exists -- added specifically because the
      // 692-show backfill earlier today created 711 real show pages that
      // were technically live but never actually reachable by browsing
      // the site (Robert: "did you put that on the site so people can
      // see it?" -- the honest answer was no, this was the missing
      // link). Falls back to the earliest occurrence's own event page
      // for any group that hasn't been linked to a show_series yet
      // (matches renderEventCards' per-event fallback), so a recurring
      // show is never a click-straight-to-tickets dead end at any level
      // either way.
      var groupHref = primary.show_series_slug
        ? SITE_BASE + "show/" + encodeURIComponent(primary.show_series_slug) + "/"
        : (primary.slug ? SITE_BASE + "event/" + encodeURIComponent(primary.slug) + "/" : null);
      var groupTitleHtml = escapeHtml(g.title);
      if (groupHref) {
        groupTitleHtml = '<a class="event-title-link" href="' + escapeHtml(groupHref) + '">' + groupTitleHtml + "</a>";
      }

      html += '<article class="event-card">';
      html += '  <div class="event-card-inner">';
      html += eventThumbHtml(primary);
      html += '  <div class="event-card-body">';
      html += '  <div class="event-top">';
      html += '    <div class="event-title">' + groupTitleHtml + "</div>";
      if (g.events.length > 1) {
        html += '    <div class="event-date-count">' + g.events.length + " dates</div>";
      } else {
        // `primary` is this group's own representative event, so its
        // timezone is the right one for the single-date case.
        html += '    <div class="event-time">' + escapeHtml(fmtTime(g.earliest, eventZone(primary))) + "</div>";
      }
      html += "  </div>";
      html += '  <div class="event-meta">' + meta + " " + statusBadge(primary) + languageTag(primary) + "</div>";

      if (g.events.length > 1) {
        var visible = g.events.slice(0, GROUPED_VISIBLE_DATES);
        var rest = g.events.slice(GROUPED_VISIBLE_DATES);
        html += _datesListHtml(visible);
        if (rest.length) {
          html += '  <details class="more-dates">';
          html += '    <summary>+' + rest.length + " more date" + (rest.length === 1 ? "" : "s") + "</summary>";
          html += _datesListHtml(rest);
          html += "  </details>";
        }
      }

      // 2026-07-18: no card-level ticket exit here either (same standing
      // rule as renderEventCards above) -- the group's own title link
      // (and, for a multi-date group, each date's own link) already route
      // to that show/event's dedicated page; the Official-tickets button
      // belongs exclusively there.
      html += "  </div>";
      html += "  </div>";
      html += "</article>";
    });
    return html;
  }

  function _datesListHtml(evs) {
    var html = '<ul class="event-dates">';
    evs.forEach(function (ev) {
      var d = new Date(ev.starts_at);
      var zone = eventZone(ev);
      var label = escapeHtml(fmtDayHeading(d, zone)) + ", " + escapeHtml(fmtTime(d, zone));
      var href = ev.slug ? SITE_BASE + "event/" + encodeURIComponent(ev.slug) + "/" : null;
      html += "<li>" + (href
        ? '<a class="event-date-link" href="' + escapeHtml(href) + '">' + label + "</a>"
        : label);
      if (ev.status === "cancelled" || ev.sold_out_status === "sold_out") {
        html += " " + statusBadge(ev);
      }
      html += "</li>";
    });
    html += "</ul>";
    return html;
  }

  global.AtlasCommon = {
    DATA_URL: DATA_URL,
    MANIFEST_URL: MANIFEST_URL,
    // Exported so any page that loads events by another route can apply the
    // same freshness rule, and so it is directly testable.
    dropExpired: dropExpired,
    dropCancelled: dropCancelled,
    fetchLiveCancelled: fetchLiveCancelled,
    escapeHtml: escapeHtml,
    fmtDayHeading: fmtDayHeading,
    fmtTime: fmtTime,
    eventZone: eventZone,
    fmtPrice: fmtPrice,
    fmtMoney: fmtMoney,
    statusBadge: statusBadge,
    LANGUAGE_LABELS: LANGUAGE_LABELS,
    languageLabel: languageLabel,
    matchesLanguage: matchesLanguage,
    languageTag: languageTag,
    fetchEvents: fetchEvents,
    fetchManifest: fetchManifest,
    fetchCities: fetchCities,
    fetchFestivals: fetchFestivals,
    festivalsBySlug: festivalsBySlug,
    fmtDateRange: fmtDateRange,
    distanceKm: distanceKm,
    setFreshness: setFreshness,
    groupByCity: groupByCity,
    uniqueShowCount: uniqueShowCount,
    citiesByName: citiesByName,
    groupFestivals: groupFestivals,
    renderEventCards: renderEventCards,
    groupEventsByShow: groupEventsByShow,
    renderGroupedEventCards: renderGroupedEventCards,
    roundRobinByKey: roundRobinByKey,
    interleaveGroupsByVenue: interleaveGroupsByVenue,
    FORMAT_LABELS: FORMAT_LABELS,
    deriveFormat: deriveFormat,
    DURATION_LABELS: DURATION_LABELS,
    deriveDurationBucket: deriveDurationBucket,
    parisNow: parisNow,
    parisDateKey: parisDateKey,
    makeTimeBuckets: makeTimeBuckets
  };
})(window);
