"""
Incremental updater for SqueexVodSearch's SQLite database (app/data/squeex.db).

Fetches newly uploaded videos and English captions from YouTube (@SqueexVODs),
parses them using the exact schema expected by app/lib/get.js, and inserts them
directly into squeex.db (resumable per-video — safe to stop and re-run).

Common usage:
    # Pull current DB from Lightsail (if missing locally), fetch new VODs, update DB:
    python preprocessing/scripts/update_db.py

    # Full end-to-end refresh: pull DB -> fetch new VODs -> refresh suggestions -> deploy:
    python preprocessing/scripts/update_db.py --all

    # Preview how many new videos are available without downloading captions:
    python preprocessing/scripts/update_db.py --dry-run

    # Deploy already-updated local squeex.db to Lightsail + restart PM2:
    python preprocessing/scripts/update_db.py --deploy-only
"""

import argparse
import glob
import gzip
import html
import json
import os
import re
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import time
from datetime import datetime

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
PREPROC_DIR = os.path.abspath(os.path.join(SCRIPT_DIR, ".."))
REPO_ROOT = os.path.abspath(os.path.join(PREPROC_DIR, ".."))

DEFAULT_DB_PATH = os.path.join(REPO_ROOT, "app", "data", "squeex.db")
DEFAULT_VTT_DIR = os.path.join(PREPROC_DIR, "data", "vtt")
DEFAULT_CHANNEL = "https://www.youtube.com/@SqueexVODs/videos"
DEFAULT_REMOTE_HOST = "lightsail"
DEFAULT_REMOTE_DB = "/home/ec2-user/github/SqueexVodSearch/app/data/squeex.db"
DEFAULT_PM2_APP = "squeex-vod-search"


def ensure_schema(conn: sqlite3.Connection) -> None:
    c = conn.cursor()
    c.execute(
        """CREATE TABLE IF NOT EXISTS videos (
            vid TEXT PRIMARY KEY,
            title TEXT,
            upload_date INTEGER,
            segments TEXT,
            full_text TEXT,
            idx_to_time TEXT
        )"""
    )
    c.execute(
        """CREATE TABLE IF NOT EXISTS word_map (
            word TEXT,
            vid TEXT,
            segment_indexes TEXT,
            PRIMARY KEY (word, vid)
        )"""
    )
    c.execute("CREATE INDEX IF NOT EXISTS idx_word ON word_map(word)")
    c.execute(
        """CREATE TABLE IF NOT EXISTS info (
            key TEXT PRIMARY KEY,
            value TEXT
        )"""
    )
    conn.commit()


def load_stopwords() -> set:
    import nltk
    from nltk.corpus import stopwords

    try:
        return set(stopwords.words("english"))
    except LookupError:
        print("Downloading NLTK English stopwords corpus...")
        nltk.download("stopwords", quiet=True)
        return set(stopwords.words("english"))


def get_sec(time_str: str) -> int:
    """Convert HH:MM:SS.mmm VTT timestamp to integer seconds."""
    h, m, s = re.sub(r"\..*$", "", time_str).split(":")
    return int(h) * 3600 + int(m) * 60 + int(s)


TOKEN_RE = re.compile(r"[a-z0-9]+(?:'[a-z0-9]+)*")


def tokenize_text(text: str) -> list[str]:
    """Extract lowercase word tokens, stripping edge punctuation while keeping contractions."""
    normalized = text.lower().replace("\u2019", "'").replace("\u2018", "'")
    return TOKEN_RE.findall(normalized)


def build_word_map_from_segments(segments: list, sw: set) -> dict[str, list[int]]:
    word_map: dict[str, set[int]] = {}
    for idx, seg in enumerate(segments):
        text = seg[1] if len(seg) > 1 and isinstance(seg[1], str) else ""
        for word in tokenize_text(text):
            if word in sw:
                continue
            if word in word_map:
                word_map[word].add(idx)
            else:
                word_map[word] = {idx}
    return {word: sorted(idxs) for word, idxs in word_map.items()}


