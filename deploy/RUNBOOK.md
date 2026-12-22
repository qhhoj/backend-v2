# Production runbook

One Ubuntu 24.04 host runs the site. It is shared with other services: never stop, restart or reconfigure anything on it
that is not QHHOJ's.

| Part | Where |
| --- | --- |
| api, worker, bridge | image `ghcr.io/qhhoj/backend-v2`, rootful podman quadlets in `/etc/containers/systemd/`, host network, uid/gid 987 |
| Frontend | `/var/www/qhhoj/releases/<version>`, live through the `current` link |
| Data | `/srv/qhhoj`; only `media` is public |
| Settings and secrets | `/etc/qhhoj/env` (mode 600, unquoted `KEY=value`) |
| MongoDB 8, Redis, nginx | native services; Redis is QHHOJ's own `redis-qhhoj.service` on 127.0.0.1:6380 |
| Judge hosts | judge-v2 `DEPLOY.md` |

## First look when something is wrong

```sh
qhhoj-deploy status                          # live versions and history
systemctl status 'qhhoj-*' redis-qhhoj.service
journalctl -u qhhoj-api -u qhhoj-worker -u qhhoj-bridge -n 100 --no-pager
curl -fsS https://qhhoj.com/api/internal/site
```

A bad release: `qhhoj-deploy rollback backend` or `rollback frontend` takes seconds. Only one earlier version is kept, so a
second rollback in a row refuses. Then fix forward through a normal release.

## Release flow

1. A pull request with a changeset is squash-merged to `main`. This deploys nothing.
2. `release.yml` opens or updates the "chore: version packages" pull request. Merging that one tags `vX.Y.Z` and calls
   `deploy.yml`.
3. `deploy.yml` waits for CI, builds and pushes the image, then runs `sudo qhhoj-deploy backend vX.Y.Z` over SSH.
4. `qhhoj-deploy` builds the indexes, runs the pending migrations, restarts the units and checks their health for 30 s. A
   failure before the restart leaves the old version live; a failed health check rolls back.

- **Exit 75 means deferred:** a contest that ends within 24 h is running, or another deploy holds the lock. The workflow
  retries. `--force` deploys during a contest; nothing deploys without CI.
- **By hand:** Actions, `deploy`, Run workflow (a release tag or a commit on `main`). On the host, `qhhoj-deploy backend <tag>`
  needs `podman login ghcr.io --authfile /etc/qhhoj/ghcr-auth.json` with a classic token that has only `read:packages`.
- **"Approve workflows to run"** on the version pull request means that the `qhhoj-release` GitHub App lost its permission to
  write pull requests, so `GITHUB_TOKEN` opened it. Click the button, or give the App the permission back.

**A release swaps only the image.** Quadlets, nginx files, `/etc/qhhoj/env` and the helper scripts change only by hand.

## Common changes

- **Quadlets and helper scripts:** copy `deploy/` to the host, run `bash install-host.sh` (it is safe to repeat and never
  starts a service), then `systemctl daemon-reload` and restart the unit. Memory caps are `MemoryHigh=` and `MemoryMax=`.
- **Environment:** set the value in `/etc/qhhoj/env` and restart the units that read it. A bad value stops the app at boot.
- **nginx:** copy the site file by hand, then `nginx -t && systemctl reload nginx`. After a change to `qhhoj.conf`, run
  `bash deploy/nginx/make-staging.sh > deploy/nginx/qhhoj-staging.conf`.
- **Migrations or indexes by hand**, for example after a restore:

  ```sh
  RUN='podman run --rm --network=host --user 987:987 --read-only --cap-drop=all --security-opt=no-new-privileges --memory=5g --env-file /etc/qhhoj/env -e LOG_LEVEL=debug -e APP=worker -e NODE_ENV=production -v /srv/qhhoj:/srv/qhhoj ghcr.io/qhhoj/backend-v2:<tag>'
  $RUN indexes
  $RUN migrate
  ```

  The worker does not start while a migration is pending. A dump older than 2026-11-15 first needs `migrate` from an image
  released before 2026-11-19.
- **Session secret:** a new `SESSION_SECRET` ends every session. A new `ENCRYPTION_KEY` makes stored keys and 2FA secrets
  unreadable.

## Smoke checks

- `curl -fsS https://qhhoj.com/api/internal/site` returns JSON, and any page address returns 200 with the HTML shell.
- `curl -sI https://qhhoj.com/s/nonexistent` returns 404.
- Submit a solution: the verdict appears without a reload. A statement PDF opens. An uploaded image shows.
- `ss -ltn | grep 9990` shows the bridge, and the port is closed to every address that is not a judge.

