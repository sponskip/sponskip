"""Trains the numbers in detector-model.js. See docs/DETECTOR.md.

usage: python train.py <data folder> <output folder>

Data folder:
  results.json   list of episodes: {id, ch (show), dur, lang, sb: [{s, e, c}]} with SponsorBlock marks
  cap_<id>.json  captions for each episode: [[seconds, text], ...]
  who/*.parquet  https://huggingface.co/datasets/whosponsors/youtube-sponsorships

Writes detector-model.js (trained on every show), and for scoring, one model per held-out group of shows
plus folds.json saying which episodes each of those never saw. Needs scikit-learn 1.10+, joblib and pyarrow.
"""
import collections, glob, json, os, re, sys
import numpy as np
import scipy.sparse as sp
from joblib import Parallel, delayed
from sklearn.feature_extraction.text import CountVectorizer
from sklearn.linear_model import LogisticRegression
from sklearn.model_selection import GroupKFold

STEP, BEFORE, AFTER = 5, 8, 12
WORDS = 3000
SETTINGS = dict(threshold=2, switchCost=5, minScore=20, trimStart=0, trimEnd=0, minLength=15, maxLength=300)
SHIFTS = (-12, -9, -6, -4, -2, -1, 0, 1, 2, 4, 6, 9, 12)
SPANS = ((-30, -18), (-18, -12), (-12, -8), (-8, -4), (-4, -2), (-2, 0), (0, 1), (1, 3), (3, 5), (5, 9), (9, 13), (13, 19), (19, 31))
CUES = [
    # opening a sponsor read
    r"brought to you by|sponsored by|(today'?s|our|this (video|episode|podcast)'?s|presenting) (episode )?sponsors?\b|is (sponsored|supported|presented) by|support for (this|the|today)|(thank|thanks to|acknowledge|word from|hear from|message from) (you )?(to )?(our|one of our|today'?s|the) (\w+ )?(sponsors?|partners?)|for sponsoring|(quick|short) (break|word|message|pause)|sponsor(ing)? (of )?(this|today)|partner(ed|ing) with|limited time",
    # asking the listener to do something
    r"\bxurl\b|promo code|\bcode \w+|\b0+ ?(%|percent|dollars) off|\b0+ off|off your|free trial|free shipping|link in the|links? (is )?(below|in)|description|show notes|sign up|learn more|check out|get started|go to|head (over )?to|visit|terms (and conditions )?apply|slash \w+|at checkout|members? (sipc|fdic)|risk free|money back",
    # returning to the show
    r"back to (the|our|my|this)|let'?s get back|now,? (back|let'?s)|dear friends|\banyway|welcome back|and now for|on with the|into (it|the episode)",
]
# Shows in the test set. Their sponsors are left out of the brand list, so scores stay honest.
TEST_SHOWS = re.compile(r"acquired|chris williamson|modern wisdom|colin and samir|dwarkesh|lenny|my first million|pivot|shawn ryan|startalk|diary of a ceo|theo von|all-in|huberman|joe ?rogan|powerfuljre|jre|lex fridman|peter attia|tim ferriss|20vc|twenty minute vc", re.I)
WORD = re.compile(r"[a-z0-9']+(?:[./][a-z0-9]+)*")
DOMAIN = re.compile(r"\.(com|io|co|ai|org|net|app|ly|fm|tv|gg|me|us|dev|store|shop|health|xyz)\b")


# --- reading captions: keep in step with detector.js ---

def tokenize(text):
    out = []
    for word in WORD.findall(text.lower().replace("’", "'")):
        if DOMAIN.search(word):
            out += re.sub(r"[^a-z]", " ", DOMAIN.split(word)[0]).split()[-1:] + ["xurl"]
        else:
            out += [re.sub(r"\d+", "0", part) for part in re.split(r"[./]", word) if part]
    return out


def read_captions(captions):
    lines = [(time, tokenize(text)) for time, text in captions]
    times, tokens = [], []
    for i, (time, words) in enumerate(lines):
        after = lines[i + 1][0] if i + 1 < len(lines) else time + 4
        gap = min(max(after - time, 1), 8) / max(len(words), 1)
        for j, word in enumerate(words):
            tokens.append(word)
            times.append(time + j * gap)
    return np.array(times), tokens


def mark_brands(tokens, brands):
    out, i = list(tokens), 0
    while i < len(tokens):
        for size in (3, 2, 1):
            if i + size <= len(tokens) and " ".join(tokens[i:i + size]) in brands:
                out[i:i + size] = ["xbrand"] + [""] * (size - 1)
                i += size - 1
                break
        i += 1
    return out


def windows(times, tokens, count):
    at = np.arange(count) * STEP
    first, last = np.searchsorted(times, at - BEFORE), np.searchsorted(times, at + AFTER)
    return [" ".join(t for t in tokens[a:b] if t) for a, b in zip(first, last)]


