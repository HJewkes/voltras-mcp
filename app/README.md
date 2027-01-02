# The phone and iPad app

An empty app for now. It opens on one screen that says it is a practice build. It cannot connect to a
unit: the Bluetooth code is in `bluetooth/`, and no screen uses it yet.

## See it in the iPhone simulator

You need a Mac with:

- Xcode 26.4 or later, opened once so it can finish installing, with an iOS simulator
  (**Xcode > Settings > Components**)
- Node 22.13 or later
- CocoaPods (`brew install cocoapods`)

You do not need an Apple account or a device.

**1. Install.** From the repository's own folder:

```bash
cd app
npm ci
```

**2. Build and open it.** The first build is the slow one.

```bash
npm run ios
```

The simulator opens by itself. To pick another one, such as an iPad, run
`npm run ios -- --device` and choose from the list.

**3. Look for these:**

- [ ] The app opens and stays open, with no red error screen.
- [ ] The background is near black and fills the whole screen.
- [ ] **Practice build** is large, bold and off-white, in Space Grotesk. Its letters are wide and
      geometric, like the heading in `photos/iphone.png` (see below).
- [ ] The line under it is smaller and grey, in Nunito Sans, which has rounded ends.
- [ ] The clock and battery at the top are white.
- [ ] No Bluetooth question appears.
- [ ] Turn it sideways (**Device > Rotate Left**). The text stays in the middle.

If the text is black, or both lines are in the plain system font, the theme or the fonts did not
load. Report that with a screenshot, and the first red line from the terminal if there is one.

**4. Try the release build,** which runs the compiled bundle as a real install does:

```bash
npm run ios -- --configuration Release
```

Check the same list. The `ios/` folder these commands make is not committed, and is safe to delete.

## Work on it

These run on any computer:

| Command                    | What it does                                                   |
| -------------------------- | -------------------------------------------------------------- |
| `npm test`                 | Tests, drawn with native parts                                 |
| `npm run typecheck`        | Types                                                          |
| `npm run lint`             | Lint, with the repository's confidentiality rule               |
| `npm run format`           | Formats the files                                              |
| `npm run bundle`           | Builds for iOS, compiled for the phone, and the browser        |
| `npm run check:shared`     | Bundles a shared screen and checks it has one React            |
| `npm run check:real-units` | Checks that real units are off in every build, after bundle    |
| `npm run check:store`      | The store and whole workouts on the app's SQLite, in a browser |
| `npm run photograph`       | Pictures of the browser build in `photos/`, after bundle       |

`photograph` and `check:store` need a browser once: `npx playwright-core install chromium`. None of
these shows that the app runs on a phone.

Run `bundle`, `check:shared`, `check:real-units` and `check:store` one after the other. NativeWind keeps one
styles file per platform, and builds at the same time overwrite it.

## The engine

`runtime/` starts and stops what `../src` does on the server with no screen.
`startRuntime` opens the database and connects nothing. `stopRuntime` saves an open set, ends the links
and closes the database; the workout stays open in it. `check:store` runs a whole workout this way, with
a restart halfway. It gives the engine's state, the units (`units.ts`) and what became of them when the
app was left (`leaving.ts`). A sync joins through `RuntimeSync`.

## Real units

`real-units.json` is the switch, and it says `off`. It is read as the app is built. No setting, link or
environment variable changes it, and CI fails on any other committed value.

| Level     | Units    | What the app can do                                          |
| --------- | -------- | ------------------------------------------------------------ |
| `off`     | Practice | Everything, on two made-up units. No Bluetooth library in it |
| `workout` | Real     | Connect, start, next, skip, end and release. No load buttons |
| `load`    | Real     | The same, and the planned load and one step up or down       |

The made-up units are in `runtime/practice-units.ts`. They lift when `runtime.practice.doSet(reps)` says
so, and a build with real units on does not hold them. Sides and left-out units are saved apart for each
kind. A screen that says which units are in use shows `UNIT_CONTROLS.label`.

Any other value counts as `off`. Release is there at every level, and a guided load at none. The level
is in the log when the app starts.

For a bench visit, change the value on that Mac, build, and do not commit it. `npm run check:real-units`
then fails, as it should.

## How shared code works

- The app imports `../src` by path. It is not an npm workspace and has its own lockfile.
- When shared code imports a file from `src/host/`, the app gets the file of the same name in `host/`.
  One that is missing stops the build.
- Any package that shared code imports comes from `app/node_modules`, never the root's. The rules
  are in `bundler/`. If one is missing, the error says to add it to `app/package.json`.
- A package in both `package.json` files needs the same range and the same locked version.
  `test/shared-versions.test.ts` checks this and lists the few that differ on purpose.
- Titan is compiled from its source on both iOS and the web.
