# Updating the SqueexVodSearch Database

The production database lives at `app/data/squeex.db` on Lightsail (`~600 MB` SQLite).
You can update it incrementally from any machine (Windows, macOS, or Linux) using `scripts/update_db.py`.

## One-time setup

```bash
python -m venv preprocessing/venv
# Windows:
preprocessing\venv\Scripts\python -m pip install -r preprocessing/requirements.txt
# macOS / Linux:
# preprocessing/venv/bin/python -m pip install -r preprocessing/requirements.txt
```

## Updating videos, captions, suggestions, and deploying

```bash
# Preview how many new VODs are on @SqueexVODs since the last update:
preprocessing\venv\Scripts\python preprocessing/scripts/update_db.py --dry-run

# Full update (pulls squeex.db if not local, fetches new VODs, updates suggestions.json, deploys & restarts PM2):
preprocessing\venv\Scripts\python preprocessing/scripts/update_db.py --all
```

### Useful flags
- `--pull` — re-download the latest `squeex.db` from Lightsail first (gzip-compressed over SSH).
- `--deploy` — upload updated `squeex.db` to Lightsail, verify SQLite integrity, back up the old DB, swap atomically, and run `pm2 restart squeex-vod-search`.
- `--suggestions` — regenerate `suggestions.json` directly from `squeex.db`.
- `--sleep 1.5` — delay between YouTube caption requests (increase if YouTube rate-limits).
- `--cookies-from-browser firefox` — pass browser cookies to `yt-dlp` if YouTube requires auth.

Progress is committed to `squeex.db` after every video, so if a run is interrupted you can safely re-run it and it will resume where it left off.

## Publishing frontend & `suggestions.json` updates

Both GitHub Pages frontends share the same history:
```bash
git push origin main          # https://lawrencehook.github.io/SqueexVodSearch/
git push squeeniehutjr main   # https://squeeniehutjr.github.io/vod-search/
```
