// Finds likely sponsor reads in a caption transcript, on the user's computer.
// No Chrome APIs here, so it runs in Node tests as well as in the service worker.
// The numbers it uses are in detector-model.js. docs/DETECTOR.md explains how they were made.
const SponsorDetector = (() => {
  const MODEL = typeof SPONSOR_MODEL !== "undefined" ? SPONSOR_MODEL : require("./detector-model.js");
  const STEP = MODEL.step; // seconds between the moments that get a score

  const WORD = /[a-z0-9']+(?:[./][a-z0-9]+)*/g;
  const DOMAIN = /\.(com|io|co|ai|org|net|app|ly|fm|tv|gg|me|us|dev|store|shop|health|xyz)\b/;
  const CUES = MODEL.cues.map((source) => new RegExp(source, "g"));

  const words = new Map(MODEL.words.split("\n").map((word, index) => [word, index]));
  const brands = new Set(MODEL.brands.split("\n"));

  function tokenize(text) {
    const tokens = [];
    for (const word of text.toLowerCase().replaceAll("’", "'").match(WORD) || []) {
      const domain = word.match(DOMAIN);
      if (domain) {
        const name = word.slice(0, domain.index).replace(/[^a-z]/g, " ").trim().split(/\s+/).pop();
        if (name) tokens.push(name);
        tokens.push("xurl");
      } else {
        for (const part of word.split(/[./]/)) if (part) tokens.push(part.replace(/\d+/g, "0"));
      }
    }
    return tokens;
  }

  // Gives every word a time by spreading each caption line across the gap to the next one.
  function readTranscript(transcript) {
    const lines = transcript.split("\n")
      .map((line) => line.match(/^\[(\d+)\]\s*(.*)$/))
      .filter(Boolean)
      .map((match) => ({ time: Number(match[1]), tokens: tokenize(match[2]) }));
    const tokens = [];
    const times = [];
    lines.forEach((line, index) => {
      const next = index + 1 < lines.length ? lines[index + 1].time : line.time + 4;
      const gap = Math.min(Math.max(next - line.time, 1), 8) / Math.max(line.tokens.length, 1);
      line.tokens.forEach((token, position) => {
        tokens.push(token);
        times.push(line.time + position * gap);
      });
    });
    return { tokens, times };
  }

  // Replaces known sponsor names with one shared marker, so "by Acme" and "by Squarespace" read the same.
  function markBrands(tokens) {
    const marked = tokens.slice();
    for (let index = 0; index < tokens.length; index += 1) {
      for (let size = 3; size > 0; size -= 1) {
        if (index + size > tokens.length || !brands.has(tokens.slice(index, index + size).join(" "))) continue;
        marked.fill("", index, index + size);
        marked[index] = "xbrand";
        index += size - 1;
        break;
      }
    }
    return marked;
  }

  function firstAtOrAfter(times, time) {
    let low = 0;
    let high = times.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (times[middle] < time) low = middle + 1; else high = middle;
    }
    return low;
  }

  // Step 1: how much do the 20 seconds around each moment sound like an ad?
  function scoreWording(tokens, times, count) {
    const scores = new Float64Array(count);
    for (let step = 0; step < count; step += 1) {
      const nearby = tokens
        .slice(firstAtOrAfter(times, step * STEP - MODEL.before), firstAtOrAfter(times, step * STEP + MODEL.after))
        .filter(Boolean);
      const found = new Set();
      nearby.forEach((token, index) => {
        const single = words.get(token);
        if (single !== undefined) found.add(single);
        const pair = index + 1 < nearby.length ? words.get(`${token} ${nearby[index + 1]}`) : undefined;
        if (pair !== undefined) found.add(pair);
      });
      let total = 0;
      let length = 0;
      for (const index of found) {
        const rarity = MODEL.rarity[index] / 100;
        total += rarity * MODEL.weight[index] / 100;
        length += rarity * rarity;
      }
      scores[step] = total / Math.sqrt(Math.max(length, 1e-9)) + MODEL.wordingBias;
    }
    return scores;
  }

  // Counts opening lines, calls to action, returns to the show, and sponsor names at each moment.
  function countCues(tokens, marked, times, count) {
    const at = (index) => Math.min(Math.floor(times[index] / STEP), count - 1);
    const text = tokens.join(" ");
    const starts = [];
    let position = 0;
    for (const token of tokens) {
      starts.push(position);
      position += token.length + 1;
    }
    const counts = CUES.map((cue) => {
      const row = new Uint8Array(count);
      for (const match of text.matchAll(cue)) {
        let index = firstAtOrAfter(starts, match.index);
        if (starts[index] !== match.index) index -= 1;
        row[at(index)] = Math.min(2, row[at(index)] + 1);
      }
      return row;
    });
    const named = new Uint8Array(count);
    marked.forEach((token, index) => {
      if (token === "xbrand") named[at(index)] = Math.min(2, named[at(index)] + 1);
    });
    return [...counts, named];
  }

  // Step 2: weigh the wording and the cues in the minutes before and after each moment.
  function scoreTiming(wording, cues, count) {
    const totals = cues.map((row) => {
      const total = [0];
      row.forEach((value) => total.push(total[total.length - 1] + value));
      return total;
    });
    const clamp = (value) => Math.min(Math.max(value, 0), count);
    const scores = new Float64Array(count);
    for (let step = 0; step < count; step += 1) {
      const features = [];
      for (const shift of MODEL.shifts) {
        const from = step - shift;
        features.push(from >= 0 && from < count ? Math.min(Math.max(wording[from], -6), 4) + 6 : 0);
      }
      for (const total of totals) {
        for (const [from, to] of MODEL.spans) features.push(Math.min(total[clamp(step + to)] - total[clamp(step + from)], 3));
      }
      features.push(Number(step < 6), Number(step < 24), Number(step > count - 12), Number(step > count - 36));
      scores[step] = features.reduce((sum, value, index) => sum + value * MODEL.timing[index], MODEL.timingBias);
    }
    return scores;
  }

  // Step 3: the best set of start and end points, where every switch has a cost.
  function findRuns(scores) {
    const cost = MODEL.switchCost;
    const history = [];
    let ad = -cost;
    let show = 0;
    for (const score of scores) {
      const stayAd = ad >= show - cost;
      const stayShow = show >= ad - cost;
      const nextAd = (stayAd ? ad : show - cost) + score;
      show = stayShow ? show : ad - cost;
      ad = nextAd;
      history.push([stayAd, stayShow]);
    }
    const inAd = new Array(scores.length);
    let state = ad - cost > show;
    for (let step = scores.length - 1; step >= 0; step -= 1) {
      inAd[step] = state;
      state = state ? history[step][0] : !history[step][1];
    }
    const runs = [];
    for (let step = 0; step < inAd.length; step += 1) {
      if (!inAd[step]) continue;
      const first = step;
      while (inAd[step + 1]) step += 1;
      runs.push([first, step]);
    }
    return runs;
  }

  // One score per moment: above zero means "more likely an ad than the show".
  function scoreMoments(transcript) {
    const { tokens, times } = readTranscript(transcript);
    if (tokens.length === 0) return [];
    const count = Math.floor((times[times.length - 1] + STEP) / STEP) + 1;
    const marked = markBrands(tokens);
    const wording = scoreWording(marked, times, count);
    return Array.from(scoreTiming(wording, countCues(tokens, marked, times, count), count));
  }

  function pickReads(moments) {
    const scores = moments.map((score) => score - MODEL.threshold);
    return findRuns(scores)
      .filter(([first, last]) => scores.slice(first, last + 1).reduce((sum, score) => sum + score, 0) >= MODEL.minScore)
      .map(([first, last]) => ({ start: first * STEP + MODEL.trimStart, end: last * STEP - MODEL.trimEnd, reason: "sponsor" }))
      .filter(({ start, end }) => end - start >= MODEL.minLength && end - start <= MODEL.maxLength);
  }

  const detect = (transcript) => pickReads(scoreMoments(transcript));

  return { detect };
})();

if (typeof module !== "undefined") module.exports = SponsorDetector;
