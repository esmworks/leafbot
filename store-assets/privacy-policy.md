# Leaf Bot for Chrome — Privacy Policy

Effective date: 29 November 2026

This policy covers the Leaf Bot extension for Google Chrome ("the extension"). The extension is published by
[PUBLISHER NAME AND ADDRESS]. Questions about this policy: info@leafbot.app.

## What the extension does

The extension opens Leaf Bot in Chrome's side panel so you can talk to the bots on your own Leaf Bot server. If you
turn on "Share this Chrome with my bots", a message you write in the panel can let a bot list your open tabs and read
the text of a page you allow.

## What the extension handles, and where it goes

**Your account sign-in.** You sign the extension in with a one-time code from another device signed in to your Leaf
Bot account. The extension then keeps an account token in Chrome's extension storage and sends it to the Leaf Bot
account service (`api.leafbot.app`) to list your servers and to get short-lived tickets to open one of them.

**A device key.** The extension creates a key pair for this Chrome and keeps it in the extension's own storage. Its
private half cannot be exported. Tickets are bound to it, so a ticket taken from this Chrome works nowhere else.

**Your choices.** The extension remembers which of your servers it opens and whether you share this Chrome with your
bots.

**Your messages with your bots.** What you write in the panel, and the bots' replies, travel between the extension and
your own Leaf Bot server.

**Open tabs and page text, only when you share.** With sharing on, and only in work started by a message you wrote in
the panel, a bot may receive the addresses and titles of your open tabs (at most 50), and the visible text of one
page (at most 40,000 characters). The extension can read no website when it is installed: Chrome asks you before
the extension may read each new site, and the panel asks on a card before the first read in each piece of work.
Chrome's own pages, other extensions' pages and files on your computer are never shared. Bots only read; they do not
click, type or change anything in your tabs. Nothing reaches your tabs from routines, emails, other bots, or messages
written in the Leaf Bot app or phone.

**How it travels.** The extension reaches your server through an encrypted WebRTC connection. A signalling relay
(`signal.leafbot.app`) introduces the two ends to each other and sees the connection setup, such as network
addresses, but not what you send. If a direct connection is not possible, the encrypted traffic may pass through a
relay server that cannot read it.

## Your server and the AI services it uses

Your Leaf Bot server is run by you or by your team. It stores your conversations and anything a bot reads, under its
own settings. To answer, the server sends the conversation, including any page text a bot read, to the AI service you
or your team connected to it (for example your Claude account). That service handles the data under its own terms.
The publisher of the extension does not see what passes between the extension and your server.

## What the extension does not do

- It does not sell or rent your data, and does not share it with advertisers or data brokers.
- It does not use your data for advertising, for credit decisions, or for anything other than the purpose above.
- It contains no analytics or tracking code, and loads no code from outside the extension package.
- It does not read your browsing history.

