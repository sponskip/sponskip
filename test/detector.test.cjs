const test = require("node:test");
const assert = require("node:assert/strict");
const { detect } = require("../detector.js");
const model = require("../detector-model.js");

// Made-up show and sponsor. One caption line every 4 seconds, as YouTube sends them.
const TALK = [
  "so when we moved to the valley my father kept bees behind the house",
  "and the first winter we lost almost every hive we had",
  "I remember him sitting at the table not saying much about it",
  "what did that teach you about patience do you think",
  "honestly it took me twenty years to understand what he meant",
  "you cannot rush the soil and you cannot rush the weather either",
  "my sister was better at it than I was she still keeps them",
  "and then the river flooded and we had to start over again"
];
const READ = [
  "this episode is brought to you by Squarespace",
  "Squarespace is the all in one platform for building your website",
  "you can sell products book appointments and get paid in one place",
  "I use it for my own site and the templates look great",
  "it takes a few minutes to set up and there is nothing to install",
  "go to squarespace.com/bees for a free trial",
  "and when you are ready to launch use code BEES to save 10% off",
  "your first purchase that is squarespace.com/bees"
];
const talk = (lines) => Array.from({ length: lines }, (_, index) => TALK[index % TALK.length]);
const captions = (lines) => lines.map((text, index) => `[${index * 4}] ${text}`).join("\n");

test("finds a sponsor read in the middle of a conversation", () => {
  const found = detect(captions([...talk(75), ...READ, ...talk(75)])); // the read runs from 300 s to 332 s
  assert.equal(found.length, 1);
  assert.equal(found[0].reason, "sponsor");
  assert.ok(Math.abs(found[0].start - 300) <= 10, `starts at ${found[0].start}`);
  assert.ok(Math.abs(found[0].end - 332) <= 10, `ends at ${found[0].end}`);
});

test("leaves ordinary conversation alone", () => {
  assert.deepEqual(detect(captions(talk(150))), []);
});

test("does not mistake talk about a product for a sponsor read", () => {
  const review = ["this review compares three VPN protocols on the same laptop", "the second one was slower but it used less battery", "the benchmark is complete and the numbers are close"];
  assert.deepEqual(detect(captions([...talk(40), ...review, ...talk(40)])), []);
});

test("copes with empty, broken and non-English captions", () => {
  for (const transcript of ["", "\n\n", "no time on this line", "[0] ", "[5] [Music]", captions(Array(60).fill("سلام به همه"))]) {
    assert.deepEqual(detect(transcript), []);
  }
});

test("handles a five-hour episode quickly", () => {
  const long = captions([...talk(2200), ...READ, ...talk(2300)]);
  const began = performance.now();
  assert.equal(detect(long).length, 1);
  assert.ok(performance.now() - began < 5000);
});

test("the model file is complete", () => {
  const words = model.words.split("\n").length;
  assert.equal(model.rarity.length, words);
  assert.equal(model.weight.length, words);
  assert.equal(model.timing.length, model.shifts.length + (model.cues.length + 1) * model.spans.length + 4);
});
