import { createScene } from './scene.js';
import { createStory } from './story.js';

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];
const config = {
  m1:{
    title:'Arsitektur K3s',
    description:'PC1 mengelola klaster K3s. PC1 dan PC2 dapat menjalankan replika dashboard Cold Storage.',
    scene:'Deployment, Pod, dan Service dashboard Cold Storage',
    protocol:'K3s',
    sensors:[
      {id:'cold-01',name:'Dekat evaporator',field:'cold01',meter:'temperature_c',unit:'°C',min:-10,max:25},
      {id:'cold-02',name:'Dekat pintu',field:'cold02',meter:'temperature_c',unit:'°C',min:-10,max:25},
    ],
    roles:{pc1:'K3s Server · penerima HTTP',pc2:'K3s Agent · worker dashboard'},
  },
  m2:{
    title:'Arsitektur KubeEdge',
    description:'PC3 memakai K3s dan CloudCore. PC4 menjalankan EdgeCore, broker MQTT, dan kolektor lokal.',
    scene:'CloudCore, EdgeCore, dan jalur MQTT untuk pemantauan ruang server',
    protocol:'KubeEdge',
    sensors:[
      {id:'node-01',name:'Suhu rak',field:'roomTemp',meter:'temperature_c',unit:'°C',min:15,max:45},
      {id:'node-02',name:'Tinggi air',field:'distance',meter:'water_cm',unit:'cm',min:2,max:60},
    ],
    roles:{pc3:'CloudCore · control plane',pc4:'EdgeCore · gateway MQTT dan API lokal'},
  },
};
let module='m1';
let detail='activity';
let detailKey='';
let state={};
let selected='';
let pending=false;
let connectionError=false;
let requestedPoll=0, displayedPoll=0;
let noticeTimer;
let testButtons=[];
const sensorWidgets={};
const resetButton=$('#reset-demo');
resetButton.onclick=()=>action('reset');
const graph=createScene($('#viewport'),$('#labels'),setSelected);
const story=createStory($('#scene-story'),event=>graph.event(event));
const number=new Intl.NumberFormat('id-ID',{maximumFractionDigits:1});
const clock=new Intl.DateTimeFormat('id-ID',{hour:'2-digit',minute:'2-digit',second:'2-digit'});
const messages={delete:'Menunggu Pod pengganti…',scale:'Menunggu replika siap…',failover:'Memeriksa dampak gangguan PC2…',
  isolate:'Menguji otonomi PC4…',restore:'Memulihkan koneksi…',reset:'Mengembalikan kondisi awal demo…'};