The use of information received from Google APIs adheres to the
[Chrome Web Store User Data Policy](https://developer.chrome.com/docs/webstore/program-policies/user-data-faq),
including the Limited Use requirements.

## How long it is kept, and how to remove it

The account token, the device key and your choices stay in Chrome until you sign out in the panel or remove the
extension; removing the extension deletes all of them. Tabs and page text are not kept by the extension. What your
server keeps can be deleted there, in your conversations and the bots' memory.

## Changes

If this policy changes, the new version is published at this address with a new effective date.

---

# Chrome için Leaf Bot — Gizlilik Politikası

Yürürlük tarihi: 29 Kasım 2026

Bu politika, Google Chrome için Leaf Bot uzantısını ("uzantı") kapsar. Uzantıyı yayınlayan: [YAYINCI ADI VE ADRESİ].
Bu politikayla ilgili sorular: info@leafbot.app.

## Uzantı ne yapar

Uzantı, Leaf Bot'u Chrome'un yan panelinde açar; böylece kendi Leaf Bot sunucundaki botlarla konuşabilirsin. "Bu
Chrome'u botlarımla paylaş" açıksa, panelde yazdığın bir mesaj bir botun açık sekmelerini listelemesine ve izin
verdiğin bir sayfanın metnini okumasına olanak tanır.

## Uzantının işlediği veriler ve nereye gittikleri

**Hesap girişin.** Uzantıya, Leaf Bot hesabında oturum açık başka bir cihazdan alınan tek kullanımlık bir kodla
giriş yaparsın. Uzantı ardından bir hesap token'ını Chrome'un uzantı deposunda saklar ve sunucularını listelemek,
birini açmak için kısa ömürlü biletler almak üzere bunu Leaf Bot hesap servisine (`api.leafbot.app`) gönderir.

**Cihaz anahtarı.** Uzantı bu Chrome için bir anahtar çifti oluşturur ve kendi deposunda saklar. Gizli yarısı dışarı
aktarılamaz. Biletler bu anahtara bağlıdır; bu Chrome'dan alınan bir bilet başka hiçbir yerde işe yaramaz.

**Seçimlerin.** Uzantı hangi sunucunu açtığını ve bu Chrome'u botlarınla paylaşıp paylaşmadığını hatırlar.

**Botlarınla mesajların.** Panelde yazdıkların ve botların cevapları, uzantı ile kendi Leaf Bot sunucun arasında
gider gelir.

**Açık sekmeler ve sayfa metni, yalnızca paylaştığında.** Paylaşım açıkken ve yalnızca panelde yazdığın bir mesajla
başlayan işlerde, bir bot açık sekmelerinin adreslerini ve başlıklarını (en fazla 50) ve bir sayfanın görünen
metnini (en fazla 40.000 karakter) alabilir. Uzantı kurulduğunda hiçbir siteyi okuyamaz: Chrome, uzantı her yeni
siteyi okumadan önce sana sorar; panel de her işteki ilk okumadan önce bir kartla izin ister. Chrome'un kendi
sayfaları, başka uzantıların sayfaları ve bilgisayarındaki dosyalar asla paylaşılmaz. Botlar yalnızca okur;
sekmelerinde tıklamaz, yazmaz, hiçbir şeyi değiştirmez. Rutinlerden, e-postalardan, diğer botlardan ya da Leaf Bot
uygulamasında veya telefonda yazılan mesajlardan sekmelerine hiçbir şey ulaşmaz.

**Nasıl taşınır.** Uzantı sunucuna şifreli bir WebRTC bağlantısıyla ulaşır. Bir sinyal aktarıcısı
(`signal.leafbot.app`) iki ucu birbirine tanıştırır ve ağ adresleri gibi bağlantı kurulum bilgilerini görür, ama
gönderdiklerini görmez. Doğrudan bağlantı kurulamazsa şifreli trafik, onu okuyamayan bir aktarma sunucusundan
geçebilir.

## Sunucun ve kullandığı yapay zekâ servisleri

Leaf Bot sunucunu sen ya da ekibin çalıştırırsın. Sunucu, konuşmalarını ve bir botun okuduklarını kendi ayarlarına
göre saklar. Cevap verebilmek için konuşmayı, bir botun okuduğu sayfa metni dahil, senin ya da ekibinin ona bağladığı
yapay zekâ servisine (örneğin Claude hesabın) gönderir. O servis veriyi kendi koşullarına göre işler. Uzantının
yayıncısı, uzantı ile sunucun arasında gidip gelenleri görmez.

## Uzantının yapmadıkları

- Verilerini satmaz ya da kiralamaz; reklamcılarla veya veri simsarlarıyla paylaşmaz.
- Verilerini reklam, kredi değerlendirmesi ya da yukarıdaki amaç dışında hiçbir şey için kullanmaz.
- Analiz ya da izleme kodu içermez ve uzantı paketinin dışından kod yüklemez.
- Tarama geçmişini okumaz.

Google API'lerinden alınan bilgilerin kullanımı, Sınırlı Kullanım şartları dahil
[Chrome Web Mağazası Kullanıcı Verileri Politikası](https://developer.chrome.com/docs/webstore/program-policies/user-data-faq)'na
uygundur.

## Ne kadar saklanır, nasıl silinir

Hesap token'ı, cihaz anahtarı ve seçimlerin, panelden çıkış yapana ya da uzantıyı kaldırana kadar Chrome'da kalır;
uzantıyı kaldırmak hepsini siler. Sekmeler ve sayfa metni uzantıda saklanmaz. Sunucunun sakladıklarını orada,
konuşmalarından ve botların hafızasından silebilirsin.

## Değişiklikler

Bu politika değişirse yeni sürümü yeni bir yürürlük tarihiyle bu adreste yayınlanır.
