/* =====================================================================
   FLIPRADAR — UI layer.

   This file owns state, storage, and the DOM. It never does deal math:
   it assembles a ctx, hands listings to the agents, and renders what
   comes back. Keeping that line clean is the point of the whole design —
   the pipeline can be lifted out and run in Node, a worker, or a server
   cron without changing a character.
   ===================================================================== */

(() => {
  "use strict";

  const D = window.FLIP_DATA;
  const A = window.FLIP_AGENTS;
  const S = window.FLIP_SOURCES;
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
  const KEY = "flipradar.v1";
  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

  /* ============================ STATE ============================ */
  const state = {
    filters: { ...D.DEFAULT_FILTERS },
    weights: { ...A.DEFAULT_WEIGHTS },
    compBook: [],
    feedUrl: "",
    deals: [],          // current board
    alerted: [],        // listing ids already notified — no repeat pings
    show: "pass",
    sortBy: "score",
  };

  function save() {
    try {
      localStorage.setItem(KEY, JSON.stringify({
        filters: state.filters, weights: state.weights,
        compBook: state.compBook, feedUrl: state.feedUrl,
        alerted: state.alerted.slice(-400),
        // Keep the board across reloads — only the raw listings, since the
        // scoring is re-derived on load against whatever the filters say now.
        listings: state.deals
          .slice()
          .sort((a, b) => new Date(b.listing.seenAt) - new Date(a.listing.seenAt))
          .slice(0, 200)
          .map((d) => d.listing),
      }));
    } catch (_) { /* private mode — run in memory */ }
  }
  function load() {
    try {
      const raw = JSON.parse(localStorage.getItem(KEY) || "{}");
      if (raw.filters) state.filters = { ...D.DEFAULT_FILTERS, ...raw.filters };
      if (raw.weights) state.weights = { ...A.DEFAULT_WEIGHTS, ...raw.weights };
      if (Array.isArray(raw.compBook)) state.compBook = raw.compBook;
      if (Array.isArray(raw.alerted)) state.alerted = raw.alerted;
      if (raw.feedUrl) state.feedUrl = raw.feedUrl;
      if (Array.isArray(raw.listings)) {
        const c = ctx();
        state.deals = raw.listings.map((l) => A.evaluate(l, c));
      }
    } catch (_) { /* ignore corrupt storage */ }
  }

  /* The context every agent reads its knobs from. */
  function ctx() {
    return {
      filters: state.filters,
      weights: state.weights,
      compBook: state.compBook,
      platforms: D.PLATFORMS,
      categories: D.CATEGORIES,
      catalog: D.CATALOG,
      now: new Date(),
    };
  }

  const money = (n) => (n < 0 ? "-$" : "$") + Math.abs(Math.round(n)).toLocaleString();
  const pct = (n) => `${Math.round(n)}%`;

  /* ============================= SCAN ============================ */
  async function runScan(sourceId, cfg = {}) {
    const src = S.SOURCES[sourceId];
    if (!src) return;
    const btn = $("#scanBtn");
    btn.disabled = true; btn.textContent = "◌ Scanning…";
    try {
      const raw = await src.fetch(cfg);
      if (!raw.length) { toast("No listings came back from that source."); return; }

      const { deals: fresh, dropped } = A.scan(raw, ctx(), sourceId);
      if (!fresh.length) {
        toast(dropped
          ? `${dropped} listing${dropped > 1 ? "s" : ""} had no usable price — nothing to score.`
          : "No listings came back from that source.");
        return;
      }

      // Merge into the board, newest evaluation wins for a given listing.
      const byId = new Map(state.deals.map((d) => [d.listing.id, d]));
      for (const d of fresh) byId.set(d.listing.id, d);
      state.deals = [...byId.values()];

      // Agent 7 fires only for deals that pass and haven't pinged before.
      let pinged = 0;
      for (const d of fresh) {
        if (!d.gate.pass || state.alerted.includes(d.listing.id)) continue;
        state.alerted.push(d.listing.id);
        if (state.filters.notify && A.AlertAgent.notify(d)) pinged++;
      }
      save();
      render();
      const passing = fresh.filter((d) => d.gate.pass).length;
      const skipped = dropped ? ` · ${dropped} unusable` : "";
      toast(passing
        ? `${passing} of ${fresh.length} cleared your filters${pinged ? ` · ${pinged} alert${pinged > 1 ? "s" : ""} sent` : ""}${skipped}`
        : `${fresh.length} scanned, none cleared your filters${skipped}`);
    } catch (err) {
      toast(`Scan failed: ${err.message}`);
    } finally {
      btn.disabled = false; btn.textContent = "⚡ Run scan";
    }
  }

  /* ========================== RADAR BOARD ======================== */
  function visibleDeals() {
    let list = state.deals;
    if (state.show === "pass") list = list.filter((d) => d.gate.pass);
    else if (state.show === "watch") list = list.filter((d) => !d.gate.pass && !d.risk.blocked && d.profit.best.net > 0);

    const sorters = {
      score: (a, b) => b.rank.score - a.rank.score,
      net: (a, b) => b.profit.best.net - a.profit.best.net,
      roi: (a, b) => b.profit.best.roi - a.profit.best.roi,
      speed: (a, b) => a.value.daysToSale - b.value.daysToSale,
      risk: (a, b) => a.risk.score - b.risk.score,
      price: (a, b) => a.listing.price - b.listing.price,
    };
    return [...list].sort(sorters[state.sortBy] || sorters.score);
  }

  function render() {
    const list = visibleDeals();
    const body = $("#dealsBody");
    body.innerHTML = "";

    for (const d of list) {
      const tr = document.createElement("tr");
      tr.dataset.id = d.listing.id;
      const cls = d.rank.score >= 65 ? "" : d.rank.score >= 40 ? "mid" : "low";
      const cat = D.CATEGORIES[d.ident.category] || D.CATEGORIES.other;
      const netCls = d.profit.best.net > 0 ? "money-good" : "money-bad";
      const link = d.listing.url
        ? `<a class="link-a" href="${esc(d.listing.url)}" target="_blank" rel="noopener">open ↗</a>`
        : `<span class="mp">${d.listing.demo || d.listing.source === "demo" ? "demo" : "—"}</span>`;

      tr.innerHTML = `
        <td><div class="score-cell"><div class="score-ring ${cls}" style="--v:${d.rank.score}" data-v="${d.rank.score}"></div></div></td>
        <td class="prod"><b>${esc(d.ident.name)}</b>
          <small>${cat.icon} ${esc(cat.label)} · ${esc((D.CONDITIONS[d.ident.condition] || {}).label || "")}</small></td>
        <td class="mp">${esc(mpLabel(d.listing.marketplace))}${d.listing.distanceMi != null ? ` · ${d.listing.distanceMi} mi` : ""}</td>
        <td class="num">${money(d.listing.price)}</td>
        <td class="num">${money(d.value.median)}</td>
        <td class="num ${netCls}">${money(d.profit.best.net)}</td>
        <td class="num ${d.profit.best.roi >= state.filters.minRoi ? "money-good" : ""}">${pct(d.profit.best.roi)}</td>
        <td class="num">${d.confidence}</td>
        <td class="mp">${esc(d.profit.best.platformLabel)}</td>
        <td>${link}</td>
        <td><span class="verdict v-${d.verdict}">${d.verdict}</span></td>`;
      tr.addEventListener("click", (e) => {
        if (e.target.tagName === "A") return;
        openDrawer(d.listing.id);
      });
      body.appendChild(tr);
    }

    $("#dealsEmpty").hidden = list.length > 0;
    $("#dealsTable").parentElement.hidden = list.length === 0;

    // KPIs always describe the full board, not the current view.
    const pass = state.deals.filter((d) => d.gate.pass);
    $("#kpiScanned").textContent = state.deals.length;
    $("#kpiPass").textContent = pass.length;
    $("#kpiNet").textContent = money(pass.reduce((s, d) => s + d.profit.best.net, 0));
    const rois = pass.map((d) => d.profit.best.roi).sort((a, b) => a - b);
    $("#kpiRoi").textContent = rois.length ? pct(rois[Math.floor(rois.length / 2)]) : "—";
  }

  function mpLabel(id) {
    return (D.PLATFORMS[id] && D.PLATFORMS[id].label) || id;
  }

  /* ========================== DEAL DRAWER ======================== */
  function openDrawer(id) {
    const d = state.deals.find((x) => x.listing.id === id);
    if (!d) return;
    const cat = D.CATEGORIES[d.ident.category] || D.CATEGORIES.other;
    const p = d.profit.best;
    const vColor = d.verdict === "BUY" ? "var(--accent)" : d.verdict === "AVOID" ? "var(--bad)" : "var(--dim)";

    const flagLis = d.risk.flags.length
      ? d.risk.flags.map((f) => `<li class="${f.severity}">${esc(f.label)}</li>`).join("")
      : `<li class="info">Nothing flagged. Still inspect it in person.</li>`;

    const gateLis = d.gate.pass
      ? `<li class="info">Cleared every threshold.</li>`
      : d.gate.reasons.map((r) => `<li class="warn">${esc(r)}</li>`).join("");

    const options = d.profit.options.map((o) => `
      <div class="d-kv"><span>${esc(o.platformLabel)}${o.platform === p.platform ? " ★" : ""}</span>
      <b>${money(o.sale)} → ${money(o.net)} net · ${pct(o.roi)}</b></div>`).join("");

    const rankRows = Object.entries(d.rank.parts).map(([k, v]) => {
      const max = d.rank.weights[k];
      return `<div class="d-kv"><span>${labelFor(k)}</span><b>${v} / ${max}</b></div>
              <div class="d-bar"><i style="width:${max ? (v / max) * 100 : 0}%"></i></div>`;
    }).join("");

    $("#drawerBody").innerHTML = `
      <div class="d-head">
        <h2>${esc(d.ident.name)} ${d.listing.demo || d.listing.source === "demo" ? '<span class="demo-tag">DEMO</span>' : ""}</h2>
        <p class="sub">${esc(d.listing.title)}</p>
        <p class="sub">${cat.icon} ${esc(cat.label)} · ${esc(mpLabel(d.listing.marketplace))}${d.listing.location ? ` · ${esc(d.listing.location)}` : ""}${d.listing.distanceMi != null ? ` · ${d.listing.distanceMi} mi` : ""}</p>
      </div>

      <div class="d-verdict">
        <span class="big" style="color:${vColor}">${d.verdict}</span>
        <span class="verdict v-${d.verdict}">${d.rank.score}/100 opportunity</span>
        <span class="chip">confidence ${d.confidence}</span>
      </div>

      <div class="d-quote">${d.profit.maxOffer >= d.listing.price
        ? `The ${money(d.listing.price)} ask already clears your thresholds — you have <b>${money(d.profit.maxOffer - d.listing.price)}</b> of headroom before it stops working at ${pct(state.filters.minRoi)} ROI and ${money(state.filters.minNet)} net.`
        : `Offer no more than <b>${money(d.profit.maxOffer)}</b> to hold ${pct(state.filters.minRoi)} ROI and ${money(state.filters.minNet)} net — they're asking ${money(d.listing.price)}, so you need ${money(d.listing.price - d.profit.maxOffer)} off.`}
      </div>

      <div class="d-agent">
        <h4>2 · Product Identifier</h4>
        <div class="d-kv"><span>Identified as</span><b>${esc(d.ident.name)}</b></div>
        <div class="d-kv"><span>Brand / model</span><b>${esc(d.ident.brand || "—")} ${esc(d.ident.model || "")}</b></div>
        <div class="d-kv"><span>Condition</span><b>${esc((D.CONDITIONS[d.ident.condition] || {}).label)} <span style="color:var(--dim);font-weight:400">(${esc(d.ident.conditionWhy)})</span></b></div>
        <div class="d-kv"><span>Match confidence</span><b>${d.ident.confidence}/100</b></div>
        <p class="note" style="margin:8px 0 0">${d.ident.evidence.map(esc).join(" · ")}</p>
      </div>

      <div class="d-agent">
        <h4>3 · Market Value Analyst</h4>
        <div class="d-ladder">
          <div><b>${money(d.value.fast)}</b><span>Fast sale</span></div>
          <div><b>${money(d.value.median)}</b><span>Median</span></div>
          <div><b>${money(d.value.avg)}</b><span>Average</span></div>
          <div><b>${money(d.value.high)}</b><span>Top realistic</span></div>
        </div>
        <div class="d-kv" style="margin-top:10px"><span>Comp source</span><b>${esc(d.value.source)}</b></div>
        <div class="d-kv"><span>Condition multiplier</span><b>×${d.value.condMult}</b></div>
        <div class="d-kv"><span>Seasonal factor (${MONTHS[d.value.seasonMonth]})</span><b>×${d.value.season}</b></div>
        <div class="d-kv"><span>Sell-through / time to sale</span><b>${pct(d.value.sellThrough * 100)} · ~${d.value.daysToSale} days</b></div>
      </div>

      <div class="d-agent">
        <h4>4 · Profit Calculator — ${esc(p.platformLabel)}</h4>
        <div class="d-kv"><span>Expected sale price</span><b>${money(p.sale)}</b></div>
        <div class="d-kv"><span>Purchase${p.tax ? " + tax" : ""}</span><b>−${money(p.totalCost)}</b></div>
        <div class="d-kv"><span>Marketplace fees</span><b>−${money(p.fees)}</b></div>
        <div class="d-kv"><span>Shipping</span><b>−${money(p.shipping)}</b></div>
        <div class="d-kv"><span>Packing supplies</span><b>−${money(p.supplies)}</b></div>
        <div class="d-kv"><span>Net profit</span><b class="${p.net > 0 ? "money-good" : "money-bad"}">${money(p.net)}</b></div>
        <div class="d-kv"><span>ROI / cash-on-cash</span><b>${pct(p.roi)} · ${p.cashOnCash.toFixed(2)}×</b></div>
        <div class="d-kv"><span>Dump-it-fast scenario</span><b>${money(d.profit.fastNet)} · ${pct(d.profit.fastRoi)}</b></div>
        <p class="note" style="margin:10px 0 4px">Other venues considered:</p>
        ${options}
      </div>

      <div class="d-agent">
        <h4>5 · Risk Analyzer — ${d.risk.score}/100 (${d.risk.level})</h4>
        <ul class="d-flags">${flagLis}</ul>
      </div>

      <div class="d-agent">
        <h4>6 · Opportunity Ranker — ${d.rank.score}/100</h4>
        ${rankRows}
      </div>

      <div class="d-agent">
        <h4>7 · Alert Agent</h4>
        <ul class="d-flags">${gateLis}</ul>
      </div>

      <div class="d-agent">
        <h4>The listing</h4>
        <p class="note" style="margin:0">${esc(d.listing.body) || "<i>no description</i>"}</p>
        ${d.listing.url ? `<p style="margin:10px 0 0"><a class="link-a" href="${esc(d.listing.url)}" target="_blank" rel="noopener">Open original listing ↗</a></p>` : ""}
      </div>

      <div class="d-agent">
        <h4>Category play — ${esc(cat.label)}</h4>
        <p class="note" style="margin:0">${esc(cat.play)}</p>
      </div>`;

    $("#drawer").hidden = false;
    document.body.style.overflow = "hidden";
  }
  function closeDrawer() {
    $("#drawer").hidden = true;
    document.body.style.overflow = "";
  }
  function labelFor(k) {
    return { roi: "ROI", profit: "Profit size", demand: "Demand", speed: "Speed of sale", risk: "Risk (inverted)", ease: "Ease of resale" }[k] || k;
  }

  /* =========================== COMP BOOK ========================= */
  function renderComps() {
    const wrap = $("#compList");
    wrap.innerHTML = "";
    $("#compCount").textContent = state.compBook.length;
    if (!state.compBook.length) {
      wrap.innerHTML = `<p class="note" style="margin:0">No comps yet. Every sale you record makes the value estimates sharper — and two on the same item promote it above the built-in band.</p>`;
      return;
    }
    [...state.compBook].reverse().forEach((c) => {
      const row = document.createElement("div");
      row.className = "comp-row";
      row.innerHTML = `<b>${esc(c.name)}</b>
        <span class="chip">${esc((D.CONDITIONS[c.condition] || {}).label || c.condition)}</span>
        <span class="chip">${esc(mpLabel(c.platform))}</span>
        ${c.days ? `<span class="chip">${c.days}d</span>` : ""}
        <span class="money-good">${money(c.price)}</span>
        <button class="x" title="Delete">✕</button>`;
      row.querySelector(".x").addEventListener("click", () => {
        state.compBook = state.compBook.filter((x) => x.id !== c.id);
        save(); renderComps(); rescore();
      });
      wrap.appendChild(row);
    });
  }

  function addComp() {
    const name = $("#compName").value.trim();
    const price = Number($("#compPrice").value);
    if (!name || !price) { toast("Item and sold price are both required."); return; }
    const match = D.CATALOG.find((c) => A.norm(c.name) === A.norm(name)) ||
                  D.CATALOG.find((c) => A.norm(name).includes(A.norm(c.name)));
    state.compBook.push({
      id: A.hash(name + price + Date.now()),
      name: match ? match.name : name,
      catalogId: match ? match.id : null,
      price,
      condition: $("#compCond").value,
      platform: $("#compPlatform").value,
      days: Number($("#compDays").value) || null,
      date: $("#compDate").value || new Date().toISOString().slice(0, 10),
    });
    save();
    $("#compName").value = ""; $("#compPrice").value = ""; $("#compDays").value = "";
    renderComps(); rescore();
    toast(match ? `Comp saved against ${match.name}.` : "Comp saved.");
  }

  /* Re-run the pipeline over the board with current settings. */
  function rescore() {
    const c = ctx();
    state.deals = state.deals.map((d) => {
      const l = { ...d.listing, __normalized: true };
      return A.evaluate(l, c);
    });
    render();
  }

  /* ============================ FILTERS ========================== */
  function renderFilters() {
    const f = state.filters;
    $("#fMinRoi").value = f.minRoi;
    $("#fMinNet").value = f.minNet;
    $("#fMaxPrice").value = f.maxPrice;
    $("#fMaxDist").value = f.maxDistance;
    $("#fMinConf").value = f.minConfidence;
    $("#fMinScore").value = f.minScore;
    $("#fMaxRisk").value = f.maxRisk;
    $("#fTax").value = f.salesTaxPct;
    $("#fExclude").value = f.excludeKeywords;
    $("#fShip").checked = f.includeShipping;
    $("#fNotify").checked = f.notify;

    const condWrap = $("#condPills");
    condWrap.innerHTML = "";
    Object.entries(D.CONDITIONS)
      .sort((a, b) => b[1].rank - a[1].rank)
      .forEach(([k, v]) => {
        const b = document.createElement("button");
        b.className = "pill" + (f.conditions.includes(k) ? " is-on" : "");
        b.textContent = `${v.label} ×${v.mult}`;
        b.addEventListener("click", () => {
          f.conditions = f.conditions.includes(k) ? f.conditions.filter((x) => x !== k) : [...f.conditions, k];
          save(); renderFilters(); rescore();
        });
        condWrap.appendChild(b);
      });

    const catWrap = $("#catPills");
    catWrap.innerHTML = "";
    Object.entries(D.CATEGORIES).forEach(([k, v]) => {
      const b = document.createElement("button");
      b.className = "pill" + (f.categories.includes(k) ? " is-on" : "");
      b.textContent = `${v.icon} ${v.label}`;
      b.addEventListener("click", () => {
        f.categories = f.categories.includes(k) ? f.categories.filter((x) => x !== k) : [...f.categories, k];
        save(); renderFilters(); rescore();
      });
      catWrap.appendChild(b);
    });

    const wWrap = $("#weightSliders");
    wWrap.innerHTML = "";
    Object.entries(state.weights).forEach(([k, v]) => {
      const row = document.createElement("div");
      row.className = "wrow";
      row.innerHTML = `<label>${labelFor(k)}</label>
        <input type="range" min="0" max="40" step="1" value="${v}" />
        <b>${v}</b>`;
      const input = row.querySelector("input");
      input.addEventListener("input", () => {
        state.weights[k] = Number(input.value);
        row.querySelector("b").textContent = input.value;
      });
      input.addEventListener("change", () => { save(); rescore(); });
      wWrap.appendChild(row);
    });
  }

  function bindFilterInputs() {
    const map = {
      "#fMinRoi": "minRoi", "#fMinNet": "minNet", "#fMaxPrice": "maxPrice",
      "#fMaxDist": "maxDistance", "#fMinConf": "minConfidence", "#fMinScore": "minScore", "#fMaxRisk": "maxRisk",
      "#fTax": "salesTaxPct",
    };
    Object.entries(map).forEach(([sel, key]) => {
      $(sel).addEventListener("change", (e) => {
        state.filters[key] = Number(e.target.value) || 0;
        save(); rescore();
      });
    });
    $("#fExclude").addEventListener("change", (e) => {
      state.filters.excludeKeywords = e.target.value; save(); rescore();
    });
    $("#fShip").addEventListener("change", (e) => {
      state.filters.includeShipping = e.target.checked; save(); rescore();
    });
    $("#fNotify").addEventListener("change", async (e) => {
      if (e.target.checked && "Notification" in window && Notification.permission !== "granted") {
        const perm = await Notification.requestPermission();
        if (perm !== "granted") {
          e.target.checked = false;
          toast("Notifications blocked by the browser — deals still land on the board.");
          return;
        }
      }
      state.filters.notify = e.target.checked; save();
    });
  }

  function renderFeeTable() {
    const tb = $("#feeTable tbody");
    tb.innerHTML = "";
    Object.entries(D.PLATFORMS).forEach(([id, p]) => {
      const tr = document.createElement("tr");
      tr.style.cursor = "default";
      tr.innerHTML = `<td>${esc(p.label)}</td>
        <td class="num">${money(p.fee(200))}</td>
        <td class="num">${p.premium.toFixed(2)}×</td>
        <td class="num">${p.payoutDays ? `${p.payoutDays}d` : "instant"}</td>
        <td class="mp">${esc(p.note)}</td>`;
      tb.appendChild(tr);
    });
  }

  /* =========================== PLAYBOOK ========================== */
  function renderPlaybook() {
    const grid = $("#playbookGrid");
    grid.innerHTML = "";
    Object.entries(D.CATEGORIES).filter(([k]) => k !== "other").forEach(([id, c]) => {
      const peak = Math.max(...c.season);
      const bars = c.season.map((v, i) => {
        const h = ((v - 0.78) / (peak - 0.78 || 1)) * 100;
        return `<i class="${v === peak ? "peak" : ""}" style="height:${Math.max(6, h)}%" title="${MONTHS[i]}: ×${v}"></i>`;
      }).join("");
      const models = D.CATALOG.filter((m) => m.cat === id).length;

      const el = document.createElement("div");
      el.className = "pb";
      el.innerHTML = `
        <h3>${c.icon} ${esc(c.label)}</h3>
        <div class="stats">
          <div><b>${pct(c.sellThrough * 100)}</b>sell-through</div>
          <div><b>${c.daysToSale}d</b>to sale</div>
          <div><b>${pct(c.counterfeit * 100)}</b>fake risk</div>
          <div><b>${models}</b>models seeded</div>
        </div>
        <div class="spark">${bars}</div>
        <div class="spark-lbl"><span>JAN</span><span>seasonal price curve</span><span>DEC</span></div>
        <p style="margin-top:10px">${esc(c.play)}</p>`;
      grid.appendChild(el);
    });
  }

  /* =========================== PIPELINE ========================== */
  const PIPELINE_COPY = [
    ["Deal Finder", "Normalizes whatever a source hands over into one listing shape and computes the underpriced-vs-category signal that makes a listing worth the expensive work.", "DealFinder.normalize()"],
    ["Product Identifier", "Fuzzy-matches messy seller text against the catalog — model numbers weigh most, then alias phrases, then token overlap — and grades condition even when the seller states none.", "ProductIdentifier.run()"],
    ["Market Value Analyst", "Builds the four price points: fast, median, average, top realistic. Your own sold comps outrank the seeded band; condition multiplier and the month's seasonal factor ride on top.", "MarketValue.run()"],
    ["Profit Calculator", "Prices the flip on every venue that can carry the item, subtracts fees, shipping, supplies and tax, and solves for the maximum you can pay and still hit your thresholds.", "ProfitCalc.run()"],
    ["Risk Analyzer", "Scans for scam patterns, counterfeit exposure, recalls, activation locks, thin demand, wrong season, and margins too good to be true. Some flags hard-block the deal.", "RiskAnalyzer.run()"],
    ["Opportunity Ranker", "Collapses ROI, profit size, demand, speed, risk and ease of resale into one 0–100 score, then applies a confidence haircut so unverified deals can't outrank sure ones.", "Ranker.run()"],
    ["Alert Agent", "The gate. Only deals clearing every threshold reach you — and when one is rejected it tells you exactly which threshold it missed, so you can tune instead of guess.", "AlertAgent.gate()"],
  ];
  function renderPipeline() {
    $("#pipelineList").innerHTML = PIPELINE_COPY.map(([n, desc, fn]) =>
      `<li><b>${n}</b><span>${desc}</span><br><code>${fn}</code></li>`).join("");
  }

  function renderUnavailable() {
    $("#unavailList").innerHTML = S.UNAVAILABLE.map((u) =>
      `<li><b>${u.icon} ${esc(u.label)}</b> — ${esc(u.why)}</li>`).join("");
  }

  /* ============================= WIRING ========================== */
  function init() {
    load();

    // Tabs.
    $$(".tab").forEach((t) => t.addEventListener("click", () => {
      $$(".tab").forEach((x) => x.classList.toggle("is-on", x === t));
      $$(".view").forEach((v) => v.classList.toggle("is-on", v.id === `view-${t.dataset.view}`));
      window.scrollTo({ top: 0, behavior: "smooth" });
    }));

    // Board controls.
    $$("#viewFilter .seg-btn").forEach((b) => b.addEventListener("click", () => {
      $$("#viewFilter .seg-btn").forEach((x) => x.classList.toggle("is-on", x === b));
      state.show = b.dataset.show; render();
    }));
    $("#sortBy").addEventListener("change", (e) => { state.sortBy = e.target.value; render(); });

    // Scans.
    $("#scanBtn").addEventListener("click", () => runScan("demo", { count: Number($("#demoCount").value) || 10 }));
    $("#demoScanBtn").addEventListener("click", () => {
      runScan("demo", { count: Number($("#demoCount").value) || 10 });
      goTo("radar");
    });
    $("#pasteScanBtn").addEventListener("click", async () => {
      const text = $("#pasteBox").value.trim();
      if (!text) { toast("Paste a listing first."); return; }
      await runScan("paste", { text });
      goTo("radar");
    });
    $("#pasteClearBtn").addEventListener("click", () => { $("#pasteBox").value = ""; });
    $("#feedScanBtn").addEventListener("click", async () => {
      const url = $("#feedUrl").value.trim();
      if (!url) { toast("Add a feed URL first."); return; }
      state.feedUrl = url; save();
      await runScan("json", { url });
      goTo("radar");
    });
    $("#feedSchemaBtn").addEventListener("click", () => {
      const el = $("#feedSchema"); el.hidden = !el.hidden;
    });
    // Default to the collector's own feed, which Pages serves from this
    // same origin — no CORS, no server, nothing to type.
    $("#feedUrl").value = state.feedUrl || new URL("feed/listings.json", location.href).href;

    // Comp book.
    $("#compAddBtn").addEventListener("click", addComp);
    $("#compCond").innerHTML = Object.entries(D.CONDITIONS)
      .sort((a, b) => b[1].rank - a[1].rank)
      .map(([k, v]) => `<option value="${k}"${k === "good" ? " selected" : ""}>${v.label}</option>`).join("");
    $("#compPlatform").innerHTML = Object.entries(D.PLATFORMS)
      .map(([k, v]) => `<option value="${k}">${v.label}</option>`).join("");
    $("#catalogList").innerHTML = D.CATALOG.map((c) => `<option value="${esc(c.name)}"></option>`).join("");
    $("#compDate").value = new Date().toISOString().slice(0, 10);
    $("#clearBoardBtn").addEventListener("click", () => {
      state.deals = []; save(); render();
      toast("Board cleared. Comps and filters kept.");
    });
    $("#compExportBtn").addEventListener("click", () => {
      const blob = new Blob([JSON.stringify(state.compBook, null, 2)], { type: "application/json" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `flipradar-comps-${new Date().toISOString().slice(0, 10)}.json`;
      a.click(); URL.revokeObjectURL(a.href);
    });
    $("#compImport").addEventListener("change", async (e) => {
      const file = e.target.files[0];
      if (!file) return;
      try {
        const rows = JSON.parse(await file.text());
        if (!Array.isArray(rows)) throw new Error("expected an array");
        state.compBook = [...state.compBook, ...rows.filter((r) => r && r.name && r.price)];
        save(); renderComps(); rescore();
        toast(`Imported ${rows.length} comps.`);
      } catch (err) { toast(`Import failed: ${err.message}`); }
      e.target.value = "";
    });

    // Filters.
    bindFilterInputs();
    $("#resetBtn").addEventListener("click", () => {
      state.filters = { ...D.DEFAULT_FILTERS };
      state.weights = { ...A.DEFAULT_WEIGHTS };
      save(); renderFilters(); rescore();
      toast("Back to defaults.");
    });

    // Drawer.
    $$("[data-close]").forEach((el) => el.addEventListener("click", closeDrawer));
    document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeDrawer(); });

    renderComps();
    renderFilters();
    renderFeeTable();
    renderPlaybook();
    renderPipeline();
    renderUnavailable();
    render();

    // PWA.
    if ("serviceWorker" in navigator) {
      window.addEventListener("load", () => navigator.serviceWorker.register("sw.js").catch(() => {}));
    }
    let deferred = null;
    window.addEventListener("beforeinstallprompt", (e) => {
      e.preventDefault(); deferred = e; $("#installBtn").hidden = false;
    });
    $("#installBtn").addEventListener("click", async () => {
      if (!deferred) return;
      deferred.prompt(); await deferred.userChoice;
      deferred = null; $("#installBtn").hidden = true;
    });
  }

  function goTo(view) {
    const tab = $$(".tab").find((t) => t.dataset.view === view);
    if (tab) tab.click();
  }

  let toastTimer;
  function toast(msg) {
    const el = $("#toast");
    el.textContent = msg; el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, 4200);
  }

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }

  document.addEventListener("DOMContentLoaded", init);
})();
