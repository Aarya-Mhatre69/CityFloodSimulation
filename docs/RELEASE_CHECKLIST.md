# Release checklist (owner actions; nothing here has been done)

Do not publish tiles or a built bundle until every item is ticked.

## Repository hygiene
- [ ] Set a GitHub noreply address BEFORE the first commit (`git config user.email "<id>+<user>@users.noreply.github.com"`). The current address is personal and would be baked into history.
- [ ] Review `git status`; confirm `out/`, `cache/`, `spike/data`, `spike/web/public`, `spike/web/dist`, `results/_*` are ignored (see `.gitignore`).
- [ ] grep the tree for personal paths (`C:\Users`, your username) before committing; `spike/data/**/*.state` contains one (ignored).
- [ ] Make the first commit, create the GitHub repo, push.
- [ ] Replace the placeholder User-Agent (`https://github.com/<placeholder>`) in `pipeline/config.py` and `configs/navi_mumbai.yaml` with the real repo URL or contact.

## Licences
- [x] Copernicus: licence read 2026-12-09; redistribution of modified terrain is allowed with the notices in NOTICE and the About panel (liability sentence, no endorsement, bind recipients). `web/vite.config.ts` `publicDir: "../out"` copies terrain into every `web/dist`; the owner can now set `CITYTWIN_TERRAIN_LICENCE_OK=1` for a release build.
- [x] Manifest licence string for Google Open Buildings is CC-BY-4.0 (fixed in an earlier build).
- [ ] Ship ODbL notice and link (https://opendatacommons.org/licenses/odbl/1-0/) alongside building tiles, and the pipeline code.
- [ ] Ship third-party software notices (three.js, earcut, etc.).
- [ ] Keep the UI attribution untruncated (Overture sub-sources and the Copernicus "Produced using" notice).

## Hosting headers
- [ ] Serve with HSTS, `X-Content-Type-Options: nosniff`, `Referrer-Policy`, and `Content-Security-Policy` including `frame-ancestors` (a `<meta>` CSP cannot carry it).
- [ ] `manifest.json`: `Cache-Control: no-cache`; chunk files long-lived only if URLs are versioned.
- [ ] Serve `.bin`/`.br` with correct `Content-Type`; a 404 must be a real 404, not `index.html`.
- [ ] Confirm the host serves worker scripts under the CSP.

## Claims
- [ ] Re-run the benchmark if the app changed; README numbers must match `results/*.json`.

## Real-device test (owner, about 10 minutes)
1. In `web/`: `npm run build` then `npm run preview -- --host`. Open the "Network" address it prints (same Wi-Fi) on the phone / laptop.
2. Note: the picked quality (Settings > Controls > Quality line), whether it loads, how smooth orbiting feels, and whether the flood demo runs.
3. Append `?debug=1` to the address for the frame-time panel; screenshot it. Send the numbers and the device model.
