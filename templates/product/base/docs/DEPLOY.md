# Staging and production

- A merge into `develop` runs the checks, builds images of the apps that changed, and updates **staging**.
- A merge of `develop` into `main` puts the same images into **production**.

Until the steps below are done, a merge into `develop` deploys nothing, and one into `main` fails with the reason.

## One server or two

Both environments can run on one server. Each has its own database, secrets, domain and backups, behind one proxy. That is cheap, and enough to start.

Take two servers when a mistake on staging must never slow or stop production, or when more people may deploy to staging than to production. On one server, the key of staging can reach production too, because it can use Docker.

## Only you can do this

1. Get a server with a new Ubuntu or Debian, and let it take your SSH key when you order it. 2 GB of memory is enough to start. Look at where it is, when a law says where your data may be.
2. Point the domains to the server, such as `staging.example.com` and `example.com`.
3. On your computer, in this project, make a key only for the deployment, without a passphrase. Then copy the folder `deploy` with it to the server, and prepare the server:

   ```sh
   ssh-keygen -t ed25519 -N "" -f ~/__NAME___deploy_key
   scp -r deploy root@SERVER:
   scp ~/__NAME___deploy_key.pub root@SERVER:deploy_key.pub
   ssh -t root@SERVER bash deploy/server.sh key=deploy_key.pub staging=staging.example.com production=example.com
   ```

   If you log in with another user, write `sudo bash`. For two servers, do it on each with only its own domain.
4. On GitHub, in Settings > Environments, add `staging` and `production`. The script ends with what each one needs: the variables `APP_URL`, `DEPLOY_TARGET` and `DEPLOY_KNOWN_HOSTS`, and the secret `DEPLOY_KEY`, which is the text of `~/__NAME___deploy_key`. Delete that file after that.
5. In the same place, let only the branch `develop` use `staging`, and only `main` use `production`. If your plan has "Required reviewers", add them to `production`.

## What `server.sh` does

- It installs Docker, and security updates come every day. When one needs a restart, that is at 04:00. Docker itself you update with `apt upgrade`.
- The firewall lets in only SSH and the ports 80 and 443. No service of this project opens a port, because Docker would open it also when the firewall closes it.
- Logins need a key. If you have none on the server, it says so and leaves SSH as it is, so that you are not locked out.
- It makes the user `deploy` for the deployment. Treat its key like the key of the whole server.
- It makes the secrets of each environment, in `/home/deploy/__NAME__/ENVIRONMENT/.env`.

Run it again when `deploy/env.example` has a new value or a domain changes. It keeps all secrets and data. Other values, such as those of S3, you write into `.env` yourself.

## Release to production

Merge `develop` into `main` with "Create a merge commit". On the page of Forge, the tab "Merge" does it with the right button.

**Go back:** Actions > "Production" > Run workflow, with the number of an older run of "Release". The database stays as it is, so a migration must always work with the version before it.

## What happens in a deployment

It makes a backup, runs the migrations, starts the new images and waits until they are healthy. If they are not, the last version starts again and the workflow fails.

## Backups

There is one before each release and one every day, in `/home/deploy/__NAME__/ENVIRONMENT/backups`. The newest 14 stay. They are on the same server, so **copy them to another place too**, or a lost server takes them with it.

To put one back, which replaces all data that is there now, as the user `deploy`:

```sh
cd ~/__NAME__/production
docker compose --project-name __NAME__-production stop api
docker exec -i __NAME__-production-postgres-1 pg_restore --username app --dbname app --clean --if-exists --single-transaction <backups/FILE.dump
docker compose --project-name __NAME__-production start api
```

Try this once on staging before you need it.
