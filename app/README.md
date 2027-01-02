# The phone and iPad app

A practice build: the whole app on its own store, with two practice units to do a workout on. It
cannot connect to a real unit while `real-units.json` says `off`, and every build does.

In development a made-up year of training can take the store's place: start the browser build with
`?store=made-up`, or the phone's with `EXPO_PUBLIC_STORE=made-up`. It has no workout to do.

**It does not draw on a phone or in the simulator yet.** titan's icons are web drawings until its
next release, and the frame has three of them. The browser build works.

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
- [ ] **Today** is large, bold and off-white, in Space Grotesk. Its letters are wide and geometric,
      like the heading in `photos/today-iphone.png` (see below).
- [ ] An iPhone has Today, Program and Progress along the bottom. An iPad has them down the left.
- [ ] `xcrun simctl openurl booted practice-workout://program` opens Program.
- [ ] The clock and battery at the top are white.
- [ ] No Bluetooth question appears.
- [ ] Turn it sideways (**Device > Rotate Left**). Nothing is under the notch.

If the text is black, or in the plain system font, the theme or the fonts did not
load. Report that with a screenshot, and the first red line from the terminal if there is one.

**4. Try the release build,** which runs the compiled bundle as a real install does:

```bash
npm run ios -- --configuration Release
```

Check the same list. The `ios/` folder these commands make is not committed, and is safe to delete.

## Work on it

These run on any computer:

| Command                    | What it does                                                         |
| -------------------------- | -------------------------------------------------------------------- |
| `npm test`                 | Tests, drawn with native parts                                       |
| `npm run typecheck`        | Types                                                                |
| `npm run lint`             | Lint, with the repository's confidentiality rule                     |
| `npm run format`           | Formats the files                                                    |
| `npm run bundle`           | Builds for iOS, compiled for the phone, and the browser              |
| `npm run check:shared`     | Bundles a shared screen and checks it has one React                  |
| `npm run check:real-units` | Checks that real units are off in every build, after bundle          |
| `npm run check:store`      | The store, whole workouts and sync on the app's SQLite, in a browser |
| `npm run check:workout`    | A whole workout on practice units and a restart, after bundle        |
| `npm run photograph`       | Pictures of the browser build in `photos/`, after bundle             |

`photograph`, `check:workout` and `check:store` need a browser once: `npx playwright-core install chromium`. None of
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

Practice units and real ones have a database each, and a build cannot open the other's. What is lifted on
practice units never reaches the plan for the real ones. Any other value counts as `off`. Release is there at every level, and a guided load at none. The level
is in the log when the app starts.

For a bench visit, change the value on that Mac, build, and do not commit it. `npm run check:real-units`
then fails, as it should.

## Sync

`sync/` joins `../src/sync` to the phone: the key is in the phone's own key store, and requests go through
`expo/fetch`, which can refuse a redirect. Sync is off until the app is paired with a server, and nothing
starts it yet. Practice units do not sync. It stops when you leave the app, and it never runs during a
workout.

Its page is `screens/sync/`, opened from the last row of Progress. Until the app runs its engine, the page
shows a made-up sync that asks no server: every code works but `WRONG`. In a browser, the local storage
entry `made-up-sync` picks the state it starts in, by a name from `made-up-sync.ts`.

Only a Mac can show these, once the page uses the real sync and you have a server to pair with. They need
a new build (`npm run ios`), because the key store is native code:

- [ ] A server that answers with a redirect gets "No sync server answered", and the computer it points to
      gets no request. So far this was only read in Expo's source.
- [ ] After pairing, closing and opening the app keeps it paired.
- [ ] Deleting the app and installing it again leaves it unpaired.
- [ ] Leaving the app in the middle of a sync and coming back finishes it, with no error.

## How shared code works

- The app imports `../src` by path. It is not an npm workspace and has its own lockfile.
- When shared code imports a file from `src/host/`, the app gets the file of the same name in `host/`.
  One that is missing stops the build.
- Any package that shared code imports comes from `app/node_modules`, never the root's. The rules
  are in `bundler/`. If one is missing, the error says to add it to `app/package.json`.
- A package in both `package.json` files needs the same range and the same locked version.
  `test/shared-versions.test.ts` checks this and lists the few that differ on purpose.
- Titan is compiled from its source on both iOS and the web.