## Cloudflare origin gate

The site's server blocks close a connection (nginx status 444) that comes from neither Cloudflare nor loopback.

- **Symptom of an old address list:** some visitors get an empty reply. Fetch `https://www.cloudflare.com/ips-v4` and
  `/ips-v6`, then update both `/etc/nginx/conf.d/qhhoj-cloudflare-origin.conf` (and its source,
  `nginx/cloudflare-origin.conf`) and `/etc/nginx/conf.d/00-cloudflare-real-ip.conf`.
- **Turn it off:** remove the `if ($qhhoj_refuse_origin)` blocks from the site file, then `nginx -t && systemctl reload nginx`.
- **Test from the host:** `curl -sk --resolve qhhoj.com:443:127.0.0.1 https://qhhoj.com/`.

## Security headers

The page's Content-Security-Policy is `Report-Only`; `journalctl -u qhhoj-api | grep csp-violation` shows the reports. Its
`script-src` hash belongs to the inline script in the frontend's `index.html`. A changed script needs its new hash here and
on the host first; keep the old hash until the frontend is deployed.

Do not enforce the policy yet: Cloudflare injects an inline script of its own into each page, and no fixed hash covers it.

## Judge connection

- Run exactly one bridge. It listens on `JUDGE_BRIDGE_PORT` 9990, on a private address, open to judge hosts only.
- Create a judge or rotate its key in the admin UI. The key is shown once, and a rotation disconnects the judge.
- An address with 20 failed key checks in a minute is refused for the rest of that minute.
- For a new judge, add its line to `/etc/exports`, run `exportfs -ra`, and allow TCP 2049 and 9990 from it on the tunnel.
- **Certificate:** the pair in `/etc/qhhoj/bridge-tls/` is valid for 825 days. The CA key stays offline.

  ```sh
  openssl req -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -subj "/CN=bridge.qhhoj.internal" -keyout bridge.key -out bridge.csr
  openssl x509 -req -in bridge.csr -CA judge-ca.pem -CAkey judge-ca.key -CAcreateserial -days 825 -out bridge.pem \
    -extfile <(printf "subjectAltName=DNS:bridge.qhhoj.internal,IP:<bridge address>\nextendedKeyUsage=serverAuth")
  install -m 0644 -o root -g root bridge.pem /etc/qhhoj/bridge-tls/cert.pem
  install -m 0640 -o root -g 987 bridge.key /etc/qhhoj/bridge-tls/key.pem
  systemctl restart qhhoj-bridge               # judges reconnect and resume
  ```

## Backups

`qhhoj-backup.timer` runs at 03:30 (Asia/Ho_Chi_Minh). Settings: `/etc/qhhoj/backup.env`.

| Copy | Holds | Kept |
| --- | --- | --- |
| Local, `LOCAL_REPO` | the database | 7 daily, 4 weekly, 6 monthly |
| Offsite, `OFFSITE_REPO` | the database and `problem-data`, `media`, `contest-data`, `user-data` | the same |
| The owner's laptop | the same as offsite | 14 daily, 8 weekly, 12 monthly |

Without `OFFSITE_REPO`, the laptop holds the only copy of the files.

**Keep offline, apart from the backups:** `ENCRYPTION_KEY`, `TOKEN_SECRET`, `RESTIC_PASSWORD` and the judge CA key. A dump is
useless without the first, and no snapshot opens without the third.

- **Did it run?** `systemctl --failed`, `journalctl -u qhhoj-backup -n 50` (the last line is `qhhoj-backup: done`).
- **Does it restore?** Once a month: `qhhoj-backup-restore-test` and `qhhoj-backup-restore-test offsite`.
- **Snapshots:** `( set -a; . /etc/qhhoj/backup.env; set +a; restic -r "$LOCAL_REPO" snapshots )`.
- **A partial snapshot that cannot be deleted** is listed in `/var/lib/qhhoj-backup/stranded-snapshots`. Old snapshots stay
  until it is gone; each run tries again.

### Set up the backups

1. `apt install restic`. `mongodump --version` must be 100.3 or newer.
2. In `mongosh` as admin, create the read-only user:
   `db.getSiblingDB('admin').createUser({ user: 'qhhoj-backup', pwd: passwordPrompt(), roles: [{ role: 'backup', db: 'admin' }] })`.
3. `install -m 600 backup/backup.env.example /etc/qhhoj/backup.env` and fill it. For an `sftp:` repository, connect once as
   root to accept its host key.
