import * as T from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { architecture } from './architecture.js';
import { createCanvasRenderer } from './canvas-renderer.js';

const palette={
  ink:0x0e1c30, board:0x12243a, grid:0x1b3048, zone:0x1c334e, edge:0x53708f,
  control:0xaa9efa, telemetry:0x5de4ba, api:0x74d3ff, proxy:0xf5ca7d, pod:0xe5b776,
  wait:0xb1a3f2, ready:0x68ebba, warn:0xffaa83, quiet:0x657c95, red:0xff727d, retired:0x8795a9,
};
const block=new T.BoxGeometry(1,1,1);
const hexagon=new T.CylinderGeometry(1,1,1,6);
const cylinder=new T.CylinderGeometry(1,1,1,24);
const materials=new Map();
const V=(x=0,y=0,z=0)=>new T.Vector3(x,y,z);
const localNumber=new Intl.NumberFormat('id-ID',{maximumFractionDigits:1});
const shortPod=name=>name?.split('-').at(-1)??'';
const isReady=pod=>pod?.phase==='Running' && pod.ready===pod.total;

function material(color, light=false){
  const key=`${color}:${light}`;
  if(!materials.has(key)){
    materials.set(key,light?new T.MeshBasicMaterial({color}):
      new T.MeshStandardMaterial({color,roughness:.86}));
  }
  return materials.get(key);
}
function mesh(parent, geometry, size, location, color, light=false){
  const model=new T.Mesh(geometry,material(color,light));
  model.scale.set(...size);
  model.position.set(...location);
  parent.add(model);
  return model;
}
function box(parent,size,location,color,light=false){
  return mesh(parent,block,size,location,color,light);
}
function group(parent,x=0,y=0,z=0){
  const object=new T.Group();
  object.position.set(x,y,z);
  parent.add(object);
  return object;
}
function createMarkup(tag, className, value=''){
  const element=document.createElement(tag);
  element.className=className;
  element.textContent=value;
  return element;
}

function base(parent){
  box(parent,[19.5,.29,13.2],[0,-.17,0],palette.ink);
  box(parent,[19.48,.035,13.18],[0,-.014,0],palette.board);
  for(let x=-9;x<=9;x++)box(parent,[.019,.01,13.08],[x,.01,0],palette.grid);
  for(let z=-6;z<=6;z++)box(parent,[19.36,.01,.019],[0,.01,z],palette.grid);
}

function drawZone(parent,node){
  const plate=group(parent,node.x,.045,node.z);
  box(plate,[node.w,.20,node.d],[0,.10,0],palette.zone);
  box(plate,[node.w-.06,.025,node.d-.06],[0,.216,0],0x253d58);
  const border=[];
  for(const side of [-1,1]){
    border.push(box(plate,[node.w,.05,.055],[0,.245,side*node.d/2],palette.edge));
    border.push(box(plate,[.055,.05,node.d],[side*node.w/2,.245,0],palette.edge));
  }
  return {plate,border};
}

function drawPart(parent,x,z,kind){
  const point=group(parent,x,.27,z);
  let cap;
  let shell;
  if(kind==='service'){
    mesh(point,hexagon,[.90,.25,.65],[0,.125,0],0x155574);
    cap=mesh(point,hexagon,[.87,.055,.62],[0,.275,0],palette.api,true);
    mesh(point,hexagon,[.42,.035,.28],[0,.315,0],palette.ink);
  }else if(kind==='disk'){
    for(let i=0;i<3;i++)mesh(point,cylinder,[.69,.13,.48],[0,i*.15+.064,0],i%2?0x366878:0x224756);
    cap=mesh(point,cylinder,[.67,.030,.46],[0,.46,0],palette.telemetry,true);
  }else if(kind==='display'){
    box(point,[2.44,.11,1.08],[0,.055,.15],0x18354d);
    box(point,[2.15,.17,.6],[0,.19,0],0x21536c);
    box(point,[2.36,.90,.13],[0,.90,-.04],palette.ink);
    box(point,[2.20,.74,.025],[0,.90,.036],0x15334b);
    for(const offset of [-.53,.53]){
      box(point,[.87,.31,.018],[offset,.82,.060],0x265273);
      box(point,[.66,.055,.018],[offset,.84,.074],palette.api,true);
    }
    cap=box(point,[2.27,.050,.058],[0,1.36,.00],palette.api,true);
  }else if(kind==='gateway'){
    // Raised boundary of a single Pod containing both PC4 containers.
    for(const side of [-1,1]){
      box(point,[5.52,.085,.08],[0,.13,.97+side*1.39],0xcb9e64);
      box(point,[.08,.085,2.78],[side*2.76,.13,.97],0xcb9e64);
    }
    cap=box(point,[2.28,.14,.64],[0,.175,-.51],0xe5b776);
  }else if(kind==='waiting'){
    cap=box(point,[4.5,.11,.52],[0,.055,-.72],palette.wait);
  }else{
    const shape=kind==='pod' || kind==='ingest'?'workload':kind;
    const size=shape==='workload'?[1.68,.51,1.02]:shape==='sensor'?[1.62,.33,.90]:[1.86,.35,.88];
    const [w,h,d]=size;
    const color=shape==='workload' ? 0x865c37 : shape==='sensor' ? 0x235748 : 0x3f4c8a;
    const accent=shape==='workload' ? palette.pod : shape==='sensor' ? palette.telemetry : palette.control;
    box(point,[w+.12,.09,d+.08],[0,.045,0],palette.ink);
    shell=box(point,size,[0,h/2+.09,0],color);
    cap=box(point,[w-.13,.06,d-.13],[0,h+.11,0],accent,true);
    box(point,[w*.43,.065,.036],[-w*.12,.22,d/2+.026],palette.ink);
    for(let i=0;i<2;i++)box(point,[.08,.07,.044],[w*.21+i*.13,.22,d/2+.026],accent,true);
  }
  return {point,cap,shell};
}

