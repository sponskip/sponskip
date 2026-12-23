// Scores detector.js on shows its model never saw. See docs/DETECTOR.md.
// usage: node evaluate.cjs <data folder> <folder written by train.py> [tagged words .jsonl] [old detector.js]
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const [data, models, tagged, old] = process.argv.slice(2);
const source = fs.readFileSync(path.join(__dirname, "../../detector.js"), "utf8");
const read = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const load = (file) => {
  const context = {};
  vm.runInNewContext(`${fs.readFileSync(file, "utf8")}\n${source}\nthis.detect = SponsorDetector.detect;`, context);
  return context.detect;
};
const transcript = (id) => read(`${data}/cap_${id}.json`).map(([time, text]) => `[${time}] ${text}`).join("\n");
const share = (row, from, to) => {
  let total = 0;
  for (let second = Math.floor(from); second < Math.ceil(to); second += 1) total += row[second] || 0;
  return total / Math.max(Math.ceil(to) - Math.floor(from), 1);
};
const paint = (parts, length) => {
  const row = new Uint8Array(Math.ceil(length) + 600);
  for (const [from, to] of parts) row.fill(1, Math.max(0, Math.floor(from)), Math.ceil(to));
  return row;
};
const middle = (values, part) => values.sort((a, b) => a - b)[Math.floor(values.length * part)];

// items: { skips, reads, marks, length }. A read counts as found when at least half of it is skipped.
function report(name, items) {
  let found = 0, reads = 0, right = 0, wrong = 0, unmatched = 0, skips = 0, hours = 0;
  const starts = [], ends = [];
  for (const item of items) {
    const skipped = paint(item.skips.map((s) => [s.start, s.end]), item.length);
    const marks = paint(item.marks, item.length), ads = paint(item.reads, item.length);
    hours += item.length / 3600;
    skipped.forEach((on, second) => { right += on && ads[second]; wrong += on && !marks[second]; });
    for (const [from, to] of item.reads) { reads += 1; found += share(skipped, from, to) >= 0.5; }
    for (const skip of item.skips) {
      skips += 1;
      unmatched += share(marks, skip.start, skip.end) < 0.1;
      const same = item.marks.filter(([from, to]) => Math.min(to, skip.end) > Math.max(from, skip.start));
      if (same.length) { starts.push(skip.start - Math.min(...same.map((m) => m[0]))); ends.push(skip.end - Math.max(...same.map((m) => m[1]))); }
    }
  }
  const percent = (a, b) => `${Math.round(100 * a / Math.max(b, 1))}%`;
  console.log(`${name}: found ${found}/${reads} (${percent(found, reads)}), skipped time that is marked ${percent(right, right + wrong)}, ` +
    `skips with no mark ${unmatched}/${skips} (${(unmatched / hours).toFixed(2)} an hour), ` +
    `starts ${[0.1, 0.5, 0.9].map((p) => Math.round(middle(starts, p))).join("/")} s, ends ${[0.1, 0.5, 0.9].map((p) => Math.round(middle(ends, p))).join("/")} s off (10th/middle/90th)`);
}

const episodes = Object.fromEntries(read(`${data}/results.json`).map((e) => [e.id, e]));
const item = (id, skips) => ({ skips, length: episodes[id].dur, marks: episodes[id].sb.map((s) => [s.s, s.e]),
  reads: episodes[id].sb.filter((s) => s.c === "sponsor").map((s) => [s.s, s.e]) });
const folds = Object.entries(read(`${models}/folds.json`));
const skips = {};
const took = [];
for (const [file, ids] of folds) {
  const detect = load(`${models}/${file}`);
  for (const id of ids) {
    const text = transcript(id);
    const began = performance.now();
    skips[id] = detect(text);
    took.push(performance.now() - began);
  }
}
const ids = Object.keys(skips);
report("Podcasts, shows the model never saw", ids.map((id) => item(id, skips[id])));
console.log(`Time per episode: middle ${middle(took, 0.5).toFixed(0)} ms, slowest ${middle(took, 0.9999).toFixed(0)} ms`);
if (old) report("Same podcasts, old detector", ids.map((id) => item(id, require(path.resolve(old)).detectByKeywords(transcript(id)))));

const final = load(`${models}/detector-model.js`);
const unmarked = Object.values(episodes).filter((e) => e.cap && e.lang === "en" && !e.sb.length);
const found = Object.fromEntries(unmarked.map((e) => [e.id, final(transcript(e.id))]).filter(([, list]) => list.length));
console.log(`Unmarked podcasts: skips in ${Object.keys(found).length} of ${unmarked.length} (${Object.values(found).flat().length} skips)`);
fs.writeFileSync(`${models}/skips.json`, JSON.stringify({ heldOut: skips, unmarked: found }));

// One video per line: {"tokens": [...], "tags": ["N", "Y", ...]}. It has no times, so assume 2.6 words a second.
if (tagged) {
  const pace = 2.6;
  report("Ordinary YouTube videos", fs.readFileSync(tagged, "utf8").trim().split("\n").map((line) => {
    const { tokens, tags } = JSON.parse(line);
    const lines = [], reads = [], marks = [];
    for (let i = 0; i < tokens.length; i += 8) lines.push(`[${Math.round(i / pace)}] ${tokens.slice(i, i + 8).join(" ")}`);
    for (let i = 0; i < tags.length; i += 1) {
      if (tags[i] !== "Y") continue;
      const first = i;
      while (tags[i + 1] === "Y") i += 1;
      marks.push([first / pace, i / pace]);
      if ((i - first) / pace >= 12) reads.push([first / pace, i / pace]);
    }
    return { skips: final(lines.join("\n")), reads, marks, length: tokens.length / pace };
  }));
}
