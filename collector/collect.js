#!/usr/bin/env node
/* =====================================================================
   FlipRadar collector.

   Runs the configured sources, merges what they return, and writes the
   JSON feed the app already knows how to read. No dependencies — Node 20+
   has fetch built in.

       node collector/collect.js                 # uses collector/config.json
       node collector/collect.js --dry-run       # print, don't write

   The output lands at feed/listings.json, which GitHub Pages serves from
   the same origin as the app — so there's no CORS to configure and no
   server to run. The included GitHub Action does this on a schedule.
   ===================================================================== */

"use strict";

const fs = require("fs");
const path = require("path");

const ebay = require("./sources/ebay");
const rss = require("./sources/rss");

const SOURCES = { ebay: ebay.search, rss: rss.fetchFeed };

const ROOT = path.join(__dirname, "..");
const OUT = path.join(ROOT, "feed", "listings.json");
const CONFIG = path.join(__dirname, "config.json");

/* Keep a listing on the board for this long after we last saw it, so a
   deal doesn't vanish the moment it drops off page one of a search. */
const RETAIN_HOURS = 48;
const MAX_LISTINGS = 400;

function loadConfig() {
  if (!fs.existsSync(CONFIG)) {
    throw new Error(`No ${path.relative(ROOT, CONFIG)} — copy config.example.json to config.json and edit it.`);
  }
  return JSON.parse(fs.readFileSync(CONFIG, "utf8"));
}

function loadExisting() {
  try {
    const prev = JSON.parse(fs.readFileSync(OUT, "utf8"));
    return Array.isArray(prev.listings) ? prev.listings : [];
  } catch (_) {
    return [];
  }
}

async function main() {
  const dryRun = process.argv.includes("--dry-run");
  const config = loadConfig();
  const jobs = (config.jobs || []).filter((j) => j.enabled !== false);

  if (!jobs.length) {
    console.error("No enabled jobs in config.json — nothing to collect.");
    process.exit(1);
  }

  const collected = [];
  const problems = [];

  for (const job of jobs) {
    const runner = SOURCES[job.source];
    if (!runner) { problems.push(`unknown source "${job.source}"`); continue; }
    const label = `${job.source}:${job.query || job.url || ""}`.slice(0, 60);
    try {
      const rows = await runner(job);
      collected.push(...rows);
      console.log(`  ✓ ${label} → ${rows.length}`);
    } catch (err) {
      // One dead source must not kill the run — the others still have value.
      problems.push(`${label}: ${err.message}`);
      console.error(`  ✗ ${label} → ${err.message}`);
    }
    if (job.pauseMs) await new Promise((r) => setTimeout(r, job.pauseMs));
  }

  // Merge with what we already had, newest wins, then age out and cap.
  const cutoff = Date.now() - RETAIN_HOURS * 3600_000;
  const byId = new Map();
  for (const l of loadExisting()) byId.set(l.id, l);
  for (const l of collected) byId.set(l.id, { ...byId.get(l.id), ...l, seenAt: new Date().toISOString() });

  const listings = [...byId.values()]
    .filter((l) => l.price > 0 && l.title)
    .filter((l) => new Date(l.seenAt || l.postedAt).getTime() > cutoff)
    .sort((a, b) => new Date(b.seenAt || b.postedAt) - new Date(a.seenAt || a.postedAt))
    .slice(0, MAX_LISTINGS);

  const payload = {
    generatedAt: new Date().toISOString(),
    sources: jobs.map((j) => `${j.source}:${j.query || j.url || ""}`),
    fetched: collected.length,
    kept: listings.length,
    problems,
    listings,
  };

  console.log(`\n${collected.length} fetched · ${listings.length} on the feed · ${problems.length} source problems`);

  if (dryRun) {
    console.log(JSON.stringify(payload, null, 2).slice(0, 2000));
    return;
  }

  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify(payload, null, 2) + "\n");
  console.log(`wrote ${path.relative(ROOT, OUT)}`);

  // A run where every source failed is a failed run — surface it to CI.
  if (problems.length === jobs.length) process.exit(1);
}

if (require.main === module) {
  main().catch((err) => { console.error(err.message); process.exit(1); });
}

module.exports = { main };
