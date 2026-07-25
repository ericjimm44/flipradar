/* =====================================================================
   FLIPRADAR — source adapters (the input side of Agent 1).

   Read this before you wire anything live:

   FlipRadar is a static page in your browser. It cannot scrape Facebook
   Marketplace, OfferUp, or Craigslist — the browser blocks cross-origin
   reads, and those platforms' terms forbid automated scraping anyway.
   Pretending otherwise would just produce an app that silently returns
   nothing.

   So the boundary is drawn honestly: every source is an adapter with one
   method, `fetch(cfg) -> Promise<rawListing[]>`. Three ship working out
   of the box (paste, demo feed, JSON feed). If you run your own
   collector — an official API client, a licensed data feed, an export
   from a tool you already pay for — point the JSON adapter at it and the
   whole pipeline lights up without a line of code changing here.

   rawListing schema (everything except title/price is optional):
     { id, title, price, body, marketplace, location, distanceMi,
       condition, photos, url, postedAt }
   ===================================================================== */

(() => {
  "use strict";

  const D = window.FLIP_DATA;

  /* ---------------------------------------------------------------
     PASTE — the workhorse. Copy a listing (or twenty) out of any app,
     paste the text, and the parser pulls out price, condition,
     distance, and location. One listing per blank-line-separated block.

     Understood shapes, in order of preference:
       "$150 | Milwaukee M18 drill kit | Northside 6mi | excellent"
       "Milwaukee M18 drill kit - $150 - 6 miles away"
       Title on line 1, "$150" anywhere, description on the rest.
  ---------------------------------------------------------------- */
  const PasteSource = {
    id: "paste",
    label: "Paste listings",
    icon: "📋",
    live: true,
    help: "Paste any listing text. Blank line between listings.",

    parseBlock(block, defaults = {}) {
      const lines = block.split("\n").map((l) => l.trim()).filter(Boolean);
      if (!lines.length) return null;
      const whole = lines.join(" \n ");

      // Price: first $-amount, or a bare number followed by "obo"/"firm".
      let price = null;
      const dollar = whole.match(/\$\s?([\d,]+(?:\.\d{2})?)/);
      if (dollar) price = Number(dollar[1].replace(/,/g, ""));
      if (price == null) {
        const bare = whole.match(/\b([\d,]{2,7})\s*(?:obo|firm|cash)\b/i);
        if (bare) price = Number(bare[1].replace(/,/g, ""));
      }
      if (price == null) return null; // no price, no deal

      // Distance.
      let distanceMi = defaults.distanceMi ?? null;
      const dist = whole.match(/\b(\d{1,3}(?:\.\d)?)\s*(?:mi|miles?)\b/i);
      if (dist) distanceMi = Number(dist[1]);

      // Explicit condition word.
      let condition = null;
      const condMap = {
        new: /\b(new,? sealed|brand new|new in box|sealed|nib|bnib)\b/i,
        likenew: /\b(like[- ]new|open box|mint)\b/i,
        excellent: /\bexcellent\b/i,
        good: /\bgood condition\b/i,
        fair: /\bfair\b/i,
        parts: /\b(for parts|parts only|salvage)\b/i,
      };
      for (const [k, re] of Object.entries(condMap)) if (re.test(whole)) { condition = k; break; }

      // URL, if they pasted one.
      const url = (whole.match(/https?:\/\/\S+/) || [""])[0];

      // Pipe-delimited form gives us the cleanest title.
      let title, body;
      if (lines[0].includes("|")) {
        const parts = lines[0].split("|").map((s) => s.trim());
        title = parts.find((p) => !/^\$/.test(p) && p.length > 3) || parts[0];
        body = [parts.slice(1).join(" · "), ...lines.slice(1)].join(" ");
      } else {
        title = lines[0].replace(/\s*[-–|]\s*\$[\d,.]+\s*$/, "").replace(/^\$[\d,.]+\s*[-–|]\s*/, "").trim();
        body = lines.slice(1).join(" ");
      }

      // Location: a "Somewhere (6 mi)" or trailing "in Northside".
      let location = defaults.location || "";
      const locM = whole.match(/\bin\s+([A-Z][A-Za-z .'-]{2,24})\b/) ||
                   whole.match(/\|\s*([A-Z][A-Za-z .'-]{2,24})\s*\d{0,3}\s*mi/);
      if (locM) location = locM[1].trim();

      return {
        title, body, price, condition, distanceMi, location, url,
        marketplace: defaults.marketplace || "pasted",
        photos: /https?:\/\/\S+\.(jpg|jpeg|png|webp)/i.test(whole) ? 3 : 1,
        postedAt: new Date().toISOString(),
      };
    },

    async fetch(cfg = {}) {
      const text = String(cfg.text || "");
      return text
        .split(/\n\s*\n/)
        .map((b) => PasteSource.parseBlock(b, cfg))
        .filter(Boolean);
    },
  };

  /* ---------------------------------------------------------------
     JSON FEED — the bridge to anything real.

     Point this at a URL returning either an array of rawListings or
     { listings: [...] }. That's where your own collector plugs in:
     an eBay Browse API client, a licensed marketplace feed, a Zapier
     webhook dumping to a gist, a cron job on your own box. The URL must
     send CORS headers (Access-Control-Allow-Origin) since we're reading
     it from a page.
  ---------------------------------------------------------------- */
  const JsonFeedSource = {
    id: "json",
    label: "JSON feed",
    icon: "🔌",
    live: true,
    help: "URL returning rawListing[] or {listings:[...]}. Needs CORS. This is where your own collector or a licensed API plugs in.",

    async fetch(cfg = {}) {
      if (!cfg.url) throw new Error("No feed URL configured");
      const res = await fetch(cfg.url, { headers: { accept: "application/json" } });
      if (!res.ok) throw new Error(`Feed returned HTTP ${res.status}`);
      const data = await res.json();
      const rows = Array.isArray(data) ? data : (data.listings || data.items || data.results || []);
      if (!Array.isArray(rows)) throw new Error("Feed JSON has no listings array");
      return rows.map((r) => ({
        ...r,
        marketplace: r.marketplace || cfg.marketplace || "feed",
      }));
    },
  };

  /* ---------------------------------------------------------------
     DEMO MARKET — a synthetic local market so the pipeline is provable
     with nothing plugged in. Each scan jitters prices and distances and
     returns a random slice, so the radar behaves like a live feed:
     some scans surface a monster, most surface nothing.
  ---------------------------------------------------------------- */
  const DemoSource = {
    id: "demo",
    label: "Demo market",
    icon: "🧪",
    live: false,
    help: "Synthetic listings. Proves the pipeline end-to-end with nothing connected. Never confuse these with real deals.",

    async fetch(cfg = {}) {
      const n = Number(cfg.count) || 8;
      const pool = [...D.DEMO_LISTINGS];
      const out = [];
      for (let i = 0; i < Math.min(n, pool.length); i++) {
        const pick = pool.splice(Math.floor(Math.random() * pool.length), 1)[0];
        const jitter = 0.82 + Math.random() * 0.4;           // ±20% on the ask
        const minsAgo = Math.floor(Math.random() * 240);
        out.push({
          title: pick.title,
          body: pick.body,
          price: Math.max(5, Math.round(pick.price * jitter)),
          condition: pick.cond,
          marketplace: pick.mp,
          location: pick.loc,
          distanceMi: Math.max(1, Math.round(pick.dist * (0.7 + Math.random() * 0.6))),
          photos: 1 + Math.floor(Math.random() * 5),
          url: "",
          postedAt: new Date(Date.now() - minsAgo * 60000).toISOString(),
          demo: true,
        });
      }
      return out;
    },
  };

  /* ---------------------------------------------------------------
     Adapters that need something you must supply yourself. They're
     listed so the wiring is obvious — and so the app never pretends it
     can read a platform it can't.
  ---------------------------------------------------------------- */
  const UNAVAILABLE = [
    { id: "fbm", label: "Facebook Marketplace", icon: "🟦",
      why: "No public listing API, and scraping violates Meta's terms. Use the paste adapter, or a collector you're licensed to run, feeding the JSON adapter." },
    { id: "craigslist", label: "Craigslist", icon: "🟪",
      why: "Search RSS exists but sends no CORS headers, so a browser page can't read it. Fetch it from your own server and expose it through the JSON adapter." },
    { id: "offerup", label: "OfferUp", icon: "🟩",
      why: "Private API only. Same route: your own collector → JSON adapter." },
    { id: "ebay", label: "eBay Browse / Marketplace Insights", icon: "🟨",
      why: "Real API, but it needs an OAuth app credential that must never live in a public page. Run the token exchange server-side and hand the results to the JSON adapter." },
    { id: "stockx", label: "StockX / GOAT", icon: "👟",
      why: "No open API. Record your own sold comps in the Comp Book — for sneakers that's the more accurate signal anyway." },
  ];

  const SOURCES = { paste: PasteSource, json: JsonFeedSource, demo: DemoSource };

  window.FLIP_SOURCES = { SOURCES, UNAVAILABLE, PasteSource, JsonFeedSource, DemoSource };
})();
