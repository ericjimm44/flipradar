/* =====================================================================
   FlipRadar — pipeline tests.

   The agents are pure functions with no DOM and no storage, which is what
   makes this possible: load the same three browser files into a Node vm
   and exercise the whole decision pipeline headlessly.

   No dependencies, no test framework. Run it with:

       node test/pipeline.test.js

   Exits non-zero on any failure.
   ===================================================================== */
const fs = require("fs"), vm = require("vm"), path = require("path");
const JS = path.join(__dirname, "..", "js");
// Web globals the browser always provides and the agents legitimately use.
// Without URL here, safeUrl()'s catch would swallow a ReferenceError and the
// harness would "pass" by stripping every link, valid ones included.
const sandbox = { window: {}, console, URL, Notification: undefined, fetch: undefined };
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
for (const f of ["data.js", "agents.js", "sources.js"]) {
  vm.runInContext(fs.readFileSync(path.join(JS, f), "utf8"), sandbox, { filename: f });
}
const D = sandbox.window.FLIP_DATA, A = sandbox.window.FLIP_AGENTS, S = sandbox.window.FLIP_SOURCES;

let fails = 0;
const ok = (cond, msg, extra="") => { if (!cond) { fails++; console.log("  ✗ " + msg, extra); } else console.log("  ✓ " + msg); };

const ctx = () => ({
  filters: { ...D.DEFAULT_FILTERS }, weights: { ...A.DEFAULT_WEIGHTS }, compBook: [],
  platforms: D.PLATFORMS, categories: D.CATEGORIES, catalog: D.CATALOG, now: new Date("2026-07-25"),
});

console.log("\n== Identification ==");
const cases = [
  ["Milwaukee M18 Fuel hammer drill kit 2904-22 - barely used", "m18-fuel-hammer"],
  ["PS5 disc version w/ controller", "ps5-disc"],
  ["iphone 13 128gb unlocked", "iphone13-128"],
  ["LEGO Star Wars 75192 Millennium Falcon SEALED", "lego-75192"],
  ["Sony a7iii body only 12k actuations", "sony-a7iii"],
  ["Bowflex SelectTech 552 adjustable dumbbells pair", "bowflex-552"],
  ["EGO Power+ 21in mower LM2135 with battery", "ego-mower-21"],
  ["Yamaha P-125 digital piano with stand", "yamaha-p125"],
];
for (const [title, want] of cases) {
  const l = A.DealFinder.normalize({ title, price: 100 }, "test");
  const id = A.ProductIdentifier.run(l, ctx());
  ok(id.catalogId === want, `"${title.slice(0,42)}" → ${want}`, `got ${id.catalogId} (score ${id.matchScore})`);
}

console.log("\n== Unknown item falls back to category prior ==");
{
  const l = A.DealFinder.normalize({ title: "Vintage cast iron skillet lot", price: 40, body: "three pans" }, "test");
  const d = A.evaluate(l, ctx());
  ok(d.ident.catalogId === null, "no false catalog match");
  ok(d.value.source.includes("category prior"), "uses category prior");
  ok(d.confidence < 60, `confidence stays low (${d.confidence})`);
}

console.log("\n== Profit math (hand-checked) ==");
{
  const c = ctx();
  const l = A.DealFinder.normalize({ title: "PS5 disc", price: 200, condition: "good", distanceMi: 5 }, "t");
  const id = A.ProductIdentifier.run(l, c);
  const v = A.MarketValue.run(l, id, c);
  const p = A.ProfitCalc.run(l, id, v, c);
  // PS5 median 350 * cond good .74 * july season .97 = 251.23
  ok(Math.abs(v.median - 350*0.88*0.97) < 0.5, `median = ${v.median} (expect ~298.8)`);
  const eb = p.options.find(o => o.platform === "ebay");
  const expFee = eb.sale*0.1335 + 0.40;
  ok(Math.abs(eb.fees - expFee) < 0.02, `eBay fee ${eb.fees} = 13.35%+$0.40`);
  ok(Math.abs(eb.net - (eb.sale - eb.fees - 24 - 4 - 200)) < 0.02, `net reconciles (${eb.net})`);
  ok(Math.abs(eb.roi - eb.net/200*100) < 0.02, `ROI ${eb.roi}% = net/cost`);
  ok(p.best.net >= eb.net, "best option is the max-net option");
  console.log("    venues:", p.options.map(o=>`${o.platform} $${o.net}`).join(", "));
}

