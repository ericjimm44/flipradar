# FLIPRADAR — AI Flipping Deal Hunter

> Seven agents. One verdict: **buy** or **skip**.

A resale-arbitrage analyst that runs entirely in your browser. Feed it listings
and it identifies the exact product from messy seller text, prices it against
comps, subtracts the fees and shipping that actually come out of your payout,
scores the risk of fakes and scams, ranks everything 0–100, and alerts you only
when a deal clears every threshold you set.

No account, no server, no telemetry. Everything — your comps, your filters, your
board — lives in this browser's localStorage.

---

## Read this first: where the listings come from

FlipRadar is a static page. **It does not scrape Facebook Marketplace, Craigslist,
OfferUp, or eBay**, because a browser page can't (cross-origin reads are blocked)
and because those platforms' terms forbid it. Shipping buttons that quietly return
nothing would be worse than not shipping them.

So the input side is an adapter interface with one method,
`fetch(cfg) -> Promise<rawListing[]>`. Three adapters ship working:

| Adapter | What it does |
| --- | --- |
| **📋 Paste** | Copy a listing out of any app, paste the text. The parser pulls out price, condition, distance, location, and URL from whatever shape the text is in. One listing per blank-line-separated block. |
| **🔌 JSON feed** | Pre-wired to `feed/listings.json`, which [the included collector](collector/README.md) fills from eBay's official API on an hourly schedule. Point it at any other URL returning `[{title, price, …}]` or `{listings:[…]}` and everything downstream is identical. |
| **🧪 Demo market** | A synthetic local market so the whole pipeline is provable with nothing connected. Prices and distances jitter on each scan. Clearly labeled DEMO everywhere it appears. |

**Automated collection lives in [`collector/`](collector/README.md)** — a
dependency-free Node script driven by GitHub Actions. It reads eBay's official
Browse API (free, no user login) and any RSS/Atom feed you point it at, then
writes `feed/listings.json` for the app to poll from the same origin. No server,
no CORS, no cost.

Facebook Marketplace, OfferUp and Mercari have no legitimate automated path —
no API, login-walled, and scraping breaks their terms. Those stay on the paste
adapter, and the collector README says so plainly rather than pretending.

---

## The seven agents

Each is a pure function in [`js/agents.js`](js/agents.js): no DOM, no storage, all
knobs from a `ctx` object. Swap any one — a vision model for the identifier, a live
sold-comps API for the value analyst — without touching the other six.

| # | Agent | What it produces |
| --- | --- | --- |
| 1 | **Deal Finder** | Normalizes any source's output into one listing shape; flags asks far below the category's comp band. |
| 2 | **Product Identifier** | Brand, model, catalog match, condition grade — from text alone, even when the seller states none. Model numbers weigh most, then alias phrases, then token overlap. |
| 3 | **Market Value Analyst** | Fast-sale / median / average / top-realistic prices, plus sell-through and time-to-sale. |
| 4 | **Profit Calculator** | Fees, shipping, packing, tax → gross, net, ROI, cash-on-cash. Prices the flip on every venue that can carry the item and picks the winner. |
| 5 | **Risk Analyzer** | Counterfeits, recalls, activation locks, scam payment asks, thin demand, wrong season, margins too good to be true. Some flags hard-block a deal. |
| 6 | **Opportunity Ranker** | One 0–100 score from ROI, profit size, demand, speed, risk and ease of resale — with a confidence haircut so unverified deals can't outrank sure ones. |
| 7 | **Alert Agent** | The gate. Deals that pass get a browser notification (deduped by listing id). Deals that fail tell you *which* threshold they missed, so you tune instead of guess. |

### How the money math works

**Value.** The comp band is quoted at a baseline condition — used/"Excellent" for
most rows, sealed for the ones marked `compCondition: "new"` (retired LEGO, sealed
hobby boxes, graded slabs). The agent scales from that baseline to the condition in
front of you, then applies the category's seasonal factor for the current month.

**Venue.** Local venues fetch the category's `localFactor`, not one flat discount —
a drill sells for ~90% of its online price on Facebook, a graded Charizard for ~55%.
Freight-class items never get offered a shipping venue; sneaker platforms only see
sneakers; StockX only sees deadstock; Mercari drops out above its $2,000 listing cap.

**The number that matters at the meetup.** Every deal comes with a **max offer** —
solved by bisection, since fee schedules are piecewise — the most you can pay and
still clear both your ROI and net-profit floors. When the ask already clears them,
it tells you how much headroom you have instead.

---

## Adjustable filters

Defaults ship at the brief's numbers and every one is editable in the Filters tab:

- Minimum ROI **40%** · Minimum net profit **$75** · Max purchase price **$500**
- Max driving distance **25 mi** · Minimum confidence **85/100** · Max risk **45/100**
- Accepted conditions: New, Like New, Excellent, Good
- Excluded keywords: `damaged, parts only, missing`
- Sales tax on purchase, local-pickup-only mode, and the six ranker weights

---

## The comp book

Your own sold prices outrank every built-in estimate. Record two comps on an item
and the Market Value agent switches to your numbers and raises its confidence.
Export/import as JSON so the book survives a browser wipe — it's the most valuable
thing in the app.

## Seeded categories

Electronics · Gaming & Consoles · Cameras & Lenses · Power Tools · Musical
Instruments · High-End Bicycles · LEGO · Cards & Collectibles · Handbags &
Sneakers · Fitness · Appliances · Lawn & Outdoor

Each carries sell-through, time-to-sale, counterfeit exposure, return rate, a
12-month seasonal price curve, and the thing that actually goes wrong in that
category. ~40 specific models are seeded with comp bands and inspection notes.

---

## Honest limits

- **Estimates, not appraisals.** Every comp band, fee percentage, and sell-through
  figure is a seeded model input, current as of mid-2026 and drifting from the day
  it shipped. Verify fees against your own last payout. Record your own comps.
- **No image analysis.** Agent 2 reads text. Photo count nudges confidence; nothing
  looks at the pixels.
- **Distances are whatever the source reports.** There's no geocoding.
- **The demo market is fiction.** It exists to prove the pipeline, not to find you
  a drill.

## Install it (PWA)

Offline-first — a service worker caches the whole app, so it opens instantly with
no signal, which is exactly the situation in a garage doing a deal.

- **iPhone (Safari):** Share → *Add to Home Screen*
- **Android / desktop Chrome:** the **Install** button in the header

## Running it

No build step, no dependencies. Serve the folder over HTTP (service workers won't
register from `file://`):

```sh
python3 -m http.server 8000
```

Then open <http://localhost:8000/>.

## Tests

The agents are pure functions with no DOM and no storage, so the whole decision
pipeline runs headlessly — the test file loads the same three browser files into
a Node `vm`. No dependencies, no framework:

```sh
node test/pipeline.test.js     # the agent pipeline
node collector/test.js         # the collector (no network, no credentials)
```

It hand-checks the profit arithmetic against known values, verifies the max-offer
bisection lands exactly on the threshold boundary, and asserts the venue-routing
rules (freight items never get a shipping venue, handbags never reach StockX,
graded cards don't sell locally), the risk blocks, the seasonal curves, the comp-book
override, and the paste parser.

## Stack

Vanilla HTML/CSS/JS in four files: [`data.js`](js/data.js) (fee tables, category
priors, catalog), [`agents.js`](js/agents.js) (the pipeline),
[`sources.js`](js/sources.js) (input adapters), [`app.js`](js/app.js) (UI only —
it never does deal math, so the pipeline lifts out and runs in Node or a cron job
unchanged).

---

*Not affiliated with any marketplace. Not financial advice — verify before cash
changes hands.*
