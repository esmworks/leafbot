/** Words for signing the phone in to the Leaf Bot account and for the tunnel to the server. */
export const tr = {
  'sendLink.waiting': 'Mesaj {bot} ile sohbette, kutuda bekliyor; okuyup gönder.',
  'sendLink.noBot': '“{name}” adında bir bot yok.',
  'connect.title': 'Telefonunu bağla',
  'connect.intro':
    'Botlar kendi sunucunda çalışır; bu telefon yalnızca pencere olur. leafbot.app hesabınla giriş yap ya da oturumu açık bir cihazda leafbot.app/connect sayfasını (veya Leaf Bot’ta Ayarlar → Bağlantı → “Başka bir cihaz bağla”) aç; sonra QR kodu tara ya da kodu yaz.',
  'connect.switchAccount':
    'Bu telefon şu an bir hesapla açık. Bu kodla bağlanırsan o hesaptan çıkar ve kodu veren hesaba geçer; kodu sen almadıysan bağlanma.',
  'connect.signIn': 'leafbot.app ile giriş yap',
  'connect.scan': 'QR kodu tara',
  'connect.scanHint': 'Kamerayı QR koda tut',
  'connect.typeCode': 'Kodu yaz',
  'connect.code': 'Bağlantı kodu',
  'connect.codePlaceholder': 'ABCDE-FGHJK',
  'connect.submit': 'Bağlan',
  'connect.invalidCode': 'Bu bir bağlantı kodu değil',
  'connect.codeRejected': 'Kod işe yaramadı. Kod iki dakika geçerlidir ve bir kez kullanılır; yenisini al.',
  'connect.tooMany': 'Çok fazla deneme. Biraz bekleyip tekrar dene.',
  'connect.accountDown': 'Leaf Bot hesabına ulaşılamadı. Bağlantını denetleyip tekrar dene.',
  'connect.cameraDenied': 'Kamera erişimi kapalı. Taramak için Ayarlar’dan izin ver ya da kodu yaz.',
  'connect.openSettings': 'Ayarları aç',
  'servers.title': 'Sunucu seç',
  'servers.intro':
    'Bu telefonun açacağı sunucuyu seç. Sonra kenar çubuğundaki hesap düğmesinden değiştirebilirsin.',
  'start.accountDown.title': 'Hesaba ulaşılamadı',
  'start.accountDown.text': 'Leaf Bot hesabı yanıt vermiyor. İnternet bağlantını denetleyip tekrar dene.',
  'start.noServers.title': 'Hesabında henüz sunucu yok',
  'start.noServers.text':
    'Leaf Bot’u bir bilgisayara ya da sunucuya kur ve leafbot.app’ten hesabına bağla. Bağlanınca burada görünür.',
  'start.noServers.open': 'leafbot.app’i aç',
  'start.noAnswer.title': 'Sunucu yanıt vermedi',
  'start.noAnswer.text': 'Bağlantı açık ama sunucu soruya yanıt vermedi. Tekrar dene.',
  'link.connecting': '{name} ile bağlantı kuruluyor…',
  'link.opening': 'Leaf Bot açılıyor…',
  'link.offline.title': '{name} çevrimdışı',
  'link.retrying.title': '{name} ile bağlantı koptu',
  'link.refused.title': '{name} içeri almadı',
  'link.reason.offline':
    'Sunucu şu an hesabına bağlı değil. Açık ve internete bağlı olduğunu denetle; telefon denemeyi sürdürür.',
  'link.reason.outdated': 'Sunucunun bu uygulamayla çalışması için güncellenmesi gerek.',
  'link.reason.hostProof':
    'Sunucu, hesabındaki sunucu olduğunu kanıtlayamadı. Güvenliğin için bağlantı kurulmadı.',
  'link.reason.access':
    'Bu sunucuya erişimin kaldırılmış olabilir. Çıkış yapıp yeniden gir ya da başka bir sunucu seç.',
  'link.reason.account': 'Leaf Bot hesabına ulaşılamıyor. Telefon denemeyi sürdürür.',
  'link.reason.identity':
    'Bu sunucunun kimliği, bu telefonun daha önce gördüğünden farklı; bağlanılmadı. Sunucu yeniden kurulduğunda ya da hesabına yeniden bağlandığında bu olur; aradaki biri bağlantıya girmiş de olabilir. Az önce yeniden kurmadıysan ya da yeniden bağlamadıysan vazgeç.',
  'link.identity.title': '{name} sunucusunun kimliği değişti',
  'link.identity.before': 'Önceki: {fingerprint}',
  'link.identity.now': 'Şimdiki: {fingerprint}',
  'link.identity.trust': 'Yeni kimliğe güven',
  'link.identity.cancel': 'Vazgeç',
  'link.reason.failed': 'Bağlantı kurulamadı. Telefon denemeyi sürdürür.',
  'link.reason.lanOnly':
    'Bu sunucu yalnızca kendi ağındaki cihazlardan bağlantı alıyor. Telefonu o ağa bağla ya da sunucunun sahibinden “Yalnızca bu ağ” ayarını kapatmasını iste.',
  'link.detail': 'Ayrıntı: {detail}',
  'link.banner.retrying': 'Sunucuyla bağlantı kuruluyor…',
  'link.banner.offline': 'Sunucu çevrimdışı; yeniden deniyor…',
  'link.banner.refused': 'Sunucuyla bağlantı yok; ayrıntı için dokun',
  'link.account': 'Leaf Bot hesabı',
  'link.connectedTo': 'Bağlı sunucu',
  'link.otherServer': 'Başka sunucuya geç',
};

