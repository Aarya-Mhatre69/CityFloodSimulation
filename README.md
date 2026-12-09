# CityTwin

**A 3D model of a real city that runs in your web browser, built only from free, open data.**
The first area is **Navi Mumbai, from Vashi to Nerul** (about 5 x 7 km, 22,716 buildings). You can fly around,
change the time of day, and play a **rain-and-flood scenario** on the real ground shape.

> Status: working prototype, not deployed yet. The flood part is a **visual scenario, not a forecast**.

![15-second demo: afternoon with sun shadows, evening to night, then the flood scenario](docs/media/demo.gif)

(Full quality: [`docs/media/demo.mp4`](docs/media/demo.mp4). Re-record with `node scripts/record-demo.mjs` in `web/` while `npm run preview` runs.)

## How it works

```
Free map data (Overture, OpenStreetMap, Copernicus terrain)
   │
   ▼
pipeline/  (Python)  downloads the data, works out building heights, fixes the ground level,
   │                 and cuts everything into small compressed tiles
   ▼
out/navi_mumbai/     manifest.json + building tiles + terrain tiles
   │
   ▼
web/  (TypeScript + Three.js)  loads only the tiles near the camera, builds the 3D shapes in
                               background threads, adds sky, sea, lights and the flood simulation
```

Adding another city is mostly config: copy `configs/navi_mumbai.yaml`, change the area and name, and add a city file
under `web/src/cities/`.

## What we measured
All numbers come from files in `results/`.

