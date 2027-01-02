/*
 * COMEDY ATLAS — Comedy Calendar search/filter bar
 * (site/comedy-atlas/atlas-calendar-filter.js)
 *
 * Robert, 2026-09-13, verbatim: "why doesnt the Comedy Calendar still have
 * no search bars for the cities, or times". The day pages
 * (scripts/generate_calendar_pages.py) and the /comedy-atlas/calendar/
 * index page list every real show/day, grouped and counted -- honest,
 * complete, and crawlable with zero JavaScript. This module is the
 * PROGRESSIVE ENHANCEMENT layer on top: a city type-ahead, a time-of-day
 * filter, date navigation that preserves both, live counts, and a
 * "no shows match" state. It never changes what the server rendered; it
 * only shows/hides what is already there and rewrites already-real hrefs'
 * query strings.
 *
 * THE FILTER BAR ITSELF STARTS `hidden` (see generate_calendar_pages.py's
 * _filter_bar_html): a visitor with JS disabled or blocked gets the plain,
 * fully-functional page exactly as before this feature (no dead controls
 * that look interactive but do nothing). This module's very first job on
 * every page it runs on is to un-hide it.
 *
 * Two page shapes this same file drives (detected, never guessed, by DOM
 * markers already in the generated HTML):
 *   - a day page:   `[data-cal-city]` sections of `.cal-event-row`s, each
 *                    carrying `data-start-hour` (generator-stamped, see
 *                    generate_calendar_pages.py's _local_start_hour --
 *                    NEVER parsed from display text here).
 *   - the calendar
 *     index page:   `#cal-index-day-list` of `[data-cal-index-link]`
 *                    anchors, one per day, no per-event data to filter --
 *                    filter selections there only rewrite each day link's
 *                    own query string so the chosen city/time carries
 *                    through to whichever day the visitor opens.
 *
 * City suggestions (ARIA 1.2 combobox/listbox pattern): first the cities
 * actually present on THIS page (instant, no network), then -- once the
 * visitor has actually focused/typed, never eagerly -- every COMEDY ATLAS
 * city, fetched from the same public export atlas-common.js's fetchCities()
 * already reads (root-absolute /data/comedy-atlas/cities.json -- see
 * seo_common.ANALYTICS_INCLUDE_HTML's own comment on why a *relative* path
 * is wrong two directory levels deep under comedy-atlas/, which is exactly
 * where calendar/YYYY-MM-DD/ pages live).
 */
