/* =====================================================================
   Generic RSS / Atom source.

   Deliberately not written against any one site. A great many listing
   sources publish RSS precisely so machines can read it — auction houses,
   estate-sale aggregators, liquidators, municipal surplus, some
   classifieds. Point this at any of them.

   You supply the feed URL, so you decide what you're reading and whether
   that site's terms permit it. Some classifieds publish RSS while their
   terms still forbid automated access; a feed existing is not the same as
   permission to consume it. Check before you enable one.

   Prices are rarely structured in RSS, so they get pulled out of the title
   and description the same way the app's paste parser does it.
   ===================================================================== */

"use strict";

/* Minimal, dependency-free feed parsing. RSS and Atom differ enough in
   naming to be worth handling both, and not enough to justify a library. */
function extractItems(xml) {
  const blocks = [];
  const re = /<(item|entry)\b[\s\S]*?<\/\1>/gi;
  let m;
  while ((m = re.exec(xml))) blocks.push(m[0]);
  return blocks;
}

function tag(block, name) {
  const m = block.match(new RegExp(`<${name}\\b[^>]*>([\\s\\S]*?)</${name}>`, "i"));
  return m ? decode(m[1]) : "";
}

function linkOf(block) {
  const plain = tag(block, "link");
  if (plain && /^https?:/i.test(plain.trim())) return plain.trim();
  // Atom: <link href="..."/>
  const m = block.match(/<link\b[^>]*href=["']([^"']+)["']/i);
  return m ? m[1] : "";
}

function decode(s) {
  return String(s)
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/<[^>]+>/g, " ")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

/* Price from anywhere in the text: "$1,250", "1250 USD", "Price: 1250". */
function priceFrom(text) {
  const dollar = text.match(/\$\s?([\d,]+(?:\.\d{2})?)/);
  if (dollar) return Number(dollar[1].replace(/,/g, ""));
  const usd = text.match(/\b([\d,]+(?:\.\d{2})?)\s*(?:usd|dollars)\b/i);
  if (usd) return Number(usd[1].replace(/,/g, ""));
  const labeled = text.match(/\bprice\s*[:=]\s*([\d,]+(?:\.\d{2})?)/i);
  if (labeled) return Number(labeled[1].replace(/,/g, ""));
  return 0; // the app drops price-less listings rather than guessing
}

function distanceFrom(text) {
  const m = text.match(/\b(\d{1,3}(?:\.\d)?)\s*(?:mi|miles)\b/i);
  return m ? Number(m[1]) : null;
}

/**
 * @param {object} cfg { url, marketplace, label }
 */
async function fetchFeed(cfg, _env = process.env, fetchImpl = fetch) {
  if (!cfg.url) throw new Error("rss source needs a url");
  const res = await fetchImpl(cfg.url, {
    headers: {
      accept: "application/rss+xml, application/atom+xml, application/xml, text/xml",
      // Identify honestly rather than impersonating a browser.
      "user-agent": "FlipRadar-Collector/1.0 (personal resale research; +https://github.com/ericjimm44/flipradar)",
    },
  });
  if (!res.ok) throw new Error(`feed ${cfg.url} returned HTTP ${res.status}`);
  return parse(await res.text(), cfg);
}

function parse(xml, cfg = {}) {
  return extractItems(xml).map((block) => {
    const title = tag(block, "title");
    const desc = tag(block, "description") || tag(block, "summary") || tag(block, "content");
    const text = `${title} ${desc}`;
    const url = linkOf(block);
    return {
      id: `${cfg.marketplace || "rss"}:${tag(block, "guid") || tag(block, "id") || url || title}`,
      title,
      body: desc,
      price: priceFrom(text),
      marketplace: cfg.marketplace || "rss",
      location: cfg.location || "",
      distanceMi: distanceFrom(text),
      condition: null, // let the app grade it from the wording
      photos: /<(media:content|enclosure)\b/i.test(block) ? 1 : 0,
      url,
      postedAt: tag(block, "pubDate") || tag(block, "dc:date") || tag(block, "updated") || new Date().toISOString(),
    };
  });
}

module.exports = { fetchFeed, parse, priceFrom, decode };
