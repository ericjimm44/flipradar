/* =====================================================================
   FLIPRADAR — the agent pipeline.

   Seven agents, each a pure function. A listing goes in one side; a
   scored, ranked, buy-or-skip decision comes out the other. No agent
   touches the DOM, none of them touch storage, and every one of them
   takes its knobs from `ctx` — so any single agent can be swapped for a
   better one (a real vision model for the identifier, a live sold-comps
   API for the value analyst) without disturbing the rest.

     1. Deal Finder        — normalizes inbound listings, flags outliers
     2. Product Identifier — text → brand / model / condition
     3. Market Value       — comps → avg / median / fast / high
     4. Profit Calculator  — fees, shipping, tax → net, ROI, max offer
     5. Risk Analyzer      — counterfeits, recalls, scams, seasonality
     6. Opportunity Ranker — one 0–100 score
     7. Alert Agent        — threshold gate, dedupe, notify

   ctx = { filters, compBook, platforms, catalog, categories, now }
   ===================================================================== */

(() => {
  "use strict";

  const D = window.FLIP_DATA;
  const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
  const round2 = (n) => Math.round(n * 100) / 100;

  /* A remote JSON feed is untrusted input — it can be anything, including
     hostile. These three guards run at the boundary so nothing downstream
     has to think about it. */

  /* Numbers that are actually numbers. "1e999" parses to Infinity and NaN
     compares false against every threshold, so both must die here rather
     than surface as "$∞ net profit" on the board. */
  function finiteNum(v, fallback = null) {
    const n = Number(v);
    return Number.isFinite(n) ? n : fallback;
  }

  /* Only ever emit an http(s) href. A feed supplying "javascript:…" would
     otherwise be rendered into a link the user clicks. */
  function safeUrl(u) {
    const s = String(u == null ? "" : u).trim();
    if (!s) return "";
    try {
      const proto = new URL(s).protocol;
      return proto === "http:" || proto === "https:" ? s : "";
    } catch (_) {
      return ""; // relative or unparseable — we have no base to trust
    }
  }

  /* Normalize text for matching: lowercase, strip punctuation, collapse. */
  function norm(s) {
    return String(s || "").toLowerCase().replace(/[^a-z0-9. ]+/g, " ").replace(/\s+/g, " ").trim();
  }
  function tokens(s) {
    return norm(s).split(" ").filter((t) => t.length > 1);
  }

  /* ===================================================================
     AGENT 1 — DEAL FINDER
     Takes whatever a source handed us and produces a listing in the
     canonical shape. Also computes the "asking vs. what this category
     usually asks" outlier signal that makes a listing worth a second
     look before any of the expensive work happens.
     =================================================================== */
  const DealFinder = {
    /* Idempotent on purpose: re-normalizing an already-normalized listing
       (which happens every time the board is re-scored) must not quietly
       drop fields, so every key is read under both its raw and its
       canonical name. */
    normalize(raw, source) {
      const id = raw.id || hash(`${source || "manual"}|${raw.title}|${raw.price}|${raw.postedAt || ""}`);
      return {
        __normalized: true,
        id,
        title: String(raw.title || "").trim(),
        body: String(raw.body || raw.description || "").trim(),
        // A negative price would invert every downstream ratio and print a
        // fabricated profit, so the floor is zero and `usable` gates it.
        price: Math.max(0, finiteNum(raw.price, 0)),
        marketplace: raw.marketplace || raw.mp || source || "manual",
        location: raw.location || raw.loc || "",
        distanceMi: finiteNum(raw.distanceMi == null ? raw.dist : raw.distanceMi, null),
        conditionStated: raw.conditionStated || raw.condition || raw.cond || null,
        photos: Math.max(0, finiteNum(raw.photos == null ? (raw.images ? raw.images.length : 1) : raw.photos, 1)),
        url: safeUrl(raw.url),
        postedAt: raw.postedAt || raw.listed || new Date().toISOString(),
        source: raw.source || source || "manual",
        demo: !!raw.demo,
        seenAt: raw.seenAt || new Date().toISOString(),
        // An ask of zero isn't a free item, it's a broken record. Scans drop
        // these rather than rank a division-by-zero as the day's best deal.
        usable: Math.max(0, finiteNum(raw.price, 0)) > 0 && !!String(raw.title || "").trim(),
      };
    },

    /* How far below the category's typical ask is this? Cheap pre-filter. */
    outlierSignal(listing, ident, ctx) {
      const cat = ctx.categories[ident.category] || ctx.categories.other;
      const ref = ident.catalog ? ident.catalog.comps.median : null;
      if (!ref || !listing.price) return 0;
      return clamp(1 - listing.price / ref, 0, 1); // 0.6 = asking 40% of comp
    },
  };

  /* ===================================================================
     AGENT 2 — PRODUCT IDENTIFIER
     Fuzzy-matches free text against the catalog. Sellers write "m18 fuel
     hammer drill kit 2904-22 barely used" — we need brand, model, the
     catalog row, and a condition grade even when they state none.

     Scoring: exact model-number hit is worth the most, then alias phrase
     hits, then token overlap with the product name. Confidence falls out
     of the winning score and the margin over the runner-up.
     =================================================================== */
  const ProductIdentifier = {
    run(listing, ctx) {
      const text = `${listing.title} ${listing.body}`;
      const n = norm(text);
      const toks = new Set(tokens(text));

      let best = null, second = 0;
      for (const item of ctx.catalog) {
        let score = 0;
        const evidence = [];

        // Model number — the strongest single signal.
        if (item.model && n.includes(norm(item.model))) {
          score += 55; evidence.push(`model "${item.model}" in text`);
        }
        // Alias phrases.
        for (const a of item.aliases || []) {
          if (n.includes(norm(a))) { score += 38; evidence.push(`matched "${a}"`); break; }
        }
        // Brand.
        if (item.brand && n.includes(norm(item.brand))) {
          score += 10; evidence.push(`brand ${item.brand}`);
        }
        // Token overlap with the canonical name.
        const nameToks = tokens(item.name);
        const hits = nameToks.filter((t) => toks.has(t)).length;
        if (nameToks.length) score += (hits / nameToks.length) * 20;

        if (!best || score > best.score) { second = best ? best.score : second; best = { item, score, evidence }; }
        else if (score > second) second = score;
      }

      const condition = ProductIdentifier.grade(listing, text);
      const matched = best && best.score >= 35;
      const category = matched ? best.item.cat : ProductIdentifier.guessCategory(n);

      // Sneakers and handbags are both "fashion" but they don't sell in the
      // same places — StockX and GOAT won't take a Neverfull.
      const isSneaker = matched
        ? !!best.item.sneaker
        : category === "fashion" && /\b(sneakers?|shoes?|jordan|yeezy|dunk|air max|air force|new balance|size \d{1,2}(\.5)?)\b/.test(n);

      // Confidence: how strong the match is, how far clear of second place,
      // and whether the seller gave us anything to look at.
      let confidence;
      if (matched) {
        confidence = clamp(42 + best.score * 0.62 + (best.score - second) * 0.18, 0, 99);
      } else {
        confidence = clamp(20 + (category !== "other" ? 22 : 0), 0, 55);
      }
      if (listing.photos >= 3) confidence += 4;
      if (listing.photos === 0) confidence -= 12;
      if ((listing.body || "").length < 30) confidence -= 6;
      if (condition.stated) confidence += 4;
      confidence = Math.round(clamp(confidence, 0, 99));

      return {
        catalog: matched ? best.item : null,
        catalogId: matched ? best.item.id : null,
        name: matched ? best.item.name : titleCase(listing.title.slice(0, 60)),
        brand: matched ? best.item.brand : ProductIdentifier.guessBrand(n),
        model: matched ? best.item.model : null,
        category, isSneaker,
        condition: condition.key,
        conditionStated: condition.stated,
        conditionWhy: condition.why,
        flags: matched ? (best.item.flags || []) : [],
        confidence,
        matchScore: Math.round(best ? best.score : 0),
        evidence: matched ? best.evidence : ["no catalog match — using category priors"],
      };
    },

    /* Condition grade from the seller's own words, then from the text. */
    grade(listing, text) {
      const stated = listing.conditionStated && D.CONDITIONS[listing.conditionStated]
        ? listing.conditionStated : null;
      if (stated) return { key: stated, stated: true, why: "stated by seller" };

      const n = norm(text);
      const rules = [
        [/\b(sealed|brand new|new in box|nib|unopened|never opened|bnib)\b/, "new", "sealed / new in box"],
        [/\b(like new|mint|barely used|used (once|twice)|open box|excellent condition)\b/, "likenew", "like-new language"],
        [/\b(great condition|very good|well maintained|lightly used|adult owned)\b/, "excellent", "excellent language"],
        [/\b(good condition|works (great|fine|perfectly)|normal wear|used)\b/, "good", "good/working language"],
        [/\b(rough|scratched|dented|needs (work|repair|service)|stalls|runs rough|fair condition)\b/, "fair", "defect language"],
        [/\b(for parts|parts only|not working|broken|as[- ]is)\b/, "parts", "parts-only language"],
      ];
      for (const [re, key, why] of rules) if (re.test(n)) return { key, stated: false, why };
      return { key: "good", stated: false, why: "no signal — assumed Good" };
    },

    guessCategory(n) {
      const map = {
        electronics: /\b(iphone|ipad|macbook|laptop|tablet|tv|monitor|speaker|headphone|airpod|watch|drone)\b/,
        consoles: /\b(ps5|ps4|xbox|switch|playstation|nintendo|steam deck|console|gaming pc)\b/,
        cameras: /\b(camera|lens|dslr|mirrorless|canon|nikon|sony a7|gopro|tripod)\b/,
        tools: /\b(drill|impact|milwaukee|dewalt|makita|ryobi|m18|m12|20v|circular saw|nail gun|tool)\b/,
        instruments: /\b(guitar|bass|piano|keyboard|drum|amp|violin|saxophone|microphone|mic)\b/,
        bicycles: /\b(bike|bicycle|trek|specialized|cannondale|giant|road bike|mountain bike|mtb)\b/,
        lego: /\b(lego|minifig|brickheadz)\b/,
        cards: /\b(pokemon|psa|bgs|graded|topps|panini|trading card|slab|booster|charizard)\b/,
        fashion: /\b(jordan|yeezy|nike|sneaker|handbag|purse|louis vuitton|gucci|coach|chanel|dunk)\b/,
        fitness: /\b(dumbbell|barbell|squat rack|treadmill|peloton|bench|kettlebell|home gym|rower)\b/,
        appliances: /\b(fridge|refrigerator|washer|dryer|dishwasher|mixer|vacuum|dyson|microwave|oven)\b/,
        lawn: /\b(mower|chainsaw|trimmer|blower|snow blower|tractor|generator|pressure washer)\b/,
      };
      for (const [cat, re] of Object.entries(map)) if (re.test(n)) return cat;
      return "other";
    },

    guessBrand(n) {
      const brands = ["apple", "sony", "samsung", "milwaukee", "dewalt", "makita", "ryobi", "nintendo",
        "microsoft", "canon", "nikon", "fender", "gibson", "yamaha", "trek", "specialized", "lego",
        "nike", "adidas", "louis vuitton", "coach", "gucci", "peloton", "bowflex", "rogue", "dyson",
        "kitchenaid", "honda", "ego", "stihl", "shure", "valve", "bosch"];
      const hit = brands.find((b) => n.includes(b));
      return hit ? titleCase(hit) : null;
    },
  };

  /* ===================================================================
     AGENT 3 — MARKET VALUE ANALYST
     Builds the four price points the brief asks for. Trust order:
       1. your own recorded sold comps for this catalog id
       2. the catalog's seeded comp band
       3. the category prior, anchored on the asking price
     Condition multiplier and the month's seasonal factor ride on top.
     =================================================================== */
  const MarketValue = {
    run(listing, ident, ctx) {
      const cat = ctx.categories[ident.category] || ctx.categories.other;
      const month = (ctx.now || new Date()).getMonth();
      const season = cat.season[month] || 1;

      // The comp band is quoted at some condition — used/"excellent" for
      // most rows, sealed for the ones that say so. Scale from that
      // baseline to the condition actually in front of us.
      const condMult = (D.CONDITIONS[ident.condition] || D.CONDITIONS.good).mult;
      const compCond = (ident.catalog && ident.catalog.compCondition) || "excellent";
      const compBase = (D.CONDITIONS[compCond] || D.CONDITIONS.excellent).mult;
      let condRatio = condMult / compBase;

      const mine = (ctx.compBook || []).filter(
        (c) => (ident.catalogId && c.catalogId === ident.catalogId) ||
               (!ident.catalogId && norm(c.name) === norm(ident.name))
      );

      let base, source, sample, sellThrough, daysToSale, quality;

      if (mine.length >= 2) {
        // Your own comps are recorded at their own conditions, so the
        // band already reflects real sold condition — scale from
        // "excellent" like an ordinary catalog row.
        const prices = mine.map((c) => Number(c.price)).sort((a, b) => a - b);
        const avg = prices.reduce((a, b) => a + b, 0) / prices.length;
        const median = prices[Math.floor(prices.length / 2)];
        base = {
          avg, median,
          fast: percentile(prices, 0.25),
          high: percentile(prices, 0.9),
        };
        source = `your comp book (${mine.length} sold)`;
        sample = mine.length;
        quality = clamp(0.72 + mine.length * 0.05, 0, 0.98);
        sellThrough = ident.catalog ? ident.catalog.sellThrough : cat.sellThrough;
        daysToSale = ident.catalog ? ident.catalog.daysToSale : cat.daysToSale;
      } else if (ident.catalog) {
        base = { ...ident.catalog.comps };
        source = "catalog comp band";
        sample = 8;
        quality = 0.82;
        sellThrough = ident.catalog.sellThrough;
        daysToSale = ident.catalog.daysToSale;
      } else {
        // No model match: assume the ask is a discount to market and be
        // deliberately conservative about it. The ask already reflects the
        // item's condition, so don't discount for condition a second time.
        const anchor = listing.price * 1.55;
        base = { avg: anchor, median: anchor * 0.97, fast: anchor * 0.83, high: anchor * 1.2 };
        condRatio = 1;
        source = "category prior (no model match)";
        sample = 0;
        quality = 0.38;
        sellThrough = cat.sellThrough;
        daysToSale = cat.daysToSale;
      }

      const adj = (v) => round2(v * condRatio * season);
      const value = {
        avg: adj(base.avg),
        median: adj(base.median),
        fast: adj(base.fast),
        high: adj(base.high),
        source, sample, quality,
        condMult: round2(condRatio), compCondition: compCond,
        season: round2(season), seasonMonth: month,
        sellThrough, daysToSale,
        // Comp quality only — identification confidence is scored
        // separately and folded in once, at the top level. Multiplying it
        // in here too would square the same doubt.
        confidence: Math.round(clamp(quality * 100 + Math.min(sample, 6) * 1.5, 0, 99)),
      };

      // If a comp band ever inverts, the downstream math gets nonsense.
      value.fast = Math.min(value.fast, value.median);
      value.high = Math.max(value.high, value.median);
      return value;
    },
  };

  /* ===================================================================
     AGENT 4 — PROFIT CALCULATOR
     Prices the deal on every venue that can actually carry the item and
     returns the best one, plus the max you can pay and still hit target.
     =================================================================== */
  const ProfitCalc = {
    /* One venue, one price point. */
    onPlatform(listing, ident, value, platformId, ctx, buyPrice) {
      const p = ctx.platforms[platformId];
      const cat = ctx.categories[ident.category] || ctx.categories.other;
      const wKey = (ident.catalog && ident.catalog.weight) || cat.weight;
      const w = D.WEIGHT[wKey] || D.WEIGHT.medium;
      const cost = buyPrice == null ? listing.price : buyPrice;

      // Local venues fetch the category's local factor — a drill sells for
      // nearly its online price on Facebook, a graded card does not.
      const venueMult = p.ships ? p.premium : p.premium * (cat.localFactor == null ? 0.85 : cat.localFactor);
      const sale = round2(value.median * venueMult);
      const fees = round2(p.fee(sale));
      const shipping = p.ships ? round2(w.ship) : 0;
      const supplies = p.ships ? round2(w.supplies) : 0;
      const tax = round2(cost * (Number(ctx.filters.salesTaxPct) || 0) / 100);
      const totalCost = round2(cost + tax);
      const net = round2(sale - fees - shipping - supplies - totalCost);
      const roi = totalCost > 0 ? round2((net / totalCost) * 100) : 0;

      return {
        platform: platformId, platformLabel: p.label,
        sale, fees, shipping, supplies, tax, totalCost,
        gross: round2(sale - totalCost),
        net, roi,
        cashOnCash: totalCost > 0 ? round2(net / totalCost) : 0,
        payoutDays: p.payoutDays,
        weightClass: wKey,
        localOnly: !!w.localOnly,
      };
    },

    run(listing, ident, value, ctx) {
      const cat = ctx.categories[ident.category] || ctx.categories.other;
      const wKey = (ident.catalog && ident.catalog.weight) || cat.weight;
      const localOnly = !!(D.WEIGHT[wKey] || {}).localOnly;

      // Which venues are even plausible for this item?
      let candidates = (ident.catalog && ident.catalog.best) || cat.platforms || ["ebay", "fbm"];
      candidates = candidates.filter((id) => {
        const p = ctx.platforms[id];
        if (!p) return false;
        if (localOnly && p.ships) return false;               // can't ship a squat rack
        if (!ctx.filters.includeShipping && p.ships) return false;
        if (ident.category !== "fashion" && (id === "stockx" || id === "goat" || id === "poshmark")) return false;
        if (!ident.isSneaker && (id === "stockx" || id === "goat")) return false; // sneakers only
        if (ident.condition !== "new" && id === "stockx") return false; // deadstock only
        if (p.maxPrice && value.median * p.premium > p.maxPrice) return false; // over the venue's ceiling
        return true;
      });
      if (!candidates.length) candidates = ["fbm"];

      const options = candidates
        .map((id) => ProfitCalc.onPlatform(listing, ident, value, id, ctx))
        .sort((a, b) => b.net - a.net);

      const best = options[0];

      // The number you actually want in your pocket at the meetup: the
      // most you can pay and still clear the ROI + net-profit thresholds.
      const maxOffer = ProfitCalc.maxOffer(listing, ident, value, best.platform, ctx);

      // Fast-flip scenario: what if you dump it at the fast-sale price?
      const fastValue = { ...value, median: value.fast };
      const fast = ProfitCalc.onPlatform(listing, ident, fastValue, best.platform, ctx);

      return {
        best, options, maxOffer,
        fastNet: fast.net, fastRoi: fast.roi,
        localOnly,
      };
    },

    /* Solve for buy price where both thresholds are met (bisection —
       fees are piecewise, so don't assume the function is smooth). */
    maxOffer(listing, ident, value, platformId, ctx) {
      const targetRoi = Number(ctx.filters.minRoi) || 0;
      const targetNet = Number(ctx.filters.minNet) || 0;
      const ok = (price) => {
        const r = ProfitCalc.onPlatform(listing, ident, value, platformId, ctx, price);
        return r.roi >= targetRoi && r.net >= targetNet;
      };
      let lo = 1, hi = Math.max(value.high, listing.price) * 1.2;
      if (!ok(lo)) return 0;
      for (let i = 0; i < 40; i++) {
        const mid = (lo + hi) / 2;
        if (ok(mid)) lo = mid; else hi = mid;
      }
      return Math.floor(lo);
    },
  };

  /* ===================================================================
     AGENT 5 — RISK ANALYZER
     Everything that turns a paper profit into a bad Saturday: fakes,
     recalls, scam patterns, dead seasons, thin demand, and margins that
     are too good to be true.
     Returns 0 (safe) to 100 (do not touch), plus the reasons.
     =================================================================== */
  const RiskAnalyzer = {
    run(listing, ident, value, profit, ctx) {
      const cat = ctx.categories[ident.category] || ctx.categories.other;
      const text = `${listing.title} ${listing.body}`;
      const flags = [];
      let score = 0;
      let blocked = false;

      // Text signals.
      for (const sig of D.RISK_SIGNALS) {
        if (sig.re.test(text)) {
          flags.push({ id: sig.id, label: sig.label, weight: sig.weight, severity: sig.kills ? "block" : "warn" });
          score += sig.weight;
          if (sig.kills) blocked = true;
        }
      }

      // Category-level counterfeit exposure.
      if (cat.counterfeit >= 0.4) {
        flags.push({ id: "cat-fake", label: `${cat.label}: counterfeits are the norm — authenticate`, weight: 18, severity: "warn" });
        score += 18;
      } else if (cat.counterfeit >= 0.2) {
        flags.push({ id: "cat-fake", label: `${cat.label}: fakes circulate — verify before paying`, weight: 8, severity: "info" });
        score += 8;
      }

      // Recalls.
      for (const r of D.RECALLS) {
        if (r.match.test(text)) {
          flags.push({ id: "recall", label: `Recall: ${r.note}`, weight: 35, severity: "block" });
          score += 35; blocked = true;
        }
      }

      // Model-specific inspection notes.
      for (const f of ident.flags || []) {
        const note = D.FLAG_NOTES[f];
        if (note) flags.push({ id: f, label: note, weight: 4, severity: "info" });
      }
      score += (ident.flags || []).length * 3;

      // Too good to be true — the margin itself is a signal.
      if (value.median > 0 && listing.price / value.median < 0.22 && listing.price > 40) {
        flags.push({ id: "toogood", label: "Asking under 22% of market — likely fake, stolen, or a bait listing", weight: 30, severity: "warn" });
        score += 30;
      }

      // Thin demand.
      if (value.sellThrough < 0.6) {
        flags.push({ id: "demand", label: `Low sell-through (${Math.round(value.sellThrough * 100)}% in 30 days) — expect to sit on it`, weight: 12, severity: "warn" });
        score += 12;
      }

      // Wrong season.
      if (value.season < 0.95) {
        flags.push({ id: "season", label: `Off-season (${Math.round((1 - value.season) * 100)}% below peak) — hold or discount`, weight: 8, severity: "info" });
        score += 8;
      }

      // Return-rate drag on shipped venues.
      if (cat.returnRate >= 0.12 && ctx.platforms[profit.best.platform].ships) {
        flags.push({ id: "returns", label: `High return rate (${Math.round(cat.returnRate * 100)}%) on shipped sales`, weight: 8, severity: "info" });
        score += 8;
      }

      // Thin evidence.
      if (listing.photos === 0) {
        flags.push({ id: "nophoto", label: "No photos", weight: 15, severity: "warn" });
        score += 15;
      }
      if (ident.confidence < 55) {
        flags.push({ id: "unsure", label: "Weak product identification — the comps may not be this item", weight: 14, severity: "warn" });
        score += 14;
      }

      // Freight reality check.
      if (profit.localOnly && listing.distanceMi != null && listing.distanceMi > 20) {
        flags.push({ id: "haul", label: `${listing.distanceMi} mi haul for a freight-class item — budget fuel and time`, weight: 6, severity: "info" });
        score += 6;
      }

      score = Math.round(clamp(score, 0, 100));
      const level = blocked ? "block" : score >= 45 ? "high" : score >= 22 ? "medium" : "low";
      return { score, level, blocked, flags };
    },
  };

  /* ===================================================================
     AGENT 6 — OPPORTUNITY RANKER
     One number, 0–100, so a hundred listings sort themselves.
     Weights live in ctx so they can be re-tuned from Settings.
     =================================================================== */
  const DEFAULT_WEIGHTS = { roi: 30, profit: 20, demand: 15, speed: 10, risk: 15, ease: 10 };

  const Ranker = {
    run(listing, ident, value, profit, risk, ctx) {
      const W = ctx.weights || DEFAULT_WEIGHTS;
      const p = ctx.platforms[profit.best.platform];

      // Each component normalized to 0–1.
      const roiN = clamp(profit.best.roi / 150, 0, 1);            // 150% ROI maxes it
      const profN = clamp(profit.best.net / 400, 0, 1);           // $400 net maxes it
      const demandN = clamp(value.sellThrough, 0, 1);
      const speedN = clamp(1 - (value.daysToSale - 3) / 27, 0, 1); // 3 days = 1, 30 days = 0
      const riskN = clamp(1 - risk.score / 100, 0, 1);
      const easeN = clamp((1 - p.effort) * 0.6 + p.reach * 0.4, 0, 1);

      const parts = {
        roi: roiN * W.roi,
        profit: profN * W.profit,
        demand: demandN * W.demand,
        speed: speedN * W.speed,
        risk: riskN * W.risk,
        ease: easeN * W.ease,
      };
      let score = Object.values(parts).reduce((a, b) => a + b, 0);

      // Confidence haircut — an unverified deal shouldn't outrank a sure one.
      const conf = Math.min(ident.confidence, value.confidence);
      score *= 0.7 + 0.3 * (conf / 100);
      if (risk.blocked) score *= 0.25;

      return {
        score: Math.round(clamp(score, 0, 100)),
        parts: Object.fromEntries(Object.entries(parts).map(([k, v]) => [k, Math.round(v * 10) / 10])),
        weights: W,
      };
    },
  };

  /* ===================================================================
     AGENT 7 — ALERT AGENT
     The gate. A deal only reaches you if it clears every threshold.
     Returns the verdict plus, importantly, *why* it was rejected —
     "ROI 22% < 40%" is the feedback that lets you tune the filters.
     =================================================================== */
  const AlertAgent = {
    gate(deal, filters) {
      const reasons = [];
      const f = filters;

      if (deal.profit.best.roi < f.minRoi) reasons.push(`ROI ${deal.profit.best.roi}% < ${f.minRoi}%`);
      if (deal.profit.best.net < f.minNet) reasons.push(`Net $${deal.profit.best.net} < $${f.minNet}`);
      if (deal.listing.price > f.maxPrice) reasons.push(`Ask $${deal.listing.price} > $${f.maxPrice} budget`);
      if (deal.listing.distanceMi != null && deal.listing.distanceMi > f.maxDistance)
        reasons.push(`${deal.listing.distanceMi} mi > ${f.maxDistance} mi radius`);
      if (deal.confidence < f.minConfidence) reasons.push(`Confidence ${deal.confidence} < ${f.minConfidence}`);
      if (f.minScore && deal.rank.score < f.minScore) reasons.push(`Score ${deal.rank.score} < ${f.minScore}`);
      if (!f.conditions.includes(deal.ident.condition))
        reasons.push(`Condition ${(D.CONDITIONS[deal.ident.condition] || {}).label} excluded`);
      if (!f.categories.includes(deal.ident.category))
        reasons.push(`Category ${(D.CATEGORIES[deal.ident.category] || {}).label} excluded`);
      if (deal.risk.blocked) reasons.push("Blocking risk flag");
      else if (f.maxRisk != null && deal.risk.score > f.maxRisk)
        reasons.push(`Risk ${deal.risk.score} > ${f.maxRisk} ceiling`);

      const kw = String(f.excludeKeywords || "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
      const hay = `${deal.listing.title} ${deal.listing.body}`.toLowerCase();
      for (const k of kw) if (hay.includes(k)) reasons.push(`Excluded keyword "${k}"`);

      return { pass: reasons.length === 0, reasons };
    },

    /* Fire a browser notification for a passing deal (dedupe is the
       caller's job — it owns the seen-set). */
    notify(deal) {
      if (!("Notification" in window) || Notification.permission !== "granted") return false;
      try {
        new Notification(`💰 ${deal.rank.score}/100 · $${deal.profit.best.net} net`, {
          body: `${deal.ident.name} — asking $${deal.listing.price} on ${deal.listing.marketplace}\n` +
                `${deal.profit.best.roi}% ROI, flip on ${deal.profit.best.platformLabel}`,
          tag: deal.listing.id,
        });
        return true;
      } catch (_) { return false; }
    },
  };

  /* ===================================================================
     PIPELINE — run one listing through all seven.
     =================================================================== */
  function evaluate(raw, ctx, sourceId) {
    const listing = raw.__normalized ? raw : DealFinder.normalize(raw, sourceId);
    const ident = ProductIdentifier.run(listing, ctx);
    const value = MarketValue.run(listing, ident, ctx);
    const profit = ProfitCalc.run(listing, ident, value, ctx);
    const risk = RiskAnalyzer.run(listing, ident, value, profit, ctx);
    const rank = Ranker.run(listing, ident, value, profit, risk, ctx);

    const confidence = Math.round(
      clamp(ident.confidence * 0.45 + value.confidence * 0.45 + (100 - risk.score) * 0.10, 0, 99)
    );

    const deal = {
      listing, ident, value, profit, risk, rank, confidence,
      underpriced: DealFinder.outlierSignal(listing, ident, ctx),
      evaluatedAt: new Date().toISOString(),
    };
    deal.gate = AlertAgent.gate(deal, ctx.filters);
    deal.verdict = deal.gate.pass ? "BUY" : (deal.risk.blocked ? "AVOID" : "SKIP");
    return deal;
  }

  /* Returns { deals, dropped } — dropped counts listings a source handed
     over that carry no usable price or title. The caller surfaces the
     number rather than silently shrinking the board. */
  function scan(rawListings, ctx, sourceId) {
    const normalized = rawListings.map((r) =>
      r.__normalized ? r : DealFinder.normalize(r, sourceId));
    const usable = normalized.filter((l) => l.usable !== false);
    return {
      deals: usable
        .map((l) => evaluate(l, ctx, sourceId))
        .sort((a, b) => b.rank.score - a.rank.score),
      dropped: normalized.length - usable.length,
    };
  }

  /* --------------------------- helpers --------------------------- */
  function percentile(sortedAsc, p) {
    if (!sortedAsc.length) return 0;
    const i = clamp(Math.round((sortedAsc.length - 1) * p), 0, sortedAsc.length - 1);
    return sortedAsc[i];
  }
  function titleCase(s) {
    return String(s).replace(/\w\S*/g, (t) => t[0].toUpperCase() + t.slice(1));
  }
  /* Stable short id so the same listing doesn't re-alert on every scan. */
  function hash(s) {
    let h = 5381;
    for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
    return "l" + h.toString(36);
  }

  window.FLIP_AGENTS = {
    DealFinder, ProductIdentifier, MarketValue, ProfitCalc,
    RiskAnalyzer, Ranker, AlertAgent,
    evaluate, scan, DEFAULT_WEIGHTS, hash, norm,
  };
})();