function route(parent,kind,points){
  const object=group(parent);
  const color=palette[kind];
  const width=.059;
  for(let i=1;i<points.length;i++){
    const [x,z]=points[i-1];
    const [nextX,nextZ]=points[i];
    if(x!==nextX)box(object,[Math.abs(nextX-x)+width,.024,width],
      [(x+nextX)/2,.335,z],color,true);
    if(z!==nextZ)box(object,[width,.024,Math.abs(nextZ-z)+width],
      [nextX,.335,(z+nextZ)/2],color,true);
  }
  return {object,color};
}

function paintRoute(path,active,cut=false){
  const surface=material(cut?palette.red:active?path.color:palette.quiet,true);
  for(const segment of path.object.children)segment.material=surface;
}

function phase(pod, nodeReady){
  if(pod?.phase==='Terminating')return ['stopping','Terminating'];
  if(nodeReady===false)return ['warn','Node NotReady'];
  if(isReady(pod))return ['ready','Ready'];
  return ['wait',pod?.phase || 'Menunggu'];
}
const relatedParts={
  m1:{
    dashboard:['service','dashboard','ingest-service','ingest'],
    sensor:['cold-01','cold-02','ingest','cold-disk'],
    control:['deployment','scheduler','k3s-api','agent','waiting'],
  },
  m2:{
    data:['node-01','node-02','gateway','mosquitto','collector','edge-api','dashboard'],
    control:['cloud-api','cloudcore','edgecore','gateway'],
    history:['collector','edge-disk','gateway'],
  },
};

