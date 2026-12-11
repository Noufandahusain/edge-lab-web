# Edge Lab Proxmox

Dashboard privat berbasis Proxmox untuk Modul 1 K3s (PC1–PC2) dan Modul 2 KubeEdge (PC3–PC4). Repositori ini berisi kode aplikasi. Tombol pengujian memerlukan instalasi dengan VM lab dan akses Tailscale milik operator.

## Menjalankan demo

- Pilih modul, seret untuk memutar diagram, dan klik komponen untuk melihat perannya. Setiap kotak Pod dashboard mewakili satu Pod yang tercatat di API Kubernetes. Jalur hijau menunjukkan telemetri, ungu menunjukkan pengelolaan, dan biru menunjukkan akses HTTP.
- Pada Modul 1, pratinjau dashboard membaca respons dari ClusterIP. Header `X-Dashboard-Pod` menandai Pod Nginx yang melayani probe terakhir. Pada Modul 2, pratinjau membaca API lokal PC4 dan diagram menampilkan Mosquitto serta kolektor di dalam satu Pod.
- Modul 1 mendukung perubahan replika ke 2, 3, atau 4, penghapusan satu Pod dashboard, dan uji gangguan PC2. Saat ada replika dashboard Ready di PC2, klik **Uji failover PC2** untuk melihat Pod pengganti di PC1. Saat PC2 kosong, klik **Hentikan agent PC2** untuk melihat status node dan memeriksa akses dashboard di PC1. Klik **Pulihkan PC2** untuk menyalakan kembali agent.
- Modul 2 mendukung isolasi PC4 dari PC3, pemeriksaan otonomi lokal, dan jeda publikasi Node-02 selama 30 detik. Slider pada Node-02 mengatur jarak ke permukaan. Tinggi air merupakan hasil perhitungan dari jarak.
- Gunakan tombol pemulihan untuk menghentikan uji gangguan lebih awal. Pada Modul 2, aturan isolasi tetap aktif setelah verifikasi dan saat browser ditutup. Klik **Pulihkan koneksi PC4** untuk melepas aturan dan menunggu PC4 kembali Ready. **Reset Demo** juga membuka koneksi saat mengembalikan kondisi awal.

## Simulasi server dan Wokwi

Layanan `edge-lab-web.service` berjalan di Proxmox dan mengirim sampel sintetis secara berkala. Modul 1 memakai penerima HTTP asli. Modul 2 memakai listener MQTT asli di PC4. Proses dan respons klaster berasal dari VM lab yang berjalan.

Dashboard menandai sumber dari nomor urut dan ID boot yang dicadangkan. Pada data mentah Modul 1, sampel server memakai `seq` mulai dari 1.000.000.000. Modul 2 memakai ID boot `0xed6e0001` dan `0xed6e0002`. Format pesan MQTT mempertahankan `source: "wokwi"` sesuai kontrak kolektor dari modul.

Untuk memakai simulator Wokwi asli, matikan **Simulasi server** pada modul yang akan dipakai. Jalankan tunnel HTTP dari PC1 atau tunnel MQTT dari PC4 sesuai modul, lalu isi alamat dan port tunnel pada sketch Wokwi untuk kedua sensor. Wokwi CLI juga dapat menjalankan firmware ESP32 terkompilasi dari terminal dengan `wokwi.toml`, diagram, dan `WOKWI_CLI_TOKEN`. Sesi cloud dan kuotanya mengikuti paket Wokwi. [Cara menjalankan Wokwi CLI](https://docs.wokwi.com/wokwi-ci/cli-usage) · [Batas simulasi](https://docs.wokwi.com/wokwi-ci/getting-started).

## Menyiapkan instalasi

1. Siapkan workload praktikum pada VM. Modul K3s membaca namespace `cold-storage` dari PC1 dan mengendalikan `k3s-agent` pada PC2. Modul KubeEdge membaca CloudCore pada PC3 dan memakai API lokal serta MQTT pada PC4.
2. Jalankan `npm ci` dan `npm run build`. Salin `server.py` dan direktori `public` ke `/opt/edge-lab-web`. Buat pengguna sistem `edge-lab` untuk unit `deploy/edge-lab-web.service`.
3. Di masing-masing VM, pasang `deploy/guest.py` sebagai `/usr/local/libexec/edge-lab-guest` dan `deploy/guest-ssh` sebagai `/usr/local/libexec/edge-lab-ssh`. Jadikan keduanya milik root dan dapat dieksekusi. Gunakan kunci SSH khusus dashboard dengan opsi `restrict,command="/usr/local/libexec/edge-lab-ssh pc1"` pada entri `authorized_keys` akun `ubuntu`. Sesuaikan nama `pc1`, `pc2`, `pc3`, atau `pc4` per VM. Tetapkan izin sudo tanpa sandi hanya untuk helper guest dengan nama node terkait.
4. Pada host, simpan kunci privat dashboard sebagai `/var/lib/edge-lab-web/lab_ed25519` dan kunci ingest Modul 1 sebagai `/var/lib/edge-lab-web/cold-key`, keduanya dengan mode 0600 dan pemilik `edge-lab`. Buat `/etc/edge-lab-web/known_hosts` berisi kunci host SSH dari setiap VM yang sudah diverifikasi.
5. Buat `/etc/edge-lab-web/dashboard.env` seperti contoh berikut. Ganti semua alamat contoh dengan alamat instalasi. Gunakan nama login akun Tailscale pemilik untuk `EDGE_OWNER` dan IP Tailscale host untuk `EDGE_BIND`.

```ini
EDGE_BIND=100.64.0.10
EDGE_PORT=8765
EDGE_ORIGIN=http://100.64.0.10:8765
EDGE_OWNER=operator@example.com
EDGE_PC1=192.0.2.11
EDGE_PC2=192.0.2.12
EDGE_PC3=192.0.2.13
EDGE_PC4=192.0.2.14
```

Untuk Modul 2, isi `/etc/edge-lab-web/pc3-host` di PC4 dengan alamat IPv4 PC3 dan `/etc/edge-lab-web/mqtt-topic` dengan prefiks topik kolektor MQTT. Letakkan masing-masing nilai pada satu baris dalam berkas milik root.

Pasang unit systemd di `/etc/systemd/system/edge-lab-web.service`, jalankan `sudo systemctl daemon-reload`, lalu `sudo systemctl enable --now edge-lab-web`. Dari perangkat akun Tailscale yang diizinkan, buka alamat `EDGE_ORIGIN` dan pilih modul. Status klaster dan hasil pengujian berasal dari VM instalasi tersebut.
