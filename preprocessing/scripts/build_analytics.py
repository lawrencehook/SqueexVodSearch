"""
Precomputes corpus-wide and per-VOD analytics from app/data/squeex.db
and writes analytics.json for the Squeex VOD Search Analytics pane.

Usage:
    python preprocessing/scripts/build_analytics.py
    python preprocessing/scripts/build_analytics.py --db app/data/squeex.db --out analytics.json
"""

import argparse
import json
import math
import os
import re
import sqlite3
import time
from collections import Counter, defaultdict
from datetime import datetime, timedelta

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
REPO_ROOT = os.path.abspath(os.path.join(SCRIPT_DIR, "..", ".."))
DEFAULT_DB_PATH = os.path.join(REPO_ROOT, "app", "data", "squeex.db")
DEFAULT_OUT_PATH = os.path.join(REPO_ROOT, "analytics.json")

# Common spoken fillers, generic verbs/adjectives, profanity, and YouTube ASR
# streamer-name drift artifacts filtered from Era Breakouts & VOD Standouts.
EXTRA_FILTER = {
    # Spoken fillers & conversational glue
    "yeah", "okay", "like", "gonna", "wanna", "gotta", "kinda", "sorta",
    "wait", "dude", "guys", "really", "actually", "literally", "basically",
    "probably", "maybe", "just", "right", "know", "think", "mean", "thing",
    "things", "stuff", "going", "getting", "looking", "saying", "doing",
    "trying", "making", "coming", "want", "need", "feel", "look", "said",
    "tell", "told", "back", "here", "there", "where", "when", "what",
    "something", "anything", "everything", "nothing", "someone", "everyone",
    "nobody", "because", "cause", "though", "pretty", "little", "still",
    "even", "much", "many", "more", "most", "very", "also", "then", "than",
    "well", "good", "great", "nice", "cool", "crazy", "insane", "wild",
    "true", "sure", "fine", "sorry", "thank", "thanks", "please", "hello",
    "alright", "nope", "yep", "wait", "hold", "stop", "play", "playing",
    "game", "games", "time", "times", "chat", "stream", "video", "youtube",
    "watch", "watching", "people", "person", "kind", "type", "literally",
    "honestly", "definitely", "obviously", "totally", "actually", "maybe",
    "guess", "feel", "felt", "thought", "knew", "made", "take", "took",
    "give", "gave", "keep", "kept", "start", "started", "done", "over",
    "around", "first", "last", "next", "same", "other", "another", "every",
    "always", "never", "ever", "already", "again", "away", "down", "into",
    "onto", "from", "with", "without", "about", "after", "before", "under",
    "only", "both", "each", "some", "such", "much", "very", "here", "there",
    "would", "could", "should", "might", "must", "will", "have", "been",
    "were", "this", "that", "these", "those", "them", "they", "their",
    "your", "ours", "mine", "dont", "cant", "wont", "didnt", "doesnt",
    "isnt", "wasnt", "arent", "aint", "fuck", "fucking", "fucked", "shit",
    "shitting", "damn", "bitch", "hell", "crap", "dude", "bro", "bros",
    "holy", "ohio", "wait", "damn", "heck", "bruh", "lmao",
    # Non-speech tags & YouTube ASR streamer-name / transcription artifacts
    "music", "applause", "laughter", "foreign",
    "sque", "lwig", "lewig", "squex", "squix", "squak", "squaks", "squax",
    "squami", "squeaks", "squeak", "squeeks", "squeek", "squeex", "squeech",
    "squip", "squeez", "squeezey", "squeeze", "ramasami", "sioban", "uhhuh",
    "uhuh", "turle", "vivic", "preo", "speedr", "stardo", "morz", "godamn",
    "giting", "doie", "bazu", "bazoo", "chibli", "chibly", "valerant",
    "valerent", "wamps", "womps", "gooper", "yaho", "asmin", "ellm",
    "grber", "hased", "pbus", "unintelligible",
    # Additional ASR misspellings / truncated duplicates
    "quicks", "lamo", "speedun", "lifee", "tober", "ramy", "labu",
    "syuno", "atrio", "rone", "bronnie",
}

TOKEN_RE = re.compile(r"[a-z]+")


def load_stopwords() -> set[str]:
    try:
        from nltk.corpus import stopwords
        return set(stopwords.words("english")) | EXTRA_FILTER
    except Exception:
        return set(EXTRA_FILTER)


