<p align="center">
  <img src="docs/assets/logo.svg" width="96" alt="Problem Desk logo">
</p>

<h1 align="center">Problem Desk for Grafana</h1>
<p align="center">See which alerts are firing, who’s handling them and what they’ve tried.</p>

<p align="center">
  <a href="https://github.com/mlimarenko/grafana-problem-desk/stargazers"><img src="https://img.shields.io/github/stars/mlimarenko/grafana-problem-desk?style=flat-square&amp;logo=github&amp;color=e3a008" alt="GitHub stars"></a>
  <a href="https://github.com/mlimarenko/grafana-problem-desk/releases/latest"><img src="https://img.shields.io/github/v/release/mlimarenko/grafana-problem-desk?style=flat-square&amp;logo=github&amp;color=16855b" alt="Latest release"></a>
  <a href="https://github.com/mlimarenko/grafana-problem-desk/releases"><img src="https://img.shields.io/github/downloads/mlimarenko/grafana-problem-desk/total?style=flat-square&amp;logo=github&amp;color=2496ed" alt="Release downloads"></a>
  <a href="docs/en/INSTALL.md"><img src="https://img.shields.io/badge/Grafana-13.3-f46800?style=flat-square&amp;logo=grafana" alt="Grafana 13.3"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg?style=flat-square" alt="License: MIT"></a>
</p>

<p align="center">
  <a href="docs/en/INSTALL.md">Install</a> ·
  <a href="docs/en/USAGE.md">User guide</a> ·
  <a href="CHANGELOG.md">Changelog</a> ·
  <a href="docs/ru/README.md">Русский</a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/problem-desk-light.png">
    <img src="docs/assets/problem-desk.png" width="1180" alt="Active Grafana alerts with severity, host, duration, owner and acknowledgement">
  </picture>
  <br>
  <sub>Sample alerts in Grafana 13.3 · <a href="docs/assets/alert-details.png">Alert details</a> · <a href="docs/assets/mobile.png">Mobile view</a></sub>
</p>

Problem Desk is a Grafana app plugin for on-call teams. Each occurrence of an alert has its own **episode**, with an owner, an acknowledgement and a discussion. If the alert fires again tomorrow, the previous conversation stays in **History**.

## Investigate an alert

1. **Find the affected host.** Search by name or IP address, pick a group or filter by label. Suggestions cover every matching page.
2. **Open the problem.** Check its duration, labels and annotations. Follow the link to the Grafana rule or select a label to find related alerts.
3. **Take ownership.** Assign the episode to yourself, acknowledge it and leave a comment. Share a link to this exact occurrence with the next shift.
4. **Silence notifications if needed.** Choose a duration and give a reason. Grafana checks your own permissions and keeps evaluating the rule. Acknowledgement alone never mutes notifications.

**Problems** shows all active episodes. **Recent** includes recent recoveries. **History** shows episodes that overlapped a time window. Problem Desk records what it observes from Grafana Alerting; it does not import past alerts.

The interface supports English and Russian. Administrators can [configure severity levels and workflows](docs/en/CONFIGURATION.md#organization-policy) for each Grafana organization.

## Quick start

For an existing **Grafana 13.3** instance on **Linux amd64**, download the [plugin ZIP and SHA256](https://github.com/mlimarenko/grafana-problem-desk/releases/latest) and follow the [installation guide](docs/en/INSTALL.md). The plugin is **unsigned**. Allow only `mlimarenko-problemdesk-app` in a trusted, self-hosted development environment.

> [!IMPORTANT]
> **Everyone in the Grafana organization sees the same alerts.** Problem Desk does not enforce Grafana Alerting folder permissions. Do not connect a service account if its alerts would expose restricted data. [Review the access model](docs/en/SECURITY.md).

### Run locally from source

You need Docker Compose, Make, Node.js 22+ and the [Go version in go.mod](go.mod).

```sh
git clone https://github.com/mlimarenko/grafana-problem-desk.git
cd grafana-problem-desk
cp .env.example .env
# Set a unique GRAFANA_ADMIN_PASSWORD in .env before starting Grafana.
make dev
```

Open [Grafana](http://localhost:13010), enable **Problem Desk** and [configure a read-only service account](docs/en/CONFIGURATION.md) in the same organization. No sample alerts are installed. The Go backend stores episodes, comments and activity in a separate SQLite database.

## Documentation

| Topic | English | Русский |
| --- | --- | --- |
| Overview | [Index](docs/en/README.md) | [Указатель](docs/ru/README.md) |
| Installation | [Install](docs/en/INSTALL.md) | [Установка](docs/ru/INSTALL.md) |
| Configuration | [Configuration](docs/en/CONFIGURATION.md) | [Настройка](docs/ru/CONFIGURATION.md) |
| Usage | [Usage](docs/en/USAGE.md) | [Работа](docs/ru/USAGE.md) |
| Development | [Development](docs/en/DEVELOPMENT.md) | [Разработка](docs/ru/DEVELOPMENT.md) |
| Security | [Security](docs/en/SECURITY.md) | [Безопасность](docs/ru/SECURITY.md) |

## Contributing and license

[Contributing](CONTRIBUTING.md) · [Report a security issue](SECURITY.md) · [MIT License](LICENSE)

This is an independent project, not an official Grafana Labs product.