console.log("\n== Max offer solves the thresholds ==");
{
  const c = ctx();
  const l = A.DealFinder.normalize({ title: "Nintendo Switch OLED mint", price: 300, condition: "likenew" }, "t");
  const d = A.evaluate(l, c);
  const mo = d.profit.maxOffer;
  const at = A.ProfitCalc.onPlatform(l, d.ident, d.value, d.profit.best.platform, c, mo);
  const above = A.ProfitCalc.onPlatform(l, d.ident, d.value, d.profit.best.platform, c, mo + 5);
  ok(at.roi >= c.filters.minRoi && at.net >= c.filters.minNet, `at max offer $${mo}: ROI ${at.roi}%, net $${at.net} — passes`);
  ok(!(above.roi >= c.filters.minRoi && above.net >= c.filters.minNet), `$${mo+5} fails — boundary is tight`);
}

console.log("\n== Risk blocks ==");
{
  const c = ctx();
  const bad = A.evaluate(A.DealFinder.normalize({ title: "iPhone 12 pro FOR PARTS icloud locked", price: 60, body: "activation locked, parts only" }, "t"), c);
  ok(bad.risk.blocked && bad.verdict === "AVOID", `parts+icloud → ${bad.verdict}`);
  const rep = A.evaluate(A.DealFinder.normalize({ title: "Yeezy 350 v2 great reps", price: 65, body: "UA batch, nobody can tell" }, "t"), c);
  ok(rep.risk.blocked && rep.verdict === "AVOID", `replica language → ${rep.verdict}`);
  const scam = A.evaluate(A.DealFinder.normalize({ title: "AirPods Pro 2 sealed", price: 85, body: "will ship only, cant meet. Zelle only please" }, "t"), c);
  ok(scam.risk.blocked, `zelle-only + ships-only → blocked (risk ${scam.risk.score})`);
  const clean = A.evaluate(A.DealFinder.normalize({ title: "Milwaukee M18 Fuel 2904-22 kit", price: 150, condition:"excellent", distanceMi: 6, photos: 4, body: "Two 5.0 batteries, charger, hard case." }, "t"), c);
  ok(!clean.risk.blocked, `clean tool listing not blocked (risk ${clean.risk.score})`);
  ok(clean.profit.best.roi >= 40, `clean tool listing clears ROI bar (${clean.profit.best.roi}%, net $${clean.profit.best.net})`);
  const strong = A.evaluate(A.DealFinder.normalize({ title: "Milwaukee M18 Fuel 2904-22 kit", price: 120, condition:"excellent", distanceMi: 6, photos: 4, body: "Two 5.0 batteries, charger, hard case." }, "t"), c);
  ok(strong.verdict === "BUY", `same kit at $120 → ${strong.verdict} (ROI ${strong.profit.best.roi}%, net $${strong.profit.best.net}, conf ${strong.confidence})`);
}

console.log("\n== Gate reasons are specific ==");
{
  const c = ctx();
  const far = A.evaluate(A.DealFinder.normalize({ title: "Honda HRX217 mower", price: 120, distanceMi: 60, condition:"fair" }, "t"), c);
  ok(far.gate.reasons.some(r => r.includes("mi >")), "distance rejection named: " + JSON.stringify(far.gate.reasons));
  const pricey = A.evaluate(A.DealFinder.normalize({ title: "Sony a7iii body", price: 780, condition: "excellent", distanceMi: 5 }, "t"), c);
  ok(pricey.gate.reasons.some(r => r.includes("budget")), "budget rejection named: " + JSON.stringify(pricey.gate.reasons));
}

