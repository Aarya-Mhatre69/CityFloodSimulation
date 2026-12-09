# Data sources, licences and attribution

Research date: 2026-11-23 (Overture licence rows re-verified 2026-11-23). Engineering research, not legal advice. Re-verify licence text at the cited URLs before public release. **[unverified]** = not confirmed from a fetched page.

## Summary

| Source | Licence | UI attribution | Share-alike |
|---|---|---|---|
| Overture buildings | ODbL theme (sub-sources ODbL / CC BY 4.0) | "© OpenStreetMap contributors, Overture Maps Foundation" plus per-source credits | Yes (ODbL) |
| OSM (Overpass/Geofabrik) | ODbL 1.0 | "© OpenStreetMap contributors" | Yes |
| Copernicus DEM GLO-30 | Copernicus free licence | notice below | No SA; modification notice |
| SRTM (USGS) | Public domain | "SRTM data courtesy of the U.S. Geological Survey" (requested) | No |
| NASADEM | LP DAAC: no reuse restrictions, credit asked | cite NASA JPL 2020 / LP DAAC DOI | No |
| AWS Terrain Tiles | Mixed sources, per Joerd attribution doc | per source | No |
| Overture base / places | Base ODbL; Places mostly CDLA-Permissive-2.0 | as above | Base yes; Places no |

