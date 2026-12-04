# openrustbot

## Running the server in Docker

```sh
docker compose -f docker/compose.yaml up -d
docker compose -f docker/compose.yaml exec openrustbot cat /data/access-key
```

The data folder is the `openrustbot-data` volume. Set `OPENRUSTBOT_ALLOW_HOSTS` to the names clients use to reach the
host (for example its address on the local network). The agent CLIs are not in the image.

## Backups

The server binary writes the whole data folder (the access key and CLI logins included) to one archive sealed with a
password of at least 12 characters. It can run while the server runs.

```sh
OPENRUSTBOT_BACKUP_PASSWORD=… openrustbot-server backup --data-dir data --out ~/backups/openrustbot.orb
OPENRUSTBOT_BACKUP_PASSWORD=… openrustbot-server verify ~/backups/openrustbot.orb
OPENRUSTBOT_BACKUP_PASSWORD=… openrustbot-server restore ~/backups/openrustbot.orb --data-dir new-data
```

The archive must be written outside the data folder; keep it somewhere else too. `restore` needs a missing or
empty data folder and refuses a backup from a newer server. In Docker, write the backup to `/tmp` in the container,
copy it out with `docker cp`, and restore it into a new volume with a one-off container.

## Trademarks

Rust and the Rust logo are trademarks of the Rust Foundation. This project is not affiliated with or endorsed by the
Rust Foundation.