console.log("\n== Comp book overrides catalog ==");
{
  const c = ctx();
  c.compBook = [
    { catalogId: "ps5-disc", name: "PlayStation 5 (Disc)", price: 300, condition: "good" },
    { catalogId: "ps5-disc", name: "PlayStation 5 (Disc)", price: 320, condition: "good" },
    { catalogId: "ps5-disc", name: "PlayStation 5 (Disc)", price: 310, condition: "good" },
  ];
  const l = A.DealFinder.normalize({ title: "PS5 disc", price: 200, condition: "good" }, "t");
  const id = A.ProductIdentifier.run(l, c);
  const v = A.MarketValue.run(l, id, c);
  ok(v.source.includes("comp book"), `source = ${v.source}`);
  ok(v.confidence > A.MarketValue.run(l, id, ctx()).confidence, "confidence rises with own comps");
  ok(v.fast <= v.median && v.median <= v.high, `ladder ordered: ${v.fast} ≤ ${v.median} ≤ ${v.high}`);
}

console.log("\n== Freight items never get a shipping platform ==");
{
  const c = ctx();
  const d = A.evaluate(A.DealFinder.normalize({ title: "Trek Domane AL 5 road bike 56cm", price: 300, condition:"excellent", distanceMi: 10 }, "t"), c);
  ok(d.profit.options.every(o => !D.PLATFORMS[o.platform].ships), "all venues local: " + d.profit.options.map(o=>o.platform).join(","));
  ok(d.profit.best.shipping === 0, "no phantom shipping cost");
}

console.log("\n== Local-only filter ==");
{
  const c = ctx(); c.filters.includeShipping = false;
  const d = A.evaluate(A.DealFinder.normalize({ title: "iPhone 13 128gb", price: 150, condition:"good" }, "t"), c);
  ok(d.profit.options.every(o => !D.PLATFORMS[o.platform].ships), "shipping venues excluded when asked");
}

console.log("\n== StockX gating: deadstock only, fashion only ==");
{
  const c = ctx();
  const used = A.evaluate(A.DealFinder.normalize({ title: "Jordan 1 retro high og", price: 120, condition: "likenew" }, "t"), c);
  ok(!used.profit.options.some(o => o.platform === "stockx"), "used sneakers not routed to StockX");
  ok(used.profit.options.some(o => o.platform === "goat"), "but GOAT is available");
  const ds = A.evaluate(A.DealFinder.normalize({ title: "Jordan 1 retro high og brand new sealed", price: 120, condition: "new" }, "t"), c);
  ok(ds.profit.options.some(o => o.platform === "stockx"), "deadstock routed to StockX");
  const drill = A.evaluate(A.DealFinder.normalize({ title: "Milwaukee 2904-22 new in box", price: 150, condition: "new" }, "t"), c);
  ok(!drill.profit.options.some(o => ["stockx","goat","poshmark"].includes(o.platform)), "tools never routed to sneaker venues");
}

console.log("\n== Local factor routes by category ==");
{
  const c = ctx();
  const card = A.evaluate(A.DealFinder.normalize({ title: "Charizard base set 4/102 PSA graded", price: 900, condition: "new" }, "t"), c);
  ok(card.profit.best.platform === "ebay", `graded card sells online, not locally (${card.profit.best.platform})`);
  const drill = A.evaluate(A.DealFinder.normalize({ title: "Milwaukee M18 Fuel 2904-22", price: 120, condition: "excellent" }, "t"), c);
  ok(!D.PLATFORMS[drill.profit.best.platform].ships, `tools sell locally (${drill.profit.best.platform})`);
  const legoOpen = A.evaluate(A.DealFinder.normalize({ title: "LEGO 75192 millennium falcon, opened complete", price: 500, condition: "good" }, "t"), c);
  const legoSealed = A.evaluate(A.DealFinder.normalize({ title: "LEGO 75192 millennium falcon SEALED", price: 500, condition: "new" }, "t"), c);
  ok(legoSealed.value.median > legoOpen.value.median * 1.15, `sealed premium holds: $${legoSealed.value.median} vs opened $${legoOpen.value.median}`);
  ok(Math.abs(legoSealed.value.median - 1050 * D.CATEGORIES.lego.season[6]) < 1, `sealed set values at its sealed comp band ($${legoSealed.value.median})`);
}