def parse_date(upload_date: int) -> datetime:
    s = str(upload_date)
    return datetime(int(s[:4]), int(s[4:6]), int(s[6:8]))


def compute_peak_5min_wpm(segments: list, duration: int) -> tuple[int, int]:
    """Return (peak_wpm, start_sec) across sliding 5-minute buckets (1-min step)."""
    if duration < 1800 or not segments:
        return 0, 0
    # Bucket words per minute
    max_min = int(duration // 60) + 1
    per_min = [0] * (max_min + 1)
    for seg in segments:
        if not seg or len(seg) < 2:
            continue
        sec = int(seg[0])
        m = sec // 60
        if 0 <= m <= max_min:
            per_min[m] += len(seg[1].split())
    if len(per_min) < 5:
        return 0, 0

    window_sum = sum(per_min[:5])
    best_words = window_sum
    best_min = 0
    for m in range(1, len(per_min) - 4):
        window_sum += per_min[m + 4] - per_min[m - 1]
        if window_sum > best_words:
            best_words = window_sum
            best_min = m
    peak_wpm = round(best_words / 5.0)
    return peak_wpm, best_min * 60


def compute_mattr(full_text: str, window: int = 500) -> float:
    """Length-independent Moving-Average Type-Token Ratio (unique words per 500-word window)."""
    tokens = TOKEN_RE.findall(full_text.lower())
    n = len(tokens)
    if n < 3000:
        return 0.0
    # Sample non-overlapping / strided 500-word chunks (stride 250) for speed & stability
    stride = 250
    total_unique = 0
    chunks = 0
    for start in range(0, n - window + 1, stride):
        total_unique += len(set(tokens[start : start + window]))
        chunks += 1
    return round(total_unique / chunks, 1) if chunks > 0 else 0.0


TITLE_SKIP = {"testicles", "hentai", "incels", "cuck"}


def make_era_title(top_words: list[dict]) -> str:
    """Pick a concise 2-word title from top signature words, avoiding near-duplicates."""
    picked: list[str] = []
    for item in top_words:
        w = item["word"]
        if w in TITLE_SKIP:
            continue
        if any(w[:5] == p[:5] for p in picked):
            continue
        picked.append(w)
        if len(picked) == 2:
            break
    if not picked and top_words:
        picked = [top_words[0]["word"]]
    return " & ".join(w.capitalize() for w in picked)


def detect_analytical_eras(
    months: list[str],
    month_counts: list[Counter],
    month_vids: list[Counter],
    month_words: list[int],
    month_vod_cnt: list[int],
    month_sec: list[int],
    global_word_counts: Counter,
    total_corpus_words: int,
    min_len: int = 3,
    penalty: float = 0.85,
) -> list[dict]:
    """
    Unsupervised temporal segmentation of the archive into natural vocabulary eras.
    Minimizes within-era cosine variance on monthly L2-normalized TF-IDF vectors via
    exact dynamic programming, selecting K automatically with a linear complexity penalty.
    """
    M = len(months)
    if M < min_len * 2:
        return []

    # Vocabulary for segmentation: words occurring in >= 2 months and <= 85% of months
    df = Counter()
    for mc in month_counts:
        for w, c in mc.items():
            if c >= 3:
                df[w] += 1
    vocab = {w for w, d in df.items() if 2 <= d <= int(M * 0.85) and global_word_counts[w] >= 20}
    idf = {w: math.log((M + 1) / (df[w] + 1)) + 1.0 for w in vocab}

    vecs = []
    for mi in range(M):
        tot = max(month_words[mi], 1)
        vec = {}
        norm_sq = 0.0
        for w, c in month_counts[mi].items():
            if w not in vocab:
                continue
            val = math.log1p(10000.0 * c / tot) * idf[w]
            vec[w] = val
            norm_sq += val * val
        norm = math.sqrt(norm_sq) or 1.0
        vecs.append({w: v / norm for w, v in vec.items()})

    # Precompute exact within-segment cosine variance: n - ||sum u_i||^2 / n
    seg_cost = [[0.0] * (M + 1) for _ in range(M)]
    for l in range(M):
        acc = defaultdict(float)
        for r in range(l + 1, M + 1):
            for w, v in vecs[r - 1].items():
                acc[w] += v
            n = r - l
            sum_norm_sq = sum(v * v for v in acc.values())
            seg_cost[l][r] = n - (sum_norm_sq / n)

    max_k = min(10, M // min_len)
    min_k = min(4, max_k)
    best_obj = 1e18
    best_bounds = [(0, M)]

    for K in range(min_k, max_k + 1):
        INF = 1e18
        dp = [[INF] * (M + 1) for _ in range(K + 1)]
        parent = [[-1] * (M + 1) for _ in range(K + 1)]
        dp[0][0] = 0.0
        for k in range(1, K + 1):
            for r in range(k * min_len, M + 1):
                for l in range((k - 1) * min_len, r - min_len + 1):
                    c = dp[k - 1][l] + seg_cost[l][r]
                    if c < dp[k][r]:
                        dp[k][r] = c
                        parent[k][r] = l
        obj = dp[K][M] + penalty * K
        if obj < best_obj:
            best_obj = obj
            bounds = []
            cur = M
            for k in range(K, 0, -1):
                prev = parent[k][cur]
                bounds.append((prev, cur))
                cur = prev
            bounds.reverse()
            best_bounds = bounds

    detected = []
    for l, r in best_bounds:
        era_cnt = Counter()
        era_vids = Counter()
        era_w = 0
        era_vods = 0
        era_s = 0
        for mi in range(l, r):
            era_cnt += month_counts[mi]
            era_vids += month_vids[mi]
            era_w += month_words[mi]
            era_vods += month_vod_cnt[mi]
            era_s += month_sec[mi]

        other_w = max(total_corpus_words - era_w, 1)
        min_v = max(3, int(era_vods * 0.02))
        scored = []
        for w, cnt in era_cnt.items():
            vc = era_vids[w]
            if vc < min_v or cnt < 15:
                continue
            other_cnt = global_word_counts[w] - cnt
            lift = (cnt / max(era_w, 1)) / ((other_cnt + 2.0) / other_w)
            if lift < 2.0:
                continue
            score = math.log2(lift) * math.log2(1 + vc) * (math.log2(1 + cnt) ** 0.45)
            scored.append((score, w, cnt, vc, round(lift, 1)))

        scored.sort(reverse=True)
        top_words = [
            {"word": w, "count": cnt, "vids": vc, "lift": lift}
            for _, w, cnt, vc, lift in scored[:12]
        ]
        detected.append({
            "startMonth": months[l],
            "endMonth": months[r - 1],
            "months": r - l,
            "vods": era_vods,
            "hours": round(era_s / 3600.0, 1),
            "avgWpm": round(era_w / (era_s / 60.0)) if era_s > 0 else 0,
            "title": make_era_title(top_words),
            "theme": " \u00B7 ".join(w["word"] for w in top_words[:3]),
            "words": top_words,
        })

    return detected


def build_analytics(db_path: str, out_path: str) -> dict:
    t0 = time.time()
    sw = load_stopwords()
    conn = sqlite3.connect(db_path)

    updated_row = conn.execute("SELECT value FROM info WHERE key = 'updatedAt'").fetchone()
    updated_at = updated_row[0] if updated_row else ""

    print(f"Reading videos from {db_path}...", flush=True)
    videos = []
    monthly_acc = defaultdict(lambda: {
        "vods": 0, "sec": 0, "words": 0,
        "wpm_weighted_num": 0, "wpm_weighted_den": 0,
        "vocab_sum": 0.0, "vocab_cnt": 0,
    })
    yearly_acc = defaultdict(lambda: {"vods": 0, "sec": 0, "words": 0})
    dow_acc = [{"day": d, "vods": 0, "sec": 0} for d in ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]]
    dur_buckets_spec = [
        ("<30m", 0, 1800),
        ("30–60m", 1800, 3600),
        ("1–2h", 3600, 7200),
        ("2–3h", 7200, 10800),
        ("3–4h", 10800, 14400),
        ("4–6h", 14400, 21600),
        ("6h+", 21600, 10**9),
    ]
    dur_dist = [{"label": lbl, "vods": 0} for lbl, _, _ in dur_buckets_spec]

    longest_list = []
    wpm_list = []
    peak_yap_list = []
    vocab_list = []

    for vid, title, upload_date, seg_json, full_text, idx_json in conn.execute(
        "SELECT vid, title, upload_date, segments, full_text, idx_to_time FROM videos ORDER BY upload_date ASC, vid ASC"
    ):
        dt = parse_date(upload_date)
        date_iso = dt.strftime("%Y-%m-%d")
        month_key = dt.strftime("%Y-%m")
        year_key = dt.year

        dur = 0
        if idx_json:
            tail = idx_json[-32:]
            m = re.search(r":\s*(\d+)\s*\}$", tail)
            if m:
                dur = int(m.group(1))

        words = full_text.count(" ") if full_text else 0
        wpm = round(words / (dur / 60.0)) if dur >= 60 and words > 0 else 0

        segments = json.loads(seg_json) if seg_json else []
        if dur == 0 and segments:
            dur = int(segments[-1][0])

        peak_wpm, peak_sec = compute_peak_5min_wpm(segments, dur)
        mattr = compute_mattr(full_text or "") if dur >= 3600 else 0.0

        rec = {
            "vid": vid,
            "title": title,
            "date": date_iso,
            "dt": dt,
            "year": year_key,
            "month": month_key,
            "duration": dur,
            "words": words,
            "wpm": wpm,
        }
        videos.append(rec)

        ma = monthly_acc[month_key]
        ma["vods"] += 1
        ma["sec"] += dur
        ma["words"] += words
        if wpm > 0 and dur >= 600:
            ma["wpm_weighted_num"] += words
            ma["wpm_weighted_den"] += dur / 60.0
        if mattr > 0:
            ma["vocab_sum"] += mattr
            ma["vocab_cnt"] += 1

        dow = dt.weekday()
        dow_acc[dow]["vods"] += 1
        dow_acc[dow]["sec"] += dur

        if dur > 0:
            for bi, (_, lo, hi) in enumerate(dur_buckets_spec):
                if lo <= dur < hi:
                    dur_dist[bi]["vods"] += 1
                    break

        ya = yearly_acc[year_key]
        ya["vods"] += 1
        ya["sec"] += dur
        ya["words"] += words

        if dur >= 60:
            longest_list.append((dur, vid, title, date_iso, dur, wpm))
        if dur >= 1800 and wpm >= 20:
            wpm_list.append((wpm, vid, title, date_iso, dur, wpm))
        if peak_wpm >= 20 and dur >= 1800:
            peak_yap_list.append((peak_wpm, vid, title, date_iso, dur, wpm, peak_sec))
        if mattr > 0:
            vocab_list.append((mattr, vid, title, date_iso, dur, wpm))

    n_vods = len(videos)
    vid_to_idx = {v["vid"]: i for i, v in enumerate(videos)}
    print(f"Loaded {n_vods} videos in {time.time() - t0:.1f}s. Scanning word_map...", flush=True)

    # Load clean word counts per video from word_map
    # Only keep pure alpha words >= 4 chars not in stopwords/blocklist for clean analytics
    t1 = time.time()
    vid_word_counts: list[dict[str, int]] = [{} for _ in range(n_vods)]
    global_word_counts: Counter[str] = Counter()
    year_word_counts: dict[int, Counter[str]] = defaultdict(Counter)
    year_word_vids: dict[int, Counter[str]] = defaultdict(Counter)

    sorted_months = sorted(monthly_acc.keys())
    month_to_idx = {mk: i for i, mk in enumerate(sorted_months)}
    month_word_counts: list[Counter[str]] = [Counter() for _ in sorted_months]
    month_word_vids: list[Counter[str]] = [Counter() for _ in sorted_months]
    month_words_arr = [monthly_acc[mk]["words"] for mk in sorted_months]
    month_vod_cnt_arr = [monthly_acc[mk]["vods"] for mk in sorted_months]
    month_sec_arr = [monthly_acc[mk]["sec"] for mk in sorted_months]

    max_dt = videos[-1]["dt"] if videos else datetime.utcnow()
    recent_cutoff = max_dt - timedelta(days=90)
    recent_word_counts: Counter[str] = Counter()
    recent_word_vids: Counter[str] = Counter()
    prior_word_counts: Counter[str] = Counter()
    recent_total_words = 0
    prior_total_words = 0
    for v in videos:
        if v["dt"] >= recent_cutoff:
            recent_total_words += v["words"]
        else:
            prior_total_words += v["words"]

    for word, vid, seg_json in conn.execute("SELECT word, vid, segment_indexes FROM word_map"):
        if len(word) < 4 or not word.isalpha() or word in sw:
            continue
        vidx = vid_to_idx.get(vid)
        if vidx is None:
            continue
        # Fast array length without full json.loads: count commas + 1
        cnt = seg_json.count(",") + 1 if seg_json and seg_json != "[]" else 0
        if cnt == 0:
            continue
        vid_word_counts[vidx][word] = cnt
        global_word_counts[word] += cnt
        v = videos[vidx]
        year_word_counts[v["year"]][word] += cnt
        year_word_vids[v["year"]][word] += 1
        mi = month_to_idx[v["month"]]
        month_word_counts[mi][word] += cnt
        month_word_vids[mi][word] += 1
        if v["dt"] >= recent_cutoff:
            recent_word_counts[word] += cnt
            recent_word_vids[word] += 1
        else:
            prior_word_counts[word] += cnt

    conn.close()
    print(f"Scanned word_map in {time.time() - t1:.1f}s ({len(global_word_counts):,} clean words).", flush=True)

    # 1. Corpus overview & monthly series
    total_sec = sum(v["duration"] for v in videos)
    total_words = sum(v["words"] for v in videos)
    valid_wpms = sorted(v["wpm"] for v in videos if v["wpm"] > 0 and v["duration"] >= 600)
    median_wpm = valid_wpms[len(valid_wpms) // 2] if valid_wpms else 0
    avg_wpm = round(total_words / (total_sec / 60.0)) if total_sec > 0 else 0

    corpus = {
        "totalVods": n_vods,
        "totalHours": round(total_sec / 3600.0, 1),
        "totalWords": total_words,
        "avgWpm": avg_wpm,
        "medianWpm": median_wpm,
        "avgDurationSec": round(total_sec / n_vods) if n_vods else 0,
        "firstDate": videos[0]["date"] if videos else "",
        "lastDate": videos[-1]["date"] if videos else "",
        "updatedAt": updated_at,
    }

    monthly = []
    for mk in sorted(monthly_acc.keys()):
        ma = monthly_acc[mk]
        m_wpm = round(ma["wpm_weighted_num"] / ma["wpm_weighted_den"]) if ma["wpm_weighted_den"] > 0 else 0
        m_vocab = round(ma["vocab_sum"] / ma["vocab_cnt"], 1) if ma["vocab_cnt"] > 0 else None
        m_avg_min = round((ma["sec"] / ma["vods"]) / 60.0) if ma["vods"] > 0 else 0
        monthly.append({
            "month": mk,
            "vods": ma["vods"],
            "hours": round(ma["sec"] / 3600.0, 1),
            "words": ma["words"],
            "avgWpm": m_wpm,
            "avgVocab": m_vocab,
            "avgDurationMin": m_avg_min,
        })

    # Cadence highlights: busiest month, longest consecutive-day upload streak, longest gap, weekly pace
    unique_dates = sorted({v["dt"].date() for v in videos})
    best_streak = (0, None, None)
    best_gap = (0, None, None)
    if unique_dates:
        cur_start = unique_dates[0]
        cur_len = 1
        for i in range(1, len(unique_dates)):
            diff = (unique_dates[i] - unique_dates[i - 1]).days
            if diff == 1:
                cur_len += 1
            else:
                if cur_len > best_streak[0]:
                    best_streak = (cur_len, cur_start, unique_dates[i - 1])
                if diff - 1 > best_gap[0]:
                    best_gap = (diff - 1, unique_dates[i - 1], unique_dates[i])
                cur_start = unique_dates[i]
                cur_len = 1
        if cur_len > best_streak[0]:
            best_streak = (cur_len, cur_start, unique_dates[-1])

    busiest_month = max(monthly, key=lambda m: m["hours"]) if monthly else None
    span_weeks = max(((unique_dates[-1] - unique_dates[0]).days / 7.0), 1.0) if len(unique_dates) >= 2 else 1.0
    cadence = {
        "dayOfWeek": [
            {"day": d["day"], "vods": d["vods"], "hours": round(d["sec"] / 3600.0, 1)}
            for d in dow_acc
        ],
        "durationDist": dur_dist,
        "busiestMonth": {
            "month": busiest_month["month"],
            "hours": busiest_month["hours"],
            "vods": busiest_month["vods"],
        } if busiest_month else None,
        "longestStreak": {
            "days": best_streak[0],
            "start": best_streak[1].isoformat() if best_streak[1] else "",
            "end": best_streak[2].isoformat() if best_streak[2] else "",
        },
        "longestGap": {
            "days": best_gap[0],
            "start": best_gap[1].isoformat() if best_gap[1] else "",
            "end": best_gap[2].isoformat() if best_gap[2] else "",
        },
        "avgVodsPerWeek": round(n_vods / span_weeks, 1),
        "avgHoursPerWeek": round((total_sec / 3600.0) / span_weeks, 1),
    }

    # 2. Eras (year-by-year signature breakout words)
    eras = []
    total_corpus_words = max(total_words, 1)
    for year in sorted(yearly_acc.keys()):
        ya = yearly_acc[year]
        y_words = max(ya["words"], 1)
        other_words = max(total_corpus_words - y_words, 1)
        min_vids = 3 if ya["vods"] < 150 else 5
        min_cnt = 15 if ya["vods"] < 150 else 25

        scored = []
        y_counts = year_word_counts[year]
        y_vids = year_word_vids[year]
        for w, cnt in y_counts.items():
            vc = y_vids[w]
            if vc < min_vids or cnt < min_cnt:
                continue
            other_cnt = global_word_counts[w] - cnt
            rate_in = cnt / y_words
            rate_out = (other_cnt + 2.0) / other_words
            lift = rate_in / rate_out
            if lift < 1.8:
                continue
            score = math.log2(lift) * math.log2(1 + vc) * (math.log2(1 + cnt) ** 0.5)
            scored.append((score, w, cnt, vc, round(lift, 1)))

        scored.sort(reverse=True)
        eras.append({
            "year": year,
            "vods": ya["vods"],
            "hours": round(ya["sec"] / 3600.0, 1),
            "avgWpm": round(ya["words"] / (ya["sec"] / 60.0)) if ya["sec"] > 0 else 0,
            "words": [
                {"word": w, "count": cnt, "vids": vc, "lift": lift}
                for _, w, cnt, vc, lift in scored[:14]
            ],
        })

    # 2b. Analytically detected eras (TF-IDF temporal segmentation)
    t_era = time.time()
    detected_eras = detect_analytical_eras(
        sorted_months,
        month_word_counts,
        month_word_vids,
        month_words_arr,
        month_vod_cnt_arr,
        month_sec_arr,
        global_word_counts,
        total_corpus_words,
    )
    print(f"Detected {len(detected_eras)} analytical eras in {time.time() - t_era:.2f}s.", flush=True)

    # 3. Rising Now (Last 90 days vs prior)
    rising = []
    r_tot = max(recent_total_words, 1)
    p_tot = max(prior_total_words, 1)
    for w, cnt in recent_word_counts.items():
        vc = recent_word_vids[w]
        if vc < 3 or cnt < 10:
            continue
        p_cnt = prior_word_counts.get(w, 0)
        rate_r = cnt / r_tot
        rate_p = (p_cnt + 1.5) / p_tot
        lift = rate_r / rate_p
        if lift < 2.2:
            continue
        score = math.log2(lift) * math.log2(1 + vc) * (math.log2(1 + cnt) ** 0.45)
        rising.append((score, w, cnt, vc, round(lift, 1)))
    rising.sort(reverse=True)
    rising_out = [
        {"word": w, "count": cnt, "vids": vc, "lift": lift}
        for _, w, cnt, vc, lift in rising[:18]
    ]

    # 4. Per-VOD Standout Words (local +-15 VOD sliding window + global prior)
    t2 = time.time()
    RADIUS = 15
    win_counts: Counter[str] = Counter()
    win_words = 0

    # Initialize window [0 .. min(n_vods-1, RADIUS)]
    init_end = min(n_vods, RADIUS + 1)
    for j in range(init_end):
        win_words += videos[j]["words"]
        for w, c in vid_word_counts[j].items():
            win_counts[w] += c

    vod_standouts: dict[str, list[list]] = {}
    for i in range(n_vods):
        # Expand right edge to i + RADIUS
        add_idx = i + RADIUS
        if i > 0 and add_idx < n_vods:
            win_words += videos[add_idx]["words"]
            for w, c in vid_word_counts[add_idx].items():
                win_counts[w] += c
        # Shrink left edge i - RADIUS - 1
        rem_idx = i - RADIUS - 1
        if rem_idx >= 0:
            win_words -= videos[rem_idx]["words"]
            for w, c in vid_word_counts[rem_idx].items():
                nv = win_counts[w] - c
                if nv <= 0:
                    del win_counts[w]
                else:
                    win_counts[w] = nv

        v = videos[i]
        v_words = max(v["words"], 400)
        neighbor_words = max(win_words - v["words"], 4000)

        scored = []
        for w, cnt in vid_word_counts[i].items():
            if cnt < 4:
                continue
            neigh_cnt = max(win_counts.get(w, 0) - cnt, 0)
            # Blend local neighbor rate with global corpus rate so perennial words don't falsely spike
            local_rate = (neigh_cnt + 1.0) / neighbor_words
            global_rate = (global_word_counts[w] + 1.0) / total_corpus_words
            baseline_rate = max(local_rate, global_rate * 0.75)
            vid_rate = cnt / v_words
            lift = vid_rate / baseline_rate
            if lift < 2.5:
                continue
            score = math.log2(lift) * math.log2(1 + cnt)
            scored.append((score, w, cnt))

        if scored:
            scored.sort(reverse=True)
            vod_standouts[v["vid"]] = [[w, cnt] for _, w, cnt in scored[:6]]

    print(f"Computed +-15 VOD standouts in {time.time() - t2:.1f}s.", flush=True)

    # 5. Leaderboards (both desc = highest and asc = lowest for every metric)
    def fmt_lb(items):
        return [
            {
                "vid": vid,
                "title": title,
                "date": date_iso,
                "duration": dur,
                "wpm": wpm,
                "value": val,
            }
            for val, vid, title, date_iso, dur, wpm in items[:12]
        ]

    def fmt_yap(items):
        return [
            {
                "vid": vid,
                "title": title,
                "date": date_iso,
                "duration": dur,
                "wpm": wpm,
                "value": val,
                "startSec": peak_sec,
            }
            for val, vid, title, date_iso, dur, wpm, peak_sec in items[:12]
        ]

    leaderboards = {
        "peakYap": {
            "desc": fmt_yap(sorted(peak_yap_list, reverse=True)),
            "asc": fmt_yap(sorted(peak_yap_list)),
        },
        "wpm": {
            "desc": fmt_lb(sorted(wpm_list, reverse=True)),
            "asc": fmt_lb(sorted(wpm_list)),
        },
        "length": {
            "desc": fmt_lb(sorted(longest_list, reverse=True)),
            "asc": fmt_lb(sorted(longest_list)),
        },
        "richestVocab": {
            "desc": fmt_lb(sorted(vocab_list, reverse=True)),
            "asc": fmt_lb(sorted(vocab_list)),
        },
    }

    avg_vocab = round(sum(x[0] for x in vocab_list) / len(vocab_list), 1) if vocab_list else 0.0
    corpus["avgVocab"] = avg_vocab

    payload = {
        "corpus": corpus,
        "monthly": monthly,
        "cadence": cadence,
        "detectedEras": detected_eras,
        "eras": eras,
        "rising": rising_out,
        "leaderboards": leaderboards,
        "vodStandouts": vod_standouts,
    }

    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(payload, f, separators=(",", ":"))

    size_kb = os.path.getsize(out_path) / 1024.0
    print(f"Wrote {out_path} ({size_kb:.1f} KB) in {time.time() - t0:.1f}s total.", flush=True)

    # Quick summary printout
    print("\n=== Detected Analytical Eras ===")
    for era in detected_eras:
        top5 = ", ".join(f"{w['word']}({w['lift']}x)" for w in era["words"][:5])
        print(f"  {era['startMonth']}..{era['endMonth']} ({era['months']}m, {era['vods']} VODs): {top5}")
    print("\n=== Rising (Last 90d) ===")
    print("  " + ", ".join(f"{w['word']}({w['count']}, {w['lift']}x)" for w in rising_out[:12]))
    return payload


def main() -> int:
    parser = argparse.ArgumentParser(description="Build analytics.json from squeex.db")
    parser.add_argument("--db", default=DEFAULT_DB_PATH, help="Path to squeex.db")
    parser.add_argument("--out", default=DEFAULT_OUT_PATH, help="Output path for analytics.json")
    args = parser.parse_args()
    build_analytics(args.db, args.out)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
