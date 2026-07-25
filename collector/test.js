/* =====================================================================
   Collector tests. No network, no credentials — the eBay and RSS payload
   shapes are fixtures, so this runs anywhere including CI on a fork.

       node collector/test.js
   ===================================================================== */

"use strict";

const ebay = require("./sources/ebay");
const rss = require("./sources/rss");

let fails = 0;
const ok = (cond, msg, extra = "") => {
  if (!cond) { fails++; console.log("  ✗ " + msg, extra); } else console.log("  ✓ " + msg);
};

/* ---- eBay ---------------------------------------------------------- */
console.log("\n== eBay item mapping ==");
{
  const item = {
    itemId: "v1|123456789|0",
    title: "Milwaukee 2904-22 M18 FUEL Hammer Drill Kit",
    condition: "Pre-owned",
    conditionId: "3000",
    price: { value: "185.00", currency: "USD" },
    itemWebUrl: "https://www.ebay.com/itm/123456789",
    thumbnailImages: [{ imageUrl: "https://i.ebayimg.com/a.jpg" }, { imageUrl: "https://i.ebayimg.com/b.jpg" }],
    itemLocation: { city: "Toledo", stateOrProvince: "OH", country: "US" },
    seller: { feedbackPercentage: "99.4", feedbackScore: 1820 },
    buyingOptions: ["FIXED_PRICE"],
    itemCreationDate: "2026-07-25T12:00:00.000Z",
  };
  const l = ebay.toListing(item, "milwaukee m18");
  ok(l.id === "ebay:v1|123456789|0", "id is namespaced so it can't collide with another source");
  ok(l.price === 185, `price parsed from string to ${l.price}`);
  ok(l.condition === "excellent", `conditionId 3000 → ${l.condition}`);
  ok(l.location === "Toledo, OH", `location "${l.location}"`);
  ok(l.photos === 2, "photo count carried through");
  ok(l.marketplace === "ebay" && l.url.startsWith("https://"), "marketplace and url set");
  ok(/99.4%/.test(l.body), "seller reputation folded into the body text");
  ok(l.distanceMi === null, "distance is null, not a fabricated number");
}

console.log("\n== eBay condition ladder ==");
{
  const cases = [[1000, "new"], [1500, "likenew"], [2500, "excellent"], [4000, "good"], [6000, "fair"], [7000, "parts"]];
  for (const [id, want] of cases) {
    const got = ebay.conditionFrom({ conditionId: id });
    ok(got === want, `conditionId ${id} → ${want}`, `got ${got}`);
  }
  ok(ebay.conditionFrom({ conditionId: 9999, condition: "For parts or not working" }) === "parts",
     "unknown id falls back to the text label");
  ok(ebay.conditionFrom({}) === null, "no signal returns null so the app can infer it");
}

console.log("\n== eBay search request shape ==");
{
  let captured = null;
  const fakeFetch = async (url, opts) => {
    captured = { url, opts };
    return { ok: true, status: 200, json: async () => ({ itemSummaries: [] }) };
  };
  // Pre-seed the token cache by calling through a stubbed token endpoint.
  const env = { EBAY_CLIENT_ID: "id", EBAY_CLIENT_SECRET: "secret" };
  global.fetch = async (url) => {
    if (String(url).includes("identity/v1/oauth2/token")) {
      return { ok: true, status: 200, text: async () => JSON.stringify({ access_token: "tok", expires_in: 7200 }) };
    }
    throw new Error("unexpected " + url);
  };
  return ebay.search({ query: "ps5", maxPrice: 400, limit: 25, conditionIds: [3000, 4000] }, env, fakeFetch)
    .then(() => {
      const u = new URL(captured.url);
      ok(u.searchParams.get("q") === "ps5", "query passed through");
      ok(u.searchParams.get("limit") === "25", "limit passed through");
      ok(/price:\[\.\.400\]/.test(u.searchParams.get("filter")), `price ceiling in filter: ${u.searchParams.get("filter")}`);
      ok(/conditionIds:\{3000\|4000\}/.test(u.searchParams.get("filter")), "condition ids in filter");
      ok(/buyingOptions:\{FIXED_PRICE\}/.test(u.searchParams.get("filter")), "auctions excluded — we don't model bidding");
      ok(captured.opts.headers.authorization === "Bearer tok", "bearer token attached");
      ok(captured.opts.headers["X-EBAY-C-MARKETPLACE-ID"] === "EBAY_US", "marketplace header set");
      runRss();
    });
}

