#!/usr/bin/env bash
# Sets up Leaf Bot on a fresh Ubuntu or Debian server in one go: Docker, the server and its database,
# HTTPS through Caddy, the AppArmor profile and the egress firewall, kept across reboots. Running it
# again updates the installation and keeps its settings and data. See "Tek komutla kurulum" in
# docker/README.md.
#
#   curl -fsSL https://raw.githubusercontent.com/esmworks/leafbot/main/docker/install.sh | sudo bash
#   curl -fsSL https://raw.githubusercontent.com/esmworks/leafbot/main/docker/install.sh | sudo bash -s -- --domain bot.example.com
#
# Without --domain the server gets an sslip.io name made from its public IPv4 address.
#
# On a server where another program already answers on ports 80 and 443, such as the proxy of a hosting
# panel (Dokploy, Coolify) or a web server, it installs without Caddy and without a web page of its own:
# the app, the phone and www.leafbot.app reach the server through the Leaf Bot account, which needs no
# port. It also takes a loopback port and a network bridge that no other installation on the host uses.
# --web and --no-web make that choice instead of the ports.
#
# The account's "Add a server" page gives the same command with an install code in a line before the
# script, so the server joins the account at the end of the install and nobody types anything:
#
#   { echo LEAFBOT_INSTALL_CODE=ABCDE-FGHJK-LMNPQ-RSTUV; curl -fsSL .../install.sh; } | sudo bash -s
#
# The line sets a variable in the shell that runs the script. The code is not an argument or a sudo
# variable because sudo's log and `ps` show both; it reaches the second stage in the environment.
#
# Afterwards the `leafbot` command runs the same script: leafbot update | status | logs | restart | access-key |
# login | phone.
#
# It works in two stages. The first, possibly piped from the internet, only fetches the chosen release
# into the installation folder; it then hands over to that release's own copy of this script, so the
# rest always matches the compose files and scripts next to it.
set -euo pipefail

DEFAULT_REPO=https://github.com/esmworks/leafbot.git
DIR=/opt/leafbot
REPO=
COMMAND=install
DOMAIN=
VERSION=
COMPUTER=
# caddy or none, from --web or --no-web; EDGE is the choice this run makes (see choose_edge).
WEB=
EDGE=
# docker, native, dokploy or coolify, from --docker, --native, --dokploy, --coolify or the question a
# fresh install asks; RUNTIME is the choice this run makes (see choose_runtime).
RUNTIME_FLAG=
RUNTIME=
RELEASE=
YES=
ACCESS_KEY=
STAGE2=
REF=
LANG_GIVEN=
REST=()
# The panel's project and the app's name, from --project and --app (see docker/panel.sh).
PANEL_PROJECT=
PANEL_APP_NAME=
# An install code from the account (see the top of the file); LINKED says whether it was redeemed.
INSTALL_CODE=${LEAFBOT_INSTALL_CODE:-}
LINKED=

# Messages in Turkish or English: --lang, else the shell's language. A fresh server is usually C.UTF-8.
case "${LC_ALL:-${LANG:-}}" in
  tr*) UI="tr" ;;
  *) UI=en ;;
esac
t() { if [ "$UI" = tr ]; then printf '%s' "$1"; else printf '%s' "$2"; fi; }
say() { printf '%s\n' "$(t "$1" "$2")"; }
step() { printf '\n==> %s\n' "$(t "$1" "$2")"; }
warn() { printf '%s %s\n' "$(t 'Uyarı:' 'Warning:')" "$(t "$1" "$2")" >&2; }
die() {
  printf '%s %s\n' "$(t 'Hata:' 'Error:')" "$(t "$1" "$2")" >&2
  exit 1
}

usage() {
  if [ "$UI" = tr ]; then
    cat <<'EOF'
Kullanım: install.sh [komut] [seçenekler]

Komutlar:
  install       Kurar ya da kuruluysa günceller (varsayılan)
  update        En son sürüme günceller; ayarlar ve veriler kalır
  status        Kapsayıcıların durumu
  logs [servis] Kayıtları izler (varsayılan: leafbot); terminal yoksa son satırları yazar
  restart       Kapsayıcıları yeniden başlatır
  access-key    Erişim anahtarını gösterir
  login         Leaf Bot hesabınıza e-posta koduyla girip sunucuyu hesaba bağlar
  phone         Telefon uygulamasını ya da Chrome eklentisini hesabınıza bağlayan QR kodu gösterir
  ask ...       Bir bota mesaj gönderir, --wait ile cevabı bekleyip yazar (leafbot ask --help)
  compose ...   docker compose'u bu kurulumun dosyalarıyla çalıştırır
  rollback      Güncellemeden önce alınan son yedeği ve o sürümü geri koyar (--yes: sormadan)
  export [DOSYA] Sunucuyu başka makineye taşımak için dışa aktarır
  import DOSYA  export'un dosyasını bu kuruluma alır
  detect        Sunucuyu yalnızca okuyup JSON yazar: sistem, bellek, disk, Docker, paneller, kurulumlar
  panel-projects --dokploy|--coolify
                Panelin API anahtarını oluşturur ve projelerini JSON olarak yazar
  grant-access 'ssh-ed25519 ...'
                Masaüstü uygulamasının anahtarına yalnızca status, update, restart, logs ve detect
                komutlarını çalıştırabilen leafbot-admin kullanıcısını açar

Seçenekler:
  --domain AD        Sunucunun alan adı (DNS kaydı bu sunucuyu göstermeli). Verilmezse
                     IP adresinden bir sslip.io adı kullanılır.
  --version vX.Y.Z   Kurulacak sürüm (varsayılan: en son sürüm)
  --computer         Botların bilgisayarını açar (8 GB bellek önerilir)
  --no-computer      Botların bilgisayarını kapatır
  --no-web           Caddy'siz ve web sayfasız kurar; sunucuya Leaf Bot hesabınızdan ulaşırsınız.
                     80 ya da 443'ü başka bir program (ör. Dokploy, Coolify) kullanıyorsa kendiliğinden
                     böyle kurulur.
  --web              Caddy ile 80 ve 443'te web sayfası açar (boş sunucuda varsayılan)
  --native           Docker'sız kurar: sunucu kendi kullanıcısıyla bir systemd servisi olur, veritabanı
                     veri klasöründe gömülüdür. Web sayfası ve botların bilgisayarı yoktur.
  --docker           Docker'la kurar (soru sorulamıyorsa varsayılan)
  --dokploy, --coolify
                     Bu sunucudaki Dokploy ya da Coolify paneline bir uygulama olarak kurar: betik
                     panelin API anahtarını, projeyi ve uygulamayı oluşturur, yayınlar; güncellemeyi
                     de panel üzerinden yapar. --domain verilirse web sayfasını panel sunar.
  --project AD       Panelde kurulacak proje (yoksa oluşturulur; varsayılan: Leaf Bot)
  --app AD           Paneldeki uygulamanın adı (varsayılan: Leaf Bot)
  --access-key ANAHTAR
                     Erişim anahtarını siz verin (en az 24 karakter; harf, rakam, - _ . ~).
                     Verilmezse rastgele üretilir.
  --dir KLASÖR       Kurulum klasörü (varsayılan: /opt/leafbot)
  --repo ADRES       Git deposu (varsayılan: esmworks/leafbot)
  --lang tr|en       İletilerin dili

Seçenek verilmeden bir terminalden kurulduğunda betik nereye kurulacağını sorar: bulduğu Dokploy ya
da Coolify paneline, Docker'a ya da Docker'sız doğrudan sunucuya.

Hesabınızdaki "Sunucu ekle" sayfasının verdiği komut, betikten önce bir LEAFBOT_INSTALL_CODE
satırı taşır; kurulum bitince sunucu o hesaba kendiliğinden bağlanır.
EOF
  else
    cat <<'EOF'
Usage: install.sh [command] [options]

Commands:
  install       Install, or update when already installed (default)
  update        Update to the latest release; settings and data stay
  status        State of the containers
  logs [service] Follow the logs (default: leafbot); without a terminal, print the last lines
  restart       Restart the containers
  access-key    Show the access key
  login         Sign in to your Leaf Bot account with an email code and link the server to it
  phone         Show the QR code that signs the phone app or the Chrome extension in to your account
  ask ...       Send a bot a message; with --wait, print its reply (leafbot ask --help)
  compose ...   Run docker compose with this installation's files
  rollback      Put back the newest snapshot taken before an update, with its version (--yes: no question)
  export [FILE] Export the server to move it to another machine
  import FILE   Bring an export's file into this installation
  detect        Only read the server and print JSON: system, memory, disk, Docker, panels, installations
  panel-projects --dokploy|--coolify
                Make the panel's API key and print its projects as JSON
  grant-access 'ssh-ed25519 ...'
                Let the desktop app's key log in as leafbot-admin, which can run only status, update,
                restart, logs and detect

Options:
  --domain NAME      The server's domain name (its DNS record must point at this server).
                     Without it, an sslip.io name made from its IP address.
  --version vX.Y.Z   Release to install (default: the latest release)
  --computer         Turn on the bots' desktops (8 GB of memory recommended)
  --no-computer      Turn off the bots' desktops
  --no-web           Install without Caddy and without a web page; you reach the server through your
                     Leaf Bot account. Chosen by itself when another program (e.g. Dokploy, Coolify)
                     uses port 80 or 443.
  --web              Serve a web page through Caddy on ports 80 and 443 (the default on a bare server)
  --native           Install without Docker: the server becomes a systemd service of its own user, with
                     its database embedded in its data folder. No web page and no bots' desktops.
  --docker           Install with Docker (the default when nobody can be asked)
  --dokploy, --coolify
                     Install into the Dokploy or Coolify panel on this server as an app: the script makes
                     the panel's API key, the project and the app and deploys it, and updates go through
                     the panel too. With --domain the panel serves the web page.
  --project NAME     The panel's project to install into (made if missing; default: Leaf Bot)
  --app NAME         The app's name in the panel (default: Leaf Bot)
  --access-key KEY   Choose the access key yourself (at least 24 characters: letters, digits, - _ . ~).
                     Without it, a random one is made.
  --dir FOLDER       Installation folder (default: /opt/leafbot)
  --repo URL         Git repository (default: esmworks/leafbot)
  --lang tr|en       Language of the messages

Run from a terminal without these options, the script asks where to install: into a Dokploy or Coolify
panel it finds, into Docker, or straight onto the server without Docker.

The command from your account's "Add a server" page carries a LEAFBOT_INSTALL_CODE line before the
script; the server then joins that account at the end of the install.
EOF
  fi
}

need_value() { [ "$2" -ge 2 ] || die "$1 bir değer ister" "$1 needs a value"; }

parse_args() {
  while [ $# -gt 0 ]; do
    case $1 in
      install | update | status | restart | access-key | login | phone | rollback | detect | panel-projects)
        COMMAND=$1
        shift
        ;;
      grant-access)
        need_value "$1" $#
        COMMAND=$1
        GRANT_KEY=$2
        shift 2
        ;;
      --json)
        # What detect, panel-projects and grant-access print anyway; taken so the commands read clearly.
        shift
        ;;
      logs | compose | export | import | ask)
        COMMAND=$1
        shift
        REST=("$@")
        return
        ;;
      help | -h | --help)
        usage
        exit 0
        ;;
      --domain)
        need_value "$1" $#
        DOMAIN=$2
        shift 2
        ;;
      --version)
        need_value "$1" $#
        VERSION=$2
        shift 2
        ;;
      --computer)
        COMPUTER=1
        shift
        ;;
      --no-computer)
        COMPUTER=0
        shift
        ;;
      --web)
        WEB=caddy
        shift
        ;;
      --no-web)
        WEB=none
        shift
        ;;
      --native)
        RUNTIME_FLAG=native
        shift
        ;;
      --docker)
        RUNTIME_FLAG=docker
        shift
        ;;
      --dokploy | --coolify)
        RUNTIME_FLAG=${1#--}
        shift
        ;;
      --project)
        need_value "$1" $#
        PANEL_PROJECT=$2
        shift 2
        ;;
      --app)
        need_value "$1" $#
        PANEL_APP_NAME=$2
        shift 2
        ;;
      --yes)
        YES=1
        shift
        ;;
      --sslip)
        # The default now; still taken, so commands written for earlier releases keep working.
        shift
        ;;
      --access-key)
        need_value "$1" $#
        ACCESS_KEY=$2
        shift 2
        ;;
      --dir)
        need_value "$1" $#
        DIR=$2
        shift 2
        ;;
      --repo)
        need_value "$1" $#
        REPO=$2
        shift 2
        ;;
      --lang)
        need_value "$1" $#
        case $2 in
          tr | en)
            UI=$2
            LANG_GIVEN=1
            ;;
          *) die "--lang tr ya da en olur" "--lang takes tr or en" ;;
        esac
        shift 2
        ;;
      --stage2)
        STAGE2=1
        shift
        ;;
      --ref)
        need_value "$1" $#
        REF=$2
        shift 2
        ;;
      *)
        usage >&2
        exit 2
        ;;
    esac
  done
}

ENV_FILE() { printf '%s/docker/.env' "$DIR"; }

# The last value of KEY in the env file, or nothing.
get_env() {
  local file
  file=$(ENV_FILE)
  [ -f "$file" ] || return 0
  sed -n "s/^[[:space:]]*$1=//p" "$file" | tail -n 1
}

# Replaces KEY's line in the env file, or appends it. The file holds secrets, so it stays 0600.
set_env() {
  local file tmp
  file=$(ENV_FILE)
  tmp=$(mktemp "$file.XXXXXX")
  grep -v "^[[:space:]]*$1=" "$file" >"$tmp" || true
  printf '%s=%s\n' "$1" "$2" >>"$tmp"
  chmod 600 "$tmp"
  mv "$tmp" "$file"
}

random_hex() { od -An -N32 -tx1 /dev/urandom | tr -d ' \n'; }

# Percent-encodes a string byte by byte, for a header that carries any text.
uri_encode() {
  local LC_ALL=C s=$1 i c n out=
  for ((i = 0; i < ${#s}; i++)); do
    c=${s:i:1}
    case $c in
      [A-Za-z0-9.~_-]) out+=$c ;;
      # A byte above 127 can come out negative where char is signed; the mask keeps it one byte.
      *)
        printf -v n '%d' "'$c"
        out+=$(printf '%%%02X' $((n & 255)))
        ;;
    esac
  done
  printf '%s' "$out"
}

# The files and settings every compose call uses. An installation made before the rename keeps its
# project name (see migrate_old_install), so compose finds its containers and volumes.
compose_base() {
  BASE=(-f "$DIR/docker/compose.yml" -f "$DIR/docker/compose.vps.yml" --env-file "$(ENV_FILE)")
  local project
  project=$(get_env COMPOSE_PROJECT_NAME)
  [ -z "$project" ] || BASE+=(-p "$project")
}

# Whether this installation's rows are still in its PostgreSQL container, for the server's next start to
# move into the embedded database (server/src/db/move.ts). Settled once a start after the move answered.
db_move_pending() {
  [ "$(get_env LEAFBOT_RUNTIME)" != native ] && [ -n "$(get_env POSTGRES_PASSWORD)" ] &&
    [ "$(get_env LEAFBOT_DB_MOVED)" != 1 ] && [ -z "$(get_env DATABASE_URL)" ]
}

# Whether a hosting panel runs on this server. Here rather than in docker/panel.sh: `detect` asks before
# any release is fetched.
dokploy_found() { docker ps --format '{{.Image}}' 2>/dev/null | grep -q '^dokploy/dokploy'; }
coolify_found() { [ -n "$(docker ps -q --filter 'name=^coolify$' 2>/dev/null)" ]; }
panel_found() {
  command -v docker >/dev/null 2>&1 || return 1
  case $1 in dokploy) dokploy_found ;; coolify) coolify_found ;; *) return 1 ;; esac
}

# Whether the installation runs in a hosting panel (see docker/panel.sh); RUNTIME, or the saved one.
is_panel() {
  case ${1:-$(get_env LEAFBOT_RUNTIME)} in dokploy | coolify) return 0 ;; esac
  return 1
}

# Logs are followed at a terminal; without one (the desktop app over SSH) the last lines are printed and
# the command returns.
follow_flag() { [ ! -t 1 ] || printf -- -f; }