(function (global) {
  "use strict";

  /* Escape a city name before it lands in innerHTML (attribute AND text).
     Added at integration (Opus, 2026-09-13): the first version escaped only
     quotes in the attribute and nothing in the text node. */
  function escHtml(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  var CITIES_URL = "/data/comedy-atlas/cities.json";

  // ---- pure helpers (unit-tested directly via node --test, no DOM) -------

  /* Accent-stripped, lowercased text for a case/accent-insensitive compare
   * -- same normalization family as scripts/seo_common.py's slugify(),
   * applied client-side instead of server-side. */
  function normalizeForMatch(s) {
    if (s === null || s === undefined) return "";
    var str = String(s).toLowerCase();
    if (typeof str.normalize === "function") {
      // Strip combining diacritical marks (U+0300-U+036F) left behind by
      // NFKD decomposition -- "é" -> "e" + U+0301, "é".normalize("NFKD")
      // splits it into two code points, this removes the second.
      str = str.normalize("NFKD").replace(/[̀-ͯ]/g, "");
    }
    return str;
  }

  /* True if `query` matches `cityName` at a WORD START -- "par" matches
   * "Paris" and "New York" (the "Y" in New York), never a mid-word
   * substring like "yor" matching "New York" only by accident of "or"
   * appearing inside "York" -- word-start matching is what the work order
   * asks for ("Lon" -> London, "par" -> Paris"). Empty query matches
   * everything (no filter typed yet). */
  function cityMatches(query, cityName) {
    var q = normalizeForMatch(query).trim();
    if (!q) return true;
    var name = normalizeForMatch(cityName);
    var words = name.split(/[^a-z0-9]+/).filter(Boolean);
    for (var i = 0; i < words.length; i++) {
      if (words[i].indexOf(q) === 0) return true;
    }
    return false;
  }

  /* Any/Afternoon/Evening/Late bucket for a LOCAL start hour (0-23,
   * generator-stamped `data-start-hour` -- see this module's own docstring
   * and generate_calendar_pages.py's _local_start_hour). Returns null for a
   * missing/invalid hour -- callers must treat "unknown time" as always
   * visible, never silently drop a real show for lack of a time. */
  function timeBucket(hour) {
    if (hour === null || hour === undefined || hour === "" || isNaN(hour)) return null;
    var h = Number(hour);
    if (h < 0 || h > 23) return null;
    if (h < 17) return "afternoon";
    if (h < 21) return "evening";
    return "late";
  }

  /* True if a row with LOCAL start hour `hour` should be visible under
   * time-of-day filter `filterValue` ("any"/"afternoon"/"evening"/"late").
   * A row with no derivable hour is NEVER hidden by this filter -- an
   * honest "unknown" beats a guessed exclusion (same convention every
   * other date/time helper in this codebase follows, see seo_common.py). */
  function matchesTimeFilter(hour, filterValue) {
    if (!filterValue || filterValue === "any") return true;
    var bucket = timeBucket(hour);
    if (bucket === null) return true;
    return bucket === filterValue;
  }

  /* Language/price filters (2026-11-07). Same URL-param names city.html
   * already uses ("lang", "price") so links are interchangeable. Defaults
   * are "all" -- the Atlas catalogue rule is that every language shows by
   * default; language is a label, never a gate. A null/empty language is
   * "unconfirmed" and is only ever hidden when the visitor explicitly picks
   * a specific language or "unconfirmed" themselves. */
  function languageKey(lang) {
    var l = (lang == null ? "" : String(lang)).trim().toLowerCase();
    return l || "unconfirmed";
  }

  function matchesLanguageFilter(rowLang, filterValue) {
    if (!filterValue || filterValue === "all") return true;
    return languageKey(rowLang) === String(filterValue).toLowerCase();
  }

  /* "free" / "paid" / "unknown" -- mirrors atlas-common.js fmtPrice and
   * generate_calendar_pages.price_kind: is_free is a declared fact; a 0
   * price is free; no price fields at all is unknown (never guessed). */
  function priceKind(ev) {
    ev = ev || {};
    if (ev.is_free === true) return "free";
    var vals = [ev.price_min, ev.price_max].filter(function (v) {
      return v !== null && v !== undefined && v !== "" && isFinite(Number(v));
    }).map(Number);
    if (!vals.length) return "unknown";
    return Math.max.apply(null, vals) === 0 ? "free" : "paid";
  }

  function matchesPriceFilter(rowPrice, filterValue) {
    if (!filterValue || filterValue === "all") return true;
    return (rowPrice || "unknown") === filterValue;
  }

  var VALID_PRICE = ["all", "free", "paid", "unknown"];

  /* Builds "?city=X&time=Y" (time omitted when "any"/absent) -- the single
   * shared query-string shape every rewritten href on this page uses, so a
   * link built by one code path is always readable by another. */
  function buildQueryString(filters) {
    filters = filters || {};
    var qs = new URLSearchParams();
    if (filters.city) qs.set("city", filters.city);
    if (filters.time && filters.time !== "any") qs.set("time", filters.time);
    if (filters.lang && filters.lang !== "all") qs.set("lang", filters.lang);
    if (filters.price && filters.price !== "all") qs.set("price", filters.price);
    var s = qs.toString();
    return s ? "?" + s : "";
  }

  /* Rewrites `href`'s query string to `filters`, keeping its path
   * untouched (works whether `href` already has a query string or not,
   * and whether it's absolute or root-relative). */
  function withFilters(href, filters) {
    var qIndex = href.indexOf("?");
    var path = qIndex === -1 ? href : href.slice(0, qIndex);
    return path + buildQueryString(filters);
  }

  /* Reads {city, time} off a location.search string (or a URLSearchParams-
   * compatible value) -- the exact shape buildQueryString/withFilters
   * produce, read back on page load so a visitor arriving via a ?city=
   * link (city.html's mini-calendar, an emailed link, a bookmark) sees the
   * filter bar already reflecting it. */
  function parseFilters(search) {
    var qs = new URLSearchParams(search || "");
    return {
      city: qs.get("city") || "",
      time: qs.get("time") || "any",
      lang: (qs.get("lang") || "all").toLowerCase(),
      price: VALID_PRICE.indexOf(qs.get("price")) === -1 ? "all" : qs.get("price")
    };
  }

  // ---- "Earlier today" (2027-01-02) --------------------------------------
  // A day page is "current" for a show when its day is today for the VISITOR
  // or in the show's city (before 04:00 it is still the previous day). On a
  // current page, a show that really started more than 30 minutes ago goes
  // into one closed fold at the end. The start is the card's time read in the
  // show's city zone (cities.json). Unknown time or zone = the show stays put.
  var EARLIER_AFTER_MIN = 30;
  var MONTHS = { Jan: 1, Feb: 2, Mar: 3, Apr: 4, May: 5, Jun: 6,
                 Jul: 7, Aug: 8, Sep: 9, Oct: 10, Nov: 11, Dec: 12 };

  /* "Sat, Jan 2 2027 · 19:00" -> local wall clock in minutes, else null. */
  function parseCardTime(text) {
    var m = /^\s*[A-Za-z]{3}, ([A-Za-z]{3}) (\d{1,2}) (\d{4}) \u00b7 (\d{1,2}):(\d{2})\s*$/.exec(text || "");
    if (!m || !MONTHS[m[1]]) return null;
    return Date.UTC(+m[3], MONTHS[m[1]] - 1, +m[2], +m[4], +m[5]) / 60000;
  }

  /* The same wall-clock minutes for the instant `date` in zone `tz`. */
  function wallMinutes(date, tz) {
    if (!tz) return null;
    try {
      var p = {};
      new Intl.DateTimeFormat("en-US", {
        timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit",
        day: "2-digit", hour: "2-digit", minute: "2-digit"
      }).formatToParts(date).forEach(function (x) { p[x.type] = x.value; });
      return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute) / 60000;
    } catch (e) { return null; }
  }

  /* The calendar's day for a wall clock (calendar_day_key in the generator:
   * before 04:00 it is still the previous day). */
  function calendarDay(wall) {
    return new Date((wall - 240) * 60000).toISOString().slice(0, 10);
  }

  /* pageDay is "YYYY-MM-DD". */
  function isEarlierToday(pageDay, cardText, tz, now) {
    var start = parseCardTime(cardText);
    var city = wallMinutes(now, tz);
    if (start === null || city === null) return false;
    var visitor = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate(),
                           now.getHours(), now.getMinutes()) / 60000;
    if (pageDay !== calendarDay(visitor) && pageDay !== calendarDay(city)) return false;
    // the real instant of that local time: take the zone's offset off it
    var instant = start - (wallMinutes(new Date(start * 60000), tz) - start);
    instant = start - (wallMinutes(new Date(instant * 60000), tz) - instant);
    return now.getTime() / 60000 - instant > EARLIER_AFTER_MIN;
  }

  /* City name -> time zone; a name shared by two zones is left unknown. */
  function zonesByCity(rows) {
    var zones = Object.create(null);
    (rows || []).forEach(function (r) {
      if (!r || !r.name) return;
      var tz = r.timezone || null;
      zones[r.name] = (r.name in zones && zones[r.name] !== tz) ? null : tz;
    });
    return zones;
  }

  var AtlasCalendarFilter = {
    parseCardTime: parseCardTime,
    isEarlierToday: isEarlierToday,
    zonesByCity: zonesByCity,
    normalizeForMatch: normalizeForMatch,
    cityMatches: cityMatches,
    timeBucket: timeBucket,
    matchesTimeFilter: matchesTimeFilter,
    languageKey: languageKey,
    matchesLanguageFilter: matchesLanguageFilter,
    priceKind: priceKind,
    matchesPriceFilter: matchesPriceFilter,
    buildQueryString: buildQueryString,
    withFilters: withFilters,
    parseFilters: parseFilters
  };

  // ---- DOM wiring (exercised by Playwright, not node --test) -------------

  if (typeof document !== "undefined") {
    var state = { city: "", time: "any", lang: "all", price: "all", activeIndex: -1, suggestions: [] };
    var citiesPromise = null;

    function fetchCityRows() {
      if (citiesPromise) return citiesPromise;
      citiesPromise = fetch(CITIES_URL, { credentials: "omit" })
        .then(function (r) { return r.ok ? r.json() : []; })
        .catch(function () { return []; });
      return citiesPromise;
    }

    function fetchAllCityNames() {
      return fetchCityRows().then(function (rows) {
        return (rows || [])
          .map(function (r) { return r && r.name; })
          .filter(Boolean);
      });
    }

    function countLabel(n) { return n + (n === 1 ? " show" : " shows"); }

    // City zones are kept for a week, so a returning visitor's page folds at
    // once instead of jumping when cities.json arrives.
    var ZONES_KEY = "atlas_city_zones";
    var ZONES_MAX_AGE = 7 * 86400000;

    function readZones(now) {
      try {
        var kept = JSON.parse(window.localStorage.getItem(ZONES_KEY));
        // either way round: a device clock set back a little keeps the copy
        return Math.abs(now - kept.t) < ZONES_MAX_AGE && kept.zones ? kept : null;
      } catch (e) { return null; }
    }

    function saveZones(zones, names, now) {
      try {
        var old = readZones(now);
        var keep = {};
        Object.keys(old ? old.zones : {}).concat(names).forEach(function (n) {
          keep[n] = zones[n] || null;
        });
        window.localStorage.setItem(ZONES_KEY, JSON.stringify({ t: now, zones: keep }));
      } catch (e) { /* storage full or blocked: fetch again next time */ }
    }

    /* The kept zones, only if they answer for every city on this page. */
    function keptZones(names, now) {
      var kept = readZones(now);
      if (!kept) return null;
      for (var i = 0; i < names.length; i++) {
        if (!Object.prototype.hasOwnProperty.call(kept.zones, names[i])) return null;
      }
      return kept.zones;
    }

    var CSS =
      ".cal-earlier{margin:28px 0 0;border-top:1px solid var(--border)}" +
      ".cal-earlier>summary{cursor:pointer;min-height:44px;padding:14px 0;font-weight:700;color:var(--muted)}" +
      ".cal-done{margin:24px 0 0;font-weight:700}" +
      ".cal-done a{display:inline-block;padding:12px 0;color:var(--purple-light);text-decoration:underline}" +
      "@media(max-width:480px){" +
        "#cal-filterbar:not([hidden]){display:flex;flex-direction:row;flex-wrap:nowrap;align-items:flex-start;" +
          "gap:10px;overflow-x:auto;-webkit-overflow-scrolling:touch}" +
        "#cal-filterbar>div{flex:0 0 150px;min-width:150px}" +
        "#cal-filterbar>.cal-city-combo{flex-basis:180px}" +
        // in the sideways row a floating list would be cut off: let it open in place
        "#cal-filterbar #cal-city-listbox{position:static}" +
      "}";

    function injectCss() {
      var st = document.createElement("style");
      st.textContent = CSS;
      document.head.appendChild(st);
    }

    /* Moves the shows already started into <details id="cal-earlier">. */
    function foldEarlier(pageDay, zones, now) {
      var sections = Array.prototype.slice.call(document.querySelectorAll("section[data-cal-city]"));
      var fold = null;
      var last = sections[sections.length - 1];
      var parent = last && last.parentNode;
      var after = last && last.nextSibling;
      sections.forEach(function (section) {
        var city = section.getAttribute("data-cal-city") || "";
        var gone = Array.prototype.filter.call(section.querySelectorAll(".cal-event-row"), function (row) {
          var t = row.querySelector(".event-time");
          return !!t && isEarlierToday(pageDay, t.textContent, zones[city], now);
        });
        if (!gone.length) return;
        if (!fold) {
          fold = document.createElement("details");
          fold.className = "cal-earlier";
          fold.id = "cal-earlier";
          fold.appendChild(document.createElement("summary"));
        }
        var copy = document.createElement("section");
        copy.setAttribute("data-cal-city", city);
        var h = document.createElement("h2");
        h.className = "cal-city-heading";
        copy.appendChild(h);
        gone.forEach(function (row) { copy.appendChild(row); });
        fold.appendChild(copy);
      });
      if (fold) parent.insertBefore(fold, after);
      return !!fold;
    }

    function onPageCityNames() {
      // Day pages only -- see this module's own docstring: the calendar
      // index page carries no per-event `[data-cal-city]` markup at all,
      // so this always returns [] there and the combobox falls back
      // straight to the fetched all-Atlas-cities list.
      var seen = {};
      var names = [];
      document.querySelectorAll("[data-cal-city]").forEach(function (el) {
        var name = el.getAttribute("data-cal-city");
        if (name && !seen[name]) { seen[name] = true; names.push(name); }
      });
      return names.sort();
    }

    function init() {
      var bar = document.getElementById("cal-filterbar");
      if (!bar) return;
      bar.hidden = false;

      var cityInput = document.getElementById("cal-city-input");
      var cityClear = document.getElementById("cal-city-clear");
      var listbox = document.getElementById("cal-city-listbox");
      var timeSelect = document.getElementById("cal-time-select");
      var langSelect = document.getElementById("cal-lang-select");
      var priceSelect = document.getElementById("cal-price-select");
      var dateInput = document.getElementById("cal-date-input");
      var nomatch = document.getElementById("cal-nomatch");
      var clearFiltersBtn = document.getElementById("cal-clear-filters");

      var isIndexPage = !!document.getElementById("cal-index-day-list");

      // ?city= arrives from all kinds of places (an emailed link, a hand-
      // typed URL, city.html's own mini-calendar) and its casing can't be
      // relied on to match this page's exact city_name string ("?city=paris"
      // must still preselect "Paris") -- resolve it case/accent-insensitively
      // against the cities actually on THIS page before adopting it as the
      // filter value. A day with no matching city keeps the raw value
      // (an honest "0 shows match", never a silent no-op).
      function resolveCityCasing(raw) {
        if (!raw) return "";
        var names = onPageCityNames();
        for (var i = 0; i < names.length; i++) {
          if (normalizeForMatch(names[i]) === normalizeForMatch(raw)) return names[i];
        }
        return raw;
      }

      var initial = parseFilters(window.location.search);
      state.city = isIndexPage ? initial.city : resolveCityCasing(initial.city);
      state.time = initial.time;
      state.lang = initial.lang;
      state.price = initial.price;
      function ensureOption(sel, value) {
        // A ?lang=de link must still reflect in the control (and filter),
        // so add an option for an unlisted code instead of silently
        // snapping back to "all".
        if (!sel || !value) return;
        for (var i = 0; i < sel.options.length; i++) if (sel.options[i].value === value) return;
        var o = document.createElement("option");
        o.value = value; o.textContent = value.toUpperCase();
        sel.appendChild(o);
      }
      ensureOption(langSelect, state.lang);
      if (langSelect) langSelect.value = state.lang;
      if (priceSelect) priceSelect.value = state.price;
      function curFilters() {
        return { city: state.city, time: state.time, lang: state.lang, price: state.price };
      }
      if (cityInput) cityInput.value = state.city;
      if (timeSelect) timeSelect.value = initial.time;
      updateCityClearVisibility();

      function applyDayPageFilters() {
        var sections = document.querySelectorAll("[data-cal-city]");
        var totalShows = 0;
        var visibleCities = 0;
        var earlierShows = 0;
        var fold = document.getElementById("cal-earlier");
        sections.forEach(function (section) {
          var sectionCity = section.getAttribute("data-cal-city") || "";
          var cityOk = !state.city || sectionCity === state.city;
          var rows = section.querySelectorAll(".cal-event-row");
          var sectionVisible = 0;
          rows.forEach(function (row) {
            var hour = row.getAttribute("data-start-hour");
            var show = cityOk && matchesTimeFilter(hour === "" ? null : hour, state.time) &&
              matchesLanguageFilter(row.getAttribute("data-language"), state.lang) &&
              matchesPriceFilter(row.getAttribute("data-price"), state.price);
            row.hidden = !show;
            if (show) sectionVisible += 1;
          });
          section.hidden = sectionVisible === 0;
          var head = fold && section.querySelector(".cal-city-heading");
          if (head) head.textContent = sectionCity + " \u2014 " + countLabel(sectionVisible);
          if (fold && fold.contains(section)) { earlierShows += sectionVisible; return; }
          if (sectionVisible > 0) visibleCities += 1;
          totalShows += sectionVisible;
        });
        if (fold) {
          var fr = document.documentElement.lang.slice(0, 2) === "fr";
          fold.querySelector("summary").textContent =
            (fr ? "Plus t\u00f4t aujourd\u2019hui" : "Earlier today") + " (" + earlierShows + ")";
          fold.hidden = earlierShows === 0;
        }
        updateDateNavLinks();
        showNoMore(fold, totalShows === 0 && earlierShows > 0);
        var heading = document.getElementById("cal-heading-count");
        if (heading) {
          heading.textContent = totalShows + (totalShows === 1 ? " show" : " shows") +
            (visibleCities > 1 ? " across " + visibleCities + " cities" : "");
        }
        if (nomatch) nomatch.hidden = totalShows + earlierShows !== 0;
      }

      /* Nothing left to come: open the fold and say so above it. */
      var openedByUs = false;
      function showNoMore(fold, done) {
        var line = document.getElementById("cal-done");
        if (!fold) return;
        if (!done) {
          if (line) line.hidden = true;
          if (openedByUs) { fold.open = false; openedByUs = false; }
          return;
        }
        var fr = document.documentElement.lang.slice(0, 2) === "fr";
        if (!line) {
          line = document.createElement("p");
          line.id = "cal-done";
          line.className = "cal-done";
          fold.parentNode.insertBefore(line, fold);
        }
        line.hidden = false;
        line.textContent = fr ? "Plus de spectacles aujourd\u2019hui. " : "No more shows today. ";
        var next = document.getElementById("cal-next-link");
        if (next) {
          var a = document.createElement("a");
          a.href = next.getAttribute("href");
          a.textContent = fr ? "Voir le lendemain \u2192" : "See the next day \u2192";
          line.appendChild(a);
        }
        if (!fold.open) { fold.open = true; openedByUs = true; }
      }

      function updateDateNavLinks() {
        var filters = curFilters();
        var prev = document.getElementById("cal-prev-link");
        var next = document.getElementById("cal-next-link");
        if (prev) prev.href = withFilters(prev.getAttribute("href"), filters);
        if (next) next.href = withFilters(next.getAttribute("href"), filters);
      }

      function applyIndexPageFilters() {
        var filters = curFilters();
        document.querySelectorAll("[data-cal-index-link]").forEach(function (a) {
          a.href = withFilters(a.getAttribute("href"), filters);
        });
        var todayLink = document.getElementById("cal-index-today-link");
        if (todayLink) {
          try {
            var d = new Date();
            var localToday = d.getFullYear() + "-" +
              String(d.getMonth() + 1).padStart(2, "0") + "-" +
              String(d.getDate()).padStart(2, "0");
            var path = "/comedy-atlas/calendar/" + localToday + "/";
            todayLink.href = withFilters(path, filters);
          } catch (e) { /* keep the server-rendered today link */ }
        }
      }

      function syncUrl() {
        var qs = buildQueryString(curFilters());
        var newUrl = window.location.pathname + qs;
        if (window.history && window.history.replaceState) {
          window.history.replaceState(null, "", newUrl);
        }
      }

      function applyFilters() {
        if (isIndexPage) applyIndexPageFilters();
        else applyDayPageFilters();
        syncUrl();
      }

      function updateCityClearVisibility() {
        if (cityClear) cityClear.hidden = !state.city;
      }

      function closeListbox() {
        if (!listbox) return;
        listbox.hidden = true;
        listbox.innerHTML = "";
        state.suggestions = [];
        state.activeIndex = -1;
        if (cityInput) cityInput.setAttribute("aria-expanded", "false");
      }

      function renderSuggestions(names) {
        if (!listbox) return;
        var query = cityInput ? cityInput.value : "";
        var matches = [];
        var seen = {};
        names.forEach(function (name) {
          if (seen[name]) return;
          if (cityMatches(query, name)) { matches.push(name); seen[name] = true; }
        });
        matches = matches.slice(0, 12);
        state.suggestions = matches;
        state.activeIndex = -1;
        listbox.innerHTML = matches.map(function (name, i) {
          return '<li role="option" id="cal-city-opt-' + i + '" data-city="' +
            escHtml(name) + '">' + escHtml(name) + "</li>";
        }).join("");
        listbox.hidden = matches.length === 0;
        if (cityInput) cityInput.setAttribute("aria-expanded", matches.length > 0 ? "true" : "false");
      }

      function selectCity(name) {
        state.city = name || "";
        if (cityInput) cityInput.value = state.city;
        updateCityClearVisibility();
        closeListbox();
        applyFilters();
      }

      if (cityInput) {
        cityInput.addEventListener("focus", function () {
          fetchAllCityNames(); // warm the cache; suggestions render on input
        });
        cityInput.addEventListener("input", function () {
          var onPage = onPageCityNames();
          renderSuggestions(onPage);
          fetchAllCityNames().then(function (all) {
            // Merge the full Atlas list in once it's back, on-page names
            // first (directive: "suggests from the cities present on that
            // day, then all Atlas cities").
            renderSuggestions(onPage.concat(all));
          });
          if (cityInput.value === "") { state.city = ""; updateCityClearVisibility(); applyFilters(); }
        });
        cityInput.addEventListener("keydown", function (evt) {
          if (evt.key === "ArrowDown" || evt.key === "ArrowUp") {
            if (!state.suggestions.length) return;
            evt.preventDefault();
            var delta = evt.key === "ArrowDown" ? 1 : -1;
            state.activeIndex = (state.activeIndex + delta + state.suggestions.length) % state.suggestions.length;
            var opts = listbox.querySelectorAll("li");
            opts.forEach(function (li, i) {
              li.setAttribute("aria-selected", i === state.activeIndex ? "true" : "false");
            });
            var active = opts[state.activeIndex];
            if (active) cityInput.setAttribute("aria-activedescendant", active.id);
          } else if (evt.key === "Enter") {
            if (state.activeIndex >= 0 && state.suggestions[state.activeIndex]) {
              evt.preventDefault();
              selectCity(state.suggestions[state.activeIndex]);
            }
          } else if (evt.key === "Escape") {
            closeListbox();
          }
        });
        cityInput.addEventListener("blur", function () {
          // Delay so a click on a listbox option (which also blurs the
          // input) still registers before the listbox is torn down.
          setTimeout(closeListbox, 150);
        });
      }
      if (listbox) {
        listbox.addEventListener("mousedown", function (evt) {
          var li = evt.target.closest("li[data-city]");
          if (!li) return;
          evt.preventDefault();
          selectCity(li.getAttribute("data-city"));
        });
      }
      if (cityClear) {
        cityClear.addEventListener("click", function () { selectCity(""); });
      }
      if (timeSelect) {
        timeSelect.addEventListener("change", function () {
          state.time = timeSelect.value || "any";
          applyFilters();
        });
      }
      if (langSelect) {
        langSelect.addEventListener("change", function () {
          state.lang = langSelect.value || "all";
          applyFilters();
        });
      }
      if (priceSelect) {
        priceSelect.addEventListener("change", function () {
          state.price = priceSelect.value || "all";
          applyFilters();
        });
      }
      if (dateInput) {
        dateInput.addEventListener("change", function () {
          var val = dateInput.value;
          if (!val) return;
          var filters = curFilters();
          window.location.href = withFilters("/comedy-atlas/calendar/" + val + "/", filters);
        });
      }
      if (clearFiltersBtn) {
        clearFiltersBtn.addEventListener("click", function () {
          state.city = ""; state.time = "any"; state.lang = "all"; state.price = "all";
          if (cityInput) cityInput.value = "";
          if (timeSelect) timeSelect.value = "any";
          if (langSelect) langSelect.value = "all";
          if (priceSelect) priceSelect.value = "all";
          updateCityClearVisibility();
          applyFilters();
        });
      }

      var waiting = null;   // set when the city zones still have to be fetched
      if (!isIndexPage) {
        injectCss();
        var pageDay = bar.getAttribute("data-cal-day") || "";
        var now = new Date();
        // no zone is further than a day from UTC: older and later pages skip it all
        if (Math.abs(Date.parse(pageDay + "T12:00:00Z") - now.getTime()) < 48 * 3600000) {
          var names = onPageCityNames();
          var known = keptZones(names, now.getTime());
          if (known) foldEarlier(pageDay, known, now);
          else waiting = function () {
            fetchCityRows().then(function (rows) {
              if (!rows || !rows.length) return;   // nothing known, nothing hidden
              var zones = zonesByCity(rows);
              saveZones(zones, names, now.getTime());
              if (foldEarlier(pageDay, zones, now)) applyDayPageFilters();
            });
          };
        }
      }

      applyFilters();
      if (waiting) waiting();
    }

    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", init);
    } else {
      init();
    }
  }

  global.AtlasCalendarFilter = AtlasCalendarFilter;
})(typeof window !== "undefined" ? window : global);

// CommonJS export for `node --test` -- same convention as
// atlas-calendar.js's own tail (browsers never hit this branch).
if (typeof module !== "undefined" && module.exports) {
  module.exports = (typeof window !== "undefined" ? window : global).AtlasCalendarFilter;
}
