import maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";

interface Chunk{cx:number;cy:number;file:string;n:number}
interface Manifest{bbox:number[];origin:[number,number];m_per_deg:[number,number];chunk_m:number;chunks:Chunk[]}
const hud=document.getElementById("hud")!;
const q=new URLSearchParams(location.search);
const tStart=performance.now();

function decode(buf:ArrayBuffer,ch:Chunk,man:Manifest,feats:any[]){
  const dv=new DataView(buf); const nB=dv.getUint32(4,true), nV=dv.getUint32(8,true);
  let o=12; const counts=new Uint16Array(buf.slice(o,o+nB*2)); o+=nB*2;
  const hts=new Uint8Array(buf,o,nB); o+=nB; if(o%2) o++;
  const co=new Int16Array(buf.slice(o,o+nV*4));
  const [w,s]=man.origin,[mx,my]=man.m_per_deg; const ox=ch.cx*man.chunk_m, oy=ch.cy*man.chunk_m;
  let k=0;
  for(let b=0;b<nB;b++){
    const ring:number[][]=[]; let x=0,y=0;
    for(let i=0;i<counts[b];i++){
      if(i===0){x=co[k*2];y=co[k*2+1]} else {x+=co[k*2];y+=co[k*2+1]}
      k++; ring.push([w+(ox+x/10)/mx, s+(oy+y/10)/my]);
    }
    ring.push(ring[0]);
    feats.push({type:"Feature",properties:{h:hts[b]/2},geometry:{type:"Polygon",coordinates:[ring]}});
  }
}

const [w,s,e,n]=[72.985,19.02,73.035,19.085];
const map=new maplibregl.Map({
  container:"map",
  center:[(w+e)/2,(s+n)/2],zoom:13.6,pitch:60,bearing:0,maxPitch:85,
  canvasContextAttributes:{antialias:true},
  style:{version:8,sources:{
    dem:{type:"raster-dem",tiles:[location.origin+"/terrain/{z}/{x}/{y}.png"],encoding:"terrarium",tileSize:256,minzoom:9,maxzoom:14,bounds:[w,s,e,n]},
    dem2:{type:"raster-dem",tiles:[location.origin+"/terrain/{z}/{x}/{y}.png"],encoding:"terrarium",tileSize:256,minzoom:9,maxzoom:14,bounds:[w,s,e,n]},
  },layers:[
    {id:"bg",type:"background",paint:{"background-color":"#cfd8dc"}},
    {id:"hill",type:"hillshade",source:"dem2",paint:{"hillshade-exaggeration":0.6}},
  ],terrain:{source:"dem",exaggeration:1}}
} as any);

const win=window as any; win.__result={buildings:0,loadMs:0};
map.on("load",async()=>{
  const man:Manifest=await (await fetch("/data/manifest.json")).json();
  const tFetch=performance.now();
  const feats:any[]=[]; let bytes=0;
  await Promise.all(man.chunks.map(async ch=>{
    const b=await (await fetch("/data/buildings/"+ch.file)).arrayBuffer(); bytes+=b.byteLength; return {ch,b};
  }).map(async p=>{const {ch,b}=await p; decode(b,ch,man,feats)}));
  const dup=Number(q.get("dup")||1);
  if(dup>1){const base=feats.slice(); for(let d=1;d<dup;d++){const dx=(d%4)*0.0035, dy=Math.floor(d/4)*0.0035;
    for(const f of base){feats.push({type:"Feature",properties:f.properties,geometry:{type:"Polygon",coordinates:[f.geometry.coordinates[0].map((p:number[])=>[p[0]+dx,p[1]+dy])]}})}}}
  const tDecode=performance.now();
  map.addSource("b",{type:"geojson",data:{type:"FeatureCollection",features:feats},maxzoom:15,buffer:16,tolerance:0.2 as any});
  map.addLayer({id:"ext",type:"fill-extrusion",source:"b",paint:{
    "fill-extrusion-height":["get","h"],"fill-extrusion-base":0,
    "fill-extrusion-color":["interpolate",["linear"],["get","h"],0,"#b8c4cc",20,"#8ea3b0",60,"#5d7a8c"],
    "fill-extrusion-opacity":1}});
  map.once("idle",()=>{
    win.__result={buildings:feats.length,chunkBytes:bytes,fetchDecodeMs:tDecode-tFetch,
      loadToIdleMs:performance.now()-tStart,ready:true};
    hud.textContent=`${feats.length} buildings, ${(bytes/1024).toFixed(0)} KB chunks, idle ${(performance.now()-tStart).toFixed(0)} ms`;
  });
});

// scripted 20 s orbit + frame-time capture
win.runBench=(seconds=20)=>new Promise(res=>{
  const c=map.getCenter(); const z=map.getZoom();
  const times:number[]=[]; let last=performance.now(); const t0=last;
  const frame=(t:number)=>{
    times.push(t-last); last=t;
    const el=(t-t0)/1000;
    map.jumpTo({center:c,bearing:(el/seconds)*360,pitch:60,zoom:z});
    if(el<seconds) requestAnimationFrame(frame); else {
      const d=times.slice(2).sort((a,b)=>a-b); const p=(f:number)=>d[Math.min(d.length-1,Math.floor(f*d.length))];
      res({frames:d.length,avgFps:d.length/seconds,p50:p(.5),p95:p(.95),p99:p(.99),max:d[d.length-1],
        visibility:document.visibilityState,dpr:devicePixelRatio,w:innerWidth,h:innerHeight});
    }
  };
  requestAnimationFrame(frame);
});
