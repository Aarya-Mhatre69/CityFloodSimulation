<div align="center">

# 🌊 CityFloodSimulation

### A 3D twin of Navi Mumbai that runs in your browser, and floods when the monsoon hits.

Real buildings. Real terrain. Real rain physics on your GPU. Built only from free, open data.

[![CI](https://github.com/Aarya-Mhatre69/CityFloodSimulation/actions/workflows/ci.yml/badge.svg)](https://github.com/Aarya-Mhatre69/CityFloodSimulation/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/code-MIT-green.svg)](LICENSE)
[![Data: ODbL + CC BY 4.0](https://img.shields.io/badge/data-ODbL%20%2B%20CC%20BY%204.0-blue.svg)](NOTICE)
[![Three.js](https://img.shields.io/badge/Three.js-WebGL2-black.svg)](https://threejs.org)
[![PRs welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](CONTRIBUTING.md)
[![Good first issues](https://img.shields.io/github/issues/Aarya-Mhatre69/CityFloodSimulation/good%20first%20issue?label=good%20first%20issues&color=7057ff)](https://github.com/Aarya-Mhatre69/CityFloodSimulation/labels/good%20first%20issue)

**[▶ Live demo](https://cityfloodsimulation.vercel.app)** · [Contribute](CONTRIBUTING.md) · [Good first issues](https://github.com/Aarya-Mhatre69/CityFloodSimulation/labels/good%20first%20issue) · [How it works](docs/design.md)

<img src="docs/media/demo.gif" alt="20-second tour: golden-hour orbit, night, street level, then the rain and flood scenario" width="860">

<sub>20-second tour: golden hour → night → street level → rain and flood. [Full quality MP4](docs/media/demo.mp4)</sub>

</div>

> ⚠️ **The flood is a visual scenario, not a forecast.** It is uncalibrated and the app says so on screen the whole time. See [what it does and does not do](#-the-flood-scenario).

## ✨ What you get

| | |
|---|---|
| 🏙️ **22,716 buildings** | Vashi to Nerul, about 5 × 7 km, streamed in 1 km tiles and meshed in background threads |
| 🛰️ **Satellite heights** | 86.6% of buildings get a height from Google's Open Buildings 2.5D Temporal data, checked against tagged buildings |
| 🌳 **A living map** | Ground colours, roads and ~150,000 trees baked from Overture land, land-cover, land-use and road layers |
| 🎥 **Cinematic camera** | Orbit, fly, fly-to landmarks and a one-click slow cinematic drift |
| 🌅 **Time of day** | Dawn to night with sun shadows, glowing windows, sky and sea |
| 🌧️ **Rain and flood** | A GPU shallow-water solver floods the real terrain; rain streaks cover the whole screen and the rain sound is on by default |
| ⚡ **Small and fast** | Main script about 146 KB compressed; four quality tiers from integrated graphics to ultra |
| 🔓 **Fully open** | Open data in, MIT code out, every number in the README traced to a file in `results/` |

## 📸 Gallery

<table>
<tr>
<td width="50%"><img src="docs/media/shot-dusk.jpg" alt="Golden hour over Vashi towers"><br><sub><b>Golden hour</b> over the Vashi towers, with sun shadows and haze</sub></td>
<td width="50%"><img src="docs/media/shot-night.jpg" alt="Night view with lit windows"><br><sub><b>Night</b>: glowing windows, moonlit ground and sky</sub></td>
</tr>
<tr>
<td width="50%"><img src="docs/media/shot-street.jpg" alt="Street-level view with trees and roads"><br><sub><b>Street level</b>: roads, parks, ~150,000 trees and the Parsik hills</sub></td>
<td width="50%"><img src="docs/media/shot-flood.jpg" alt="Flood scenario with ponding water"><br><sub><b>Flood scenario</b>: water pooling on the real terrain (uncalibrated demo)</sub></td>
</tr>
</table>

<div align="center">
<img src="docs/media/shot-rain.jpg" alt="Rain falling across the whole view with the scenario banner" width="640"><br>
<sub>Rain streaks cover the whole screen, with sound on by default</sub>
</div>

## 🚀 Run it in two minutes

The tiles for Navi Mumbai are included, so you do not need to run the data pipeline.

```bash
git clone https://github.com/Aarya-Mhatre69/CityFloodSimulation.git
cd CityFloodSimulation/web
npm install
npm run dev          # open http://localhost:5174
```

Handy URL options: `?q=lite|balanced|high|ultra` (quality), `?flood=1` (start the flood demo), `?shadows=0`.

Rebuild the tiles yourself (needs Python 3.11+):

```bash
pip install -r pipeline/requirements.txt
python -m pipeline build --config configs/navi_mumbai.yaml
```

Tests: `python -m pytest tests/pipeline -q` and, in `web/`, `npm test && npm run build`.

## 🧭 How it works

```
Free open data  (Overture Maps · OpenStreetMap · Copernicus GLO-30 · Google Open Buildings 2.5D)
      │
      ▼
pipeline/   Python    heights, ground correction, ground map and trees, 1 km compressed tiles
      │
      ▼
out/navi_mumbai/      manifest.json + building tiles + terrain tiles + ground.png + trees.bin
      │
      ▼
web/        TypeScript + Three.js    streams tiles near the camera, sky/sea/lighting, flood solver
```

Adding a city is mostly config: copy `configs/navi_mumbai.yaml`, change the area and name, add a file under `web/src/cities/`. That is a great [first contribution](https://github.com/Aarya-Mhatre69/CityFloodSimulation/labels/help%20wanted).

## 🌊 The flood scenario

Press **Flood demo**. Rain falls and water flows over the real terrain, around buildings and into the sea, using a standard 2D shallow-water method (de Almeida et al. 2012) on a 15.6 m grid.

**It does:** uniform or "cloudburst" rain, one assumed drain rate, tide from -2 to +2.5 m, buildings that slow and displace water, and readouts for flooded area, depth and mass conservation.

**It does not:** model real drains, pumps, culverts or nullahs, match any real flood, or single out real hotspots. A spot-check against press reports showed the scenario is too uniform to rank places ([details](docs/technical-notes.md#the-flood-scenario)). Real drain data from the municipal corporation is the missing piece, and it is the most valuable thing a contributor could help find.

## 🤝 Contribute

This project is built to be easy to join. Pick any [good first issue](https://github.com/Aarya-Mhatre69/CityFloodSimulation/labels/good%20first%20issue), or look at [help wanted](https://github.com/Aarya-Mhatre69/CityFloodSimulation/labels/help%20wanted) for bigger ideas: real-phone testing, Hindi and Marathi labels, roof shapes, drain networks, new cities.

1. Read [CONTRIBUTING.md](CONTRIBUTING.md) (five minutes).
2. Comment on an issue so nobody duplicates your work.
3. Open a pull request. CI runs the Python and web tests for you.

Everyone is welcome. Please follow the [Code of Conduct](CODE_OF_CONDUCT.md).

## 🗺️ Roadmap

- [x] Real buildings, terrain, satellite heights, trees and roads
- [x] GPU flood scenario with rain, tide and honest labelling
- [x] Cinematic camera and time of day
- [ ] Test on real phones and integrated GPUs
- [ ] Roof shapes, road markings, richer water edges
- [ ] Hindi and Marathi interface
- [ ] A flood model checked against real events (needs open drain and gauge data)
- [ ] More cities

## 📄 Data, licences and credits

Code is [MIT](LICENSE). Data keeps its own licences, shown on screen at all times and listed in [NOTICE](NOTICE) and [docs/data-licences.md](docs/data-licences.md):

* Buildings: © Overture Maps Foundation and OpenStreetMap contributors (ODbL)
* Heights: Google Open Buildings 2.5D Temporal (CC BY 4.0)
* Terrain: Produced using Copernicus WorldDEM-30 © DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018 provided under COPERNICUS by the European Union and ESA; all rights reserved. The Copernicus DEM licence notices must stay with any copy of the terrain tiles.

Full technical notes, measurements and caveats: [docs/technical-notes.md](docs/technical-notes.md).

<div align="center">

If this is useful or fun, a ⭐ helps other people find it.

</div>
