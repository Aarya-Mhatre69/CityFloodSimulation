# Prior art

Research date: 2026-11-23. Items marked **[unverified]** come from background knowledge or search snippets, not a page fetched in full. Nothing here was copied from the sources; they were read for what they do.

## 1. Reference site: "Mumbai 3D"
- URL: https://mumbai-3d.easemyhood.workers.dev/ (hosted on Cloudflare Workers; creator links to a startup, justezit.com).
- **Does:** Interactive 3D model of Greater Mumbai. Drag/pinch/scroll, right-drag or Ctrl-drag rotate, WASD fly. Toggles for labels, wards and region boundaries. Level-of-detail tiers (Auto, Lite, Medium, High, Ultra). Time of day (Sunrise, Midday, Golden hour, Night). About 32 x 48 km of detailed 3D; the wider MMR (4,309 km2) is shown as terrain plus satellite imagery.
- **Data claimed real:** building footprints, terrain, coastline, roads, rail/metro, roof and ground colours from satellite imagery, tree and mangrove cover. **Generated:** window patterns, interiors, trees, waves, traffic, lights, hand-built landmarks.
- **Stated limits:** towers of roughly 100-150 m with no mapped height are drawn near 100 m; ground imagery is 10 m/pixel.
- **Tech/licence:** libraries not named on the page; no licence stated; only attribution seen is OSM for the MMR boundary; imagery source not named; the "Data" section was empty when fetched.
- **Gaps:** no source-by-source attribution or licence, no per-area quality metrics, no reproducible pipeline, no flood layer, Mumbai-only.

## 2. OSM Buildings (osmbuildings.org)
- Open-source JS library/viewer extruding OSM footprints on 2D maps **[unverified: licence, maintenance]**. Its blog says it is a separate project from Cesium's similarly named product: https://www.osmbuildings.org/blog/
- Gaps: extruded footprints, little terrain/sea/lighting/flood **[unverified]**.

## 3. Cesium OSM Buildings
- Global 3D Tiles tileset of OSM buildings on Cesium ion, updated quarterly; "© OpenStreetMap contributors" must be shown and not obscured; data is ODbL. https://cesium.com/platform/cesium-ion/content/cesium-osm-buildings/ , https://cesium.com/legal/third-party-terms/
- Tech: 3D Tiles, CesiumJS. Scale: global. Openness: served from ion under Cesium terms (account/token) **[unverified quotas]**.
- Gaps: depends on sparse OSM height tagging in India; hosted, not reproducible by you; no per-city QA.

## 4. Google Photorealistic 3D Tiles (Map Tiles API)
- Photogrammetry 3D Tiles via Map Tiles API; requires accepting service terms and Map Tiles policies; separate EEA terms. https://developers.google.com/maps/documentation/tile/3d-tiles-overview
- **Unverified:** Navi Mumbai coverage/quality; caching and redistribution limits (assume restrictive).
- Gaps: proprietary, billed, cannot be re-hosted or derived from.

## 5. Overture-based viewers
- Overture buildings merge OSM, Esri Community Maps, Microsoft and Google Open Buildings footprints; Overture has an Explore viewer and kepler.gl examples. https://docs.overturemaps.org/guides/buildings , https://docs.overturemaps.org/examples/kepler-gl , https://overturemaps.org/blog/2023/overture-buildings-theme-hits-2-3b-buildings-with-addition-of-google-open-buildings-data/
- Gaps: data explorers, not terrain/lighting/flood twins; heights sparse outside the US.

## 6. Kontur and others **[unverified; searched, nothing confirmed]**
- Kontur publishes derived open datasets (population grid, boundaries) and disaster-mapping tools; terms not verified; check kontur.io before citing.
- Others to evaluate: MapLibre fill-extrusion examples, F4map **[unverified]**.

## 7. Mumbai / Indian city twins
- MCGM 3D City Model initiative document lists disaster management and planning as uses; no flood-modelling detail, no sign it is open. https://portal.mcgm.gov.in/irj/go/km/docs/documents/Director%20IT/Upcoming%20Initiatives/3D%20City%20Model.pdf
- A Mumbai firm (Genesys) reportedly built a G South ward digital twin (search snippet only; **unverified**).
- Thiruvananthapuram: 2024 study, aerial LiDAR CityGML models overlaid on flood-risk maps in a web GUI (snippet only).
- IIT Tirupati river-system digital twin: https://meetingorganizer.copernicus.org/EGU25/EGU25-15018.html
- Gap: no open, reproducible, public Navi Mumbai twin found.

## 8. Flood-visualisation twins
- GeoTwin: open-source browser WebGL flood digital twin (Dominica) with FastFlood: https://essay.utwente.nl/fileshare/file/108659/GeoTwin-s3245780-Az%20Ali.pdf (GitHub Geo-Twin/GeoTwin, **unverified**).
- Enschede flood digital-twin framework (OSM buildings + DEM + FastFlood): https://essay.utwente.nl/101928/
- Open-source near-real-time flood web app with 3D city model: https://isprs-annals.copernicus.org/articles/X-4-2024/365/2024/
- Gaps: research prototypes tied to specific simulation backends; few for monsoon urban flooding in India.

## 9. Where we can differ honestly
1. **Open data end to end:** every layer from a named open source, exact attribution in the UI (see data-licences.md).
2. **Reproducible, city-agnostic pipeline:** bbox in, tileset out, pinned source releases, rerunnable scripts.
3. **Honest per-city metrics:** share of buildings with measured height vs level-derived vs defaulted, footprint-source mix, DEM type (DSM) caveats; estimated heights visibly marked in the UI rather than silently drawn.
4. **Flood scenario layer:** optional, labelled as a scenario (simple water-level on the DEM), not a forecast or hydrodynamic result; show assumptions and DEM vertical error (about 4 m absolute for GLO-30), so low-lying results are indicative only.
5. **Quality tiers and performance** as a first-class feature.
Non-goals: no claims of photorealism, no implied official or predictive flood status.
