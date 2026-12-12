# Установка

[Готовый пакет](https://github.com/mlimarenko/grafana-problem-desk/releases/latest) предназначен для Linux amd64 и требует Grafana 13.3 или новее. Скачайте ZIP плагина, а не архив исходного кода GitHub.

Плагин **не подписан**. Только для разработки на собственном сервере разрешите в конфигурации Grafana загрузку именно этого плагина:

```ini
[plugins]
allow_loading_unsigned_plugins = mlimarenko-problemdesk-app
```

В пустом каталоге на сервере Grafana скачайте ZIP и файл контрольной суммы. Архив распакуется только после успешной проверки.

```sh
VERSION=0.3.7
ASSET="mlimarenko-problemdesk-app-${VERSION}.zip"
BASE="https://github.com/mlimarenko/grafana-problem-desk/releases/download/v${VERSION}"
curl -fLO "${BASE}/${ASSET}" &&
curl -fLO "${BASE}/${ASSET}.sha256" &&
sha256sum -c "${ASSET}.sha256" &&
sudo unzip "${ASSET}" -d /var/lib/grafana/plugins
```

Если в вашей Grafana настроен другой каталог плагинов, используйте его. Сервисный пользователь Grafana должен иметь права чтения файлов и запуска `gpx_problemdesk_linux_amd64`. При использовании Docker подключите каталог плагина как volume. Постоянное хранилище backend расположено отдельно от файлов плагина; его нельзя оставлять во временном слое контейнера.

Перезапустите Grafana, включите **Problem Desk** в разделе управления плагинами и [настройте источник оповещений и хранилище](CONFIGURATION.md). Прежде чем подключать сервисную учётную запись, проверьте, [кто увидит оповещения](SECURITY.md).
