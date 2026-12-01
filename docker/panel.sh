# shellcheck shell=bash
# Installing into a hosting panel, Dokploy or Coolify, for docker/install.sh, which reads this file and
# whose functions and settings it uses.
#
# The panel runs the containers: it fetches the release from the repository, starts docker/compose.yml
# with the settings the installer hands it, and routes a domain to the gateway service with its own
# certificate. The installer makes the panel's API key, picks or makes the project, makes the app and
# waits for its deploy; then it does what a panel cannot: the egress firewall on the host, AppArmor, and
# linking the server to the Leaf Bot account. `sudo leafbot update` deploys the next release through the
# panel. Snapshots, rollback, export and import are the panel's business here (its volume backups), as
# the installer does not own the containers.
#
# The installer's docker/.env keeps what the installer needs: LEAFBOT_RUNTIME (dokploy or coolify),
# COMPOSE_PROJECT_NAME (the panel's name for the app, which is the compose project), LEAFBOT_PANEL_URL,
# LEAFBOT_PANEL_KEY, LEAFBOT_PANEL_APP (the app's id in the panel) and LEAFBOT_PANEL_DOMAIN, besides the
# settings it hands the app. Those it sets on every run (panel_settings); any other variable added in the
# panel stays.

# Private files of this run: the API key's header, the answers, the server's settings for `login`.
PANEL_TMP=
PANEL_IMAGES=
PANEL_DOMAIN=
PANEL_ADD_DOMAIN=
PANEL_DOMAIN_SET=

panel_title() { case $1 in dokploy) printf Dokploy ;; coolify) printf Coolify ;; esac; }

# Whether someone at a terminal can answer: through `curl | bash` stdin is the script, so questions go
# to the terminal itself; from cloud-init there is none.
can_ask() { [ -z "$YES" ] && (: </dev/tty) 2>/dev/null; }

# One answer from the terminal; ask_secret does not show what is typed.
ask() {
  local answer=
  printf '%s ' "$(t "$1" "$2")" >/dev/tty
  IFS= read -r answer </dev/tty || true
  printf '%s' "$answer"
}
ask_secret() {
  local answer=
  printf '%s ' "$(t "$1" "$2")" >/dev/tty
  IFS= read -rs answer </dev/tty || true
  printf '\n' >/dev/tty
  printf '%s' "$answer"
}

# Numbered choices on the terminal; prints the number picked. DEFAULT is taken on an empty answer.
ask_choice() {
  local count=$1 default=$2 answer
  while :; do
    answer=$(ask "Seçiminiz [$default]:" "Your choice [$default]:")
    answer=${answer:-$default}
    if [[ $answer =~ ^[0-9]+$ ]] && [ "$answer" -ge 1 ] && [ "$answer" -le "$count" ]; then
      printf '%s' "$answer"
      return 0
    fi
  done
}

# A fresh installation asks where it goes: into a panel found on this machine, into Docker run by this
# script, or straight onto the machine. Sets RUNTIME_FLAG.
ask_runtime() {
  local options=() labels=() n panel found=()
  for panel in dokploy coolify; do
    panel_found "$panel" || continue
    found+=("$(panel_title "$panel")")
    options+=("$panel")
    labels+=("$(t "$(panel_title "$panel") paneline, bir uygulama olarak (panel çalıştırır ve günceller)" \
      "Into $(panel_title "$panel"), as an app (the panel runs and updates it)")")
  done
  options+=(docker native)
  labels+=("$(t "Docker'a, panelsiz (bu betik çalıştırır ve günceller)" "Into Docker, without a panel (this script runs and updates it)")")
  labels+=("$(t "Doğrudan sunucuya, Docker'sız (systemd servisi; web sayfası ve botların bilgisayarı yok)" \
    "Straight onto the server, without Docker (a systemd service; no web page and no bots' desktops)")")
  printf '\n' >/dev/tty
  [ ${#found[@]} -eq 0 ] ||
    printf '%s\n' "$(t "Bu sunucuda bulunan panel: ${found[*]}" "Panel found on this server: ${found[*]}")" >/dev/tty
  printf '%s\n' "$(t 'Leaf Bot nereye kurulsun?' 'Where should Leaf Bot be installed?')" >/dev/tty
  for n in "${!labels[@]}"; do
    printf '  %d) %s\n' $((n + 1)) "${labels[n]}" >/dev/tty
  done
  n=$(ask_choice ${#options[@]} 1)
  RUNTIME_FLAG=${options[n - 1]}
}

# What a panel installation cannot do, said before anything is made.
check_panel_choice() {
  panel_found "$RUNTIME" ||
    die "Bu sunucuda $(panel_title "$RUNTIME") çalışmıyor." "$(panel_title "$RUNTIME") does not run on this server."
  [ "$WEB" != caddy ] ||
    die "Panelde web sayfasını panel sunar; --web yerine alan adını --domain ile verin." \
      "In a panel the panel serves the web page; give the domain with --domain instead of --web."
  # compose.yml starts the bots' desktops; only compose.vps.yml, which a panel does not read, makes
  # them optional.
  [ "$COMPUTER" != 0 ] ||
    warn "Panelde botların bilgisayarı her zaman çalışır; --no-computer yok sayıldı." \
      "In a panel the bots' desktops always run; --no-computer is ignored."
}

panel_packages() {
  local missing=()
  command -v jq >/dev/null 2>&1 || missing+=(jq)
  command -v openssl >/dev/null 2>&1 || missing+=(openssl)
  [ ${#missing[@]} -eq 0 ] && return 0
  step "Gerekli paketler kuruluyor: ${missing[*]}" "Installing required packages: ${missing[*]}"
  DEBIAN_FRONTEND=noninteractive apt-get update -qq
  DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends "${missing[@]}" >/dev/null
}

panel_init() {
  [ -n "$PANEL_TMP" ] || PANEL_TMP=$(mktemp -d)
  chmod 700 "$PANEL_TMP"
}

# --- The panel's API ------------------------------------------------------------------------------------

# The key goes in a header file, never on a command line, where `ps` would show it.
panel_auth() {
  (
    umask 077
    case $RUNTIME in
      dokploy) printf 'x-api-key: %s\n' "$1" ;;
      coolify) printf 'Authorization: Bearer %s\n' "$1" ;;
    esac >"$PANEL_TMP/auth"
  )
}

# panel_api METHOD PATH [JSON]: the answer on stdout. On an HTTP error it fails and leaves the status
# and the panel's message in $PANEL_TMP/error. The body goes through stdin: it carries the secrets.
panel_api() {
  local method=$1 path=$2 body=${3-} code
  local args=(-sS --max-time 60 -o "$PANEL_TMP/answer" -w '%{http_code}' -X "$method"
    -H "@$PANEL_TMP/auth" -H 'Accept: application/json')
  [ -z "$body" ] || args+=(-H 'Content-Type: application/json' --data-binary @-)
  code=$(printf '%s' "$body" | curl "${args[@]}" "$(get_env LEAFBOT_PANEL_URL)$path" 2>"$PANEL_TMP/curl") || code=000
  if [[ $code != 2* ]]; then
    {
      printf 'HTTP %s ' "$code"
      head -c 400 "$PANEL_TMP/answer" 2>/dev/null || true
      head -c 200 "$PANEL_TMP/curl" 2>/dev/null || true
    } | tr '\n' ' ' >"$PANEL_TMP/error"
    return 1
  fi
  cat "$PANEL_TMP/answer"
}

panel_die() {
  local why
  why=$(cat "$PANEL_TMP/error" 2>/dev/null || true)
  die "$1 ($why)" "$2 ($why)"
}

panel_default_url() {
  local port
  case $RUNTIME in
    dokploy) printf 'http://127.0.0.1:3000/api' ;;
    coolify)
      port=$(sed -n 's/^APP_PORT=//p' /data/coolify/source/.env 2>/dev/null | tail -n 1)
      printf 'http://127.0.0.1:%s/api/v1' "${port:-8000}"
      ;;
  esac
}

# Whether the saved key opens the API.
panel_key_works() {
  [ -n "$1" ] || return 1
  panel_auth "$1"
  case $RUNTIME in
    dokploy) panel_api GET /project.all >/dev/null ;;
    coolify) panel_api GET /projects >/dev/null ;;
  esac
}

