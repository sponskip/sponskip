# The caption detector

When SponsorBlock has nothing for a video, Sponskip looks for sponsor reads in the captions. It runs inside the extension: no server, no API key, and nothing about the captions leaves the computer.

`detector.js` is the code. `detector-model.js` holds the numbers it learned. The input is caption lines as `[seconds] text`. The output is a list of `{ start, end, reason: "sponsor" }`.

## How it works

1. **Wording.** Every 5 seconds, it scores how much the 20 seconds of speech around that moment sound like an ad. It knows 3,000 words and word pairs. About 2,600 sponsor names are swapped for one shared marker, so a new show reading a known sponsor still looks familiar.
2. **Timing.** It weighs that score together with what happens in the 2.5 minutes on each side: opening lines ("brought to you by"), calls to action (web addresses, codes, "free trial"), sponsor names, and returns to the show ("back to the episode").
3. **Start and end.** It picks the set of start and end points that fits the scores best, where every switch has a cost. Weak or very short finds are dropped.

## How well it works

Measured on December 23, 2026. "Found" means at least half of a marked read was skipped.

| | Podcasts, new detector | Podcasts, v1.0.3 detector | Ordinary YouTube videos |
| --- | --- | --- | --- |
| Sponsor reads found | 160 of 263 (61%) | 6 of 263 (2%) | 674 of 1,570 (43%) |
| Skipped time that people marked as sponsor | 87% | 82% | 79% |
| Skips nobody had marked | 24 of 204 | 11 of 121 | 93 of 813 |
| Those skips per hour of video | 0.10 | 0.05 | 0.19 |

The podcast columns cover 119 episodes from 14 shows, each scored by a model that never saw that show. The ordinary videos are 1,580 videos from [another public set](https://huggingface.co/datasets/jonatli/youtube-sponsor), used only for scoring. That set has no times, so they are estimated from the word count.

People miss sponsor reads too, so every unmarked podcast skip was read by hand:

- Of the 24 in the table, 9 were real ads nobody had marked. The other 15 were one show thanking its partners or promoting its own newsletter and Slack.
- In 75 episodes with no marks at all, it made 33 skips in 14 episodes: 28 real ads, 4 of the show's own promos or credits, and 1 plain mistake. Several of those shows had other episodes in the training data.

Typical timing: it starts 4 seconds late and ends 5 seconds early. One in ten starts more than half a minute late.

It adds 85 KB to the extension (36 KB zipped). A long episode takes about a second, in the background.

Strictness was chosen for few wrong skips, because skipping real content is worse than missing an ad. The setting was picked from a dozen or so using these same episodes, so expect slightly lower numbers in daily use.

## What it gets wrong

- It misses about four in ten podcast reads and more than half of those in ordinary videos. Reads told as a personal story, with no web address, code or known sponsor name, are the hardest.
- It can skip a show's own promos and end credits, such as "join our Slack" or "thanks to our partners".
- It can skip real content when guests talk about products at length. The one plain mistake above was in an interview about coding tools.
- Starts and ends can be several seconds off, and sometimes one read in a back-to-back pair is missed.
- It only knows English.

## Making the numbers again

```bash
python scripts/detector/train.py <data folder> <output folder>
node scripts/detector/evaluate.cjs <data folder> <output folder>
cp <output folder>/detector-model.js .
```

`train.py` lists the files it needs. The captions belong to the shows, so they are not in this repository. To score a show fairly, both training steps leave out every episode of that show, and the sponsor list leaves out every show in the test.

## Licences

The model learned from two sources, both under [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/):

- Sponsor times from [SponsorBlock](https://sponsor.ajay.app/).
- Sponsor names from [whosponsors/youtube-sponsorships](https://huggingface.co/datasets/whosponsors/youtube-sponsorships), which takes its ad times from SponsorBlock.

`detector-model.js` is therefore shared under CC BY-NC-SA 4.0, unlike the rest of this repository. In practice: credit both sources, let others reuse that file under the same terms, and do not use it commercially.