compose() {
  # A panel owns its app's containers: compose here would make them again outside it.
  ! is_panel || die "Kapsayıcıları panel çalıştırıyor; bu işlem panelden yapılır." \
    "The panel runs the containers; this is done from the panel."
  compose_base
  local args=("${BASE[@]}")
  # The old database runs only until the server has moved its rows out.
  ! db_move_pending || args+=(--profile postgres)
  # Caddy runs unless the installation was made without a web page; one from before the setting has it.
  [ "$(get_env LEAFBOT_EDGE)" = none ] || args+=(--profile caddy)
  [ "$(get_env LEAFBOT_COMPUTER)" != 1 ] || args+=(--profile computer)
  [ "$(get_env LEAFBOT_WARP)" != 1 ] || args+=(--profile warp)
  docker compose "${args[@]}" "$@"
}

require_root() {
  [ "$(uname -s)" = Linux ] || die "Bu betik Linux sunucuda çalışır." "This script runs on a Linux server."
  [ "$(id -u)" = 0 ] || die "Root olarak çalıştırın (sudo ile)." "Run it as root (with sudo)."
}

require_installed() {
  [ -f "$(ENV_FILE)" ] && [ -f "$DIR/docker/compose.vps.yml" ] ||
    die "$DIR altında kurulum yok. Önce kurun: install.sh" "No installation in $DIR. Install first: install.sh"
}

manage() {
  require_installed
  if is_panel; then
    case $COMMAND in
      export | import | rollback)
        die "Panelde kurulu sunucunun yedeklerini, geri almayı ve taşımayı panel yapar (birim yedekleri); uygulamadaki şifreli tam yedek de kullanılabilir." \
          "For a server in a panel, backups, rollback and moving are the panel's (its volume backups); the password-sealed full backup in the app works too."
        ;;
    esac
    manage_panel
    return
  fi
  case $COMMAND in
    export)
      export_server
      return
      ;;
    import)
      import_server
      return
      ;;
    rollback)
      rollback
      return
      ;;
  esac
  if [ "$(get_env LEAFBOT_RUNTIME)" = native ]; then
    manage_native
    return
  fi
  case $COMMAND in
    status)
      compose ps
      local port
      port=$(get_env LEAFBOT_PORT)
      if curl -fsS --max-time 5 "http://127.0.0.1:${port:-4319}/api/health" >/dev/null 2>&1; then
        if [ "$(get_env LEAFBOT_EDGE)" = none ]; then
          say "Sunucu yanıt veriyor (web sayfası yok; hesabınızdan ulaşılır)." \
            "The server answers (no web page; reached through your account)."
        else
          say "Sunucu yanıt veriyor: https://$(get_env LEAFBOT_DOMAIN)" "The server answers: https://$(get_env LEAFBOT_DOMAIN)"
        fi
      else
        warn "Sunucu yanıt vermiyor; kayıtlara bakın: leafbot logs" "The server does not answer; see the logs: leafbot logs"
      fi
      ;;
    logs) compose logs $(follow_flag) --tail 200 "${REST[@]:-leafbot}" ;;
    restart)
      compose restart
      ! systemctl is-enabled --quiet "$(firewall_unit)" 2>/dev/null || systemctl restart "$(firewall_unit)"
      ;;
    access-key) get_env LEAFBOT_ACCESS_KEY ;;
    login)
      # Asks on the server's own data and database, in the language of this installation. The account
      # lists the server by its address, as the container's own name is its id.
      local env=(-e LANG="$UI" -e LEAFBOT_SERVER_NAME="$(get_env LEAFBOT_DOMAIN)")
      if compose ps --status running --services 2>/dev/null | grep -qx leafbot; then
        # The embedded database opens in one process only: the server stops while a container of its
        # own asks, and starts again however the command ends, reading the link as it starts.
        compose stop leafbot >/dev/null
        trap 'compose start leafbot >/dev/null; ! systemctl is-enabled --quiet "$(firewall_unit)" 2>/dev/null || systemctl restart "$(firewall_unit)"' EXIT
        say "Sunucu giriş bitene kadar durduruldu." "The server is stopped until the sign-in is done."
        compose run --rm --no-deps "${env[@]}" leafbot node dist/index.mjs login || true
      else
        # Stopped, or starting again after a failure: the server reads the link at its next start.
        compose run --rm --no-deps "${env[@]}" leafbot node dist/index.mjs login
        say "Sunucu çalışmıyor; başlatmak için: sudo leafbot restart" \
          "The server is not running; start it with: sudo leafbot restart"
      fi
      ;;
    phone)
      # Asks the running server for a one-time code of the account it is linked to.
      compose exec -e LANG="$UI" leafbot node dist/index.mjs phone
      ;;
    ask)
      # Inside the container the access key counts as local; -T passes a script's stdin and exit code.
      compose exec -T -e LANG="$UI" leafbot node dist/index.mjs ask ${REST[@]+"${REST[@]}"}
      ;;
    compose) compose "${REST[@]}" ;;
  esac
}

manage_native() {
  local unit port
  unit=$(server_unit)
  case $COMMAND in
    status)
      systemctl --no-pager --lines 0 status "$unit" || true
      port=$(get_env LEAFBOT_PORT)
      if curl -fsS --max-time 5 "http://127.0.0.1:${port:-4319}/api/health" >/dev/null 2>&1; then
        say "Sunucu yanıt veriyor (web sayfası yok; hesabınızdan ulaşılır)." \
          "The server answers (no web page; reached through your account)."
      else
        warn "Sunucu yanıt vermiyor; kayıtlara bakın: leafbot logs" "The server does not answer; see the logs: leafbot logs"
      fi
      ;;
    logs) journalctl -u "$unit" --no-pager $(follow_flag) -n 200 ;;
    restart) systemctl restart "$unit" ;;
    access-key) get_env LEAFBOT_ACCESS_KEY ;;
    login)
      # The embedded database opens in one process only: the server stops while the command asks, and
      # starts again however the command ends.
      systemctl stop "$unit"
      # Expanded now: the local name is gone by the time the script exits.
      trap "systemctl start $unit" EXIT
      native_node LANG="$UI" LEAFBOT_SERVER_NAME="$(get_env LEAFBOT_DOMAIN)" -- login || true
      ;;
    phone) native_node LANG="$UI" -- phone ;;
    ask) native_node LANG="$UI" -- ask ${REST[@]+"${REST[@]}"} ;;
    compose) die "Docker'sız kurulumda compose yok." "An installation without Docker has no compose." ;;
  esac
}

check_os() {
  [ -r /etc/os-release ] || die "/etc/os-release yok; Ubuntu ya da Debian gerekir." "No /etc/os-release; Ubuntu or Debian is needed."
  # Read in a subshell: the file sets VERSION, NAME and more, and VERSION would replace the release
  # chosen with --version, so the installer would fetch "24.04.3 LTS (Noble Numbat)".
  local id major pretty
  # shellcheck disable=SC1091
  id=$(. /etc/os-release && printf '%s' "${ID:-}")
  # shellcheck disable=SC1091
  major=$(. /etc/os-release && v=${VERSION_ID:-} && printf '%s' "${v%%.*}")
  # shellcheck disable=SC1091
  pretty=$(. /etc/os-release && printf '%s' "${PRETTY_NAME:-}")
  case "$id" in
    ubuntu) [ "${major:-0}" -ge 22 ] || die "Ubuntu 22.04 ya da sonrası gerekir." "Ubuntu 22.04 or later is needed." ;;
    debian) [ "${major:-0}" -ge 12 ] || die "Debian 12 ya da sonrası gerekir." "Debian 12 or later is needed." ;;
    *) die "Yalnızca Ubuntu (22.04+) ve Debian (12+) destekleniyor; bu sistem: ${pretty:-$id}" \
      "Only Ubuntu (22.04+) and Debian (12+) are supported; this system: ${pretty:-$id}" ;;
  esac
}

ensure_packages() {
  local missing=()
  command -v git >/dev/null 2>&1 || missing+=(git)
  command -v curl >/dev/null 2>&1 || missing+=(curl)
  [ -f /etc/ssl/certs/ca-certificates.crt ] || missing+=(ca-certificates)
  command -v ip >/dev/null 2>&1 || missing+=(iproute2)
  [ ${#missing[@]} -eq 0 ] && return 0
  step "Gerekli paketler kuruluyor: ${missing[*]}" "Installing required packages: ${missing[*]}"
  DEBIAN_FRONTEND=noninteractive apt-get update -qq
  DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends "${missing[@]}" >/dev/null
}

# The highest vX.Y.Z tag, or nothing when there is none (or the repository cannot be reached).
latest_release() {
  { git ls-remote --tags --refs "$1" 'v*' || true; } |
    sed -n 's|.*refs/tags/||p' | { grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' || true; } | sort -V | tail -n 1
}

# Stage 1: puts the chosen release into DIR.
fetch_source() {
  if [ -z "$REPO" ]; then
    if [ -d "$DIR/.git" ]; then REPO=$(git -C "$DIR" remote get-url origin); else REPO=$DEFAULT_REPO; fi
  fi
  REF=${VERSION:-$(latest_release "$REPO")}
  REF=${REF:-main}
  checkout "$REF"
  if [ ! -f "$DIR/docker/install.sh" ]; then
    [ "$REF" != main ] || die "$REPO deposunda kurulum betiği yok." "$REPO has no installer."
    [ -z "$VERSION" ] ||
      die "$REF bu kurulum betiğinden eski; daha yeni bir sürüm seçin ya da --version main." \
        "$REF is older than this installer; choose a newer release, or --version main."
    # Releases made before this installer existed cannot be installed with it.
    warn "En son sürüm ($REF) bu kurulum betiğinden eski; ana dal (main) kuruluyor." \
      "The latest release ($REF) is older than this installer; installing the main branch instead."
    REF=main
    checkout "$REF"
    [ -f "$DIR/docker/install.sh" ] || die "$REPO deposunda kurulum betiği yok." "$REPO has no installer."
  fi
}

checkout() {
  step "Leaf Bot $1 indiriliyor ($DIR)" "Fetching Leaf Bot $1 ($DIR)"
  if [ -d "$DIR/.git" ]; then
    git -C "$DIR" remote set-url origin "$REPO"
    git -C "$DIR" fetch --quiet --depth 1 origin "$1" ||
      die "$1 indirilemedi." "Could not fetch $1."
    git -C "$DIR" -c advice.detachedHead=false checkout --quiet --detach FETCH_HEAD ||
      die "$DIR içindeki dosyalarda yerel değişiklik var; görmek için: git -C $DIR status" \
        "Files in $DIR have local changes; see them with: git -C $DIR status"
  else
    if [ -e "$DIR" ] && [ -n "$(ls -A "$DIR")" ]; then
      die "$DIR boş değil ve bir Leaf Bot kurulumu değil." "$DIR is not empty and is not a Leaf Bot installation."
    fi
    git -c advice.detachedHead=false clone --quiet --depth 1 --branch "$1" "$REPO" "$DIR" ||
      die "$1 indirilemedi." "Could not fetch $1."
  fi
}

check_resources() {
  local mem_mb disk_gb
  mem_mb=$(($(sed -n 's/^MemTotal:[[:space:]]*\([0-9]*\).*/\1/p' /proc/meminfo) / 1024))
  [ "$mem_mb" -ge 1800 ] ||
    die "Bu sunucuda ${mem_mb} MB bellek var; en az 2 GB gerekir (4 GB önerilir)." \
      "This server has ${mem_mb} MB of memory; at least 2 GB is needed (4 GB recommended)."
  [ "$mem_mb" -ge 3600 ] ||
    warn "${mem_mb} MB bellek: çalışır, ama botların tarayıcıları için 4 GB önerilir." \
      "${mem_mb} MB of memory: it works, but 4 GB is recommended for the bots' browsers."
  if [ "$(effective_computer)" = 1 ] && [ "$mem_mb" -lt 7400 ]; then
    warn "Botların bilgisayarı belleğin yarısını alır; 8 GB önerilir, daha azında aynı anda daha az masaüstü açılır." \
      "The bots' desktops take half of the memory; 8 GB is recommended, and with less fewer of them run at once."
  fi
  disk_gb=$(($(df -Pk / | awk 'NR==2 {print $4}') / 1024 / 1024))
  [ "$disk_gb" -ge 10 ] ||
    warn "Diskte ${disk_gb} GB boş yer var; imajlar ve veriler için en az 10 GB önerilir." \
      "The disk has ${disk_gb} GB free; at least 10 GB is recommended for the images and data."
}

effective_computer() {
  if [ -n "$COMPUTER" ]; then printf '%s' "$COMPUTER"; else printf '%s' "$(get_env LEAFBOT_COMPUTER)"; fi
}

# The containers' memory, processor and process limits, and how many desktops run at once, from this
# machine. A gigabyte stays for the system, Docker and Caddy; the server, whose database runs inside it,
# gets the rest, or half of it when the bots' desktops take the other half. On a small machine the
# minimums may add up to more than it has; the server works out from its own limit how many turns it
# runs at once and holds a turn back while the memory has no room for it. Worked out again at every
# install and update, so a server moved to a bigger machine grows with it; LEAFBOT_SIZING=manual in
# docker/.env keeps numbers set there by hand.
size_containers() {
  [ "$(get_env LEAFBOT_SIZING)" != manual ] || return 0
  local mem_mb cpus usable server computer desktops
  mem_mb=$(($(sed -n 's/^MemTotal:[[:space:]]*\([0-9]*\).*/\1/p' /proc/meminfo) / 1024))
  cpus=$(nproc 2>/dev/null || echo 1)
  case "$cpus" in '' | *[!0-9]* | 0) cpus=1 ;; esac
  usable=$((mem_mb - 1024))
  [ "$usable" -ge 1024 ] || usable=1024
  if [ "$(effective_computer)" = 1 ]; then
    computer=$((usable / 2))
    [ "$computer" -ge 2048 ] || computer=2048
    server=$((usable - computer))
    [ "$server" -ge 1536 ] || server=1536
    # A desktop with its browser open takes about 350 MB; a gigabyte each leaves room for more tabs.
    desktops=$((computer / 1024))
    [ "$desktops" -le 16 ] || desktops=16
    set_env LEAFBOT_COMPUTER_MEM "${computer}m"
    # Docker refuses a limit above the machine's processors; one stays for the server.
    set_env LEAFBOT_COMPUTER_CPUS "$((cpus > 1 ? cpus - 1 : 1))"
    set_env LEAFBOT_COMPUTER_PIDS "$((desktops * 700 > 2048 ? desktops * 700 : 2048))"
    set_env LEAFBOT_COMPUTER_MAX "$desktops"
  else
    server=$usable
    [ "$server" -ge 1536 ] || server=1536
  fi
  set_env LEAFBOT_SERVER_MEM "${server}m"
  set_env LEAFBOT_SERVER_CPUS "$cpus"
  # Each turn runs an engine, the tools it starts and their threads, which all count here.
  set_env LEAFBOT_SERVER_PIDS "$((server / 3 > 512 ? server / 3 : 512))"
}

ensure_docker() {
  if ! command -v docker >/dev/null 2>&1; then
    step "Docker kuruluyor" "Installing Docker"
    # Docker's own installer: adds Docker's apt repository and installs Engine and the compose plugin.
    # A fresh private file, not a fixed name in /tmp, where another user could have put a file or a
    # link of their own that root would then run or write through.
    local installer
    installer=$(mktemp)
    curl -fsSL https://get.docker.com -o "$installer"
    sh "$installer" >/dev/null
    rm -f "$installer"
  fi
  systemctl enable --now docker >/dev/null 2>&1 || true
  local version
  version=$(docker version --format '{{.Server.Version}}' 2>/dev/null) ||
    die "Docker çalışmıyor: systemctl status docker" "Docker is not running: systemctl status docker"
  [ "${version%%.*}" -ge 26 ] ||
    die "Docker $version kurulu; 26 ya da sonrası gerekir. Güncelleyip yeniden deneyin." \
      "Docker $version is installed; 26 or later is needed. Update it and try again."
  docker compose version >/dev/null 2>&1 ||
    die "docker compose eklentisi yok: apt-get install docker-compose-plugin" \
      "The docker compose plugin is missing: apt-get install docker-compose-plugin"
}

is_private_ipv4() {
  case $1 in
    10.* | 127.* | 192.168.* | 169.254.* | 172.1[6-9].* | 172.2[0-9].* | 172.3[01].*) return 0 ;;
    100.6[4-9].* | 100.[7-9][0-9].* | 100.1[01][0-9].* | 100.12[0-7].*) return 0 ;;
    *) return 1 ;;
  esac
}