# A key of the panel's owner, made in the panel's own database as its API key page would make it.
# Prints "ID KEY", or fails without leaving a row behind.
dokploy_make_key() {
  local db owner user org id key hash
  db=$(docker ps -q --filter name=dokploy-postgres --filter status=running 2>/dev/null | head -n 1)
  [ -n "$db" ] || return 1
  owner=$(printf "select user_id || ' ' || organization_id from member where role = 'owner' order by created_at limit 1;\n" |
    docker exec -i "$db" psql -U dokploy -d dokploy -v ON_ERROR_STOP=1 -qAt 2>/dev/null) || return 1
  read -r user org <<<"$owner" || true
  [ -n "${org:-}" ] || return 1
  id=leafbot$(random_hex | cut -c 1-24)
  key=leafbot_$(random_hex)
  # The API checks a key by its SHA-256, base64url without padding.
  hash=$(printf '%s' "$key" | openssl dgst -sha256 -binary | base64 | tr '+/' '-_' | tr -d '=\n')
  # Without a rate limit: the default lets a key make ten requests a day. The organization in the
  # metadata is the one the API acts in.
  docker exec -i "$db" psql -U dokploy -d dokploy -v ON_ERROR_STOP=1 -q \
    -v id="$id" -v hash="$hash" -v start="${key:0:6}" -v user="$user" -v meta="{\"organizationId\":\"$org\"}" \
    >/dev/null 2>&1 <<'SQL' || return 1
insert into apikey (id, name, start, prefix, key, enabled, rate_limit_enabled, request_count, created_at,
  updated_at, metadata, config_id, reference_id)
values (:'id', 'Leaf Bot installer', :'start', null, :'hash', true, false, 0, now() at time zone 'utc',
  now() at time zone 'utc', :'meta', 'default', :'user');
SQL
  printf '%s %s' "$id" "$key"
}

dokploy_drop_key() {
  local db
  db=$(docker ps -q --filter name=dokploy-postgres --filter status=running 2>/dev/null | head -n 1)
  [ -n "$db" ] || return 0
  printf "delete from apikey where id = :'id';\n" |
    docker exec -i "$db" psql -U dokploy -d dokploy -q -v id="$1" >/dev/null 2>&1 || true
}

coolify_tinker() { docker exec coolify php artisan tinker --execute="$1" 2>/dev/null; }
# Whether the last answer said the API is turned off, as a fresh Coolify has it.
coolify_api_off() { [ "$RUNTIME" = coolify ] && grep -q 'API is disabled' "$PANEL_TMP/error" 2>/dev/null; }

# A token of the root user in the root team, made through the app's own code. Prints "ID TOKEN".
coolify_make_key() {
  local token
  token=$(coolify_tinker 'echo App\Models\User::findOrFail(0)->createToken("Leaf Bot installer", ["root"], null, 0)->plainTextToken, PHP_EOL;' |
    grep -E '^[0-9]+\|[A-Za-z0-9]+$' | tail -n 1) || return 1
  [ -n "$token" ] || return 1
  printf '%s %s' "${token%%|*}" "$token"
}

coolify_drop_key() {
  [[ $1 =~ ^[0-9]+$ ]] || return 0
  coolify_tinker "App\\Models\\PersonalAccessToken::whereKey($1)->delete();" >/dev/null || true
}

