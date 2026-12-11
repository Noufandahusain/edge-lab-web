const labels = {
  'request':'Perintah','restore':'Pemulihan','desired':'Target',
  'pods-out':'Hapus Pod','pods-terminating':'Terminating','pods-removed':'Pod hilang',
  'pods-assigned':'Penempatan','pods-ready':'Pod Ready',
  'agent-off':'Agent berhenti','agent-on':'Agent aktif','node-down':'NotReady','node-up':'Ready',
  'link-down':'Jalur putus','link-up':'Jalur pulih','edge-live':'API lokal',
  'sensor-pause':'Sensor jeda','sensor-continues':'Node-01 aktif','sensor-up':'Sensor lanjut','reset-ready':'Demo siap','error':'Hasil uji',
};

const blank = () => ({run:null, entries:[], selection:null, inspect:null, view:null, busy:false});
const timeFormat = new Intl.DateTimeFormat('id-ID',{hour:'2-digit',minute:'2-digit',second:'2-digit'});

export function createStory(container, showOnScene) {
  const title=container.querySelector('#story-step');
  const detail=container.querySelector('#story-detail');
  const status=container.querySelector('#story-status');
  const trail=container.querySelector('#story-trail');
  const live=container.querySelector('#story-live');
  const modules={m1:blank(),m2:blank()};
  let module='m1';
  let drawn=null;
  live.addEventListener('click',()=>{
    const model=modules[module];
    model.selection=null;
    model.inspect=null;
    update(model.view,true);
  });

  function render(){
    const model=modules[module];
    const index=model.selection??model.entries.length-1;
    const current=model.entries[index];
    container.hidden=!current;
    if(drawn!==current?.time){
      drawn=current?.time;
      showOnScene(current??null);
      if(current){
        title.textContent=current.title;
        const pods=current.visual.pods??[];
        const names=pods.map(pod=>pod.name);
        const annotation=pods.length>1?`Pod ${names.map(name=>`…${name.split('-').at(-1)}`).join(', ')}`:names[0];
        detail.textContent=current.detail+(annotation && !current.detail.includes(annotation)?` ${annotation}.`:'');
        detail.title=names.join(', ');
        container.dataset.level=current.level;
        container.dataset.kind=current.visual.kind;
      }
    }
    if(!current)return;
    const browsing=model.selection!==null;
    live.hidden=!browsing;
    const clock=timeFormat.format(new Date(current.time));
    const phase=model.busy?'Uji berlangsung':current.visual.done?'Hasil uji':'Peristiwa teramati';
    status.textContent=browsing ? `Rekaman · ${clock}` : `${phase} · ${clock}`;
    const existing=Array.from(trail.children);
    for(const [i,entry] of model.entries.entries()){
      let button=existing[i];
      if(!button){
        button=document.createElement('button');
        button.type='button';
        button.addEventListener('click',()=>{
          const current=modules[module];
          current.selection=i;
          current.inspect={run:current.run,time:current.entries[i].time};
          render();
        });
        trail.append(button);
      }
      button.textContent=labels[entry.visual.kind]??entry.title;
      button.title=entry.title;
      button.setAttribute('aria-pressed',i===index);
    }
    for(const extra of existing.slice(model.entries.length))extra.remove();
  }

  function update(view, immediate=false) {
    if(!view?.log)return;
    const model=modules[module];
    model.view=view;
    const recent=view.log.filter(entry=>entry.visual);
    const inspected=model.inspect && recent.some(entry=>entry.time===model.inspect.time);
    if(!inspected)model.inspect=null;
    const run=model.inspect?.run??view.run??recent[0]?.visual.run;
    const next=recent.filter(entry=>entry.visual.run===run).reverse();
    const lastTime=next.at(-1)?.time;
    const previousTime=model.entries.at(-1)?.time;
    const running=Boolean(view.run===run && run);
    if(!immediate && run===model.run && lastTime===previousTime && model.busy===running)return;
    model.busy=running;
    model.run=run;
    model.selection=model.inspect ? next.findIndex(entry=>entry.time===model.inspect.time) : null;
    model.entries=next;
    render();
  }

  return {
    setModule(key){
      module=key;
      drawn=null;
      render();
    },
    update,
    inspect(view,entry){
      modules[module].inspect={run:entry.visual.run,time:entry.time};
      update(view,true);
      container.scrollIntoView({block:'nearest'});
    },
  };
}