export function createScene(container,labels,onSelect){
  const stage=container.parentElement;
  const componentKeys=document.querySelector('#architecture-keys');
  const countPanel=document.querySelector('#pod-counts');
  const changePanel=document.querySelector('#pod-change');
  const proxyLegend=document.querySelector('#proxy-legend');
  const scene=new T.Scene();
  scene.add(new T.HemisphereLight(0xc8e4ff,0x39465c,2.10));
  for(const [position,color,power] of [[[3,8,5],0xd6e5ff,2.25],[[-8,4,-6],0x6ca1df,1.35]]){
    const lamp=new T.DirectionalLight(color,power);
    lamp.position.set(...position);
    scene.add(lamp);
  }

  let renderer;
  let renderMode='webgl';
  try {
    renderer=new T.WebGLRenderer({antialias:true,alpha:true,powerPreference:'low-power'});
    renderer.setPixelRatio(Math.min(devicePixelRatio,1.5));
    renderer.setClearColor(0,0);
    renderer.toneMapping=T.ACESFilmicToneMapping;
    renderer.toneMappingExposure=1.18;
  }catch{
    renderer=createCanvasRenderer();
    renderMode='canvas';
  }
  const camera=new T.OrthographicCamera(-11,11,7,-7,.1,100);
  const controls=renderer?new OrbitControls(camera,renderer.domElement):null;
  if(controls){
    controls.enablePan=false;
    controls.enableDamping=false;
    controls.minPolarAngle=.38;
    controls.maxPolarAngle=1.10;
    controls.minZoom=.68;
    controls.maxZoom=2.2;
  }

  const ray=new T.Raycaster();
  const start=V();
  const projection=V();
  let module='m1',width=1,height=1, selected='';
  let world=null, eventLayer=null, dashboard=null, selectionMark=null;
  let view=null, shownEvent=null;
  let items=new Map(), wires=new Map(), pods=new Map(), retiredPins=[], servicePaths=[];
  let retiredKey='',countKey='',changeKey='',serviceKey='',framePending=false;

  function anchor(label,pos){
    projection.copy(pos).project(camera);
    const inside=projection.z<1 && Math.abs(projection.x)<1.18 && Math.abs(projection.y)<1.12;
    label.hidden=!inside || label.dataset.active==='no';
    if(inside){
      label.style.left=`${(projection.x*.5+.5)*width}px`;
      label.style.top=`${(1-(projection.y*.5+.5))*height}px`;
    }
  }
  function reset(){
    if(!controls)return;
    camera.position.set(2.5,18.5,17.6);
    camera.zoom=1;
    controls.target.set(0,.40,.05);
    camera.updateProjectionMatrix();
    controls.update();
    invalidate();
  }
  function mount(){
    if(!renderer){
      container.dataset.renderer='none';
      return;
    }
    container.dataset.renderer=renderMode;
    renderer.domElement.setAttribute('aria-label','Diagram arsitektur klaster tiga dimensi');
    container.replaceChildren(renderer.domElement);
  }
  function resize(){
    width=Math.max(1,stage.clientWidth);
    height=Math.max(1,stage.clientHeight);
    const ratio=width/height;
    const halfHeight=Math.max(6.30,11.08/ratio);
    camera.left=-halfHeight*ratio;
    camera.right=halfHeight*ratio;
    camera.top=halfHeight;
    camera.bottom=-halfHeight;
    camera.updateProjectionMatrix();
    renderer?.setSize(width,height,false);
    invalidate();
  }
  mount();
  new ResizeObserver(resize).observe(stage);
  controls?.addEventListener('change',invalidate);
  resize();
  reset();
  function zoom(factor){
    if(!controls)return;
    camera.zoom=T.MathUtils.clamp(camera.zoom*factor,controls.minZoom,controls.maxZoom);
    camera.updateProjectionMatrix();
    invalidate();
  }
  document.querySelector('#zoom-in').onclick=()=>zoom(1.16);
  document.querySelector('#zoom-out').onclick=()=>zoom(1/1.16);
  document.querySelector('#reset-view').onclick=reset;
  if(!renderer){
    document.querySelector('#scene-hint').hidden=true;
    document.querySelector('#camera-controls').hidden=true;
  }

  function labelFor(spec){
    const button=createMarkup('button','arch-label');
    button.type='button';
    button.dataset.kind=spec.kind;
    button.dataset.component=spec.id;
    button.setAttribute('aria-label',spec.title);
    const title=createMarkup('span','arch-name',spec.title);
    const short=createMarkup('span','arch-short',spec.short);
    const note=createMarkup('span','arch-note');
    const signal=createMarkup('i','arch-dot');
    button.append(signal,title,short,note);
    button.onclick=()=>onSelect(spec.id);
    labels.append(button);
    return {button,title,short,note};
  }
  function decorate(item,status,note){
    item.status=status;
    item.label.button.dataset.status=status;
    item.label.note.textContent=note;
    if(item.spec.kind==='pod' && item.body.shell){
      item.body.shell.material=material(status==='stopping'?0x9d394b:0x865c37);
    }
    if(item.body.cap){
      const special=item.spec.kind;
      const hue=status==='stopping'?palette.red:status==='warn'?palette.warn:status==='wait'?palette.wait:
        status==='quiet'?palette.quiet:special==='control'?palette.control:special==='sensor'?palette.telemetry:
          special==='service'||special==='display'?palette.api:special==='disk'?palette.telemetry:palette.pod;
      item.body.cap.material=material(hue,true);
    }
  }
  function addPart(spec){
    const body=drawPart(world,spec.x,spec.z,spec.kind);
    const label=labelFor(spec);
    const y=spec.kind==='display'?1.54:spec.kind==='gateway'?.60:spec.kind==='waiting'?.78:1.05;
    const labelPosition=V(spec.x,y,spec.z+(spec.kind==='gateway'?-.44:0));
    const item={spec,body,label,labelPosition,status:'quiet',statusText:''};
    items.set(spec.id,item);
    if(spec.optional)item.label.button.dataset.active='no';
    return item;
  }
  function addNode(spec){
    const zone=drawZone(world,spec);
    const full={...spec,kind:'node'};
    const label=labelFor(full);
    const labelPosition=V(spec.x-spec.w*.33,.92,spec.z-spec.d/2-.56);
    items.set(spec.id,{spec:full,body:{point:zone.plate},label,labelPosition,border:zone.border});
  }
  function makeDashboard(target){
    const card=createMarkup('button','arch-dashboard');
    card.type='button';
    card.dataset.component='dashboard';
    card.onclick=()=>onSelect('dashboard');
    const heading=createMarkup('span','dash-title',target.spec.title);
    const source=createMarkup('span','dash-source','Menunggu respons');
    const panels=createMarkup('span','dash-metrics');
    const titles=module==='m1'?['Evaporator','Pintu']:['Suhu rak','Tinggi air'];
    const values=titles.map(text=>{
      const panel=createMarkup('span','dash-metric');
      const value=createMarkup('strong','', '—');
      panel.append(createMarkup('small','',text),value);
      panels.append(panel);
      return value;
    });
    card.append(heading,panels,source);
    target.label.button.remove();
    labels.append(card);
    return {card,source,values,anchor:V(target.spec.x+.17,1.55,target.spec.z-.18)};
  }
  function setLiveDashboard(current){
    if(!dashboard)return;
    const names=module==='m1'?['cold-01','cold-02']:['node-01','node-02'];
    const rows=module==='m1'?current?.probe?.readings:current?.sensors;
    for(const [i,name] of names.entries()){
      const sample=rows?.[name];
      const measure=module==='m2' && i===1?sample?.water_cm:sample?.temperature_c;
      const unit=module==='m2' && i===1?'cm':'°C';
      dashboard.values[i].textContent=Number.isFinite(measure)?`${localNumber.format(measure)} ${unit}`:'—';
      dashboard.values[i].parentElement.dataset.alert=String(Boolean(sample?.alert));
      dashboard.values[i].parentElement.dataset.stale=String(sample?.fresh===false);
    }
    const pod=current?.probe?.pod;
    dashboard.source.textContent=current?.http!==200?'Menunggu respons':
      module==='m1'?(pod?`HTTP 200 · Pod …${shortPod(pod)}`:'HTTP 200 · Pod belum teramati'):'HTTP 200 · API PC4';
    dashboard.card.dataset.status=current?.http===200?'ready':'quiet';
  }
  function load(key){
    if(!architecture[key])return;
    if(world)scene.remove(world);
    labels.replaceChildren();
    module=key;
    items=new Map();
    wires=new Map();
    pods=new Map();
    retiredPins=[];
    retiredKey='';
    countKey='';
    changeKey='';
    serviceKey='';
    servicePaths=[];
    countPanel.replaceChildren();
    changePanel.replaceChildren();
    changePanel.hidden=true;
    proxyLegend.hidden=key!=='m1';
    selected='';
    shownEvent=null;
    view=null;
    world=group(scene);
    eventLayer=group(world);
    base(world);
    const layout=architecture[key];
    layout.nodes.forEach(addNode);
    layout.parts.forEach(addPart);
    dashboard=makeDashboard(items.get('dashboard'));
    const keyParts=key==='m1'?['deployment','scheduler','ingest','service','ingest-service','cold-disk']:
      ['cloud-api','cloudcore','edgecore','mosquitto','collector','edge-api','edge-disk'];
    const buttons=keyParts.map(id=>{
      const item=items.get(id);
      const button=createMarkup('button','arch-key',item.spec.title);
      button.type='button';
      button.dataset.component=id;
      button.onclick=()=>onSelect(id);
      return button;
    });
    componentKeys.replaceChildren(...buttons);
    selectionMark=box(world,[.38,.045,.38],[0,0,0],palette.ready,true);
    selectionMark.rotation.y=Math.PI/4;
    selectionMark.visible=false;
    for(const [id,kind,stops] of layout.routes){
      const positions=stops.map(stop=>{
        if(Array.isArray(stop))return stop;
        const {x,z}=items.get(stop).spec;
        return [x,z];
      });
      wires.set(id,route(world,kind,positions));
    }
    updateRoutes();
    invalidate();
    if(!renderer){
      container.classList.add('scene-fallback');
      labels.classList.add('architecture-fallback');
    }
  }

  function syncPods(current){
    if(!current?.cluster)return false;
    let changed=false;
    const desired=current.cluster.pods.filter(pod=>pod.app==='cold-dashboard');
    const ids=new Set(desired.map(pod=>pod.name));
    for(const [name,item] of pods){
      if(ids.has(name))continue;
      world.remove(item.body.point);
      item.label.button.remove();
      pods.delete(name);
      items.delete(name);
      changed=true;
    }
    const expected={pc1:[],pc2:[],waiting:[]};
    for(const pod of desired){
      if(pod.node==='pc1'||pod.node==='pc2')expected[pod.node].push(pod);
      else if(!pod.node)expected.waiting.push(pod);
    }
    for(const [node,records] of Object.entries(expected)){
      const slots=architecture.m1.slots[node];
      const reserved=new Set(records.map(pod=>pods.get(pod.name))
        .filter(item=>item?.owner===node).map(item=>item.slot));
      records.sort((a,b)=>Number(a.phase==='Terminating')-Number(b.phase==='Terminating')||a.name.localeCompare(b.name));
      for(const pod of records){
        let item=pods.get(pod.name);
        if(item?.owner!==node){
          const slot=slots.findIndex((_,i)=>!reserved.has(i));
          if(slot<0)continue;
          if(item){
            world.remove(item.body.point);
            item.label.button.remove();
          }
          changed=true;
          reserved.add(slot);
          const [x,z]=slots[slot];
          const name=shortPod(pod.name);
          item=addPart({id:pod.name,title:`Pod …${name}`,short:`…${name}`,kind:'pod',x,z});
          item.owner=node;
          item.slot=slot;
          pods.set(pod.name,item);
        }
        item.pod=pod;
        const [status,text]=phase(pod,current.cluster.nodes[pod.node]?.ready);
        decorate(item,status,text);
      }
    }
    items.get('waiting').body.point.visible=expected.waiting.length>0;
    items.get('waiting').label.button.dataset.active=expected.waiting.length?'yes':'no';
    return changed;
  }

  const removalPhases=new Set(['pods-out','pods-terminating','pods-removed']);

  function updateRetiredPods(){
    if(module!=='m1' || !world)return;
    const last=shownEvent?.visual;
    const byNode=new Map();
    if(last && last.kind!=='reset-ready'){
      for(const entry of view?.log??[]){
        const visual=entry.visual;
        if(visual?.run!==last.run || !removalPhases.has(visual.kind))continue;
        for(const pod of visual.pods??[]){
          if(pods.has(pod.name) || !items.has(pod.node))continue;
          const names=byNode.get(pod.node)??new Set();
          names.add(pod.name);
          byNode.set(pod.node,names);
        }
      }
    }
    const key=JSON.stringify([...byNode].map(([node,names])=>[node,[...names]]));
    if(retiredKey===key)return;
    retiredKey=key;
    for(const {label} of retiredPins)label.remove();
    retiredPins=[];
    eventLayer.clear();
    for(const [node,names] of byNode){
      const plate=items.get(node).spec;
      const x=node==='pc2'?plate.x-plate.w*.40:plate.x;
      const z=3.10;
      const ghost=drawPart(eventLayer,x,z,'pod');
      ghost.point.scale.setScalar(.64);
      for(const part of ghost.point.children)part.material=material(part===ghost.cap?palette.retired:0x485768);
      const text=names.size===1?`Dihapus · …${shortPod([...names][0])}`:`${names.size} Pod dihapus`;
      const label=createMarkup('span','scene-event-pin',text);
      label.dataset.level='removed';
      label.title=[...names].join(', ');
      labels.append(label);
      retiredPins.push({label,position:V(x,1.02,z)});
    }
  }

  function recentRun(){
    const id=shownEvent?.visual?.run??view?.run??view?.log?.find(entry=>entry.visual)?.visual.run;
    return id?(view?.log??[]).filter(entry=>entry.visual?.run===id):[];
  }

  function podChange(){
    const events=recentRun();
    if(!events.some(entry=>entry.title==='Terminate satu Pod'))return {};
    const removed=events.find(entry=>entry.title==='Pod dashboard dihapus')?.visual.pods?.[0];
    const ready=events.find(entry=>entry.visual.kind==='pods-ready')?.visual.pods?.[0];
    return {removed,replacement:ready};
  }

  function updatePodOverview(){
    const cluster=view?.cluster;
    const deployment=cluster?.deployments?.[module==='m1'?'cold-dashboard':'gateway-wokwi'];
    const counts=[
      ['Target',deployment?.target],
      ['Ready',deployment?.ready],
    ];
    if(module==='m1'){
      for(const node of ['pc1','pc2']){
        const count=cluster?.pods.filter(p=>p.app==='cold-dashboard' && p.node===node && isReady(p)
          && cluster.nodes[node]?.ready).length;
        counts.push([`${node.toUpperCase()} · Pod Ready`,count]);
      }
      const stopping=cluster?.pods.filter(p=>p.app==='cold-dashboard' && p.phase==='Terminating').length;
      if(stopping)counts.push(['Terminating',stopping]);
    }else{
      const gateway=cluster?.pods.find(pod=>pod.app==='gateway-wokwi');
      counts.push(['Kontainer siap',gateway?`${gateway.ready}/${gateway.total}`:null]);
    }
    const countsSignature=JSON.stringify(counts);
    if(countsSignature!==countKey){
      countKey=countsSignature;
      const title=createMarkup('span','pod-count-title',module==='m1'?'Pod dashboard':'Pod gateway');
      const counters=counts.map(([label,value])=>{
        const item=createMarkup('span','pod-count');
        item.append(createMarkup('span','pod-count-label',label),createMarkup('strong','',String(value??'—')));
        return item;
      });
      countPanel.replaceChildren(title,...counters);
    }
    const {removed,replacement}=module==='m1'?podChange():{};
    for(const [name,item] of pods){
      const active=name===replacement?.name && item.status==='ready';
      item.label.button.dataset.replacement=String(active);
      if(active){
        item.label.note.textContent='Pengganti · Ready';
        item.body.cap.material=material(palette.ready,true);
      }
    }
    const prior=removed && pods.get(removed.name);
    const removalStatus=prior?.pod.phase==='Terminating'?'Terminating':prior?'Diminta hapus':'Pod dihapus';
    const signature=`${removed?.name??''}:${removalStatus}:${replacement?.name??''}`;
    if(signature===changeKey)return;
    changeKey=signature;
    changePanel.hidden=!removed;
    if(!removed){
      changePanel.replaceChildren();
      return;
    }
    function item(label,pod,style){
      const tag=createMarkup('span',`pod-change-item ${style}`);
      const node=pod?.node?.toUpperCase();
      tag.append(createMarkup('strong','',label),createMarkup('span','',pod?`…${shortPod(pod.name)} · ${node}`:'Menunggu Ready'));
      tag.title=pod?.name??'';
      return tag;
    }
    changePanel.replaceChildren(item(removalStatus,removed,removalStatus==='Terminating'?'stopping':'old'),
      createMarkup('span','pod-change-arrow','→'),item('Pod pengganti',replacement,'new'));
  }

  function setSceneEvent(event){
    shownEvent=event;
    if(!world)return;
    updateRetiredPods();
    updatePodOverview();
    invalidate();
  }

  function horizontalRail(kind,min,max,z,breaks=[]){
    const gap=.16;
    let from=min;
    for(const x of [...new Set(breaks)].sort((a,b)=>a-b)){
      if(x-gap<=from || x+gap>=max)continue;
      servicePaths.push(route(world,kind,[[from,z],[x-gap,z]]));
      from=x+gap;
    }
    servicePaths.push(route(world,kind,[[from,z],[max,z]]));
  }

  function updateServicePaths(){
    const endpoints=view?.cluster?.dashboardEndpoints;
    const names=new Set(endpoints??[...pods.values()].filter(item=>item.status==='ready').map(item=>item.pod.name));
    const targets=[...pods.values()].filter(item=>names.has(item.pod.name) && item.owner!=='waiting');
    const signature=JSON.stringify(targets.map(item=>[item.pod.name,item.spec.x,item.spec.z]).sort());
    for(const item of pods.values())item.label.button.dataset.serving=String(names.has(item.pod.name));
    if(signature!==serviceKey){
      serviceKey=signature;
      for(const path of servicePaths)world.remove(path.object);
      servicePaths=[];
      if(targets.length){
        const service=items.get('service').spec;
        const ingest=items.get('ingest-service').spec;
        const serviceZ=4.67;
        const proxyZ=3.85;
        const inputs=[service.x];
        const outputs=[ingest.x];
        for(const target of targets){
          const {x,z}=target.spec;
          const backRow=z<1;
          const input=x-(backRow?.92:.45);
          const output=x+(backRow?.92:.45);
          const port=z+.37;
          inputs.push(input);
          outputs.push(output);
          servicePaths.push(route(world,'api',[[x,port],[input,port],[input,serviceZ]]));
          servicePaths.push(route(world,'proxy',[[x,port],[output,port],[output,proxyZ]]));
        }
        servicePaths.push(route(world,'api',[[service.x,service.z],[service.x,serviceZ]]));
        servicePaths.push(route(world,'proxy',[[ingest.x,ingest.z],[ingest.x,proxyZ]]));
        horizontalRail('api',Math.min(...inputs),Math.max(...inputs),serviceZ);
        horizontalRail('proxy',Math.min(...outputs),Math.max(...outputs),proxyZ,inputs.slice(1));
      }
    }
    for(const path of servicePaths)paintRoute(path,view?.http===200);
  }

  function updateRoutes(){
    if(!world)return;
    const link=module==='m1'?(!view?.agentStopped && view?.cluster?.nodes?.pc2?.ready):view?.probe?.connected;
    const fresh=architecture[module].parts.filter(part=>part.kind==='sensor')
      .map(sensor=>Boolean(view?.sensors?.[sensor.id]?.fresh));
    const paused=module==='m2' && view?.paused>0;
    if(paused)fresh[1]=false;
    const rx=module==='m1'?Boolean(view?.sensors):Boolean(view?.probe?.broker);
    const http=view?.http===200;
    const availability={
      s1:fresh[0]&&rx,s2:fresh[1]&&rx,'sensor-bus':rx&&fresh.some(Boolean),
      history:fresh.some(Boolean),api:http,'ingest-api':http,
      reconcile:view?.cluster?.nodes?.pc1?.ready,cluster:link===true,
      'cloud-api':Boolean(view?.cluster?.deployments?.cloudcore?.ready),
      'edge-pod':Boolean(view?.probe?.broker),'mqtt-local':rx&&fresh.some(Boolean),'collector-api':http,
    };
    for(const [id,path] of wires){
      const cut=id==='cluster'&&link===false || id==='s2'&&paused;
      paintRoute(path,Boolean(availability[id]),Boolean(cut));
    }
    if(module==='m1')updateServicePaths();
  }

  function applyView(current){
    view=current;
    if(!world)return;
    if(module==='m1')syncPods(current);
    setLiveDashboard(current);
    const nodes=current?.cluster?.nodes;
    const deployments=current?.cluster?.deployments;
    const localHTTP=current?.http===200;
    const online=(module==='m1'?nodes?.pc2?.ready:current?.probe?.connected);
    const link=module==='m1' && current?.agentStopped?false:online;
    const sources=architecture[module].parts.filter(spec=>spec.kind==='sensor');
    const fresh=sources.map(spec=>Boolean(current?.sensors?.[spec.id]?.fresh));
    if(module==='m2' && current?.paused>0)fresh[1]=false;
    for(const [index,{id}] of sources.entries()){
      const row=current?.sensors?.[id];
      const paused=module==='m2' && index===1 && current?.paused>0;
      const value=row?.temperature_c??row?.water_cm;
      const unit=row?.temperature_c===undefined?'cm':'°C';
      decorate(items.get(id),paused||fresh[index]&&row?.alert?'warn':fresh[index]?'ready':'quiet',paused?
        `Jeda ${current.paused} dtk`:fresh[index]?`${localNumber.format(value)} ${unit}`:'');
    }
    for(const node of architecture[module].nodes){
      const ready=nodes?.[node.id]?.ready;
      const stopped=node.id==='pc2' && current?.agentStopped;
      const status=stopped||ready===false?'warn':ready===true?'ready':'quiet';
      const item=items.get(node.id);
      let note=stopped && ready!==false?'Agent berhenti':ready===true?'Ready':ready===false?'NotReady':'Menunggu';
      if(module==='m1')note+=` · ${[...pods.values()].filter(p=>p.owner===node.id && isReady(p.pod)).length} Pod`;
      decorate(item,status,note);
      for(const edge of item.border)edge.material=material(status==='warn'?palette.warn:palette.edge);
    }
    if(module==='m1'){
      const target=deployments?.['cold-dashboard']?.target;
      const ingest=current?.cluster?.pods.find(pod=>pod.app==='cold-ingest');
      decorate(items.get('deployment'),target?'ready':'quiet',target?`Target ${target} Pod`:'');
      decorate(items.get('scheduler'),nodes?.pc1?.ready?'ready':'quiet','Menetapkan node');
      decorate(items.get('k3s-api'),nodes?.pc1?.ready?'ready':'quiet','Control plane');
      decorate(items.get('agent'),link?'ready':link===false?'warn':'quiet','');
      decorate(items.get('ingest'),isReady(ingest)?'ready':'quiet',isReady(ingest)?'HTTP :18086':'');
      decorate(items.get('ingest-service'),isReady(ingest)?'ready':'quiet','ClusterIP');
      decorate(items.get('service'),localHTTP?'ready':'quiet','ClusterIP');
      decorate(items.get('cold-disk'),fresh.some(Boolean)?'ready':'quiet','JSONL · PC1');
    }else{
      const gateway=current?.cluster?.pods.find(pod=>pod.app==='gateway-wokwi');
      const broker=Boolean(current?.probe?.broker);
      decorate(items.get('cloud-api'),nodes?.pc3?.ready?'ready':'quiet','Control plane');
      decorate(items.get('cloudcore'),deployments?.cloudcore?.ready?'ready':'quiet','TCP 10000');
      decorate(items.get('edgecore'),link?'ready':link===false?'warn':'quiet',link===false?'Terisolasi':'Runtime');
      decorate(items.get('gateway'),broker&&localHTTP?'ready':'quiet',gateway?(broker&&localHTTP?'2/2 lokal':`${gateway.ready}/${gateway.total} Ready`):'');
      decorate(items.get('mosquitto'),broker?'ready':'quiet','Kontainer · MQTT');
      decorate(items.get('collector'),localHTTP?'ready':'quiet','Kontainer · HTTP');
      decorate(items.get('edge-disk'),fresh.some(Boolean)?'ready':'quiet','JSONL · PC4');
      decorate(items.get('edge-api'),localHTTP?'ready':'quiet',localHTTP?'HTTP 200':'');
    }
    updateRetiredPods();
    updatePodOverview();
    updateRoutes();
    invalidate();
  }

  container.addEventListener('pointerdown',event=>start.set(event.clientX,event.clientY,0));
  container.addEventListener('pointerup',event=>{
    if(!renderer || Math.hypot(start.x-event.clientX,start.y-event.clientY)>6)return;
    const rect=renderer.domElement.getBoundingClientRect();
    ray.setFromCamera(new T.Vector2((event.clientX-rect.left)/rect.width*2-1,
      -(event.clientY-rect.top)/rect.height*2+1),camera);
    const targets=[...items.values()].filter(item=>item.spec.kind!=='node'&&item.body.point.visible);
    const first=ray.intersectObjects(targets.map(item=>item.body.point),true)[0];
    if(first){
      const target=targets.find(item=>first.object.parent===item.body.point);
      if(target)onSelect(target.spec.id);
    }
  });
  if(renderMode==='webgl'){
    renderer.domElement.addEventListener('webglcontextlost',()=>{
      const canvas=createCanvasRenderer();
      if(!canvas)return;
      controls.disconnect();
      renderer.dispose();
      renderer=canvas;
      renderMode='canvas';
      mount();
      controls.connect(canvas.domElement);
      resize();
    },{once:true});
  }

  function invalidate(){
    if(!renderer || framePending)return;
    framePending=true;
    requestAnimationFrame(render);
  }

  function render(){
    framePending=false;
    camera.updateMatrixWorld();
    const visual=shownEvent?.visual;
    const eventNodes=new Set(visual?.nodes??[]);
    const eventPods=new Set(visual?.pods?.map(pod=>pod.name)??[]);
    for(const item of items.values()){
      const {spec,label,labelPosition}=item;
      const touched=eventNodes.has(spec.id)||eventPods.has(spec.id)||
        visual?.kind==='desired'&&spec.id==='deployment'||
        visual?.kind==='pods-assigned'&&spec.id==='scheduler';
      label.button.dataset.focus=String(touched);
      label.button.dataset.focusLevel=shownEvent?.level??'';
      if(spec.id!=='dashboard')anchor(label.button,labelPosition);
    }
    if(dashboard)anchor(dashboard.card,dashboard.anchor);
    for(const {label,position} of retiredPins)anchor(label,position);
    renderer.render(scene,camera);
  }

  return {
    model:load,
    event:setSceneEvent,
    paint:applyView,
    select(id){
      selected=id;
      const item=items.get(selected);
      if(selectionMark){
        selectionMark.visible=Boolean(item);
        if(item)selectionMark.position.copy(item.body.point.position).add(V(0,.03,.73));
      }
      for(const [name,part] of items)part.label.button.setAttribute('aria-pressed',String(name===id));
      if(dashboard)dashboard.card.setAttribute('aria-pressed',String(id==='dashboard'));
      for(const button of componentKeys.children)button.setAttribute('aria-pressed',String(button.dataset.component===id));
      invalidate();
    },
    describe(id){
      const item=items.get(id);
      if(item?.pod){
        const pod=item.pod;
        const place=pod.node?pod.node.toUpperCase():'Menunggu node';
        const sampled=id===view?.probe?.pod?' Pod ini melayani pemeriksaan HTTP terakhir.':'';
        return `${pod.name} · ${place} · ${pod.phase}. ${pod.ready}/${pod.total} kontainer siap.${sampled}`;
      }
      return item?.spec.detail??'';
    },
  };
}
