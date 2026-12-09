# Contributing to CityFloodSimulation

Thanks for helping. This project is small on purpose, so a good change can be a few lines.

## Ways to help (no code needed)
* **Test on your device** and report the result (phone, integrated graphics, old laptop). Use the "Device test report" issue template.
* **Fix the map at the source.** Most heights are estimates. Adding `height` or `building:levels` tags in [OpenStreetMap](https://www.openstreetmap.org) improves the model for everyone.
* **Find open data** (drain maps, rain-gauge series, measured flood depths) and link it in an issue.
* **Improve docs**, screenshots and translations.

## Set up
```bash
git clone https://github.com/<you>/CityFloodSimulation.git
cd CityFloodSimulation/web && npm install && npm run dev   # http://localhost:5174
```
Python pipeline (only if you change data processing): `pip install -r pipeline/requirements.txt pytest`.

## Before you open a pull request
1. `python -m pytest tests/pipeline -q` passes (if you touched `pipeline/`).
2. In `web/`: `npx tsc --noEmit`, `npm test`, `npm run build` all pass, and `npm run check:size` stays under budget (170 KB compressed per script).
3. For anything visual, add a before/after screenshot to the PR.
4. Keep it honest: new numbers in docs must come from a file in `results/` or a linked source. The flood layer must keep saying it is a scenario, not a forecast, unless it is genuinely calibrated.
5. Keep data credits intact. Do not remove notices from `NOTICE`, the About panel or `out/**/NOTICE.txt`.

## Style
* TypeScript strict, no new runtime dependencies without discussion (the size budget is real).
* Prefer deleting code to adding it. Small PRs get reviewed fastest.
* Comment the *why*, not the *what*.

## Pull request flow
Fork, branch (`fix/road-edges`), commit, open a PR against `main`, fill in the template. A maintainer reviews, CI must be green, and we squash-merge. First-time contributors are welcome to ask questions in the PR.

## Reporting security issues
See [SECURITY.md](SECURITY.md). Do not open a public issue for vulnerabilities.