| What | Value |
|---|---|
| Buildings shown | 22,716, split into 41 tiles |
| Download size of all tiles (compressed) | buildings 347 KB, terrain 165 KB |
| Time to build the tiles | 157 s with downloads (112 s of that downloading); 37 s from cached data. i5-13420H laptop |
| Size of the app's main JavaScript | ~141 KB compressed (`npm run build`) |
| Smoothness | Typical frame 8 ms (the screen's 125 Hz limit) on all quality levels, but average 70–126 fps over a 20 s orbit because of rare ~0.5 s freezes. RTX 4050 laptop only |
| Sun shadows (High and Ultra only) | No measurable cost on the RTX 4050: 6.9 ms typical frame with and without (both capped by the 144 Hz screen). `results/shadows_2026-12-05.json` |
| No graphics card at all (software rendering) | Auto picks Lite; 7 fps, first picture after 4.1 s. A worst case, slower than any built-in laptop GPU. `results/devices_2026-12-05.json` |
| Phone-sized screen (emulated) | Auto picks Balanced; layout works; 64 fps, but this still used the laptop's GPU, so it is **not** a phone measurement |

Honest caveats:
* **Most building heights are estimates, not measurements.** Only 0.4% (92 of 22,716) carry a real height or floor count in
  the open data. For 86.6% (19,656) we use the satellite machine-learning heights of Google's Open Buildings 2.5D Temporal
  dataset (2023). On the buildings that do have a real height they correlate well (rank correlation 0.69, mean error 10.6 m,
  and they run about 4 m low on towers), and beat our old footprint-size guess (mean error 23 m), so they are used. That check
  covers mostly towers, not the small buildings that make up the city. The remaining 13.0% (2,956) have no satellite height
  and still get a 3.5, 6 or 9 m guess from the footprint size. The app marks every non-measured building in a different colour.
* The ~0.5 s freezes also happen in an empty WebGL page on the same laptop, so they seem to come from the machine, not the app.
  Only one real GPU has been tested. Phones and built-in laptop graphics were only approximated (software rendering and
  phone emulation above); a real phone test is still needed. When the app detects software rendering it shows a notice.
* The terrain data is a *surface* model: it includes rooftops and trees. We lower it under buildings (by a median of about
  2 m), but have no ground truth to check that against.

## The flood scenario
Click **Flood demo** (or open `?flood=1`). Rain falls on the map and the water flows over the real terrain, around buildings
and into the sea. The screen says **SCENARIO DEMO: uncalibrated, not a forecast** the whole time.

What the simulation does (`web/src/sim/`, runs on the graphics card):
* **Rain:** the same rate everywhere. Either a slider, or a made-up "cloudburst" (8 mm/h with a 150 mm/h burst,
  ~122 mm over 3 hours).
* **Drains:** there is no real drain map, so one assumed number (default 25 mm/h) is taken away everywhere to stand in for
  drains and soil.
* **Water flow:** a standard 2D shallow-water method (de Almeida et al. 2012) on a 15.6 m grid (31 m on the Lite setting).
* **Sea and tide:** low land connected to the edge of the map counts as sea; a slider sets the tide from -2 to +2.5 m.
* **Buildings:** slow the water down and take up space, but are not solid walls.
* **Readouts:** flooded area (deeper than 10 cm), area deeper than 1 m, deepest point, and a check that no water was created or lost.

What it does **not** do: it is not checked against any real flood; it has no drains, pumps, culverts, nullahs, creek
walls or sea walls (so high-tide flooding looks worse than reality); small terrain errors create puddles that real streets
would not have. Treat it as a picture of "what if", not information about a real flood.

**Spot-check against the news (2026-12-09, `results/hotspot_check.json`):** with the default cloudburst the scenario floods 22% of
the land at its peak. Every landmark, including the two where the press reports waterlogging (APMC market, Sanpada), sits in
the 77th to 84th percentile of peak depth, so the model does not single those places out. This is a weak check (two
unsurveyed reports, no measured depths) and it shows the scenario is too uniform to rank places, which fits it having no
drains or pumps. Run it with `HOTSPOTS=1 npx vitest run tests/hotspots.test.ts` in `web/`.

**Tried and dropped (2026-12-09): burning mapped waterways into the terrain.** OSM has 45 drains, canals and streams (about 20 km)
here. Cutting them 1 m into the 30 m terrain changed the flooded share at peak from 22.1% to 21.9% and moved no landmark by more
than one percentile, so the code was not kept. The uniform ponding comes from the assumed rain, the single drain number and
the flat terrain, not from missing channels. Real drain capacity data (NMMC) is the missing piece.

How we test it: automatic tests check that a basin fills to the right level, that water is conserved, and that the
simulation stays stable (`npm test`). In the browser, `window.__flood.selfTest()` checks the graphics-card version
against the plain version on the real terrain.

CityTwin is a standalone project: it does not use or connect to FloodSense or any other flood model.

## Data and licences
* Buildings: Overture Maps (ODbL), which includes Google, Microsoft and Esri building data; heights and landmarks from
  OpenStreetMap (ODbL). Terrain: Copernicus GLO-30.
* Credits are shown on screen at all times. Details: `docs/data-licences.md` and `NOTICE`.
* **Terrain tiles may be published with notices:** the Copernicus WorldDEM-30 licence (read in full on 2026-12-09) allows distributing modified data if the source notice and its no-liability sentence stay with it and later recipients are bound likewise. They are in `NOTICE.txt` and the About panel. Not legal advice.
* The code itself is MIT-licensed.

## Run it
```bash
pip install -r pipeline/requirements.txt
python -m pipeline build --config configs/navi_mumbai.yaml   # makes out/navi_mumbai/
cd web && npm install && npm run dev                          # open http://localhost:5174
```
Useful URL options: `?q=lite|balanced|high|ultra` (quality), `?shadows=0` (turn sun shadows off), `?flood=1` (start the flood demo).

Tests: `python -m pytest tests/pipeline -q`, and in `web/`: `npm test && npm run build`.

## Not done yet
* Measured building heights (86.6% are satellite estimates, 13.0% footprint guesses; only 0.4% are real tags).
* A flood model checked against real events: needs gauge rainfall and measured depths, which NMMC does not publish as open data.
* Testing on a real phone and a laptop with built-in graphics (only emulated so far).
* Going live (see `docs/RELEASE_CHECKLIST.md`).

## More docs
`docs/design.md` (why it is built this way), `docs/pipeline.md`, `docs/chunk-format.md`, `docs/data-licences.md`,
`docs/prior-art.md`, `docs/plan.md`, `docs/RELEASE_CHECKLIST.md`, `spike/REPORT.md`.
`docs/observations/` holds 31 press-sourced flood reports (about 14 dated events) and the list of sources tried; it is enough for a qualitative spot-check, not for calibration (no hourly rain, depths or drain capacities).
