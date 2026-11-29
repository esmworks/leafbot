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
ACCESS_KEY=
STAGE2=
REF=
LANG_GIVEN=
REST=()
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
  logs [servis] Kayıtları izler (varsayılan: leafbot)
  restart       Kapsayıcıları yeniden başlatır
  access-key    Erişim anahtarını gösterir
  login         Leaf Bot hesabınıza e-posta koduyla girip sunucuyu hesaba bağlar
  phone         Telefon uygulamasını ya da Chrome eklentisini hesabınıza bağlayan QR kodu gösterir
  compose ...   docker compose'u bu kurulumun dosyalarıyla çalıştırır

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
  --access-key ANAHTAR
                     Erişim anahtarını siz verin (en az 24 karakter; harf, rakam, - _ . ~).
                     Verilmezse rastgele üretilir.
  --dir KLASÖR       Kurulum klasörü (varsayılan: /opt/leafbot)
  --repo ADRES       Git deposu (varsayılan: esmworks/leafbot)
  --lang tr|en       İletilerin dili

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
  logs [service] Follow the logs (default: leafbot)
  restart       Restart the containers
  access-key    Show the access key
  login         Sign in to your Leaf Bot account with an email code and link the server to it
  phone         Show the QR code that signs the phone app or the Chrome extension in to your account
  compose ...   Run docker compose with this installation's files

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
  --access-key KEY   Choose the access key yourself (at least 24 characters: letters, digits, - _ . ~).
                     Without it, a random one is made.
  --dir FOLDER       Installation folder (default: /opt/leafbot)
  --repo URL         Git repository (default: esmworks/leafbot)
  --lang tr|en       Language of the messages

The command from your account's "Add a server" page carries a LEAFBOT_INSTALL_CODE line before the
script; the server then joins that account at the end of the install.
EOF
  fi
}

need_value() { [ "$2" -ge 2 ] || die "$1 bir değer ister" "$1 needs a value"; }

parse_args() {
  while [ $# -gt 0 ]; do
    case $1 in
      install | update | status | restart | access-key | login | phone)
        COMMAND=$1
        shift
        ;;
      logs | compose)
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

# The files and settings every compose call uses. An installation made before the rename keeps its
# project name (see migrate_old_install), so compose finds its containers and volumes.
compose_base() {
  BASE=(-f "$DIR/docker/compose.yml" -f "$DIR/docker/compose.vps.yml" --env-file "$(ENV_FILE)")
  local project
  project=$(get_env COMPOSE_PROJECT_NAME)
  [ -z "$project" ] || BASE+=(-p "$project")
}

compose() {
  compose_base
  local args=("${BASE[@]}")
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
    logs) compose logs -f --tail 200 "${REST[@]:-leafbot}" ;;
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
        compose exec "${env[@]}" leafbot node dist/index.mjs login
        # The running server reaches the account only after it starts again.
        say "Sunucu yeniden başlatılıyor." "Restarting the server."
        compose restart leafbot
        ! systemctl is-enabled --quiet "$(firewall_unit)" 2>/dev/null || systemctl restart "$(firewall_unit)"
      else
        # Stopped, or starting again after a failure: a container of its own asks, and the server
        # reads the link at its next start.
        compose run --rm "${env[@]}" leafbot node dist/index.mjs login
        say "Sunucu çalışmıyor; başlatmak için: sudo leafbot restart" \
          "The server is not running; start it with: sudo leafbot restart"
      fi
      ;;
    phone)
      # Asks the running server for a one-time code of the account it is linked to.
      compose exec -e LANG="$UI" leafbot node dist/index.mjs phone
      ;;
    compose) compose "${REST[@]}" ;;
  esac
}

check_os() {
  [ -r /etc/os-release ] || die "/etc/os-release yok; Ubuntu ya da Debian gerekir." "No /etc/os-release; Ubuntu or Debian is needed."
  # shellcheck disable=SC1091
  . /etc/os-release
  local major=${VERSION_ID%%.*}
  case "${ID:-}" in
    ubuntu) [ "${major:-0}" -ge 22 ] || die "Ubuntu 22.04 ya da sonrası gerekir." "Ubuntu 22.04 or later is needed." ;;
    debian) [ "${major:-0}" -ge 12 ] || die "Debian 12 ya da sonrası gerekir." "Debian 12 or later is needed." ;;
    *) die "Yalnızca Ubuntu (22.04+) ve Debian (12+) destekleniyor; bu sistem: ${PRETTY_NAME:-$ID}" \
      "Only Ubuntu (22.04+) and Debian (12+) are supported; this system: ${PRETTY_NAME:-$ID}" ;;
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
    warn "Botların bilgisayarı tek başına 6 GB'a kadar bellek kullanır; 8 GB önerilir." \
      "The bots' desktops alone use up to 6 GB of memory; 8 GB is recommended."
  fi
  disk_gb=$(($(df -Pk / | awk 'NR==2 {print $4}') / 1024 / 1024))
  [ "$disk_gb" -ge 10 ] ||
    warn "Diskte ${disk_gb} GB boş yer var; imajlar ve veriler için en az 10 GB önerilir." \
      "The disk has ${disk_gb} GB free; at least 10 GB is recommended for the images and data."
}

