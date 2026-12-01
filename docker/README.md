# Leaf Bot'u sunucuda çalıştırma (Docker)

## Tek komutla kurulum

Ubuntu (22.04 ve sonrası) ya da Debian (12 ve sonrası) bir sunucuda, en az 2 GB bellekle (4 GB önerilir). Sunucu boş
olabilir ya da Dokploy, Coolify gibi bir panel çalıştırıyor olabilir (bkz. "Panelin olduğu sunucuda"):

```bash
curl -fsSL https://raw.githubusercontent.com/esmworks/leafbot/main/docker/install.sh | sudo bash -s -- --lang tr
```

Komut bir terminalden ve seçeneksiz çalıştırılınca önce nereye kurulacağını sorar: makinede bulduğu Dokploy ya da
Coolify paneline (bkz. "Panele kurulum"), panelsiz Docker'a ya da Docker'sız doğrudan sunucuya (bkz. "Docker'sız
kurulum"). Cevap verecek kimse yoksa (cloud-init, `--yes`) Docker'a kurar. `--docker`, `--native`, `--dokploy` ya da
`--coolify` soruyu atlar. Kurulu bir sunucu sormadan kendi kurulduğu yerde güncellenir.

Docker'a kurarken `install.sh` sırasıyla:

1. En son sürümü `/opt/leafbot` altına indirir ve işin geri kalanını o sürümün kendi betiğine bırakır.
2. Docker'ı kurar (26 ya da sonrası gerekir).
3. `docker/.env` dosyasını rastgele parola ve anahtarlarla doldurur; yeniden çalıştırınca bunlar değişmez.
4. `apparmor.sh` ile AppArmor'u ayarlar (bkz. "AppArmor").
5. Hazır imajları indirir; o sürümün imajı yoksa sunucuda derler (10–20 dakika, 4 GB'tan az bellekte yarıda
   kalabilir).
6. Kapsayıcıları `compose.yml` ile `compose.vps.yml` birlikte başlatır. İkincisi Caddy'yi ekler; Caddy 80 ve 443
   numaralı bağlantı noktalarında dinler ve Let's Encrypt sertifikasını kendisi alıp yeniler. Bu portları başka
   bir program kullanıyorsa Caddy başlatılmaz (bkz. "Panelin olduğu sunucuda").
7. `firewall.sh` kurallarını uygular ve her açılışta ve Docker her yeniden başladığında yeniden uygulayan
   `leafbot-firewall` systemd servisini kurar. Caddy varsa ve `ufw` açıksa 80 ve 443'e izin verir.
8. Adresi ve erişim anahtarını yazar.

Alan adı verilmezse sunucunun genel IP adresinden bir ad kullanılır: `203.0.113.7` için `203-0-113-7.sslip.io`. Kurulu
bir sunucu güncellemede adını korur. Kendi alan adınız varsa önce DNS kaydını sunucuya yönlendirin, sonra
`--domain bot.example.com` verin. Sağlayıcının güvenlik duvarında 80 ve 443 açık olmalıdır.

| Seçenek                | Anlamı                                                                   |
| ---------------------- | ------------------------------------------------------------------------ |
| `--domain AD`          | Sunucunun alan adı                                                       |
| `--version vX.Y.Z`     | Kurulacak sürüm (varsayılan: en son sürüm)                               |
| `--computer`           | Botların bilgisayarını açar (8 GB önerilir); `--no-computer` kapatır     |
| `--no-web`             | Caddy'siz, web sayfasız kurar; `--web` Caddy'yi açar                     |
| `--native`             | Docker'sız kurar (bkz. "Docker'sız kurulum"); `--docker` Docker'la kurar |
| `--dokploy`            | Dokploy paneline uygulama olarak kurar (bkz. "Panele kurulum")           |
| `--coolify`            | Coolify paneline uygulama olarak kurar (bkz. "Panele kurulum")           |
| `--project AD`         | Panelde kurulacak proje; yoksa oluşturulur (varsayılan: `Leaf Bot`)      |
| `--app AD`             | Paneldeki uygulamanın adı (varsayılan: `Leaf Bot`)                       |
| `--access-key ANAHTAR` | Erişim anahtarını siz seçin (en az 24 karakter: harf, rakam, `- _ . ~`)  |
| `--dir KLASÖR`         | Kurulum klasörü (varsayılan: `/opt/leafbot`)                             |
| `--lang tr`            | İletiler Türkçe                                                          |

Kurulumdan sonra aynı betik `leafbot` komutuyla çalışır:

```bash
sudo leafbot update        # en son sürüme günceller; ayarlar ve veriler kalır
sudo leafbot status        # kapsayıcılar ve sunucunun yanıtı
sudo leafbot logs [servis] # kayıtlar (leafbot, caddy, db, computer)
sudo leafbot access-key    # erişim anahtarı
sudo leafbot login         # Leaf Bot hesabınıza girip sunucuyu hesaba bağlar
sudo leafbot phone         # telefon uygulamasını ya da Chrome eklentisini bağlayan QR kod
sudo leafbot compose ...   # bu kurulumun dosyalarıyla docker compose
sudo leafbot rollback      # güncellemeden önce alınan son yedeği ve o sürümü geri koyar
sudo leafbot export [DOSYA] # sunucuyu başka makineye taşımak için dışa aktarır
sudo leafbot import DOSYA  # dışa aktarılan sunucuyu bu kuruluma alır
```

`sudo leafbot login`, masaüstü uygulamasının ilk açılışta yaptığı girişi terminalde yapar: e-posta adresinizi sorar,
o adrese bir kod gönderir, kodu (hesabın adı yoksa adınızı da) sorar, sunucuyu hesabınıza bağlar ve sunucuyu yeniden
başlatır (durdurulmuş bir sunucu bağlanır ama durmuş kalır). Ardından hesapta sunucunun sahibi sizsiniz; sunucuya telefondan ve www.leafbot.app/bots adresinden, port
açmadan ve sunucuya ayrı bir adres vermeden ulaşırsınız. Gelen kod yanlışsa yeniden yazılır; boş bırakıp Enter'a
basmak yeni bir kod gönderir.

### Masaüstü uygulamasının kurulum botu

Masaüstü uygulamasındaki "Sunucu kurulumu" botu bu betiği sunucuya SSH ile bağlanıp çalıştırır. SSH girişi sohbetteki
bir kartta alınır ve uygulamanın kasasında şifreli saklanır; yapay zekâ onu görmez. Sunucuda bir şey değiştiren her
adım ayrı bir onay kartı açar. Bot betiğin şu komutlarını kullanır; elle de çalıştırılabilirler:

```bash
sudo bash install.sh detect                    # yalnızca okur ve tek satır JSON yazar
sudo bash install.sh panel-projects --dokploy  # panelin API anahtarını oluşturur, projeleri JSON yazar (ya da --coolify)
sudo bash install.sh grant-access 'ssh-ed25519 AAAA… leafbot-desktop'
```

- `detect` sistemi ve sürümünü, belleği, işlemciyi, boş diski, Docker'ı, bulunan panelleri, 80 ve 443'ün dolu olup
  olmadığını ve `/opt/leafbot*` altındaki kurulumları yazar; bot sorularını buna göre sorar.
- `panel-projects` panelin anahtarını kurulumun kullanacağı yere kaydeder; ardından gelen panel kurulumu onu kullanır.
- `grant-access` kurulumdan sonra çalışır. `leafbot-admin` kullanıcısını parolasız açar, anahtarı onun
  `~/.ssh/authorized_keys` dosyasına `command="/usr/local/bin/leafbot-admin-ssh",restrict` ile koyar ve
  `/etc/sudoers.d/leafbot-admin-<proje>` dosyasına yalnızca o kurulumun `leafbot status`, `update`, `restart`, `logs`
  ve `detect` komutlarını yazar (dosya `visudo -c` ile denenir). Uygulama bu anahtarla bağlanabildiğini gördükten
  sonra root girişini kasasından siler. Erişimi geri almak için anahtarın satırını `authorized_keys`'ten ve sudoers
  dosyasını silin.

### Hesaptan kurulum kodu ile

www.leafbot.app'te hesabınızın "Sunucu ekle" sayfası, aynı kurulum komutunu bir kurulum koduyla verir:

```bash
{ echo LEAFBOT_INSTALL_CODE=ABCDE-FGHJK-LMNPQ-RSTUV; curl -fsSL https://raw.githubusercontent.com/esmworks/leafbot/main/docker/install.sh; } | sudo bash -s
```

Kurulum bittiğinde sunucu kodu kullanıp kendiliğinden o hesaba bağlanır; e-posta ya da kod sorulmaz ve hesap
sayfası yeni sunucuyu gösterir. Kod 15 dakika geçerlidir ve bir kez kullanılır. Kod komut satırına argüman ya da sudo
değişkeni olarak yazılmaz, çünkü sudo kaydı ve `ps` ikisini de gösterir; betikten önceki satır onu betiği çalıştıran
kabuğa verir. Süresi dolmuş ya da geçersiz bir kod kurulumu durdurmaz; sunucu kurulur ve `sudo leafbot login` ile
bağlanır. Kurulu bir sunucu da aynı yolla bağlanabilir; gömülü veritabanını aynı anda tek süreç açabildiği için
sunucu bu sırada durur: `sudo leafbot compose stop leafbot`, `echo KOD | sudo leafbot compose run --rm --no-deps -T
leafbot node dist/index.mjs login --code`, ardından `sudo leafbot restart`.

`update` seçenek alır: `sudo leafbot update --computer` botların bilgisayarını sonradan açar.

### Panele kurulum (Dokploy, Coolify)

Makinede Dokploy ya da Coolify çalışıyorsa betik Leaf Bot'u o panele, panelin yönettiği bir uygulama olarak kurabilir.
Sorudan panel seçilince (ya da `--dokploy` / `--coolify` ile) sırasıyla:

1. Panelin API'si için bir anahtar oluşturur: Dokploy'da sahibin hesabına, panelin kendi veritabanına; Coolify'da
   kök kullanıcıya, Coolify'ın kendi koduyla (API kapalıysa açar). Anahtar API'yi açmazsa siler ve panelde bir anahtar
   oluşturup yapıştırmanızı ister (Dokploy: Settings > Profile > API/CLI; Coolify: Keys & Tokens > API tokens, `root`
   yetkisiyle). Anahtar yalnızca root'un okuyabildiği `/opt/leafbot/docker/.env` içinde `LEAFBOT_PANEL_KEY` olarak
   kalır.
2. Paneldeki projeleri listeler: birini seçersiniz ya da yeni projenin adını yazarsınız. Sonra uygulamanın adını ve
   web sayfası için bir alan adı sorar; alan adı boş kalırsa web sayfası olmaz, sunucuya Leaf Bot hesabınızdan
   ulaşırsınız.
3. Uygulamayı oluşturur: kaynak bu depo, dosya `docker/compose.yml`. Sürümün hazır imajları varsa Dokploy
   derlemez, imajları indirir (`compose.images.yml`); uygulama `main` dalından yayınlanır ve `LEAFBOT_VERSION`
   boş kalır, yani paneldeki Deploy her seferinde en son sürümün imajını indirir. `--version` verilmişse
   uygulama o sürümün etiketinde ve imajında kalır. Coolify şimdilik her yayında derler (10–20 dakika) ve
   kurulan sürümün etiketinden yayınlanır.
4. Ortam değişkenlerini yazar: erişim anahtarı ve öteki gizli değerler, makinedeki başka kurulumların kullanmadığı
   bir port ve köprü, `LEAFBOT_APPARMOR`, kapsayıcıların boyutları; alan adı varsa `LEAFBOT_PUBLIC_URL`,
   `COMPOSE_PROFILES=gateway` ve alan adı `gateway` servisinin `4319` portuna bağlanır (bkz. "Dokploy ve benzeri
   paneller"). Sertifikayı panel alır.
5. Yayınlar ve bitmesini bekler; sonra botların ağının beklenen köprüde olduğuna bakar. Panel ağın ayarını
   değiştirmişse güvenlik duvarı o ağı tutamayacağı için uygulamayı durdurur ve kurulumu bitirmez.
6. Güvenlik duvarı servisini (`leafbot-firewall-<uygulama>`) kurar, kurulum kodu varsa sunucuyu hesabınıza bağlar.

Yarıda kalan bir kurulum yeniden çalıştırılınca aynı anahtar ve uygulamayla devam eder; ikinci bir uygulama
oluşturmaz. Yeni sürüm için Dokploy'da Deploy'a basmak yeter; `sudo leafbot update` de panelden yayınlar
(Coolify'da ve `--version` ile sabitlenmiş bir uygulamada yeni sürümün etiketini uygulamaya yazarak). Betiğin yazdığı
değişkenler (anahtarlar, port, köprü, boyutlar, adres) her çalışmada `/opt/leafbot/docker/.env`'den yeniden yazılır;
panelde eklediğiniz başka değişkenler (ör. `WEB_SEARCH_URL`) kalır. `leafbot status`, `logs`, `restart`, `login` ve
`phone` panelin kapsayıcılarıyla çalışır; `compose`, `rollback`, `export` ve `import` panelde yoktur: yedek ve geri
dönüş için panelin birim yedeklerini ya da uygulamadaki şifreli tam yedeği kullanın.

Her klasörde bir kurulum olur. Aynı makineye ikinci bir sunucu kurmak için başka bir klasör verin
(`--dir /opt/leafbot2`); `leafbot` komutu en son kurulanın klasörünü çalıştırır, öteki için
`sudo bash /opt/leafbot/docker/install.sh --dir /opt/leafbot status` gibi kullanın.

Dokploy (0.31) ve Coolify (4.x) desteği panellerin kaynak koduna göre yazıldı ve sahte bir API'yle denendi; henüz
gerçek bir panelde denenmedi.

### Panelin olduğu sunucuda

Dokploy, Coolify ya da bir web sunucusu (nginx, Apache) 80 ve 443 numaralı bağlantı noktalarını kullanıyorsa ve
Docker'a kurulursa aynı komut (hesaptan kurulum koduyla olanı da) Leaf Bot'u o programın yanına, ona dokunmadan
kurar:

- Caddy başlatılmaz ve sunucunun web sayfası olmaz. Uygulama, telefon ve www.leafbot.app/bots sunucuya Leaf Bot
  hesabı üzerinden ulaşır; bunun için port açılmaz, alan adı da gerekmez. Bu yüzden `--domain` bu durumda kurulumu
  durdurur; alan adını panelden bağlamak için bkz. "Dokploy ve benzeri paneller".
- Sunucu daha önce hiç başlamadıysa, makinedeki başka kurulumların kullanmadığı bir port (`127.0.0.1:4319`, doluysa
  4329, 4339, …) ve köprü (`leafbot0`, doluysa `leafbot1`, …) seçer ve bunları `docker/.env`'e yazar. Panelden
  kurulmuş başka Leaf Bot sunucuları olan bir makinede de böyle çakışmaz.
- Makinede 3478'de dinleyen bir TURN sunucusu (coturn) varsa güvenlik duvarı botların kapsayıcılarına onun portlarını
  açar (`udp/3478 tcp/3478 udp/49152:65535`); yoksa sunucu TURN'e ulaşamaz ve tarayıcılar ona bağlanamaz. Değer
  `docker/.env` içinde `LEAFBOT_HOST_PORTS` olarak saklanır; coturn başka bir aralık kullanıyorsa onu yazıp
  `sudo leafbot update` çalıştırın.
- Güvenlik duvarı servisi `leafbot-firewall`'dır; `COMPOSE_PROJECT_NAME` verilmiş bir kurulumunki
  `leafbot-firewall-<proje>`'dir, böylece aynı makinedeki iki kurulum birbirinin servisini ezmez.
- Kurulum klasörü `/opt/leafbot`'tur ve panel bu kurulumu görmez; güncelleme panelden değil `sudo leafbot update` ile
  yapılır.

Seçim `docker/.env` içinde `LEAFBOT_EDGE` (`caddy` ya da `none`) olarak saklanır ve güncellemelerde korunur. Portlara
bakmadan seçmek için `--no-web` ya da `--web` verin; `--web` portlar doluyken kurulumu durdurur. Bu seçenekleri
yalnızca onları tanıyan sürümler kabul eder; daha eski bir `--version` ile vermeyin.

### Docker'sız kurulum

Yalnızca Leaf Bot'un çalıştığı küçük bir sunucuda Docker ve imajları gereksiz bellek ve bakım demektir. `--native`
ile sunucu Docker'sız kurulur:

```bash
curl -fsSL https://raw.githubusercontent.com/esmworks/leafbot/main/docker/install.sh | sudo bash -s -- --lang tr --native
```

- Sunucu, kendi `leafbot` kullanıcısıyla çalışan `leafbot.service` adlı bir systemd servisidir ve yalnızca
  `127.0.0.1`'de dinler. Veritabanı (PGlite) veri klasörüne gömülüdür: her şey `/var/lib/leafbot/data` altındadır.
- Sürümün dosyaları sürümle birlikte yayımlanan sunucu paketinden gelir; paket yoksa (bir dal kurarken) sunucuda
  derlenir. Node 22 nodejs.org'dan indirilir ve SHA-256 listesine göre denetlenir. Bunlar ve botların Chromium'u
  `/opt/leafbot/runtime` altındadır ve root'a aittir; servis yalnızca kendi klasörüne yazabilir.
- Güvenlik duvarı köprü yerine servisin kullanıcısına uygulanır (`leafbot-firewall`): özel ve yerel adreslere
  çıkamaz; makinenin kendisinde yalnızca ad sunucularına, kendi portuna ve kendi yardımcılarının dinlediği geçici
  portlara ulaşır.
- Web sayfası ve botların bilgisayarı yoktur: sunucuya Leaf Bot hesabınızdan ulaşırsınız; `--computer` ve `--domain`
  Docker ister.
- `status`, `logs`, `restart`, `login`, `phone`, `update`, `rollback`, `export` ve `import` aynı çalışır; `compose`
  yoktur. `sudo leafbot login` girişi yaparken sunucuyu kısa süre durdurur, çünkü gömülü veritabanını aynı anda tek
  süreç açabilir.

Seçim `docker/.env` içinde `LEAFBOT_RUNTIME` olarak saklanır ve yerinde değiştirilemez; Docker'lı bir sunucu
Docker'sıza (ya da tersi) "Sunucuyu taşıma"daki gibi taşınır.

### Güncellemeden önceki yedek ve geri dönüş

`sudo leafbot update` yeni sürümü indirdikten sonra sunucuyu durdurur ve verilerini, ayarlarını ve hangi sürümle
çalıştığını `/var/backups/leafbot/<proje>/` altına yedekler (Docker'da `data` birimi, veritabanı henüz taşınmadıysa
`db` birimi de; Docker'sızda veri klasörü). Yeni sürüm üç dakika içinde yanıt vermezse (başarısız bir veritabanı geçişi, açılmayan bir sunucu) ya da
güncelleme yedekten sonra herhangi bir yerde durursa yedek kendiliğinden geri konur: veriler, yeni sürüm onları
değiştirmiş olabileceği için yedekteki haliyle, sürüm de onları yazan sürümle. Yedek için diskte verinin boyutu
artı 512 MB yer gerekir; yoksa güncelleme sunucuyu durdurmadan durur.

Yeni sürüm çalışıyor ama bir sorun sonradan çıktıysa `sudo leafbot rollback` son yedeği elle geri koyar; o zamandan
beri sunucuda değişen her şey kaybolur, bu yüzden onay ister (`--yes` sormaz). En yeni üç yedek saklanır. Docker'sız
kurulumda geri konmadan önceki veri klasörü `data.failed` olarak bir sonraki geri dönüşe kadar kalır.

### PostgreSQL'den taşıma

Sunucu veritabanını veri klasöründe, gömülü olarak (PGlite) tutar; Docker'da da ayrı bir PostgreSQL kapsayıcısı
çalışmaz. Önceki sürümlerle kurulmuş bir sunucunun verisi `db` birimindeki PostgreSQL'dedir ve ilk açılışta bir kez
veri klasörüne taşınır:

- `sudo leafbot update` bunu kendisi yapar: eski veritabanını yalnızca bu açılış için başlatır (`postgres`
  profili), sunucu her tabloyu kopyalayıp iki taraf aynı mı diye satır satır karşılaştırır ve ancak öyleyse açılır.
  Büyük bir veritabanında bu birkaç dakika sürebilir; betik bekler. Sonra PostgreSQL kapsayıcısı kaldırılır, `db`
  birimi olduğu gibi kalır. Gerek kalmadığında `docker volume rm <proje>_db` ile silebilirsiniz.
- Güncellemeden önceki yedek `db` birimini de içerir; `sudo leafbot rollback` önceki sürümü PostgreSQL'iyle geri
  koyar. Taşımadan sonra yazılanlar o zaman PostgreSQL'de olmaz.
- Panelden kurulmuş bir sunucuda (Dokploy, Coolify) panel compose'u kendisi çalıştırır: yeni sürümü yayınlamadan önce
  ortam değişkenlerine `COMPOSE_PROFILES=postgres` ekleyin (`gateway` de varsa `COMPOSE_PROFILES=gateway,postgres`).
  Taşıma bittikten sonra (kayıtlarda "Veritabanı taşındı") `postgres`'i çıkarıp yeniden yayınlayın. Eklenmezse
  sunucu boş açılmak yerine durur ve kayıtlarda bunu söyler; veriler yerindedir. Ağ geçidi gibi sunucuyu bekleyen
  servisler taşıma bitene kadar açılmaz; taşıma 15 dakikadan uzun sürerse panel yayını başarısız gösterebilir, ama
  sunucu taşımayı sürdürür: "Veritabanı taşındı" kaydından sonra yeniden yayınlayın.
- Taşındığı, veri klasöründeki `db-moved` dosyasından bilinir; sunucu PostgreSQL'e bir daha bakmaz. Taşımadan sonra
  daha eski bir sürüm yayınlamak onu donmuş PostgreSQL verisiyle açar.
- Kendi PostgreSQL sunucunuzu kullanmak isterseniz `DATABASE_URL` verin; o zaman taşıma yapılmaz.

### Sunucuyu taşıma

`sudo leafbot export [DOSYA]` sunucuyu başka bir makineye taşımak için paketler, yeni makinede
`sudo leafbot import DOSYA` onu alır. Yeni makinede önce Leaf Bot kurulur (hesap bağlantısı gerekmez).

- Sunucu veri klasörünün tamamı olarak taşınır (`leafbot-export-*.tar.gz`); Docker'da bu, veri birimidir ve
  veritabanı PostgreSQL'den taşındıktan sonra onun içindedir. Hesap bağlantısı, Claude girişi ve botların
  tarayıcılarındaki girişler de gelir. Paketlerken sunucu (Docker'da bütün kapsayıcılar) kısa süre durur. Alındıktan
  sonra eski makinedeki sunucuyu kapatın (`sudo systemctl disable --now leafbot.service`, Docker'da
  `sudo leafbot compose stop`), çünkü ikisi aynı hesap bağlantısını kullanır. Paket aynı türden bir kuruluma alınır
  (Docker'lıdan Docker'lıya, Docker'sızdan Docker'sıza) ve alan sunucu en az paketin sürümünde olmalıdır; almadan
  önce mevcut veriler yedeklenir, sunucu açılmazsa kendiliğinden, sonra da `sudo leafbot rollback` ile geri konur.
  Dışarıdaki bir PostgreSQL'i (`DATABASE_URL`) kullanan ya da veritabanı henüz taşınmamış bir kuruluma paket
  alınmaz.
- Öbür türden bir kuruluma, dışarıdaki bir PostgreSQL'i kullanan ya da veritabanı henüz taşınmamış bir sunucudan
  ise uygulamadaki şifreli tam yedekle taşınır: dosya adını `.ybk` ile bitirin
  (`sudo leafbot export /root/leafbot.ybk`; şifresi bir kez gösterilir). Veritabanı, botların klasörleri ve şifre
  kasasının anahtarı gelir; Claude girişi, botların tarayıcılarındaki girişler ve hesap bağlantısı gelmez, aldıktan
  sonra `sudo leafbot login` çalıştırıp Claude'a ve sitelere yeniden girin.

### Sunucuyu oluştururken (cloud-init)

Hetzner, DigitalOcean, Vultr gibi sağlayıcılar sunucu oluşturma ekranında "Cloud config" ya da "User data" kutusu
verir. Oraya yapıştırılan metin kurulumu SSH'a hiç girmeden yapar:

```yaml
#cloud-config
runcmd:
  - curl -fsSL https://raw.githubusercontent.com/esmworks/leafbot/main/docker/install.sh | bash -s -- --lang tr --access-key UZUN-RASTGELE-BIR-ANAHTAR
```

Erişim anahtarını burada siz seçersiniz, çünkü betiğin çıktısı sunucuda bir kayıt dosyasına yazılır ve anahtar oraya
yazdırılmaz. Birkaç dakika sonra sunucu `https://<IP-adresi-tireli>.sslip.io` adresinde açılır. Kurulumun gidişi sunucuda
`/var/log/cloud-init-output.log` dosyasındadır.

### Ters vekil

Erişim anahtarı yalnızca sunucunun kendi bilgisayarından gelen isteklerde geçer. Ters vekilin arkasında bütün
istekler vekilin adresinden gelir; vekil tanıtılmazsa yönlendirme başlığı taşıyan her istek dışarıdan sayılır. Vekil
tanıtmak için vekil `LEAFBOT_PROXY_SECRET` değerini `X-Leafbot-Proxy` başlığında, kişinin adresini `X-Forwarded-For`
başlığında gönderir; sunucu `X-Forwarded-For`'a yalnızca bu sırla gelen isteklerde güvenir. Aynı bilgisayardaki bir
vekil sır göndermez ve yönlendirme başlığı da eklemezse, gelen her istek bu bilgisayardan sayılır ve erişim anahtarı
formu dışarıya açılır; bu yüzden vekile sırrı ve `X-Forwarded-For` başlığını mutlaka ekletin. `install.sh` bunu
kendisi ayarlar. Elle kurulan bir nginx için:

```nginx
proxy_set_header X-Leafbot-Proxy <LEAFBOT_PROXY_SECRET değeri>;
proxy_set_header X-Forwarded-For $remote_addr;
```

## Elle kurulum

```bash
cp docker/.env.example docker/.env      # değerleri doldurun
sudo ./docker/apparmor.sh --env docker/.env   # Linux ana makinede, bir kez; bkz. "AppArmor"
docker compose -f docker/compose.yml --env-file docker/.env up -d --build
sudo ./docker/firewall.sh               # Linux ana makinede, compose'dan sonra
```

Sunucu yalnızca ana makinenin `127.0.0.1:4319` adresinde dinler. Uzaktan erişim için bkz. "Uzaktan erişim".

Sunucuyu Leaf Bot hesabınıza bağlamak için `login` komutunu kapsayıcısında çalıştırın, sonra sunucuyu yeniden
başlatın:

```bash
docker compose -f docker/compose.yml --env-file docker/.env exec -e LANG=tr -e LEAFBOT_SERVER_NAME=bot.ornek.com leafbot node dist/index.mjs login
docker compose -f docker/compose.yml --env-file docker/.env restart leafbot
```

Komut sunucunun veri klasöründe (`LEAFBOT_DATA_DIR`) ve veritabanında çalışır, bu yüzden sunucu hiç başlamadan da
kullanılır. `LEAFBOT_SERVER_NAME` hesabın sunucuyu hangi adla listeleyeceğidir; verilmezse kapsayıcının kimliği
görünür. Gömülü veritabanıyla (`DATABASE_URL` yokken) çalışan bir sunucu önce durdurulmalıdır, çünkü o
veritabanını aynı anda tek bir süreç açabilir.

## Uzaktan erişim

Uygulama, telefon ve Chrome eklentisi sunucuya adresinden değil, Leaf Bot hesabı ve tünel üzerinden ulaşır; bunun
için sunucu hiçbir port açmaz, yalnızca `login` ile hesaba bağlanır. Aşağıdaki yollar sunucunun kendi web sayfasını
dışarıya açar; o sayfada erişim anahtarı geçmez, giriş Leaf Bot hesabına yönlendirir. Sunucunun genel bir adrese
yine de ihtiyacı olduğu yerler: Microsoft Teams'in mesajları gönderdiği adres ve bağlantıların (MCP, OAuth)
girişten döndüğü adres. Bunları kullanmıyorsanız aşağıdakilerin hiçbiri gerekmez.

Sunucuyu dışarıya açmanın üç yolu var; hiçbiri ana makinede bir port açmaz, ilk ikisi ters vekil de istemez.

**Cloudflare Tunnel** (herkese açık bir alan adıyla, HTTPS Cloudflare'den):

1. Cloudflare panelinde Zero Trust → Networks → Tunnels → Create a tunnel (Cloudflared) ile bir tünel açın ve
   jetonunu `.env` dosyasında `CLOUDFLARE_TUNNEL_TOKEN` değerine yazın.
2. Tünelin Public Hostname ayarına alan adınızı (ör. `bot.ornek.com`) ve servis olarak `http://leafbot:4319`
   yazın.
3. `.env` dosyasında `LEAFBOT_PUBLIC_URL=https://bot.ornek.com` ve `LEAFBOT_SECURE_COOKIES=1` yapın.
4. Vekili tanıtın (bkz. "Ters vekil"): `.env` dosyasında `LEAFBOT_PROXY_SECRET` boşsa
   `openssl rand -hex 32` ile doldurun. Cloudflare panelinde alan adınızın Rules → Transform Rules → Modify
   Request Header bölümünde bir kural açın: koşul `Hostname equals bot.ornek.com`, işlem "Set static",
   başlık `X-Leafbot-Proxy`, değer `LEAFBOT_PROXY_SECRET` değeri. Cloudflare kişinin adresini
   `X-Forwarded-For` başlığının sonuna kendisi yazar. Kural yoksa istekler dışarıdan sayılır ve erişim
   anahtarı geçmez.
5. `docker compose -f docker/compose.yml --env-file docker/.env --profile cloudflare up -d`

**Tailscale** (yalnız tailnet'inizdeki cihazlardan, `https://leafbot.<tailnet>.ts.net`):

1. Tailscale yönetim panelinde bir auth key oluşturup `.env` dosyasında `TAILSCALE_AUTHKEY` değerine yazın;
   tailnet'inizde HTTPS sertifikalarını açın (DNS → HTTPS Certificates).
2. `.env` dosyasında `LEAFBOT_PUBLIC_URL=https://leafbot.<tailnet>.ts.net` ve `LEAFBOT_SECURE_COOKIES=1` yapın.
3. `docker compose -f docker/compose.yml --env-file docker/.env --profile tailscale up -d`

Tailscale'in `serve` özelliği isteğe kendi başlığını ekleyemez, bu yüzden `X-Leafbot-Proxy` gönderilmez ve
tailnet'ten gelen istekler dışarıdan sayılır.

Tünel kapsayıcıları sunucuya yalnızca kendi iç ağlarından (`edge`) ulaşır; sunucuya oradan dışarıya yeni bir yol
açılmaz.

**Kendi ters vekiliniz** (Caddy, nginx): önüne TLS veren vekili koyun, `LEAFBOT_ALLOWED_HOSTS` değerine alan adını,
`LEAFBOT_SECURE_COOKIES=1` yazın.

## Uygulamaya giriş

Herkes kendi Leaf Bot hesabıyla girer (e-posta kodu, Google ya da Apple). Sunucuyu `login` ile hesabınıza
bağladıktan sonra www.leafbot.app/bots/ sayfası sunucuyu listeler ve tünel üzerinden açar. Başkalarını Ayarlar →
Kişiler'den e-postayla davet edin; daha önce şifreyle giren biri, kendisi için açılan davetle aynı kişi olarak
devam eder.

Telefon uygulamasını ya da Chrome eklentisini bağlamak için sunucuda şunu çalıştırıp QR kodu okutun ya da kodu
yazın; kod iki dakika, bir kez geçer:

```bash
docker compose -f docker/compose.yml --env-file docker/.env exec -e LANG=tr leafbot node dist/index.mjs phone
```

Aynı kod, oturumu açık bir cihazda Ayarlar → Bağlantı → Başka bir cihaz bağla'dan da alınır.

`.env` dosyasındaki `LEAFBOT_ACCESS_KEY` yalnızca sunucunun kendi bilgisayarından gelen isteklerde ve oradaki
betiklerde geçer; giriş sayfası onu sormaz.

## Claude girişi

Claude'u uygulamadan bağlayın: ilk açılıştaki kurulumda ya da sonra Ayarlar → Bağlantı → Claude
bölümünde iki yol vardır:

- **Claude aboneliği:** Claude Code kurulu herhangi bir bilgisayarda `claude setup-token` çalıştırın,
  tarayıcıda giriş yapın ve çıkan belirteci (`sk-ant-oat…`) yapıştırın.
- **Anthropic API anahtarı:** console.anthropic.com'dan alınan anahtar; her istek ayrıca ücretlendirilir.

"Kaydet ve dene" belirteci ya da anahtarı tek bir kısa istekle dener. Değer, kasa ile aynı anahtarla
(`/data/vault.key`) şifrelenip veritabanında saklanır; uygulama yalnızca son dört karakterini gösterir.
Claude, botun çalıştırdığı komutların ortamından bu değişkenleri siler; bot belirteci okuyamaz.

Sunucunun ortamındaki `ANTHROPIC_API_KEY` kullanılmaz: kullandıkça ödemeye geçiş yalnızca uygulamadan
seçilerek olur.

Kapsayıcının içinde Claude Code ile giriş de hâlâ çalışır; uygulamada bir belirteç ya da anahtar
kayıtlıysa o kullanılır:

```bash
docker compose -f docker/compose.yml --env-file docker/.env exec -it leafbot sh -c \
  'exec $(find node_modules/.pnpm -path "*claude-agent-sdk-linux*/claude" -type f | head -1) auth login'
```

## Kapsayıcının sınırları

- Root olmayan kullanıcı (uid 10001), salt okunur kök dosya sistemi; yazılabilir yalnızca `/data` ve `tmpfs`.
- Bütün yetkiler kapalı (`cap_drop: ALL`), `no-new-privileges`, bellek, işlemci ve süreç sınırı.
- Veritabanı yalnızca iç ağda; internete çıkamaz ve ana makineye açılmaz.
- `firewall.sh`: kapsayıcıdan ev/ofis ağına, bulut gizli adreslerine ve IPv6 yerel adreslere çıkış kapalı.
  Ana makinenin kendisine de (köprünün ağ geçidi, ana makinenin yerel ya da genel adresi) yalnızca ana
  makinenin açtığı bağlantıların yanıtları gelir: ana makinede `0.0.0.0` üzerinde dinleyen bir servis
  (Ollama, veritabanı, yönetim paneli) botlara kapalıdır. Kapsayıcılar adları Docker'ın kendi çözücüsüyle
  (`127.0.0.11`) çözer, bunun için ana makinede açık bir port gerekmez. Bir botun ana makinedeki bir
  servise gerçekten ulaşması gerekiyorsa o servisi bir Docker ağına koyun; kuralı gevşetmeyin.

## Kaynak sınırları

Kurulum betiği kapsayıcıların bellek, işlemci ve süreç sınırlarını makineye göre `docker/.env`'ye yazar ve her
kurulum ya da güncellemede yeniden hesaplar; daha büyük bir makineye taşınan sunucu onunla birlikte büyür.

- Bir gigabayt sistem, Docker ve Caddy için kalır. Sunucu (`leafbot`, veritabanı içinde çalışır) kalanın hepsini alır; botların
  bilgisayarı açıksa kalanın yarısını sunucu, yarısını `computer` kapsayıcısı alır.
- Sunucu, kendi bellek sınırından aynı anda kaç bot turu çalıştıracağını hesaplar: yaklaşık 768 MB kendi payı,
  her tur için 600 MB, en az 3, en çok 16. Küçük bir sunucuda tur başına tahmin, kalan belleğin üçte birine
  (en az 256 MB) iner; 2 GB'lık bir sunucu bellek yettikçe 3 tur çalıştırır, 8 GB'lık bir sunucu (masaüstleri
  kapalı) 10 tur. Kişinin kendi bilgisayarında bu sayı 3'tür.
- Aynı anda açık tarayıcı sayısı, her birine bir tarayıcıyla sığan tur sayısıdır (tarayıcı başına yaklaşık
  350 MB; en az 2, en çok tur sayısı kadar): 8 GB'lık bir sunucuda 6. Sınır dolunca en uzun süredir
  kullanılmayan boştaki tarayıcı kapanır.
- Sınır, sunucunun gerçekten bağlı olduğu cgroup'tan okunur: kapsayıcının `mem_limit`'i ya da Docker'sız
  kurulumda servisin `MemoryMax`'ı (belleğin %80'i).
- **Bellek kapısı:** Linux sunucuda, bellekte yeni bir tura yer yoksa tur kuyrukta bekler ve sohbette
  "Sunucunun belleğini bekliyor" yazar. Hiçbir tur ya da konuşma özetlemesi çalışmıyorsa ilk tur her durumda
  başlar. Kapı belleğin yüzde beşini (en az 128 MB) boş bırakır, son 90 saniyede başlayan turları henüz
  büyümemiş sayıp yer ayırır (biten ya da başlamayan turun yeri hemen geri verilir) ve çekilebilir dosya
  önbelleğini boş sayar.
- Masaüstü sayısı `computer` kapsayıcısının belleğinden gelir: her gigabayta bir masaüstü, en çok 16.
- Ayarlar → Kullanım'daki "aynı anda" seçimi, bellek kapısı açıkken 16'ya, kapalıyken 10'a kadar gider.

Değerleri elle vermek için `docker/.env`'ye `LEAFBOT_SIZING=manual` yazın; betik o zaman aşağıdakilere
dokunmaz. Sunucuyu ayarlayan değerler kendi başına da verilebilir; verilmeyen makineden hesaplanır.

| Değişken                                                                 | Ne yapar                                                        |
| ------------------------------------------------------------------------ | --------------------------------------------------------------- |
| `LEAFBOT_SERVER_MEM`, `LEAFBOT_SERVER_CPUS`, `LEAFBOT_SERVER_PIDS`       | Sunucu kapsayıcısının bellek (`3072m`), işlemci ve süreç sınırı |
| `LEAFBOT_COMPUTER_MEM`, `LEAFBOT_COMPUTER_CPUS`, `LEAFBOT_COMPUTER_PIDS` | Botların bilgisayarının bellek, işlemci ve süreç sınırı         |
| `LEAFBOT_COMPUTER_MAX`                                                   | Aynı anda açık masaüstü sayısı                                  |
| `LEAFBOT_MAX_TURNS`                                                      | Aynı anda çalışan bot turu                                      |
| `LEAFBOT_MAX_BROWSERS`                                                   | Aynı anda açık tarayıcı                                         |
| `LEAFBOT_TURN_MEMORY_MB`                                                 | Bir turun bellek tahmini (varsayılan 600)                       |
| `LEAFBOT_MEMORY_GATE`                                                    | `0` bellek kapısını kapatır                                     |

Docker'sız kurulumda (`--native`) kapsayıcı yoktur; sunucu servisin sınırına bakar, son dört değişken aynı işi
görür ve servisin süreç sınırı (`TasksMax`) da bellekten hesaplanır.

## Kişi başında değilken

Rutinlerin ve başka botların başlattığı turlarda açılan izin kartı ve soru, `LEAFBOT_UNATTENDED_HOURS` saat
(varsayılan 12, en çok 576) içinde yanıtlanmazsa reddedilir; bot bunu bilerek işine devam eder. Kişinin kendi
yazdığı mesajla başlayan turlarda kart süresiz bekler.

## Botların tarayıcısı

Her bot web sitelerinde iş yapmak için kendi tarayıcısını kullanır. İmajda Chromium kuruludur
(`LEAFBOT_BROWSER=/usr/bin/chromium`). Her botun ayrı bir profili `/data/browsers/<bot>` altında durur;
girişler ve çerezler orada kalır, botlar birbirinin profilini görmez.

- Tarayıcı ilk kullanımda açılır; kimse izlemiyorsa ve bot 15 dakika kullanmazsa kapanır. Aynı anda en çok
  `LEAFBOT_MAX_BROWSERS` (varsayılan 3) tarayıcı açık kalır.
- Sohbetin üstündeki bilgisayar düğmesinden ya da sağ paneldeki "Bilgisayar" bölümünden botun ekranı
  canlı izlenir. "Kontrolü al" ile tarayıcıyı siz kullanırsınız (giriş, doğrulama kodu gibi); bu sırada bot
  bekler, pencereyi kapatınca kontrol bota geri döner.
- Tarayıcıyı yalnızca interneti açık botlar kullanır (bot ayarlarında "İnternet erişimi"). Bot siteleri
  sormadan açar; bir şey gönderen, satın alan, silen ya da paylaşan bir adımdan önce onay kartı gösterir.
  Yalnızca `http` ve `https` adresleri açılır.
- Chromium'un kendi yalıtımı (sandbox) açıktır; Bash yalıtımıyla aynı kullanıcı ad alanı izinlerine
  dayanır. Çalışmadığı bir ortamda `LEAFBOT_BROWSER_SANDBOX=0` ile kapatılabilir; o zaman web sayfaları
  yalnızca kapsayıcının sınırlarıyla korunur.

### Tarayıcının çıkış adresi

Botların tarayıcısı internete varsayılan olarak sunucunun kendi adresinden çıkar. Bazı siteler (bot
korumasının arkasındaki havayolu ve bilet siteleri gibi) bir veri merkezine ait adresleri sayfa daha
açılmadan geri çevirir; tarayıcıda `ERR_HTTP2_PROTOCOL_ERROR` ya da "This site can't be reached" görünür.
İki yol var:

- **Kişinin bilgisayarı:** Ayarlardaki "Botların tarayıcısı bilgisayarımdan çıksın" açıkken ve masaüstü uygulaması
  bağlıyken tarayıcı o bilgisayarın bağlantısından çıkar. Bu her zaman önce gelir.
- **Cloudflare WARP:** Bilgisayar bağlı değilken tarayıcı sunucunun adresi yerine WARP'ın adresinden çıkar.
  WARP'ın adresleri çok sayıda kişinin cihazıyla paylaşıldığından bu siteler çoğunlukla geçirir; yine de
  geçireceği garanti değildir.

WARP'ı açmak için `docker/.env` dosyasına şunları ekleyin:

```
LEAFBOT_WARP=1
LEAFBOT_EGRESS_PROXY=socks5://leafbot-warp:1080
```

Ardından kapsayıcıları yeni ayarla yeniden oluşturun. `docker/install.sh` ile kurulan sunucuda:

```bash
leafbot compose up -d
```

Kurulum betiği olmadan compose'u elle çalıştırıyorsanız `up -d` komutuna `--profile warp` ekleyin
(`leafbot restart` yetmez; yeni servisi başlatmaz ve ayarı kapsayıcılara geçirmez). `warp` servisi ilk açılışta Cloudflare'in ücretsiz WARP
hizmetine bir kayıt açar ve kayıt `warp` biriminde saklanır. Bu adımda Cloudflare'in WARP kullanım
koşulları kabul edilmiş olur. Servise yalnızca sunucu ve botların bilgisayarı ulaşır; interneti açık bir
botun masaüstündeki komutlar da buna dahildir. Servisin kendi çıkışı da `docker/firewall.sh` kurallarının
arkasındadır, bu yüzden WARP üzerinden de özel adreslere ulaşılmaz.

Kontrol etmek için bota `https://tls.peet.ws/api/all` adresini açtırın: `ip` satırında artık sunucunun
adresi değil bir Cloudflare adresi görünmelidir.

- Adresler yine sunucuda denetlenir; WARP üzerinden de yerel ağa ve özel adreslere ulaşılmaz.
- `LEAFBOT_BROWSER_LOCAL_HOSTS` içindeki adresler WARP'a gitmez, doğrudan bağlanır.
- `warp` servisine ulaşılamazsa tarayıcı eskisi gibi sunucunun adresinden çıkar ve günlüğe
  `browser proxy: … leaving from here` yazılır. WARP açık olduğu hâlde bir siteye ulaşamıyorsa bağlantı
  sunucudan yeniden denenmez; hata o sitenin hatası olarak görünür.
- Git ve botların diğer internet istekleri bu ayardan etkilenmez.

### Şifre kasası

Bir siteye giriş gerektiğinde bot sohbette bir giriş kartı açar; kullanıcı adı ve şifreyi siz yazarsınız,
sunucu bunları doğrudan o siteye yazar. Bot şifreyi hiç görmez: sayfa taslağında şifre alanlarının ve
kasadaki şifrelerin yeri `••••••` olarak gelir. "Kasaya kaydet" seçilirse bilgi Ayarlar → Kasa'da durur ve
bir dahaki girişte kart açılmaz. Kayıtlı bir giriş yalnızca kaydedildiği siteye ve alt alan adlarına
yazılır.

Şifreler veritabanında AES-256-GCM ile şifrelenir; anahtar `/data/vault.key` dosyasındadır. Yedek alırken
bu dosyayı da alın: anahtar olmadan kasadaki şifreler açılamaz. Veritabanı yedeğini anahtardan ayrı
saklamak, yedek ele geçse de şifreleri korur.

Masaüstü uygulamasında ayrıca kurulum gerekmez: bilgisayarda kurulu Chrome, Edge ya da Chromium bulunur
ve botlar onu kendi ayrı profilleriyle kullanır. Durum Ayarlar → Bağlantı → "Botların tarayıcısı"
satırında görünür.

## Web araması

Claude botları web'de kendi aracıyla arar. API anahtarıyla çalışan botlar (OpenAI, Gemini, OpenRouter gibi)
için bir SearXNG kurulumu verilirse onlar da arar; verilmezse yalnızca sayfa okuyabilir, aramayı tarayıcıyla
yapar. Adres `docker/.env` içindeki `WEB_SEARCH_URL` ile verilir:

```bash
WEB_SEARCH_URL=http://searxng:8080
```

- SearXNG'nin JSON çıktısı açık olmalı: `settings.yml` içinde `search.formats` listesine `json` eklenir.
  Kapalıysa bot "arama hizmeti JSON vermiyor" der.
- `leafbot` kapsayıcısı SearXNG'ye bir Docker ağı üzerinden ulaşmalı; adres o ağdaki kapsayıcı adıdır. Bu
  ağ panelin bütün uygulamaları bağlayan ortak ağı (Dokploy'da `dokploy-network`) olmamalı: sunucu o ağa
  girince güvenlik duvarının dışında kalır (bkz. "Dokploy ve benzeri paneller"). Yalnızca SearXNG'nin
  bulunduğu ayrı bir ağ kullanın; bkz. "Kendi model servisleriniz". Adres sunucunun kendi ayarı olduğu için özel ağda olabilir; botların
  okuduğu sayfalar ise yalnızca internetteki herkese açık adreslerden okunur.
- Arama ve sayfa okuma yalnızca interneti açık botlarda vardır ve Claude botlarının aynı adımlarıyla aynı
  izin kurallarına bağlıdır.

## Kendi model servisleriniz

Konuşmayı yazıya çevirme (Whisper), seslendirme (Kokoro, speaches), anlama göre hafıza araması (Ollama) ve
web araması (SearXNG) bu kurulumun dışında, aynı sunucuda çalışan servislerde olabilir. Ayarlar → Yapay zekâ
servisleri'ndeki adres (ör. `http://whisper:8000/v1`) o servisin bir Docker ağındaki adıdır, ve sunucu
kapsayıcısı ona ancak aynı ağdaysa ulaşır. Ulaşamazsa ses "servise ulaşılamadı: EAI_AGAIN" der, hafıza
dizinlenmez.

Panelin ortak ağı (Dokploy'da `dokploy-network`) bunun için kullanılmaz: sunucu o ağa girince güvenlik
duvarının dışında kalır ve paneldeki bütün uygulamalara ulaşır. Elle `docker network connect` ile
bağlamak da kalıcı olmaz; bir sonraki yayın bağlantıyı düşürür. Bunun yerine yalnızca bu servislerin
bulunduğu ayrı bir ağ açın ve kurulumun ortam değişkenlerinde adını verin:

```bash
docker network create --driver overlay --attachable leafbot-services
```

```bash
LEAFBOT_SERVICES_NETWORK=leafbot-services
```

- Ağ, paneldeki servisler Swarm servisiyse (Dokploy'un "Application" ve veritabanı servisleri) `overlay`
  ve `--attachable` olmalı; yalnızca compose ile çalışan bir sunucuda düz bir köprü ağı da olur.
- Servisler de bu ağa girer. Swarm servisi için `docker service update --network-add leafbot-services
<servis>`; compose ile çalışan bir servis (ör. SearXNG) kendi compose dosyasında ağı `external: true`
  olarak tanımlar ve servisin `networks` listesine ekler. Servisin öteki ağları yerinde kalır.
- Aynı sunucudaki birden çok kurulum aynı ağı paylaşabilir.
- Değişken verilmezse compose kuruluma ait boş ve internete kapalı bir ağ açar; hiçbir şey değişmez.
  `docker compose down` dışarıdan verilen ağı silmez.

## Bash yalıtımı

Botların Bash komutları (Claude botlarının ve API anahtarıyla çalışan botların) kapsayıcının içinde ayrıca
bir yalıtımda (bubblewrap) çalışır. Bu ikinci
kat gereklidir: bütün botlar aynı `/data` klasörünü paylaşır ve orada Claude girişi, erişim anahtarı ve
öteki botların dosyaları durur. Yalıtımın içindeki komut yalnızca kendi botunun klasörlerini görür; kendi
süreç ad alanında çalıştığı için sunucunun ve kapsayıcının süreçlerini (ve ortam değişkenlerini) de görmez.
Yalıtım kurulamazsa sunucu komutu yalıtımsız çalıştırmaz.

bubblewrap'in kapsayıcıda çalışması için `compose.yml` iki ayar verir:

- `seccomp=./seccomp.json`: Docker'ın varsayılan seccomp profili, artı kullanıcı ad alanı ve bağlama için
  beş çağrı (`clone`, `unshare`, `mount`, `umount2`, `pivot_root`). Öteki bütün kurallar varsayılandaki
  gibidir. Dosyayı yeniden üretmek için: `node docker/seccomp.mjs`. Varsayılan profil Docker'ın
  `moby/profiles` deposundandır (Apache-2.0).
- `systempaths=unconfined`: Docker'ın `/proc` üzerindeki maskelerini kaldırır; bubblewrap yalıtıma yeni bir
  `/proc` bağlayabilsin diye. Sunucu root olmayan kullanıcıyla, bütün yetkiler kapalı ve `no-new-privileges`
  ile çalıştığı için maskelerin koruduğu çekirdek dosyalarına (ör. `/proc/sysrq-trigger`, `/proc/kcore`)
  yine yazamaz ve onları okuyamaz.

Bedeli: kapsayıcının içindeki süreçler kullanıcı ad alanı açabilir; bu, çekirdeğin daha geniş bir yüzeyini
kullanıma açar. Kapsayıcının kendi sınırları (root olmayan kullanıcı, bütün yetkiler kapalı,
`no-new-privileges`, salt okunur kök) yerinde kalır; gevşeyen yalnızca şunlardır:

| Ayar                                     | Neden gerekli                                                                                                                                                                                                    |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `seccomp.json`: `clone`, `unshare`       | Yalıtımın kendi kullanıcı, süreç ve bağlama ad alanları                                                                                                                                                          |
| `mount`, `umount2`, `pivot_root`         | Yalıtımın dosya sistemini (yalnızca botun klasörleri) kurmak                                                                                                                                                     |
| `chroot`                                 | Chromium'un kendi yalıtımı                                                                                                                                                                                       |
| `systempaths=unconfined`                 | Yalıtım kendi süreç ad alanına yeni bir `/proc` bağlar; çekirdek bunu, kapsayıcının `/proc`'unun bir kısmı Docker'ın maskeleriyle örtülüyken reddeder. Eski `/proc`'u kullanmak sunucunun süreçlerini gösterirdi |
| AppArmor `unconfined` / `leafbot-userns` | `docker-default` bağlamaları reddeder; aşağıya bakın                                                                                                                                                             |

Bağlamaları tek tek sayan daraltılmış bir AppArmor profili verilmedi: bubblewrap'in yaptığı bağlamalar
sürümden sürüme değişir ve profil denenmeden gönderilirse yalıtım, dolayısıyla Claude botlarının Bash'i,
sessizce çalışmaz olur. Yalıtım yine de bu katmanlardan bağımsız olarak botu kendi klasörlerine sınırlar.

Ana makine için öneriler:

- Çekirdeği güncel tutun (Ubuntu ve Debian'da `unattended-upgrades`) ve güncellemeden sonra yeniden başlatın;
  kullanıcı ad alanları üzerinden gelen açıkların çoğu çekirdek güncellemesiyle kapanır.
- Leaf Bot'u, güvenmediğiniz ya da çok önemli başka işlerle aynı sunucuda değil, kendi sanal sunucusunda
  çalıştırın.
- Ubuntu 23.10 ve sonrasında `kernel.apparmor_restrict_unprivileged_userns=1` ayarını açık bırakın:
  `leafbot-userns` profili yalnızca bu iki kapsayıcıya izin verir, ana makinedeki öteki programlar kısıtlı
  kalır. Kullanıcı ad alanlarını çekirdekte tümden kapatmak (`user.max_user_namespaces=0`) bu kapsayıcılardaki
  yalıtımı da durdurur.

Durumu Ayarlar → Bağlantı → "Bash yalıtımı" satırında görürsünüz; sunucu açılışta yalıtımı dener ve
çalışmazsa nedenini yazar.

### AppArmor

Docker'ın varsayılan AppArmor profili (`docker-default`) bağlama çağrılarını reddeder; AppArmor'lu bir
sunucuda "Bash yalıtımı" satırı "Çalışmıyor" gösterir ve Claude botları Bash çalıştıramaz. Ubuntu 23.10 ve
sonrası ayrıca kullanıcı ad alanlarını AppArmor ile kısıtlar (`kernel.apparmor_restrict_unprivileged_userns=1`);
bu kısıt profilsiz (`unconfined`) süreçlere de uygulanır, yani `apparmor=unconfined` yetmez.

`apparmor.sh` ana makineye bakıp `LEAFBOT_APPARMOR` değerini seçer; ana makinede root olarak bir kez
çalıştırın, yeniden çalıştırmak zarar vermez:

```bash
sudo ./docker/apparmor.sh --env docker/.env
docker compose -f docker/compose.yml --env-file docker/.env up -d
```

| Ana makine                                                            | Değer            | Betiğin yaptığı                     |
| --------------------------------------------------------------------- | ---------------- | ----------------------------------- |
| AppArmor kapalı                                                       | (yok)            | Hiçbir şey; satırı siler            |
| AppArmor açık, kullanıcı ad alanı kısıtı yok (ör. Debian 12)          | `unconfined`     | Değeri yazar                        |
| AppArmor kullanıcı ad alanlarını kısıtlıyor (Ubuntu 23.10 ve sonrası) | `leafbot-userns` | Profili kurar, yükler, değeri yazar |

`leafbot-userns`, `leafbot` ve `computer` kapsayıcılarına yalnızca kullanıcı ad alanı izni veren profildir
(`docker/apparmor/leafbot-userns`); `/etc/apparmor.d/` altına kurulur ve yeniden başlatmadan sonra da yüklü
kalır. Profil AppArmor 4 ister (Ubuntu 24.04); yüklü değilken bu değer verilirse kapsayıcı başlamaz.
Kullanıcı ad alanları çekirdekte kapalıysa betik bunu ve nasıl açılacağını söyler. `--env` verilmezse betik
değeri yalnızca yazdırır; `--remove` profili kaldırır.

Profil Ubuntu 24.04'te denendi. SELinux'un kapsayıcı politikası da bubblewrap'i engelleyebilir; SELinux'lu
bir sunucuda denenmedi.

#### Dokploy ve benzeri paneller

Dokploy ve Coolify'da aşağıdakileri `install.sh --dokploy` ya da `--coolify` kendisi yapar (bkz. "Panele kurulum");
bu bölüm uygulamayı panelde elle kuranlar içindir.

Önceki bir sürümden güncelliyorsanız önce "PostgreSQL'den taşıma"ya bakın: ilk yayında `COMPOSE_PROFILES`'a
`postgres` eklenmelidir.

Panel her yayında depoyu yeniden indirir ve `docker/.env` dosyasını kendi ayarlarından yeniden yazar; bu
yüzden `--env` kullanmayın. Sunucuya SSH ile bağlanıp betiği panelin indirdiği kopyadan çalıştırın
(Dokploy'da `/etc/dokploy/compose/<uygulama>/code`):

```bash
sudo /etc/dokploy/compose/<uygulama>/code/docker/apparmor.sh
```

Betiğin yazdırdığı `LEAFBOT_APPARMOR=…` satırını panelde uygulamanın ortam değişkenlerine (Dokploy'da
Environment) ekleyip yeniden yayınlayın. Profil `/etc/apparmor.d/` altında durduğu için yeni yayınlar onu
silmez.

Alan adını `leafbot` servisine değil, `gateway` servisine bağlayın. Ortam değişkenlerine
`COMPOSE_PROFILES=gateway` ekleyin, Domains'te servis olarak `gateway`, port olarak `4319` seçin ve yeniden
yayınlayın. Panel, alan adının bağlı olduğu servisi kendi ağına (Dokploy'da `dokploy-network`) ve projenin
`default` ağına ekler. O ağ paneldeki bütün uygulamaları (panelin kendi veritabanı dahil) birbirine bağlar ve
internete kendi yolundan çıkar. Alan adı sunucuya bağlıyken sunucu kapsayıcısı bu ağlarda durur: internete
`egress` köprüsünden değil oradan çıkar, güvenlik duvarının dışında kalır ve öteki uygulamalara ulaşır.
`gateway` yalnızca isteği sunucuya ileten küçük bir Caddy'dir (`Caddyfile.gateway`); sunucuya yalnızca `edge`
ağından ulaşır ve panelin ağına giren yalnızca o olur. HTTPS'i panel sağlar; `Host`, `X-Forwarded-Proto` ve
`X-Forwarded-For` başlıkları sunucuya olduğu gibi geçer.

Daha önce alan adını `leafbot`'a bağladıysanız Domains'te servisi `gateway` yapıp yeniden yayınlayın; panel
eklediği ağları sunucudan o zaman kaldırır. Kontrol için sunucu kapsayıcısının ağlarında `dokploy-network`
görünmemelidir:

```bash
docker inspect -f '{{range $k, $v := .NetworkSettings.Networks}}{{$k}} {{end}}' <uygulama>-leafbot-1
```

Yayın `networks have same bridge name` hatasıyla durursa bu sunucuda `leafbot0` köprüsünü kullanan başka
bir ağ vardır: çoğunlukla aynı sunucudaki önceki bir kurulumdan ya da panelde silinip yeniden açılmış bir
uygulamadan kalmıştır. Panel her uygulamaya kendi proje adını verdiği için ağ adları farklıdır, ama köprü
adı güvenlik duvarı onu bulabilsin diye sabittir. Hangi ağın tuttuğunu görmek için:

```bash
docker network ls -q | xargs docker network inspect -f '{{.Name}} {{index .Options "com.docker.network.bridge.name"}} {{len .Containers}}' | grep leafbot0
```

Ağ eski bir kurulumdan kaldıysa ve kapsayıcısı yoksa (son sayı 0) `docker network rm <ad>` ile silip yeniden
yayınlayın. İki kurulumu aynı sunucuda birlikte çalıştırmak istiyorsanız ikincisine panelde
`LEAFBOT_BRIDGE=leafbot1` gibi başka bir ad verin (en çok 15 karakter). `LEAFBOT_PORT` gerekmez: verilmezse
sunucu ana makinede Docker'ın seçtiği boş bir portta (`127.0.0.1` üzerinde) dinler, panel ise ona kendi ağından,
kapsayıcının `4319` portundan bağlanır; alan adının hedef portu her kurulumda `4319` kalır.

Panel güvenlik duvarını kurmaz. Yayından sonra her kurulum için, kendi köprüsüyle, bir kez:

```bash
sudo BRIDGE=leafbot0 /etc/dokploy/compose/<uygulama>/code/docker/firewall.sh
```

Her köprünün kendi zincirleri vardır (`LEAFBOT-OUT-<köprü>`, `LEAFBOT-IN-<köprü>`); iki kurulumun kuralları ve
`HOST_PORTS` değerleri birbirini silmez, başka kapsayıcıların trafiğine de dokunmaz. Önceki sürümlerin bütün
köprülerin paylaştığı `LEAFBOT-EGRESS` ve `LEAFBOT-INPUT` zincirleri, her kurulumun betiği yeni sürümle bir kez
çalışınca o köprüden ayrılır; hiçbir köprü kullanmayınca silinir. Yeniden başlatmadan sonra da kalmaları için her kuruluma bir servis yazın; Docker yeniden
başladığında da çalışır, panel yeniden yayınlayınca köprü aynı adla geri geldiği için kurallar geçerli kalır:

```bash
sudo tee /etc/systemd/system/leafbot-firewall-<uygulama>.service <<'EOF'
[Unit]
Description=Leaf Bot egress firewall (<uygulama>)
After=docker.service
Requires=docker.service
PartOf=docker.service

[Service]
Type=oneshot
RemainAfterExit=yes
Environment=BRIDGE=leafbot0
ExecStart=/bin/sh /etc/dokploy/compose/<uygulama>/code/docker/firewall.sh --wait

[Install]
WantedBy=multi-user.target docker.service
EOF
sudo systemctl daemon-reload
sudo systemctl enable --now leafbot-firewall-<uygulama>.service
```

Uygulamayı panelden silerseniz servisini de kaldırın (`systemctl disable --now …` ve dosyayı silin); yoksa
açılışta betiği bulamaz ve başarısız görünür.

Kurallar kapsayıcıların ana makineye yeni bağlantı açmasını da kapatır. Sunucuya verilen TURN sunucusu (coturn)
aynı makinede çalışıyorsa bu, sunucunun TURN'e ulaşmasını da engeller ve tarayıcılar sunucuya web'den
bağlanamaz. O zaman servise TURN'ün portlarını `HOST_PORTS` ile açın; ana makinenin kendi güvenlik duvarı
(`ufw`) yine geçerlidir, bu portlar zaten herkese açık olduğundan botlara yeni bir şey açılmaz:

```bash
sudo systemctl edit leafbot-firewall-<uygulama>.service
```

```ini
[Service]
Environment="HOST_PORTS=udp/3478 tcp/3478 udp/49152:65535"
```

```bash
sudo systemctl restart leafbot-firewall-<uygulama>.service
```

##### Hazır imajlarla

Panel her yayında `leafbot` ve `computer` imajlarını indirdiği daldan derler: bu 10-20 dakika sürer ve
sunucuya dalın en son commit'ini koyar. Otomatik yayın açıksa her push sunucuyu günceller. Sunucunun
yalnızca yayımlanmış sürümle çalışması ve siz yayınlayınca güncellenmesi için `docker/compose.images.yml`
eklenir. Bu dosya derlemeyi kaldırır, her yayında sürümün imajlarını yeniden indirir:

1. Dokploy'da uygulamanın Advanced sekmesindeki Run Command'da `-f ./docker/compose.yml`'nin hemen arkasına
   `-f ./docker/compose.images.yml` ekleyin. Komutun geri kalanı panelin gösterdiği gibi kalır, yalnız
   `compose` ile başlar: panel başına `docker` kendisi ekler. Ör.:

   ```text
   compose -p <uygulama> --env-file docker/.env -f ./docker/compose.yml -f ./docker/compose.images.yml up -d --build --remove-orphans
   ```

2. Otomatik yayını (Autodeploy) kapatın; push'lar artık sunucuya ulaşmaz.
3. Yeni bir sürüm yayımlandığında panelde Deploy'a basın.

`LEAFBOT_VERSION` boşken en son sürüm (`latest`) kullanılır; ortam değişkenlerine `LEAFBOT_VERSION=0.10.0`
gibi bir sürüm yazarak (başında `v` olmadan) o sürüme sabitlenir. Panel compose dosyalarını yine kendi
dalından alır; dal genelde sürümden yenidir, yani dosyalar sunucudan biraz ileride olabilir.

Sunucu daldan derlenmiş, en son sürümden yeni bir kodla çalışıyorsa bu dosyayı en az o kadar yeni bir sürüm
çıkana kadar eklemeyin. Yeni kod veritabanının yapısını ilerletmiştir; eski bir sürüm o veritabanıyla
çalışmayabilir. Geçmeden önce veritabanını yedekleyin.

## Botların bilgisayarı

Her botun kendi Linux masaüstü oturumu vardır: panel, tarayıcı, terminal, dosya yöneticisi, LibreOffice ve
metin düzenleyici. Oturumlar `computer` kapsayıcısında çalışır; sunucu ona HTTP ile ve WebSocket ile
bağlanır. Her oturum ayrı bir bubblewrap yalıtımındadır: kendi ekranı, kendi süreçleri ve kendi ana
klasörü vardır, yalnızca botun klasörlerini görür. Başka botların dosyalarını ve `computer` kapsayıcısının
ortam değişkenlerini (erişim belirteci dahil) görmez.

Kurulum için `.env` dosyasına `LEAFBOT_COMPUTER_TOKEN` yazın (en az 32 karakter; `openssl rand -hex 32`).
Sunucu ile `computer` kapsayıcısı bu değerle birbirini tanır; `computer` ağı yalnızca bu ikisini bağlar ve
dışarı çıkışı yoktur.

- **Docker Engine 26 ya da üstü gerekir.** `computer` kapsayıcısı `data` birimindeki yalnızca `workspaces`
  klasörünü bağlar (`volume.subpath`); eski sürümlerde bu seçenek tanınmaz. Klasörü sunucu ilk açılışta
  oluşturur; bu yüzden `computer` kapsayıcısı sunucu sağlıklı olduktan sonra başlar.
- **Kaynak kullanımı:** boştaki bir masaüstü yaklaşık 70–140 MB bellek tutar, açık bir tarayıcı yaklaşık 200 MB
  daha ekler. Kapsayıcının belleği, işlemcisi ve aynı anda açılan masaüstü sayısı (`LEAFBOT_COMPUTER_MAX`)
  makineden hesaplanır (bkz. "Kaynak sınırları"); elle çalıştırılan bir compose 6 GB, 3 işlemci ve 3 masaüstü
  verir. Sınır dolunca yeni masaüstü açılmaz.
- **Masaüstlerinin interneti açıktır.** Oturumlar kapsayıcının ağını paylaşır, yani `firewall.sh`
  kuralları onlar için de geçerlidir. Bir oturumun ekranına başka bir oturum bağlanamaz (her ekranın
  kendi X yetki çerezi vardır), ama ağ düzeyinde oturumlar birbirinden ayrı değildir.
- **Masaüstünü yalnızca interneti açık botlar kullanır.** Bot ayarlarında "İnternet erişimi" kapalı olan
  bota masaüstü verilmez; komutları sunucunun yalıtımında, internete çıkmadan çalışır. Masaüstündeki
  her komut yine botun izin ayarlarına göre sorulur.
- Oturumun içindeki tarayıcı Google Chrome'dur (Google'ın kendi paket deposundan). Kendi yalıtımı
  açıktır; bunun için `seccomp.json` ayrıca `chroot` çağrısına izin verir (Docker'ın varsayılanı bunu
  yalnızca `CAP_SYS_CHROOT` ile verir). Kapsayıcının `/proc` maskeleri `systempaths=unconfined` ile Bash
  yalıtımındaki gibi kaldırılır.
- Masaüstü oturumları kapsayıcı yeniden başlayınca kapanır; botların ana klasörleri ve dosyaları
  `data` biriminde kalır.
- **GitHub, git rölesi üzerinden.** Masaüstlerinde git, pnpm ve yarn (corepack) kuruludur. Oturumdaki git
  `github.com` adreslerini kapsayıcının `127.0.0.1:4322` adresindeki röleye gönderir
  (`LEAFBOT_COMPUTER_GIT_PORT`); röle, bota açık ve `https://github.com` için kaydedilmiş API anahtarını
  isteğe ekler. Anahtar oturuma hiç girmez. Röle yalnızca git isteklerini ve yalnızca GitHub'a geçirir;
  deponun varsayılan dalına push'u reddeder. Oturumlar ağı paylaştığı için her oturumun röle adresinde
  kendine ait rastgele bir anahtar vardır.