function element(tag,className='',text=''){
  const item=document.createElement(tag);
  if(className)item.className=className;
  if(text)item.textContent=text;
  return item;
}
function setSelected(id){
  selected=selected===id?'':id;
  graph.select(selected);
  showSelection();
}
function showSelection(){
  const view=state[module];
  let caption=module==='m1'?'Garis biru menghubungkan Service dashboard ke setiap Pod yang aktif sebagai endpoint.':'Jalur ungu mengelola PC4. Jalur hijau dan biru mengalirkan data sensor ke pratinjau.';
  if(selected){
    const vm=config[module].roles[selected];
    const row=view?.sensors?.[selected];
    if(vm){
      const current=view?.cluster?.nodes?.[selected]?.ready;
      caption=`${selected.toUpperCase()} · ${vm} · ${current===true?'Ready':current===false?'NotReady':'belum terpantau'}`;
    }else if(row){
      const human=row.source_mode==='server'?'Simulasi server':'Wokwi';
      caption=`${selected} · #${row.seq} · ${human} · ${graph.describe(selected)}`;
    }else{
      caption=graph.describe(selected)||'Pod ini sudah tidak tercatat aktif. Riwayatnya tersedia di Aktivitas pengujian.';
    }
  }
  $('#selected').textContent=caption;
}
function notice(message='',error=false){
  clearTimeout(noticeTimer);
  const panel=$('#notice');
  panel.textContent=message;
  panel.dataset.error=error;
  if(message)noticeTimer=setTimeout(()=>{panel.textContent='';},6000);
}
function showModule(key){
  if(!(key in config))return;
  module=key;
  selected='';
  notice();
  const page=config[key];
  $('#title').textContent=page.title;
  $('#description').textContent=page.description;
  $('#scene-caption').textContent=page.scene;
  $('#protocol').textContent=page.protocol;
  $('#workload-legend').textContent=key==='m1' ? 'Pod dashboard' : 'Layanan aktif';
  $$('.modules button').forEach(button=>button.setAttribute('aria-pressed',button.dataset.module===key));
  graph.model(key);
  graph.select('');
  buildSensors(page.sensors);
  buildTests();
  story.setModule(key);
  display();
}
function buildSensors(sensors){
  const target=$('#sensors');
  target.replaceChildren();
  for(const sensor of sensors){
    const card=element('article','sensor');
    const head=element('div','sensor-title');
    head.append(element('h3','',sensor.name),element('span','sensor-id',sensor.id));
    const middle=element('div','sensor-meta');
    const value=element('strong','sensor-value','—');
    const stateItem=element('span','sensor-status');
    const stateText=element('span','','Menunggu');
    stateItem.append(element('i'),stateText);
    middle.append(value,stateItem);
    const controls=element('label','sensor-input');
    const range=element('input');
    range.type='range';range.min=sensor.min;range.max=sensor.max;range.step='.1';
    range.setAttribute('aria-label',sensor.field==='distance'?'Jarak sensor ke air':`Atur suhu ${sensor.name}`);
    const output=element('output','','—');
    const updateOutput=()=>{
      output.textContent=`${number.format(range.value)} ${sensor.field==='distance'?'cm':'°C'}`;
    };
    range.addEventListener('input',updateOutput);
    range.addEventListener('change',async()=>{
      range.dataset.changed='true';
      await action('sensor',{field:sensor.field,reading:Number(range.value)});
      delete range.dataset.changed;
    });
    controls.append(range,output);
    const meta=element('p','sensor-origin','Menunggu data sensor');
    card.append(head,middle,controls,meta);
    target.append(card);
    sensorWidgets[sensor.id]={value,stateItem,stateText,range,output,meta,updateOutput};
  }
}
function testsButton(label,kind,name,fn=()=>action(name)){
  const button=element('button',`test ${kind}`,label);
  button.type='button';
  button.dataset.action=name;
  button.addEventListener('click',fn);
  testButtons.push(button);
  return button;
}
function buildTests(){
  const target=$('#tests');
  target.replaceChildren();
  testButtons=[];
  if(module==='m1'){
    const split=element('div','split');
    const select=element('select','replica-select');
    select.id='replicas';
    select.setAttribute('aria-label','Jumlah replika dashboard');
    for(const count of [2,3,4]){
      const option=element('option','',String(count));
      option.value=count;
      select.append(option);
    }
    select.value=state.m1?.cluster?.deployments?.['cold-dashboard']?.target??4;
    select.addEventListener('change',()=>{select.dataset.edited='true';});
    split.append(testsButton('Atur replika dashboard','','scale',()=>action('scale',Number(select.value))),select);
    const failover=testsButton('Uji failover PC2','danger','failover');
    failover.setAttribute('aria-describedby','test-note');
    target.append(split,testsButton('Terminate satu Pod','danger','delete'),
      failover,testsButton('Pulihkan PC2','live','restore'));
  }else{
    target.append(testsButton('Isolasi PC4 dari PC3','danger','isolate'),
      testsButton('Pulihkan koneksi PC4','live','restore'),testsButton('Jeda Node-02 · 30 detik','','pause-sensor'));
  }
}
function stat(label,value,style=''){
  const card=element('article','stat');
  card.append(element('span','',label),element('strong',style,value));
  return card;
}
function showStats(view){
  const cluster=view?.cluster;
  const ready=Object.values(cluster?.nodes??{}).filter(n=>n.ready).length;
  const deployment=cluster?.deployments?.[module==='m1'?'cold-dashboard':'gateway-wokwi'];
  $('#overview').replaceChildren(
    stat('Node Ready',cluster?`${ready} / 2`:'—',cluster?ready===2?'ok':'warn':''),
    stat(module==='m1'?'Pod dashboard':'Pod gateway',deployment?`${deployment.ready} / ${deployment.target}`:'—',deployment?deployment.ready===deployment.target?'ok':'warn':''),
    stat('API status',view?.http?`HTTP ${view.http}`:'—',view?.http===200?'ok':''),
  );
}
function showSensors(view){
  const toggle=$('#sim-toggle');
  toggle.disabled=connectionError || !view || view.busy==='reset';
  let sim=view?.sim??true;
  if(!pending)toggle.checked=sim;
  $('#sensor-source').textContent=sim?'Simulasi server aktif':'Menunggu sinkronisasi Wokwi';
  for(const s of config[module].sensors){
    const card=sensorWidgets[s.id];
    const row=view?.sensors?.[s.id];
    const paused=s.id==='node-02' && view?.paused>0;
    const fresh=row?.fresh && !paused;
    card.value.textContent=row?`${number.format(row[s.meter])} ${s.unit}`:'—';
    card.stateItem.className=`sensor-status ${fresh ? row.alert?'warn':'ok':''}`;
    card.stateText.textContent=paused?`Jeda ${view.paused} dtk`:!row?'Menunggu':!fresh?'Data lama':row.alert?'Alarm':'Normal';
    card.meta.textContent=row?
      `${row.source_mode==='server'?'Simulasi server':'Wokwi'} · #${row.seq}${s.field==='distance'?` · jarak ${number.format(row.distance_cm)} cm`:''}`:
      (s.field==='distance'?'Slider mengatur jarak ke permukaan air':'Menunggu data sensor');
    if(s.field==='distance')card.range.title='Jarak sensor ke permukaan air';
    card.range.disabled=!sim || !view || connectionError || view.busy==='reset';
    if(view?.values && document.activeElement!==card.range && !card.range.dataset.changed){
      card.range.value=view.values[s.field];
      card.updateOutput();
    }
  }
}
function showTests(view){
  resetButton.disabled=connectionError || pending || !view || view.busy==='reset';
  const pc2=view?.cluster?.nodes.pc2;
  const pc2Down=module==='m1' && (view?.agentStopped || pc2?.ready===false);
  const pc4Isolated=module==='m2' && view?.probe?.isolated;
  const hasReadyPodPC2=view?.cluster?.pods.some(p=>p.app==='cold-dashboard' && p.node==='pc2'
    && p.phase==='Running' && p.ready===p.total);
  $('#test-note').textContent=view?.busy?messages[view.busy]??'Pengujian berjalan…':
    pc2Down?'Klik Pulihkan PC2 untuk menyalakan kembali agent.':
    pc4Isolated?'PC4 masih terisolasi. Klik Pulihkan koneksi PC4 saat selesai mencatat hasil.':
    pc2?.ready && !hasReadyPodPC2?'0 Pod dashboard Ready di PC2. Kamu bisa menghentikan agent dan cek akses dashboard.':
    'Aksi dijalankan pada VM lab.';
  const replicaSelect=$('#replicas');
  const actual=view?.cluster?.deployments?.['cold-dashboard']?.target;
  if(replicaSelect){
    if(view?.busy==='reset')delete replicaSelect.dataset.edited;
    if(actual && !replicaSelect.dataset.edited)replicaSelect.value=String(actual);
    replicaSelect.disabled=view?.busy==='reset';
  }
  for(const button of testButtons){
    const action=button.dataset.action;
    const canRecover=action==='restore' && ['failover','isolate'].includes(view?.busy);
    button.disabled=connectionError || pending || !view?.cluster || Boolean(view?.busy && !canRecover);
    if(action==='failover'){
      if(pc2?.ready && !pc2Down && !view.busy)button.textContent=hasReadyPodPC2?'Uji failover PC2':'Hentikan agent PC2';
      button.disabled ||= pc2Down || !pc2?.ready;
    }
    if(action==='isolate')button.disabled ||= pc4Isolated;
    if(action==='pause-sensor'){
      button.disabled ||= !view?.sim || view?.paused>0;
    }
  }
}
function showDetails(view){
  const signature=detail==='activity'?view?.log?.[0]?.time:JSON.stringify(view?.cluster);
  const key=`${module}:${detail}:${signature}`;
  if(key===detailKey)return;
  detailKey=key;
  const body=$('#detail-body');
  body.replaceChildren();
  if(detail==='activity'){
    if(!view?.log?.length){body.append(element('p','empty','Aktivitas akan muncul setelah klaster atau sensor merespons.'));return;}
    for(const entry of view.log){
      const row=element('div','event');
      row.dataset.level=entry.level;
      const time=element('time','',clock.format(new Date(entry.time)));
      time.dateTime=entry.time;
      const message=element('div');
      if(entry.visual){
        const button=element('button','event-replay',entry.title);
        button.type='button';
        button.title='Lihat kembali pada arsitektur 3D';
        button.setAttribute('aria-label',`Lihat ulang ${entry.title}`);
        button.addEventListener('click',()=>story.inspect(view,entry));
        message.append(button);
      }else{
        message.append(element('strong','',entry.title));
      }
      if(entry.detail)message.append(element('p','',entry.detail));
      row.append(time,element('i'),message);
      body.append(row);
    }
    return;
  }
  if(!view?.cluster){body.append(element('p','empty','Status klaster belum tersedia.'));return;}
  const table=element('table','workload-table');
  const header=element('tr');
  ['Nama','Jenis','Node','Status'].forEach(s=>header.append(element('th','',s)));
  const head=element('thead');head.append(header);table.append(head);
  const rows=element('tbody');
  const records=[
    ...Object.entries(view.cluster.nodes).map(([id,obj])=>[id.toUpperCase(),config[module].roles[id],id.toUpperCase(),obj.ready?'Ready':'NotReady']),
    ...Object.entries(view.cluster.deployments).map(([id,obj])=>[id,'Deployment','—',`${obj.ready} / ${obj.target} Ready`]),
    ...view.cluster.pods.map(p=>[p.name,'Pod',p.node?.toUpperCase()??'—',`${p.phase} · ${p.ready}/${p.total}`]),
  ];
  for(const values of records){
    const row=element('tr');
    for(const value of values)row.append(element('td','',value));
    rows.append(row);
  }
  table.append(rows);body.append(table);
}
function display(){
  const view=state[module];
  const connection=$('#connection');
  const ok=!connectionError && Boolean(view?.cluster);
  connection.dataset.ok=ok;
  connection.lastElementChild.textContent=ok?'Terhubung ke Proxmox':connectionError?'Sambungan web terputus':'Menunggu status klaster';
  graph.paint(view);
  story.update(view);
  showSelection();
  showStats(view);
  showSensors(view);
  showTests(view);
  showDetails(view);
}
async function poll(){
  const id=++requestedPoll;
  try{
    const response=await fetch('/api/state',{cache:'no-store',signal:AbortSignal.timeout(5500)});
    if(!response.ok)throw new Error('Endpoint tidak tersedia');
    const result=await response.json();
    if(id<displayedPoll)return;
    state=result.modules;
    connectionError=false;
  }catch{
    if(id<displayedPoll)return;
    connectionError=true;
  }
  displayedPoll=id;
  display();
}
async function action(name,value){
  if(pending)return;
  const target=module;
  pending=true;
  notice('Mengirim perintah…');
  showTests(state[module]);
  try{
    const response=await fetch(`/api/${target}/action`,{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({action:name,value}),signal:AbortSignal.timeout(7000)});
    const data=await response.json();
    if(!response.ok)throw new Error(data.error??'Perintah gagal');
    if((name==='scale'||name==='reset') && module===target && $('#replicas'))delete $('#replicas').dataset.edited;
    notice('Perintah diterima.');
  }catch(error){
    notice(error.message,true);
  }finally{
    pending=false;
    await poll();
  }
}
$$('[data-module]').forEach(b=>b.onclick=()=>{
  const key=b.dataset.module;
  if(module!==key){
    history.replaceState(null,'',`#${key}`);
    showModule(key);
  }
});
$$('[data-detail]').forEach(b=>b.onclick=()=>{
  detail=b.dataset.detail;
  $$('[data-detail]').forEach(item=>item.setAttribute('aria-pressed',item===b));
  showDetails(state[module]);
});
$('#sim-toggle').onchange=e=>action('sim',e.currentTarget.checked);
window.addEventListener('hashchange',()=>showModule(location.hash==='#m2'?'m2':'m1'));
showModule(location.hash==='#m2'?'m2':'m1');
async function monitorStatus(){
  await poll();
  setTimeout(monitorStatus,state[module]?.run?950:2100);
}
monitorStatus();