effective_computer() {
  if [ -n "$COMPUTER" ]; then printf '%s' "$COMPUTER"; else printf '%s' "$(get_env LEAFBOT_COMPUTER)"; fi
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
  local service=$1
  shift
  docker ps -q "$@" --filter "label=com.docker.compose.project=$(project_name)" \
    --filter "label=com.docker.compose.project.working_dir=$DIR/docker" \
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
  # Hex values: they go into DATABASE_URL and compose files as they are.
  local key
  for key in POSTGRES_PASSWORD LEAFBOT_COMPUTER_TOKEN LEAFBOT_PROXY_SECRET; do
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
  for id in $(own_containers leafbot -a); do
    [ "$(docker inspect -f '{{.State.StartedAt}}' "$id" 2>/dev/null)" = 0001-01-01T00:00:00Z ] || return 0
  done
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
  local build=()
  local pull=(db)
  [ "$EDGE" = none ] || pull+=(caddy)
  step "İmajlar indiriliyor" "Pulling the images"
  compose pull --quiet "${pull[@]}"
  if [[ $REF =~ ^v[0-9] ]] && docker pull --quiet "$server" >/dev/null 2>&1 &&
    { [ "$(get_env LEAFBOT_COMPUTER)" != 1 ] || docker pull --quiet "$computer" >/dev/null 2>&1; }; then
    :
  else
    build=(--build)
    warn "$REF için hazır imaj yok; imajlar bu sunucuda derleniyor. Bu 10-20 dakika sürer ve 4 GB'tan az bellekte yarıda kalabilir." \
      "There is no ready-made image for $REF; the images are built on this server. This takes 10-20 minutes and can fail with less than 4 GB of memory."
  fi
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
  compose up -d --remove-orphans "${build[@]}"
}

wait_healthy() {
  local port
  port=$(get_env LEAFBOT_PORT)
  step "Sunucunun açılması bekleniyor" "Waiting for the server to start"
  for _ in $(seq 1 90); do
    if curl -fsS --max-time 3 "http://127.0.0.1:${port:-4319}/api/health" >/dev/null 2>&1; then
      return 0
    fi
    sleep 2
  done
  die "Sunucu 3 dakikada açılmadı. Kayıtlar: leafbot logs" "The server did not start within 3 minutes. Logs: leafbot logs"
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
  local env=(-e LANG="$UI" -e LEAFBOT_SERVER_NAME="$(get_env LEAFBOT_DOMAIN)")
  # Piped in, not passed as an argument, so `ps` does not show it.
  if printf '%s\n' "$INSTALL_CODE" | compose exec -T "${env[@]}" leafbot node dist/index.mjs login --code; then
    LINKED=1
    # The running server reaches the account only after it starts again.
    compose restart leafbot >/dev/null
    ! systemctl is-enabled --quiet "$(firewall_unit)" 2>/dev/null || systemctl restart "$(firewall_unit)"
  else
    warn "Sunucu hesabınıza bağlanamadı. Kurulum tamam; bağlamak için: sudo leafbot login" \
      "The server could not be linked to your account. The install is complete; to link it: sudo leafbot login"
  fi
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
  say "Komutlar: leafbot status | logs | update | restart | access-key | login | phone" \
    "Commands: leafbot status | logs | update | restart | access-key | login | phone"
  say "Yedek: uygulamadaki şifreli tam yedek ya da $DIR/docker/.env dosyası ile Docker birimleri." \
    "Backups: the password-sealed full backup in the app, or $DIR/docker/.env together with the Docker volumes."
}

main() {
  local args=("$@")
  parse_args "$@"
  # An installation made before the rename lives in /opt/yumakbot; the default finds it there.
  if [ "$DIR" = /opt/leafbot ] && [ ! -e /opt/leafbot ] && [ -f /opt/yumakbot/docker/.env ]; then
    DIR=/opt/yumakbot
  fi
  DIR=$(realpath -m "$DIR")
  require_root
  migrate_old_install
  # An installed server keeps the language it was installed in, unless --lang says otherwise.
  if [ -z "$LANG_GIVEN" ]; then
    local saved
    saved=$(get_env LEAFBOT_INSTALL_LANG)
    [ -z "$saved" ] || UI=$saved
  fi
  case $COMMAND in
    status | logs | restart | access-key | login | phone | compose)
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
  check_resources
  ensure_docker
  check_project_free
  choose_edge
  choose_domain
  write_env
  claim_port_and_bridge
  setup_apparmor
  start_containers
  wait_healthy
  setup_host
  # Before the certificate: the code's 15 minutes are not spent waiting for it.
  link_account
  [ "$EDGE" = none ] || wait_https
  summary
}

main "$@"