export const en: Record<keyof typeof tr, string> = {
  'sendLink.waiting': 'The message is in the box of your conversation with {bot}; read it and send.',
  'sendLink.noBot': 'There is no bot called “{name}”.',
  'connect.title': 'Connect your phone',
  'connect.intro':
    'The bots run on your own server; this phone is only the window. Sign in with your leafbot.app account, or open leafbot.app/connect on a device signed in (or Settings → Connection → “Connect another device” in Leaf Bot), then scan the QR code or type the code.',
  'connect.switchAccount':
    'This phone is signed in to an account now. Connecting with this code signs it out and into the account the code came from; if you did not get the code yourself, do not connect.',
  'connect.signIn': 'Sign in with leafbot.app',
  'connect.scan': 'Scan QR code',
  'connect.scanHint': 'Point the camera at the QR code',
  'connect.typeCode': 'Type the code',
  'connect.code': 'Connect code',
  'connect.codePlaceholder': 'ABCDE-FGHJK',
  'connect.submit': 'Connect',
  'connect.invalidCode': 'This is not a connect code',
  'connect.codeRejected': 'The code did not work. A code lasts two minutes and works once; get a new one.',
  'connect.tooMany': 'Too many tries. Wait a little and try again.',
  'connect.accountDown': 'Could not reach your Leaf Bot account. Check your connection and try again.',
  'connect.cameraDenied': 'Camera access is off. Allow it in Settings to scan, or type the code.',
  'connect.openSettings': 'Open Settings',
  'servers.title': 'Choose a server',
  'servers.intro':
    'Pick the server this phone opens. You can change it later from the account button in the sidebar.',
  'start.accountDown.title': 'Could not reach your account',
  'start.accountDown.text':
    'The Leaf Bot account is not answering. Check your internet connection and try again.',
  'start.noServers.title': 'No server in your account yet',
  'start.noServers.text':
    'Install Leaf Bot on a computer or server and link it to your account at leafbot.app. It shows up here once it is.',
  'start.noServers.open': 'Open leafbot.app',
  'start.noAnswer.title': 'The server did not answer',
  'start.noAnswer.text': 'The connection is open but the server did not answer the request. Try again.',
  'link.connecting': 'Connecting to {name}…',
  'link.opening': 'Opening Leaf Bot…',
  'link.offline.title': '{name} is offline',
  'link.retrying.title': 'Lost the connection to {name}',
  'link.refused.title': '{name} did not let you in',
  'link.reason.offline':
    'The server is not connected to your account right now. Check that it is running and online; this phone keeps trying.',
  'link.reason.outdated': 'The server needs an update to work with this app.',
  'link.reason.hostProof':
    'The server could not prove it is the one in your account, so no connection was made.',
  'link.reason.access':
    'Your access to this server may have been taken away. Sign out and in again, or choose another server.',
  'link.reason.account': 'Your Leaf Bot account cannot be reached. This phone keeps trying.',
  'link.reason.identity':
    'This server shows a different identity than the one this phone saw before, so it did not connect. This happens when the server was reinstalled or linked to your account again; it can also mean someone is in the middle of the connection. If you did not just reinstall or relink it, cancel.',
  'link.identity.title': 'The identity of {name} changed',
  'link.identity.before': 'Before: {fingerprint}',
  'link.identity.now': 'Now: {fingerprint}',
  'link.identity.trust': 'Trust the new identity',
  'link.identity.cancel': 'Cancel',
  'link.reason.failed': 'The connection could not be made. This phone keeps trying.',
  'link.reason.lanOnly':
    'This server only takes connections from devices on its own network. Connect the phone to that network, or ask the server’s owner to turn off “Only this network”.',
  'link.detail': 'Details: {detail}',
  'link.banner.retrying': 'Connecting to the server…',
  'link.banner.offline': 'Server offline; trying again…',
  'link.banner.refused': 'Not connected to the server; tap for details',
  'link.account': 'Leaf Bot account',
  'link.connectedTo': 'Connected to',
  'link.otherServer': 'Switch server',
};
