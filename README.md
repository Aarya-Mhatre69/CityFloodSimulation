# CityTwin

**A 3D model of a real city that runs in your web browser, built only from free, open data.**
The first area is **Navi Mumbai, from Vashi to Nerul** (about 5 x 7 km, 22,716 buildings). You can fly around,
change the time of day, and play a **rain-and-flood scenario** on the real ground shape.

> Status: working prototype, not deployed yet. The flood part is a **visual scenario, not a forecast**.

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
| Size of the app's main JavaScript | ~142 KB compressed (`npm run build`) |
| Smoothness | Typical frame 8 ms (the screen's 125 Hz limit) on all quality levels, but average 70–126 fps over a 20 s orbit because of rare ~0.5 s freezes. RTX 4050 laptop only |

Honest caveats:
* **Most building heights are guesses.** 99.6% (22,622 of 22,716) have no real height in the open data, so we estimate
  3.5, 6 or 9 m from the footprint size. Our attempt at a smarter estimate was no better than a constant. The app marks
  guessed buildings in a different colour.
* The ~0.5 s freezes also happen in an empty WebGL page on the same laptop, so they seem to come from the machine, not the app.
  Only one GPU has been tested; no phones or laptops with built-in graphics yet.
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

How we test it: automatic tests check that a basin fills to the right level, that water is conserved, and that the
simulation stays stable (`npm test`). In the browser, `window.__flood.selfTest()` checks the graphics-card version
against the plain version on the real terrain.

**Data source box** (in the flood panel): the water on screen can come from three places, all in the **FloodResult**
format shared with FloodSense:
* the live simulation (default);
* **Open FloodResult file**: e.g. one you saved earlier with **Save current water**; press Play to keep simulating from it;
* **Ask FloodSense API**: asks the FloodSense model for this city. FloodSense has no Navi Mumbai drainage data yet, so it
  answers "no network for this city", and nothing is drawn. Results made for another place are always refused, so nothing
  is shown in the wrong spot.
The banner always says where the water came from (scenario, model status, synthetic or not, calibrated or not).
In development, `/api` is forwarded to the FloodSense API (`FLOODSENSE_API`, default `http://localhost:8000`).

**Not FloodSense:** the flood demo does not use the FloodSense neural network. That model was trained on a made-up
drainage network and has no Mumbai drain data.

## Data and licences
* Buildings: Overture Maps (ODbL), which includes Google, Microsoft and Esri building data; heights and landmarks from
  OpenStreetMap (ODbL). Terrain: Copernicus GLO-30.
* Credits are shown on screen at all times. Details: `docs/data-licences.md` and `NOTICE`.
* **Do not publish the terrain tiles yet:** whether the Copernicus licence allows redistributing them is not confirmed.
* The code itself is MIT-licensed.

## Run it
```bash
pip install -r pipeline/requirements.txt
python -m pipeline build --config configs/navi_mumbai.yaml   # makes out/navi_mumbai/
cd web && npm install && npm run dev                          # open http://localhost:5174
```
Tests: `python -m pytest tests/pipeline -q`, and in `web/`: `npm test && npm run build`.

## Not done yet
* Real building heights.
* A flood model checked against real events.
* Shadows.
* Testing on phones and laptops with built-in graphics.
* FloodSense results for this city (needs a real drainage network first).
* Going live (see `docs/RELEASE_CHECKLIST.md`).

## More docs
`docs/design.md` (why it is built this way), `docs/pipeline.md`, `docs/chunk-format.md`, `docs/data-licences.md`,
`docs/prior-art.md`, `docs/plan.md`, `docs/RELEASE_CHECKLIST.md`, `spike/REPORT.md`.