4. Load the file as in "Snapshots" and run `restic init -r "$LOCAL_REPO"`, then the same for `$OFFSITE_REPO`.
5. `systemctl start qhhoj-backup.service`, then `qhhoj-backup-restore-test`, then `systemctl enable --now qhhoj-backup.timer`.

### Restore the database

Restore into a scratch `mongod` first. The archive holds the whole server, its admin users included. Work in a shell that has
the settings, and leave it when you finish: `bash -c 'set -a; . /etc/qhhoj/backup.env; set +a; exec bash -i'`.

```sh
# 1. A scratch server on a unix socket, because it has no password
install -d -m 700 /backup/restore/db
mongod --dbpath /backup/restore/db --bind_ip /backup/restore/mongod.sock --unixSocketPrefix /backup/restore \
  --wiredTigerCacheSizeGB 0.5 --fork --logpath /backup/restore/mongod.log
S=mongodb://%2Fbackup%2Frestore%2Fmongod.sock/

# 2. The newest night (or a snapshot id). Leave out --oplogReplay for a snapshot without the oplog tag
restic -r "$LOCAL_REPO" dump --tag qhhoj-db latest /qhhoj-mongo.archive | mongorestore --uri "$S" --archive --drop --oplogReplay

# 3. Look at it: counts, the newest submission
mongosh "${S}qhhoj"

# 4. Replace the live database. A failed connection prints the URL with its password
systemctl stop qhhoj.target
mongodump --uri "$S" --db qhhoj --archive | mongorestore \
  --config <(printf "uri: '%s'\n" "$(sed -n 's/^MONGO_URL=//p' /etc/qhhoj/env)") --archive --drop --nsInclude 'qhhoj.*'
# run "migrate" by hand (Common changes), then:
systemctl start qhhoj.target

# 5. Clean up
mongod --dbpath /backup/restore/db --shutdown && rm -rf /backup/restore
```

### Restore files

In the same kind of shell. Run `install-host.sh` afterwards, because it sets the read rights again.

```sh
# One problem
restic -r "$OFFSITE_REPO" restore latest --tag qhhoj-files --target /backup/restore-files --include /srv/qhhoj/problem-data/<code>
rsync -a --chown=987:987 /backup/restore-files/srv/qhhoj/problem-data/<code>/ /srv/qhhoj/problem-data/<code>/
rm -rf /backup/restore-files

# A whole tree, in place: it overwrites the files that the snapshot has and leaves newer ones
restic -r "$OFFSITE_REPO" restore latest --tag qhhoj-files --target / --include /srv/qhhoj/problem-data
```

### Pull copy (owner laptop)

The laptop connects out at 04:30 and the host holds no credential for it. Its key can only run `qhhoj-pull-serve`: a database
dump, a read-only copy of the four folders, or a ping. To revoke it, delete its line in
`/var/lib/qhhoj-pull/.ssh/authorized_keys`.

**Check on the laptop:** `systemctl --user --failed` and `journalctl --user -u qhhoj-pull -n 30`.

**Set up the host**, as root, with the laptop's public key in `/root/qhhoj-pull.pub`:

```sh
apt install -y acl rsync
useradd --system --no-create-home --home-dir /var/lib/qhhoj-pull --shell /bin/sh --groups qhhoj qhhoj-pull
install -d -m 755 -o root -g root /var/lib/qhhoj-pull /var/lib/qhhoj-pull/.ssh
printf 'restrict,command="/usr/local/sbin/qhhoj-pull-serve" %s\n' "$(cat /root/qhhoj-pull.pub)" > /var/lib/qhhoj-pull/.ssh/authorized_keys
install -d -m 750 -o root -g qhhoj-pull /etc/qhhoj-pull
grep -E '^MONGO_BACKUP_(URL|PASSWORD)=' /etc/qhhoj/backup.env > /etc/qhhoj-pull/mongo.env
chown root:qhhoj-pull /etc/qhhoj-pull/mongo.env && chmod 640 /etc/qhhoj-pull/mongo.env
bash install-host.sh                           # gives the user read rights on the folders
```

A new password for `qhhoj-backup` goes into both `backup.env` and `/etc/qhhoj-pull/mongo.env`.

**Set up the laptop**, in a checkout of this repository:

