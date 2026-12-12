# Installation

The [release package](https://github.com/mlimarenko/grafana-problem-desk/releases/latest) targets Linux amd64 and requires Grafana 13.3 or later. Download the plugin ZIP, not the GitHub source archive.

The plugin is **unsigned**. For self-hosted development only, allow this specific plugin in the Grafana configuration:

```ini
[plugins]
allow_loading_unsigned_plugins = mlimarenko-problemdesk-app
```

In an empty directory on the Grafana server, download the ZIP and its checksum. The last command extracts the plugin only if verification succeeds.

```sh
VERSION=0.3.7
ASSET="mlimarenko-problemdesk-app-${VERSION}.zip"
BASE="https://github.com/mlimarenko/grafana-problem-desk/releases/download/v${VERSION}"
curl -fLO "${BASE}/${ASSET}" &&
curl -fLO "${BASE}/${ASSET}.sha256" &&
sha256sum -c "${ASSET}.sha256" &&
sudo unzip "${ASSET}" -d /var/lib/grafana/plugins
```

Use your Grafana installation's configured plugin directory if it differs. The package must remain readable by the Grafana service user, and `gpx_problemdesk_linux_amd64` must be executable. Mount the plugin directory into the container when using Docker. The backend's persistent data directory is separate from the plugin files; do not put it in a temporary container layer.

Restart Grafana, enable **Problem Desk** in plugin administration and [configure the alert source and storage](CONFIGURATION.md). Check [who can see the alerts](SECURITY.md) before connecting a service account.
