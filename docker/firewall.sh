#!/bin/sh
# Blocks traffic from the Leaf Bot container network to private and link-local addresses
# (home/office network, cloud metadata), IPv4 and IPv6, and to the host itself. Run on the Linux host
# as root after `docker compose up` created the leafbot0 bridge; rerun after reboots. Running it again
# replaces the rules instead of adding them twice.
#   --wait  waits up to three minutes for the bridge first; the leafbot-firewall service that
#           docker/install.sh sets up uses it at boot, when Docker brings the containers up after itself.
#   HOST_PORTS (optional), such as "udp/3478 tcp/3478 udp/49152:65535": ports on the host the containers
#           may open connections to, for a service the host runs for everyone anyway. A server on the same
#           machine as the TURN server it is given needs it, or it cannot reach TURN and browsers cannot
#           reach the server. The host's own firewall still decides after these rules.
#
# Two chains, because the kernel sends a container's packet down one of two paths:
#   LEAFBOT-OUT-<bridge> (from DOCKER-USER, in FORWARD): packets routed on to another machine.
#   LEAFBOT-IN-<bridge> (from INPUT): packets for one of the host's own addresses (the bridge's gateway, the
#     host's LAN or public address). Without it a bot could reach services the host runs on 0.0.0.0, such
#     as a local model server, a database or an admin panel. The containers need nothing from the host:
#     names are resolved by Docker's resolver inside each container (127.0.0.11), which asks the
#     upstream servers itself, so only answers to connections the host opened are let through.
# Each bridge has chains of its own, so installations on one host (each with its own bridge) keep their own
# HOST_PORTS, and one installation's run never empties the chains another is using.
#
# Without Docker (docker/install.sh --native) there is no bridge: the server runs as its own user on the
# host, and OWNER names that user instead of BRIDGE. One chain, LEAFBOT-OWN-<user> from OUTPUT, then holds
# the same blocks for every packet that user's processes send. Its traffic to the host itself goes out on
# the loopback interface (also to the host's public address); of that, only the name servers in
# /etc/resolv.conf, the server's own port (SERVER_PORT), the kernel's ephemeral ports on the loopback
# address (where the server's own helpers listen, such as the shell sandbox's proxies) and HOST_PORTS
# pass. Another program's ephemeral port on the loopback address is therefore not closed to the bots.
# No globbing: HOST_PORTS is split into words unquoted.
set -euf
BRIDGE=${BRIDGE:-leafbot0}
HOST_PORTS=${HOST_PORTS:-}
OWNER=${OWNER:-}
SERVER_PORT=${SERVER_PORT:-4319}

# A bridge name is at most 15 characters, which keeps the chain names within iptables' 28.
printf '%s\n' "$BRIDGE" | grep -Eq '^[A-Za-z0-9_.-]{1,15}$' ||
  { echo "BRIDGE: '$BRIDGE' en çok 15 harf, rakam ya da _ . - olmalı" >&2; exit 1; }
OUT=LEAFBOT-OUT-$BRIDGE
IN=LEAFBOT-IN-$BRIDGE

# Checked before any rule changes, so a typo cannot leave the bridge half set up.
for entry in $HOST_PORTS; do
  printf '%s\n' "$entry" | grep -Eq '^(tcp|udp)/[0-9]{1,5}(:[0-9]{1,5})?$' ||
    { echo "HOST_PORTS: '$entry' tcp/PORT, udp/PORT ya da udp/İLK:SON olmalı" >&2; exit 1; }
done

# Private, shared (carrier-grade NAT, Tailscale), loopback, link-local (cloud metadata), "this network",
# multicast, the IETF protocol block (192.0.0.0/24), benchmarking (198.18.0.0/15) and the reserved block
# with the broadcast address (240.0.0.0/4).
PRIVATE4='10.0.0.0/8 172.16.0.0/12 192.168.0.0/16 127.0.0.0/8 100.64.0.0/10 169.254.0.0/16 0.0.0.0/8
  224.0.0.0/4 192.0.0.0/24 198.18.0.0/15 240.0.0.0/4'
# Unique local, link-local, loopback, multicast and IPv4-mapped addresses, the local-use NAT64 prefix,
# and the well-known NAT64 prefix (64:ff9b::/96) where it carries one of the private IPv4 ranges above:
# on an IPv6-only host the NAT64 gateway would otherwise carry a packet on to the local IPv4 network.
PRIVATE6='fc00::/7 fe80::/10 ::1/128 ::/128 ff00::/8 ::ffff:0:0/96 64:ff9b:1::/48
  64:ff9b::a00:0/104 64:ff9b::ac10:0/108 64:ff9b::c0a8:0/112 64:ff9b::7f00:0/104 64:ff9b::6440:0/106
  64:ff9b::a9fe:0/112 64:ff9b::/104 64:ff9b::e000:0/100 64:ff9b::c000:0/120 64:ff9b::c612:0/111
  64:ff9b::f000:0/100'

