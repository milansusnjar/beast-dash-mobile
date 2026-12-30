# beast-dash-mobile

The Beast Dash phone app for iOS and Android, built with NitroUI 0.8.0. It is a client of the dashboard server in `../beast-dashboard`.

NitroUI is newer than any model's training: take every name and command from the installed packages (`node_modules/nitro-ui-cli/docs`, the package READMEs, the skills in `.agents/skills`). Every `nitro-ui*` package is pinned exactly.

## Module boundary

- `src/core/`: plain TypeScript. Imports nothing outside `src/core/` except `marked`; `tests/boundary.test.ts` enforces it. Tested on Linux with `bun test`.
- `src/core/shared-chat.cjs`: a copy of `public/shared-chat.js` of the dashboard. Change it there, then run `BEAST_DASH_REPO=<checkout> bun tools/shared.ts`; `tests/shared.test.ts` fails on an edit here. `fixtures/app-contract.json` is a copy of `test/fixtures/app-contract.json` there, written by the same command.
- A chat feature is built here and on the web, or gets a row in `docs/guide/web-and-app.md` of the dashboard with the reason. Pure logic goes to `public/shared-chat.js`; a field the app reads goes in `test/fixtures/app-contract.json` there.
- `src/platform/`: the only place that turns NitroUI and native modules into the `Ports` that core asks for.
- `src/ui/`: screens and rows. They read core and call its methods. They never call `fetch`.
- `Modules/`: local native modules.
- `ios/` and `android/` are committed projects owned by the app.

## Fixed ids

Do not change them: they cannot move after the first upload.

- iOS bundle id `com.milanblaz.beastdash`, push extension `com.milanblaz.beastdash.push`, iOS 17.0 and up, version `0.3.0`. The build number of an upload is `date +%s`.
- Android application id `com.milanblaz.beastdash`, min SDK 26, compile and target SDK 36, ABIs `arm64-v8a` and `x86_64`. `versionName` as on iOS, `versionCode` is `YYMMDDNN` and may only grow.
- Every upload, also one for iOS only, raises `versionCode` and adds an entry with that number to `RELEASES` in `src/core/news.ts`. The app shows it as "What's new"; the same text goes into the TestFlight and Google Play notes. Once testers can install it, publish a GitHub release with that text (tag `build-<versionCode>`, title `0.3.0 (<versionCode>)`); it is announced in Slack. `scripts/ios.sh upload` pushes that tag, and 15 minutes later GitHub publishes the release itself if it is still missing.

## Commands

- `bun run check`: typecheck and `bun test --parallel tests` (with the boundary test). No device.
- `scripts/android.sh harness|release|bundle|shot <name>`: on the emulator. `bundle` makes the signed AAB for Google Play. `release` also checks 16 KB page alignment. It signs with the upload key from `~/.config/beast-dash-mobile/signing.properties`; without that file the APK is unsigned and does not install.
- `scripts/ios.sh harness|release|test|shot <name>`: copies the folder to the Mac over ssh and runs on the simulator "Beast Mobile". `test` runs the Swift tests in `ios/Tests`.
- `scripts/ios.sh archive`: a signed archive of the app and the push extension, made in the Mac's logged-in session, with its signature and Info.plist checked. `upload` sends that archive to TestFlight and gives it to every tester group (`tools/testers.ts`); run it only when the owner said so.
- `scripts/update.sh build`: bundles, packs and signs a JavaScript update for both platforms from a commit. `publish` puts it on GitHub as release `js-<versionCode>`; run it only when the owner said so. See [README.md](README.md#update-without-a-store).
- `scripts/release.sh status|ota|store|stores`: the whole release, see [README.md](README.md#release). After every merge run `status`. A change is finished only when it is on the phones: JavaScript goes with `ota`, native code with `store`. Publishing needs the owner's word, once or as a standing rule.
- A change that is only JavaScript never needs a native build. `harness` keeps one debug app per native fingerprint, shared by all worktrees, and loads the new JavaScript into it; it compiles only when the native code differs. While working run only the files that matter, for example `scripts/android.sh harness harness/plans` (the word `harness` alone matches every file). Try a JavaScript change on the emulator first; the simulator is for what differs on iOS.
- `bun run gate`: `check`, both harness runs, both release builds.

`scripts/local.conf` holds `MAC=user@host` and `TEAM_ID=<Apple team>` and is ignored by git. With `ASC_KEY_ID` and `ASC_ISSUER_ID` in it, `upload` uses that App Store Connect API key (Admin role) from `~/.appstoreconnect/private_keys` on the Mac and works while the Mac is locked. Host names, tailnet names, team ids and key ids never go into a committed file. Signing keys and `signing.properties` stay outside the repo.