# The address this server reaches the internet from, if it is a public one. Read from the routing
# table rather than asked of an outside service.
public_ipv4() {
  local ip
  ip=$(ip -4 route get 1.1.1.1 2>/dev/null | sed -n 's/.* src \([0-9.]*\).*/\1/p')
  [ -n "$ip" ] && ! is_private_ipv4 "$ip" && printf '%s' "$ip"
}

# Whether port PORT of PROTO (tcp or udp) is in use on the host: by a listening socket, or published by a
# container. With Docker's userland proxy turned off a published port holds no socket, and Docker still
# refuses to publish it twice.
port_taken() {
  local proto=$1 port=$2 flag=t
  [ "$proto" = tcp ] || flag=u
  if ss -l${flag}nH 2>/dev/null | awk '{print $4}' | grep -Eq "[:.]$port\$"; then
    return 0
  fi
  # Entries such as 127.0.0.1:4319->4319/tcp or 0.0.0.0:49152-65535->49152-65535/udp.
  docker ps --format '{{.Ports}}' 2>/dev/null | tr ',' '\n' |
    awk -v port="$port" -v proto="$proto" '
      match($0, /:[0-9]+(-[0-9]+)?->/) && $0 ~ ("/" proto "[ \t]*$") {
        n = split(substr($0, RSTART + 1, RLENGTH - 3), r, "-")
        if (n == 1) r[2] = r[1]
        if (port + 0 >= r[1] + 0 && port + 0 <= r[2] + 0) found = 1
      }
      END { exit !found }'
}

# The compose project this installation runs as: compose.yml names it leafbot, and one from before the
# rename keeps yumakbot (see migrate_old_install).
project_name() {
  local project
  project=$(get_env COMPOSE_PROJECT_NAME)
  printf '%s' "${project:-leafbot}"
}

# This installation's containers of one service (-a: stopped ones too), found by the labels Docker
# Compose puts on them. Not through compose: it answers nothing when it cannot read the settings, and an
# installation would then take its own Caddy for another program.
own_containers() {
  local service=$1 where=(--filter "label=com.docker.compose.project.working_dir=$DIR/docker")
  shift
  # A panel starts them from a folder of its own, under a project name it made unique on the host.
  ! is_panel || where=()
  docker ps -q "$@" --filter "label=com.docker.compose.project=$(project_name)" ${where[@]+"${where[@]}"} \
    --filter "label=com.docker.compose.service=$service" 2>/dev/null || true
}

# Compose knows a project by its name only, and compose.yml fixes the name. Containers of that name
# started from another folder (a server set up by hand, or from another clone) would be taken for this
# installation's and replaced, database included, so the install stops instead.
check_project_free() {
  local dirs dir gone=1
  dirs=$(docker ps -a --filter "label=com.docker.compose.project=$(project_name)" \
    --format '{{.Label "com.docker.compose.project.working_dir"}}' 2>/dev/null | sort -u | grep -vx "$DIR/docker" || true)
  [ -n "$dirs" ] || return 0
  for dir in $dirs; do
    [ -e "$dir" ] && gone=
  done
  if [ -n "$gone" ]; then
    # Most likely this installation, moved to another folder. Its data is in Docker volumes named after
    # the project, so stopping the old containers loses nothing and the install then finds the volumes.
    die "Bu makinede '$(project_name)' adlı Leaf Bot kapsayıcıları artık olmayan bir klasörden başlatılmış ($(printf '%s' "$dirs" | tr '\n' ' ')); hiçbir şeye dokunulmadı. Kurulumu bu klasöre taşıdıysanız eski kapsayıcıları durdurun ve yeniden çalıştırın; veriler Docker birimlerinde kalır: docker compose -p $(project_name) down" \
      "Leaf Bot containers named '$(project_name)' on this machine were started from a folder that no longer exists ($(printf '%s' "$dirs" | tr '\n' ' ')); nothing was touched. If you moved the installation to this folder, stop the old containers and run this again; the data stays in the Docker volumes: docker compose -p $(project_name) down"
  fi
  die "Bu makinede '$(project_name)' adlı Leaf Bot kurulumu başka bir klasörden çalışıyor ($(printf '%s' "$dirs" | tr '\n' ' ')). Bu kurulum onu kendi kapsayıcıları sanıp veritabanıyla birlikte yeniden oluştururdu; hiçbir şeye dokunulmadı. O kurulumu kendi klasöründe güncelleyin ya da kaldırın." \
    "A Leaf Bot installation named '$(project_name)' runs on this machine from another folder ($(printf '%s' "$dirs" | tr '\n' ' ')). This install would take its containers for its own and recreate them, database included; nothing was touched. Update that installation in its own folder, or remove it."
}

# Whether ports 80 and 443 can go to this installation's Caddy: free, or held by that Caddy already.
web_ports_free() {
  [ -z "$(own_containers caddy)" ] || return 0
  ! port_taken tcp 80 && ! port_taken tcp 443
}

# EDGE=caddy: the server's own web page, through Caddy on ports 80 and 443 with a Let's Encrypt
# certificate. EDGE=none: no web page; the app, the phone and www.leafbot.app reach the server through the
# Leaf Bot account, which needs no port, so it can sit beside a hosting panel whose proxy holds 80 and 443.
# The choice is saved, so an update keeps it. An installation from before the setting has a Caddy
# container and keeps it; a fresh one, or one whose first install stopped before anything started, goes by
# whether the ports are free.
choose_edge() {
  EDGE=$(get_env LEAFBOT_EDGE)
  case $EDGE in caddy | none) ;; *) EDGE= ;; esac
  [ -z "$WEB" ] || EDGE=$WEB
  if [ -z "$EDGE" ]; then
    if [ -n "$(own_containers caddy -a)" ] || web_ports_free; then
      EDGE=caddy
    elif [ -n "$DOMAIN" ]; then
      die "80 ya da 443 numaralı bağlantı noktasını başka bir program kullanıyor (ör. Dokploy, Coolify, nginx), bu yüzden $DOMAIN adresi bu kurulumdan sunulamaz. --domain olmadan kurun: sunucuya Leaf Bot hesabınızdan ulaşırsınız. Alan adını panelinizden bağlamak için bkz. docker/README.md." \
        "Another program uses port 80 or 443 (e.g. Dokploy, Coolify, nginx), so this installation cannot serve $DOMAIN. Install without --domain: you reach the server through your Leaf Bot account. To route the domain from your panel, see docker/README.md."
    else
      EDGE=none
    fi
  fi
  if [ "$EDGE" = none ]; then
    [ -z "$DOMAIN" ] ||
      die "--domain web sayfası ister; --no-web ile birlikte verilmez." "--domain needs the web page; it does not go with --no-web."
    say "Web sayfası olmadan kuruluyor (80 ve 443'e dokunulmaz); sunucuya Leaf Bot hesabınızdan ulaşırsınız." \
      "Installing without a web page (ports 80 and 443 are left alone); you reach the server through your Leaf Bot account."
  elif ! web_ports_free; then
    die "80 ya da 443 numaralı bağlantı noktasını başka bir program kullanıyor (ör. Dokploy, Coolify, nginx). Onu kapatın ya da web sayfası olmadan kurun: --no-web" \
      "Another program uses port 80 or 443 (e.g. Dokploy, Coolify, nginx). Stop it, or install without a web page: --no-web"
  fi
}