/* ---- RSS ----------------------------------------------------------- */
function runRss() {
  console.log("\n== RSS parsing ==");
  const xml = `<?xml version="1.0"?>
  <rss version="2.0"><channel>
    <item>
      <title>Milwaukee M18 Fuel drill kit - $150 (Northside)</title>
      <link>https://example.com/a</link>
      <description><![CDATA[<p>Used twice. 12 miles from downtown. Two 5.0 batteries &amp; charger.</p>]]></description>
      <guid>abc-1</guid>
      <pubDate>Fri, 24 Jul 2026 18:00:00 GMT</pubDate>
      <enclosure url="https://example.com/a.jpg" type="image/jpeg"/>
    </item>
    <item>
      <title>Estate lot, price: 1250 USD</title>
      <link>https://example.com/b</link>
      <description>No photos available</description>
      <guid>abc-2</guid>
    </item>
    <item>
      <title>Free kittens</title>
      <link>https://example.com/c</link>
      <description>no price at all</description>
      <guid>abc-3</guid>
    </item>
  </channel></rss>`;

  const rows = rss.parse(xml, { marketplace: "auction" });
  ok(rows.length === 3, `parsed ${rows.length} items`);
  ok(rows[0].price === 150, `"$150" in title → ${rows[0].price}`);
  ok(rows[0].distanceMi === 12, `"12 miles" in body → ${rows[0].distanceMi}`);
  ok(rows[0].photos === 1, "enclosure counts as a photo");
  ok(!/<p>|&amp;/.test(rows[0].body) && /batteries & charger/.test(rows[0].body),
     `CDATA/HTML/entities cleaned: "${rows[0].body}"`);
  ok(rows[0].id === "auction:abc-1", "guid namespaced by marketplace");
  ok(rows[1].price === 1250, `"price: 1250 USD" → ${rows[1].price}`);
  ok(rows[2].price === 0, "no price → 0, so the app drops it rather than guessing");

  console.log("\n== Atom form ==");
  const atom = `<feed xmlns="http://www.w3.org/2005/Atom">
    <entry><title>Trek Domane AL 5 — $700</title><link href="https://example.com/d"/>
    <id>atom-1</id><summary>56cm, serviced</summary><updated>2026-07-25T10:00:00Z</updated></entry>
  </feed>`;
  const a = rss.parse(atom, { marketplace: "auction" });
  ok(a.length === 1 && a[0].price === 700, `atom entry parsed, price ${a[0] && a[0].price}`);
  ok(a[0].url === "https://example.com/d", "atom link href extracted");

  console.log("\n== Injection safety of feed text ==");
  const nasty = rss.parse(`<rss><channel><item>
    <title>Deal &lt;script&gt;alert(1)&lt;/script&gt; $99</title>
    <link>javascript:alert(1)</link><guid>x</guid>
    <description>&lt;img src=x onerror=alert(1)&gt;</description>
  </item></channel></rss>`, {});
  ok(nasty[0].price === 99, "price still parsed out of hostile title");
  ok(nasty[0].url === "", `non-http link dropped by the parser ("${nasty[0].url}")`);
  console.log("    (the app also re-validates every url and escapes all text on render)");

  console.log(fails === 0 ? "\n✅ ALL PASS\n" : `\n❌ ${fails} FAILURES\n`);
  process.exit(fails ? 1 : 0);
}
