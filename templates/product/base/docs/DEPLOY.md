# Staging and production

Every merge to `main` runs the checks, builds images of the apps that changed, and updates staging. Production changes only when you start it, and gets the same images. Until the steps below are done, the deployment is skipped.

## Only you can do this, once for each environment

1. Get a server with Linux, and install [Docker Engine](https://docs.docker.com/engine/install/). Use one server for staging and one for production. Open the ports 80 and 443, and 22 for SSH.
2. Point the domain to the server.
3. On the server, add a user for the deployment. It can use Docker, so treat its key like the key of the whole server:

   ```sh
   sudo useradd --create-home --shell /bin/bash --groups docker deploy
   ```

4. On your computer, make a key only for this, without a passphrase, and put `deploy_key.pub` in `/home/deploy/.ssh/authorized_keys` of the server:

   ```sh
   ssh-keygen -t ed25519 -N "" -f deploy_key
   ```

5. As the user `deploy`, make the folder `~/__NAME__` and in it the file `.env` with the values of [`deploy/env.example`](../deploy/env.example). Then run `chmod 600 ~/__NAME__/.env`.
6. On GitHub, in Settings > Environments, add `staging` and `production`. Each one needs:
   - the variable `DEPLOY_TARGET`, such as `deploy@203.0.113.7`
   - the variable `DEPLOY_KNOWN_HOSTS`, the output of `ssh-keyscan HOST`. Compare it with the key that the server itself shows (`ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub`)
   - the secret `DEPLOY_KEY`, the text of the file `deploy_key`. Delete the file after that

   Let only the branch `main` use them. If your plan has "Required reviewers", add them to `production`.

## Release to production

Actions > "Release to production" > Run workflow. Without a number it takes the newest release that works on staging.

**Go back:** start it with the number of an older run of "Release". The database stays as it is, so a migration must always work with the version before it.

## What happens on the server

It makes a backup, runs the migrations, starts the new images and waits until they are healthy. If they are not, the last version starts again and the workflow fails.

## Backups

There is one before each release and one every day, in `~/__NAME__/backups`. The newest 14 stay. They are on the same server, so copy them to another place too.

To put one back, which replaces all data that is there now:

```sh
cd ~/__NAME__
docker compose --project-name __NAME__ stop api
docker exec -i __NAME__-postgres-1 pg_restore --username app --dbname app --clean --if-exists --single-transaction <backups/FILE.dump
docker compose --project-name __NAME__ start api
```