choose_domain() {
  # An installed server keeps the address its apps and links already use.
  DOMAIN=${DOMAIN:-$(get_env LEAFBOT_DOMAIN)}
  local ip
  ip=$(public_ipv4 || true)
  if [ -z "$DOMAIN" ]; then
    if [ -n "$ip" ]; then
      DOMAIN="${ip//./-}.sslip.io"
    elif [ "$EDGE" = none ]; then
      # Without a web page the name only labels the server in the account. A host name may hold
      # characters a name here may not, such as _; they become -.
      DOMAIN=$( (hostname 2>/dev/null || true) | tr -c 'A-Za-z0-9.\n' '-' | sed 's/^[.-]*//; s/[.-]*$//')
      DOMAIN=${DOMAIN:-leafbot}
    else
      die "Bu sunucunun genel IPv4 adresi bulunamadı (NAT arkasında olabilir). --domain ile bu sunucuyu gösteren bir ad verin; alan adınız yoksa genel adresinizden: 1-2-3-4.sslip.io gibi." \
        "Could not find this server's public IPv4 address (it may be behind NAT). Give a name that points at it with --domain; without a domain, one made from the public address works: like 1-2-3-4.sslip.io."
    fi
  fi
  DOMAIN=$(printf '%s' "$DOMAIN" | tr '[:upper:]' '[:lower:]')
  DOMAIN=${DOMAIN#https://}
  DOMAIN=${DOMAIN#http://}
  DOMAIN=${DOMAIN%%/*}
  local name='^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$'
  [ "$EDGE" = caddy ] || name='^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$'
  [[ $DOMAIN =~ $name ]] ||
    die "Geçersiz alan adı: $DOMAIN" "Not a valid domain name: $DOMAIN"
  [ "$EDGE" = caddy ] || return 0
  if [ -n "$ip" ] && command -v getent >/dev/null 2>&1; then
    local resolved
    resolved=$( (getent ahostsv4 "$DOMAIN" 2>/dev/null || true) | awk '{print $1}' | sort -u | tr '\n' ' ')
    case " $resolved " in
      *" $ip "*) ;;
      *) warn "$DOMAIN şu an bu sunucuyu ($ip) göstermiyor (${resolved:-kayıt yok}). DNS kaydı düzelince HTTPS sertifikası kendiliğinden alınır." \
        "$DOMAIN does not point at this server ($ip) yet (${resolved:-no record}). Once the DNS record is right, the HTTPS certificate is fetched by itself." ;;
    esac
  fi
}

# The app was called Yumak Bot before Leaf Bot. An installation made then keeps its settings under
# YUMAKBOT_ names, its data in Docker volumes and a database named after the old project, its egress
# bridge as yumakbot0 and its Tailscale machine as yumakbot. The settings get the new names once; the
# names that hold data or an address are pinned, so the update finds the same volumes, database,
# bridge and address.
migrate_old_install() {
  local file tmp
  file=$(ENV_FILE)
  [ -f "$file" ] && grep -q '^[[:space:]]*YUMAKBOT_' "$file" || return 0
  step "Yumak Bot ayarları Leaf Bot adına taşınıyor" "Carrying the Yumak Bot settings over to Leaf Bot"
  tmp=$(mktemp "$file.XXXXXX")
  sed 's/^\([[:space:]]*\)YUMAKBOT_/\1LEAFBOT_/' "$file" >"$tmp"
  chmod 600 "$tmp"
  mv "$tmp" "$file"
  [ -n "$(get_env COMPOSE_PROJECT_NAME)" ] || set_env COMPOSE_PROJECT_NAME yumakbot
  [ -n "$(get_env POSTGRES_USER)" ] || set_env POSTGRES_USER yumakbot
  [ -n "$(get_env POSTGRES_DB)" ] || set_env POSTGRES_DB yumakbot
  [ -n "$(get_env LEAFBOT_BRIDGE)" ] || set_env LEAFBOT_BRIDGE yumakbot0
  [ -n "$(get_env TAILSCALE_HOSTNAME)" ] || set_env TAILSCALE_HOSTNAME yumakbot
}

write_env() {
  local file
  file=$(ENV_FILE)
  if [ ! -f "$file" ]; then
    (
      umask 077
      printf '# Written by docker/install.sh, which keeps the values below on updates. See docker/.env.example.\n' >"$file"
    )
  fi
  chmod 600 "$file"
  # Hex values: they go into compose files as they are. No PostgreSQL password for a new installation:
  # the database is embedded in the data volume; one made before keeps its own until its rows moved.
  local key
  for key in LEAFBOT_COMPUTER_TOKEN LEAFBOT_PROXY_SECRET; do
    [ -n "$(get_env "$key")" ] || set_env "$key" "$(random_hex)"
  done
  local allowed='^[A-Za-z0-9._~-]{24,}$'
  if [ -n "$ACCESS_KEY" ]; then
    [[ $ACCESS_KEY =~ $allowed ]] ||
      die "Erişim anahtarı en az 24 karakter olmalı ve yalnızca harf, rakam ve - _ . ~ içermeli." \
        "The access key must be at least 24 characters of letters, digits and - _ . ~ only."
    set_env LEAFBOT_ACCESS_KEY "$ACCESS_KEY"
  elif [ -z "$(get_env LEAFBOT_ACCESS_KEY)" ]; then
    set_env LEAFBOT_ACCESS_KEY "$(random_hex)"
  fi
  set_env LEAFBOT_DOMAIN "$DOMAIN"
  # Servers installed from main for a while got a name under leafbot.cloud from a names service that no
  # longer runs. Such a server keeps its name; the token for renewing it is of no use any more.
  [ -z "$(get_env LEAFBOT_NAME_TOKEN)" ] || set_env LEAFBOT_NAME_TOKEN ''
  [ -z "$(get_env LEAFBOT_NAMES_URL)" ] || set_env LEAFBOT_NAMES_URL ''
  set_env LEAFBOT_EDGE "$EDGE"
  set_env LEAFBOT_RUNTIME "$RUNTIME"
  if [ "$EDGE" = caddy ]; then
    set_env LEAFBOT_PUBLIC_URL "https://$DOMAIN"
    set_env LEAFBOT_ALLOWED_HOSTS "$DOMAIN"
    set_env LEAFBOT_SECURE_COOKIES 1
  elif [ "$(get_env LEAFBOT_PUBLIC_URL)" = "https://$DOMAIN" ]; then
    # The address an earlier run wrote for Caddy, which does not run now. One the person set (a domain
    # routed from their panel) stays.
    set_env LEAFBOT_PUBLIC_URL ''
    set_env LEAFBOT_ALLOWED_HOSTS ''
    set_env LEAFBOT_SECURE_COOKIES 0
  fi
  [ -n "$(get_env LEAFBOT_PORT)" ] || set_env LEAFBOT_PORT 4319
  set_env LEAFBOT_VERSION "$IMAGE_TAG"
  local computer
  computer=$(effective_computer)
  set_env LEAFBOT_COMPUTER "${computer:-0}"
  if [ "$computer" = 1 ]; then
    set_env LEAFBOT_COMPUTER_URL http://computer-api:4320
  else
    set_env LEAFBOT_COMPUTER_URL ''
  fi
  set_env LEAFBOT_INSTALL_LANG "$UI"
}

# A server that has never started takes a loopback port and a bridge no one else on the host uses: beside
# a hosting panel, an installation run from the panel may already hold 4319 and leafbot0, and a bridge
# name can belong to one network only. A server that has run keeps its own, which the check would
# otherwise see as taken. A container whose start failed, for instance because its port was taken
# meanwhile, holds nothing, so it does not count as having run.
claim_port_and_bridge() {
  local port n bridge id
  if [ "$RUNTIME" = native ]; then
    ! native_installed || return 0
  else
    for id in $(own_containers leafbot -a); do
      [ "$(docker inspect -f '{{.State.StartedAt}}' "$id" 2>/dev/null)" = 0001-01-01T00:00:00Z ] || return 0
    done
  fi
  port=$(get_env LEAFBOT_PORT)
  if port_taken tcp "${port:=4319}"; then
    local taken=$port
    port=
    for n in $(seq 4319 10 4419); do
      port_taken tcp "$n" || {
        port=$n
        break
      }
    done
    [ -n "$port" ] ||
      die "4319-4419 arasında boş bağlantı noktası yok; docker/.env içinde LEAFBOT_PORT verin." \
        "No free port between 4319 and 4419; set LEAFBOT_PORT in docker/.env."
    say "$taken numaralı bağlantı noktası kullanılıyor; sunucu 127.0.0.1:$port üzerinde dinleyecek." \
      "Port $taken is in use; the server will listen on 127.0.0.1:$port."
    set_env LEAFBOT_PORT "$port"
  fi
  # Without Docker there is no bridge.
  [ "$RUNTIME" != native ] || return 0
  # Networks outlive containers that never started or were removed by hand; the bridge of this
  # installation's own network is not taken.
  ! docker network inspect "$(project_name)_egress" >/dev/null 2>&1 || return 0
  bridge=$(get_env LEAFBOT_BRIDGE)
  bridge=${bridge:-leafbot0}
  if ip link show "$bridge" >/dev/null 2>&1; then
    bridge=
    for n in $(seq 0 9); do
      ip link show "leafbot$n" >/dev/null 2>&1 || {
        bridge=leafbot$n
        break
      }
    done
    [ -n "$bridge" ] ||
      die "leafbot0-leafbot9 köprülerinin hepsi kullanılıyor; docker/.env içinde LEAFBOT_BRIDGE verin." \
        "The bridges leafbot0-leafbot9 are all in use; set LEAFBOT_BRIDGE in docker/.env."
  fi
  set_env LEAFBOT_BRIDGE "$bridge"
}

start_containers() {
  local server=ghcr.io/esmworks/leafbot-server:$IMAGE_TAG
  local computer=ghcr.io/esmworks/leafbot-computer:$IMAGE_TAG
  local pull=()
  UP_BUILD=()
  ! db_move_pending || pull+=(db)
  [ "$EDGE" = none ] || pull+=(caddy)
  step "İmajlar indiriliyor" "Pulling the images"
  # With no service named compose would pull them all, the server's too.
  [ ${#pull[@]} -eq 0 ] || compose pull --quiet "${pull[@]}"
  if [[ $REF =~ ^v[0-9] ]] && docker pull --quiet "$server" >/dev/null 2>&1 &&
    { [ "$(get_env LEAFBOT_COMPUTER)" != 1 ] || docker pull --quiet "$computer" >/dev/null 2>&1; }; then
    :
  else
    UP_BUILD=(--build)
    warn "$REF için hazır imaj yok; imajlar bu sunucuda derleniyor. Bu 10-20 dakika sürer ve 4 GB'tan az bellekte yarıda kalabilir." \
      "There is no ready-made image for $REF; the images are built on this server. This takes 10-20 minutes and can fail with less than 4 GB of memory."
  fi
  # The images are in place, so the server stops only now, for the snapshot.
  snapshot_docker
  compose_base
  if [ "$(get_env LEAFBOT_COMPUTER)" != 1 ]; then
    # A desktop service left from an earlier installation with --computer.
    docker compose "${BASE[@]}" --profile computer rm --stop --force computer >/dev/null 2>&1 || true
  fi
  if [ "$EDGE" = none ]; then
    # Caddy left from an earlier installation with a web page, now made with --no-web.
    docker compose "${BASE[@]}" --profile caddy rm --stop --force caddy >/dev/null 2>&1 || true
  fi
  step "Kapsayıcılar başlatılıyor" "Starting the containers"
  # --remove-orphans: the server's service was called yumakbot before the rename, and its old
  # container would keep holding the port.
  if db_move_pending; then
    # The services that wait for a healthy server would hold `compose up` for the whole move, and
    # fail it once a long one outlasts the server's grace period: the server starts alone, after
    # PostgreSQL answers, and start_rest brings the others once it has moved the rows.
    compose up -d --remove-orphans db
    wait_container_healthy db 60 ||
      die "PostgreSQL kapsayıcısı açılmadı; veritabanı taşınamaz. Kayıtlar: leafbot logs db" \
        "The PostgreSQL container did not start; the database cannot be moved. Logs: leafbot logs db"
    compose up -d --no-deps "${UP_BUILD[@]}" leafbot
  else
    compose up -d --remove-orphans "${UP_BUILD[@]}"
  fi
}

# The services start_containers held back while the server moved its database.
start_rest() {
  # They wait for Docker to call the server healthy, which its next check after the first answer does.
  wait_container_healthy leafbot 60 ||
    die "Sunucu yanıt verdi ama Docker onu sağlıklı saymadı. Kayıtlar: leafbot logs" \
      "The server answered but Docker does not count it healthy. Logs: leafbot logs"
  compose up -d --remove-orphans "${UP_BUILD[@]}"
}

# Whether a service's container is healthy within TRIES two-second tries.
wait_container_healthy() {
  local id
  for _ in $(seq 1 "$2"); do
    id=$(compose ps -q "$1" 2>/dev/null | head -n 1)
    [ -z "$id" ] || [ "$(docker inspect -f '{{.State.Health.Status}}' "$id" 2>/dev/null)" != healthy ] || return 0
    sleep 2
  done
  return 1
}

# Whether the server answers within three minutes, or within TRIES two-second tries.
wait_healthy_status() {
  local port tries=${1:-90}
  port=$(get_env LEAFBOT_PORT)
  step "Sunucunun açılması bekleniyor" "Waiting for the server to start"
  for _ in $(seq 1 "$tries"); do
    if curl -fsS --max-time 3 "http://127.0.0.1:${port:-4319}/api/health" >/dev/null 2>&1; then
      return 0
    fi
    sleep 2
  done
  return 1
}

wait_healthy() {
  wait_healthy_status ||
    die "Sunucu 3 dakikada açılmadı. Kayıtlar: leafbot logs" "The server did not start within 3 minutes. Logs: leafbot logs"
}

# The first start after PostgreSQL moves its rows into the embedded database, which takes a while on a
# large one: waited for up to an hour, unless the server keeps failing (it says why in its logs).
wait_db_move() {
  local port id i
  port=$(get_env LEAFBOT_PORT)
  step "Veritabanı veri klasörüne taşınıyor (bir kez; büyük bir veritabanında uzun sürebilir)" \
    "Moving the database into the data folder (once; it can take a while for a large one)"
  for i in $(seq 1 1800); do
    if curl -fsS --max-time 3 "http://127.0.0.1:${port:-4319}/api/health" >/dev/null 2>&1; then
      return 0
    fi
    if [ $((i % 5)) -eq 0 ]; then
      id=$(own_containers leafbot -a | head -n 1)
      if [ -n "$id" ] && [ "$(docker inspect -f '{{.RestartCount}}' "$id" 2>/dev/null || echo 0)" -ge 3 ]; then
        die "Sunucu veritabanını taşırken durdu. Kayıtlar: leafbot logs" \
          "The server stopped while moving the database. Logs: leafbot logs"
      fi
    fi
    sleep 2
  done
  die "Veritabanı bir saatte taşınmadı. Kayıtlar: leafbot logs" "The database did not move within an hour. Logs: leafbot logs"
}

# Once a start after the move answered, the old database container goes; its volume stays.
finish_db_move() {
  db_move_pending || return 0
  # An answering server is not yet proof the rows moved: the server's own note says so.
  case $(compose exec -T leafbot cat /data/db-moved 2>/dev/null || true) in
    *'"from":"postgres"'* | *'"empty":true'*) ;;
    *)
      warn "Sunucu veritabanının taşındığını yazmadı; PostgreSQL kapsayıcısı yerinde bırakıldı. Kayıtlar: leafbot logs" \
        "The server did not note that the database moved; the PostgreSQL container is left in place. Logs: leafbot logs"
      return 0
      ;;
  esac
  set_env LEAFBOT_DB_MOVED 1
  compose_base
  docker compose "${BASE[@]}" --profile postgres rm --stop --force db >/dev/null 2>&1 || true
  say "Veritabanı veri klasörüne taşındı ve PostgreSQL kapsayıcısı kaldırıldı. Eski verisi $(project_name)_db biriminde duruyor; gerek kalmadığında: docker volume rm $(project_name)_db" \
    "The database moved into the data folder and the PostgreSQL container was removed. Its old data stays in the $(project_name)_db volume; when you no longer need it: docker volume rm $(project_name)_db"
}

wait_https() {
  step "HTTPS sertifikası bekleniyor ($DOMAIN)" "Waiting for the HTTPS certificate ($DOMAIN)"
  for _ in $(seq 1 30); do
    if curl -fsS --max-time 5 "https://$DOMAIN/api/health" >/dev/null 2>&1; then
      return 0
    fi
    sleep 4
  done
  warn "https://$DOMAIN henüz yanıt vermiyor. DNS kaydının bu sunucuyu gösterdiğine ve sağlayıcınızın güvenlik duvarında 80 ve 443 numaralı bağlantı noktalarının açık olduğuna bakın; sertifika sonra kendiliğinden alınır. Kayıtlar: leafbot logs caddy" \
    "https://$DOMAIN does not answer yet. Check that the DNS record points at this server and that your provider's firewall allows ports 80 and 443; the certificate is then fetched by itself. Logs: leafbot logs caddy"
}

# Before the containers start: compose.yml reads LEAFBOT_APPARMOR when it creates them.
setup_apparmor() {
  step "AppArmor ayarlanıyor" "Setting up AppArmor"
  sh "$DIR/docker/apparmor.sh" --env "$(ENV_FILE)" >/dev/null
}

# The firewall unit of this installation. Installations on one host differ by compose project (see
# check_project_free), so the unit is named after it; the usual project keeps the name it always had.
firewall_unit() {
  case $(project_name) in
    leafbot | yumakbot) printf 'leafbot-firewall.service' ;;
    *) printf 'leafbot-firewall-%s.service' "$(project_name)" ;;
  esac
}

# Ports on the host the bots' containers may connect to (firewall.sh's HOST_PORTS), kept in .env as
# LEAFBOT_HOST_PORTS. The firewall turns away every connection to the host itself, which on a host that
# also runs a TURN server (coturn, often beside a hosting panel) includes the server's own way to TURN:
# browsers then cannot reach the server. TURN's ports are open to everyone anyway, so when something
# listens on 3478 and the setting was never written, they are opened with coturn's default relay range.
# A value the person wrote, empty included, stays.
choose_host_ports() {
  local entry entries
  if ! grep -q '^[[:space:]]*LEAFBOT_HOST_PORTS=' "$(ENV_FILE)" &&
    { port_taken udp 3478 || port_taken tcp 3478; }; then
    set_env LEAFBOT_HOST_PORTS 'udp/3478 tcp/3478 udp/49152:65535'
    say "Bu makinede bir TURN sunucusu (3478) çalışıyor; botların kapsayıcılarına onun portları açıldı. Değiştirmek için: docker/.env içinde LEAFBOT_HOST_PORTS" \
      "A TURN server (3478) runs on this machine; its ports were opened to the bots' containers. To change them: LEAFBOT_HOST_PORTS in docker/.env"
  fi
  # Checked here too, so a typo stops the install with a reason instead of a failed unit.
  read -ra entries <<<"$(get_env LEAFBOT_HOST_PORTS)"
  for entry in ${entries[@]+"${entries[@]}"}; do
    [[ $entry =~ ^(tcp|udp)/[0-9]{1,5}(:[0-9]{1,5})?$ ]] ||
      die "LEAFBOT_HOST_PORTS: '$entry' tcp/PORT, udp/PORT ya da udp/İLK:SON olmalı" \
        "LEAFBOT_HOST_PORTS: '$entry' must be tcp/PORT, udp/PORT or udp/FIRST:LAST"
  done
}

setup_host() {
  step "Güvenlik duvarı ayarlanıyor" "Setting up the firewall"
  # Docker starts the containers again after a reboot; this service puts the egress rules back each
  # time, and again whenever Docker restarts (Docker keeps the chain but the rules go with a reboot).
  # The unit was named after Yumak Bot before the rename, and every installation used the name
  # leafbot-firewall before units were named after their compose project. An old unit goes only when it
  # runs this installation's script; one of another installation on the host stays.
  local unit old bridge host_ports
  unit=$(firewall_unit)
  for old in yumakbot-firewall.service leafbot-firewall.service; do
    [ "$old" != "$unit" ] && [ -f "/etc/systemd/system/$old" ] || continue
    grep -qF "ExecStart=$DIR/docker/firewall.sh" "/etc/systemd/system/$old" || continue
    systemctl disable --now --quiet "$old" 2>/dev/null || true
    rm -f "/etc/systemd/system/$old"
  done
  bridge=$(get_env LEAFBOT_BRIDGE)
  choose_host_ports
  host_ports=$(get_env LEAFBOT_HOST_PORTS)
  cat >"/etc/systemd/system/$unit" <<EOF
[Unit]
Description=Leaf Bot egress firewall (keeps the bots' containers away from private addresses)
After=docker.service
Requires=docker.service
PartOf=docker.service

[Service]
Type=oneshot
RemainAfterExit=yes
Environment=BRIDGE=${bridge:-leafbot0}
Environment="HOST_PORTS=$host_ports"
ExecStart=$DIR/docker/firewall.sh --wait

[Install]
WantedBy=multi-user.target docker.service
EOF
  systemctl daemon-reload
  systemctl enable --quiet "$unit"
  # The bridge exists only once the containers are up, so start_containers runs first.
  systemctl restart "$unit"
  if [ "$EDGE" = caddy ] && command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -q '^Status: active'; then
    ufw allow 80/tcp >/dev/null
    ufw allow 443/tcp >/dev/null
    ufw allow 443/udp >/dev/null
  fi
  if [ -f /etc/systemd/system/leafbot-name.timer ]; then
    # The daily renewal of a leafbot.cloud name, on servers installed while the names service ran.
    systemctl disable --now --quiet leafbot-name.timer 2>/dev/null || true
    rm -f /etc/systemd/system/leafbot-name.timer /etc/systemd/system/leafbot-name.service
    systemctl daemon-reload
  fi
  install_command
}

# The `leafbot` command, which runs this script for the installation.
install_command() {
  cat >/usr/local/bin/leafbot <<EOF
#!/bin/sh
# Manages the Leaf Bot installation in $DIR; see $DIR/docker/install.sh --help.
exec bash "$DIR/docker/install.sh" --dir "$DIR" "\$@"
EOF
  chmod 755 /usr/local/bin/leafbot
  # The command was called yumakbot before the rename; that name keeps working.
  [ ! -e /usr/local/bin/yumakbot ] || ln -sf leafbot /usr/local/bin/yumakbot
}

# Redeems the install code the command came with, on the running server. A code lasts 15 minutes and
# the install may take longer, so a code that no longer works never fails the install: the summary
# then points at `leafbot login`.
link_account() {
  [ -n "$INSTALL_CODE" ] || return 0
  step "Sunucu Leaf Bot hesabınıza bağlanıyor" "Linking the server to your Leaf Bot account"
  if ! [[ $INSTALL_CODE =~ ^[A-Za-z0-9]{5}(-?[A-Za-z0-9]{5}){3}$ ]]; then
    warn "Komuttaki kurulum kodu geçersiz." "The install code in the command is not valid."
    return 0
  fi
  if is_panel "$RUNTIME"; then
    panel_link_account
    return 0
  fi
  if [ "$RUNTIME" = native ]; then
    # The embedded database opens in one process only, so the server stops while the command links it.
    systemctl stop "$(server_unit)"
    if printf '%s\n' "$INSTALL_CODE" |
      native_node LANG="$UI" LEAFBOT_SERVER_NAME="$(get_env LEAFBOT_DOMAIN)" -- login --code; then
      LINKED=1
    else
      warn "Sunucu hesabınıza bağlanamadı. Kurulum tamam; bağlamak için: sudo leafbot login" \
        "The server could not be linked to your account. The install is complete; to link it: sudo leafbot login"
    fi
    systemctl start "$(server_unit)"
    return 0
  fi
  local env=(-e LANG="$UI" -e LEAFBOT_SERVER_NAME="$(get_env LEAFBOT_DOMAIN)")
  # Piped in, not passed as an argument, so `ps` does not show it.
  # The embedded database opens in one process only, so the server stops while a container of its own
  # links it, and reads the link as it starts again.
  compose stop leafbot >/dev/null
  if printf '%s\n' "$INSTALL_CODE" | compose run --rm --no-deps -T "${env[@]}" leafbot node dist/index.mjs login --code; then
    LINKED=1
  else
    warn "Sunucu hesabınıza bağlanamadı. Kurulum tamam; bağlamak için: sudo leafbot login" \
      "The server could not be linked to your account. The install is complete; to link it: sudo leafbot login"
  fi
  compose start leafbot >/dev/null
  ! systemctl is-enabled --quiet "$(firewall_unit)" 2>/dev/null || systemctl restart "$(firewall_unit)"
  wait_healthy_status >/dev/null || true
}

summary() {
  printf '\n'
  say "Leaf Bot hazır." "Leaf Bot is ready."
  if [ "$EDGE" = caddy ]; then
    say "  Adres:          https://$DOMAIN" "  Address:     https://$DOMAIN"
  else
    say "  Web sayfası:    yok; sunucuya Leaf Bot hesabınızdan ulaşırsınız" \
      "  Web page:    none; you reach the server through your Leaf Bot account"
  fi
  # Shown only on a terminal: when run from cloud-init the output lands in a log file.
  if [ -t 1 ]; then
    say "  Erişim anahtarı: $(get_env LEAFBOT_ACCESS_KEY)" "  Access key:  $(get_env LEAFBOT_ACCESS_KEY)"
  else
    say "  Erişim anahtarı: sudo leafbot access-key ile görün" "  Access key:  see it with sudo leafbot access-key"
  fi
  printf '\n'
  if [ -n "$LINKED" ]; then
    say "Leaf Bot hesabınıza bağlandı. Botlarınıza www.leafbot.app/bots adresinden ya da hesabınızla girdiğiniz uygulamadan ulaşın." \
      "Leaf Bot is connected to your account. Reach your bots at www.leafbot.app/bots, or in the app signed in with your account."
  else
    say "Botlarınıza Leaf Bot hesabınızla ulaşırsınız; önce sunucuyu hesabınıza bağlayın: sudo leafbot login" \
      "You reach your bots through your Leaf Bot account; first link the server to it: sudo leafbot login"
  fi
  say "Telefon uygulamasını ya da Chrome eklentisini bağlamak için: sudo leafbot phone" \
    "To sign the phone app or the Chrome extension in: sudo leafbot phone"
  say "Komutlar: leafbot status | logs | update | restart | access-key | login | phone | rollback | export | import" \
    "Commands: leafbot status | logs | update | restart | access-key | login | phone | rollback | export | import"
  if [ "$RUNTIME" = native ]; then
    say "Yedek: uygulamadaki şifreli tam yedek, sudo leafbot export ya da $(native_data) klasörü ile $DIR/docker/.env." \
      "Backups: the password-sealed full backup in the app, sudo leafbot export, or $(native_data) together with $DIR/docker/.env."
  else
    say "Yedek: uygulamadaki şifreli tam yedek, sudo leafbot export ya da $DIR/docker/.env dosyası ile Docker birimleri." \
      "Backups: the password-sealed full backup in the app, sudo leafbot export, or $DIR/docker/.env together with the Docker volumes."
  fi
  say "Güncellemeden önceki yedekler: $(backup_root) (geri koymak için: sudo leafbot rollback)" \
    "Snapshots taken before updates: $(backup_root) (to put one back: sudo leafbot rollback)"
}

# --- Without Docker ---------------------------------------------------------------------------------------
# docker/install.sh --native runs the server as a systemd service of its own user, with the embedded
# database (PGlite) in its data folder: on a small server that runs only Leaf Bot, Docker and its images
# are memory and upkeep the server does not need. What the
# containers gave is kept another way: the release's files belong to root and the service may write only
# its own folder, user namespaces stay available for the bots' sandboxes, and the egress firewall matches
# the service's user instead of a bridge (see docker/firewall.sh).
#
#   $DIR/runtime/node             Node 22 from nodejs.org, checked against its SHA-256 list
#   $DIR/runtime/releases/<key>   the server's files: the release's bundle, or built from the checkout
#   $DIR/runtime/current          the release that runs
#   $DIR/runtime/browsers         the bots' Chromium
#   $DIR/runtime/server.env       the server's settings, made from docker/.env
#   /var/lib/<user>/data          everything the server keeps

# docker, native, dokploy or coolify; RUNTIME_FLAG is the option or the answer to the question, RUNTIME
# the choice this run makes.
choose_runtime() {
  RUNTIME=$(get_env LEAFBOT_RUNTIME)
  case $RUNTIME in docker | native | dokploy | coolify) ;; *) RUNTIME= ;; esac
  # An installation from before the setting runs in Docker.
  [ -n "$RUNTIME" ] || [ -z "$(get_env LEAFBOT_VERSION)" ] || RUNTIME=docker
  if [ -n "$RUNTIME_FLAG" ] && [ -n "$RUNTIME" ] && [ "$RUNTIME_FLAG" != "$RUNTIME" ] && is_panel "$RUNTIME"; then
    die "Bu klasördeki kurulum $RUNTIME panelinde çalışıyor; yerinde değiştirilemez. Başka bir kurulum için başka bir klasör verin: --dir /opt/leafbot2" \
      "The installation in this folder runs in $RUNTIME and cannot be switched in place. For another installation, give another folder: --dir /opt/leafbot2"
  fi
  if [ -n "$RUNTIME_FLAG" ] && [ -n "$RUNTIME" ] && [ "$RUNTIME_FLAG" != "$RUNTIME" ]; then
    die "Bu kurulum $RUNTIME ile çalışıyor; yerinde değiştirilemez. Taşımak için: sudo leafbot export, kurulumu kaldırın, --$RUNTIME_FLAG ile yeniden kurun, sudo leafbot import DOSYA" \
      "This installation runs with $RUNTIME and cannot be switched in place. To move it: sudo leafbot export, remove the installation, install again with --$RUNTIME_FLAG, then sudo leafbot import FILE"
  fi
  # A fresh installation asks where it goes, when someone is at the terminal to answer.
  [ -n "$RUNTIME" ] || [ -n "$RUNTIME_FLAG" ] || ! can_ask || ask_runtime
  RUNTIME=${RUNTIME:-${RUNTIME_FLAG:-docker}}
  if is_panel "$RUNTIME"; then
    check_panel_choice
    return 0
  fi
  [ "$RUNTIME" = native ] || return 0
  [ "$(effective_computer)" != 1 ] ||
    die "Botların bilgisayarı yalnızca Docker'la çalışır; --native ile --computer birlikte verilmez." \
      "The bots' desktops need Docker; --computer does not go with --native."
  [ "$(get_env LEAFBOT_WARP)" != 1 ] ||
    die "LEAFBOT_WARP yalnızca Docker'la çalışır." "LEAFBOT_WARP needs Docker."
  [ "$WEB" != caddy ] && [ -z "$DOMAIN" ] ||
    die "Docker'sız kurulumun web sayfası yok; sunucuya Leaf Bot hesabınızdan ulaşırsınız. --web ve --domain için Docker'lı kurun." \
      "An installation without Docker has no web page; you reach the server through your Leaf Bot account. For --web and --domain, install with Docker."
  WEB=none
  # A Docker installation of the same folder would keep running beside this one, on the same port.
  if command -v docker >/dev/null 2>&1 && [ -n "$(own_containers leafbot -a)" ]; then
    die "Bu klasörde Docker'lı bir Leaf Bot kurulumu var. Docker'sıza geçmek için: sudo leafbot export, sonra o kurulumu kaldırıp --native ile kurun ve sudo leafbot import DOSYA" \
      "This folder has a Leaf Bot installation in Docker. To move it off Docker: sudo leafbot export, then remove that installation, install with --native and sudo leafbot import FILE"
  fi
}

# The service's user, its units and its folder; a second installation with its own compose project gets
# names of its own, as its firewall unit does.
native_name() {
  case $(project_name) in
    leafbot | yumakbot) printf 'leafbot' ;;
    *) printf 'leafbot-%s' "$(project_name)" ;;
  esac
}
server_unit() { printf '%s.service' "$(native_name)"; }
native_home() { printf '/var/lib/%s' "$(native_name)"; }
native_data() { printf '%s/data' "$(native_home)"; }
runtime_dir() { printf '%s/runtime' "$DIR"; }
native_installed() { [ -L "$(runtime_dir)/current" ] && [ -f "/etc/systemd/system/$(server_unit)" ]; }

node_arch() {
  case $(uname -m) in
    x86_64) printf 'x64' ;;
    aarch64 | arm64) printf 'arm64' ;;
    *) die "Docker'sız kurulum x86_64 ya da arm64 ister; bu makine: $(uname -m)" \
      "An installation without Docker needs x86_64 or arm64; this machine: $(uname -m)" ;;
  esac
}

# What the image installs with apt, plus iptables, which a host without Docker may lack.
native_packages() {
  step "Gerekli paketler kuruluyor" "Installing the required packages"
  DEBIAN_FRONTEND=noninteractive apt-get update -qq
  DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends bubblewrap socat ca-certificates \
    git ripgrep poppler-utils ffmpeg iptables fonts-dejavu-core fonts-liberation fonts-noto-color-emoji \
    fonts-noto-cjk >/dev/null
}

ensure_native_user() {
  local name home
  name=$(native_name)
  home=$(native_home)
  id -u "$name" >/dev/null 2>&1 ||
    useradd --system --user-group --home-dir "$home" --shell /usr/sbin/nologin "$name"
  mkdir -p "$home/data" "$home/home"
  chown "$name:$name" "$home" "$home/data" "$home/home"
  chmod 700 "$home" "$home/data" "$home/home"
}

sha256_of() { sha256sum "$1" | cut -d' ' -f1; }

# The newest Node 22, as the image's base has; kept until a newer one is in place.
ensure_node() {
  local rt arch sums line name sum version work
  rt=$(runtime_dir)
  arch=$(node_arch)
  mkdir -p "$rt"
  sums=$(curl -fsSL https://nodejs.org/dist/latest-v22.x/SHASUMS256.txt) ||
    { [ -x "$rt/node/bin/node" ] && return 0; die "Node 22 bulunamadı (nodejs.org)." "Could not find Node 22 (nodejs.org)."; }
  line=$(printf '%s\n' "$sums" | grep -E "  node-v22\.[0-9]+\.[0-9]+-linux-$arch\.tar\.gz\$" | head -n 1)
  [ -n "$line" ] || die "nodejs.org'da linux-$arch için Node 22 yok." "nodejs.org has no Node 22 for linux-$arch."
  sum=${line%% *}
  name=${line##* }
  version=${name%-linux-*}
  if [ ! -x "$rt/$version/bin/node" ]; then
    step "Node ${version#node-} indiriliyor" "Downloading Node ${version#node-}"
    work=$(mktemp -d)
    curl -fsSL "https://nodejs.org/dist/latest-v22.x/$name" -o "$work/$name" ||
      { rm -rf "$work"; die "Node indirilemedi." "Could not download Node."; }
    [ "$(sha256_of "$work/$name")" = "$sum" ] ||
      { rm -rf "$work"; die "İndirilen Node, nodejs.org'un listesindeki özetle uyuşmuyor." "The downloaded Node does not match the checksum nodejs.org lists."; }
    mkdir -p "$rt/$version.tmp"
    tar -xzf "$work/$name" -C "$rt/$version.tmp" --strip-components 1 --no-same-owner
    rm -rf "$work" "$rt/$version"
    mv "$rt/$version.tmp" "$rt/$version"
  fi
  ln -sfn "$version" "$rt/node"
  # The two newest stay, so a release that is put back finds the Node it ran with.
  find "$rt" -maxdepth 1 -name 'node-v22.*' -type d | sort -V | head -n -2 | while read -r old; do
    [ "$old" = "$rt/$version" ] || rm -rf "$old"
  done
}

# owner/name of the GitHub repository the checkout comes from, or nothing.
github_repo() {
  local url
  url=$(git -C "$DIR" remote get-url origin 2>/dev/null) || return 0
  case $url in
    https://github.com/*) url=${url#https://github.com/} ;;
    git@github.com:*) url=${url#git@github.com:} ;;
    *) return 0 ;;
  esac
  url=${url%/}
  printf '%s' "${url%.git}"
}

# A release's files are named after its version and the commit they came from, so a branch installed
# twice does not take the earlier build for the new one.
release_key() { printf '%s-%s' "$IMAGE_TAG" "$(git -C "$DIR" rev-parse --short=12 HEAD)"; }

# Sets RELEASE to the folder with this run's server: the release's bundle, checked against its
# SHA-256, or, for a branch or a release without one, built here from the checkout.
fetch_bundle() {
  local rt key repo file base work
  rt=$(runtime_dir)
  key=$(release_key)
  RELEASE=$rt/releases/$key
  [ ! -f "$RELEASE/.leafbot-release" ] || return 0
  mkdir -p "$rt/releases"
  rm -rf "$RELEASE.tmp"
  mkdir -p "$RELEASE.tmp"
  repo=$(github_repo)
  file=leafbot-server-$IMAGE_TAG-linux-$(node_arch).tar.gz
  base=https://github.com/$repo/releases/download/$REF
  work=$(mktemp -d)
  if [[ $REF =~ ^v[0-9] ]] && [ -n "$repo" ] && step "Sunucu indiriliyor ($REF)" "Downloading the server ($REF)" &&
    curl -fsSL "$base/$file.sha256" -o "$work/sum" && curl -fsSL "$base/$file" -o "$work/$file"; then
    [ "$(sha256_of "$work/$file")" = "$(cut -d' ' -f1 "$work/sum")" ] ||
      { rm -rf "$work" "$RELEASE.tmp"; die "İndirilen sunucu, sürümdeki özetle uyuşmuyor." "The downloaded server does not match the release's checksum."; }
    tar -xzf "$work/$file" -C "$RELEASE.tmp" --strip-components 1 --no-same-owner
  else
    rm -rf "$work"
    build_bundle "$RELEASE.tmp"
    work=
  fi
  [ -z "$work" ] || rm -rf "$work"
  [ -f "$RELEASE.tmp/dist/index.mjs" ] || die "Sunucunun dosyaları eksik." "The server's files are incomplete."
  printf 'ref=%s\ncommit=%s\n' "$REF" "$(git -C "$DIR" rev-parse HEAD)" >"$RELEASE.tmp/.leafbot-release"
  chown -R root:root "$RELEASE.tmp"
  chmod -R go-w "$RELEASE.tmp"
  rm -rf "$RELEASE"
  mv "$RELEASE.tmp" "$RELEASE"
}

# Builds the server as the Dockerfile does, as the service's user in a copy of the checkout without its
# settings: the build runs the packages' install scripts, which have no business with root or .env.
build_bundle() {
  local out=$1 name work
  warn "$REF için hazır sunucu paketi yok; sunucu bu makinede derleniyor. Bu 10-20 dakika sürer ve 4 GB'tan az bellekte yarıda kalabilir." \
    "There is no ready-made server bundle for $REF; the server is built on this machine. This takes 10-20 minutes and can fail with less than 4 GB of memory."
  name=$(native_name)
  work=$(mktemp -d /var/tmp/leafbot-build.XXXXXX)
  mkdir "$work/src"
  tar -C "$DIR" --exclude=./runtime --exclude=./.git --exclude=./docker/.env --exclude='./docker/.env.*' -cf - . |
    tar -C "$work/src" -xf -
  chown -R "$name:$name" "$work"
  # shellcheck disable=SC2016
  if ! runuser -u "$name" -- env -i HOME="$work" PATH="$(runtime_dir)/node/bin:/usr/bin:/bin" CI=1 \
    ELECTRON_SKIP_BINARY_DOWNLOAD=1 COREPACK_ENABLE_DOWNLOAD_PROMPT=0 bash -ec '
      cd "$HOME/src"
      corepack pnpm install --frozen-lockfile --filter "@leafbot/server..." --filter "@leafbot/app..."
      corepack pnpm --filter @leafbot/app build
      corepack pnpm --filter @leafbot/server build
      corepack pnpm --filter @leafbot/server deploy --prod --legacy "$HOME/out"
      cp -r server/dist "$HOME/out/dist"
      cp -r app/dist "$HOME/out/app"
      cp LICENSE NOTICE "$HOME/out/"'; then
    rm -rf "$work"
    die "Sunucu derlenemedi." "The server could not be built."
  fi
  rm -rf "$out"
  mv "$work/out" "$out"
  rm -rf "$work"
}

# The bots' browser: Chromium as the server's Playwright fetches it, with the system libraries it needs.
# Ubuntu's own chromium package is a snap a service cannot run. Without one the server runs, and the
# bots go without a browser.
install_browser() {
  local rt cli
  rt=$(runtime_dir)
  cli=$RELEASE/node_modules/playwright-core/cli.js
  step "Botların tarayıcısı kuruluyor" "Installing the bots' browser"
  if [ -f "$cli" ] && PLAYWRIGHT_BROWSERS_PATH="$rt/browsers" "$rt/node/bin/node" "$cli" install --with-deps chromium \
    >/dev/null 2>&1; then
    chmod -R go+rX "$rt/browsers"
  else
    warn "Chromium kurulamadı; botlar tarayıcı kullanamaz. Yeniden denemek için: sudo leafbot update" \
      "Chromium could not be installed; the bots cannot use a browser. To try again: sudo leafbot update"
  fi
}

# Empty when the browser could not be installed; the server then runs without the bots' browser.
browser_path() {
  [ -d "$(runtime_dir)/browsers" ] || return 0
  find "$(runtime_dir)/browsers" -type f -name chrome \( -path '*/chrome-linux/*' -o -path '*/chrome-linux64/*' \) \
    2>/dev/null | sort -V | tail -n 1
}

# The server's settings: the ones compose.yml gives the container, from docker/.env, and where things are
# on this host. No DATABASE_URL, so the server keeps its database in its data folder.
write_server_env() {
  local file key value browser home
  file=$(runtime_dir)/server.env
  home=$(native_home)
  browser=$(browser_path)
  (
    umask 077
    {
      printf 'NODE_ENV=production\n'
      printf 'LEAFBOT_HOST=127.0.0.1\n'
      printf 'LEAFBOT_PORT=%s\n' "$(get_env LEAFBOT_PORT)"
      printf 'LEAFBOT_DATA_DIR=%s\n' "$home/data"
      printf 'LEAFBOT_APP_DIR=%s\n' "$(runtime_dir)/current/app"
      printf 'CLAUDE_CONFIG_DIR=%s\n' "$home/data/claude"
      printf 'HOME=%s\n' "$home/home"
      printf 'PATH=%s\n' "$(runtime_dir)/node/bin:/usr/local/bin:/usr/bin:/bin"
      [ -z "$browser" ] || printf 'LEAFBOT_BROWSER=%s\n' "$browser"
      # Without a container the server sizes itself from the machine; these set it by hand.
      for key in LEAFBOT_ACCESS_KEY LEAFBOT_ALLOWED_HOSTS LEAFBOT_SECURE_COOKIES LEAFBOT_PUBLIC_URL \
        LEAFBOT_PROXY_SECRET WEB_SEARCH_URL LEAFBOT_EGRESS_PROXY LEAFBOT_MAX_TURNS LEAFBOT_MAX_BROWSERS \
        LEAFBOT_TURN_MEMORY_MB LEAFBOT_MEMORY_GATE; do
        value=$(get_env "$key")
        [ -z "$value" ] || printf '%s=%s\n' "$key" "$value"
      done
    } >"$file.tmp"
  )
  mv "$file.tmp" "$file"
}

# The firewall first, then the server, which does not start without it. The hardening leaves user
# namespaces and /proc alone: the bots' sandboxes need both (ProtectKernelTunables and the like put
# mounts over /proc that keep a sandbox from mounting its own).
# Processes and threads the native service may have: the same measure as the Docker server's
# (a third of its memory in megabytes), since the server runs as many turns as its memory holds and
# each turn's engine, tools and browser count here; LEAFBOT_SIZING=manual with LEAFBOT_SERVER_PIDS
# set keeps a number of one's own.
native_tasks() {
  local mem_mb tasks
  tasks=$(get_env LEAFBOT_SERVER_PIDS)
  if [ "$(get_env LEAFBOT_SIZING)" = manual ] && [ -n "$tasks" ]; then
    printf '%s' "$tasks"
    return
  fi
  mem_mb=$(($(sed -n 's/^MemTotal:[[:space:]]*\([0-9]*\).*/\1/p' /proc/meminfo) / 1024))
  # The service may use 80% of the memory (MemoryMax below).
  tasks=$((mem_mb * 8 / 10 / 3))
  printf '%s' "$((tasks > 512 ? tasks : 512))"
}

write_native_units() {
  local name unit fw rt home apparmor host_ports tasks
  name=$(native_name)
  tasks=$(native_tasks)
  unit=$(server_unit)
  fw=$(firewall_unit)
  rt=$(runtime_dir)
  home=$(native_home)
  choose_host_ports
  host_ports=$(get_env LEAFBOT_HOST_PORTS)
  apparmor=$(get_env LEAFBOT_APPARMOR)
  [ "$apparmor" = leafbot-userns ] || apparmor=
  cat >"/etc/systemd/system/$fw" <<EOF
[Unit]
Description=Leaf Bot egress firewall (keeps the server's user away from private addresses)
# After the network is up, so /etc/resolv.conf already names the name servers it lets through.
Wants=network-online.target
After=network-online.target
Before=$unit

[Service]
Type=oneshot
RemainAfterExit=yes
Environment=OWNER=$name
Environment=SERVER_PORT=$(get_env LEAFBOT_PORT)
Environment="HOST_PORTS=$host_ports"
ExecStart=$DIR/docker/firewall.sh

[Install]
WantedBy=multi-user.target
EOF
  cat >"/etc/systemd/system/$unit" <<EOF
[Unit]
Description=Leaf Bot server
Wants=network-online.target
After=network-online.target $fw
Requires=$fw

[Service]
Type=simple
User=$name
Group=$name
EnvironmentFile=$rt/server.env
WorkingDirectory=$rt/current
ExecStart=$rt/node/bin/node dist/index.mjs
Restart=always
RestartSec=5
TimeoutStopSec=60
MemoryMax=80%
TasksMax=$tasks
NoNewPrivileges=yes
PrivateTmp=yes
ProtectSystem=strict
ReadWritePaths=$home
ProtectHome=yes
CapabilityBoundingSet=
RestrictSUIDSGID=yes
LockPersonality=yes
${apparmor:+AppArmorProfile=$apparmor}

[Install]
WantedBy=multi-user.target
EOF
  systemctl daemon-reload
  systemctl enable --quiet "$fw" "$unit"
  systemctl restart "$fw"
}

# Runs the server's command line as the service's user with the service's settings, for login and phone.
# Settings of its own go before --: native_node LANG=tr -- phone
native_node() {
  local rt envs=() extra=()
  while [ $# -gt 0 ] && [ "$1" != -- ]; do
    extra+=("$1")
    shift
  done
  shift
  rt=$(runtime_dir)
  mapfile -t envs <"$rt/server.env"
  (cd "$rt/current" && runuser -u "$(native_name)" -- env -i "${envs[@]}" ${extra[@]+"${extra[@]}"} \
    "$rt/node/bin/node" dist/index.mjs "$@")
}

# Old releases go once nothing points at them: the one that runs and the one before it stay, and so does
# each release a kept snapshot would put back.
prune_releases() {
  local rt keep current
  rt=$(runtime_dir)
  current=$(readlink "$rt/current" 2>/dev/null || true)
  keep=" ${current##*/} "
  keep+="$(ls -1t "$rt/releases" 2>/dev/null | grep -v '\.tmp$' | head -n 2 | tr '\n' ' ')"
  keep+=" $(cat "$(backup_root)"/*/info 2>/dev/null | sed -n 's/^release=//p' | tr '\n' ' ')"
  local dir
  for dir in "$rt"/releases/*; do
    [ -d "$dir" ] || continue
    [[ $keep == *" ${dir##*/} "* ]] || rm -rf "$dir"
  done
}

# --- Snapshots before an update, and putting one back -------------------------------------------------------
# An update stops the server, keeps its data, its settings and what it ran in a snapshot, then starts the
# new version. When the new version does not answer within three minutes (a migration that fails, a
# server that does not start), or the update stops anywhere after the snapshot, the snapshot is put back:
# the data as it was, because the new version may have migrated it, with the version that wrote it.
# The three newest snapshots stay; `leafbot rollback` puts the newest back by hand.

backup_root() { printf '/var/backups/leafbot/%s' "$(project_name)"; }
latest_snapshot() {
  local dir
  for dir in $(ls -1d "$(backup_root)"/*/ 2>/dev/null | sort -r); do
    dir=${dir%/}
    [ -f "$dir/info" ] && printf '%s' "$dir" && return 0
  done
  return 0
}
snapshot_info() { sed -n "s/^$2=//p" "$1/info" | tail -n 1; }

prune_snapshots() {
  local dir n=0
  for dir in $(ls -1d "$(backup_root)"/*/ 2>/dev/null | sort -r); do
    dir=${dir%/}
    if [ -f "$dir/info" ]; then
      n=$((n + 1))
      [ "$n" -le 3 ] && continue
    fi
    rm -rf "$dir"
  done
}

# Free space for a snapshot of KB kilobytes, with room to spare; checked before the server stops.
check_room() {
  local need=$1 free
  mkdir -p "$(backup_root)"
  chmod 700 /var/backups/leafbot "$(backup_root)"
  free=$(df -Pk "$(backup_root)" | awk 'NR==2 {print $4}')
  [ "$free" -ge $((need + 524288)) ] ||
    die "Güncellemeden önceki yedek için diskte yer yok (gereken yaklaşık $((need / 1024 + 512)) MB, boş $((free / 1024)) MB). Yer açın ya da eski yedekleri silin: $(backup_root)" \
      "There is no room on the disk for the snapshot before the update (about $((need / 1024 + 512)) MB needed, $((free / 1024)) MB free). Free some space, or delete old snapshots in $(backup_root)."
}

new_snapshot_dir() {
  local dir
  dir=$(backup_root)/$(date -u +%Y%m%d-%H%M%S)-$1
  mkdir -p "$dir"
  chmod 700 "$dir"
  printf '%s' "$dir"
}

# The env file as this run found it, before any of it was rewritten.
SAVED_ENV=
save_env_early() {
  [ -f "$(ENV_FILE)" ] || return 0
  SAVED_ENV=$(mktemp)
  cp -p "$(ENV_FILE)" "$SAVED_ENV"
}
# A setting as it was before write_env, which already holds the new version's.
saved_env() { [ -z "$SAVED_ENV" ] || sed -n "s/^[[:space:]]*$1=//p" "$SAVED_ENV" | tail -n 1; }

# Set once a snapshot is taken and the server stopped; until the update is done, leaving the script puts
# the snapshot back.
ARMED=
ROLLING=
# Set while the server is stopped for a snapshot that is not taken yet: leaving the script then starts the
# version that was running again, untouched.
STOPPED=
on_exit() {
  local status=$?
  [ -n "$SAVED_ENV" ] && rm -f "$SAVED_ENV"
  [ -z "${PANEL_TMP:-}" ] || rm -rf "$PANEL_TMP"
  if [ -n "$STOPPED" ] && [ -z "$ARMED" ]; then
    warn "İşlem yarıda kaldı; sunucu önceki haliyle yeniden başlatılıyor." \
      "It stopped halfway; the server is started again as it was."
    if [ "$STOPPED" = native ]; then systemctl start "$(server_unit)" || true; else compose start >/dev/null || true; fi
    return 0
  fi
  [ "$status" -ne 0 ] && [ -n "$ARMED" ] && [ -z "$ROLLING" ] || return 0
  warn "Güncelleme yarıda kaldı; önceki sürüm ve verileri geri konuyor." \
    "The update stopped halfway; the previous version and its data are being put back."
  restore_snapshot "$ARMED" || true
}

snapshot_native() {
  local rt data dir size
  rt=$(runtime_dir)
  data=$(native_data)
  size=$(du -sk "$data" | cut -f1)
  check_room "$size"
  dir=$(new_snapshot_dir "$(saved_env LEAFBOT_VERSION)")
  step "Güncellemeden önce yedek alınıyor ($dir)" "Taking a snapshot before the update ($dir)"
  STOPPED=native
  systemctl stop "$(server_unit)"
  tar -czf "$dir/data.tar.gz" --numeric-owner -C "$data" .
  cp -p "$SAVED_ENV" "$dir/env"
  cp -p "$rt/server.env" "$dir/server.env"
  {
    printf 'runtime=native\n'
    printf 'version=%s\n' "$(saved_env LEAFBOT_VERSION)"
    printf 'commit=%s\n' "$(saved_env LEAFBOT_INSTALLED_COMMIT)"
    printf 'release=%s\n' "$(basename "$(readlink "$rt/current")")"
    printf 'created=%s\n' "$(date -u +%FT%TZ)"
  } >"$dir/info.tmp"
  mv "$dir/info.tmp" "$dir/info"
  ARMED=$dir
  STOPPED=
}

# The image the server ran in, which has tar and sh, reads and writes the volumes.
volume_tar() {
  local image=$1 volume=$2 dir=$3 mode=$4
  if [ "$mode" = save ]; then
    docker run --rm -u 0 --network none --entrypoint tar -v "$volume:/v:ro" -v "$dir:/b" "$image" \
      -czf "/b/$volume.tar.gz" --numeric-owner -C /v .
  else
    docker run --rm -u 0 --network none --entrypoint sh -v "$volume:/v" -v "$dir:/b:ro" "$image" \
      -c "find /v -mindepth 1 -delete && tar -xzf /b/$volume.tar.gz --numeric-owner -C /v"
  fi
}

snapshot_docker() {
  local id image dir size=0 volume volumes=() kb
  for id in $(own_containers leafbot -a); do
    [ "$(docker inspect -f '{{.State.StartedAt}}' "$id" 2>/dev/null)" != 0001-01-01T00:00:00Z ] || continue
    image=$(docker inspect -f '{{.Image}}' "$id")
  done
  # Nothing has run yet, so there is nothing to keep.
  [ -n "${image:-}" ] || return 0
  for volume in "$(project_name)_data" "$(project_name)_db"; do
    # The old database's volume, once its rows moved into the data volume, holds nothing this version reads.
    [ "$volume" != "$(project_name)_db" ] || [ "$(saved_env LEAFBOT_DB_MOVED)" != 1 ] || continue
    docker volume inspect "$volume" >/dev/null 2>&1 || continue
    volumes+=("$volume")
    kb=$(docker run --rm -u 0 --network none --entrypoint du -v "$volume:/v:ro" "$image" -sk /v | cut -f1)
    size=$((size + kb))
  done
  check_room "$size"
  dir=$(new_snapshot_dir "$(saved_env LEAFBOT_VERSION)")
  step "Güncellemeden önce yedek alınıyor ($dir)" "Taking a snapshot before the update ($dir)"
  # The whole installation stops, so the database is written out before its files are copied.
  STOPPED=docker
  compose stop >/dev/null
  for volume in "${volumes[@]}"; do volume_tar "$image" "$volume" "$dir" save; done
  cp -p "$SAVED_ENV" "$dir/env"
  {
    printf 'runtime=docker\n'
    printf 'version=%s\n' "$(saved_env LEAFBOT_VERSION)"
    printf 'commit=%s\n' "$(saved_env LEAFBOT_INSTALLED_COMMIT)"
    printf 'image=%s\n' "$image"
    printf 'volumes=%s\n' "${volumes[*]}"
    printf 'created=%s\n' "$(date -u +%FT%TZ)"
  } >"$dir/info.tmp"
  mv "$dir/info.tmp" "$dir/info"
  ARMED=$dir
  STOPPED=
}

# Puts the checkout back to what the snapshot's version ran from: the commit an install recorded, or the
# release tag of an installation from before that.
checkout_snapshot() {
  local dir=$1 commit version
  commit=$(snapshot_info "$dir" commit)
  version=$(snapshot_info "$dir" version)
  REPO=$(git -C "$DIR" remote get-url origin)
  if [ -n "$commit" ]; then
    git -C "$DIR" cat-file -e "$commit^{commit}" 2>/dev/null || git -C "$DIR" fetch --quiet --depth 1 origin "$commit" ||
      return 1
    git -C "$DIR" -c advice.detachedHead=false checkout --quiet --detach "$commit"
  elif [[ $version =~ ^[0-9] ]]; then
    checkout "v$version"
  else
    return 1
  fi
}

restore_snapshot() {
  local dir=$1 runtime volume image
  ROLLING=1
  ARMED=
  runtime=$(snapshot_info "$dir" runtime)
  step "Yedek geri konuyor ($dir)" "Putting the snapshot back ($dir)"
  if [ "$runtime" = native ]; then
    local rt data
    rt=$(runtime_dir)
    data=$(native_data)
    systemctl stop "$(server_unit)" 2>/dev/null || true
    # The data the failed version left stays aside until the next rollback, for a look at what went wrong.
    rm -rf "$data.failed"
    [ ! -d "$data" ] || mv "$data" "$data.failed"
    mkdir -p "$data"
    tar -xzf "$dir/data.tar.gz" --numeric-owner -C "$data"
    chown "$(native_name):$(native_name)" "$data"
    chmod 700 "$data"
    cp -p "$dir/env" "$(ENV_FILE)"
    cp -p "$dir/server.env" "$rt/server.env"
    ln -sfn "releases/$(snapshot_info "$dir" release)" "$rt/current"
    checkout_snapshot "$dir" ||
      warn "Kurulum betiği önceki sürüme döndürülemedi; sunucu yine önceki sürümle çalışır." \
        "The installer could not be put back to the previous version; the server still runs the previous version."
    systemctl restart "$(server_unit)"
  else
    image=$(snapshot_info "$dir" image)
    # A panel's image cleanup may have removed it; the image the server has now has tar and sh as well.
    docker image inspect "$image" >/dev/null 2>&1 || image=$(compose images -q leafbot 2>/dev/null | head -n 1)
    compose stop >/dev/null 2>&1 || true
    for volume in $(snapshot_info "$dir" volumes); do volume_tar "$image" "$volume" "$dir" restore; done
    cp -p "$dir/env" "$(ENV_FILE)"
    checkout_snapshot "$dir" ||
      die "Veriler geri kondu, ama önceki sürümün dosyaları alınamadı. Önceki sürümü kurun: sudo leafbot update --version v$(snapshot_info "$dir" version)" \
        "The data is back, but the previous version's files could not be fetched. Install it: sudo leafbot update --version v$(snapshot_info "$dir" version)"
    compose up -d --remove-orphans
  fi
  if wait_healthy_status; then
    say "Önceki sürüm geri kondu ve çalışıyor." "The previous version is back and running."
  else
    warn "Önceki sürüm geri kondu ama yanıt vermiyor. Kayıtlar: leafbot logs" \
      "The previous version is back but does not answer. Logs: leafbot logs"
    return 1
  fi
}

# `leafbot rollback`: the newest snapshot back, with the version that made it.
rollback() {
  local dir answer
  dir=$(latest_snapshot)
  [ -n "$dir" ] || die "Geri konacak yedek yok ($(backup_root))." "There is no snapshot to put back ($(backup_root))."
  say "Yedek: $dir (sürüm $(snapshot_info "$dir" version), $(snapshot_info "$dir" created))" \
    "Snapshot: $dir (version $(snapshot_info "$dir" version), $(snapshot_info "$dir" created))"
  if [ -z "$YES" ]; then
    [ -t 0 ] || die "Onay için --yes verin." "Give --yes to confirm."
    printf '%s ' "$(t "O zamandan beri sunucuda değişen her şey kaybolur. Devam edilsin mi? [e/H]" "Everything the server changed since then is lost. Go on? [y/N]")"
    read -r answer
    case $answer in e | E | y | Y | evet | yes) ;; *) die "Vazgeçildi." "Cancelled." ;; esac
  fi
  [ "$(snapshot_info "$dir" runtime)" != docker ] || ensure_docker
  restore_snapshot "$dir"
}

# --- Moving a server to another machine ---------------------------------------------------------------------
# `leafbot export [FILE]` and `leafbot import FILE`. A server whose database is in its data folder (always
# without Docker; in Docker once it moved out of PostgreSQL) moves as that whole folder, sign-ins to Claude
# and the bots' browser profiles included, and the account sees the same server. The package goes into an
# installation of the same kind: the folder lies elsewhere in the other, and what the bots' sessions keep
# is filed under where it lay. Otherwise, and for the other kind (a FILE ending in .ybk), a server moves as
# the app's sealed full backup (database, the bots' folders, the vault key), which a server of either kind
# restores: sign-ins to Claude and to sites in the bots' browsers are made again, and the server is linked
# again.

# The server's API as its owner, from where the access key counts: inside the server's container in
# Docker (from the host a request crosses the bridge and is not local), over the loopback address without
# Docker. ARGS: METHOD PATH [CONTENT-TYPE [password]]. With a content type the request body is standard
# input; with "password" its first line is the x-backup-password header (URI-encoded) and the rest is the
# body. The answer goes to standard output. Neither the key nor the password is on a command line.
SERVER_API_JS='
const { Readable } = require("node:stream");
const [method, path, type, withPassword] = process.argv.slice(1);
const headers = { authorization: "Bearer " + process.env.LEAFBOT_ACCESS_KEY };
const port = process.env.LEAFBOT_PORT || "4319";
(async () => {
  const init = { method, headers };
  if (type) {
    headers["content-type"] = type;
    const input = process.stdin[Symbol.asyncIterator]();
    let first = Buffer.alloc(0);
    if (withPassword) {
      let nl;
      while ((nl = first.indexOf(10)) < 0) {
        const r = await input.next();
        if (r.done) throw new Error("no password");
        first = Buffer.concat([first, r.value]);
      }
      headers["x-backup-password"] = first.subarray(0, nl).toString();
      first = first.subarray(nl + 1);
    }
    async function* rest() {
      if (first.length) yield first;
      for (;;) {
        const r = await input.next();
        if (r.done) return;
        yield r.value;
      }
    }
    init.body = Readable.toWeb(Readable.from(rest()));
    init.duplex = "half";
  }
  const res = await fetch("http://127.0.0.1:" + port + path, init);
  if (!res.ok) {
    process.stderr.write(res.status + " " + (await res.text()) + "\n");
    process.exit(1);
  }
  Readable.fromWeb(res.body).pipe(process.stdout);
})().catch((err) => {
  process.stderr.write(String(err) + "\n");
  process.exit(1);
});
'
server_api() {
  if [ "$(get_env LEAFBOT_RUNTIME)" = native ]; then
    (
      LEAFBOT_ACCESS_KEY=$(get_env LEAFBOT_ACCESS_KEY)
      LEAFBOT_PORT=$(get_env LEAFBOT_PORT)
      export LEAFBOT_ACCESS_KEY LEAFBOT_PORT
      exec "$(runtime_dir)/node/bin/node" -e "$SERVER_API_JS" "$@"
    )
  else
    compose exec -T leafbot node -e "$SERVER_API_JS" "$@"
  fi
}

# Whether the database is in the data folder, so the folder alone carries it.
db_in_data() { [ -z "$(get_env DATABASE_URL)" ] && ! db_move_pending; }

# The image the server's container ran, which has GNU tar and sh, for reading and writing its data volume.
server_image() {
  local id
  id=$(own_containers leafbot -a | head -n 1)
  [ -n "$id" ] && docker inspect -f '{{.Image}}' "$id"
}

# How the server is stopped for good, once another machine runs it.
stop_for_good() {
  if [ "$(get_env LEAFBOT_RUNTIME)" = native ]; then
    printf 'sudo systemctl disable --now %s' "$(server_unit)"
  else
    printf 'sudo leafbot compose stop'
  fi
}

export_server() {
  local file=${REST[0]:-} version stamp
  version=$(get_env LEAFBOT_VERSION)
  stamp=$(date -u +%Y%m%d-%H%M%S)
  if [[ $file != *.ybk ]] && db_in_data; then
    file=${file:-/root/leafbot-export-$stamp.tar.gz}
    local work runtime=docker image=
    [ "$(get_env LEAFBOT_RUNTIME)" != native ] || runtime=native
    if [ "$runtime" = docker ]; then
      image=$(server_image) || die "Sunucu kapsayıcısı yok; kurulum çalışıyor mu? sudo leafbot status" \
        "There is no server container; is the installation running? sudo leafbot status"
    fi
    work=$(mktemp -d)
    printf 'format=leafbot-export\nruntime=%s\nversion=%s\ncreated=%s\n' "$runtime" "$version" "$(date -u +%FT%TZ)" \
      >"$work/export-info"
    step "Sunucu durduruluyor ve verileri paketleniyor" "Stopping the server and packing its data"
    if [ "$runtime" = native ]; then
      STOPPED=native
      systemctl stop "$(server_unit)"
      (umask 077 && tar -czf "$file" --numeric-owner --transform 's,^\./,data/,S' -C "$work" export-info -C "$(native_data)" .) ||
        { rm -rf "$work" "$file"; die "Paketlenemedi." "Could not pack the data."; }
      systemctl start "$(server_unit)"
    else
      # Everything stops: the desktops write into the data volume too.
      STOPPED=docker
      compose stop >/dev/null
      (umask 077 && docker run --rm -u 0 --network none --entrypoint tar -v "$(project_name)_data:/v:ro" -v "$work:/i:ro" \
        "$image" -czf - --numeric-owner --transform 's,^\./,data/,S' -C /i export-info -C /v . >"$file") ||
        { rm -rf "$work" "$file"; die "Paketlenemedi." "Could not pack the data."; }
      compose start >/dev/null
    fi
    STOPPED=
    rm -rf "$work"
    say "Dışa aktarıldı: $file" "Exported: $file"
    say "Yeni makinede: sudo leafbot import $file — sonra bu sunucuyu kapatın (ikisi aynı hesap bağlantısını kullanır): $(stop_for_good)" \
      "On the new machine: sudo leafbot import $file — then stop this server (both use the same account link): $(stop_for_good)"
    if [ "$runtime" = native ]; then
      say "Paket Docker'sız bir kuruluma alınır; Docker'lı bir kuruluma: sudo leafbot export /root/leafbot.ybk" \
        "The package goes into an installation without Docker; for one in Docker: sudo leafbot export /root/leafbot.ybk"
    else
      say "Paket Docker'lı bir kuruluma alınır; Docker'sız bir kuruluma: sudo leafbot export /root/leafbot.ybk" \
        "The package goes into an installation in Docker; for one without Docker: sudo leafbot export /root/leafbot.ybk"
    fi
  else
    file=${file:-/root/leafbot-backup-$stamp.ybk}
    local password id
    password=$(random_hex | cut -c1-32)
    step "Sunucudan tam yedek alınıyor" "Taking a full backup from the server"
    id=$(printf '{"password":"%s"}' "$password" | server_api POST /api/backup application/json |
      sed -n 's/.*"id":"\([A-Za-z0-9_-]*\)".*/\1/p') ||
      die "Sunucu yedek almadı; çalışıyor mu? sudo leafbot status" "The server made no backup; is it running? sudo leafbot status"
    [ -n "$id" ] || die "Sunucu yedek almadı." "The server made no backup."
    (umask 077 && server_api GET "/api/backup/$id" </dev/null >"$file") ||
      { rm -f "$file"; die "Yedek indirilemedi." "Could not download the backup."; }
    say "Dışa aktarıldı: $file" "Exported: $file"
    say "Yedeğin şifresi (yalnızca şimdi gösterilir): $password" "The backup's password (shown only now): $password"
    say "Yeni makinede: sudo leafbot import $file — şifreyi sorar. Claude'a ve botların tarayıcılarındaki sitelere yeniden girilir." \
      "On the new machine: sudo leafbot import $file — it asks for the password. Claude and the sites in the bots' browsers are signed in to again."
  fi
}

# Whether version A is newer than version B; a branch (no number) is never taken for newer.
newer_version() {
  [[ $1 =~ ^[0-9] ]] && [[ $2 =~ ^[0-9] ]] && [ "$1" != "$2" ] &&
    [ "$(printf '%s\n%s\n' "$1" "$2" | sort -V | tail -n 1)" = "$1" ]
}

# A package into an installation without Docker; the data there is kept first, and put back if the
# server does not come up with what was brought in.
import_native() {
  local file=$1 data dir
  data=$(native_data)
  check_room "$(du -sk "$data" | cut -f1)"
  save_env_early
  dir=$(new_snapshot_dir import)
  step "Mevcut veriler yedekleniyor ($dir)" "Keeping the current data ($dir)"
  STOPPED=native
  systemctl stop "$(server_unit)"
  tar -czf "$dir/data.tar.gz" --numeric-owner -C "$data" .
  cp -p "$SAVED_ENV" "$dir/env"
  cp -p "$(runtime_dir)/server.env" "$dir/server.env"
  printf 'runtime=native\nversion=%s\ncommit=%s\nrelease=%s\ncreated=%s\n' "$(get_env LEAFBOT_VERSION)" \
    "$(get_env LEAFBOT_INSTALLED_COMMIT)" "$(basename "$(readlink "$(runtime_dir)/current")")" "$(date -u +%FT%TZ)" >"$dir/info"
  ARMED=$dir
  STOPPED=
  step "Veriler alınıyor" "Bringing the data in"
  find "$data" -mindepth 1 -delete
  tar -xzf "$file" --numeric-owner -C "$data" --strip-components 1 data
  chown -R "$(native_name):$(native_name)" "$data"
  systemctl start "$(server_unit)"
  wait_healthy_status || die "Sunucu alınan verilerle açılmadı." "The server did not start with the data brought in."
  ARMED=
}

# The same into an installation in Docker, whose data volume then holds the database: not one that runs
# on an outside PostgreSQL, which would not read it, nor one whose first start would still copy its old
# PostgreSQL's rows over it.
import_docker() {
  local file=$1 volume image dir
  volume=$(project_name)_data
  [ -z "$(get_env DATABASE_URL)" ] ||
    die "Bu kurulum dışarıdaki bir PostgreSQL'i kullanıyor (DATABASE_URL); paketteki veritabanı okunmaz. Eski makinede şifreli tam yedek alın: sudo leafbot export /root/leafbot.ybk" \
      "This installation uses an outside PostgreSQL (DATABASE_URL), which would not read the package's database. On the old machine, take the sealed full backup: sudo leafbot export /root/leafbot.ybk"
  ! db_move_pending ||
    die "Bu kurulumun veritabanı henüz PostgreSQL'den taşınmadı; ilk açılışı alınan verilerin üstüne yazar. Önce güncelleyin: sudo leafbot update" \
      "This installation's database has not moved out of PostgreSQL yet; its first start would write over the data brought in. Update it first: sudo leafbot update"
  image=$(server_image) || die "Sunucu kapsayıcısı yok; önce kurulumu tamamlayın." "There is no server container; finish the installation first."
  check_room "$(docker run --rm -u 0 --network none --entrypoint du -v "$volume:/v:ro" "$image" -sk /v | cut -f1)"
  save_env_early
  dir=$(new_snapshot_dir import)
  step "Mevcut veriler yedekleniyor ($dir)" "Keeping the current data ($dir)"
  STOPPED=docker
  compose stop >/dev/null
  volume_tar "$image" "$volume" "$dir" save
  cp -p "$SAVED_ENV" "$dir/env"
  printf 'runtime=docker\nversion=%s\ncommit=%s\nimage=%s\nvolumes=%s\ncreated=%s\n' "$(get_env LEAFBOT_VERSION)" \
    "$(get_env LEAFBOT_INSTALLED_COMMIT)" "$image" "$volume" "$(date -u +%FT%TZ)" >"$dir/info"
  ARMED=$dir
  STOPPED=
  step "Veriler alınıyor" "Bringing the data in"
  # Owned by the containers' user. A package that never had PostgreSQL gets the note a move leaves, so a
  # server here whose settings still name its old PostgreSQL does not go looking for it.
  # shellcheck disable=SC2016
  docker run -i --rm -u 0 --network none --entrypoint sh -v "$volume:/v" "$image" -c '
    find /v -mindepth 1 -delete &&
      tar -xzf - --numeric-owner -C /v --strip-components 1 data &&
      { [ -e /v/db-moved ] || printf "{\"from\":\"import\",\"at\":\"%s\"}\n" "$(date -u +%FT%TZ)" >/v/db-moved; } &&
      chown -R 10001:10001 /v' <"$file" ||
    die "Veriler alınamadı." "Could not bring the data in."
  compose start >/dev/null
  wait_healthy_status || die "Sunucu alınan verilerle açılmadı. Kayıtlar: leafbot logs" \
    "The server did not start with the data brought in. Logs: leafbot logs"
  ARMED=
}

import_server() {
  local file=${REST[0]:-} installed
  [ -n "$file" ] && [ -f "$file" ] || die "Dosya verin: sudo leafbot import DOSYA" "Give a file: sudo leafbot import FILE"
  installed=$(get_env LEAFBOT_VERSION)
  if tar -tzf "$file" export-info >/dev/null 2>&1; then
    local info version runtime here=docker
    [ "$(get_env LEAFBOT_RUNTIME)" != native ] || here=native
    info=$(tar -xzOf "$file" export-info)
    version=$(printf '%s\n' "$info" | sed -n 's/^version=//p')
    runtime=$(printf '%s\n' "$info" | sed -n 's/^runtime=//p')
    # Packages from before the line was written came only from installations without Docker.
    runtime=${runtime:-native}
    if [ "$runtime" != "$here" ]; then
      if [ "$runtime" = native ]; then
        die "Bu paket Docker'sız bir kurulumun verisi; Docker'sız bir kuruluma (--native) alınır. Docker'lı bir kuruluma taşımak için eski makinede: sudo leafbot export /root/leafbot.ybk" \
          "This package is the data of an installation without Docker; it goes into one (--native). To move to one in Docker, on the old machine: sudo leafbot export /root/leafbot.ybk"
      else
        die "Bu paket Docker'lı bir kurulumun verisi; Docker'lı bir kuruluma alınır. Docker'sız bir kuruluma taşımak için eski makinede: sudo leafbot export /root/leafbot.ybk" \
          "This package is the data of an installation in Docker; it goes into one in Docker. To move to one without Docker, on the old machine: sudo leafbot export /root/leafbot.ybk"
      fi
    fi
    ! newer_version "$version" "$installed" ||
      die "Dosya daha yeni bir sürümden ($version); önce bu sunucuyu güncelleyin: sudo leafbot update" \
        "The file comes from a newer version ($version); update this server first: sudo leafbot update"
    if [ "$here" = native ]; then import_native "$file"; else import_docker "$file"; fi
    say "Alındı. Sunucu aynı hesap bağlantısıyla çalışıyor; eski makinedeki sunucuyu kapatın." \
      "Done. The server runs with the same account link; stop the server on the old machine."
  else
    local password
    if [ -t 0 ]; then
      printf '%s ' "$(t "Yedeğin şifresi:" "The backup's password:")"
      read -rs password
      printf '\n'
    else
      read -r password
    fi
    step "Tam yedek sunucuya geri yükleniyor" "Restoring the full backup on the server"
    { printf '%s\n' "$(uri_encode "$password")" && cat "$file"; } |
      server_api POST /api/backup/restore application/octet-stream password >/dev/null ||
      die "Geri yükleme başarısız; şifreyi ve dosyayı denetleyin. Sunucunun kayıtları: leafbot logs" \
        "The restore failed; check the password and the file. The server's logs: leafbot logs"
    # The server starts itself again with the restored data.
    sleep 3
    wait_healthy_status || die "Sunucu geri yüklemeden sonra açılmadı. Kayıtlar: leafbot logs" "The server did not start after the restore. Logs: leafbot logs"
    say "Geri yüklendi. Sunucuyu hesabınıza bağlayın: sudo leafbot login — Claude'a ve sitelere yeniden girin." \
      "Restored. Link the server to your account: sudo leafbot login — then sign in to Claude and to sites again."
  fi
}

# What a later snapshot needs to find this version's files again, and the snapshots beyond the newest three.
record_install() {
  set_env LEAFBOT_INSTALLED_COMMIT "$(git -C "$DIR" rev-parse HEAD)"
  prune_snapshots
}

install_native() {
  native_packages
  ensure_native_user
  choose_edge
  choose_domain
  write_env
  claim_port_and_bridge
  setup_apparmor
  ensure_node
  fetch_bundle
  install_browser
  # An installation that has run is updated: its data is kept before the new version touches it.
  ! native_installed || snapshot_native
  ln -sfn "releases/${RELEASE##*/}" "$(runtime_dir)/current"
  write_server_env
  write_native_units
  step "Sunucu başlatılıyor" "Starting the server"
  systemctl restart "$(server_unit)"
  wait_healthy
  ARMED=
  record_install
  prune_releases
  install_command
  link_account
  summary
}

# --- Asked by the desktop app over SSH --------------------------------------------------------------
#
# The desktop app's setup bot installs a server over SSH. `detect` tells it what the server has before
# it asks anything; `grant-access` then lets the app manage the installation with a key of its own that
# can run only a few leafbot commands, so the root password need not stay on the person's computer.
# Both run in the first stage, before any release is fetched, and print one line of JSON.

# A JSON string of $1. jq may not be installed yet.
json_str() {
  local s=$1
  s=${s//\\/\\\\}
  s=${s//\"/\\\"}
  s=${s//$'\n'/\\n}
  s=${s//$'\r'/\\r}
  s=${s//$'\t'/\\t}
  printf '"%s"' "$s"
}
json_bool() { if "$@" >/dev/null 2>&1; then printf true; else printf false; fi; }
# The last value of KEY ($2) in the env file $1.
env_in() { [ -f "$1" ] || return 0; sed -n "s/^[[:space:]]*$2=//p" "$1" | tail -n 1; }
# Whether the env file $1 belongs to an installation, not only to `panel-projects`, which leaves the
# panel's address and key behind for the install that follows.
installed_env() {
  [ -f "$1" ] || return 1
  [ -n "$(env_in "$1" LEAFBOT_RUNTIME)$(env_in "$1" LEAFBOT_INSTALLED_COMMIT)$(env_in "$1" LEAFBOT_VERSION)" ]
}

os_supported() {
  local id=$1 major=${2%%.*}
  case $id in
    ubuntu) [ "${major:-0}" -ge 22 ] ;;
    debian) [ "${major:-0}" -ge 12 ] ;;
    *) return 1 ;;
  esac
}

# The JSON array of the arguments, which are JSON values already.
json_list() {
  local IFS=,
  printf '[%s]' "$*"
}

detect() {
  local id= version= name= mem_mb cpus disk_gb docker_version= d env runtime domain commit p current=
  local panels=() installs=()
  if [ -r /etc/os-release ]; then
    # shellcheck disable=SC1091
    id=$(. /etc/os-release && printf '%s' "${ID:-}")
    # shellcheck disable=SC1091
    version=$(. /etc/os-release && printf '%s' "${VERSION_ID:-}")
    # shellcheck disable=SC1091
    name=$(. /etc/os-release && printf '%s' "${PRETTY_NAME:-}")
  fi
  mem_mb=$(($(sed -n 's/^MemTotal:[[:space:]]*\([0-9]*\).*/\1/p' /proc/meminfo 2>/dev/null || true) / 1024))
  cpus=$(nproc 2>/dev/null || echo 0)
  disk_gb=$(($(df -Pk / 2>/dev/null | awk 'NR==2 {print $4}') / 1024 / 1024))
  if command -v docker >/dev/null 2>&1; then
    docker_version=$(docker version --format '{{.Server.Version}}' 2>/dev/null || true)
  fi
  for p in dokploy coolify; do
    ! panel_found "$p" || panels+=("$(json_str "$p")")
  done
  # The folder `leafbot` manages: the last installation made on this server.
  [ ! -f /usr/local/bin/leafbot ] ||
    current=$(sed -n 's/^exec bash "\(.*\)\/docker\/install.sh".*/\1/p' /usr/local/bin/leafbot | head -n 1)
  for d in /opt/*/; do
    d=${d%/}
    env=$d/docker/.env
    installed_env "$env" || continue
    runtime=$(env_in "$env" LEAFBOT_RUNTIME)
    domain=$(env_in "$env" LEAFBOT_PANEL_DOMAIN)
    [ -n "$domain" ] || [ "$(env_in "$env" LEAFBOT_EDGE)" = none ] || domain=$(env_in "$env" LEAFBOT_DOMAIN)
    commit=$(env_in "$env" LEAFBOT_INSTALLED_COMMIT)
    installs+=("{\"dir\":$(json_str "$d"),\"runtime\":$(json_str "${runtime:-docker}"),\"version\":$(json_str "$(env_in "$env" LEAFBOT_VERSION)"),\"commit\":$(json_str "${commit:0:12}"),\"domain\":$(json_str "$domain"),\"project\":$(json_str "$(env_in "$env" COMPOSE_PROJECT_NAME)"),\"command\":$(json_bool test "$d" = "$current")}")
  done
  printf '{"os":{"id":%s,"version":%s,"name":%s,"supported":%s},' "$(json_str "$id")" "$(json_str "$version")" \
    "$(json_str "$name")" "$(json_bool os_supported "$id" "$version")"
  printf '"arch":%s,"memoryMb":%d,"cpus":%d,"diskFreeGb":%d,' "$(json_str "$(uname -m)")" "$mem_mb" "$cpus" "$disk_gb"
  printf '"systemd":%s,' "$(json_bool test -d /run/systemd/system)"
  printf '"docker":{"installed":%s,"version":%s},' "$(json_bool test -n "$docker_version")" "$(json_str "$docker_version")"
  printf '"ports":{"80":%s,"443":%s},' "$(json_bool port_taken tcp 80)" "$(json_bool port_taken tcp 443)"
  printf '"panels":%s,"installs":%s,' "$(json_list "${panels[@]}")" "$(json_list "${installs[@]}")"
  printf '"restrictedUser":%s}\n' "$(json_bool id -u "$ADMIN_USER")"
}

# The user whose key the desktop app keeps, and the only program its key may start (see
# admin_ssh_command). The commands it may run as root, each with exactly these arguments; logs prints
# the last lines and returns, as nobody is at a terminal to stop it.
ADMIN_USER=leafbot-admin
ADMIN_SSH=/usr/local/bin/leafbot-admin-ssh
ADMIN_COMMANDS=(status update restart logs detect)
GRANT_KEY=

admin_ssh_command() {
  cat >"$ADMIN_SSH.new" <<'EOF'
#!/bin/bash
# Written by Leaf Bot's install.sh grant-access. The desktop app's key may run only this: its line in
# authorized_keys starts this file instead of what the connection asks, and this passes on a sudo
# command alone. sudo itself allows only the leafbot commands in /etc/sudoers.d/leafbot-admin-*.
set -f
read -r -a words <<<"${SSH_ORIGINAL_COMMAND:-}"
if [ "${words[0]:-}" = sudo ] && [ "${words[1]:-}" = -n ] && [ "${words[2]:-}" = /usr/local/bin/leafbot ]; then
  exec sudo -n "${words[@]:2}"
fi
echo "This key runs only: sudo -n /usr/local/bin/leafbot --dir FOLDER status|update|restart|logs|detect" >&2
exit 1
EOF
  chmod 755 "$ADMIN_SSH.new"
  mv "$ADMIN_SSH.new" "$ADMIN_SSH"
}

grant_access() {
  local key=$GRANT_KEY body home name file tmp line c commands=() sshd
  require_installed
  [ -x /usr/local/bin/leafbot ] || die "leafbot komutu yok; önce kurulumu bitirin." "There is no leafbot command; finish the install first."
  [[ $key =~ ^ssh-ed25519\ [A-Za-z0-9+/]+={0,2}(\ [A-Za-z0-9@._-]+)?$ ]] ||
    die "grant-access bir ssh-ed25519 açık anahtarı ister." "grant-access takes an ssh-ed25519 public key."
  # The folder goes into sudoers as written; a space or a comma would change the rule.
  [[ $DIR =~ ^/[A-Za-z0-9/_.-]+$ ]] || die "Klasör adı sudoers için uygun değil: $DIR" "The folder's name does not suit sudoers: $DIR"
  body=$(printf '%s' "$key" | cut -d' ' -f2)
  if ! command -v visudo >/dev/null 2>&1; then
    DEBIAN_FRONTEND=noninteractive apt-get update -qq >&2
    DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends sudo >/dev/null
  fi
  if ! id -u "$ADMIN_USER" >/dev/null 2>&1; then
    useradd --create-home --shell /bin/bash --comment "Leaf Bot desktop app" "$ADMIN_USER"
  fi
  # No password to log in with, but not locked: sshd turns a locked account away even with a key.
  usermod -p '*' "$ADMIN_USER"
  home=$(getent passwd "$ADMIN_USER" | cut -d: -f6)
  admin_ssh_command
  install -d -m 700 -o "$ADMIN_USER" -g "$ADMIN_USER" "$home/.ssh"
  file=$home/.ssh/authorized_keys
  tmp=$(mktemp)
  # Each desktop that asks keeps its own line; the same key asking again replaces its line. restrict
  # turns off forwarding, which would otherwise reach the server's loopback port and the panel's API.
  [ ! -f "$file" ] || grep -vF " $body" "$file" >"$tmp" || true
  printf 'command="%s",restrict %s\n' "$ADMIN_SSH" "$key" >>"$tmp"
  install -m 600 -o "$ADMIN_USER" -g "$ADMIN_USER" "$tmp" "$file"
  # One file for each installation; sudo skips files whose names have a dot.
  name=$(project_name)
  name=${name//[^A-Za-z0-9_-]/_}
  line="$ADMIN_USER ALL=(root) NOPASSWD:"
  for c in "${ADMIN_COMMANDS[@]}"; do
    [ "${line: -1}" = : ] || line+=","
    line+=" /usr/local/bin/leafbot --dir $DIR $c"
    commands+=("$(json_str "$c")")
  done
  {
    printf '# Written by Leaf Bot install.sh grant-access: the leafbot commands the desktop app may run for %s.\n' "$DIR"
    printf 'Defaults:%s !requiretty\n' "$ADMIN_USER"
    printf '%s\n' "$line"
  } >"$tmp"
  # A broken file in sudoers.d breaks sudo for everyone, so it is checked before it goes there.
  visudo -cqf "$tmp" >/dev/null || die "sudoers kuralı denetimden geçmedi." "The sudoers rule did not pass the check."
  install -m 440 -o root -g root "$tmp" "/etc/sudoers.d/leafbot-admin-$name"
  rm -f "$tmp"
  # sshd may let only some users in; then the key cannot be used, and the app keeps the old login.
  sshd=$(sshd -T 2>/dev/null | grep -Ei '^(allowusers|allowgroups) ' || true)
  printf '{"user":%s,"dir":%s,"commands":%s,"sshdLimits":%s}\n' "$(json_str "$ADMIN_USER")" "$(json_str "$DIR")" \
    "$(json_list "${commands[@]}")" "$(json_str "$sshd")"
}

main() {
  local args=("$@")
  parse_args "$@"
  # An installation made before the rename lives in /opt/yumakbot; the default finds it there.
  if [ "$DIR" = /opt/leafbot ] && [ ! -e /opt/leafbot ] && [ -f /opt/yumakbot/docker/.env ]; then
    DIR=/opt/yumakbot
  fi
  DIR=$(realpath -m "$DIR")
  case $COMMAND in
    detect)
      require_root
      detect
      return
      ;;
    grant-access)
      require_root
      grant_access
      return
      ;;
    panel-projects)
      # Only the JSON goes to stdout; what the stages print on the way goes to stderr. The second stage
      # finds the JSON's descriptor already open.
      if [ -z "${LEAFBOT_JSON_FD:-}" ]; then
        exec 3>&1 1>&2
        export LEAFBOT_JSON_FD=3
      fi
      case $RUNTIME_FLAG in dokploy | coolify) ;; *) die "panel-projects --dokploy ya da --coolify ister." "panel-projects needs --dokploy or --coolify." ;; esac
      # An installation in the folder keeps its checkout; listing projects is for a new one.
      ! installed_env "$(ENV_FILE)" ||
        die "$DIR altında zaten bir kurulum var; yeni kurulum için başka bir klasör verin: --dir /opt/leafbot2" \
          "$DIR already holds an installation; for a new one give another folder: --dir /opt/leafbot2"
      ;;
  esac
  # Installing into a hosting panel; a checkout from before it has no such file.
  # shellcheck source=docker/panel.sh
  [ ! -f "$DIR/docker/panel.sh" ] || . "$DIR/docker/panel.sh"
  require_root
  trap on_exit EXIT
  migrate_old_install
  # An installed server keeps the language it was installed in, unless --lang says otherwise.
  if [ -z "$LANG_GIVEN" ]; then
    local saved
    saved=$(get_env LEAFBOT_INSTALL_LANG)
    [ -z "$saved" ] || UI=$saved
  fi
  case $COMMAND in
    status | logs | restart | access-key | login | phone | ask | compose | export | import | rollback)
      manage
      return
      ;;
  esac
  if [ -z "$STAGE2" ]; then
    check_os
    ensure_packages
    fetch_source
    # The code goes on in the environment, not among the arguments (see the top of the file).
    [ -z "$INSTALL_CODE" ] || export LEAFBOT_INSTALL_CODE="$INSTALL_CODE"
    exec bash "$DIR/docker/install.sh" --stage2 --ref "$REF" --dir "$DIR" "${args[@]}"
  fi
  [ -n "$REF" ] || die "--stage2 --ref ister" "--stage2 needs --ref"
  # A release's images carry its version without the v; a branch has none and is built here.
  IMAGE_TAG=${REF#v}
  IMAGE_TAG=${IMAGE_TAG//\//-}
  if [ "$COMMAND" = panel-projects ]; then
    panel_projects
    return
  fi
  save_env_early
  check_resources
  choose_runtime
  if [ "$RUNTIME" = native ]; then
    install_native
    return
  fi
  if is_panel "$RUNTIME"; then
    install_panel
    return
  fi
  ensure_docker
  check_project_free
  choose_edge
  choose_domain
  write_env
  size_containers
  claim_port_and_bridge
  setup_apparmor
  start_containers
  if db_move_pending; then
    wait_db_move
    start_rest
  else
    wait_healthy
  fi
  ARMED=
  finish_db_move
  record_install
  setup_host
  # Before the certificate: the code's 15 minutes are not spent waiting for it.
  link_account
  [ "$EDGE" = none ] || wait_https
  summary
}

main "$@"