def rebuild_word_map(conn: sqlite3.Connection) -> tuple[int, int, int, int]:
    """Rebuild the entire word_map table from videos.segments using normalized tokenization."""
    sw = load_stopwords()
    before_rows, before_words = conn.execute(
        "SELECT COUNT(*), COUNT(DISTINCT word) FROM word_map"
    ).fetchone()

    print(
        f"Rebuilding word_map (before: {before_rows:,} rows, {before_words:,} unique words)...",
        flush=True,
    )
    t0 = time.time()

    c = conn.cursor()
    c.execute("DROP INDEX IF EXISTS idx_word")
    c.execute("DELETE FROM word_map")

    batch: list[tuple[str, str, str]] = []
    processed = 0
    for vid, seg_json in conn.execute("SELECT vid, segments FROM videos"):
        segments = json.loads(seg_json) if seg_json else []
        wm = build_word_map_from_segments(segments, sw)
        for word, idxs in wm.items():
            batch.append((word, vid, json.dumps(idxs, separators=(",", ":"))))
        if len(batch) >= 50000:
            c.executemany(
                "INSERT INTO word_map (word, vid, segment_indexes) VALUES (?, ?, ?)",
                batch,
            )
            batch.clear()
        processed += 1
        if processed % 400 == 0:
            print(f"  processed {processed} videos ({time.time() - t0:.1f}s)...", flush=True)

    if batch:
        c.executemany(
            "INSERT INTO word_map (word, vid, segment_indexes) VALUES (?, ?, ?)",
            batch,
        )
        batch.clear()

    print("Creating idx_word and running ANALYZE...", flush=True)
    c.execute("CREATE INDEX IF NOT EXISTS idx_word ON word_map(word)")
    c.execute("ANALYZE")
    conn.commit()

    after_rows, after_words = conn.execute(
        "SELECT COUNT(*), COUNT(DISTINCT word) FROM word_map"
    ).fetchone()
    print(
        f"Rebuilt word_map across {processed} videos in {time.time() - t0:.1f}s "
        f"(after: {after_rows:,} rows, {after_words:,} unique words).",
        flush=True,
    )
    return before_rows, before_words, after_rows, after_words


def parse_vtt(vtt_path: str, sw: set) -> dict:
    """Parse a .vtt file into the exact schema used by parse.py and app/lib/get.js."""
    import webvtt

    segments = []
    word_map = {}
    full_text = ""
    idx_to_time = {}
    seen_starts = set()

    for caption in webvtt.read(vtt_path):
        start = get_sec(caption.start)
        raw_text = html.unescape(caption.text)
        text = re.sub(r"\[.*?\]", "", raw_text).strip().lower()
        text = re.sub(r"^>>\s*", "", text)

        if "\n" in text:
            continue
        if text == "":
            continue
        if start in seen_starts:
            continue
        if len(segments) > 0 and text == segments[-1][1]:
            continue

        seen_starts.add(start)
        segments.append([start, text])

        idx = len(segments) - 1
        for word in tokenize_text(text):
            if word in sw:
                continue
            if word in word_map:
                word_map[word].add(idx)
            else:
                word_map[word] = {idx}

        full_text += " " + text
        idx_to_time[str(len(full_text))] = get_sec(caption.end)

    word_map_lists = {word: sorted(idxs) for word, idxs in word_map.items()}
    return {
        "segments": segments,
        "word_map": word_map_lists,
        "full_text": full_text,
        "idx_to_time": idx_to_time,
    }


