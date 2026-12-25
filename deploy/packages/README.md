# packages

Put your own packages here and open `http://<host>:8080/packages/<name>` in the viewer:

- a folder package: `packages/<name>/` with `index.bin`, `manifest.json`, `tracks/`
- a single-file bundle: `packages/<name>.xvp`

The folder is mounted read-only into the container by `docker-compose.yml`. Do not commit
recordings: this directory is ignored by git (only this README is tracked).