## 1. Overture Maps buildings
- **Licence:** Buildings theme ODbL. Sub-sources: OSM and Microsoft Global ML Building Footprints (ODbL), Esri Community Maps and Google Open Buildings (CC BY 4.0). Verified 2026-11-23 on https://docs.overturemaps.org/attribution/ (City of Vancouver/OGL not re-checked, **[unverified]**). The pipeline manifest of the current build records Google as ODbL-1.0, which disagrees with that page (tracked for the pipeline owner).
- **Attribution:** Overture's own tool uses "© OpenStreetMap contributors, Overture Maps Foundation". Source-specific credits may be needed for CC BY sources; check each source entry.
- **Obtain for a bbox:** `overturemaps` Python CLI (`overturemaps download --bbox=W,S,E,N -f geoparquet --type=building -o out.parquet`, **syntax unverified**) or DuckDB over the public S3 release (`s3://overturemaps-us-west-2/release/<release>/theme=buildings/type=building/*`, **unverified path**) with a bbox filter. Pin the release ID. https://docs.overturemaps.org/guides/buildings
- **Heights:** `height` and `num_floors` are optional. Published height work relied on US lidar and OSM tags: https://project.linuxfoundation.org/hubfs/Overture%20Maps/Building%20Heights%20Whitepaper_041423.pdf No India height-coverage figure was found. **Satellite heights (added 2026-12-09):** Google Open Buildings 2.5D Temporal Dataset (building_height band, annual 2016-2023, Sentinel-2 ML, 4 m effective resolution), licence CC BY 4.0 or ODbL 1.0 at the user's choice (Earth Engine catalog, https://developers.google.com/earth-engine/datasets/catalog/GOOGLE_Research_open-buildings-temporal_v1); public GCS bucket `open-buildings-temporal-data`; India is in the covered region. Authors state heights were trained on Global North ground truth only. We use CC BY 4.0 (credit shown on screen) and mark every such height as not measured.
- **India/Mumbai caveats:** Google Open Buildings added large footprint coverage in India (https://overturemaps.org/blog/2023/overture-buildings-theme-hits-2-3b-buildings-with-addition-of-google-open-buildings-data/). ML footprints are less precise and usually have no height. Compute the real height/levels non-null rate for Vashi-Nerul from the chosen release; do not assume.

## 2. OpenStreetMap (Overpass / Geofabrik)
- **Licence:** ODbL 1.0. Attribution "© OpenStreetMap contributors" linking to https://www.openstreetmap.org/copyright (OSMF Attribution Guidelines page was not read in full).
- **Overpass public instance policy** (https://wiki.openstreetmap.org/wiki/Overpass_API): under 10,000 queries/day and 1 GB/day; for regular use divide by 100; send an identifying User-Agent/Referer; no parallel scripts; wait 30 s after HTTP 429/406; cache; commercial or heavy use needs own/paid server; instance is at times overloaded. Slot-based limits per IP: https://dev.overpass-api.de/overpass-doc/en/preface/commons.html Use Overpass only for tiny spikes.
- **Geofabrik:** India Western Zone extract (~212 MB .osm.pbf, also .gpkg.zip); licence ODbL; usernames removed. https://download.geofabrik.de/asia/india.html Clip with `osmium extract -b W,S,E,N`.
- **Mumbai caveat:** OSM `height`/`building:levels` coverage here is unknown; the reference site shows tall towers lacking heights. Measure it.

## 3. Copernicus DEM GLO-30
- **Licence:** free licence; GLO-30 downloadable by the general public. https://dataspace.copernicus.eu/explore-data/data-collections/copernicus-contributing-missions/collections-description/COP-DEM The licence link in the AWS bucket readme may be outdated; use the Copernicus page.
- **Attribution (as published):** "© DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018 provided under COPERNICUS by the European Union and ESA; all rights reserved." For modified data, begin with "Produced using Copernicus WorldDEM-30". DOI for citation: https://doi.org/10.5270/ESA-c5d3d65
- **Properties:** 1 arcsec (~30 m), a **DSM** (includes buildings and trees), absolute vertical accuracy <4 m (90%).
- **Obtain:** AWS Open Data `s3://copernicus-dem-30m/` (COG tiles per 1-degree cell, anonymous). https://registry.opendata.aws/copernicus-dem/ Citation: "Copernicus Digital Elevation Model (DEM) was accessed on DATE from https://registry.opendata.aws/copernicus-dem".
- **Redistribution of derived terrain tiles:** the modification notice suggests this is allowed with the notice; **verified 2026-12-09** against the full licence (https://documentation.dataspace.copernicus.eu/APIs/SentinelHub/Data/DEM/resources/license/License-COPDEM-30.pdf): Art. 4 allows reproduction, distribution, public communication and adaptation; Art. 6 requires the modified-data notice, the sentence "The organisations in charge of the Copernicus programme by law or by delegation do not incur any liability for any use of the Copernicus WorldDEM-30" in a legal notice, no implied endorsement, and that later recipients are bound by the same duties. Not legal advice.
- **Mumbai caveat:** DSM bias over dense buildings and mangroves can make buildings sit on raised ground and be extruded twice; mitigate (smoothed/low-percentile ground under footprints) and report in metrics.

## 4. SRTM
- Public domain (USGS); suggested credit "SRTM data courtesy of the U.S. Geological Survey". https://github.com/tilezen/joerd/blob/master/docs/attribution.md
- Roughly 30 m globally since 2015 **[unverified]**; year-2000 radar surface model, with voids and noise in urban and water areas. Obtain via USGS EarthExplorer (login) or via Terrain Tiles.

## 5. NASADEM
- LP DAAC: no restrictions on reuse, sale or redistribution; credit requested (https://www.earthdata.nasa.gov/learn/use-data/data-use-policy). A 2023 forum thread says product-specific licence text is hard to find, so treat as partly **unverified**.
- Citation example: NASA JPL (2020), NASADEM Merged DEM Global 1 arc second V001, NASA EOSDIS LP DAAC, doi:10.5067/MEaSUREs/NASADEM/NASADEM_HGT.001.
- Reprocessed SRTM with fewer voids. Earthdata login required; OPeNDAP access is being retired.

## 6. AWS Terrain Tiles (Mapzen/Tilezen)
- Bucket `s3://elevation-tiles-prod/` (anonymous); formats and zoom levels per Joerd docs (https://github.com/tilezen/joerd/tree/master/docs), not confirmed here. https://registry.opendata.aws/terrain-tiles/
- Composite of many sources, each with its own credit; for India expect SRTM/GMTED/ETOPO1-class public-domain data (credit requested). "Mapzen" credit applies only for Mapzen's hosted service. Citation: "Terrain Tiles was accessed on DATE from https://registry.opendata.aws/terrain-tiles".
- Good for a quick spike; less accurate and older than GLO-30 for India.

## 7. Overture / OSM water and places
- Overture Base (land, water, infrastructure) is ODbL, built from OSM plus ESA WorldCover (CC BY 4.0, own copyright statement), ETOPO1 (ODC PDDL), GLOBathy (CC0, assumed). https://docs.overturemaps.org/attribution/
- Places: no theme-wide licence; mostly CDLA-Permissive-2.0, Foursquare Apache 2.0, AllThePlaces CC0. Prefer OSM place names for labels to keep one licence family. Divisions are ODbL.
- Sea: flat plane at 0 m plus coastline/water polygons from OSM or Overture; no extra dataset.

## 8. Basemap tiles
- Avoid third-party raster tiles in the spike. openstreetmap.org standard tiles are not meant for production app use (tile policy, **unverified here**); Esri/Google/Mapbox imagery is not open. Option: procedural ground colour plus OSM land-use polygons; Sentinel-2 imagery is a possible later option **[unverified licence/attribution]**.

## 9. ODbL implications for a publicly hosted derived tile set
- The OSMF Produced Work guideline treats raster images as usually Produced Works and database dumps as not; it does not classify 3D vector tiles or 3D renders. https://osmfoundation.org/wiki/Licence/Community_Guidelines/Produced_Work_-_Guideline
- A hosted 3D building tileset carrying geometry and attributes lets users extract data, so assume it is a **Derivative Database**: publish it under ODbL, with attribution, and publish the build scripts. Publishing only rendered images is more likely a Produced Work, but ODbL 4.6 then still requires the underlying database to be available. **[legal interpretation; confirm with OSMF or counsel]**
- Keep OSM/Overture-derived building layers in separate files from DEM terrain and the flood layer so share-alike does not spread; DEM terrain is not ODbL-derived.
- Overture's mixed sub-licences (CC BY inside an ODbL theme): ODbL governs the combined theme; keep per-source credits.

## 10. Recommendation for the spike
- **Buildings:** Overture buildings (pinned release, bbox GeoParquet) for footprint completeness in India, with OSM (Geofabrik Western Zone) height/levels and landmark tags joined in. Height = `height`, else `num_floors` x ~3 m, else a flagged default; report share per class and footprint-source mix.
- **DEM:** Copernicus GLO-30 from AWS COGs; document DSM bias. Terrain Tiles only as a fallback or cross-check.
- **UI attribution:** "Buildings © OpenStreetMap contributors, Overture Maps Foundation (ODbL) and source credits. Terrain: Produced using Copernicus WorldDEM-30 © DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018 provided under COPERNICUS by the European Union and ESA; all rights reserved."
- **Our output licence:** ODbL for building tiles; Copernicus notice on DEM-derived terrain.
- **Avoid:** public Overpass for the main build, Google 3D Tiles, third-party basemaps.