def pull_db_from_remote(remote_host: str, remote_db: str, local_db: str) -> None:
    os.makedirs(os.path.dirname(local_db), exist_ok=True)
    tmp_path = local_db + ".downloading"
    print(f"Pulling {remote_host}:{remote_db} (gzip-compressed over SSH)...")
    t0 = time.time()

    proc = subprocess.Popen(
        ["ssh", "-o", "BatchMode=yes", remote_host, f"gzip -1 -c '{remote_db}'"],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )
    assert proc.stdout is not None
    try:
        with gzip.GzipFile(fileobj=proc.stdout, mode="rb") as gz_in, open(tmp_path, "wb") as out_f:
            shutil.copyfileobj(gz_in, out_f, length=1024 * 1024)
        stderr = proc.stderr.read().decode("utf-8", errors="replace") if proc.stderr else ""
        rc = proc.wait()
        if rc != 0:
            raise RuntimeError(f"SSH pull failed (exit {rc}): {stderr.strip()}")
    except Exception:
        if os.path.exists(tmp_path):
            os.remove(tmp_path)
        raise

    # Verify downloaded DB before replacing
    conn = sqlite3.connect(tmp_path)
    try:
        count = conn.execute("SELECT COUNT(*) FROM videos").fetchone()[0]
    finally:
        conn.close()

    if os.path.exists(local_db):
        shutil.copy2(local_db, local_db + ".bak")
    os.replace(tmp_path, local_db)
    size_mb = os.path.getsize(local_db) / (1024 * 1024)
    print(f"Pulled {local_db} ({size_mb:.1f} MB, {count} videos) in {time.time() - t0:.1f}s.")


def deploy_db_to_remote(remote_host: str, remote_db: str, local_db: str, pm2_app: str) -> None:
    if not os.path.exists(local_db):
        raise FileNotFoundError(f"Local DB not found: {local_db}")

    size_mb = os.path.getsize(local_db) / (1024 * 1024)
    remote_new = remote_db + ".new"
    remote_bak = remote_db + ".bak"
    print(f"Uploading {local_db} ({size_mb:.1f} MB) compressed to {remote_host}:{remote_new}...")
    t0 = time.time()

    proc = subprocess.Popen(
        ["ssh", "-o", "BatchMode=yes", remote_host, f"gunzip -c > '{remote_new}'"],
        stdin=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )
    assert proc.stdin is not None
    with open(local_db, "rb") as in_f, gzip.GzipFile(fileobj=proc.stdin, mode="wb", compresslevel=1) as gz_out:
        shutil.copyfileobj(in_f, gz_out, length=1024 * 1024)
    proc.stdin.close()
    stderr = proc.stderr.read().decode("utf-8", errors="replace") if proc.stderr else ""
    rc = proc.wait()
    if rc != 0:
        raise RuntimeError(f"SSH upload failed (exit {rc}): {stderr.strip()}")
    print(f"Upload complete in {time.time() - t0:.1f}s. Verifying and swapping on remote...")

    verify_and_swap = (
        f"python3 -c \"import sqlite3; c=sqlite3.connect('{remote_new}'); "
        f"ok=c.execute('PRAGMA quick_check').fetchone()[0]; "
        f"n=c.execute('SELECT COUNT(*) FROM videos').fetchone()[0]; "
        f"u=c.execute(\\\"SELECT value FROM info WHERE key='updatedAt'\\\").fetchone()[0]; "
        f"assert ok == 'ok', ok; print(f'Remote DB verified: {{n}} videos, updatedAt={{u}}')\" "
        f"&& cp '{remote_db}' '{remote_bak}' "
        f"&& mv '{remote_new}' '{remote_db}' "
        f"&& pm2 restart '{pm2_app}'"
    )
    res = subprocess.run(
        ["ssh", "-o", "BatchMode=yes", remote_host, verify_and_swap],
        text=True,
        capture_output=True,
    )
    if res.stdout:
        print(res.stdout.strip())
    if res.returncode != 0:
        raise RuntimeError(f"Remote swap/restart failed (exit {res.returncode}): {res.stderr.strip()}")
    print("Deploy complete.")


def fetch_channel_video_ids(channel_url: str, cookies_from_browser: str | None) -> list[tuple[str, str]]:
    """Return list of (vid, title) from the channel, excluding Shorts."""
    cmd = [
        sys.executable, "-m", "yt_dlp",
        "--flat-playlist",
        "--no-warnings",
        "--match-filter", "original_url!*=/shorts/ & url!*=/shorts/",
        "--print", "%(id)s\t%(title)s",
        channel_url,
    ]
    if cookies_from_browser:
        cmd.extend(["--cookies-from-browser", cookies_from_browser])

    print(f"Fetching video list from {channel_url} ...")
    res = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace")
    if res.returncode != 0:
        raise RuntimeError(f"yt-dlp playlist fetch failed:\n{res.stderr}")

    videos = []
    seen = set()
    for line in res.stdout.splitlines():
        if not line.strip():
            continue
        parts = line.split("\t", 1)
        vid = parts[0].strip()
        title = parts[1].strip() if len(parts) > 1 else ""
        if vid and vid not in seen:
            seen.add(vid)
            videos.append((vid, title))
    return videos