def count_cues(times, tokens, marked, count):
    rows = np.zeros((len(CUES) + 1, count))
    step = np.minimum((times // STEP).astype(int), count - 1)
    text, starts = " ".join(tokens), np.cumsum([0] + [len(t) + 1 for t in tokens])[:-1]
    for row, cue in zip(rows, CUES):
        for match in re.finditer(cue, text):
            row[step[np.searchsorted(starts, match.start(), "right") - 1]] += 1
    for i, token in enumerate(marked):
        if token == "xbrand":
            rows[-1, step[i]] += 1
    return np.minimum(rows, 2)


def timing_features(wording, cues):
    count, out = len(wording), []
    near = np.clip(wording, -6, 4) + 6
    for shift in SHIFTS:
        row = np.zeros(count)
        if shift > 0: row[shift:] = near[:-shift]
        elif shift < 0: row[:shift] = near[-shift:]
        else: row[:] = near
        out.append(row)
    i = np.arange(count)
    for cue in cues:
        total = np.concatenate([[0], np.cumsum(cue)])
        out += [np.minimum(total[np.clip(i + b, 0, count)] - total[np.clip(i + a, 0, count)], 3) for a, b in SPANS]
    out += [i < 6, i < 24, i > count - 12, i > count - 36]
    return np.array(out, float).T


# --- training ---

def load_brands(folder):
    import pyarrow.parquet as pq
    channels = collections.defaultdict(set)
    for path in sorted(glob.glob(f"{folder}/who/*.parquet")):
        table = pq.read_table(path, columns=["channel", "brand", "spoken_text", "spoken_score"]).to_pydict()
        for channel, brand, spoken, score in zip(*table.values()):
            if not channel or TEST_SHOWS.search(channel) or (score or 0) < 80: continue
            for name in {brand or "", spoken or ""}:
                name = " ".join(re.sub(r"[^a-z0-9' ]+", " ", name.lower()).split())
                if len(name) > 3: channels[name].add(channel)
    return {name: len(found) for name, found in channels.items() if len(found) >= 8}


def everyday_words(episodes, brands):
    """Brand names that also turn up often in normal talk, such as "factor" and "make"."""
    seen = collections.Counter()
    for e in episodes:
        near_ad = np.zeros(len(e["tokens"]), bool)
        for s in e["sb"]: near_ad |= (e["times"] >= s["s"] - 20) & (e["times"] <= s["e"] + 20)
        for i, name in e["names"]:
            if not near_ad[i]: seen[name] += 1
    hours = sum(e["dur"] for e in episodes) / 3600
    return {name for name, n in seen.items() if n / hours * 20 > brands[name] ** .5 * .35}


def unit_rows(x):
    return sp.diags(1 / np.sqrt(np.maximum(np.asarray(x.multiply(x).sum(1)).ravel(), 1e-9))) @ x


def fit_wording(episodes, brands):
    brands = set(brands) - everyday_words(episodes, brands)
    rng, texts, labels = np.random.default_rng(0), [], []
    for e in episodes:
        text = windows(e["times"], mark_brands(e["tokens"], brands), e["count"])
        keep = np.flatnonzero((e["label"] == 1) | (rng.random(e["count"]) < .25))
        texts += [text[k] for k in keep]
        labels.append(e["label"][keep])
    labels = np.concatenate(labels)
    counter = CountVectorizer(ngram_range=(1, 2), min_df=6, max_features=20000, binary=True, token_pattern=r"\S+")
    x = counter.fit_transform(texts).astype(np.float32)
    names, seen = counter.get_feature_names_out(), np.asarray(x.sum(0)).ravel()
    rarity = np.log(x.shape[0] / seen)
    first = LogisticRegression(alpha=.5, max_iter=60).fit(unit_rows(x @ sp.diags(rarity)), labels)
    top = np.sort(np.argsort(-np.abs(first.coef_[0] * rarity * np.sqrt(seen)))[:WORDS])
    fit = LogisticRegression(alpha=.125, max_iter=120).fit(unit_rows(x[:, top] @ sp.diags(rarity[top])), labels)
    return dict(brands=brands, words=list(names[top]), rarity=rarity[top], weight=fit.coef_[0], bias=float(fit.intercept_[0]))


def timing_input(model, e):
    marked = mark_brands(e["tokens"], model["brands"])
    counter = CountVectorizer(ngram_range=(1, 2), binary=True, token_pattern=r"\S+", vocabulary=model["words"])
    x = counter.transform(windows(e["times"], marked, e["count"])).astype(np.float32)
    wording = unit_rows(x @ sp.diags(model["rarity"])) @ model["weight"] + model["bias"]
    return timing_features(wording, count_cues(e["times"], e["tokens"], marked, e["count"]))


def fit_part(episodes, train, unseen, brands):
    model = fit_wording([episodes[i] for i in train], brands)
    return [timing_input(model, episodes[i]) for i in unseen]


def fit_timing(rows, labels):
    x, y = np.concatenate(rows), np.concatenate(labels)
    mean, spread = x.mean(0), x.std(0) + 1e-6
    fit = LogisticRegression(alpha=20, max_iter=300).fit((x - mean) / spread, y)
    weight = fit.coef_[0] / spread
    return weight, float(fit.intercept_[0] - (mean * weight).sum())


def leave_out_likely_ads(rows, labels, shows):
    """Many reads are never marked. Moments that sound like an ad but have no mark nearby teach the wrong
    lesson, so they are left out. Each show is judged by a fit that never saw it."""
    keep = [None] * len(rows)
    for train, rest in GroupKFold(4).split(rows, groups=shows):
        weight, bias = fit_timing([rows[i] for i in train], [labels[i] for i in train])
        for i in rest:
            near_mark = np.convolve(labels[i], np.ones(11), "same") > 0
            keep[i] = near_mark | (rows[i] @ weight + bias <= -1)
    return [r[k] for r, k in zip(rows, keep)], [l[k] for l, k in zip(labels, keep)]


def export(path, wording, timing, bias):
    model = dict(step=STEP, before=BEFORE, after=AFTER, **SETTINGS, wordingBias=round(wording["bias"], 4), timingBias=round(bias, 4),
                 shifts=SHIFTS, spans=SPANS, cues=CUES, timing=[round(float(v), 4) for v in timing],
                 rarity=[round(float(v) * 100) for v in wording["rarity"]], weight=[round(float(v) * 100) for v in wording["weight"]],
                 words="\n".join(wording["words"]), brands="\n".join(sorted(wording["brands"])))
    with open(path, "w") as f:
        f.write("// Made by scripts/detector/train.py. Do not edit by hand. docs/DETECTOR.md explains it.\n"
                "// Contains information derived from SponsorBlock (https://sponsor.ajay.app/) and whosponsors\n"
                "// (https://huggingface.co/datasets/whosponsors/youtube-sponsorships), both CC BY-NC-SA 4.0.\n"
                f"const SPONSOR_MODEL = {json.dumps(model, separators=(',', ':'))};\n\n"
                'if (typeof module !== "undefined") module.exports = SPONSOR_MODEL;\n')


def main(folder, out):
    brands = load_brands(folder)
    episodes = [e for e in json.load(open(f"{folder}/results.json")) if e.get("cap") and e["lang"] == "en" and e["sb"]]
    for e in episodes:
        e["times"], e["tokens"] = read_captions(json.load(open(f"{folder}/cap_{e['id']}.json")))
        e["count"] = int((e["times"][-1] + STEP) // STEP) + 1
        e["label"] = np.zeros(e["count"], int)
        for s in e["sb"]: e["label"][int(np.ceil(s["s"] / STEP)):int(s["e"] // STEP) + 1] = 1
        t = e["tokens"]
        e["names"] = [(i, name) for i in range(len(t)) for n in (1, 2, 3) if (name := " ".join(t[i:i + n])) in brands and i + n <= len(t)]
    shows = np.array([e["ch"] for e in episodes])
    everyone = np.arange(len(episodes))

    # For each group of held-out shows, both steps are trained only on the other shows.
    jobs = [(train, test) for train, test in GroupKFold(7).split(everyone, groups=shows)] + [(everyone, [])]
    parts = [(j, train[a], train[b]) for j, (train, _) in enumerate(jobs) for a, b in GroupKFold(4).split(train, groups=shows[train])]
    with Parallel(n_jobs=3) as run:
        rows = run(delayed(fit_part)(episodes, a, b, brands) for _, a, b in parts)
        wordings = run(delayed(fit_wording)([episodes[i] for i in train], brands) for train, _ in jobs)
    folds = {}
    for j, (train, test) in enumerate(jobs):
        mine = [(row, i) for (k, _, b), group in zip(parts, rows) if k == j for i, row in zip(b, group)]
        labels = [episodes[i]["label"] for _, i in mine]
        timing, bias = fit_timing(*leave_out_likely_ads([row for row, _ in mine], labels, shows[[i for _, i in mine]]))
        name = f"held-out-{j}.js" if len(test) else "detector-model.js"
        export(f"{out}/{name}", wordings[j], timing, bias)
        if len(test): folds[name] = [episodes[i]["id"] for i in test]
    json.dump(folds, open(f"{out}/folds.json", "w"))


if __name__ == "__main__":
    os.makedirs(sys.argv[2], exist_ok=True)
    main(sys.argv[1], sys.argv[2])