if [ -n "$OWNER" ]; then
  uid=$(id -u "$OWNER" 2>/dev/null) || { echo "OWNER: '$OWNER' adlı kullanıcı yok" >&2; exit 1; }
  printf '%s\n' "$SERVER_PORT" | grep -Eq '^[0-9]{1,5}$' || { echo "SERVER_PORT: '$SERVER_PORT' bir port değil" >&2; exit 1; }
  printf '%s\n' "$OWNER" | grep -Eq '^[a-z_][a-z0-9_-]{0,15}$' || { echo "OWNER: '$OWNER' geçersiz" >&2; exit 1; }
  OWN=LEAFBOT-OWN-$OWNER
  ephemeral=$(tr -s ' \t' ':' </proc/sys/net/ipv4/ip_local_port_range)
  servers=$(sed -n 's/^[[:space:]]*nameserver[[:space:]]\{1,\}\([^[:space:]%]*\).*/\1/p' /etc/resolv.conf 2>/dev/null || true)
  for cmd in iptables ip6tables; do
    $cmd -N "$OWN" 2>/dev/null || $cmd -F "$OWN"
    $cmd -C OUTPUT -m owner --uid-owner "$uid" -j "$OWN" 2>/dev/null ||
      $cmd -I OUTPUT -m owner --uid-owner "$uid" -j "$OWN"
    $cmd -A "$OWN" -m conntrack --ctstate ESTABLISHED,RELATED -j RETURN
  done
  for server in $servers; do
    case $server in *:*) cmd=ip6tables ;; *) cmd=iptables ;; esac
    for proto in udp tcp; do $cmd -A "$OWN" -d "$server" -p $proto --dport 53 -j RETURN; done
  done
  for cmd in iptables ip6tables; do
    $cmd -A "$OWN" -o lo -p tcp --dport "$SERVER_PORT" -j RETURN
    for entry in $HOST_PORTS; do
      $cmd -A "$OWN" -o lo -p "${entry%%/*}" --dport "${entry#*/}" -j RETURN
    done
  done
  iptables -A "$OWN" -o lo -d 127.0.0.0/8 -p tcp --dport "$ephemeral" -j RETURN
  ip6tables -A "$OWN" -o lo -d ::1/128 -p tcp --dport "$ephemeral" -j RETURN
  for cmd in iptables ip6tables; do $cmd -A "$OWN" -o lo -j REJECT; done
  for net in $PRIVATE4; do iptables -A "$OWN" -d "$net" -j REJECT; done
  for net in $PRIVATE6; do ip6tables -A "$OWN" -d "$net" -j REJECT; done
  echo "Leaf Bot çıkış kuralları kuruldu ($OWNER)."
  exit 0
fi

if [ "${1:-}" = --wait ]; then
  i=0
  while ! ip link show "$BRIDGE" >/dev/null 2>&1 && [ "$i" -lt 90 ]; do
    i=$((i + 1))
    sleep 2
  done
fi
ip link show "$BRIDGE" >/dev/null 2>&1 || { echo "Köprü $BRIDGE yok; önce docker compose up" >&2; exit 1; }

# Creates the chain, or empties it when it is there from an earlier run, and hooks it into the parent
# chain once.
chain() {
  $1 -N "$2" 2>/dev/null || $1 -F "$2"
  $1 -C "$3" -i "$BRIDGE" -j "$2" 2>/dev/null || $1 -I "$3" -i "$BRIDGE" -j "$2"
  # Answers to connections opened from the other side (the host or the internet) pass.
  $1 -A "$2" -m conntrack --ctstate ESTABLISHED,RELATED -j RETURN
}

for cmd in iptables ip6tables; do
  chain "$cmd" "$OUT" DOCKER-USER
  chain "$cmd" "$IN" INPUT
done

for net in $PRIVATE4; do
  iptables -A "$OUT" -d "$net" -j REJECT
done
for net in $PRIVATE6; do
  ip6tables -A "$OUT" -d "$net" -j REJECT
done

# IPv6 needs neighbour discovery with the gateway to reach anything at all, and multicast listener
# reports (131, 143) keep the bridge delivering it; none of these leave the link.
for type in neighbour-solicitation neighbour-advertisement router-solicitation 131 143; do
  ip6tables -A "$IN" -p ipv6-icmp --icmpv6-type "$type" -j RETURN
done
for entry in $HOST_PORTS; do
  for cmd in iptables ip6tables; do
    $cmd -A "$IN" -p "${entry%%/*}" --dport "${entry#*/}" -j RETURN
  done
done
iptables -A "$IN" -j REJECT
ip6tables -A "$IN" -j REJECT

# Chains every bridge shared: YUMAKBOT-EGRESS and YUMAKBOT-INPUT before 0.7.0, then LEAFBOT-EGRESS and
# LEAFBOT-INPUT. Each run emptied and refilled them with its own HOST_PORTS, so the last installation to
# run decided the host ports of all of them. They hold the same blocks as this bridge's chains, so they
# protect nothing more, but a packet for the host passes them after this bridge's chain and their REJECT
# undoes HOST_PORTS. This bridge's links to them go only now that its own chains are in place, so it is
# never left without rules; a chain another bridge still uses stays until that bridge's own run.
for cmd in iptables ip6tables; do
  for old in YUMAKBOT-EGRESS:DOCKER-USER YUMAKBOT-INPUT:INPUT LEAFBOT-EGRESS:DOCKER-USER LEAFBOT-INPUT:INPUT; do
    name=${old%%:*}
    while $cmd -D "${old#*:}" -i "$BRIDGE" -j "$name" 2>/dev/null; do :; done
    $cmd -S "$name" >/dev/null 2>&1 || continue
    # Another bridge's run may delete it at the same moment; this bridge's own rules are in place either way.
    $cmd -S | grep -q -- "-j $name\$" || { $cmd -F "$name" && $cmd -X "$name"; } 2>/dev/null || true
  done
done

echo "Leaf Bot çıkış kuralları kuruldu ($BRIDGE)."
