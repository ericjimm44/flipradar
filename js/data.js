/* =====================================================================
   FLIPRADAR — reference data for the deal-hunting pipeline.

   Everything in here is a *model input*, not gospel. Fee tables change,
   comps move, seasonality shifts. Every number below is editable from the
   Settings tab (and anything you edit is stored in localStorage), so the
   engine can be re-tuned without touching code.

   Sources of truth, in the order the Market Value agent trusts them:
     1. YOUR comp book  — sold prices you recorded yourself (best signal)
     2. Catalog priors  — per-model bands seeded below
     3. Category priors — the fallback when the item isn't in the catalog
   ===================================================================== */

(() => {
  "use strict";

  /* ---------------------------------------------------------------
     WEIGHT CLASSES — drive shipping cost and whether an item is
     realistically shippable at all.
  ---------------------------------------------------------------- */
  const WEIGHT = {
    pocket: { label: "Pocket (<1 lb)", ship: 5.75, supplies: 1.0 },
    small:  { label: "Small (1–5 lb)", ship: 11.5, supplies: 2.0 },
    medium: { label: "Medium (5–20 lb)", ship: 24.0, supplies: 4.0 },
    large:  { label: "Large (20–70 lb)", ship: 55.0, supplies: 8.0 },
    freight:{ label: "Freight / local only", ship: 0, supplies: 0, localOnly: true },
  };

  /* ---------------------------------------------------------------
     PLATFORMS — fee math + how the same item prices across venues.

     fee(price) returns the total taken out of the sale by the venue.
     premium: what this venue fetches vs. the eBay-sold baseline. For the
       local venues this is only their standing against each other — the
       real local discount comes from the category's `localFactor`, since
       a drill sells fine on Facebook and a graded card does not.
     maxPrice: the venue's listing ceiling — above it, it isn't an option.
     payoutDays: how long before the cash is actually yours.
     ships: false means local-pickup only (no shipping cost, no shipping
     revenue, and the audience is limited to your driving radius).
  ---------------------------------------------------------------- */
  const PLATFORMS = {
    ebay: {
      label: "eBay", premium: 1.00, ships: true, payoutDays: 3,
      reach: 1.00, effort: 0.6,
      fee: (p) => p * 0.1335 + 0.40,
      note: "13.35% final value + $0.40/order. Highest reach, most comps.",
    },
    mercari: {
      label: "Mercari", maxPrice: 2000, premium: 0.93, ships: true, payoutDays: 4,
      reach: 0.6, effort: 0.35,
      fee: (p) => p * 0.029 + 0.50,
      note: "Buyer pays the service fee; seller keeps all but processing. $2,000 listing cap.",
    },
    poshmark: {
      label: "Poshmark", maxPrice: 5000, premium: 0.95, ships: true, payoutDays: 4,
      reach: 0.5, effort: 0.4,
      fee: (p) => (p < 15 ? 2.95 : p * 0.20),
      note: "20% over $15, flat $2.95 under. Fashion only, buyer pays shipping.",
    },
    stockx: {
      label: "StockX", premium: 1.02, ships: true, payoutDays: 5,
      reach: 0.8, effort: 0.2,
      fee: (p) => p * 0.09 + p * 0.03 + 4.0,
      note: "~9% + 3% processing + shipping label. Deadstock sneakers only.",
    },
    goat: {
      label: "GOAT", premium: 1.00, ships: true, payoutDays: 6,
      reach: 0.75, effort: 0.25,
      fee: (p) => p * 0.095 + p * 0.029 + 5.0,
      note: "~9.5% + 2.9% cashout + $5 seller fee. Used pairs accepted.",
    },
    amazon: {
      label: "Amazon", premium: 1.05, ships: true, payoutDays: 14,
      reach: 0.9, effort: 0.8,
      fee: (p) => p * 0.15 + 3.5,
      note: "15% referral + fulfillment. Gated in many brands — check first.",
    },
    fbm: {
      label: "Facebook Marketplace", premium: 1.00, ships: false, payoutDays: 0,
      reach: 0.7, effort: 0.5,
      fee: () => 0,
      note: "Local pickup, cash, zero fees, instant payout. Widest local audience.",
    },
    offerup: {
      label: "OfferUp", maxPrice: 5000, premium: 0.97, ships: false, payoutDays: 0,
      reach: 0.45, effort: 0.5,
      fee: () => 0,
      note: "Local pickup. Smaller audience than FBM in most metros.",
    },
    craigslist: {
      label: "Craigslist", premium: 0.95, ships: false, payoutDays: 0,
      reach: 0.35, effort: 0.5,
      fee: () => 0,
      note: "Local pickup. Still the best venue for tools and large goods.",
    },
  };

  /* ---------------------------------------------------------------
     CONDITION — the grade ladder, and what each grade does to value.

     The ladder is centered on EXCELLENT = 1.00, not on sealed-new, because
     the comps below are used-market prices — that's what actually sells on
     the resale platforms. New carries a premium above the baseline rather
     than every used grade taking a discount off a sealed price nobody paid.
     A catalog row whose comps really are sealed prices says so with
     `compCondition`, and the value agent divides the ratio out.
  ---------------------------------------------------------------- */
  const CONDITIONS = {
    new:      { label: "New / Sealed", mult: 1.15, rank: 6 },
    likenew:  { label: "Like New",     mult: 1.06, rank: 5 },
    excellent:{ label: "Excellent",    mult: 1.00, rank: 4 },
    good:     { label: "Good",         mult: 0.88, rank: 3 },
    fair:     { label: "Fair",         mult: 0.70, rank: 2 },
    parts:    { label: "For Parts",    mult: 0.34, rank: 1 },
  };

  /* ---------------------------------------------------------------
     CATEGORIES — the flip playbook. These are the fallback priors when
     a listing can't be matched to a specific catalog model, and they
     carry the demand/risk character of the whole category.

     sellThrough : share of listings that actually sell within 30 days
     daysToSale  : median days from list to sold at market price
     counterfeit : 0–1 likelihood you'll meet fakes in this category
     recall      : 0–1 likelihood of an active recall mattering
     returnRate  : share of shipped sales that come back
     season      : 12 multipliers, Jan→Dec, applied to resale value
  ---------------------------------------------------------------- */
  const CATEGORIES = {
    electronics: {
      label: "Electronics", icon: "📱", weight: "small",
      sellThrough: 0.84, daysToSale: 8, counterfeit: 0.18, recall: 0.04, returnRate: 0.09,
      platforms: ["ebay", "fbm", "mercari"],
      localFactor: 0.84,
      season: [1.02, .98, .97, .97, .98, .98, .97, 1.00, 1.03, 1.05, 1.10, 1.08],
      play: "Check activation lock / IMEI before cash leaves your hand. Battery health is the whole negotiation on phones and laptops.",
    },
    consoles: {
      label: "Gaming & Consoles", icon: "🎮", weight: "medium",
      sellThrough: 0.88, daysToSale: 6, counterfeit: 0.10, recall: 0.03, returnRate: 0.07,
      platforms: ["ebay", "fbm", "mercari"],
      localFactor: 0.86,
      season: [.95, .92, .92, .93, .94, .96, .97, 1.00, 1.04, 1.10, 1.22, 1.18],
      play: "November doubles your margin. Buy consoles all summer, hold to Black Friday. Always test the disc drive and both sticks for drift.",
    },
    cameras: {
      label: "Cameras & Lenses", icon: "📷", weight: "small",
      sellThrough: 0.72, daysToSale: 14, counterfeit: 0.12, recall: 0.02, returnRate: 0.11,
      platforms: ["ebay", "fbm"],
      localFactor: 0.72,
      season: [.97, .97, 1.00, 1.02, 1.03, 1.02, .99, .98, 1.00, 1.02, 1.06, 1.05],
      play: "Glass holds value better than bodies. Check for fungus, dust in the elements, and shutter count on the body.",
    },
    tools: {
      label: "Power Tools", icon: "🔧", weight: "medium",
      sellThrough: 0.86, daysToSale: 7, counterfeit: 0.22, recall: 0.06, returnRate: 0.06,
      platforms: ["fbm", "ebay", "craigslist"],
      localFactor: 0.9,
      season: [.94, .95, 1.00, 1.05, 1.06, 1.06, 1.02, 1.00, 1.00, 1.02, 1.08, 1.04],
      play: "Bare tools + a battery you already own = the highest ROI in flipping. Counterfeit Milwaukee/DeWalt batteries are everywhere — check the fuel gauge font and the cell weight.",
    },
    instruments: {
      label: "Musical Instruments", icon: "🎸", weight: "large",
      sellThrough: 0.62, daysToSale: 21, counterfeit: 0.15, recall: 0.01, returnRate: 0.08,
      platforms: ["fbm", "ebay", "craigslist"],
      localFactor: 0.82,
      season: [.98, .97, .98, .99, .99, .97, .96, 1.02, 1.06, 1.04, 1.10, 1.12],
      play: "Serial numbers date the instrument and expose fakes. Shipping a guitar is a $90 lesson — flip these locally unless the margin is huge.",
    },
    bicycles: {
      label: "High-End Bicycles", icon: "🚲", weight: "freight",
      sellThrough: 0.58, daysToSale: 24, counterfeit: 0.08, recall: 0.05, returnRate: 0.05,
      platforms: ["fbm", "craigslist"],
      localFactor: 0.88,
      season: [.88, .94, 1.06, 1.12, 1.14, 1.10, 1.02, .98, .96, .92, .86, .84],
      play: "Spring is the entire season. Always run the serial through a stolen-bike registry before you hand over cash.",
    },
    lego: {
      label: "LEGO Sets", icon: "🧱", weight: "medium",
      sellThrough: 0.68, daysToSale: 18, counterfeit: 0.14, recall: 0.01, returnRate: 0.05,
      platforms: ["ebay", "fbm", "mercari"],
      localFactor: 0.7,
      season: [.94, .93, .94, .96, .97, .98, .99, 1.02, 1.05, 1.10, 1.22, 1.16],
      play: "Retired sets sealed are the play; opened sets are only worth it if complete with minifigs. Weigh the box — a light box was opened and resealed.",
    },
    cards: {
      label: "Cards & Collectibles", icon: "🃏", weight: "pocket",
      sellThrough: 0.55, daysToSale: 26, counterfeit: 0.42, recall: 0.0, returnRate: 0.13,
      platforms: ["ebay", "mercari"],
      localFactor: 0.55,
      season: [.99, .99, 1.00, 1.00, .99, .98, .98, 1.00, 1.02, 1.04, 1.10, 1.12],
      play: "Highest counterfeit rate on this board. Raw cards are a coin flip; graded slabs with a verifiable cert number are the only safe volume play.",
    },
    fashion: {
      label: "Handbags & Sneakers", icon: "👟", weight: "small",
      sellThrough: 0.64, daysToSale: 19, counterfeit: 0.55, recall: 0.0, returnRate: 0.16,
      platforms: ["stockx", "goat", "ebay", "poshmark"],
      localFactor: 0.65,
      season: [.97, .97, .99, 1.00, 1.00, .99, .98, 1.02, 1.05, 1.04, 1.12, 1.14],
      play: "Assume fake until proven otherwise. Date codes, stitch count, box label vs. shoe size tag. If the seller won't send extra photos, walk.",
    },
    fitness: {
      label: "Fitness Equipment", icon: "🏋️", weight: "freight",
      sellThrough: 0.60, daysToSale: 20, counterfeit: 0.05, recall: 0.10, returnRate: 0.04,
      platforms: ["fbm", "craigslist", "offerup"],
      localFactor: 0.92,
      season: [1.24, 1.14, 1.04, .98, .94, .90, .88, .90, .94, .96, 1.00, 1.06],
      play: "January is a different market than July — a rack you buy in August sells for 30% more the first week of January. Bring a truck and a friend.",
    },
    appliances: {
      label: "Appliances", icon: "🔌", weight: "freight",
      sellThrough: 0.70, daysToSale: 12, counterfeit: 0.03, recall: 0.14, returnRate: 0.03,
      platforms: ["fbm", "craigslist", "offerup"],
      localFactor: 0.92,
      season: [.98, .98, 1.00, 1.02, 1.04, 1.06, 1.06, 1.04, 1.00, .98, .98, .96],
      play: "Recalls matter here more than anywhere else. Plug it in before you load it — a non-running unit is scrap steel and a wasted afternoon.",
    },
    lawn: {
      label: "Lawn & Outdoor", icon: "🌱", weight: "freight",
      sellThrough: 0.74, daysToSale: 11, counterfeit: 0.04, recall: 0.08, returnRate: 0.03,
      platforms: ["fbm", "craigslist", "offerup"],
      localFactor: 0.9,
      season: [.86, .96, 1.14, 1.22, 1.18, 1.08, 1.00, .94, .92, .88, .82, .80],
      play: "Buy mowers in October at a discount, service them, sell in April at a premium. A $12 carburetor kit is often the whole repair.",
    },
    other: {
      label: "Other", icon: "📦", weight: "medium",
      sellThrough: 0.55, daysToSale: 22, counterfeit: 0.10, recall: 0.03, returnRate: 0.08,
      platforms: ["ebay", "fbm"],
      localFactor: 0.8,
      season: [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1.05, 1.04],
      play: "No prior for this one — record two or three of your own sold comps before you trust the number.",
    },
  };

  /* ---------------------------------------------------------------
     CATALOG — per-model comp bands. `comps` are what the item sells for
     in NEW/SEALED condition; the Market Value agent applies the
     condition multiplier and the seasonal curve on top.

       avg    — mean of recent sold prices
       median — the number to actually plan around
       fast   — price that moves it in ~72 hours
       high   — best realistic outcome with patience and good photos

     Aliases are what sellers actually type. Matching is fuzzy, so
     partial and misspelled titles still land.
  ---------------------------------------------------------------- */
  const CATALOG = [
    // ---- Apple / electronics
    { id: "iphone13-128", cat: "electronics", brand: "Apple", name: "iPhone 13 128GB", model: "A2482",
      aliases: ["iphone 13", "iphone13", "i phone 13"], msrp: 699, weight: "pocket",
      comps: { avg: 322, median: 315, fast: 275, high: 375 }, sellThrough: 0.91, daysToSale: 5,
      flags: ["activation-lock", "carrier-lock"] },
    { id: "airpods-pro2", cat: "electronics", brand: "Apple", name: "AirPods Pro (2nd gen)", model: "MTJV3",
      aliases: ["airpods pro 2", "airpod pro", "airpods pro gen 2"], msrp: 249, weight: "pocket",
      comps: { avg: 148, median: 145, fast: 125, high: 175 }, sellThrough: 0.88, daysToSale: 6,
      flags: ["counterfeit-common"] },
    { id: "mba-m1", cat: "electronics", brand: "Apple", name: 'MacBook Air M1 13" 256GB', model: "A2337",
      aliases: ["macbook air m1", "mba m1", "macbook m1"], msrp: 999, weight: "small",
      comps: { avg: 445, median: 435, fast: 380, high: 520 }, sellThrough: 0.86, daysToSale: 8,
      flags: ["activation-lock", "battery-cycles"] },
    { id: "ipad-9", cat: "electronics", brand: "Apple", name: "iPad 9th gen 64GB", model: "A2602",
      aliases: ["ipad 9", "ipad 9th", "ipad 9th generation"], msrp: 329, weight: "small",
      comps: { avg: 172, median: 168, fast: 145, high: 205 }, sellThrough: 0.83, daysToSale: 9,
      flags: ["activation-lock"] },
    { id: "sonos-one", cat: "electronics", brand: "Sonos", name: "Sonos One (Gen 2)", model: "ONEG2US1",
      aliases: ["sonos one", "sonos one gen 2"], msrp: 219, weight: "small",
      comps: { avg: 118, median: 115, fast: 95, high: 140 }, sellThrough: 0.76, daysToSale: 12, flags: [] },

    // ---- Consoles
    { id: "ps5-disc", cat: "consoles", brand: "Sony", name: "PlayStation 5 (Disc)", model: "CFI-1215A",
      aliases: ["ps5", "playstation 5", "play station 5"], msrp: 499, weight: "medium",
      comps: { avg: 358, median: 350, fast: 310, high: 410 }, sellThrough: 0.93, daysToSale: 4, flags: [] },
    { id: "switch-oled", cat: "consoles", brand: "Nintendo", name: "Switch OLED", model: "HEG-001",
      aliases: ["switch oled", "nintendo switch oled"], msrp: 349, weight: "small",
      comps: { avg: 232, median: 228, fast: 200, high: 265 }, sellThrough: 0.90, daysToSale: 5,
      flags: ["joycon-drift"] },
    { id: "xbox-sx", cat: "consoles", brand: "Microsoft", name: "Xbox Series X", model: "RRT-00001",
      aliases: ["xbox series x", "series x", "xbox x"], msrp: 499, weight: "medium",
      comps: { avg: 328, median: 320, fast: 285, high: 375 }, sellThrough: 0.89, daysToSale: 5, flags: [] },
    { id: "steamdeck-oled", cat: "consoles", brand: "Valve", name: "Steam Deck OLED 512GB", model: "1030",
      aliases: ["steam deck oled", "steamdeck"], msrp: 549, weight: "small",
      comps: { avg: 405, median: 400, fast: 355, high: 460 }, sellThrough: 0.87, daysToSale: 6, flags: [] },

    // ---- Cameras
    { id: "sony-a7iii", cat: "cameras", brand: "Sony", name: "Sony A7 III Body", model: "ILCE-7M3",
      aliases: ["a7iii", "a7 iii", "sony a7 3"], msrp: 1998, weight: "small",
      comps: { avg: 1040, median: 1025, fast: 900, high: 1180 }, sellThrough: 0.74, daysToSale: 14,
      flags: ["shutter-count"] },
    { id: "canon-r6", cat: "cameras", brand: "Canon", name: "Canon EOS R6 Body", model: "4082C002",
      aliases: ["eos r6", "canon r6"], msrp: 2499, weight: "small",
      comps: { avg: 1180, median: 1150, fast: 1010, high: 1320 }, sellThrough: 0.70, daysToSale: 16,
      flags: ["shutter-count"] },
    { id: "canon-nifty", cat: "cameras", brand: "Canon", name: "Canon EF 50mm f/1.8 STM", model: "0570C002",
      aliases: ["nifty fifty", "canon 50mm 1.8", "50mm stm"], msrp: 125, weight: "pocket",
      comps: { avg: 88, median: 85, fast: 72, high: 105 }, sellThrough: 0.82, daysToSale: 9,
      flags: ["fungus-check"] },

    // ---- Power tools
    { id: "m18-fuel-hammer", cat: "tools", brand: "Milwaukee", name: "M18 FUEL Hammer Drill Kit 2904-22", model: "2904-22",
      aliases: ["m18 fuel hammer drill", "2904-22", "milwaukee hammer drill kit"], msrp: 379, weight: "medium",
      comps: { avg: 248, median: 245, fast: 215, high: 285 }, sellThrough: 0.90, daysToSale: 5,
      flags: ["counterfeit-battery"] },
    { id: "m18-battery-50", cat: "tools", brand: "Milwaukee", name: "M18 XC5.0 Battery 48-11-1850", model: "48-11-1850",
      aliases: ["m18 5.0 battery", "48-11-1850", "milwaukee 5ah"], msrp: 129, weight: "small",
      comps: { avg: 74, median: 72, fast: 60, high: 88 }, sellThrough: 0.92, daysToSale: 4,
      flags: ["counterfeit-battery"] },
    { id: "dewalt-combo-2", cat: "tools", brand: "DeWalt", name: "20V MAX XR 2-Tool Combo DCK299", model: "DCK299M2",
      aliases: ["dck299", "dewalt 2 tool combo", "20v max xr combo"], msrp: 399, weight: "medium",
      comps: { avg: 262, median: 255, fast: 225, high: 300 }, sellThrough: 0.88, daysToSale: 6,
      flags: ["counterfeit-battery"] },
    { id: "makita-lxt-2", cat: "tools", brand: "Makita", name: "18V LXT Combo XT269M", model: "XT269M",
      aliases: ["xt269", "makita lxt combo"], msrp: 349, weight: "medium",
      comps: { avg: 231, median: 225, fast: 195, high: 268 }, sellThrough: 0.84, daysToSale: 7, flags: [] },

    // ---- Instruments
    { id: "fender-player-strat", cat: "instruments", brand: "Fender", name: "Player Stratocaster (MIM)", model: "0144502",
      aliases: ["player strat", "mim strat", "fender stratocaster player"], msrp: 849, weight: "freight",
      comps: { avg: 585, median: 575, fast: 500, high: 665 }, sellThrough: 0.66, daysToSale: 18,
      flags: ["serial-check"] },
    { id: "yamaha-p125", cat: "instruments", brand: "Yamaha", name: "P-125 Digital Piano", model: "P125B",
      aliases: ["p-125", "p125", "yamaha p 125"], msrp: 749, weight: "freight",
      comps: { avg: 440, median: 430, fast: 375, high: 505 }, sellThrough: 0.71, daysToSale: 15, flags: [] },
    { id: "shure-sm7b", cat: "instruments", brand: "Shure", name: "SM7B Microphone", model: "SM7B",
      aliases: ["sm7b", "sm-7b", "shure sm7"], msrp: 399, weight: "small",
      comps: { avg: 288, median: 285, fast: 250, high: 325 }, sellThrough: 0.85, daysToSale: 7,
      flags: ["counterfeit-common"] },

    // ---- Bicycles
    { id: "trek-domane-al5", cat: "bicycles", brand: "Trek", name: "Domane AL 5", model: "AL5",
      aliases: ["domane al 5", "trek domane"], msrp: 1529, weight: "freight",
      comps: { avg: 880, median: 860, fast: 740, high: 1010 }, sellThrough: 0.58, daysToSale: 24,
      flags: ["stolen-check"] },
    { id: "specialized-allez", cat: "bicycles", brand: "Specialized", name: "Allez Sport", model: "ALLEZ",
      aliases: ["allez sport", "specialized allez"], msrp: 1300, weight: "freight",
      comps: { avg: 700, median: 685, fast: 590, high: 810 }, sellThrough: 0.56, daysToSale: 26,
      flags: ["stolen-check"] },

    // ---- LEGO
    { id: "lego-75192", cat: "lego", brand: "LEGO", name: "Millennium Falcon UCS 75192", model: "75192",
      aliases: ["75192", "ucs falcon", "millennium falcon ucs"], msrp: 849, weight: "large",
      comps: { avg: 1080, median: 1050, fast: 900, high: 1275 }, compCondition: "new", sellThrough: 0.72, daysToSale: 16,
      flags: ["sealed-premium", "counterfeit-common"] },
    { id: "lego-71043", cat: "lego", brand: "LEGO", name: "Hogwarts Castle 71043", model: "71043",
      aliases: ["71043", "hogwarts castle"], msrp: 469, weight: "large",
      comps: { avg: 605, median: 590, fast: 510, high: 700 }, compCondition: "new", sellThrough: 0.69, daysToSale: 18,
      flags: ["sealed-premium"] },
    { id: "lego-10276", cat: "lego", brand: "LEGO", name: "Colosseum 10276", model: "10276",
      aliases: ["10276", "lego colosseum"], msrp: 549, weight: "large",
      comps: { avg: 690, median: 675, fast: 585, high: 800 }, compCondition: "new", sellThrough: 0.64, daysToSale: 21,
      flags: ["sealed-premium"] },

    // ---- Cards
    { id: "psa10-charizard-base4", cat: "cards", brand: "Pokémon", name: "Charizard Base Set 4/102 (PSA graded)", model: "4/102",
      aliases: ["charizard base set", "base set charizard", "charizard 4/102"], msrp: 0, weight: "pocket",
      comps: { avg: 2400, median: 2200, fast: 1750, high: 3200 }, compCondition: "new", sellThrough: 0.61, daysToSale: 20,
      flags: ["counterfeit-high", "grade-verify"] },
    { id: "topps-chrome-hobby", cat: "cards", brand: "Topps", name: "Topps Chrome Hobby Box (sealed)", model: "CHROME-HOBBY",
      aliases: ["topps chrome hobby", "chrome hobby box"], msrp: 250, weight: "small",
      comps: { avg: 288, median: 280, fast: 245, high: 340 }, compCondition: "new", sellThrough: 0.70, daysToSale: 12,
      flags: ["resealed-risk"] },

    // ---- Fashion
    { id: "jordan1-retro-high", cat: "fashion", sneaker: true, brand: "Nike", name: "Air Jordan 1 Retro High OG", model: "555088",
      aliases: ["jordan 1 retro high", "aj1 high og", "jordan 1 og"], msrp: 180, weight: "small",
      comps: { avg: 232, median: 225, fast: 190, high: 285 }, sellThrough: 0.74, daysToSale: 12,
      flags: ["counterfeit-high", "authenticate"] },
    { id: "yeezy-350", cat: "fashion", sneaker: true, brand: "adidas", name: "Yeezy Boost 350 V2", model: "350V2",
      aliases: ["yeezy 350", "350 v2", "yeezy boost"], msrp: 230, weight: "small",
      comps: { avg: 212, median: 205, fast: 175, high: 260 }, sellThrough: 0.68, daysToSale: 15,
      flags: ["counterfeit-high", "authenticate"] },
    { id: "lv-neverfull-mm", cat: "fashion", brand: "Louis Vuitton", name: "Neverfull MM", model: "M40995",
      aliases: ["neverfull mm", "lv neverfull"], msrp: 2030, weight: "small",
      comps: { avg: 1180, median: 1150, fast: 980, high: 1400 }, sellThrough: 0.58, daysToSale: 22,
      flags: ["counterfeit-high", "authenticate", "date-code"] },
    { id: "coach-tabby", cat: "fashion", brand: "Coach", name: "Tabby Shoulder Bag 26", model: "TABBY26",
      aliases: ["coach tabby", "tabby 26"], msrp: 395, weight: "small",
      comps: { avg: 178, median: 172, fast: 148, high: 210 }, sellThrough: 0.62, daysToSale: 19,
      flags: ["counterfeit-common", "outlet-vs-retail"] },

    // ---- Fitness
    { id: "peloton-bike", cat: "fitness", brand: "Peloton", name: "Peloton Bike (original)", model: "PL-01",
      aliases: ["peloton bike", "peloton"], msrp: 1445, weight: "freight",
      comps: { avg: 520, median: 495, fast: 400, high: 640 }, sellThrough: 0.64, daysToSale: 16,
      flags: ["subscription-required"] },
    { id: "rogue-ohio-bar", cat: "fitness", brand: "Rogue", name: "Ohio Bar 20kg", model: "OB-20",
      aliases: ["rogue ohio bar", "ohio bar"], msrp: 325, weight: "large",
      comps: { avg: 245, median: 240, fast: 210, high: 280 }, sellThrough: 0.78, daysToSale: 10, flags: [] },
    { id: "bowflex-552", cat: "fitness", brand: "Bowflex", name: "SelectTech 552 Dumbbells (pair)", model: "552",
      aliases: ["bowflex 552", "selecttech 552", "adjustable dumbbells"], msrp: 429, weight: "large",
      comps: { avg: 285, median: 280, fast: 240, high: 330 }, sellThrough: 0.83, daysToSale: 8, flags: [] },

    // ---- Appliances
    { id: "dyson-v8", cat: "appliances", brand: "Dyson", name: "V8 Animal Cordless Vacuum", model: "V8",
      aliases: ["dyson v8", "v8 animal"], msrp: 399, weight: "medium",
      comps: { avg: 172, median: 168, fast: 142, high: 205 }, sellThrough: 0.80, daysToSale: 9,
      flags: ["battery-degrades"] },
    { id: "kitchenaid-pro5", cat: "appliances", brand: "KitchenAid", name: "Professional 5 Plus Mixer", model: "KV25G0X",
      aliases: ["kitchenaid pro 5", "kitchenaid mixer"], msrp: 449, weight: "large",
      comps: { avg: 238, median: 232, fast: 200, high: 275 }, sellThrough: 0.76, daysToSale: 11, flags: [] },

    // ---- Lawn
    { id: "honda-hrx217", cat: "lawn", brand: "Honda", name: "HRX217 Mower", model: "HRX217VKA",
      aliases: ["hrx217", "honda hrx"], msrp: 799, weight: "freight",
      comps: { avg: 430, median: 420, fast: 360, high: 495 }, sellThrough: 0.79, daysToSale: 9,
      flags: ["carb-service"] },
    { id: "ego-mower-21", cat: "lawn", brand: "EGO", name: 'Power+ 21" Mower LM2135', model: "LM2135",
      aliases: ["ego mower", "lm2135", "ego lm21"], msrp: 599, weight: "freight",
      comps: { avg: 352, median: 345, fast: 295, high: 405 }, sellThrough: 0.81, daysToSale: 8,
      flags: ["battery-degrades"] },
    { id: "stihl-ms170", cat: "lawn", brand: "Stihl", name: "MS 170 Chainsaw", model: "MS170",
      aliases: ["ms 170", "stihl chainsaw ms170"], msrp: 219, weight: "medium",
      comps: { avg: 152, median: 148, fast: 128, high: 178 }, sellThrough: 0.77, daysToSale: 10,
      flags: ["carb-service"] },
  ];

  /* ---------------------------------------------------------------
     RISK SIGNALS — regexes the Risk Analyzer runs over the raw text.
     weight is added to the risk score (0–100); `kills` marks a signal
     that should hard-block the deal regardless of margin.
  ---------------------------------------------------------------- */
  const RISK_SIGNALS = [
    { id: "parts", label: "Sold for parts / not working", weight: 45, kills: true,
      re: /\b(for parts|parts only|not working|doesn'?t (work|turn on)|as[- ]is,? no|broken|dead|won'?t (power|turn) on)\b/i },
    { id: "icloud", label: "Activation / iCloud locked", weight: 50, kills: true,
      re: /\b(icloud lock|activation lock|find my (iphone|ipad) on|locked to (an )?account|bad esn|blacklist)/i },
    { id: "cracked", label: "Cracked screen or housing", weight: 22,
      re: /\b(crack(ed)?|shatter(ed)?|spider(ed)? screen|chipped glass)\b/i },
    { id: "missing", label: "Missing accessories", weight: 14,
      re: /\b(no (charger|cable|battery|remote|box|case|controller)|missing (pieces|parts|charger|battery|manual)|charger not included)\b/i },
    { id: "wire", label: "Wire / gift-card / crypto payment ask", weight: 40, kills: true,
      re: /\b(zelle only|wire transfer|gift card|western union|bitcoin|crypto|cash ?app only|venmo first|deposit to hold)\b/i },
    { id: "shiponly", label: "Ships only / won't meet — classic local scam", weight: 35,
      re: /\b(will ship (it )?(to you|after payment)|shipping only|can'?t meet|out of (state|country)|overseas)\b/i },
    { id: "stockphoto", label: "Stock photo, no real photos", weight: 20,
      re: /\b(stock (photo|image)|photo for reference|pic(ture)?s? on request)\b/i },
    { id: "replica", label: "Replica / rep / unauthorized language", weight: 60, kills: true,
      re: /\b(replica|rep(s)?\b|unauthorized|ua batch|mirror quality|inspired by|dupe)\b/i },
    { id: "noauth", label: "No proof of authenticity on a faked brand", weight: 25,
      re: /\b(no (receipt|box|dust ?bag|papers|coa)|authenticity unknown|not sure if (real|authentic))\b/i },
    { id: "urgency", label: "Manufactured urgency", weight: 10,
      re: /\b(must go today|first come|need gone (today|asap)|moving (tomorrow|today)|leaving (town|country))\b/i },
    { id: "water", label: "Water damage", weight: 30,
      re: /\b(water damage|liquid damage|got wet|submerged)\b/i },
    { id: "bundle", label: "Bundle / mystery lot — hard to value", weight: 12,
      re: /\b(mystery (box|lot)|assorted lot|bulk lot|as pictured lot|huge lot)\b/i },
    { id: "resealed", label: "Possibly resealed", weight: 18,
      re: /\b(resealed|opened once|shrink ?wrap replaced|tape looks)\b/i },
  ];

  /* Model-level flags → plain-English inspection steps. */
  const FLAG_NOTES = {
    "activation-lock": "Make the seller sign out of iCloud and factory-reset in front of you.",
    "carrier-lock": "Check carrier status — a locked phone is worth 25–40% less.",
    "battery-cycles": "Settings → Battery Health. Under 85% costs you a $60 replacement.",
    "battery-degrades": "Cordless batteries die quietly. Run it for two full minutes before paying.",
    "counterfeit-battery": "Fake M18/20V packs are everywhere. Compare weight and the fuel-gauge font to a real one.",
    "counterfeit-common": "Frequently counterfeited. Check serial, packaging print quality, and pairing behavior.",
    "counterfeit-high": "Counterfeits dominate this market. Only buy with authentication or verifiable provenance.",
    "authenticate": "Route through StockX/GOAT authentication rather than selling it yourself.",
    "date-code": "Check the date code and heat-stamp font against a reference guide.",
    "outlet-vs-retail": "Outlet-line items look identical but sell for far less. Check the creed patch / style code.",
    "grade-verify": "Look the cert number up on the grader's site — slab swaps are a real thing.",
    "resealed-risk": "Sealed boxes get searched and resealed. Weigh it if you can.",
    "sealed-premium": "Sealed is the whole premium here. An opened set loses ~35%.",
    "shutter-count": "Ask for the shutter count. Over 150k on a body is a discount, not a deal.",
    "fungus-check": "Shine a light through the lens at an angle and look for haze or web-like fungus.",
    "joycon-drift": "Test both sticks in the system menu for drift.",
    "serial-check": "Serial dates the instrument and exposes counterfeits. Look it up before paying.",
    "stolen-check": "Run the frame serial through a stolen-bike registry (Bike Index / Project 529).",
    "carb-service": "Won't start usually means a $12 carburetor kit — budget an hour of labor.",
    "subscription-required": "Buyers know it needs a monthly subscription. That caps resale hard.",
  };

  /* Small, editable recall list — matched by brand + keyword. */
  const RECALLS = [
    { match: /peloton\s+tread\+?/i, note: "Peloton Tread+ — rear-roller entrapment recall." },
    { match: /onewheel/i, note: "Future Motion Onewheel — nose-dive recall on several models." },
    { match: /(fisher[- ]?price|rock ?'?n ?play)/i, note: "Rock 'n Play style sleepers — recalled, don't resell." },
    { match: /boppy.*lounger/i, note: "Boppy Newborn Lounger — recalled." },
    { match: /anker.*(535|powercore 10000)/i, note: "Some Anker power banks recalled for fire risk — check lot number." },
  ];

  /* ---------------------------------------------------------------
     DEMO FEED — a synthetic local market so the whole pipeline runs
     end-to-end with nothing plugged in. Prices/distances are randomized
     per scan around these anchors. Clearly labeled DEMO in the UI.
  ---------------------------------------------------------------- */
  const DEMO_LISTINGS = [
    { title: "Milwaukee M18 Fuel hammer drill kit 2904-22 - barely used", price: 150, cond: "excellent",
      body: "Bought for a bathroom remodel, used maybe twice. Comes with two 5.0 batteries, charger, hard case.",
      loc: "Northside", dist: 6, mp: "fbm" },
    { title: "PS5 disc version w/ controller", price: 230, cond: "good",
      body: "Works great, adult owned, no box. Includes one controller and all cables.",
      loc: "Riverbend", dist: 11, mp: "offerup" },
    { title: "iPhone 13 128gb unlocked", price: 205, cond: "good",
      body: "Small scratch on the back glass, screen is perfect. Battery health 89%. Clean IMEI, will reset for you.",
      loc: "Downtown", dist: 4, mp: "fbm" },
    { title: "LEGO Star Wars 75192 Millennium Falcon SEALED", price: 620, cond: "new",
      body: "Never opened, kept in a smoke-free closet. Box has one small corner ding.",
      loc: "Westlake", dist: 18, mp: "craigslist" },
    { title: "Louis Vuitton Neverfull MM bag", price: 380, cond: "good",
      body: "Inherited from my aunt, not sure if real, no receipt or dust bag. Some patina on the handles.",
      loc: "Eastgate", dist: 9, mp: "fbm" },
    { title: "Peloton bike, moving must sell today", price: 300, cond: "good",
      body: "Original Peloton bike. Screen works. Moving tomorrow, first come first serve, cash only.",
      loc: "Hillcrest", dist: 21, mp: "craigslist" },
    { title: "Sony a7iii body only 12k actuations", price: 780, cond: "excellent",
      body: "Two batteries, original box, strap unused. Shutter count 12,400. No scratches on the sensor.",
      loc: "Midtown", dist: 14, mp: "fbm" },
    { title: "iPhone 12 pro — FOR PARTS, icloud locked", price: 60, cond: "parts",
      body: "Screen good but it is activation locked, previous owner unreachable. Parts only.",
      loc: "Southport", dist: 7, mp: "offerup" },
    { title: "Jordan 1 retro high og size 10.5", price: 120, cond: "likenew",
      body: "Worn twice, no box. Great condition. Selling to fund another pair.",
      loc: "Downtown", dist: 3, mp: "fbm" },
    { title: "Bowflex SelectTech 552 adjustable dumbbells pair", price: 175, cond: "good",
      body: "Both dials work smoothly, includes stand. Barely used after the new year.",
      loc: "Northside", dist: 8, mp: "craigslist" },
    { title: "Honda HRX217 self propelled mower - runs rough", price: 120, cond: "fair",
      body: "Starts but stalls under load, probably needs a carb clean. Bagger included.",
      loc: "Farm Road", dist: 27, mp: "craigslist" },
    { title: "Dyson V8 animal cordless vacuum", price: 95, cond: "good",
      body: "Works, battery runs about 12 minutes now. All attachments included.",
      loc: "Riverbend", dist: 12, mp: "fbm" },
    { title: "Yamaha P-125 digital piano with stand and bench", price: 260, cond: "excellent",
      body: "Kid quit lessons. Everything included, pedal too. Barely played.",
      loc: "Westlake", dist: 16, mp: "fbm" },
    { title: "Yeezy Boost 350 V2 size 11 — great reps", price: 65, cond: "likenew",
      body: "Best quality reps, comes with box. UA batch, nobody can tell.",
      loc: "Eastgate", dist: 10, mp: "offerup" },
    { title: "DeWalt 20V max xr 2 tool combo DCK299M2 new in box", price: 210, cond: "new",
      body: "Won it at a work raffle, still sealed. Two 4.0Ah batteries included.",
      loc: "Industrial Row", dist: 19, mp: "fbm" },
    { title: "Nintendo Switch OLED white — mint", price: 165, cond: "likenew",
      body: "Adult owned, dock and all cables, original box. No drift.",
      loc: "Midtown", dist: 5, mp: "mercari" },
    { title: "AirPods Pro 2 sealed, unwanted gift", price: 85, cond: "new",
      body: "Sealed, will ship only, can't meet in person. Zelle payment please.",
      loc: "Unknown", dist: 2, mp: "fbm" },
    { title: "Trek Domane AL 5 road bike 56cm", price: 470, cond: "excellent",
      body: "Serviced last month, new bar tape and tires. Original owner, have the receipt.",
      loc: "Hillcrest", dist: 22, mp: "craigslist" },
    { title: "Shure SM7B microphone with cloudlifter", price: 240, cond: "likenew",
      body: "Streaming setup teardown. Original box, mount, and windscreen included.",
      loc: "Downtown", dist: 6, mp: "fbm" },
    { title: "KitchenAid Professional 5 plus mixer, red", price: 110, cond: "good",
      body: "Used a handful of times for holiday baking. Bowl and three attachments.",
      loc: "Northside", dist: 13, mp: "offerup" },
    { title: "Xbox Series X + extra controller", price: 245, cond: "good",
      body: "Works perfectly, kids upgraded. No box but all cables there.",
      loc: "Southport", dist: 9, mp: "fbm" },
    { title: "EGO Power+ 21in mower LM2135 with 7.5ah battery", price: 240, cond: "excellent",
      body: "Two seasons of light use, battery holds a full charge. Charger included.",
      loc: "Farm Road", dist: 24, mp: "craigslist" },
  ];

  /* ---------------------------------------------------------------
     DEFAULT FILTERS — the adjustable thresholds from the brief.
  ---------------------------------------------------------------- */
  const DEFAULT_FILTERS = {
    minRoi: 40,            // %
    minNet: 75,            // $
    maxPrice: 500,         // $
    maxDistance: 25,       // miles
    minConfidence: 85,     // 0–100
    maxRisk: 45,           // reject anything the Risk Analyzer scores above this
    minScore: 0,           // opportunity score gate (0 = off)
    conditions: ["new", "likenew", "excellent", "good"],
    categories: Object.keys(CATEGORIES),
    salesTaxPct: 0,        // tax paid on purchase, if any
    includeShipping: true, // allow shipped resale, not just local
    notify: false,         // browser notifications for passing deals
    excludeKeywords: "damaged, parts only, missing",
  };

  window.FLIP_DATA = {
    WEIGHT, PLATFORMS, CONDITIONS, CATEGORIES, CATALOG,
    RISK_SIGNALS, FLAG_NOTES, RECALLS, DEMO_LISTINGS, DEFAULT_FILTERS,
  };
})();