```sh
ssh-keygen -t ed25519 -N '' -f ~/.ssh/qhhoj-pull                       # before the host part
install -d -m 700 ~/.config/qhhoj-backup ~/qhhoj-backups
install -m 600 deploy/backup/pull/pull.env.example ~/.config/qhhoj-backup/pull.env    # set SERVER
( umask 077; openssl rand -base64 32 > ~/.config/qhhoj-backup/restic-password )       # keep a copy offline
restic init -r ~/qhhoj-backups/restic --password-file ~/.config/qhhoj-backup/restic-password
install -D -m 755 deploy/backup/pull/qhhoj-pull ~/.local/bin/qhhoj-pull
install -m 644 deploy/backup/qhhoj-backup-lib.sh ~/.local/bin/qhhoj-backup-lib.sh
install -D -m 644 -t ~/.config/systemd/user deploy/backup/pull/qhhoj-pull.service deploy/backup/pull/qhhoj-pull.timer
ssh-keyscan -t ed25519 <host> >> ~/.ssh/known_hosts                    # compare the fingerprint with the host's
systemctl --user daemon-reload && systemctl --user start qhhoj-pull.service
systemctl --user enable --now qhhoj-pull.timer && sudo loginctl enable-linger "$USER"
```

**Restore from the laptop:** `export RESTIC_REPOSITORY=~/qhhoj-backups/restic RESTIC_PASSWORD_FILE=~/.config/qhhoj-backup/restic-password`.

- Database: `restic dump --tag qhhoj-db latest /qhhoj-mongo.archive > qhhoj-mongo.archive`, copy it to the host's
  `/backup/restore/` after step 1 of "Restore the database", and in step 2 read that file instead of `restic dump`.
- Files: the newest night is `~/qhhoj-backups/mirror/<folder>` as plain files. Copy with
  `rsync -a --chown=987:987 --chmod=D2700,F600`, then run `install-host.sh` on the host.

## Staging frontend

`https://staging.qhhoj.com` serves the frontend's `staging` branch **on the production api and data**, so every action there is
real. Each push to `staging` deploys it. Sign in with a password or a passkey, because OAuth always returns to `qhhoj.com`.

- **Roll back:** `qhhoj-deploy rollback frontend-staging`.
- **Set up:** a proxied DNS record, a certificate, `install-host.sh`, and `nginx/qhhoj-staging.conf` as
  `/etc/nginx/conf.d/zz-qhhoj-staging.conf` (the `zz-` keeps it from becoming nginx's default server). In `/etc/qhhoj/env` set
  `EXTRA_ORIGINS` and `STAGING_SITE_URL` to its address and restart `qhhoj-api`.
- **Deploy key:** a key of its own, forced to `qhhoj-deploy-serve --staging-only`, in the GitHub environment `staging`. Never use
  the production key there: a workflow on `staging` must not deploy the site.
- **Remove:** delete the nginx file, the key's `authorized_keys` line, `EXTRA_ORIGINS` and the DNS record.

## First install

1. **Packages:** podman 4.9 or newer, nginx 1.25.1 or newer, MongoDB 8, Redis 7 or newer, `mongosh`, `mongodb-database-tools`,
   `rsync`, `acl`, `restic`.
2. **MongoDB:** replica set `rs0`, bound to 127.0.0.1, with `authorization: enabled`, a `keyFile` and a 2 GB cache. Users: `admin`
   (root) and `qhhoj` (`readWrite` and `dbAdmin` on `qhhoj`, `clusterMonitor`).
3. **Redis:** a separate `redis-qhhoj.service` on 127.0.0.1:6380 with an ACL user `qhhoj`, database 0.
4. **Host files:** copy `deploy/` over and run `bash install-host.sh`. It creates the users `qhhoj` (987) and `deploy`, the
   folders, the helper scripts, the quadlets and most nginx files.
5. **Environment:** `/etc/qhhoj/env` from `env.production.example`. Create each secret with `openssl rand -hex 32`.
6. **Deploy key:** put its public half, forced to the dispatcher, into `/home/deploy/.ssh/authorized_keys` (owner `deploy`, mode 600):
   `printf 'restrict,command="/usr/local/sbin/qhhoj-deploy-serve" %s\n' "$(cat deploy_key.pub)"`. In both GitHub repositories, the
   environment `production` needs `DEPLOY_HOST`, `DEPLOY_SSH_KEY` and `DEPLOY_KNOWN_HOSTS`.
7. **nginx:** `qhhoj.conf` with its `CHANGE` lines, the certificate, and `/etc/nginx/conf.d/00-cloudflare-real-ip.conf`
   (`set_real_ip_from` for each Cloudflare range and `real_ip_header CF-Connecting-IP`).
8. **Judge certificate:** create the CA once, offline, then the pair as in "Judge connection":
   `openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -days 3650 -subj "/CN=QHHOJ judge CA" -keyout judge-ca.key -out judge-ca.pem`.
9. **First deploy:** run both `deploy` workflows by hand, then the smoke checks and "Set up the backups".
