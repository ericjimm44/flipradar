/* =====================================================================
   eBay Browse API source.

   This is the legitimate path: an official, free, documented API. It uses
   the client-credentials OAuth flow, which mints an *application* token —
   no eBay user login, no password, nothing on behalf of a person. You are
   just asking eBay's public catalogue what's for sale.

   Credentials come from developer.ebay.com → Your Account → Application
   Keys (Production keyset). They live in env vars, never in this file:

       EBAY_CLIENT_ID      your App ID
       EBAY_CLIENT_SECRET  your Cert ID

   Docs:
     https://developer.ebay.com/api-docs/buy/browse/resources/item_summary/methods/search
     https://developer.ebay.com/api-docs/static/oauth-client-credentials-grant.html
   ===================================================================== */

"use strict";

const TOKEN_URL = "https://api.ebay.com/identity/v1/oauth2/token";
const SEARCH_URL = "https://api.ebay.com/buy/browse/v1/item_summary/search";
const SCOPE = "https://api.ebay.com/oauth/api_scope";

/* eBay's condition ids → FlipRadar's grade ladder. The string labels vary
   by category ("Pre-owned", "Used", "Good - Refurbished"), but the numeric
   ids are stable, so map those and fall back to the text. */
const CONDITION_BY_ID = {
  1000: "new",        // New
  1500: "likenew",    // New other (open box)
  1750: "good",       // New with defects
  2000: "likenew",    // Certified refurbished
  2010: "likenew",    // Excellent refurbished
  2020: "excellent",  // Very good refurbished
  2030: "excellent",  // Good refurbished
  2500: "excellent",  // Seller refurbished
  3000: "excellent",  // Used — excellent
  4000: "good",       // Used — very good
  5000: "good",       // Used — good
  6000: "fair",       // Used — acceptable
  7000: "parts",      // For parts or not working
};

function conditionFrom(item) {
  const byId = CONDITION_BY_ID[Number(item.conditionId)];
  if (byId) return byId;
  const t = String(item.condition || "").toLowerCase();
  if (/for parts|not working/.test(t)) return "parts";
  if (/new|sealed/.test(t)) return "new";
  if (/open box|like new/.test(t)) return "likenew";
  if (/excellent|very good/.test(t)) return "excellent";
  if (/acceptable|fair/.test(t)) return "fair";
  if (/used|pre-?owned|good/.test(t)) return "good";
  return null; // let the app's own grader infer it from the text
}

/* Application token via client credentials. Cached for the process. */
let cached = { token: null, expires: 0 };

async function getToken(env) {
  if (cached.token && Date.now() < cached.expires - 60_000) return cached.token;

  const id = env.EBAY_CLIENT_ID;
  const secret = env.EBAY_CLIENT_SECRET;
  if (!id || !secret) {
    throw new Error("EBAY_CLIENT_ID / EBAY_CLIENT_SECRET are not set — see collector/README.md");
  }

  const res = await fetch(TOKEN_URL, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      authorization: "Basic " + Buffer.from(`${id}:${secret}`).toString("base64"),
    },
    body: new URLSearchParams({ grant_type: "client_credentials", scope: SCOPE }),
  });

  const body = await res.text();
  if (!res.ok) {
    // Never echo the body wholesale — it can contain the credential back.
    throw new Error(`eBay token request failed: HTTP ${res.status}. Check your Production keyset.`);
  }
  const json = JSON.parse(body);
  cached = { token: json.access_token, expires: Date.now() + json.expires_in * 1000 };
  return cached.token;
}

/* Map one eBay item summary onto FlipRadar's rawListing shape. */
function toListing(item, query) {
  const price = Number(item.price && item.price.value);
  const loc = item.itemLocation || {};
  const locality = [loc.city, loc.stateOrProvince].filter(Boolean).join(", ");

  return {
    id: `ebay:${item.itemId}`,
    title: item.title || "",
    body: [
      item.shortDescription || "",
      item.condition ? `Condition: ${item.condition}.` : "",
      item.seller && item.seller.feedbackPercentage
        ? `Seller ${item.seller.feedbackPercentage}% over ${item.seller.feedbackScore || 0} ratings.`
        : "",
      Array.isArray(item.buyingOptions) ? `Buying options: ${item.buyingOptions.join(", ")}.` : "",
    ].filter(Boolean).join(" "),
    price: Number.isFinite(price) ? price : 0,
    marketplace: "ebay",
    location: locality || loc.country || "",
    distanceMi: null, // eBay is nationwide; distance isn't meaningful
    condition: conditionFrom(item),
    photos: (item.thumbnailImages || []).length || (item.image ? 1 : 0),
    url: item.itemWebUrl || "",
    postedAt: item.itemCreationDate || new Date().toISOString(),
    query,
  };
}

/**
 * Search eBay for one query.
 * @param {object} cfg  { query, limit, maxPrice, conditions, sort, categoryId }
 */
async function search(cfg, env = process.env, fetchImpl = fetch) {
  const token = await getToken(env);

  const filters = [];
  if (cfg.maxPrice) filters.push(`price:[..${cfg.maxPrice}]`, "priceCurrency:USD");
  if (cfg.conditionIds && cfg.conditionIds.length) filters.push(`conditionIds:{${cfg.conditionIds.join("|")}}`);
  filters.push("buyingOptions:{FIXED_PRICE}"); // auctions need bid logic we don't model

  const params = new URLSearchParams({
    q: cfg.query,
    limit: String(Math.min(Number(cfg.limit) || 50, 200)),
    sort: cfg.sort || "newlyListed",
  });
  if (filters.length) params.set("filter", filters.join(","));
  if (cfg.categoryId) params.set("category_ids", String(cfg.categoryId));

  const res = await fetchImpl(`${SEARCH_URL}?${params}`, {
    headers: {
      authorization: `Bearer ${token}`,
      "X-EBAY-C-MARKETPLACE-ID": cfg.marketplaceId || "EBAY_US",
      accept: "application/json",
    },
  });

  if (res.status === 429) throw new Error("eBay rate limit hit — reduce queries or run less often");
  if (!res.ok) throw new Error(`eBay search "${cfg.query}" failed: HTTP ${res.status}`);

  const json = await res.json();
  return (json.itemSummaries || []).map((i) => toListing(i, cfg.query));
}

module.exports = { search, toListing, conditionFrom, getToken, CONDITION_BY_ID };
