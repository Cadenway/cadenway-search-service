# Changelog

## [0.4.0](https://github.com/Cadenway/cadenway-search-service/compare/v0.3.0...v0.4.0) (2026-12-09)


### Features

* **search-index:** erase the search data of deleted organizations ([#36](https://github.com/Cadenway/cadenway-search-service/issues/36)) ([43dcf32](https://github.com/Cadenway/cadenway-search-service/commit/43dcf322d0808b1272e6dcde7327aaf6d3727b21))
* **search:** connect the meilisearch index runtime ([#27](https://github.com/Cadenway/cadenway-search-service/issues/27)) ([f464150](https://github.com/Cadenway/cadenway-search-service/commit/f464150ff02138dcc6e8781f2bdbad0be3019613))


### Bug Fixes

* **search-index:** rebuild after any advisory recorded since certification ([#33](https://github.com/Cadenway/cadenway-search-service/issues/33)) ([1551672](https://github.com/Cadenway/cadenway-search-service/commit/1551672c4b63b797fa54f6a4470ce5d81a7ed393))
* **search:** bound index access and prune stale generations ([#29](https://github.com/Cadenway/cadenway-search-service/issues/29)) ([75868c8](https://github.com/Cadenway/cadenway-search-service/commit/75868c8dcb0417df58a050c0bcd8fd44da9ce3c8))
* **search:** protect rebuild progress across authority failures ([#30](https://github.com/Cadenway/cadenway-search-service/issues/30)) ([07e9b95](https://github.com/Cadenway/cadenway-search-service/commit/07e9b95b11a225efee45a45cf80eed884063dccd))

## [0.3.0](https://github.com/Cadenway/cadenway-search-service/compare/v0.2.0...v0.3.0) (2026-11-16)


### Features

* wire messaging and the outbox onto nest-common 0.3.0 ([#19](https://github.com/Cadenway/cadenway-search-service/issues/19)) ([553853e](https://github.com/Cadenway/cadenway-search-service/commit/553853e9c572cf049209fac63e50d7a00b1f3ec7))


### Bug Fixes

* **deploy:** keep the migrator url out of the running service ([#21](https://github.com/Cadenway/cadenway-search-service/issues/21)) ([a9fddbe](https://github.com/Cadenway/cadenway-search-service/commit/a9fddbe1aed3fa57efce1a1662ef8ac5cef0bddf))

## [0.2.0](https://github.com/Cadenway/cadenway-search-service/compare/v0.1.0...v0.2.0) (2026-11-15)


### Features

* wire the service onto the published service kit ([#16](https://github.com/Cadenway/cadenway-search-service/issues/16)) ([c6946d5](https://github.com/Cadenway/cadenway-search-service/commit/c6946d51f52ddbce31b9a40487d58dce459e0881))

## 0.1.0 (2026-11-12)


### Bug Fixes

* **deploy:** sign the deploy commits with the bot's noreply address ([#3](https://github.com/Cadenway/cadenway-search-service/issues/3)) ([066032b](https://github.com/Cadenway/cadenway-search-service/commit/066032b76c931115efd2fd85aa7977d97d74b5bd))
