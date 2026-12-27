# Akari

Кроссплатформенный лаунчер аниме, манги и кино без рекламы (Rust + Tauri 2 + React 18 + Tailwind + `hls.js`) для **Android**, **Windows x64** и **Linux**.

## Возможности
- **Каталог и метаданные:** AniList GraphQL + Shikimori + Jikan (резерв) с локальным SQLite-кэшем.
- **Прямые потоки без рекламы:** AniLibria, AnimeVost, AnimeLib и прямые HLS-экстракторы Kodik с встроенным кэширующим DoH IPv4 DNS-резолвером.
- **Адаптивный ABR и быстрая перемотка:** единый multivariant HLS `/master.m3u8` (`360p/480p/720p/1080p`), кэш манифестов в RAM, мгновенные прыжки по буферу и защита от залипаний на слабом интернете.
- **Офлайн-загрузка без `ffmpeg`:** встроенный чистый Rust HLS-загрузчик с докачкой сегментов (работает на Android, Windows и Linux), плюс `ffmpeg`-ремакс в `.mp4` при наличии на ПК.
- **Автообновления и сохранность прогресса:** проверка релизов GitHub (поддержка закрытых и открытых репозиториев), установка поверх текущей версии без потери истории/серий, постоянное хранилище SQLite в `data_dir` с автоматической миграцией и экспортом/импортом JSON-копии.

## Сборка
```bash
npm install
npm run build
cargo test --manifest-path src-tauri/Cargo.toml

# Linux
npx tauri build --no-bundle

# Windows x64 (кросс-сборка)
npx tauri build --runner cargo-xwin --target x86_64-pc-windows-msvc --no-bundle

# Android (arm64)
npx tauri android build --apk --target aarch64
```

## Обновления через закрытый репозиторий GitHub
1. Создайте релиз в GitHub (тег например `v4.6.0`) и прикрепите файлы:
   - `Akari-Android.apk`
   - `Akari-Windows-x64.exe`
   - `akari-linux-x86_64`
2. В приложении откройте **Обновления → Настройки репозитория GitHub** и укажите:
   - репозиторий `owner/repo`
   - fine-grained read-only токен (`Contents: Read`), если репозиторий закрытый (хранится только локально на устройстве в `updater.json` и не попадает в Git).
