const COLD_DETAIL = 'Mengirim sampel suhu lewat HTTP POST ke cold-ingest di PC1.';
const MQTT_DETAIL = 'Mengirim sampel lewat broker MQTT lokal pada PC4.';

function part(id, title, short, x, z, kind, detail, options = {}) {
  return {id, title, short, x, z, kind, detail, ...options};
}

export const architecture = {
  m1: {
    nodes:[
      {id:'pc1',title:'PC1 · K3s Server',short:'PC1 · Server',x:-4.82,z:.44,w:9.10,d:6.50,
        detail:'Menjalankan control plane K3s, Pod cold-ingest, dan Pod dashboard yang dijadwalkan di PC1.'},
      {id:'pc2',title:'PC2 · K3s Agent',short:'PC2 · Agent',x:5.16,z:.44,w:7.50,d:6.50,
        detail:'Worker K3s yang dapat menjalankan Pod dashboard. Saat agent berhenti, laporan kesiapan ke PC1 terputus.'},
    ],
    parts:[
      part('cold-01','cold-01','cold-01',-4.8,-5.30,'sensor',COLD_DETAIL),
      part('cold-02','cold-02','cold-02',-1.55,-5.30,'sensor',COLD_DETAIL),
      part('deployment','Deployment','Deploy',-6.65,-1.69,'control','Deployment menentukan jumlah replika. ReplicaSet membuat atau menghapus Pod untuk mencapai target itu.'),
      part('scheduler','Scheduler','Scheduler',-3.72,-1.69,'control','Memilih node untuk Pod baru yang belum ditempatkan. Pod yang sudah berjalan tidak dipindahkan oleh scheduler.'),
      part('k3s-api','API K3s','API',-1.05,-1.69,'control','Menyimpan keadaan klaster dan menerima status dari PC2.'),
      part('agent','K3s Agent','Agent',5.05,-1.69,'control','Menjalankan workload yang ditetapkan ke PC2 dan mengirim status node ke API K3s.'),
      part('ingest','Pod cold-ingest','Ingest',-1.37,.40,'ingest','Menerima sampel dari dua sensor lewat HTTP. Menyimpan riwayat ke disk dan menyajikan pembacaan terbaru lewat API.'),
      part('ingest-service','Service ingest','Svc ingest',-.25,3.08,'service','Nama Service cold-ingest yang digunakan Nginx untuk meminta /status.json.'),
      part('cold-disk','Riwayat suhu','Disk',-.96,1.88,'disk','Berkas readings.jsonl ditulis di PC1 melalui hostPath /var/lib/cold-storage.'),
      part('service','Service dashboard','Svc dasbor',.83,5.30,'service','ClusterIP cold-dashboard meneruskan permintaan HTTP ke salah satu Pod dashboard yang menjadi endpoint Service.'),
      part('dashboard','Dashboard pengguna','Dashboard',6.24,5.30,'display','Tampilan data yang diperoleh lewat /status.json melalui Service dashboard dan Pod Nginx yang teramati.'),
      part('waiting','Menunggu penempatan','Pending',5.30,-5.35,'waiting','Pod yang sudah tercatat di klaster tetapi belum mendapat node.',{optional:true}),
    ],
    slots:{
      pc1:[[-7.75,.07],[-5.53,.07],[-3.33,.07],[-7.75,2.04],[-5.53,2.04],[-3.33,2.04]],
      pc2:[[2.65,.07],[4.88,.07],[7.11,.07],[2.65,2.04],[4.88,2.04],[7.11,2.04]],
      waiting:[[4.25,-4.95],[6.40,-4.95],[8.50,-4.95]],
    },
    routes:[
      ['s1','telemetry',['cold-01',[-4.8,-3.72]]],
      ['s2','telemetry',['cold-02',[-1.55,-3.72],[-4.8,-3.72]]],
      ['sensor-bus','telemetry',[[-4.8,-3.72],[-9.04,-3.72],[-9.04,-.66],[-1.37,-.66],'ingest']],
      ['history','telemetry',['ingest',[-1.37,1.88],'cold-disk']],
      ['reconcile','control',['deployment','scheduler','k3s-api']],
      ['cluster','control',['k3s-api','agent']],
      ['ingest-api','proxy',['ingest-service',[.45,3.08],[.45,.40],'ingest']],
      ['api','api',['dashboard','service']],
    ],
  },
  m2: {
    nodes:[
      {id:'pc3',title:'PC3 · Control plane',short:'PC3 · Cloud',x:-5.19,z:.40,w:7.25,d:6.48,
        detail:'Menjalankan API Kubernetes dan CloudCore yang bertukar status serta metadata Pod dengan EdgeCore.'},
      {id:'pc4',title:'PC4 · Edge node',short:'PC4 · Edge',x:4.48,z:.40,w:9.10,d:6.48,
        detail:'Menjalankan EdgeCore dan Pod gateway-wokwi. Penandaan NotReady dari sisi PC3 dapat terjadi saat layanan lokal masih bisa diakses.'},
    ],
    parts:[
      part('node-01','node-01','node-01',3.54,-5.31,'sensor',MQTT_DETAIL),
      part('node-02','node-02','node-02',6.80,-5.31,'sensor',MQTT_DETAIL),
      part('cloud-api','API Kubernetes','API K8s',-6.87,.46,'control','Menyimpan konfigurasi dan status node serta workload yang dilaporkan melalui CloudCore.'),
      part('cloudcore','CloudCore','CloudCore',-3.45,.46,'control','Menghubungkan control plane dengan EdgeCore melalui TCP 10000.'),
      part('edgecore','EdgeCore','EdgeCore',1.54,.46,'control','Menjalankan dan memantau workload di PC4 dengan runtime lokal.'),
      part('gateway','Pod gateway-wokwi','Pod gateway',5.84,-1.08,'gateway','Satu Pod yang menjalankan dua kontainer, yaitu Mosquitto dan kolektor.'),
      part('mosquitto','Mosquitto','Broker',4.11,.53,'ingest','Menerima publikasi MQTT dari sensor di PC4. Probe memeriksa apakah port broker dapat dihubungi.'),
      part('collector','Kolektor MQTT','Kolektor',7.39,.53,'pod','Berlangganan ke broker, menulis riwayat, dan menyediakan endpoint status lokal.'),
      part('edge-disk','Riwayat lokal','Disk',3.70,2.60,'disk','Kolektor menyimpan riwayat JSONL dan pembacaan terakhir pada penyimpanan lokal PC4.'),
      part('edge-api','API lokal PC4','API lokal',7.39,2.63,'service','Endpoint status lokal PC4 pada port 8085. Web memeriksa langsung respons HTTP dan isi pembacaan.'),
      part('dashboard','Pratinjau status','Pratinjau',.80,5.04,'display','Tampilan pembacaan dari respons API lokal PC4.'),
    ],
    routes:[
      ['s1','telemetry',['node-01',[3.54,-3.73],[4.11,-3.73]]],
      ['s2','telemetry',['node-02',[6.80,-3.73],[4.11,-3.73]]],
      ['sensor-bus','telemetry',[[4.11,-3.73],'mosquitto']],
      ['cloud-api','control',['cloud-api','cloudcore']],
      ['cluster','control',['cloudcore','edgecore']],
      ['edge-pod','control',['edgecore',[3.12,.46]]],
      ['mqtt-local','telemetry',['mosquitto','collector']],
      ['history','telemetry',[[6.65,.95],[6.65,1.94],[3.70,1.94],'edge-disk']],
      ['collector-api','api',['collector','edge-api']],
      ['api','api',['edge-api',[7.39,4.16],[.80,4.16],'dashboard']],
    ],
  },
};