# The API's address and a key that opens it: the saved one, else a new one made in the panel, else one
# the person pastes from the panel.
panel_connect() {
  local title key made
  title=$(panel_title "$RUNTIME")
  [ -n "$(get_env LEAFBOT_PANEL_URL)" ] || set_env LEAFBOT_PANEL_URL "$(panel_default_url)"
  [ "$(curl -s -o /dev/null --max-time 10 -w '%{http_code}' "$(get_env LEAFBOT_PANEL_URL)/" 2>/dev/null || true)" != 000 ] ||
    die "$title API'sine ulaşılamadı ($(get_env LEAFBOT_PANEL_URL)); docker/.env içinde LEAFBOT_PANEL_URL ile verin." \
      "Could not reach the $title API ($(get_env LEAFBOT_PANEL_URL)); set it as LEAFBOT_PANEL_URL in docker/.env."
  key=$(get_env LEAFBOT_PANEL_KEY)
  panel_key_works "$key" && return 0
  # A saved key the panel did not turn away (it answered with an error of its own) stays; a new key
  # would not fix that, and each try would leave another row.
  if [ -n "$key" ] && ! grep -qE '^HTTP (401|403) ' "$PANEL_TMP/error" 2>/dev/null; then
    panel_die "$title API'si yanıt vermedi" "The $title API did not answer"
  fi
  step "$title için API anahtarı oluşturuluyor" "Making an API key for $title"
  made=$("${RUNTIME}_make_key" || true)
  if [ -n "$made" ]; then
    key=${made#* }
    if ! panel_key_works "$key" && coolify_api_off; then
      say "Coolify'ın API'si kapalı; açılıyor (Settings > Advanced > API)." \
        "Coolify's API is off; turning it on (Settings > Advanced > API)."
      coolify_tinker 'App\Models\InstanceSettings::findOrFail(0)->update(["is_api_enabled"=>true]);' >/dev/null || true
    fi
    if panel_key_works "$key"; then
      set_env LEAFBOT_PANEL_KEY "$key"
      return 0
    fi
    "${RUNTIME}_drop_key" "${made%% *}"
  fi
  warn "$title API anahtarı kendiliğinden oluşturulamadı ($(cat "$PANEL_TMP/error" 2>/dev/null || true))." \
    "Could not make the $title API key by itself ($(cat "$PANEL_TMP/error" 2>/dev/null || true))."
  can_ask ||
    die "$title panelinde bir API anahtarı oluşturup docker/.env içinde LEAFBOT_PANEL_KEY olarak verin ve yeniden çalıştırın." \
      "Make an API key in $title, set it as LEAFBOT_PANEL_KEY in docker/.env and run this again."
  while :; do
    case $RUNTIME in
      dokploy) key=$(ask_secret "Dokploy'da Settings > Profile > API/CLI bölümünden bir anahtar oluşturup yapıştırın:" \
        "Make a key in Dokploy under Settings > Profile > API/CLI and paste it:") ;;
      coolify) key=$(ask_secret "Coolify'da Keys & Tokens > API tokens bölümünden 'root' yetkili bir anahtar oluşturup yapıştırın:" \
        "Make a token with the 'root' permission in Coolify under Keys & Tokens > API tokens and paste it:") ;;
    esac
    [ -n "$key" ] || die "API anahtarı verilmedi." "No API key was given."
    if panel_key_works "$key"; then
      set_env LEAFBOT_PANEL_KEY "$key"
      return 0
    fi
    warn "Bu anahtar API'yi açmadı ($(cat "$PANEL_TMP/error" 2>/dev/null || true))." \
      "This key does not open the API ($(cat "$PANEL_TMP/error" 2>/dev/null || true))."
  done
}

# --- Project, app and domain -----------------------------------------------------------------------------