console.log("\n== Sneaker venues are for sneakers; risk ceiling gates fakes ==");
{
  const c = ctx();
  const bag = A.evaluate(A.DealFinder.normalize({ title: "Louis Vuitton Neverfull MM bag", price: 380, condition: "good", distanceMi: 9, photos: 5, body: "Inherited from my aunt, not sure if real, no receipt or dust bag." }, "t"), c);
  ok(!bag.profit.options.some(o => ["stockx","goat"].includes(o.platform)), `handbag not routed to sneaker venues (${bag.profit.options.map(o=>o.platform).join(",")})`);
  ok(bag.verdict !== "BUY", `"not sure if real" LV → ${bag.verdict} (risk ${bag.risk.score})`);
  ok(bag.gate.reasons.some(r => r.includes("Risk")), "rejection names the risk ceiling: " + JSON.stringify(bag.gate.reasons));
  const shoe = A.evaluate(A.DealFinder.normalize({ title: "Jordan 1 retro high og size 10.5", price: 120, condition: "likenew", distanceMi: 3, photos: 6, body: "Worn twice, great condition, have the box." }, "t"), c);
  ok(shoe.profit.options.some(o => o.platform === "goat"), "sneakers still reach GOAT");
}

console.log("\n== Seasonality actually moves value ==");
{
  const jan = { ...ctx(), now: new Date("2026-01-15") };
  const jul = { ...ctx(), now: new Date("2026-07-15") };
  const l = A.DealFinder.normalize({ title: "Bowflex SelectTech 552 dumbbells", price: 175, condition: "good" }, "t");
  const idj = A.ProductIdentifier.run(l, jan);
  const vJan = A.MarketValue.run(l, idj, jan), vJul = A.MarketValue.run(l, idj, jul);
  ok(vJan.median > vJul.median * 1.2, `fitness in Jan $${vJan.median} >> Jul $${vJul.median}`);
  const mower = A.DealFinder.normalize({ title: "EGO LM2135 mower", price: 240, condition: "excellent" }, "t");
  const idm = A.ProductIdentifier.run(mower, jan);
  ok(A.MarketValue.run(mower, idm, jan).median < A.MarketValue.run(mower, idm, { ...ctx(), now: new Date("2026-04-15") }).median, "mowers worth more in April than January");
}

