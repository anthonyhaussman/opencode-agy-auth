# Changelog

## [1.6.7](https://github.com/anthonyhaussman/opencode-agy-auth/compare/1.6.6...1.6.7) (2026-12-31)


### Features

* **agy:** bump agy CLI to v1.6.7 ([2969aa0](https://github.com/anthonyhaussman/opencode-agy-auth/commit/2969aa005f05b4a90e2c3c2bd392b74b0d13d2f6))


### Bug Fixes

* **acp:** launch Electron-hosted tool bridge in Node mode ([cb26e41](https://github.com/anthonyhaussman/opencode-agy-auth/commit/cb26e4136af3cdf7287c8cae698470976f1d1068))


### Build System

* **deps:** bump hashgraph-online/ai-plugin-scanner-action ([b1077d2](https://github.com/anthonyhaussman/opencode-agy-auth/commit/b1077d25cbe5bbbeab96d2c455d4cd093286262c))

## [1.6.6](https://github.com/anthonyhaussman/opencode-agy-auth/compare/1.6.5...1.6.6) (2026-12-30)


### Features

* **agy:** bump agy CLI to v1.6.6 ([01a8129](https://github.com/anthonyhaussman/opencode-agy-auth/commit/01a8129cb7f01f3d67eb377d24ea7650aaad914d))

## [1.6.5](https://github.com/anthonyhaussman/opencode-agy-auth/compare/1.6.4...1.6.5) (2026-12-29)


### Features

* **agy:** bump agy CLI to v1.6.5 ([05cfd4e](https://github.com/anthonyhaussman/opencode-agy-auth/commit/05cfd4e78a73ea8ffaef1a6a6bf45400f475da8f))


### Bug Fixes

* **acp:** prevent bridge keep-alive ECONNRESET ([1b3676d](https://github.com/anthonyhaussman/opencode-agy-auth/commit/1b3676dac3f58972341ef866b8613fc29f0db30e)), refs [#292](https://github.com/anthonyhaussman/opencode-agy-auth/issues/292)

## [1.6.4](https://github.com/anthonyhaussman/opencode-agy-auth/compare/1.6.3...1.6.4) (2026-12-24)


### Features

* **agy:** bump agy CLI to v1.6.4 ([907658b](https://github.com/anthonyhaussman/opencode-agy-auth/commit/907658b4aef81ca5c7129d2db8a956591ee09c43))


### Build System

* **deps:** bump googleapis/release-please-action from 5.0.3 to 5.0.4 ([b7d4a06](https://github.com/anthonyhaussman/opencode-agy-auth/commit/b7d4a060584e30183e8f9959c579cd6dc00ab0a9))
* **deps:** bump hashgraph-online/ai-plugin-scanner-action ([5f6715f](https://github.com/anthonyhaussman/opencode-agy-auth/commit/5f6715f9a4d960b40e708c9dcc706f4269cd9cfe))

## [1.6.3](https://github.com/anthonyhaussman/opencode-agy-auth/compare/1.6.2...1.6.3) (2026-12-23)


### Features

* **agy:** bump agy CLI to v1.6.3 ([a0acf38](https://github.com/anthonyhaussman/opencode-agy-auth/commit/a0acf382f503fc7062d875941d89d6e60c5addec))

## [1.6.2](https://github.com/anthonyhaussman/opencode-agy-auth/compare/1.6.1...1.6.2) (2026-12-22)


### Features

* **acp:** adopt warm processes across reloads and 60s startup ([79d9d6c](https://github.com/anthonyhaussman/opencode-agy-auth/commit/79d9d6c77a7b5d2cde6a1ddbeda74355c0a06e4e))
* **acp:** emit typed APICallError for OpenCode error classification ([2fff563](https://github.com/anthonyhaussman/opencode-agy-auth/commit/2fff56342a8954d1a8fb7f6f21e5dc01a86b16bd))
* **acp:** hint Code Mode execute tool on unknown bridge tool calls ([3cb46b3](https://github.com/anthonyhaussman/opencode-agy-auth/commit/3cb46b343126c499bb4b88c7fb446d30e298488e))
* **acp:** look up billed API pricing and trim duplicate instructions ([f892813](https://github.com/anthonyhaussman/opencode-agy-auth/commit/f892813b6d7204f93863b8b98da6c49adb1b6349))
* **acp:** persist sessions and catalog with deprecated retention ([260b9ac](https://github.com/anthonyhaussman/opencode-agy-auth/commit/260b9ac46deb495e6362ed891cbe64a0d83729a8))
* **acp:** retire idle subagents and cancel orphaned turns ([fa4b6fe](https://github.com/anthonyhaussman/opencode-agy-auth/commit/fa4b6fe58a59997bd40b4c7dcd01e6a730597c92))
* **agy:** bump agy CLI to v1.6.2 ([53b9186](https://github.com/anthonyhaussman/opencode-agy-auth/commit/53b9186fbfa0dfedc4502993f38ed6e0076686bf))


### Bug Fixes

* **acp:** attach lowered tool media to tool results and keep filenames ([df646fa](https://github.com/anthonyhaussman/opencode-agy-auth/commit/df646fac4a69bfc8521169a5017aa560d2b60045))
* **acp:** chain overlapping pool disposes and scope detach escalation ([6b2b00f](https://github.com/anthonyhaussman/opencode-agy-auth/commit/6b2b00ffbfc95d223bb50ccd89b08442b61fc49f))
* **acp:** defer process respawn while tool turn is parked ([5cc86f8](https://github.com/anthonyhaussman/opencode-agy-auth/commit/5cc86f88315555f669a5e25e46051d82628f3014))
* **acp:** honor toolChoice none by offering no tools ([b639ef9](https://github.com/anthonyhaussman/opencode-agy-auth/commit/b639ef9905936dec9a72797fb783219640e02203))
* **acp:** ignore reasoning parts and merge text in message hashes ([b24320f](https://github.com/anthonyhaussman/opencode-agy-auth/commit/b24320fd2f576347b69207099d878123640d8525))
* **acp:** preserve tool error and abort flags via context hook ([3ff106a](https://github.com/anthonyhaussman/opencode-agy-auth/commit/3ff106a02b156fc2551f19e846c08551df4c42e2))
* **acp:** resolve final review races, isToolMedia index, and docs ([31ece21](https://github.com/anthonyhaussman/opencode-agy-auth/commit/31ece2132bd166bbe950d3c9a4167021b14de951))


### Documentation

* **acp:** add claude-agent delta check ([fb8d1e9](https://github.com/anthonyhaussman/opencode-agy-auth/commit/fb8d1e972ad8837020a3a9764ab0f008981e94be))
* **acp:** record OpenCode v2 host contracts ([2fa969b](https://github.com/anthonyhaussman/opencode-agy-auth/commit/2fa969b4aa261f4f7f2b92f78618675138ef9b95))

## [1.6.1](https://github.com/anthonyhaussman/opencode-agy-auth/compare/1.6.0...1.6.1) (2026-12-19)


### Features

* **agy:** bump agy CLI to v1.6.1 ([ce5bb1f](https://github.com/anthonyhaussman/opencode-agy-auth/commit/ce5bb1f0c6ef6ab91dfc69d3d3b1492148af1767))

## [1.6.0](https://github.com/anthonyhaussman/opencode-agy-auth/compare/1.5.32...1.6.0) (2026-12-18)


### Features

* **agy:** bump agy CLI to v1.6.0 ([ad651fb](https://github.com/anthonyhaussman/opencode-agy-auth/commit/ad651fbc01ed3ee48b1b0e139e400017d2bc5b33))


### Bug Fixes

* **acp:** register models in provider transform ([f0e58fb](https://github.com/anthonyhaussman/opencode-agy-auth/commit/f0e58fb9d44c3dc4912a84fa2469cadf57766528))


### Documentation

* **readme:** document opencode-quota v6.4.0 ([557ce7d](https://github.com/anthonyhaussman/opencode-agy-auth/commit/557ce7d752c17cc62838efc3447f9216e8c76479))


### Build System

* **deps:** bump hashgraph-online/ai-plugin-scanner-action ([275e23e](https://github.com/anthonyhaussman/opencode-agy-auth/commit/275e23e33ecffe85f7da9cdaf4812a2b58687f84))
* **deps:** bump release-please-action to v5.0.3 ([d30eff0](https://github.com/anthonyhaussman/opencode-agy-auth/commit/d30eff0093606248bb90369cf089f1c368c2ebda))

## [1.5.32](https://github.com/anthonyhaussman/opencode-agy-auth/compare/1.5.31...1.5.32) (2026-12-16)


### Features

* **agy:** bump agy CLI to v1.5.32 ([033c76b](https://github.com/anthonyhaussman/opencode-agy-auth/commit/033c76bd74e17e69b66f40680d3cb08d39e95758))


### Bug Fixes

* **acp:** classify hard quota reached errors ([7614d51](https://github.com/anthonyhaussman/opencode-agy-auth/commit/7614d51456a5968fe143b1c8d91797d55590eb0e))
* **acp:** use external auth for Google login ([8116c7f](https://github.com/anthonyhaussman/opencode-agy-auth/commit/8116c7fce152b86ac1194797c75cfc76c8cf6440)), closes [#271](https://github.com/anthonyhaussman/opencode-agy-auth/issues/271)

## [1.5.31](https://github.com/anthonyhaussman/opencode-agy-auth/compare/1.5.30...1.5.31) (2026-12-15)


### Features

* **agy:** bump agy CLI to v1.5.31 ([578197e](https://github.com/anthonyhaussman/opencode-agy-auth/commit/578197ebfbb11a0f590540630aba900123768cfb))


### Documentation

* **agents:** drop antigravity-cli[#1684](https://github.com/anthonyhaussman/opencode-agy-auth/issues/1684) re-check ([b05c555](https://github.com/anthonyhaussman/opencode-agy-auth/commit/b05c555d2de728f939c259fd760bcd134995b79e))

## [1.5.30](https://github.com/anthonyhaussman/opencode-agy-auth/compare/1.5.29...1.5.30) (2026-12-13)


### Features

* **acp:** consume exact turnUsage step deltas ([eddde12](https://github.com/anthonyhaussman/opencode-agy-auth/commit/eddde12b154a33d7b0f78e6eabcc2bf70a5b030a))
* **agy:** bump agy CLI to v1.5.30 ([5efb4be](https://github.com/anthonyhaussman/opencode-agy-auth/commit/5efb4be7b739237028ea757a3a14bd4355d8bbca))


### Documentation

* **readme:** point quota link to upstream PR ([4297ce8](https://github.com/anthonyhaussman/opencode-agy-auth/commit/4297ce82453bcdb5b7fff4bb9005aaf578592ace))

## [1.5.29](https://github.com/anthonyhaussman/opencode-agy-auth/compare/1.5.28...1.5.29) (2026-12-11)


### Features

* **agy:** bump agy CLI to v1.5.29 ([bb96f58](https://github.com/anthonyhaussman/opencode-agy-auth/commit/bb96f58317a7838de836770cfecb6e765385d8cb))


### Bug Fixes

* **acp:** harden interrupted and pendingTurn session resume edge cases ([1586255](https://github.com/anthonyhaussman/opencode-agy-auth/commit/15862554a6d3827292bb4e7894db2824c9e4d712))
* **acp:** hold bridge tool-call parts until parked and drop unparked calls ([b46c981](https://github.com/anthonyhaussman/opencode-agy-auth/commit/b46c98198f52b42523eb6963931a41ca4cead2a5))
* **acp:** ignore terminal-on-arrival bridge calls and flush parked calls in issue order ([66f418a](https://github.com/anthonyhaussman/opencode-agy-auth/commit/66f418a5b1f93f3c268b36939b9ad3dca0077a73))
* **acp:** only dispose on own location.shutdown ([8371311](https://github.com/anthonyhaussman/opencode-agy-auth/commit/8371311ce947b4bf72889deff4fa4587c8c599f5)), closes [#260](https://github.com/anthonyhaussman/opencode-agy-auth/issues/260)
* **acp:** resume interrupted and pendingTurn sessions to preserve prompt cache ([a5ee157](https://github.com/anthonyhaussman/opencode-agy-auth/commit/a5ee157a68679ec0f53de3e9b1433e038e4d1169))
* **acp:** spread prev record in markInterrupted and cover abort-while-paused live ([50bff71](https://github.com/anthonyhaussman/opencode-agy-auth/commit/50bff710cfa8b5bf8b60d9875a4ec73e16dfed58))


### Refactor

* **acp:** address review feedback on abandonById and cleanupOnSettle ([0f10303](https://github.com/anthonyhaussman/opencode-agy-auth/commit/0f10303430cde868d3fcc3168d40909b87ddc8da))


### Documentation

* **acp:** record interrupted and pendingTurn resume evidence ([8ec88b9](https://github.com/anthonyhaussman/opencode-agy-auth/commit/8ec88b9c19546234795ceaad561722882c667d58))
* **acp:** record unparked bridge tool call handling ([6ddd781](https://github.com/anthonyhaussman/opencode-agy-auth/commit/6ddd7816bda81c117e90383d1e182bd0181f496b))


### Tests

* **acp:** reproduce unparked bridge tool calls poisoning settled turns ([decfebc](https://github.com/anthonyhaussman/opencode-agy-auth/commit/decfebc053af393f328bc19ce854888ca3e33edf))
* **acp:** wait for permission reply in round trip ([1cf2e2a](https://github.com/anthonyhaussman/opencode-agy-auth/commit/1cf2e2aa46db35249cbb9538615c10ec09ef49d0))

## [1.5.28](https://github.com/anthonyhaussman/opencode-agy-auth/compare/1.5.27...1.5.28) (2026-12-10)


### Features

* **acp:** add session/fork and disable warming ([8ab977d](https://github.com/anthonyhaussman/opencode-agy-auth/commit/8ab977d91c529a0c705229eda0f280644057e1bf))
* **acp:** make bridge tool timeout configurable ([37b19ec](https://github.com/anthonyhaussman/opencode-agy-auth/commit/37b19ec4a132f130bf236d43741147a0b4a9d013)), closes [#251](https://github.com/anthonyhaussman/opencode-agy-auth/issues/251)
* **acp:** resolve bridge tool timeout from options and env ([d063edf](https://github.com/anthonyhaussman/opencode-agy-auth/commit/d063edf7939282f7319e998a0ff99a3de6666cd8))
* **agy:** bump agy CLI to v1.5.28 ([e0fd578](https://github.com/anthonyhaussman/opencode-agy-auth/commit/e0fd578fec4b0b66252594f617e85cadf0884148))


### Bug Fixes

* **acp:** hint OpenCode read on stale read_file calls ([87686a4](https://github.com/anthonyhaussman/opencode-agy-auth/commit/87686a4115ed237e4a6bcc3805a942c5a7e07e22)), closes [#251](https://github.com/anthonyhaussman/opencode-agy-auth/issues/251)
* **acp:** reconcile usage and cache accounting ([7754631](https://github.com/anthonyhaussman/opencode-agy-auth/commit/775463100102007d0b9669d8a130421e63dd046f))
* **acp:** reject agy read_file so OpenCode gates reads ([49b5602](https://github.com/anthonyhaussman/opencode-agy-auth/commit/49b560236588752f3afdf57497991e4039db67c4)), closes [#251](https://github.com/anthonyhaussman/opencode-agy-auth/issues/251)
* **agy-plugin:** drop built-in read_file from opencode agent ([9275853](https://github.com/anthonyhaussman/opencode-agy-auth/commit/927585359e2f223d6a421431a993839b329b1872)), closes [#251](https://github.com/anthonyhaussman/opencode-agy-auth/issues/251)


### Documentation

* **acp:** point read hints at OpenCode read ([cdf910f](https://github.com/anthonyhaussman/opencode-agy-auth/commit/cdf910fad2a5eebf2180f753f45b68de201f4f4c)), closes [#251](https://github.com/anthonyhaussman/opencode-agy-auth/issues/251)
* record read gating spike and agent rules ([a6d9e15](https://github.com/anthonyhaussman/opencode-agy-auth/commit/a6d9e153f8f8a5e2faff0d3b04449671d83d4c5e)), closes [#251](https://github.com/anthonyhaussman/opencode-agy-auth/issues/251)


### Build System

* **deps:** bump actions/setup-node from 7.1.0 to 7.2.0 ([0d7127a](https://github.com/anthonyhaussman/opencode-agy-auth/commit/0d7127a544244225fbdc132fcee0dd72c90a85db))

## [1.5.27](https://github.com/anthonyhaussman/opencode-agy-auth/compare/1.5.26...1.5.27) (2026-12-09)


### Features

* **acp:** send audio, video and PDF attachments ([d64a3c5](https://github.com/anthonyhaussman/opencode-agy-auth/commit/d64a3c5928f5b55f5665615e69d61c9bd9b13757))
* **agy:** bump agy CLI to v1.5.27 ([bee68ea](https://github.com/anthonyhaussman/opencode-agy-auth/commit/bee68ea4474df26b2477ddcd3bafdf85630b722d))


### Documentation

* **readme:** add plugin install and provider connection guide ([d2ea53f](https://github.com/anthonyhaussman/opencode-agy-auth/commit/d2ea53f7105f05236ee74e4e33592d8179d0f303))
* **readme:** clarify service env and CLI models ([3765b40](https://github.com/anthonyhaussman/opencode-agy-auth/commit/3765b4033cb86f4c5f517008ce003ba7b990b28f))

## [1.5.26](https://github.com/anthonyhaussman/opencode-agy-auth/compare/1.5.18...1.5.26) (2026-12-08)


### ⚠ BREAKING CHANGES

* the google-agy provider, the agy_quota and agy_quota_summary tools, the /agyquota and /agyquotasummary commands, and the setupOpenCodeV2 and v2PluginDefinition exports are removed. Use google-agy-acp models; quota moves to opencode-quota.

### Features

* **acp:** add native command login auth ([5da3e40](https://github.com/anthonyhaussman/opencode-agy-auth/commit/5da3e401d8e786c559850124d028285bb747f2e4))
* **acp:** pass tool-result images to agy through the bridge ([dd386ab](https://github.com/anthonyhaussman/opencode-agy-auth/commit/dd386aba40d8ed0997fdd6b21cceecd9d8f607ee))
* **acp:** pool warm tool-free side-call agent ([92ffa99](https://github.com/anthonyhaussman/opencode-agy-auth/commit/92ffa990bba65f50830cbc133c438a036d08857e))
* **acp:** report agy 429 as one rate limit error ([c352e19](https://github.com/anthonyhaussman/opencode-agy-auth/commit/c352e19ea83d8f10eed1ca33054d60b1799497ca))
* **acp:** report agy context use on tool-call steps ([00d55f3](https://github.com/anthonyhaussman/opencode-agy-auth/commit/00d55f3236abe125b6ada417fdd4781bb2040ccd))
* **acp:** resume stored agy sessions after restart ([34d745d](https://github.com/anthonyhaussman/opencode-agy-auth/commit/34d745dfdca45a9885fe599508ed9cc891214dcc))
* **acp:** run title and summary side calls in throwaway sessions ([85357df](https://github.com/anthonyhaussman/opencode-agy-auth/commit/85357df2d4a5aff61607245cc587dca84261cc83))
* **acp:** skip upfront schema reads in agent ([39ffa90](https://github.com/anthonyhaussman/opencode-agy-auth/commit/39ffa9023494a74de808876bbaa184c4f1508f16))
* **acp:** subscribe to v2 events and resolve session cwd ([df6a17d](https://github.com/anthonyhaussman/opencode-agy-auth/commit/df6a17da78c66eceae14f5c5d1cd4635e8fa6b52))
* **acp:** switch models in place via set_model ([c96e5cd](https://github.com/anthonyhaussman/opencode-agy-auth/commit/c96e5cddf8f0eb893a18f5f5a289f7aaaa35c722))
* **acp:** sync per-model context limits from agy ([06e78d5](https://github.com/anthonyhaussman/opencode-agy-auth/commit/06e78d55e3f9dceabe5dfc21143a62315792f315))
* **agy:** bump agy CLI to v1.5.22 ([6221c77](https://github.com/anthonyhaussman/opencode-agy-auth/commit/6221c77084067c3d8bb8147ba8b9fbf8a434fa1d))
* **agy:** bump agy CLI to v1.5.26 ([9a3e3a5](https://github.com/anthonyhaussman/opencode-agy-auth/commit/9a3e3a544f9bf09911744a9d27c4ddefbd2b99ee))
* remove deprecated google-agy provider ([0ee238a](https://github.com/anthonyhaussman/opencode-agy-auth/commit/0ee238a6299dfa91a89aebf0f30dc44f5184521f))


### Bug Fixes

* **acp:** allow agy to read OpenCode tool-output files ([1df6879](https://github.com/anthonyhaussman/opencode-agy-auth/commit/1df6879619ee42e0dd903933cbb05c391125f47c))
* **acp:** allow agy to read saved OpenCode shell output ([641fe51](https://github.com/anthonyhaussman/opencode-agy-auth/commit/641fe51019dc8cd5e21c41e92ad4e3ec6e58d380))
* **acp:** avoid duplicating steering on detach ([938a9bc](https://github.com/anthonyhaussman/opencode-agy-auth/commit/938a9bc8a8a5fc26668ed5d7b16f721e1a6d9a73))
* **acp:** bound control timeouts and classify 429 ([49ab4f8](https://github.com/anthonyhaussman/opencode-agy-auth/commit/49ab4f8abcdcb3775615908761e05a59b5bf3579))
* **acp:** budget checkpoints under agy prompt cap ([34694f3](https://github.com/anthonyhaussman/opencode-agy-auth/commit/34694f30d2b51585a1ab386f79f81b39d5bf32f3))
* **acp:** classify rolling 5-hour usage limits ([0359ab2](https://github.com/anthonyhaussman/opencode-agy-auth/commit/0359ab2a85d31f2ca8918b5f368a3fc137795e4a))
* **acp:** close unresolved agy tool calls at turn end ([c580c47](https://github.com/anthonyhaussman/opencode-agy-auth/commit/c580c473a4da51e350d0433335c0658bda47eb18))
* **acp:** continue after agy cancels a denied batch ([83215d5](https://github.com/anthonyhaussman/opencode-agy-auth/commit/83215d5a84365776c37b1a2bcc6aa6308d1015c8))
* **acp:** dispose registrations on setup failure ([7e02be8](https://github.com/anthonyhaussman/opencode-agy-auth/commit/7e02be8a91811bdc82fc98c15510a1103a629665))
* **acp:** evict wedged side pool and cap schemas ([3a55582](https://github.com/anthonyhaussman/opencode-agy-auth/commit/3a55582b9904ec8ab6839614535affca230bef21))
* **acp:** fix lifecycle, stream, and edge bugs ([f3d6711](https://github.com/anthonyhaussman/opencode-agy-auth/commit/f3d6711b939acabbc40632f4ba4254a36c33db5a))
* **acp:** fix v2 cleanup, retry hook, and catalog ([bba54f9](https://github.com/anthonyhaussman/opencode-agy-auth/commit/bba54f988e8f33fcbd96f7204723235b2909aeb0))
* **acp:** fix Windows agy discovery and init ([0e99f20](https://github.com/anthonyhaussman/opencode-agy-auth/commit/0e99f2053931c95bb8667558dea2328faa22fca0)), closes [#240](https://github.com/anthonyhaussman/opencode-agy-auth/issues/240)
* **acp:** fix Windows data dir and path checks ([e20b139](https://github.com/anthonyhaussman/opencode-agy-auth/commit/e20b1396932988edf76e8882299232105efd8e45))
* **acp:** harden plugin state and bridge proxy ([c9e9bce](https://github.com/anthonyhaussman/opencode-agy-auth/commit/c9e9bceb9a6006027a90668c2527bddfbbe58c23))
* **acp:** harden turn and stream handling ([87223a9](https://github.com/anthonyhaussman/opencode-agy-auth/commit/87223a99b41e65768356a38874f4c6dd00755b14))
* **acp:** harden turn recovery and event lifecycle ([82fc29e](https://github.com/anthonyhaussman/opencode-agy-auth/commit/82fc29ee59f077dab414ba1a23679d488efd1625))
* **acp:** keep agy bridge schemas during side calls ([a8aa6c6](https://github.com/anthonyhaussman/opencode-agy-auth/commit/a8aa6c6f66f4f4086b4999e6680f8fae74bb6a1a))
* **acp:** keep compaction side calls on the summary task ([5d92066](https://github.com/anthonyhaussman/opencode-agy-auth/commit/5d9206613edbe2f02d915781226afe6c35ba1244))
* **acp:** omit reasoning and steer tool turns ([10e7682](https://github.com/anthonyhaussman/opencode-agy-auth/commit/10e76826d732153fbd891da2bfd5c61f42c1715d))
* **acp:** report thinking-only agy turns as errors ([fcabf43](https://github.com/anthonyhaussman/opencode-agy-auth/commit/fcabf434ee6d71f822b35b9df72ec878a5010f46))
* **acp:** restrict win32 PATH lookup to exe/com ([2b45539](https://github.com/anthonyhaussman/opencode-agy-auth/commit/2b45539fd983a3ca7a2e3a877c40a620e58a524c))
* **acp:** show argument shapes in bridge tool index ([90ad0c7](https://github.com/anthonyhaussman/opencode-agy-auth/commit/90ad0c768eda53a71e04edb8a740ee6e78cb5bbb))
* **acp:** tell agy side calls to answer without tools ([e7dec0d](https://github.com/anthonyhaussman/opencode-agy-auth/commit/e7dec0d7f595c0b9c6c15be3b88d386259fb98f7))


### Refactor

* **acp:** drop thought level variants ([40d78bc](https://github.com/anthonyhaussman/opencode-agy-auth/commit/40d78bca557027b4290c800b5b872606dab9a845))


### Documentation

* **agents:** avoid literal 429 trigger string from antigravity-cli[#1684](https://github.com/anthonyhaussman/opencode-agy-auth/issues/1684) ([9c38975](https://github.com/anthonyhaussman/opencode-agy-auth/commit/9c38975ea86ba118f255f026cb5e27a830555c8f))
* **agents:** note tool signatures and denied reads ([b3233c7](https://github.com/anthonyhaussman/opencode-agy-auth/commit/b3233c7f963092b07e4751f8df1a9ac91ccc30a4))
* **readme:** drop terms of service warnings ([6331f63](https://github.com/anthonyhaussman/opencode-agy-auth/commit/6331f63de7768d28751c56d1ca29f1f9e072d524))


### Tests

* **acp:** isolate side-call tool-output test dir ([87c8f3f](https://github.com/anthonyhaussman/opencode-agy-auth/commit/87c8f3fd4454b75e76b1d07c3723a9b08a41f6d9))


### Build System

* **deps:** bump hashgraph-online/ai-plugin-scanner-action ([2870aaa](https://github.com/anthonyhaussman/opencode-agy-auth/commit/2870aaa3469cf620c2f88f74d9173dfa9ee930a6))

## [1.5.18](https://github.com/anthonyhaussman/opencode-agy-auth/compare/1.5.9...1.5.18) (2026-11-27)

### Highlights

**New `google-agy-acp` provider (recommended).** The plugin now drives your local
[`agy`](https://github.com/google-antigravity/antigravity-cli) CLI over the Agent Client
Protocol (`agy acp`) instead of calling the Gemini Code Assist API itself. The CLI handles
requests, login and quota, the same way it does when you use it on its own. OpenCode keeps
running the tools (edits, shell, permission prompts) through a local MCP bridge. Models come
from `agy models` and appear on their own; the low/medium/high variants map to agy's
thought level.

Why it matters: the old provider sent OpenCode's own requests straight to Google's API with
the Antigravity OAuth client, and Google has disabled accounts for that kind of third-party
use. With `google-agy-acp`, the plugin no longer talks to the Gemini API directly.
This lowers the risk but does not remove it: Google's policy names OpenCode as a third-party
tool, and this project makes no claim of Terms of Service compliance. The **Gemini API key**
and **Vertex AI** login methods remain the safest choices.

Requirements: OpenCode >= 2.4.0 and agy >= 1.5.10 (1.5.18 tested). OpenCode 2.2.3 to 2.3.2
trigger an upstream 429 ([antigravity-cli#1684](https://github.com/google-antigravity/antigravity-cli/issues/1684)).
Set `AGY_ACP_DEBUG=1` to log agy traffic when reporting problems.

**`google-agy` is deprecated.** The direct-API provider still works for existing setups but
will not get new features. Switch to `google-agy-acp`.

**OpenCode v1 is no longer supported** (see breaking changes below).


### ⚠ BREAKING CHANGES

* **global:** OpenCode v1 is no longer supported.

### Features

* **acp:** add NDJSON JSON-RPC connection ([f56cac1](https://github.com/anthonyhaussman/opencode-agy-auth/commit/f56cac106605a13e579f42ccafeb579ba09bec79))
* **acp:** bridge OpenCode tools to agy over MCP ([d7424ab](https://github.com/anthonyhaussman/opencode-agy-auth/commit/d7424ab3790b30b523a98cf0ac4505c1da894c9d))
* **acp:** discover google-agy-acp models from agy and refresh live ([8e38efd](https://github.com/anthonyhaussman/opencode-agy-auth/commit/8e38efd615ef7293302e0017004af1f225898fee))
* **acp:** implement agy ACP language model ([f844454](https://github.com/anthonyhaussman/opencode-agy-auth/commit/f8444548d340e55777349ef52f6194e460dc9302))
* **acp:** list models from agy models stream-json output ([0ff834b](https://github.com/anthonyhaussman/opencode-agy-auth/commit/0ff834b3cedb86a00da5c74ca2ccf068fb9454da))
* **acp:** manage agy acp process lifecycle ([c18a70d](https://github.com/anthonyhaussman/opencode-agy-auth/commit/c18a70dead8a14fbb03315afd87f7db0997c69f2))
* **acp:** map ACP session updates to AI SDK stream parts ([a812a6f](https://github.com/anthonyhaussman/opencode-agy-auth/commit/a812a6fa68ea01e5c5f0b982ec769adcbf4669bd))
* **acp:** opt-in AGY_ACP_DEBUG log of agy traffic ([66f3c42](https://github.com/anthonyhaussman/opencode-agy-auth/commit/66f3c42616e2f3e38fd4d569715b3b958a20e3e6))
* **acp:** register google-agy-acp provider for OpenCode v2 ([f650f14](https://github.com/anthonyhaussman/opencode-agy-auth/commit/f650f14dc44a73d313af043e6e520d72bde2ee76))
* **acp:** resolve and probe agy binary ([a5d810c](https://github.com/anthonyhaussman/opencode-agy-auth/commit/a5d810c0237140c3922d9837cbdc48e6a045a1fa))
* **acp:** ship and install the opencode-bridge agy plugin ([9ecaa93](https://github.com/anthonyhaussman/opencode-agy-auth/commit/9ecaa93fe6f093133e4bfd40a5a46088a1338d32))
* **acp:** sync OpenCode history with agy sessions ([649887e](https://github.com/anthonyhaussman/opencode-agy-auth/commit/649887e15c3f1b68fe299cc99c17a5cc81800826))
* **agy:** bump agy CLI to v1.5.18 ([4e123f8](https://github.com/anthonyhaussman/opencode-agy-auth/commit/4e123f81514716b65c9a11661b9de7e45afc741c))


### Bug Fixes

* **acp:** bound cancelled turns and serialize sessions ([6fdd6d9](https://github.com/anthonyhaussman/opencode-agy-auth/commit/6fdd6d90b8bc92f4c90fa6f595d791fcd3e428ad))
* **acp:** compare model lists regardless of order ([adbab90](https://github.com/anthonyhaussman/opencode-agy-auth/commit/adbab907561d5ecfff2e7d5bd2803ff1f96d2059))
* **acp:** deliver results of invalid bridge calls late ([3521c7f](https://github.com/anthonyhaussman/opencode-agy-auth/commit/3521c7f7b6c4bae44dacd6b5fddfd12859bcad8d))
* **acp:** discover models with the OpenCode credential, drop stale lists ([d1126e1](https://github.com/anthonyhaussman/opencode-agy-auth/commit/d1126e12eb5d1ae085bc2da92cb47510b53ac15b))
* **acp:** echo request id on id-null bridge errors ([91b2e23](https://github.com/anthonyhaussman/opencode-agy-auth/commit/91b2e2386f813132c5aa2ce1857cabd833b97c25))
* **acp:** free sessions on exit and respawn on key switch ([2cd1649](https://github.com/anthonyhaussman/opencode-agy-auth/commit/2cd16495153a0ace5e26e9c619b56203ed44e4bb))
* **acp:** harden MCP bridge schema compile and re-initialize ([9309566](https://github.com/anthonyhaussman/opencode-agy-auth/commit/93095667e2eae65b84cb05ce4d3a9386d357e0a3))
* **acp:** ignore late model discovery after dispose and warn without catalog reload ([f346d0a](https://github.com/anthonyhaussman/opencode-agy-auth/commit/f346d0ae16b9e68f654eb6d96d71ad46fef6a1b9))
* **acp:** keep last working model list on transient agy models failure ([fea2cb4](https://github.com/anthonyhaussman/opencode-agy-auth/commit/fea2cb4388d428e892f4a956fbbafc40527b2485))
* **acp:** launch the agy tool bridge as bun under compiled OpenCode ([61de0b3](https://github.com/anthonyhaussman/opencode-agy-auth/commit/61de0b3c49ffae08aa66a5f17422f4136dbee917))
* **acp:** reinstall agy plugin when its dir is missing ([a4b369d](https://github.com/anthonyhaussman/opencode-agy-auth/commit/a4b369d3f623f793aacb42fdb94e02ff343fc5ff))
* **acp:** reload provider and model catalogs on OpenCode 2.3 hosts ([c970309](https://github.com/anthonyhaussman/opencode-agy-auth/commit/c97030939a5f036f66b0209622e0b47a796f5940))
* **acp:** wait for first agy model discovery before setup returns ([de410e4](https://github.com/anthonyhaussman/opencode-agy-auth/commit/de410e453ed68c3d841c177996b23c7f65a2e02c))


### Refactor

* **acp:** in-memory model registry, drop fallback list and cache ([f8cd1f4](https://github.com/anthonyhaussman/opencode-agy-auth/commit/f8cd1f488301fbc10c23cfed010bca216ae9acb2))
* **global:** drop OpenCode v1 integration ([1df5d04](https://github.com/anthonyhaussman/opencode-agy-auth/commit/1df5d0437af9fba312de1a58a5159e61be21b04d))


### Documentation

* **acp:** document dynamic model discovery ([f78944c](https://github.com/anthonyhaussman/opencode-agy-auth/commit/f78944ce17db18c37172b3e21eef74e1141f0021))
* **acp:** record agent-plugin spike findings ([f52940d](https://github.com/anthonyhaussman/opencode-agy-auth/commit/f52940d9c555aa230416abdb7cd822f301e87a51))
* **acp:** record agy acp spike findings ([9fecbb4](https://github.com/anthonyhaussman/opencode-agy-auth/commit/9fecbb4a102ecc403b90775496f7e154353c3cc5))
* **acp:** require OpenCode &gt;= 2.4.0 ([7f0c25c](https://github.com/anthonyhaussman/opencode-agy-auth/commit/7f0c25cb397a4ed8959f9066b944225b8e78640e))
* **acp:** state OpenCode 2.2.3 minimum for google-agy-acp ([b06976f](https://github.com/anthonyhaussman/opencode-agy-auth/commit/b06976fc241c084490f1ef81c49d8502d2316caf))
* **agents:** audit ACP surface during agy binary inspection ([138d6aa](https://github.com/anthonyhaussman/opencode-agy-auth/commit/138d6aa1ac7f57dd0986f2df986990221b1e7ed5))
* **agents:** extend agy bump workflow for ACP checks ([1b2ee52](https://github.com/anthonyhaussman/opencode-agy-auth/commit/1b2ee528019623b33c454695e7be3bef8491c1c0))
* document google-agy-acp and deprecate direct API provider ([28ba070](https://github.com/anthonyhaussman/opencode-agy-auth/commit/28ba070d313e99a41bc30dc939e208d69ae7eb82))
* replace alpha release guide with AGENTS.md note ([06873c5](https://github.com/anthonyhaussman/opencode-agy-auth/commit/06873c5287ebcd0a967dbc425a783ee4ca048c95))


### Tests

* **acp:** keep idle-kill session pooled under coverage load ([7df7e27](https://github.com/anthonyhaussman/opencode-agy-auth/commit/7df7e27c9e27c52e96acaebd97fd7c353030bd8e))
* **acp:** match host catalog shape and drop timing sleeps ([21b8f9f](https://github.com/anthonyhaussman/opencode-agy-auth/commit/21b8f9ffce55f4f26ed456a5e25a7b3ea1ec1b87))


### Build System

* **deps-dev:** bump @vitest/coverage-v8 from 5.1.0 to 5.1.1 ([8fb31b1](https://github.com/anthonyhaussman/opencode-agy-auth/commit/8fb31b175649aa513e705e924f13f3d877fae6b9))
* **deps:** bump @ai-sdk/google from 4.0.121 to 4.0.124 ([904878a](https://github.com/anthonyhaussman/opencode-agy-auth/commit/904878a73e977c135f31c9449362a14575125a30))
* **deps:** bump @opencode-ai/plugin from 1.19.5 to 1.19.6 ([c732fd8](https://github.com/anthonyhaussman/opencode-agy-auth/commit/c732fd809726552d28247ed78f137a9380cba7bf))
* **deps:** bump hashgraph-online/ai-plugin-scanner-action ([f84a63f](https://github.com/anthonyhaussman/opencode-agy-auth/commit/f84a63fd701d37c1381879fee6221d3985ea07f1))
* **deps:** raise @opencode-ai/sdk range to ^1.19.6 ([afa3988](https://github.com/anthonyhaussman/opencode-agy-auth/commit/afa3988555aaaea9352697fd82bdb5b3935e3c1d))
* **deps:** update dependencies to latest ([534fe43](https://github.com/anthonyhaussman/opencode-agy-auth/commit/534fe43a1c283699b6a256878b0ec6e31883c88a))

## [1.5.9](https://github.com/anthonyhaussman/opencode-agy-auth/compare/1.5.8...1.5.9) (2026-11-15)


### Features

* **agy:** bump agy CLI to v1.5.9 ([6648232](https://github.com/anthonyhaussman/opencode-agy-auth/commit/6648232628d39f3690a3f6a0516670a17caa488f))
* **plugin:** warn about Antigravity ToS account risk ([b2c7a7d](https://github.com/anthonyhaussman/opencode-agy-auth/commit/b2c7a7d559f812c806832d387b3fab4aa5950d93))

## [1.5.8](https://github.com/anthonyhaussman/opencode-agy-auth/compare/1.5.6...1.5.8) (2026-11-13)


### Features

* **agy:** bump agy CLI to v1.5.8 ([0c75e3f](https://github.com/anthonyhaussman/opencode-agy-auth/commit/0c75e3fa2f3dffc7402cae67b6e2ed322b8a6b68))
* **models:** register gemini-4-hydrogen model ([6e25021](https://github.com/anthonyhaussman/opencode-agy-auth/commit/6e25021809d35ea5470857c169c95116837965e7))

## [1.5.6](https://github.com/anthonyhaussman/opencode-agy-auth/compare/1.5.5...1.5.6) (2026-11-12)


### Features

* **agy:** bump agy CLI to v1.5.6 ([ee6f5e6](https://github.com/anthonyhaussman/opencode-agy-auth/commit/ee6f5e6b35388a29cf5fd9c15eaf23d039266f0f))

## [1.5.5](https://github.com/anthonyhaussman/opencode-agy-auth/compare/1.5.4...1.5.5) (2026-11-11)


### Features

* **agy:** bump agy CLI to v1.5.5 ([53bdb9f](https://github.com/anthonyhaussman/opencode-agy-auth/commit/53bdb9f24528da98c1572f9a9d0ee38d8adf71b8))

## [1.5.4](https://github.com/anthonyhaussman/opencode-agy-auth/compare/1.5.3...1.5.4) (2026-11-10)


### Features

* **agy:** bump agy CLI to v1.5.4 ([303d570](https://github.com/anthonyhaussman/opencode-agy-auth/commit/303d57077a3b063194eb81132ecaa5cc833619f1))

## [1.5.3](https://github.com/anthonyhaussman/opencode-agy-auth/compare/1.5.1...1.5.3) (2026-11-08)


### Features

* **agy:** bump agy CLI to v1.5.3 ([8b319a9](https://github.com/anthonyhaussman/opencode-agy-auth/commit/8b319a95025f3dd8f5f476ad042186af9854d43d))

## [1.5.1](https://github.com/anthonyhaussman/opencode-agy-auth/compare/1.5.0...1.5.1) (2026-11-05)


### Features

* **agy:** bump agy CLI to v1.5.1 ([5149a6b](https://github.com/anthonyhaussman/opencode-agy-auth/commit/5149a6bd9d498fae09cdcb71c6c14faacdc18e65))


### Build System

* **deps:** bump hashgraph-online/ai-plugin-scanner-action ([155bd7d](https://github.com/anthonyhaussman/opencode-agy-auth/commit/155bd7d99346e22c0caa11cb962093f8505ed5d6))

## [1.5.0](https://github.com/anthonyhaussman/opencode-agy-auth/compare/1.4.12...1.5.0) (2026-11-04)


### Features

* **agy:** bump agy CLI to v1.5.0 ([0cd085a](https://github.com/anthonyhaussman/opencode-agy-auth/commit/0cd085abf80df9f2b8a8e7bc1e8d946a762a4713))

## [1.4.12](https://github.com/anthonyhaussman/opencode-agy-auth/compare/1.4.11...1.4.12) (2026-11-01)


### Features

* **agy:** bump agy CLI to v1.4.12 ([54f06e8](https://github.com/anthonyhaussman/opencode-agy-auth/commit/54f06e8163991802ec39aef8042c1346ccc8ecb6))


### Bug Fixes

* **request:** normalize array types in tool schemas ([2579ac5](https://github.com/anthonyhaussman/opencode-agy-auth/commit/2579ac557063588580051a02724de70166521b68))
* **retry:** handle 502 and 5xx errors in v2 session ([f514d0f](https://github.com/anthonyhaussman/opencode-agy-auth/commit/f514d0fe4feaf3d50a2709da75c578b5ccacb73d))

## [1.4.11](https://github.com/anthonyhaussman/opencode-agy-auth/compare/1.4.10...1.4.11) (2026-10-30)


### Features

* **agy:** bump agy CLI to v1.4.11 ([4d3738a](https://github.com/anthonyhaussman/opencode-agy-auth/commit/4d3738a966dd99ad762afa07305d1db0fa3ee9f5))

## [1.4.10](https://github.com/anthonyhaussman/opencode-agy-auth/compare/1.4.9...1.4.10) (2026-10-29)


### Features

* **agy:** bump agy CLI to v1.4.10 ([df53d66](https://github.com/anthonyhaussman/opencode-agy-auth/commit/df53d66c208ab7c868ff28f3d80f8af8c4b81bea))

## [1.4.9](https://github.com/anthonyhaussman/opencode-agy-auth/compare/1.4.8...1.4.9) (2026-10-28)


### Features

* **agy:** bump agy CLI to v1.4.9 ([78a9d3c](https://github.com/anthonyhaussman/opencode-agy-auth/commit/78a9d3c2bcf474457e5da61b9e37d7ef15ce6009))
* **models:** refresh internal model catalog for agy 1.4.9 ([2632071](https://github.com/anthonyhaussman/opencode-agy-auth/commit/2632071998378c076959e7833b7297cd6bd50f94))
* **protocol:** support numeric thinking levels and filter soft wraps ([6624b4f](https://github.com/anthonyhaussman/opencode-agy-auth/commit/6624b4f5cd18d1cb62e4b0d2f3c9f74e4fd7c55f))


### Build System

* **deps:** upgrade opencode and ai-sdk dependencies ([45366ec](https://github.com/anthonyhaussman/opencode-agy-auth/commit/45366ec301e78a316cc98889d605d5788a421c38))

## [1.4.8](https://github.com/anthonyhaussman/opencode-agy-auth/compare/1.4.7...1.4.8) (2026-10-27)


### Features

* **agy:** bump agy CLI to v1.4.8 ([76aa171](https://github.com/anthonyhaussman/opencode-agy-auth/commit/76aa171266a61b02fc551317140b90bf6965a3ab))

## [1.4.7](https://github.com/anthonyhaussman/opencode-agy-auth/compare/1.4.6...1.4.7) (2026-10-25)


### Features

* **agy:** bump agy CLI to v1.4.7 ([ef16864](https://github.com/anthonyhaussman/opencode-agy-auth/commit/ef168640c10f548d3ef83d5e086488b0355f7db3))

## [1.4.6](https://github.com/anthonyhaussman/opencode-agy-auth/compare/1.4.5...1.4.6) (2026-10-23)


### Features

* **agy:** bump agy CLI to v1.4.6 ([eaec0ac](https://github.com/anthonyhaussman/opencode-agy-auth/commit/eaec0acdb7647294515ba3ca6b39764fe3042fa4))

## [1.4.5](https://github.com/anthonyhaussman/opencode-agy-auth/compare/1.4.4...1.4.5) (2026-10-22)


### Features

* **agy:** bump agy CLI to v1.4.5 ([1b10cf5](https://github.com/anthonyhaussman/opencode-agy-auth/commit/1b10cf514db63619a46cca0e4b966b1b24476944))


### Build System

* **deps:** bump hashgraph-online/ai-plugin-scanner-action ([565d842](https://github.com/anthonyhaussman/opencode-agy-auth/commit/565d842a8ba0fb8dd81cc3f569dbcc8ae1c2bea7))

## [1.4.4](https://github.com/anthonyhaussman/opencode-agy-auth/compare/1.4.3...1.4.4) (2026-10-21)


### Features

* **agy:** bump agy CLI to v1.4.4 ([9ea7264](https://github.com/anthonyhaussman/opencode-agy-auth/commit/9ea7264b6b31bc779960f512856101d3fd13ef71))

## [1.4.3](https://github.com/anthonyhaussman/opencode-agy-auth/compare/1.4.2...1.4.3) (2026-10-20)


### Features

* **agy:** bump agy CLI to v1.4.3 ([3a3ce90](https://github.com/anthonyhaussman/opencode-agy-auth/commit/3a3ce90d967645e1fc62544cadc5d64d29d6ea98))


### Bug Fixes

* **claude:** address review feedback on fallback signatures, tool loop closure, and Gemini protobuf normalization ([518b783](https://github.com/anthonyhaussman/opencode-agy-auth/commit/518b783aea9017c3210b4f38ba715bb1a1b03d80))
* **claude:** preserve thinking across multi-step active tool loops and handle redacted_thinking ([70dde4f](https://github.com/anthonyhaussman/opencode-agy-auth/commit/70dde4fccb06bb7cd48498627fbe42eaff21eb0b))
* **claude:** prevent cross-turn thinking signature poisoning on vertex ai ([c09188f](https://github.com/anthonyhaussman/opencode-agy-auth/commit/c09188f332e401f1c30d9902d9942ec69542e59f))
* **claude:** strip skip_thought_signature_validator from function calls and sanitize Claude thinking blocks ([987f11a](https://github.com/anthonyhaussman/opencode-agy-auth/commit/987f11aeeda7132a76888e422e69fd5b012f41c7))

## [1.4.2](https://github.com/anthonyhaussman/opencode-agy-auth/compare/1.4.0...1.4.2) (2026-10-18)


### Features

* **agy:** bump agy CLI to v1.4.2 ([c14420f](https://github.com/anthonyhaussman/opencode-agy-auth/commit/c14420f95c280e90a1e0bb754442b8aa54adb5c7))


### Bug Fixes

* **retry:** retry socket disconnect errors ([1a785fb](https://github.com/anthonyhaussman/opencode-agy-auth/commit/1a785fb84f519f2efb198acdb8a5100b2c58e86c))

## [1.4.0](https://github.com/anthonyhaussman/opencode-agy-auth/compare/1.3.6...1.4.0) (2026-10-16)


### Features

* **agy:** bump agy CLI to v1.4.0 ([362fb82](https://github.com/anthonyhaussman/opencode-agy-auth/commit/362fb820c977ab01de0d52a2ab2c1ae4a769e691))
* **models:** support gemini-4-argon tiers ([ab5d816](https://github.com/anthonyhaussman/opencode-agy-auth/commit/ab5d81659850b6bd4a1a40dc6e5ebaf2d0698f35))


### Bug Fixes

* **v2:** add execute to quota commands and tools ([d446118](https://github.com/anthonyhaussman/opencode-agy-auth/commit/d4461188577fb62526c2550a2312809683e0e2b8))

## [1.3.6](https://github.com/anthonyhaussman/opencode-agy-auth/compare/1.3.5...1.3.6) (2026-10-15)


### Features

* **agy:** bump agy CLI to v1.3.6 ([f360b10](https://github.com/anthonyhaussman/opencode-agy-auth/commit/f360b1059bdedb2e6aa368c7ce5229d8d4f2dde1))


### Bug Fixes

* **v2:** extract session id early in request hook ([3529ed2](https://github.com/anthonyhaussman/opencode-agy-auth/commit/3529ed298541d35229f4d1c15878c87ad7a8d1ec))
* **v2:** support reasoning blocks and disk cache ([fe13c64](https://github.com/anthonyhaussman/opencode-agy-auth/commit/fe13c64e17c46feb19c3a58ac9b8f44f5c9f2efd))


### Build System

* **deps:** bump actions/setup-node from 7.0.0 to 7.1.0 ([c2b04b9](https://github.com/anthonyhaussman/opencode-agy-auth/commit/c2b04b950f94b4b461bea7837b616ecf6beb7a38))
* **deps:** bump hashgraph-online/ai-plugin-scanner-action ([323e756](https://github.com/anthonyhaussman/opencode-agy-auth/commit/323e756ae81c2f234cf48f092b54bef6d9c37062))

## [1.3.5](https://github.com/anthonyhaussman/opencode-agy-auth/compare/1.3.4...1.3.5) (2026-10-14)


### Features

* **agy:** bump agy CLI to v1.3.5 ([d18e96c](https://github.com/anthonyhaussman/opencode-agy-auth/commit/d18e96c99c8a38a72b4611b25af54e2161006f34))

## [1.3.4](https://github.com/anthonyhaussman/opencode-agy-auth/compare/1.3.3...1.3.4) (2026-10-13)


### Features

* **agy:** bump agy CLI to v1.3.4 ([8000054](https://github.com/anthonyhaussman/opencode-agy-auth/commit/80000544b0d31b7be00eaf0c3ddbc23589538d07))
* **models:** prune retired models from tier catalog ([df65bd4](https://github.com/anthonyhaussman/opencode-agy-auth/commit/df65bd48fc010e3fbadc2c28b32af58733c9f2ce))

## [1.3.3](https://github.com/anthonyhaussman/opencode-agy-auth/compare/1.3.2...1.3.3) (2026-10-10)


### Features

* **agy:** bump agy CLI to v1.3.3 ([eda1c0e](https://github.com/anthonyhaussman/opencode-agy-auth/commit/eda1c0ed5809b8ebe3756eced7b93fc81349d04a))

## [1.3.2](https://github.com/anthonyhaussman/opencode-agy-auth/compare/1.3.1...1.3.2) (2026-10-09)


### Features

* **agy:** bump agy CLI to v1.3.2 ([e63cf5f](https://github.com/anthonyhaussman/opencode-agy-auth/commit/e63cf5fbef47931befe8a715d5a71b080d6225b7))


### Build System

* **deps:** bump hashgraph-online/ai-plugin-scanner-action ([5bb5285](https://github.com/anthonyhaussman/opencode-agy-auth/commit/5bb52859baf0e87914e5583ed513d29fe60717d4))

## [1.3.1](https://github.com/anthonyhaussman/opencode-agy-auth/compare/1.3.0...1.3.1) (2026-10-07)


### Features

* **agy:** bump agy CLI to v1.3.1 ([f4e361a](https://github.com/anthonyhaussman/opencode-agy-auth/commit/f4e361a4266cceafb6d0268fbda54aa17337d473))

## [1.3.0](https://github.com/anthonyhaussman/opencode-agy-auth/compare/1.2.17...1.3.0) (2026-10-07)


### Features

* **agy:** bump agy CLI to v1.3.0 ([7f69062](https://github.com/anthonyhaussman/opencode-agy-auth/commit/7f6906207c0bed84e25a0285ba0e631f02ed8696))
* **agy:** refresh models catalogue for agy v1.3.0 ([8c56988](https://github.com/anthonyhaussman/opencode-agy-auth/commit/8c569883ecc815cb6943bd03ef4e9195d2e831b5))
* export dual v1/v2 plugin entrypoint from index.ts ([3072ab2](https://github.com/anthonyhaussman/opencode-agy-auth/commit/3072ab23c77aeb5bf9653082602e5d07a25f6f6f))
* **types:** define opencode v2 plugin contracts and helpers ([64ce65b](https://github.com/anthonyhaussman/opencode-agy-auth/commit/64ce65bc5c524e1890f29a62046cc2455f9d3396))
* **v2:** implement opencode v2 plugin setup adapter ([610027f](https://github.com/anthonyhaussman/opencode-agy-auth/commit/610027feae3edb101d21c77c1cc8535f176a00af))


### Bug Fixes

* **prepare:** sanitize parameters_json_schema in tool definitions ([c1f8bde](https://github.com/anthonyhaussman/opencode-agy-auth/commit/c1f8bdedf51954091dd04271a3d40c381531622b))
* **test:** mock browser launcher and stub stored auth in v2 tests ([cdb90e9](https://github.com/anthonyhaussman/opencode-agy-auth/commit/cdb90e93dd9bf3c53798e5c17975c4e9dd5e36f0))
* **test:** prevent browser popup during coverage runs ([e24a421](https://github.com/anthonyhaussman/opencode-agy-auth/commit/e24a421d2111e642838ddc8542a7c6924ad3f954))
* **v2:** add integration transform and filter session hooks ([8b62da4](https://github.com/anthonyhaussman/opencode-agy-auth/commit/8b62da4599fa7067fe19355d0d0f7514d07c207b))
* **v2:** align oauth credential schema and request transforms ([0b7f1d6](https://github.com/anthonyhaussman/opencode-agy-auth/commit/0b7f1d6d81695d38374be92cafc95636c5cd5c41))
* **v2:** avoid mutating read-only Request url ([958e0c7](https://github.com/anthonyhaussman/opencode-agy-auth/commit/958e0c734972f32ecca1d85a48f226036d2a6f3a))
* **v2:** await transform response in http hook ([2cefe73](https://github.com/anthonyhaussman/opencode-agy-auth/commit/2cefe736a38a4e698e9a95d288112b5ca3fb92ed))
* **v2:** configure aisdk provider package and register model variants ([2d1c856](https://github.com/anthonyhaussman/opencode-agy-auth/commit/2d1c856cff13003acd46ec3e2456f2e844a00b2c))
* **v2:** implement aisdk hook and complete oauth authorize flow ([a2751cf](https://github.com/anthonyhaussman/opencode-agy-auth/commit/a2751cfbd433fdff7bfda5fd212bfbf551361f0a))
* **v2:** persist AGY OAuth auth atomically ([9cf6aef](https://github.com/anthonyhaussman/opencode-agy-auth/commit/9cf6aefa5b735357e849f1b75e9d3ada56642c3c))
* **v2:** support opencode v2 catalog and tool editor apis ([f268725](https://github.com/anthonyhaussman/opencode-agy-auth/commit/f268725f0631dec1a2ad947832bbd472415e8bcb))
* **v2:** support provider and model registries ([268b1a2](https://github.com/anthonyhaussman/opencode-agy-auth/commit/268b1a2a4ce045f75d437599b00f97ec8109c1ce))
* **v2:** use pkce authorize flow and inject stored auth ([9a1e181](https://github.com/anthonyhaussman/opencode-agy-auth/commit/9a1e18181ce52995881597d92842c59279dee454))


### Refactor

* **v2:** modularize opencode v2 adapter ([d7e9001](https://github.com/anthonyhaussman/opencode-agy-auth/commit/d7e9001207f11466167e855abcdec4ab89ba607d))


### Documentation

* **agents:** document opencode v2 adapter and oauth flow ([cf75a69](https://github.com/anthonyhaussman/opencode-agy-auth/commit/cf75a6914fc57d3763bff0a532296ef97bbc25e1))
* document opencode v1 and v2 dual architecture in agents.md ([bfbfcd6](https://github.com/anthonyhaussman/opencode-agy-auth/commit/bfbfcd6015c8f24dfe80ffa3d07cb2de55d789af))
* document opencode v1 and v2 dual compatibility ([33a91f3](https://github.com/anthonyhaussman/opencode-agy-auth/commit/33a91f38cab8ef149c7b4de3c7c73297ae47ed01))
* **readme:** graduate opencode v2 support from alpha ([cae27b9](https://github.com/anthonyhaussman/opencode-agy-auth/commit/cae27b9db8cb1d7c2b0ecb88833b6187433ad9eb))


### Tests

* add comprehensive integration tests for opencode v2 adapter ([dfe8c4a](https://github.com/anthonyhaussman/opencode-agy-auth/commit/dfe8c4a4be0a999306be73ac675db00c62ba33d5))
* **coverage:** replace html reporter with lcov ([2ef0efd](https://github.com/anthonyhaussman/opencode-agy-auth/commit/2ef0efd4ce4bcc383e5eb21a6457c518df2b7a91))
* **v2:** increase test coverage for http request hook ([7ce1d8d](https://github.com/anthonyhaussman/opencode-agy-auth/commit/7ce1d8d22cf346e3dfa3b432dca60a0972ef8e9c))
* **v2:** update model assertions for claude 5.5 ([3a774f8](https://github.com/anthonyhaussman/opencode-agy-auth/commit/3a774f8dd113fa7ecfc097a55efda602aa5530d4))

## [1.2.17](https://github.com/anthonyhaussman/opencode-agy-auth/compare/1.2.16...1.2.17) (2026-10-06)


### Features

* **sdk:** bump agy cli to 1.2.17 ([a3040f9](https://github.com/anthonyhaussman/opencode-agy-auth/commit/a3040f908ab4a953e2ec7f477e59c5288187a28d))


### Bug Fixes

* **sdk:** sanitize invalid thinking blocks for Claude models ([3bb55ae](https://github.com/anthonyhaussman/opencode-agy-auth/commit/3bb55aeedba548c422f975fe9723c4a877aa1dd0))
* **sdk:** set dynamic used_claude label for Claude models ([5ef40df](https://github.com/anthonyhaussman/opencode-agy-auth/commit/5ef40df3ca09b8467630b310741723533997e9d2))

## [1.2.16](https://github.com/anthonyhaussman/opencode-agy-auth/compare/1.2.14...1.2.16) (2026-10-03)


### Features

* **models:** register claude 5.5 models and tiers ([ea39435](https://github.com/anthonyhaussman/opencode-agy-auth/commit/ea39435e7ff12cc4e7a322d1f97f3dac0ccbcd1d))
* **sdk:** bump agy cli to 1.2.16 ([cfe3fbe](https://github.com/anthonyhaussman/opencode-agy-auth/commit/cfe3fbe6b396cdb8b9ddb781ab99185aa3085079))


### Build System

* **deps:** bump hashgraph-online/ai-plugin-scanner-action ([cb96a8c](https://github.com/anthonyhaussman/opencode-agy-auth/commit/cb96a8c12d7c6e0ac23cbc3950aa9bfe86edfb9e))

## [1.2.14](https://github.com/anthonyhaussman/opencode-agy-auth/compare/1.2.13...1.2.14) (2026-09-30)


### Features

* **sdk:** bump agy cli to 1.2.14 ([85a6c4f](https://github.com/anthonyhaussman/opencode-agy-auth/commit/85a6c4f986b39c99bf72d9ff390709255a08a45a))

## [1.2.13](https://github.com/anthonyhaussman/opencode-agy-auth/compare/1.2.12...1.2.13) (2026-09-29)


### Features

* **sdk:** bump agy cli to 1.2.13 ([2969fe6](https://github.com/anthonyhaussman/opencode-agy-auth/commit/2969fe69c80f67d47cd7b015866bdfd0edafedd6))


### Documentation

* add badges to README header ([ce150ab](https://github.com/anthonyhaussman/opencode-agy-auth/commit/ce150ab133c27459ff302e58ca1a47d1fe34a540))
* add soft star call-to-action to README ([26813f0](https://github.com/anthonyhaussman/opencode-agy-auth/commit/26813f07c9a7a8133c02a550472a671fdfdeed90))

## [1.2.12](https://github.com/anthonyhaussman/opencode-agy-auth/compare/1.2.11...1.2.12) (2026-09-28)


### Features

* **agy:** bump agy CLI to v1.2.12 ([f1f7bcf](https://github.com/anthonyhaussman/opencode-agy-auth/commit/f1f7bcf53e1d644846ccb0ea0d7b5cdfe5d7e474))

## [1.2.11](https://github.com/anthonyhaussman/opencode-agy-auth/compare/1.2.10...1.2.11) (2026-09-25)


### Features

* **agy:** bump agy CLI to v1.2.11 ([63e299d](https://github.com/anthonyhaussman/opencode-agy-auth/commit/63e299df31cba54d18091346f7321218f9a7d6ec))


### Documentation

* **agents:** document scanner verification and client credentials ([68ee1b2](https://github.com/anthonyhaussman/opencode-agy-auth/commit/68ee1b22cd87443b8931d19e0df361a454adc20f))


### Build System

* **deps:** bump actions/checkout from 4.2.2 to 7.0.1 ([5993a3b](https://github.com/anthonyhaussman/opencode-agy-auth/commit/5993a3b7905ed17a5d7addca9fbe8d7b844a00fe))
* **deps:** bump actions/setup-node from 4.2.0 to 7.0.0 ([43026a5](https://github.com/anthonyhaussman/opencode-agy-auth/commit/43026a5260c2642aa832ce9c814ccdc816e87cd1))
* **deps:** bump googleapis/release-please-action from 4.1.4 to 5.0.0 ([71d7b61](https://github.com/anthonyhaussman/opencode-agy-auth/commit/71d7b61a12f3bb526baadf4e8fd553f6a4f2e57c))
* **deps:** bump hashgraph-online/ai-plugin-scanner-action ([988800c](https://github.com/anthonyhaussman/opencode-agy-auth/commit/988800c1cca752e165d817811882959995a28615))


### Continuous Integration

* **scanner:** restrict push triggers to main branch ([dd45db6](https://github.com/anthonyhaussman/opencode-agy-auth/commit/dd45db6b342c3dc55e91ac9aa1a2da3842cc5995))
* **scanner:** set failure threshold to critical for public credentials ([8b4695c](https://github.com/anthonyhaussman/opencode-agy-auth/commit/8b4695c2a0442101188000a8a9627193cf8409bf))

## [1.2.10](https://github.com/anthonyhaussman/opencode-agy-auth/compare/1.2.9...1.2.10) (2026-09-24)


### Features

* **agy:** bump agy CLI to v1.2.10 ([36aa27f](https://github.com/anthonyhaussman/opencode-agy-auth/commit/36aa27f44363f3c8d3af65968f0544470bd0881d))

## [1.2.9](https://github.com/anthonyhaussman/opencode-agy-auth/compare/1.2.8...1.2.9) (2026-09-23)


### Features

* **agy:** bump agy CLI to v1.2.9 ([661cc32](https://github.com/anthonyhaussman/opencode-agy-auth/commit/661cc32b512986915baf7194c813c89d598c6efa))

## [1.2.8](https://github.com/anthonyhaussman/opencode-agy-auth/compare/1.2.7...1.2.8) (2026-09-22)


### Features

* **agy:** bump agy CLI to v1.2.8 ([324741d](https://github.com/anthonyhaussman/opencode-agy-auth/commit/324741d5f4fa5096ba14f3daefc823f2ee8ffe94))


### Documentation

* **agents:** require dependency upgrade in bump workflow ([044b323](https://github.com/anthonyhaussman/opencode-agy-auth/commit/044b32358f5ee6c3d207c6e5b3b358d00d16b4d0))

## [1.2.7](https://github.com/anthonyhaussman/opencode-agy-auth/compare/1.2.6...1.2.7) (2026-09-19)


### Features

* **agy:** bump agy CLI to v1.2.7 ([befabf2](https://github.com/anthonyhaussman/opencode-agy-auth/commit/befabf225c60baf539b0f83ff6269a4e8e414d41))

## [1.2.6](https://github.com/anthonyhaussman/opencode-agy-auth/compare/1.2.5...1.2.6) (2026-09-18)


### Features

* **agy:** bump agy CLI to v1.2.6 ([2c0de96](https://github.com/anthonyhaussman/opencode-agy-auth/commit/2c0de961695a67671425853b6b8e4df71a141182))

## [1.2.5](https://github.com/anthonyhaussman/opencode-agy-auth/compare/1.2.4...1.2.5) (2026-09-17)


### Features

* **agy:** bump agy CLI to v1.2.5 ([523b145](https://github.com/anthonyhaussman/opencode-agy-auth/commit/523b145d241e7270ddb27a9f4e2dae42f184169e))

## [1.2.4](https://github.com/anthonyhaussman/opencode-agy-auth/compare/1.2.3...1.2.4) (2026-09-16)


### Features

* **agy:** bump agy CLI to v1.2.4 ([52b3700](https://github.com/anthonyhaussman/opencode-agy-auth/commit/52b3700919bcc75e5be20f1c73add43fde052b93))


### Documentation

* **readme:** note opencode v2 support in alpha ([0bb4a02](https://github.com/anthonyhaussman/opencode-agy-auth/commit/0bb4a0227acdc5b0d6e3d5bc04d32bcd246dc05f))

## [1.2.3](https://github.com/anthonyhaussman/opencode-agy-auth/compare/1.2.2...1.2.3) (2026-09-15)


### Features

* **agy:** bump agy CLI to v1.2.3 ([1ed1092](https://github.com/anthonyhaussman/opencode-agy-auth/commit/1ed10922bc9a31f708c0fc3c5a230fa0ae01a377))


### Bug Fixes

* **request:** stringify tool schema enums for Gemini API ([cd09046](https://github.com/anthonyhaussman/opencode-agy-auth/commit/cd090462f6169b98e27c0d2cd32f8f167ce0fcae))

## [1.2.2](https://github.com/anthonyhaussman/opencode-agy-auth/compare/1.2.1...1.2.2) (2026-09-12)


### Features

* **agy:** bump agy CLI to v1.2.2 ([5133c16](https://github.com/anthonyhaussman/opencode-agy-auth/commit/5133c16c0732f32855a81be100e8420f927ac008))

## [1.2.1](https://github.com/anthonyhaussman/opencode-agy-auth/compare/1.2.0...1.2.1) (2026-09-11)


### Features

* **agy:** bump agy CLI to v1.2.1 ([03d5d44](https://github.com/anthonyhaussman/opencode-agy-auth/commit/03d5d44c054d65b84949b788f9a94745c53118ab))


### Build System

* **package:** add repository and homepage URLs ([3f3dab9](https://github.com/anthonyhaussman/opencode-agy-auth/commit/3f3dab98915aba2b9b86f6cb872d95277ddbc231))

## [1.2.0](https://github.com/anthonyhaussman/opencode-agy-auth/compare/1.1.28...1.2.0) (2026-09-10)


### Features

* **agy:** bump agy CLI to v1.2.0 ([a069af1](https://github.com/anthonyhaussman/opencode-agy-auth/commit/a069af160a848990d4f8e81a417906995aca2096))

## [1.1.28](https://github.com/anthonyhaussman/opencode-agy-auth/compare/1.1.27...1.1.28) (2026-09-09)


### Features

* **sdk:** bump agy cli to 1.1.28 ([4a6e353](https://github.com/anthonyhaussman/opencode-agy-auth/commit/4a6e353b2b7e4b629fd581f4b20995bec6d77c32))


### Bug Fixes

* **release:** use changelog-sections key in release-please config ([45f22c9](https://github.com/anthonyhaussman/opencode-agy-auth/commit/45f22c90fce2e4fcf4f46d3a7917a4d59eca0a78))


### Refactor

* **models:** remove deprecated gemini-3.5-flash ([6834c69](https://github.com/anthonyhaussman/opencode-agy-auth/commit/6834c692e4b0d56bfc93ea84b3a2020217b62b36))


### Documentation

* **readme:** document alpha release and opencode-quota ([9f4529c](https://github.com/anthonyhaussman/opencode-agy-auth/commit/9f4529c49c38d59a962fb2409f3dc915aab5b964))
* **readme:** move alpha channel section to end ([6da1a5d](https://github.com/anthonyhaussman/opencode-agy-auth/commit/6da1a5dd80763e6bc5cf8a09f2d10ead7bfe14f3))

## [1.1.27](https://github.com/anthonyhaussman/opencode-agy-auth/compare/1.1.26...1.1.27) (2026-09-05)


### Features

* **request:** route gemini-3.5-flash-lite to checkpoint ([b73487e](https://github.com/anthonyhaussman/opencode-agy-auth/commit/b73487ede2e956334bab31c303004f7d25617e0b))
* **sdk:** bump agy cli to 1.1.27 ([4c2f72f](https://github.com/anthonyhaussman/opencode-agy-auth/commit/4c2f72f74c4c9435a044131fabc30e9946ef05d5))

## [1.1.26](https://github.com/anthonyhaussman/opencode-agy-auth/compare/1.1.25...1.1.26) (2026-09-04)


### Features

* **sdk:** bump agy cli to 1.1.26 ([308cf1e](https://github.com/anthonyhaussman/opencode-agy-auth/commit/308cf1e3ee342de14d313bed8ecf7ed718312ec8))

## [1.1.25](https://github.com/anthonyhaussman/opencode-agy-auth/compare/1.1.24...1.1.25) (2026-09-03)


### Features

* **models:** add and register Gemini 3.8 Flash ([#83](https://github.com/anthonyhaussman/opencode-agy-auth/issues/83)) ([84035c2](https://github.com/anthonyhaussman/opencode-agy-auth/commit/84035c2ff79af9cf0c70e032c54e031eb8fff46a))
* **sdk:** bump agy cli to 1.1.25 ([#84](https://github.com/anthonyhaussman/opencode-agy-auth/issues/84)) ([6092772](https://github.com/anthonyhaussman/opencode-agy-auth/commit/6092772ae47d6ca6e126f5d173a19cd8696a7291))

## [1.1.24](https://github.com/anthonyhaussman/opencode-agy-auth/compare/1.1.23...1.1.24) (2026-09-02)


### Features

* **sdk:** bump agy cli to 1.1.24 ([#81](https://github.com/anthonyhaussman/opencode-agy-auth/issues/81)) ([ee99004](https://github.com/anthonyhaussman/opencode-agy-auth/commit/ee99004725f8e04d704acbdfb4a027957ebb0f1a))

## [1.1.23](https://github.com/anthonyhaussman/opencode-agy-auth/compare/1.1.22...1.1.23) (2026-09-01)


### Features

* **sdk:** bump agy cli to 1.1.23 ([#79](https://github.com/anthonyhaussman/opencode-agy-auth/issues/79)) ([65b1420](https://github.com/anthonyhaussman/opencode-agy-auth/commit/65b142066150d2316ed845c37f12421fd58afe84))


### Bug Fixes

* **request:** ensure trailing user turn in request contents ([#78](https://github.com/anthonyhaussman/opencode-agy-auth/issues/78)) ([92142af](https://github.com/anthonyhaussman/opencode-agy-auth/commit/92142afbbb7c07b833ab10446ce6f0242e075ac1))

## [1.1.22](https://github.com/anthonyhaussman/opencode-agy-auth/compare/1.1.21...1.1.22) (2026-08-27)


### Features

* **sdk:** bump agy cli to 1.1.22 ([#76](https://github.com/anthonyhaussman/opencode-agy-auth/issues/76)) ([e695457](https://github.com/anthonyhaussman/opencode-agy-auth/commit/e695457f101a71a74db45757bc16fdc4ee50a41f))

## [1.1.21](https://github.com/anthonyhaussman/opencode-agy-auth/compare/1.1.20...1.1.21) (2026-08-26)


### Features

* **sdk:** bump agy cli to 1.1.21 ([#74](https://github.com/anthonyhaussman/opencode-agy-auth/issues/74)) ([a2d1a09](https://github.com/anthonyhaussman/opencode-agy-auth/commit/a2d1a09019edcb7495e2641999200b1c0a2460dd))

## [1.1.20](https://github.com/anthonyhaussman/opencode-agy-auth/compare/1.1.19...1.1.20) (2026-08-25)


### Features

* **sdk:** bump agy cli to 1.1.20 ([#72](https://github.com/anthonyhaussman/opencode-agy-auth/issues/72)) ([710452f](https://github.com/anthonyhaussman/opencode-agy-auth/commit/710452fc44707c0c72fd0f82cc98cf141bc47cb5))

## [1.1.19](https://github.com/anthonyhaussman/opencode-agy-auth/compare/1.1.18...1.1.19) (2026-08-23)


### Features

* **models:** canonicalize and sort json keys on refresh ([#69](https://github.com/anthonyhaussman/opencode-agy-auth/issues/69)) ([a353a3a](https://github.com/anthonyhaussman/opencode-agy-auth/commit/a353a3a60d06fd130c529722c4e8fda8939a68cf))
* **sdk:** bump agy cli to 1.1.19 ([#70](https://github.com/anthonyhaussman/opencode-agy-auth/issues/70)) ([17e4861](https://github.com/anthonyhaussman/opencode-agy-auth/commit/17e48618861df5452d700e927426e9a4c8682562))

## [1.1.18](https://github.com/anthonyhaussman/opencode-agy-auth/compare/1.1.17...1.1.18) (2026-08-22)


### Features

* **sdk:** bump agy cli to 1.1.18 ([#67](https://github.com/anthonyhaussman/opencode-agy-auth/issues/67)) ([5aca353](https://github.com/anthonyhaussman/opencode-agy-auth/commit/5aca353ff91ef271e6b0e69af1eff71f9f706f60))

## [1.1.17](https://github.com/anthonyhaussman/opencode-agy-auth/compare/1.1.16...1.1.17) (2026-08-21)


### Features

* **sdk:** bump agy cli to 1.1.17 ([#65](https://github.com/anthonyhaussman/opencode-agy-auth/issues/65)) ([2bb2025](https://github.com/anthonyhaussman/opencode-agy-auth/commit/2bb20254211fe6bb8a5092f6ea9b6130646e2e0d))

## [1.1.16](https://github.com/anthonyhaussman/opencode-agy-auth/compare/1.1.15...1.1.16) (2026-08-20)


### Features

* **sdk:** bump agy cli to 1.1.16 ([#63](https://github.com/anthonyhaussman/opencode-agy-auth/issues/63)) ([a290181](https://github.com/anthonyhaussman/opencode-agy-auth/commit/a290181a82390ae3f60b625041cd1589bea4716b))

## [1.1.15](https://github.com/anthonyhaussman/opencode-agy-auth/compare/1.1.14...1.1.15) (2026-08-19)


### Features

* bump agy cli to 1.1.15 ([#61](https://github.com/anthonyhaussman/opencode-agy-auth/issues/61)) ([86d418d](https://github.com/anthonyhaussman/opencode-agy-auth/commit/86d418d068dd8bed66ceb37327a409910df9b641))

## [1.1.14](https://github.com/anthonyhaussman/opencode-agy-auth/compare/1.1.14-alpha.3...1.1.14) (2026-08-18)


### Features

* **release-please:** configure release 1.1.14 ([356c0c9](https://github.com/anthonyhaussman/opencode-agy-auth/commit/356c0c93519e28d690d601319319b9a6a191d368))

## [1.1.14-alpha.3](https://github.com/anthonyhaussman/opencode-agy-auth/compare/1.1.14-alpha.2...1.1.14-alpha.3) (2026-08-18)


### Features

* bump agy cli to 1.1.14 ([#58](https://github.com/anthonyhaussman/opencode-agy-auth/issues/58)) ([b8d7ec5](https://github.com/anthonyhaussman/opencode-agy-auth/commit/b8d7ec52e8a5057516066cc12cefbbc7a74a3f7b))
* **release-please:** configure prerelease alpha version 1.1.14-alpha.3 ([fd2bb00](https://github.com/anthonyhaussman/opencode-agy-auth/commit/fd2bb00b70581d2855c579c9cd0e41b5c17b0409))

## [1.1.14-alpha.2](https://github.com/anthonyhaussman/opencode-agy-auth/compare/1.1.14-alpha.1...1.1.14-alpha.2) (2026-08-18)


### Features

* **release-please:** configure prerelease alpha version 1.1.14-alpha.2 ([cf6dfb9](https://github.com/anthonyhaussman/opencode-agy-auth/commit/cf6dfb97ac02fc00574bdd4a54098238ab9c8fde))


### Bug Fixes

* **request:** attach thoughtSignature to part instead of functionCall ([#56](https://github.com/anthonyhaussman/opencode-agy-auth/issues/56)) ([eb73910](https://github.com/anthonyhaussman/opencode-agy-auth/commit/eb739103d77f7e101edfe0616ad3e481d21deee7))

## [1.1.14-alpha.1](https://github.com/anthonyhaussman/opencode-agy-auth/compare/1.1.14-alpha.0...1.1.14-alpha.1) (2026-08-18)


### Features

* **release-please:** configure prerelease alpha version 1.1.14-alpha.1 ([7aa9ba5](https://github.com/anthonyhaussman/opencode-agy-auth/commit/7aa9ba59e5eeeb26e4fa6961f86e2a7424428ba8))
* **retry:** wait for quota reset on exhaustion ([#54](https://github.com/anthonyhaussman/opencode-agy-auth/issues/54)) ([81e41a3](https://github.com/anthonyhaussman/opencode-agy-auth/commit/81e41a3724ce1387445601c17feb3e378e00ec32))

## [1.1.14-alpha.0](https://github.com/anthonyhaussman/opencode-agy-auth/compare/1.1.13...1.1.14-alpha.0) (2026-08-14)


### Features

* **request:** map tool name schemas for gemini api ([#51](https://github.com/anthonyhaussman/opencode-agy-auth/issues/51)) ([227877b](https://github.com/anthonyhaussman/opencode-agy-auth/commit/227877b09fdf2ad86b336dd9c5de37a59a31c8b0))

## [1.1.13](https://github.com/anthonyhaussman/opencode-agy-auth/compare/1.1.13-alpha.1...1.1.13) (2026-08-14)


### Features

* **release-please:** configure release 1.1.13 ([474e317](https://github.com/anthonyhaussman/opencode-agy-auth/commit/474e31787b51bddccc83aac18e7b6a47a4944f37))

## [1.1.13-alpha.1](https://github.com/anthonyhaussman/opencode-agy-auth/compare/1.1.13-alpha.0...1.1.13-alpha.1) (2026-08-14)


### Features

* **release-please:** configure prerelease alpha version 1.1.13-alpha.1 ([4a6360f](https://github.com/anthonyhaussman/opencode-agy-auth/commit/4a6360f0d071fcb36a381171f7be4e6e98fd4195))

## [1.1.13-alpha.0](https://github.com/anthonyhaussman/opencode-agy-auth/compare/1.1.11...1.1.13-alpha.0) (2026-08-13)


### Features

* add gemini-3.6-flash and align tier naming with agy 1.1.5 ([#24](https://github.com/anthonyhaussman/opencode-agy-auth/issues/24)) ([bdfd9ee](https://github.com/anthonyhaussman/opencode-agy-auth/commit/bdfd9ee3361386bbdb0bded565370ff7ac196f0a))
* add gemini-3.7-flash model tiers and refresh models catalog ([#45](https://github.com/anthonyhaussman/opencode-agy-auth/issues/45)) ([3097d03](https://github.com/anthonyhaussman/opencode-agy-auth/commit/3097d03829b69b3e29263424aa1df5304d8d2c43))
* add OSC8 terminal hyperlinks and bump AGY_CLI_VERSION to 1.0.12 ([#12](https://github.com/anthonyhaussman/opencode-agy-auth/issues/12)) ([dc5a750](https://github.com/anthonyhaussman/opencode-agy-auth/commit/dc5a750bad49364ada198104c85fcc7bfdf9c88b))
* bootstrap opencode-agy-auth plugin v1.0.7 ([4a940f2](https://github.com/anthonyhaussman/opencode-agy-auth/commit/4a940f25519985df001625327da8dc93c1bcf3e7))
* bump SDK version to 1.0.8 and implement dynamic User-Agent caching ([#4](https://github.com/anthonyhaussman/opencode-agy-auth/issues/4)) ([1f2b9ab](https://github.com/anthonyhaussman/opencode-agy-auth/commit/1f2b9abec8b6445ab3f4d335b1348c694f1f5067))
* implement dynamic model cost resolver via models.dev API ([#28](https://github.com/anthonyhaussman/opencode-agy-auth/issues/28)) ([95f1ccf](https://github.com/anthonyhaussman/opencode-agy-auth/commit/95f1ccf5d580c3ace769be8a69811d914bbdde8f))
* **plugin:** add /agyquotasummary command and tool ([#8](https://github.com/anthonyhaussman/opencode-agy-auth/issues/8)) ([d446aaa](https://github.com/anthonyhaussman/opencode-agy-auth/commit/d446aaa718b8993226830e6fc9289e6e6d80aa47))
* **release:** automate releases with release-please ([#34](https://github.com/anthonyhaussman/opencode-agy-auth/issues/34)) ([4650dcf](https://github.com/anthonyhaussman/opencode-agy-auth/commit/4650dcff7977700becbece0d6a13127fbaa5fcd2))


### Bug Fixes

* **agy:** map gemini-3.5-flash tiers to live server ids ([#25](https://github.com/anthonyhaussman/opencode-agy-auth/issues/25)) ([109090b](https://github.com/anthonyhaussman/opencode-agy-auth/commit/109090b6c8269b8f2567414d5df5ed7c70999037))
* **agy:** override minimal variant to bypass M16 budget:0 rejection ([#32](https://github.com/anthonyhaussman/opencode-agy-auth/issues/32)) ([7ec23e5](https://github.com/anthonyhaussman/opencode-agy-auth/commit/7ec23e57c50a05cebed1aad0eeb8d7cfe6da07d5))
* **agy:** resolve Gemini 3.5 Flash silent stops and missing thought signatures ([#5](https://github.com/anthonyhaussman/opencode-agy-auth/issues/5)) ([c45b5c1](https://github.com/anthonyhaussman/opencode-agy-auth/commit/c45b5c13b7c6a09d05891679c0f2355f73ce4562))
* align model capabilities schema with OpenCode v2 root properties… ([#26](https://github.com/anthonyhaussman/opencode-agy-auth/issues/26)) ([ccd033a](https://github.com/anthonyhaussman/opencode-agy-auth/commit/ccd033a7a6079c6b4af3cae81c9ca66fb191e018))
* **auth:** retry loadCodeAssist on 429 via fetchWithRetry ([#17](https://github.com/anthonyhaussman/opencode-agy-auth/issues/17)) ([a0f6b99](https://github.com/anthonyhaussman/opencode-agy-auth/commit/a0f6b99484753c7369be51b3e4443a021f276942))
* change prepack script to use npm instead of pnpm ([0d4ae33](https://github.com/anthonyhaussman/opencode-agy-auth/commit/0d4ae3396a111f75f01d1325b0c016568429d64a))
* handle orphaned tool responses in sequence ([#7](https://github.com/anthonyhaussman/opencode-agy-auth/issues/7)) ([addd0bb](https://github.com/anthonyhaussman/opencode-agy-auth/commit/addd0bb542c64a1fb492a5ec69f42e67d67ac834))
* local plugin crash + add persistent state tracking, SHA-256 hashing, and cooldown disk persistence ([#10](https://github.com/anthonyhaussman/opencode-agy-auth/issues/10)) ([8003ba5](https://github.com/anthonyhaussman/opencode-agy-auth/commit/8003ba5b77edaa7e19d5e5277d2cbaba2fe4e3bd))
* **plugin:** add name and displayName to model variants for TUI footer visibility ([#3](https://github.com/anthonyhaussman/opencode-agy-auth/issues/3))` ([be8666f](https://github.com/anthonyhaussman/opencode-agy-auth/commit/be8666f52cdfc2b236cd502c7b413bff99d96387))
* **plugin:** prevent ReferenceError on global DOM constructors ([#2](https://github.com/anthonyhaussman/opencode-agy-auth/issues/2)) ([dcc1f68](https://github.com/anthonyhaussman/opencode-agy-auth/commit/dcc1f681c6049783ad49bee39ae4bacd4d64cb8f))
* remove medium tier from gemini-3.1-pro ([#14](https://github.com/anthonyhaussman/opencode-agy-auth/issues/14)) ([05082cd](https://github.com/anthonyhaussman/opencode-agy-auth/commit/05082cdc0a2455b1908feeb7d37973796805721c))
* **stream:** support multi-line SSE events in streaming transformer ([#9](https://github.com/anthonyhaussman/opencode-agy-auth/issues/9)) ([ab835cb](https://github.com/anthonyhaussman/opencode-agy-auth/commit/ab835cbfed36fa38f9aafcfe0338d3725023d6cf))
* **traffic:** retry 5xx on v1internal endpoints and suppress transient warnings ([#16](https://github.com/anthonyhaussman/opencode-agy-auth/issues/16)) ([eaab73d](https://github.com/anthonyhaussman/opencode-agy-auth/commit/eaab73dbfe983699f6217cf4643700154ae9d697))

## [1.1.11](https://github.com/anthonyhaussman/opencode-agy-auth/compare/1.1.11...1.1.11) (2026-08-10)


### Features

* add gemini-3.6-flash and align tier naming with agy 1.1.5 ([#24](https://github.com/anthonyhaussman/opencode-agy-auth/issues/24)) ([bdfd9ee](https://github.com/anthonyhaussman/opencode-agy-auth/commit/bdfd9ee3361386bbdb0bded565370ff7ac196f0a))
* add OSC8 terminal hyperlinks and bump AGY_CLI_VERSION to 1.0.12 ([#12](https://github.com/anthonyhaussman/opencode-agy-auth/issues/12)) ([dc5a750](https://github.com/anthonyhaussman/opencode-agy-auth/commit/dc5a750bad49364ada198104c85fcc7bfdf9c88b))
* bootstrap opencode-agy-auth plugin v1.0.7 ([4a940f2](https://github.com/anthonyhaussman/opencode-agy-auth/commit/4a940f25519985df001625327da8dc93c1bcf3e7))
* bump SDK version to 1.0.8 and implement dynamic User-Agent caching ([#4](https://github.com/anthonyhaussman/opencode-agy-auth/issues/4)) ([1f2b9ab](https://github.com/anthonyhaussman/opencode-agy-auth/commit/1f2b9abec8b6445ab3f4d335b1348c694f1f5067))
* implement dynamic model cost resolver via models.dev API ([#28](https://github.com/anthonyhaussman/opencode-agy-auth/issues/28)) ([95f1ccf](https://github.com/anthonyhaussman/opencode-agy-auth/commit/95f1ccf5d580c3ace769be8a69811d914bbdde8f))
* **plugin:** add /agyquotasummary command and tool ([#8](https://github.com/anthonyhaussman/opencode-agy-auth/issues/8)) ([d446aaa](https://github.com/anthonyhaussman/opencode-agy-auth/commit/d446aaa718b8993226830e6fc9289e6e6d80aa47))
* **release:** automate releases with release-please ([#34](https://github.com/anthonyhaussman/opencode-agy-auth/issues/34)) ([4650dcf](https://github.com/anthonyhaussman/opencode-agy-auth/commit/4650dcff7977700becbece0d6a13127fbaa5fcd2))


### Bug Fixes

* **agy:** map gemini-3.5-flash tiers to live server ids ([#25](https://github.com/anthonyhaussman/opencode-agy-auth/issues/25)) ([109090b](https://github.com/anthonyhaussman/opencode-agy-auth/commit/109090b6c8269b8f2567414d5df5ed7c70999037))
* **agy:** override minimal variant to bypass M16 budget:0 rejection ([#32](https://github.com/anthonyhaussman/opencode-agy-auth/issues/32)) ([7ec23e5](https://github.com/anthonyhaussman/opencode-agy-auth/commit/7ec23e57c50a05cebed1aad0eeb8d7cfe6da07d5))
* **agy:** resolve Gemini 3.5 Flash silent stops and missing thought signatures ([#5](https://github.com/anthonyhaussman/opencode-agy-auth/issues/5)) ([c45b5c1](https://github.com/anthonyhaussman/opencode-agy-auth/commit/c45b5c13b7c6a09d05891679c0f2355f73ce4562))
* align model capabilities schema with OpenCode v2 root properties… ([#26](https://github.com/anthonyhaussman/opencode-agy-auth/issues/26)) ([ccd033a](https://github.com/anthonyhaussman/opencode-agy-auth/commit/ccd033a7a6079c6b4af3cae81c9ca66fb191e018))
* **auth:** retry loadCodeAssist on 429 via fetchWithRetry ([#17](https://github.com/anthonyhaussman/opencode-agy-auth/issues/17)) ([a0f6b99](https://github.com/anthonyhaussman/opencode-agy-auth/commit/a0f6b99484753c7369be51b3e4443a021f276942))
* change prepack script to use npm instead of pnpm ([0d4ae33](https://github.com/anthonyhaussman/opencode-agy-auth/commit/0d4ae3396a111f75f01d1325b0c016568429d64a))
* handle orphaned tool responses in sequence ([#7](https://github.com/anthonyhaussman/opencode-agy-auth/issues/7)) ([addd0bb](https://github.com/anthonyhaussman/opencode-agy-auth/commit/addd0bb542c64a1fb492a5ec69f42e67d67ac834))
* local plugin crash + add persistent state tracking, SHA-256 hashing, and cooldown disk persistence ([#10](https://github.com/anthonyhaussman/opencode-agy-auth/issues/10)) ([8003ba5](https://github.com/anthonyhaussman/opencode-agy-auth/commit/8003ba5b77edaa7e19d5e5277d2cbaba2fe4e3bd))
* **plugin:** add name and displayName to model variants for TUI footer visibility ([#3](https://github.com/anthonyhaussman/opencode-agy-auth/issues/3))` ([be8666f](https://github.com/anthonyhaussman/opencode-agy-auth/commit/be8666f52cdfc2b236cd502c7b413bff99d96387))
* **plugin:** prevent ReferenceError on global DOM constructors ([#2](https://github.com/anthonyhaussman/opencode-agy-auth/issues/2)) ([dcc1f68](https://github.com/anthonyhaussman/opencode-agy-auth/commit/dcc1f681c6049783ad49bee39ae4bacd4d64cb8f))
* remove medium tier from gemini-3.1-pro ([#14](https://github.com/anthonyhaussman/opencode-agy-auth/issues/14)) ([05082cd](https://github.com/anthonyhaussman/opencode-agy-auth/commit/05082cdc0a2455b1908feeb7d37973796805721c))
* **stream:** support multi-line SSE events in streaming transformer ([#9](https://github.com/anthonyhaussman/opencode-agy-auth/issues/9)) ([ab835cb](https://github.com/anthonyhaussman/opencode-agy-auth/commit/ab835cbfed36fa38f9aafcfe0338d3725023d6cf))
* **traffic:** retry 5xx on v1internal endpoints and suppress transient warnings ([#16](https://github.com/anthonyhaussman/opencode-agy-auth/issues/16)) ([eaab73d](https://github.com/anthonyhaussman/opencode-agy-auth/commit/eaab73dbfe983699f6217cf4643700154ae9d697))