def download_video_captions(
    vid: str,
    work_dir: str,
    cookies_from_browser: str | None,
) -> tuple[str | None, dict | None, str]:
    """Download .en.vtt (auto or manual) + .info.json in a single yt-dlp invocation."""
    url = f"https://www.youtube.com/watch?v={vid}"
    out_tpl = os.path.join(work_dir, "%(id)s.%(ext)s")
    cmd = [
        sys.executable, "-m", "yt_dlp",
        "--skip-download",
        "--write-auto-subs",
        "--write-subs",
        "--sub-langs", "en,en-orig,en-US",
        "--sub-format", "vtt",
        "--write-info-json",
        "--no-warnings",
        "--retries", "2",
        "-o", out_tpl,
        url,
    ]
    if cookies_from_browser:
        cmd.extend(["--cookies-from-browser", cookies_from_browser])

    res = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace")

    info_path = os.path.join(work_dir, f"{vid}.info.json")
    info = None
    if os.path.exists(info_path):
        with open(info_path, "r", encoding="utf-8") as f:
            info = json.load(f)

    # Prefer exact .en.vtt, then any English .vtt
    vtt_candidates = [
        os.path.join(work_dir, f"{vid}.en.vtt"),
        os.path.join(work_dir, f"{vid}.en-orig.vtt"),
        os.path.join(work_dir, f"{vid}.en-US.vtt"),
    ]
    vtt_path = next((p for p in vtt_candidates if os.path.exists(p)), None)
    if vtt_path is None:
        matches = sorted(glob.glob(os.path.join(work_dir, f"{vid}.en*.vtt")))
        if matches:
            vtt_path = matches[0]

    err = (res.stderr or "").strip()
    return vtt_path, info, err


def upsert_video(
    conn: sqlite3.Connection,
    vid: str,
    title: str,
    upload_date: int,
    parsed: dict,
) -> int:
    c = conn.cursor()
    c.execute(
        "INSERT OR REPLACE INTO videos (vid, title, upload_date, segments, full_text, idx_to_time) VALUES (?, ?, ?, ?, ?, ?)",
        (
            vid,
            title,
            upload_date,
            json.dumps(parsed["segments"]),
            parsed["full_text"],
            json.dumps(parsed["idx_to_time"]),
        ),
    )
    c.execute("DELETE FROM word_map WHERE vid = ?", (vid,))
    word_rows = [(word, vid, json.dumps(idxs)) for word, idxs in parsed["word_map"].items()]
    c.executemany("INSERT OR REPLACE INTO word_map (word, vid, segment_indexes) VALUES (?, ?, ?)", word_rows)
    conn.commit()
    return len(word_rows)