# Picks from LIST (name<TAB>id<TAB>environment lines) or names a new project: --project NAME, else a
# question, else a project called Leaf Bot. Sets PICK_ID and PICK_ENV, or PICK_NEW to the new name.
pick_project() {
  local list=$1 name id env i n names=() ids=() envs=()
  PICK_ID=
  PICK_ENV=
  PICK_NEW=
  while IFS=$'\t' read -r name id env; do
    [ -n "$id" ] || continue
    names+=("$name")
    ids+=("$id")
    envs+=("$env")
  done <<<"$list"
  if [ -z "$PANEL_PROJECT" ] && can_ask; then
    n=$((${#names[@]} + 1))
    printf '\n%s\n' "$(t 'Leaf Bot hangi projeye kurulsun?' 'Which project should Leaf Bot go into?')" >/dev/tty
    for i in "${!names[@]}"; do
      printf '  %d) %s\n' $((i + 1)) "${names[i]}" >/dev/tty
    done
    printf '  %d) %s\n' "$n" "$(t 'Yeni bir proje' 'A new project')" >/dev/tty
    i=$(ask_choice "$n" "$n")
    if [ "$i" -lt "$n" ]; then
      PICK_ID=${ids[i - 1]}
      PICK_ENV=${envs[i - 1]}
      return 0
    fi
    PANEL_PROJECT=$(ask 'Yeni projenin adı [Leaf Bot]:' 'Name of the new project [Leaf Bot]:')
  fi
  PANEL_PROJECT=${PANEL_PROJECT:-Leaf Bot}
  for i in "${!names[@]}"; do
    if [ "${names[i]}" = "$PANEL_PROJECT" ]; then
      PICK_ID=${ids[i]}
      PICK_ENV=${envs[i]}
      return 0
    fi
  done
  PICK_NEW=$PANEL_PROJECT
}

# The app's name as the panel shows it (--app, else a question, else Leaf Bot), and as a slug.
pick_app_name() {
  if [ -z "$PANEL_APP_NAME" ] && can_ask; then
    PANEL_APP_NAME=$(ask 'Uygulamanın adı [Leaf Bot]:' "The app's name [Leaf Bot]:")
  fi
  PANEL_APP_NAME=${PANEL_APP_NAME:-Leaf Bot}
  APP_SLUG=$(printf '%s' "$PANEL_APP_NAME" | tr '[:upper:]' '[:lower:]' | tr -c 'a-z0-9' '-' |
    sed 's/--*/-/g; s/^-//; s/-$//' | cut -c 1-40)
  APP_SLUG=${APP_SLUG:-leafbot}
}

# The address the panel serves the web page on, through the gateway service: --domain, else the one
# saved, else asked on the first install. None means no web page; the server is reached through the
# account, as without a panel.
panel_choose_domain() {
  [ -z "$PANEL_DOMAIN_SET" ] || return 0
  PANEL_DOMAIN_SET=1
  local domain=${DOMAIN:-$(get_env LEAFBOT_PANEL_DOMAIN)}
  # The panel gets the domain on the first install, or when --domain names one again.
  PANEL_ADD_DOMAIN=$DOMAIN
  [ -n "$(get_env LEAFBOT_INSTALLED_COMMIT)" ] || PANEL_ADD_DOMAIN=1
  if [ -z "$domain" ] && [ -z "$(get_env LEAFBOT_INSTALLED_COMMIT)" ] && can_ask; then
    printf '\n' >/dev/tty
    domain=$(ask "Panelin web sayfasını sunacağı alan adı (ör. bot.ornek.com; DNS kaydı bu sunucuyu göstermeli). Boş bırakırsanız web sayfası olmaz, sunucuya Leaf Bot hesabınızdan ulaşırsınız:" \
      "The domain the panel serves the web page on (e.g. bot.example.com; its DNS record must point at this server). Left empty there is no web page and you reach the server through your Leaf Bot account:")
  fi
  domain=$(printf '%s' "$domain" | tr '[:upper:]' '[:lower:]')
  domain=${domain#https://}
  domain=${domain#http://}
  domain=${domain%%/*}
  if [ -n "$domain" ]; then
    [[ $domain =~ ^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$ ]] ||
      die "Geçersiz alan adı: $domain" "Not a valid domain name: $domain"
    # The name the account lists the server by, too.
    DOMAIN=$domain
  fi
  PANEL_DOMAIN=$domain
}

# The panel's projects, a line each: name, id and the environment to install into, tab-separated.
dokploy_projects() {
  local projects
  projects=$(panel_api GET /project.all) || panel_die "Dokploy projeleri okunamadı" "Could not read the Dokploy projects"
  jq -r '.[] | (.environments // []) as $envs
    | [.name, .projectId, ((($envs | map(select(.name == "production"))) + $envs)[0].environmentId // "")]
    | @tsv' <<<"$projects" || die "Dokploy'un yanıtı okunamadı." "Could not read Dokploy's answer."
}
coolify_projects() {
  local projects
  projects=$(panel_api GET /projects) || panel_die "Coolify projeleri okunamadı" "Could not read the Coolify projects"
  jq -r '.[] | [.name, .uuid, ""] | @tsv' <<<"$projects" || die "Coolify'ın yanıtı okunamadı." "Could not read Coolify's answer."
}

dokploy_make_app() {
  local list answer project_id env_id app
  list=$(dokploy_projects)
  pick_project "$list"
  if [ -n "$PICK_NEW" ]; then
    answer=$(panel_api POST /project.create "$(jq -n --arg name "$PICK_NEW" '{name: $name}')") ||
      panel_die "Dokploy'da proje oluşturulamadı" "Could not make the project in Dokploy"
    project_id=$(jq -r '.project.projectId // .projectId // empty' <<<"$answer")
    env_id=$(jq -r '.environment.environmentId // ((.project.environments // .environments // [])[0].environmentId) // empty' <<<"$answer")
    say "Dokploy'da '$PICK_NEW' projesi oluşturuldu." "Made the project '$PICK_NEW' in Dokploy."
  else
    project_id=$PICK_ID
    env_id=$PICK_ENV
  fi
  [ -n "$env_id" ] || die "Dokploy projesinde ortam (environment) bulunamadı." "The Dokploy project has no environment."
  pick_app_name
  panel_choose_domain
  app=$(panel_api POST /compose.create "$(jq -n --arg name "$PANEL_APP_NAME" --arg env "$env_id" --arg slug "$APP_SLUG" \
    '{name: $name, environmentId: $env, composeType: "docker-compose", appName: $slug}')") ||
    panel_die "Dokploy'da uygulama oluşturulamadı" "Could not make the app in Dokploy"
  PANEL_NEW_ID=$(jq -r '.composeId // empty' <<<"$app")
  PANEL_NEW_PROJECT=$(jq -r '.appName // empty' <<<"$app")
  [ -n "$PANEL_NEW_ID" ] && [ -n "$PANEL_NEW_PROJECT" ] ||
    die "Dokploy uygulamanın kimliğini vermedi." "Dokploy did not give the app's id."
}

coolify_make_app() {
  local list answer project_id env_id server body
  list=$(coolify_projects)
  pick_project "$list"
  if [ -n "$PICK_NEW" ]; then
    answer=$(panel_api POST /projects "$(jq -n --arg name "$PICK_NEW" '{name: $name}')") ||
      panel_die "Coolify'da proje oluşturulamadı" "Could not make the project in Coolify"
    project_id=$(jq -r '.uuid // empty' <<<"$answer")
    say "Coolify'da '$PICK_NEW' projesi oluşturuldu." "Made the project '$PICK_NEW' in Coolify."
  else
    project_id=$PICK_ID
  fi
  # A project starts with a production environment.
  answer=$(panel_api GET "/projects/$project_id/environments") ||
    panel_die "Coolify projesinin ortamları okunamadı" "Could not read the Coolify project's environments"
  env_id=$(jq -r '(map(select(.name == "production")) + .)[0].uuid // empty' <<<"$answer")
  [ -n "$env_id" ] || die "Coolify projesinde ortam (environment) bulunamadı." "The Coolify project has no environment."
  answer=$(panel_api GET /servers) || panel_die "Coolify sunucuları okunamadı" "Could not read the Coolify servers"
  server=$(jq -r '(map(select(.ip == "host.docker.internal" or .name == "localhost")))[0].uuid // empty' <<<"$answer")
  [ -n "$server" ] || die "Coolify'da bu makine (localhost) sunucu olarak bulunamadı." \
    "Coolify does not list this machine (localhost) as a server."
  pick_app_name
  panel_choose_domain
  # The repository stays on the host (is_preserve_repository_enabled): compose.yml mounts files next to
  # it, which Coolify otherwise turns into empty folders.
  body=$(jq -n --arg project "$project_id" --arg env "$env_id" --arg server "$server" --arg name "$PANEL_APP_NAME" \
    --arg repo "$(panel_repo)" --arg ref "$REF" --arg domain "$PANEL_DOMAIN" '{
      project_uuid: $project, environment_uuid: $env, server_uuid: $server, name: $name,
      git_repository: $repo, git_branch: $ref, build_pack: "dockercompose",
      base_directory: "/docker", docker_compose_location: "/compose.yml",
      is_preserve_repository_enabled: true, instant_deploy: false
    } + (if $domain == "" then {} else {docker_compose_domains: [{name: "gateway", domain: ("https://" + $domain + ":4319")}]} end)')
  answer=$(panel_api POST /applications/public "$body") ||
    panel_die "Coolify'da uygulama oluşturulamadı" "Could not make the app in Coolify"
  PANEL_NEW_ID=$(jq -r '.uuid // empty' <<<"$answer")
  # The app's id is its compose project.
  PANEL_NEW_PROJECT=$PANEL_NEW_ID
  [ -n "$PANEL_NEW_ID" ] || die "Coolify uygulamanın kimliğini vermedi." "Coolify did not give the app's id."
}

# The app this installation runs as: the saved one, or a new one. Saved as soon as the panel makes it,
# so a run that stops after this goes on with the same app instead of making another.
panel_app() {
  local app=$1 title
  title=$(panel_title "$RUNTIME")
  if [ -n "$app" ]; then
    case $RUNTIME in
      dokploy) panel_api GET "/compose.one?composeId=$app" >/dev/null ;;
      coolify) panel_api GET "/applications/$app" >/dev/null ;;
    esac && return 0
    grep -q '^HTTP 404 ' "$PANEL_TMP/error" 2>/dev/null ||
      panel_die "$title uygulaması okunamadı" "Could not read the $title app"
    # Gone from the panel: a running server would hold its containers, so only one that never ran is
    # made again.
    [ -z "$(own_containers leafbot -a)" ] ||
      panel_die "Bu kurulumun $title uygulaması panelde yok ama kapsayıcıları çalışıyor; hiçbir şeye dokunulmadı" \
        "This installation's $title app is gone from the panel but its containers still run; nothing was touched"
    warn "Kayıtlı $title uygulaması panelde yok; yenisi oluşturuluyor." \
      "The saved $title app is gone from the panel; making a new one."
  fi
  step "$title uygulaması oluşturuluyor" "Making the $title app"
  "${RUNTIME}_make_app"
  set_env LEAFBOT_RUNTIME "$RUNTIME"
  set_env LEAFBOT_PANEL_APP "$PANEL_NEW_ID"
  set_env COMPOSE_PROJECT_NAME "$PANEL_NEW_PROJECT"
  say "Uygulama: $PANEL_APP_NAME ($PANEL_NEW_PROJECT)" "App: $PANEL_APP_NAME ($PANEL_NEW_PROJECT)"
}

panel_repo() {
  local repo=$REPO
  [ -n "$repo" ] || repo=$(git -C "$DIR" remote get-url origin 2>/dev/null || true)
  printf '%s' "${repo:-$DEFAULT_REPO}"
}

# Whether the release's ready-made images can run instead of a build on every deploy: a release, with
# compose.images.yml, whose image is published.
panel_images() {
  if [ -z "$PANEL_IMAGES" ]; then
    PANEL_IMAGES=0
    if [[ $REF =~ ^v[0-9] ]] && [ -f "$DIR/docker/compose.images.yml" ] &&
      docker manifest inspect "ghcr.io/esmworks/leafbot-server:$IMAGE_TAG" >/dev/null 2>&1; then
      PANEL_IMAGES=1
    fi
  fi
  [ "$PANEL_IMAGES" = 1 ]
}

# Whether the Dokploy app follows the latest release rather than staying on the one installed now, so
# that its Deploy button alone brings the next release: the case when no --version picked one and the
# release has ready-made images. The app then deploys from main, whose compose files are written to
# run the published release's images too, and leaves LEAFBOT_VERSION empty, so compose.images.yml
# pulls latest. Coolify builds its images from the branch, so there it would deploy unreleased code.
panel_follows_latest() {
  [ "$RUNTIME" = dokploy ] && [ -z "$VERSION" ] && panel_images
}

# The branch or tag the app deploys from.
panel_branch() {
  if panel_follows_latest; then printf main; else printf '%s' "$REF"; fi
}

# The settings the installer hands the app, as KEY=VALUE lines: the server's secrets, the port and the
# bridge it claimed, AppArmor, the containers' sizes and the web address. Set on every run from the
# installer's docker/.env; the rest of the app's variables are the person's.
panel_settings() {
  local key value domain
  for key in LEAFBOT_ACCESS_KEY LEAFBOT_COMPUTER_TOKEN LEAFBOT_PROXY_SECRET LEAFBOT_PORT LEAFBOT_BRIDGE \
    LEAFBOT_APPARMOR LEAFBOT_SERVER_MEM LEAFBOT_SERVER_CPUS LEAFBOT_SERVER_PIDS LEAFBOT_COMPUTER_MEM \
    LEAFBOT_COMPUTER_CPUS LEAFBOT_COMPUTER_PIDS LEAFBOT_COMPUTER_MAX; do
    # An unset one is left out, so compose.yml's default applies.
    value=$(get_env "$key")
    [ -z "$value" ] || printf '%s=%s\n' "$key" "$value"
  done
  domain=$(get_env LEAFBOT_PANEL_DOMAIN)
  if [ -n "$domain" ]; then
    printf 'LEAFBOT_PUBLIC_URL=https://%s\nLEAFBOT_ALLOWED_HOSTS=%s\nLEAFBOT_SECURE_COOKIES=1\n' "$domain" "$domain"
  fi
  # Written empty rather than left out when following the latest release, so the version an earlier
  # run pinned in the app is cleared; compose.images.yml takes an empty one as latest.
  if panel_follows_latest; then
    printf 'LEAFBOT_VERSION=\n'
  elif panel_images; then
    printf 'LEAFBOT_VERSION=%s\n' "$IMAGE_TAG"
  fi
}

# Settings set only where the app has none yet, so a value the person changed in the panel stays: the
# gateway, which the domain points at, and, for Coolify, a services network of the app's own (Coolify
# names the compose project but does not set COMPOSE_PROJECT_NAME, which compose.yml names it after).
panel_first_settings() {
  local current=$1
  if [ -n "$(get_env LEAFBOT_PANEL_DOMAIN)" ] && ! grep -q '^COMPOSE_PROFILES=' <<<"$current"; then
    printf 'COMPOSE_PROFILES=gateway\n'
  fi
  if [ "$RUNTIME" = coolify ] && ! grep -q '^LEAFBOT_SERVICES_NETWORK=' <<<"$current"; then
    printf 'LEAFBOT_SERVICES_NETWORK=%s_services\n' "$(project_name)"
  fi
}

# CURRENT (the app's variables) with the lines of the file NEW in place of the keys it sets.
merge_settings() {
  awk -F= 'NR == FNR { if ($1 != "") set[$1] = 1; next } NF && !($1 in set)' "$2" <(printf '%s\n' "$1")
  cat "$2"
}

# --- Configuring and deploying ---------------------------------------------------------------------------

dokploy_configure() {
  local app answer current command= body hosts
  app=$(get_env LEAFBOT_PANEL_APP)
  if panel_images; then
    # Dokploy's own line, which a custom command replaces whole, with the images' file added and no build.
    command="compose -p $(project_name) --env-file ./docker/.env -f ./docker/compose.yml -f ./docker/compose.images.yml up -d --remove-orphans"
  fi
  body=$(jq -n --arg id "$app" --arg repo "$(panel_repo)" --arg ref "$(panel_branch)" --arg command "$command" '{
    composeId: $id, sourceType: "git", customGitUrl: $repo, customGitBranch: $ref,
    composePath: "./docker/compose.yml", command: $command, autoDeploy: false}')
  panel_api POST /compose.update "$body" >/dev/null ||
    panel_die "Dokploy uygulaması ayarlanamadı" "Could not set up the Dokploy app"
  answer=$(panel_api GET "/compose.one?composeId=$app") ||
    panel_die "Dokploy uygulaması okunamadı" "Could not read the Dokploy app"
  current=$(jq -r '.env // ""' <<<"$answer")
  # Read back as written; a value still sealed would be lost if written over.
  case $current in enc:*)
    die "Dokploy uygulamanın ortam değişkenlerini şifreli verdi; üzerine yazılmadı." \
      "Dokploy gave the app's environment variables sealed; they were not written over." ;;
  esac
  {
    panel_settings
    panel_first_settings "$current"
  } >"$PANEL_TMP/settings"
  body=$(jq -n --arg id "$app" --arg env "$(merge_settings "$current" "$PANEL_TMP/settings")" \
    '{composeId: $id, env: $env, createEnvFile: true}')
  panel_api POST /compose.saveEnvironment "$body" >/dev/null ||
    panel_die "Dokploy uygulamasının ortam değişkenleri yazılamadı" "Could not write the Dokploy app's environment variables"
  [ -n "$PANEL_DOMAIN" ] && [ -n "$PANEL_ADD_DOMAIN" ] || return 0
  hosts=$(jq -r '.domains[]?.host' <<<"$answer")
  ! grep -qxF "$PANEL_DOMAIN" <<<"$hosts" || return 0
  body=$(jq -n --arg id "$app" --arg host "$PANEL_DOMAIN" '{host: $host, path: "/", port: 4319, https: true,
    certificateType: "letsencrypt", composeId: $id, serviceName: "gateway", domainType: "compose"}')
  panel_api POST /domain.create "$body" >/dev/null ||
    panel_die "Alan adı Dokploy uygulamasına eklenemedi" "Could not add the domain to the Dokploy app"
}

coolify_configure() {
  local app body
  app=$(get_env LEAFBOT_PANEL_APP)
  body=$(jq -n --arg ref "$REF" --arg domain "$PANEL_DOMAIN" --arg add "$PANEL_ADD_DOMAIN" '{git_branch: $ref}
    + (if $domain == "" or $add == "" then {} else {docker_compose_domains: [{name: "gateway", domain: ("https://" + $domain + ":4319")}]} end)')
  panel_api PATCH "/applications/$app" "$body" >/dev/null ||
    panel_die "Coolify uygulaması ayarlanamadı" "Could not set up the Coolify app"
  # Variables are set by key; the others stay as they are.
  {
    panel_settings
    panel_first_settings "$(panel_api GET "/applications/$app/envs" | jq -r '.[].key + "="' 2>/dev/null || true)"
  } >"$PANEL_TMP/settings"
  body=$(jq -Rn '{data: [inputs | select(length > 0) | capture("^(?<key>[^=]+)=(?<value>.*)$") + {is_literal: true}]}' \
    <"$PANEL_TMP/settings")
  panel_api PATCH "/applications/$app/envs/bulk" "$body" >/dev/null ||
    panel_die "Coolify uygulamasının ortam değişkenleri yazılamadı" "Could not write the Coolify app's environment variables"
}

# Deploys and waits for the panel to finish: an hour at most, as a deploy without ready-made images
# builds them on this machine.
panel_deploy() {
  local app title before answer deployment status i
  app=$(get_env LEAFBOT_PANEL_APP)
  title=$(panel_title "$RUNTIME")
  step "$title uygulamayı yayınlıyor" "$title is deploying the app"
  panel_images ||
    warn "$REF için hazır imaj yok; panel imajları bu sunucuda derliyor. Bu 10-20 dakika sürer ve 4 GB'tan az bellekte yarıda kalabilir." \
      "There is no ready-made image for $REF; the panel builds the images on this server. This takes 10-20 minutes and can fail with less than 4 GB of memory."
  case $RUNTIME in
    dokploy)
      before=$(panel_api GET "/deployment.allByCompose?composeId=$app" | jq -r '.[].deploymentId' || true)
      panel_api POST /compose.deploy "$(jq -n --arg id "$app" '{composeId: $id}')" >/dev/null ||
        panel_die "Dokploy yayını başlatamadı" "Dokploy could not start the deploy"
      ;;
    coolify)
      answer=$(panel_api POST "/deploy?uuid=$app&force=false") ||
        panel_die "Coolify yayını başlatamadı" "Coolify could not start the deploy"
      deployment=$(jq -r '.deployments[0].deployment_uuid // empty' <<<"$answer")
      [ -n "$deployment" ] || die "Coolify yayının kimliğini vermedi." "Coolify did not give the deploy's id."
      ;;
  esac
  for i in $(seq 1 720); do
    sleep 5
    status=
    case $RUNTIME in
      dokploy)
        # The deploy that was not there before this one started.
        answer=$(panel_api GET "/deployment.allByCompose?composeId=$app") || continue
        status=$(jq -r --arg before "$before" '($before | split("\n")) as $old
          | [.[] | select(.deploymentId as $id | $old | index($id) | not)] | sort_by(.createdAt) | last | .status // ""' <<<"$answer" || true)
        case $status in
          done) return 0 ;;
          error | cancelled) die "Dokploy yayını başarısız oldu. Kayıtlar panelde: uygulamanın Deployments sekmesi." \
            "The Dokploy deploy failed. Its logs are in the panel: the app's Deployments tab." ;;
        esac
        ;;
      coolify)
        answer=$(panel_api GET "/deployments/$deployment") || continue
        status=$(jq -r '.status // ""' <<<"$answer" || true)
        case $status in
          finished) return 0 ;;
          failed | cancelled-by-user | skipped) die "Coolify yayını bitmedi ($status). Kayıtlar panelde: uygulamanın Deployments sekmesi." \
            "The Coolify deploy did not finish ($status). Its logs are in the panel: the app's Deployments tab." ;;
        esac
        ;;
    esac
    [ $((i % 24)) -ne 0 ] || say "  ... $((i / 12)) dakikadır yayınlanıyor" "  ... deploying for $((i / 12)) minutes"
  done
  die "Yayın bir saatte bitmedi; panelde uygulamanın Deployments sekmesine bakın." \
    "The deploy did not finish within an hour; see the app's Deployments tab in the panel."
}

# The egress firewall holds the bots' containers away from private addresses (the panel's databases
# among them) by the bridge's name. A panel that rewrote the network's options would leave the server
# outside it, so the app is stopped rather than left running so.
panel_check_bridge() {
  local bridge net actual
  bridge=$(get_env LEAFBOT_BRIDGE)
  net=$(docker network ls -q --filter "label=com.docker.compose.project=$(project_name)" \
    --filter label=com.docker.compose.network=egress 2>/dev/null | head -n 1)
  actual=
  [ -z "$net" ] || actual=$(docker network inspect -f '{{index .Options "com.docker.network.bridge.name"}}' "$net" 2>/dev/null || true)
  if [ -z "$bridge" ] || [ "$actual" != "$bridge" ] || ! ip link show "$bridge" >/dev/null 2>&1; then
    # shellcheck disable=SC2046
    docker stop $(docker ps -q --filter "label=com.docker.compose.project=$(project_name)") >/dev/null 2>&1 || true
    die "Botların ağı beklenen köprüde ($bridge) değil (${actual:-yok}); güvenlik duvarı bağlanamazdı, bu yüzden uygulama durduruldu." \
      "The bots' network is not on the expected bridge ($bridge) but on ${actual:-none}; the firewall could not hold it, so the app was stopped."
  fi
}

panel_wait_https() {
  local domain=$1
  step "HTTPS bekleniyor ($domain)" "Waiting for HTTPS ($domain)"
  for _ in $(seq 1 30); do
    if curl -fsS --max-time 5 "https://$domain/api/health" >/dev/null 2>&1; then
      return 0
    fi
    sleep 4
  done
  warn "https://$domain henüz yanıt vermiyor. DNS kaydının bu sunucuyu gösterdiğine bakın; sertifikayı panel alır." \
    "https://$domain does not answer yet. Check that the DNS record points at this server; the panel fetches the certificate."
  [ -n "$(own_containers gateway)" ] ||
    warn "Ağ geçidi (gateway) kapsayıcısı çalışmıyor; panelde uygulamanın ortam değişkenlerinde COMPOSE_PROFILES=gateway olmalı." \
      "The gateway container does not run; the app's environment variables in the panel need COMPOSE_PROFILES=gateway."
}

# --- The server's command line in a panel's app ---------------------------------------------------------

# Runs `node dist/index.mjs ARGS` in a container of its own made like the server's: its image, settings,
# data and networks. Only while the server is stopped: the embedded database opens in one process only.
panel_cli() {
  local id image value net run=(docker run --rm -i)
  id=$(own_containers leafbot -a | head -n 1)
  [ -n "$id" ] || die "Sunucunun kapsayıcısı yok; önce panelde yayınlayın." "The server has no container; deploy it in the panel first."
  (
    umask 077
    docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$id" | grep -v '^$' >"$PANEL_TMP/server.env"
  )
  run+=(--env-file "$PANEL_TMP/server.env" -e LANG="$UI" -e LEAFBOT_SERVER_NAME="$(get_env LEAFBOT_DOMAIN)" --volumes-from "$id")
  value=$(docker inspect -f '{{.Config.User}}' "$id")
  [ -z "$value" ] || run+=(-u "$value")
  value=$(docker inspect -f '{{.Config.WorkingDir}}' "$id")
  [ -z "$value" ] || run+=(-w "$value")
  for net in $(docker inspect -f '{{range $name, $_ := .NetworkSettings.Networks}}{{$name}} {{end}}' "$id"); do
    run+=(--network "$net")
  done
  [ ! -t 0 ] || run+=(-t)
  image=$(docker inspect -f '{{.Image}}' "$id")
  "${run[@]}" "$image" node dist/index.mjs "$@"
}

panel_restart_firewall() {
  ! systemctl is-enabled --quiet "$(firewall_unit)" 2>/dev/null || systemctl restart "$(firewall_unit)" || true
}

panel_link_account() {
  local id
  id=$(own_containers leafbot | head -n 1)
  [ -z "$id" ] || docker stop "$id" >/dev/null
  # Piped in, not passed as an argument, so `ps` does not show it.
  if printf '%s\n' "$INSTALL_CODE" | panel_cli login --code; then
    LINKED=1
  else
    warn "Sunucu hesabınıza bağlanamadı. Kurulum tamam; bağlamak için: sudo leafbot login" \
      "The server could not be linked to your account. The install is complete; to link it: sudo leafbot login"
  fi
  [ -z "$id" ] || docker start "$id" >/dev/null
  panel_restart_firewall
  wait_healthy_status >/dev/null || true
}

# The `leafbot` commands for an installation in a panel: the panel owns the containers, so these only
# look at them, restart them and run the server's command line; `up`, `rm` and the like stay the
# panel's.
manage_panel() {
  local id title
  title=$(panel_title "$(get_env LEAFBOT_RUNTIME)")
  panel_init
  case $COMMAND in
    status)
      docker ps -a --filter "label=com.docker.compose.project=$(project_name)" --format 'table {{.Names}}\t{{.Status}}'
      if curl -fsS --max-time 5 "http://127.0.0.1:$(get_env LEAFBOT_PORT)/api/health" >/dev/null 2>&1; then
        if [ -n "$(get_env LEAFBOT_PANEL_DOMAIN)" ]; then
          say "Sunucu yanıt veriyor: https://$(get_env LEAFBOT_PANEL_DOMAIN) ($title)" \
            "The server answers: https://$(get_env LEAFBOT_PANEL_DOMAIN) ($title)"
        else
          say "Sunucu yanıt veriyor ($title; web sayfası yok, hesabınızdan ulaşılır)." \
            "The server answers ($title; no web page, reached through your account)."
        fi
      else
        warn "Sunucu yanıt vermiyor; kayıtlara bakın: leafbot logs" "The server does not answer; see the logs: leafbot logs"
      fi
      ;;
    logs)
      id=$(own_containers "${REST[0]:-leafbot}" -a | head -n 1)
      [ -n "$id" ] || die "${REST[0]:-leafbot} kapsayıcısı yok." "There is no ${REST[0]:-leafbot} container."
      # shellcheck disable=SC2046
      docker logs $(follow_flag) --tail 200 "$id"
      ;;
    restart)
      # shellcheck disable=SC2046
      docker restart $(docker ps -q --filter "label=com.docker.compose.project=$(project_name)") >/dev/null
      panel_restart_firewall
      ;;
    access-key) get_env LEAFBOT_ACCESS_KEY ;;
    login)
      id=$(own_containers leafbot | head -n 1)
      if [ -n "$id" ]; then
        docker stop "$id" >/dev/null
        trap "docker start $id >/dev/null; panel_restart_firewall; [ -z \"\$PANEL_TMP\" ] || rm -rf \"\$PANEL_TMP\"" EXIT
        say "Sunucu giriş bitene kadar durduruldu." "The server is stopped until the sign-in is done."
        panel_cli login || true
      else
        panel_cli login
        say "Sunucu çalışmıyor; panelden başlatın ya da: sudo leafbot restart" \
          "The server is not running; start it from the panel, or: sudo leafbot restart"
      fi
      ;;
    phone)
      id=$(own_containers leafbot | head -n 1)
      [ -n "$id" ] || die "Sunucu çalışmıyor." "The server is not running."
      if [ -t 0 ]; then
        docker exec -it -e LANG="$UI" "$id" node dist/index.mjs phone
      else
        docker exec -i -e LANG="$UI" "$id" node dist/index.mjs phone
      fi
      ;;
    ask)
      id=$(own_containers leafbot | head -n 1)
      [ -n "$id" ] || die "Sunucu çalışmıyor." "The server is not running."
      docker exec -i -e LANG="$UI" "$id" node dist/index.mjs ask ${REST[@]+"${REST[@]}"}
      ;;
    compose)
      die "Kapsayıcıları $title çalıştırıyor; compose yerine paneli kullanın." \
        "$title runs the containers; use the panel instead of compose."
      ;;
  esac
}

# --- Install and update ----------------------------------------------------------------------------------

# What a panel install and panel-projects need first: jq and openssl, the private folder of this run and
# the env file, where the panel's address and key are kept.
panel_start() {
  panel_packages
  panel_init
  [ ! -f "$(ENV_FILE)" ] || return 0
  (
    umask 077
    printf '# Written by docker/install.sh, which keeps the values below on updates. See docker/.env.example.\n' >"$(ENV_FILE)"
  )
}

# For the desktop app's setup bot: the panel's projects as JSON on the descriptor main opened, so it can
# offer them before the install (--project). The API key it makes stays in the env file for that
# install, which then makes no other.
panel_projects() {
  local list
  RUNTIME=$RUNTIME_FLAG
  panel_found "$RUNTIME" ||
    die "Bu sunucuda $(panel_title "$RUNTIME") çalışmıyor." "$(panel_title "$RUNTIME") does not run on this server."
  panel_start
  panel_connect
  list=$("${RUNTIME}_projects")
  jq -cRn '{projects: [inputs | split("\t") | select(.[0] != "") | {name: .[0]}]}' <<<"$list" >&"${LEAFBOT_JSON_FD:-1}"
}

install_panel() {
  local title
  title=$(panel_title "$RUNTIME")
  ensure_docker
  panel_start
  step "$title bağlantısı" "Connecting to $title"
  panel_connect
  EDGE=none
  COMPUTER=1
  # A new app asks for the project, its name and then the domain; a saved one only for the domain.
  panel_app "$(get_env LEAFBOT_PANEL_APP)"
  panel_choose_domain
  choose_domain
  write_env
  set_env LEAFBOT_PANEL_DOMAIN "$PANEL_DOMAIN"
  size_containers
  claim_port_and_bridge
  setup_apparmor
  step "$title uygulaması ayarlanıyor ($REF)" "Setting up the $title app ($REF)"
  "${RUNTIME}_configure"
  panel_deploy
  wait_healthy
  panel_check_bridge
  record_install
  setup_host
  link_account
  [ -z "$PANEL_DOMAIN" ] || panel_wait_https "$PANEL_DOMAIN"
  panel_summary
}

panel_summary() {
  local title
  title=$(panel_title "$RUNTIME")
  printf '\n'
  say "Leaf Bot hazır: $title uygulaması $(project_name)." "Leaf Bot is ready: the $title app $(project_name)."
  if [ -n "$PANEL_DOMAIN" ]; then
    say "  Adres:          https://$PANEL_DOMAIN" "  Address:     https://$PANEL_DOMAIN"
  else
    say "  Web sayfası:    yok; sunucuya Leaf Bot hesabınızdan ulaşırsınız" \
      "  Web page:    none; you reach the server through your Leaf Bot account"
  fi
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
  say "Güncelleme: sudo leafbot update yeni sürümü $title üzerinden yayınlar. Uygulamanın LEAFBOT_ ile başlayan anahtar, bağlantı noktası, köprü ve boyut ayarlarını bu betik $DIR/docker/.env dosyasından yazar; panelde eklediğiniz diğer değişkenler kalır." \
    "Updates: sudo leafbot update deploys the new release through $title. The app's keys, port, bridge and sizes are written by this script from $DIR/docker/.env; other variables you add in the panel stay."
  say "Yedek: uygulamadaki şifreli tam yedek ya da $title'ın birim yedekleri; geri alma ve taşıma da panelden yapılır." \
    "Backups: the password-sealed full backup in the app, or $title's volume backups; rolling back and moving are done in the panel too."
}