console.log("\n== Paste parser ==");
(async () => {
  const text = `Milwaukee M18 Fuel hammer drill kit 2904-22 | $150 | Northside 6 mi
Used twice on a bathroom remodel. Two 5.0 batteries, charger, hard case.

PS5 disc edition - $230 - 11 miles
Adult owned, no box, one controller and all cables.

Sealed LEGO 75192 https://example.com/x $620 18 mi`;
  const rows = await S.PasteSource.fetch({ text });
  ok(rows.length === 3, `parsed ${rows.length}/3 blocks`);
  ok(rows[0].price === 150 && rows[0].distanceMi === 6, `block 1: $${rows[0].price}, ${rows[0].distanceMi}mi`);
  ok(rows[0].title.includes("Milwaukee"), `block 1 title: "${rows[0].title}"`);
  ok(rows[1].price === 230 && rows[1].distanceMi === 11, `block 2: $${rows[1].price}, ${rows[1].distanceMi}mi`);
  ok(rows[2].condition === "new" && rows[2].url === "https://example.com/x", `block 3: cond=${rows[2].condition}, url captured`);
  const none = await S.PasteSource.fetch({ text: "no price here at all" });
  ok(none.length === 0, "priceless block dropped");

  console.log("\n== Demo source → full scan ==");
  const rawDemo = await S.DemoSource.fetch({ count: 22 });
  const { deals } = A.scan(rawDemo, ctx(), "demo");
  ok(deals.length === rawDemo.length, `${deals.length} deals evaluated`);
  ok(deals.every(d => Number.isFinite(d.rank.score) && d.rank.score >= 0 && d.rank.score <= 100), "all scores are finite 0–100");
  ok(deals.every(d => Number.isFinite(d.profit.best.net)), "all nets finite");
  ok(deals.every(d => ["BUY","SKIP","AVOID"].includes(d.verdict)), "all verdicts valid");
  ok(deals.every((d,i) => i===0 || deals[i-1].rank.score >= d.rank.score), "sorted by score desc");
  const ids = new Set(deals.map(d=>d.listing.id));
  ok(ids.size === deals.length, "listing ids unique");
  // stable id across scans
  const one = { title: "PS5 disc", price: 200, postedAt: "2026-07-25T00:00:00Z" };
  ok(A.DealFinder.normalize(one, "x").id === A.DealFinder.normalize(one, "x").id, "ids stable → no repeat alerts");

  const buys = deals.filter(d => d.verdict === "BUY");
  console.log(`\n  Demo board: ${buys.length} BUY / ${deals.length} scanned`);
  for (const d of deals.slice(0, 8)) {
    console.log(`   ${String(d.rank.score).padStart(3)} | ${d.ident.name.slice(0,34).padEnd(34)} | ask $${String(d.listing.price).padStart(4)} | mv $${String(Math.round(d.value.median)).padStart(4)} | net $${String(Math.round(d.profit.best.net)).padStart(4)} | ${String(Math.round(d.profit.best.roi)).padStart(4)}% | conf ${String(d.confidence).padStart(2)} | ${d.profit.best.platformLabel.padEnd(20)} | ${d.verdict}`);
  }

  console.log("\n== Hostile feed input is neutralized at the boundary ==");
{
  const c = ctx();
  // A JSON feed is untrusted: these are the shapes a malicious or merely
  // broken one actually sends.
  const hostile = [
    { title: "PS5 disc", price: 200, url: "javascript:alert(1)" },
    { title: "PS5 disc", price: 200, url: "data:text/html,<script>alert(1)</script>" },
    { title: "PS5 disc", price: 200, url: "  HTTPS://ok.example/x  " },
    { title: "iPhone 13", price: "1e999", distanceMi: "abc", photos: "many" },
    { title: "Milwaukee 2904-22", price: -500 },
    { title: "Milwaukee 2904-22", price: 0 },
    { title: "", price: 100 },
  ];
  const norm = hostile.map((h) => A.DealFinder.normalize(h, "feed"));
  ok(norm[0].url === "" && norm[1].url === "", "javascript: and data: URLs are stripped");
  ok(norm[2].url.startsWith("HTTPS://") || norm[2].url.startsWith("https://"), `http(s) URL survives (${norm[2].url.trim()})`);
  ok(norm[3].price === 0, `price "1e999" (Infinity) neutralized to ${norm[3].price}`);
  ok(norm[3].distanceMi === null, "non-numeric distance becomes null, not NaN");
  ok(Number.isFinite(norm[3].photos), `non-numeric photo count becomes ${norm[3].photos}`);
  ok(norm[4].price === 0, "negative price floored at zero");
  ok(norm.filter((l) => l.usable).length === 3, `${norm.filter((l) => l.usable).length}/7 usable — priceless and titleless dropped`);

  const { deals, dropped } = A.scan(hostile, c, "feed");
  ok(dropped === 4, `scan reports ${dropped} dropped rather than silently shrinking`);
  ok(deals.every((d) => Number.isFinite(d.profit.best.net) && Number.isFinite(d.profit.best.roi)),
     "every surviving deal has finite money");
  ok(deals.every((d) => d.profit.best.net < 400), "no fabricated profit from a negative ask");
  ok(deals.every((d) => d.listing.url === "" || /^https?:/i.test(d.listing.url)), "no non-http scheme reaches the board");
}

console.log("\n== Every catalog entry is well-formed ==");
  let bad = [];
  for (const it of D.CATALOG) {
    if (!D.CATEGORIES[it.cat]) bad.push(it.id + ": bad cat");
    if (!D.WEIGHT[it.weight]) bad.push(it.id + ": bad weight");
    const cp = it.comps;
    if (!(cp.fast <= cp.median && cp.median <= cp.high)) bad.push(it.id + ": comp ladder out of order");
    for (const f of it.flags || []) if (!D.FLAG_NOTES[f]) bad.push(it.id + ": unknown flag " + f);
  }
  ok(bad.length === 0, "catalog integrity", bad.join("; "));
  for (const [k,c] of Object.entries(D.CATEGORIES)) {
    if (c.season.length !== 12) { fails++; console.log("  ✗ " + k + " season not 12 months"); }
    for (const p of c.platforms) if (!D.PLATFORMS[p]) { fails++; console.log("  ✗ " + k + " unknown platform " + p); }
  }
  ok(true, "category integrity");

  console.log(fails === 0 ? "\n✅ ALL PASS\n" : `\n❌ ${fails} FAILURES\n`);
  process.exit(fails ? 1 : 0);
})();