def main() -> int:
    parser = argparse.ArgumentParser(description="Incrementally update SqueexVodSearch SQLite DB.")
    parser.add_argument("--db", default=DEFAULT_DB_PATH, help="Path to squeex.db")
    parser.add_argument("--channel", default=DEFAULT_CHANNEL, help="YouTube channel videos URL")
    parser.add_argument("--remote-host", default=DEFAULT_REMOTE_HOST, help="SSH host alias for Lightsail")
    parser.add_argument("--remote-db", default=DEFAULT_REMOTE_DB, help="Remote path to squeex.db")
    parser.add_argument("--pm2-app", default=DEFAULT_PM2_APP, help="PM2 process name on remote")
    parser.add_argument("--pull", action="store_true", help="Pull latest squeex.db from remote before updating")
    parser.add_argument("--deploy", action="store_true", help="Deploy updated squeex.db to remote and restart PM2")
    parser.add_argument("--deploy-only", action="store_true", help="Skip fetching; only deploy local squeex.db")
    parser.add_argument("--suggestions", action="store_true", help="Regenerate suggestions.json via analyze_deviance.py")
    parser.add_argument("--analytics", action="store_true", help="Regenerate analytics.json via build_analytics.py")
    parser.add_argument("--rebuild-word-map", action="store_true", help="Rebuild word_map from videos.segments with normalized tokenization and exit (unless --suggestions/--analytics/--deploy)")
    parser.add_argument("--all", action="store_true", help="Pull (if DB missing), fetch/update, regenerate suggestions & analytics, and deploy")
    parser.add_argument("--limit", type=int, default=0, help="Max new videos to process (0 = all)")
    parser.add_argument("--sleep", type=float, default=1.5, help="Seconds to pause between videos (default: 1.5)")
    parser.add_argument("--cookies-from-browser", default=None, help="Pass --cookies-from-browser to yt-dlp (e.g. firefox, chrome)")
    parser.add_argument("--keep-vtt", action="store_true", help="Save downloaded .vtt files under preprocessing/data/vtt")
    parser.add_argument("--dry-run", action="store_true", help="List new videos without downloading or modifying DB")
    args = parser.parse_args()

    if args.all:
        args.suggestions = True
        args.analytics = True
        args.deploy = True

    if args.deploy_only:
        deploy_db_to_remote(args.remote_host, args.remote_db, args.db, args.pm2_app)
        return 0

    if args.pull or (not os.path.exists(args.db)):
        pull_db_from_remote(args.remote_host, args.remote_db, args.db)

    conn = sqlite3.connect(args.db)
    ensure_schema(conn)

    if args.rebuild_word_map:
        rebuild_word_map(conn)
        conn.close()
        if args.suggestions:
            print("\n=== Regenerating suggestions.json ===")
            subprocess.run([sys.executable, os.path.join(SCRIPT_DIR, "analyze_deviance.py")], check=True)
        if args.analytics:
            print("\n=== Regenerating analytics.json ===")
            subprocess.run([sys.executable, os.path.join(SCRIPT_DIR, "build_analytics.py"), "--db", args.db], check=True)
        if args.deploy:
            print("\n=== Deploying to Lightsail ===")
            deploy_db_to_remote(args.remote_host, args.remote_db, args.db, args.pm2_app)
        return 0

    existing_vids = {row[0] for row in conn.execute("SELECT vid FROM videos").fetchall()}
    max_date = conn.execute("SELECT MAX(upload_date) FROM videos").fetchone()[0]
    print(f"Local DB has {len(existing_vids)} videos (latest upload_date: {max_date}).")

    channel_videos = fetch_channel_video_ids(args.channel, args.cookies_from_browser)
    missing = [(vid, title) for vid, title in channel_videos if vid not in existing_vids]
    print(f"Channel lists {len(channel_videos)} videos -> {len(missing)} not yet in DB.")

    if args.limit > 0:
        missing = missing[: args.limit]
        print(f"Limiting this run to {len(missing)} videos.")

    if args.dry_run:
        for i, (vid, title) in enumerate(missing[:30], 1):
            print(f"  {i:3d}. [{vid}] {title}")
        if len(missing) > 30:
            print(f"  ... and {len(missing) - 30} more.")
        conn.close()
        return 0

    added = 0
    skipped_no_subs = []
    skipped_errors = []

    if missing:
        sw = load_stopwords()
        if args.keep_vtt:
            os.makedirs(DEFAULT_VTT_DIR, exist_ok=True)

        with tempfile.TemporaryDirectory(prefix="squeex_vtt_") as tmp_dir:
            consecutive_429 = 0
            for idx, (vid, flat_title) in enumerate(missing, 1):
                print(f"[{idx}/{len(missing)}] {vid} - {flat_title}", flush=True)
                vtt_path, info, err = download_video_captions(vid, tmp_dir, args.cookies_from_browser)

                if vtt_path is None and "429" in err:
                    consecutive_429 += 1
                    backoff = min(30 * consecutive_429, 120)
                    print(f"  -> HTTP 429 rate-limited; backing off {backoff}s and retrying once...", flush=True)
                    time.sleep(backoff)
                    vtt_path, info, err = download_video_captions(vid, tmp_dir, args.cookies_from_browser)
                else:
                    consecutive_429 = 0

                if vtt_path is None and "429" in err and consecutive_429 >= 3:
                    print("  -> Repeated HTTP 429 from YouTube; stopping cleanly (re-run later to resume).", flush=True)
                    break

                if vtt_path is None:
                    if info is not None:
                        print(f"  -> No English captions available, skipping.", flush=True)
                        skipped_no_subs.append((vid, info.get("title") or flat_title))
                    else:
                        first_err = err.splitlines()[-1] if err else "unknown error"
                        print(f"  -> Download failed ({first_err}), skipping.", flush=True)
                        skipped_errors.append((vid, flat_title, first_err))
                else:
                    title = (info.get("title") if info else None) or flat_title
                    raw_date = (info.get("upload_date") if info else None) or ""
                    if not raw_date or not raw_date.isdigit():
                        print(f"  -> Missing upload_date for {vid}, skipping.", flush=True)
                        skipped_errors.append((vid, title, "missing upload_date"))
                    else:
                        upload_date = int(raw_date)
                        parsed = parse_vtt(vtt_path, sw)
                        if not parsed["segments"]:
                            print(f"  -> Empty captions after parsing, skipping.", flush=True)
                            skipped_no_subs.append((vid, title))
                        else:
                            n_words = upsert_video(conn, vid, title, upload_date, parsed)
                            added += 1
                            print(
                                f"  -> Added ({upload_date}, {len(parsed['segments'])} segments, {n_words} unique words).",
                                flush=True,
                            )
                            if args.keep_vtt:
                                shutil.copy2(vtt_path, os.path.join(DEFAULT_VTT_DIR, os.path.basename(vtt_path)))

                # Clean per-video temp files
                for fpath in glob.glob(os.path.join(tmp_dir, f"{vid}.*")):
                    try:
                        os.remove(fpath)
                    except OSError:
                        pass

                if idx < len(missing) and args.sleep > 0:
                    time.sleep(args.sleep)

        if added > 0:
            now_str = str(datetime.now())
            conn.execute("INSERT OR REPLACE INTO info (key, value) VALUES ('updatedAt', ?)", (now_str,))
            conn.execute("ANALYZE")
            conn.commit()
            print(f"\nUpdated info.updatedAt = {now_str}")

    total_vids = conn.execute("SELECT COUNT(*) FROM videos").fetchone()[0]
    new_max_date = conn.execute("SELECT MAX(upload_date) FROM videos").fetchone()[0]
    conn.close()

    size_mb = os.path.getsize(args.db) / (1024 * 1024)
    print(f"\n=== Summary ===")
    print(f"Added: {added} | No captions: {len(skipped_no_subs)} | Errors: {len(skipped_errors)}")
    print(f"DB now has {total_vids} videos (latest: {new_max_date}, size: {size_mb:.1f} MB).")
    if skipped_no_subs:
        print("Videos without English captions:")
        for vid, title in skipped_no_subs[:20]:
            print(f"  - {vid}: {title}")
    if skipped_errors:
        print("Videos with errors:")
        for vid, title, reason in skipped_errors[:20]:
            print(f"  - {vid}: {title} ({reason})")

    if args.suggestions:
        print("\n=== Regenerating suggestions.json ===")
        subprocess.run([sys.executable, os.path.join(SCRIPT_DIR, "analyze_deviance.py")], check=True)

    if args.analytics:
        print("\n=== Regenerating analytics.json ===")
        subprocess.run([sys.executable, os.path.join(SCRIPT_DIR, "build_analytics.py"), "--db", args.db], check=True)

    if args.deploy:
        if added == 0 and missing:
            print("\nSkipping deploy because 0 new videos were added.")
        else:
            print("\n=== Deploying to Lightsail ===")
            deploy_db_to_remote(args.remote_host, args.remote_db, args.db, args.pm2_app)

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
