# The collector

This is what turns FlipRadar from a calculator into a hunter. It runs on a
schedule, pulls listings from sources you configure, and writes
`feed/listings.json` — which GitHub Pages serves from the *same origin* as the
app. No CORS to configure, no server to rent, no cost.

```
  eBay Browse API ──┐
                    ├──> collect.js ──> feed/listings.json ──> the app
  any RSS feed ─────┘        ▲                                  (polls it)
                             │
                     GitHub Actions, hourly
```

---

## What can and cannot be collected

Be clear-eyed about this before you start.

| Source | Status |
| --- | --- |
| **eBay** | ✅ **Official free API.** Documented, supported, no user login. This is the one that matters — eBay is both a place to buy underpriced items and the place your comps come from. |
| **Any RSS/Atom feed** | ✅ Auction houses, estate-sale aggregators, liquidators, municipal surplus. Published specifically so machines can read them. You supply the URL. |
| **Facebook Marketplace** | ❌ No API. Login-walled, actively blocked, and scraping it violates Meta's terms. There is no version of this that keeps working. Use the app's paste box. |
| **OfferUp, Mercari** | ❌ Private APIs only. Same answer. |
| **Craigslist** | ⚠️ Publishes RSS, but its terms prohibit automated access and it has enforced that in court. The generic RSS source *can* read it. Whether you should is your call, and the consequence is yours too. |

The `rss` source is deliberately generic rather than written against any
particular site — a feed existing is not the same as permission to consume it,
so the decision stays with you rather than being baked into the code.

---

## Setup

### 1. Get eBay API credentials (free, ~10 minutes)

1. Sign in at **developer.ebay.com** and join the eBay Developers Program.
2. Go to **Your Account → Application Keys**.
3. Under **Production**, create a keyset. You want two values:
   - **App ID (Client ID)**
   - **Cert ID (Client Secret)**

You do *not* need a user token, a redirect URL, or "keyset for a user." The
collector uses the client-credentials flow, which mints an application token
that only reads public listing data.

### 2. Add them as repository secrets

**Settings → Secrets and variables → Actions → New repository secret**

| Name | Value |
| --- | --- |
| `EBAY_CLIENT_ID` | your App ID |
| `EBAY_CLIENT_SECRET` | your Cert ID |

They are write-only once saved and never appear in logs. Never put them in
`config.json` — that file is committed, secrets are not.

### 3. Edit what it searches for

`collector/config.json` ships with five searches. Each job is one query:

```json
{
  "source": "ebay",
  "query": "milwaukee m18 fuel kit",
  "maxPrice": 400,
  "limit": 50,
  "conditionIds": [1000, 1500, 2500, 3000, 4000, 5000],
  "sort": "newlyListed"
}
```

Write queries the way you'd search yourself. Narrow beats broad — `"dewalt
dck299m2"` finds deals, `"tools"` finds noise. Keep the total under ~40 jobs so
you stay well inside eBay's rate limits.

For an RSS source:

```json
{ "source": "rss", "url": "https://somewhere.example/feed.rss", "marketplace": "auction" }
```

### 4. Turn the schedule on

The workflow at `.github/workflows/collect.yml` runs hourly. It's already
committed — go to the **Actions** tab and enable workflows if GitHub asks. Hit
**Run workflow** to trigger the first run by hand.

Each run commits `feed/listings.json` only when something changed, so the
history stays readable.

### 5. Nothing to do in the app

The Sources tab's feed box is pre-filled with this repo's own
`feed/listings.json`. Open the app, go to **Sources → JSON feed → Fetch &
scan**, and the deals arrive already scored.

---

## Running it locally

```sh
export EBAY_CLIENT_ID=...
export EBAY_CLIENT_SECRET=...
node collector/collect.js            # writes feed/listings.json
node collector/collect.js --dry-run  # prints, writes nothing
```

## Tests

```sh
node collector/test.js
```

No network and no credentials — the API payload shapes are fixtures. Covers the
eBay condition-id ladder, the search request it builds (including that auctions
are excluded, since we don't model bidding), RSS and Atom parsing, price
extraction from unstructured titles, and that hostile feed content can't smuggle
a `javascript:` link through.

---

## How it behaves

- **One dead source doesn't kill the run.** Failures are recorded in the feed's
  `problems` array and the other sources still write. The run only fails if
  *every* source failed.
- **Listings persist for 48 hours** after they were last seen, so a good deal
  doesn't vanish because it fell off page one. Capped at 400.
- **Ids are namespaced** (`ebay:v1|123...`), so the same item from two sources
  can't double-count, and the app's alert dedupe keeps working across runs.
- **No price, no entry.** A listing whose price can't be parsed is dropped
  rather than guessed at.
- **Auctions are excluded** from eBay results — the profit model assumes a
  fixed ask, and bidding needs logic the app doesn't have.

## If something breaks

| Symptom | Cause |
| --- | --- |
| `EBAY_CLIENT_ID / EBAY_CLIENT_SECRET are not set` | Secrets missing, or you're running locally without exporting them. |
| `eBay token request failed: HTTP 400` | Using Sandbox keys instead of Production, or the App ID and Cert ID are swapped. |
| `HTTP 429` / rate limit | Too many jobs or too frequent a schedule. Trim jobs or move the cron to every few hours. |
| Feed updates but the app shows nothing | The app drops listings below your filter thresholds. Switch the board to **Everything scanned** to see them all with rejection reasons. |
| App shows stale deals | Hard-refresh once. The service worker serves the feed network-first, but the old worker caches until it's replaced. |
