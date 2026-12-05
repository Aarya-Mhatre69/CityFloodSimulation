import json,os,datetime,gzip,glob
rows=[json.loads(l) for l in open("results/_render_lines.jsonl") if l.startswith("{")]
js=glob.glob("web/dist/assets/*.js")[0]
out=dict(date=datetime.datetime.now().astimezone().isoformat(),
 hardware=dict(cpu="13th Gen Intel i5-13420H",gpu=rows[0]["info"]["gpu"],ram_gb=15.6,os="Windows 11"),
 browser=rows[0]["info"]["ua"],method="puppeteer-core, headless Chrome (new headless, ANGLE/D3D11 real GPU), vite preview prod build, 1920x1080 dpr1; rAF frame deltas during 20 s scripted 360-deg orbit at pitch 60, zoom 13.6, centre of bbox; first 2 frames dropped",
 caveats=["Headless Chrome has no vsync: FPS is uncapped throughput, not display-limited 60 Hz; no GPU-timer queries, so frame time is the rAF interval",
  "Built-in Browser pane measurement was invalid: pane was hidden, rAF throttled to ~1 fps (1006 ms frames) so discarded",
  "Scale rows with dup>1 re-add the same footprints shifted by 350 m steps so all stay in view (overdraw/z-fighting; not real city density); terrain unchanged",
  "Heights are 99.6% placeholder-estimated, not real data; MapLibre fill-extrusion via geojson-vt (main-thread tiling)"],
 bundle=dict(js_bytes=os.path.getsize(js),js_gzip_bytes=len(gzip.compress(open(js,'rb').read(),9)),
  data_bytes=sum(os.path.getsize(f) for f in glob.glob("web/dist/data/**/*",recursive=True) if os.path.isfile(f)),
  terrain_png_bytes=sum(os.path.getsize(f) for f in glob.glob("web/dist/terrain/**/*.png",recursive=True))),
 runs=[dict(label=r["label"],buildings=r["res"]["buildings"],viewport=r["viewport"],wall_load_ms=r["wallLoadMs"],fetch_decode_ms=r["res"]["fetchDecodeMs"],load_to_idle_ms=r["res"]["loadToIdleMs"],
   frames=r["bench"]["frames"],avg_fps=r["bench"]["avgFps"],frame_ms_p50=r["bench"]["p50"],frame_ms_p95=r["bench"]["p95"],frame_ms_p99=r["bench"]["p99"],frame_ms_max=r["bench"]["max"]) for r in rows])
json.dump(out,open("results/render.json","w"),indent=2); print(json.dumps(out["runs"],indent=0)); print(out["bundle"])
