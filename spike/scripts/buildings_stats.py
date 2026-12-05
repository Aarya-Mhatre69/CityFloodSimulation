"""Compare Overture vs OSM buildings; height coverage. Usage: buildings_stats.py config.json"""
import sys, json, re, datetime, platform
import numpy as np, geopandas as gpd, pandas as pd
from shapely.geometry import Polygon
cfg=json.load(open(sys.argv[1])); raw="spike/data/raw/"
def num(v):
    if v is None or (isinstance(v,float) and np.isnan(v)): return np.nan
    m=re.match(r"\s*([\d.]+)",str(v)); return float(m.group(1)) if m else np.nan
ov=gpd.read_parquet(raw+"overture/buildings.parquet").set_crs(4326,allow_override=True)
d=json.load(open(raw+"osm/buildings.json",encoding="utf-8"))
rows=[]
for el in d["elements"]:
    g=el.get("geometry",[])
    if el["type"]!="way" or len(g)<4: continue
    p=Polygon([(c["lon"],c["lat"]) for c in g])
    if not p.is_valid: p=p.buffer(0)
    t=el.get("tags",{})
    rows.append(dict(id=el["id"],height=num(t.get("height")),levels=num(t.get("building:levels")),btype=t.get("building"),geometry=p))
osm=gpd.GeoDataFrame(rows,crs=4326)
U=32643
ovp=ov.to_crs(U); osp=osm.to_crs(U)
ovp["area"]=ovp.area; osp["area"]=osp.area
def astats(a): 
    q=np.percentile(a,[5,25,50,75,95,99])
    return dict(mean=float(a.mean()),min=float(a.min()),max=float(a.max()),p5=q[0],p25=q[1],p50=q[2],p75=q[3],p95=q[4],p99=q[5],total_m2=float(a.sum()))
astats_=lambda a:{k:float(v) for k,v in astats(a).items()}
# overture source mix
src=pd.Series([s[0]["dataset"] if len(s) else None for s in ov.sources]).value_counts().to_dict()
ov["h"]=ov.height; ov["lv"]=ov.num_floors
# overlap: OSM buildings intersecting an Overture building (centroid-in-polygon)
cent=gpd.GeoDataFrame(geometry=osp.geometry.centroid,crs=U)
j=gpd.sjoin(cent,ovp[["geometry"]],predicate="within",how="left")
osm_matched=float(j.index_right.notna().groupby(j.index).any().mean())
cent2=gpd.GeoDataFrame(geometry=ovp.geometry.centroid,crs=U)
j2=gpd.sjoin(cent2,osp[["geometry"]],predicate="within",how="left")
ov_matched=float(j2.index_right.notna().groupby(j2.index).any().mean())
def tiers(df,h,lv,area):
    n=len(df); eh=df[h].notna(); el=df[lv].notna()&~eh
    # calibrate area heuristic on tagged subset (OSM+OV union is tiny); report median height by area bucket
    return dict(n=n,explicit_height=int(eh.sum()),levels_only=int(el.sum()),
      share_explicit_height=float(eh.mean()),share_levels_only=float(el.mean()),
      share_any_tag=float((eh|el).mean()),share_untagged=float(1-(eh|el).mean()))
res=dict(date=datetime.datetime.now().astimezone().isoformat(),hardware=dict(cpu="13th Gen Intel i5-13420H",ram_gb=15.6,python=platform.python_version()),
 bbox=cfg["bbox"],crs_for_area="EPSG:32643",
 overture=dict(release="2026-11-18.0",count=len(ov),source_dataset_counts={k:int(v) for k,v in src.items()},area_m2=astats_(ovp.area.values),
   height=tiers(ov,"h","lv",None)),
 osm=dict(query="way[building] only (multipolygon relations excluded), Overpass one query",count=len(osm),area_m2=astats_(osp.area.values),
   height=tiers(osm,"height","levels",None),
   top_building_tags=osm.btype.value_counts().head(8).to_dict()),
 overlap=dict(share_osm_centroids_inside_overture_footprint=osm_matched,share_overture_centroids_inside_osm_footprint=ov_matched))
# height estimation: tagged samples
tag=osm[osm.height.notna()|osm.levels.notna()].copy(); tag["h"]=tag.height.fillna(tag.levels*3.0); tag["area_m2"]=osp.loc[tag.index,"area"]
tagov=ov[ov.h.notna()|ov.lv.notna()].copy(); tagov["hh"]=tagov.h.fillna(tagov.lv*3.0)
res["height_estimation"]=dict(
 rule="explicit height > levels*3.0m > area heuristic > default 9m",
 levels_to_height_m_per_level=3.0,
 osm_tagged_height_m=dict(n=len(tag),p50=float(tag.h.median()) if len(tag) else None,mean=float(tag.h.mean()) if len(tag) else None,max=float(tag.h.max()) if len(tag) else None),
 overture_tagged_height_m=dict(n=len(tagov),p50=float(tagov.hh.median()) if len(tagov) else None,mean=float(tagov.hh.mean()) if len(tagov) else None,max=float(tagov.hh.max()) if len(tagov) else None))
# area heuristic calibration (on OSM tagged): correlation + bucket medians
if len(tag)>=30:
    bins=[0,50,100,200,400,1000,1e9]; tag["b"]=pd.cut(tag["area_m2"],bins)
    res["height_estimation"]["osm_tagged_median_height_by_area_bucket_m2"]={str(k):(float(v) if v==v else None) for k,v in tag.groupby("b",observed=False).h.median().items()}
    res["height_estimation"]["osm_tagged_spearman_area_vs_height"]=float(tag[["area_m2","h"]].corr(method="spearman").iloc[0,1])
# resulting estimated share for the preferred layer (overture geometry, merging osm tags by centroid)
# merge: attach OSM tags to Overture footprints by overlap of OSM centroid
jj=gpd.sjoin(gpd.GeoDataFrame(osm[["height","levels"]],geometry=cent.geometry,crs=U),ovp[["geometry"]],predicate="within",how="inner")
jj=jj.groupby("index_right").agg(height=("height","max"),levels=("levels","max"))
ovp["mh"]=ov.h.values; ovp["ml"]=ov.lv.values
ovp.loc[jj.index,"mh"]=ovp.loc[jj.index,"mh"].fillna(jj.height); ovp.loc[jj.index,"ml"]=ovp.loc[jj.index,"ml"].fillna(jj.levels)
t=tiers(ovp,"mh","ml",None); res["merged_overture_plus_osm_tags"]=t
res["share_of_heights_estimated_by_policy"]=dict(
 overture_only=1-res["overture"]["height"]["share_explicit_height"]-res["overture"]["height"]["share_levels_only"]+res["overture"]["height"]["share_levels_only"],
 note="'estimated' = no explicit height tag; levels*3m counts as derived. share_untagged requires pure heuristic/default")
res["share_of_heights_estimated_by_policy"]["merged_no_explicit_height"]=1-t["share_explicit_height"]
res["share_of_heights_estimated_by_policy"]["merged_pure_heuristic_or_default"]=t["share_untagged"]
json.dump(res,open("spike/results/buildings.json","w"),indent=2,default=float)
print(json.dumps(res,indent=1,default=float))
