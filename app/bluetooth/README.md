# Bluetooth

The only folder that uses `react-native-ble-plx`. A test fails if another one does. No screen uses
it yet, and it has only run against a fake library: **never with a real unit, a phone or a
simulator.**

`createUnitManager()` gives the SDK's manager on the app's own host.

- **One library manager** serves every unit. Bluetooth starts, and iOS asks for permission, at the
  first scan or connection.
- **Nothing connects by itself.** The SDK's own phone adapter does, when the app returns to the
  front, so it is not used.
- **A write has 8 seconds**, as on the Mac. After that the link is closed, the write fails and says
  the unit may still be loaded, and queued writes never go out.
- **A connection has 15 seconds.** iOS itself never gives up, so an old tap could connect much later.
- **A link that ends without being asked to is `lost`,** and stays so. It says nothing about the
  load. The SDK then gives the motor state as `unknown`.

## What the library does on iOS

Read on 2027-01-01: version 3.5.1, its wiki, and the source of its iOS half, MultiplatformBleAdapter.
The wiki itself says it may be out of date.

| Topic                | What it says                                                                                                                    | What we do                                                         |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Two units            | Several connections at once are possible. All go through one manager, and every event names its unit                            | Keep one link object per unit                                      |
| Lost link            | The disconnect event never gives a reason on iOS, not even for a requested disconnect                                           | The link remembers whether we asked                                |
| Bluetooth turned off | Each connected unit gets the same disconnect event                                                                              | The links become `lost`                                            |
| Leaving the app      | Without the `bluetooth-central` background mode, Bluetooth work stops soon after and events wait until the app returns          | The mode is not set                                                |
| App closed by iOS    | Connections are lost, unless state restoration is on. That keeps them and can start the app again                               | Restoration is off, as it would bring back links nobody tapped for |
| Setup                | The library's Expo plugin fails on newer Expo versions ([#1339](https://github.com/dotintent/react-native-ble-plx/issues/1339)) | The permission text is in `app.json`, without the plugin           |

**A known crash to rule out first.** On React Native's new architecture, release builds for iOS can
crash as the library starts ([#1278](https://github.com/dotintent/react-native-ble-plx/issues/1278),
still open). People there fix it with a small patch to the library. 3.5.1 does not include it, and we
have not tested whether React Native 0.88 still needs it.

## Before the bench visit, on a Mac

- [ ] The app builds for iOS with the library in it.
- [ ] A **release** build on a real iPad starts Bluetooth without closing. If it closes, see #1278.

## At the bench, with nothing attached

Start with one unit, then two.

- [ ] The permission question shows our text, once, and only after a tap. Refusing it gives a plain
      message.
- [ ] The search lists both units and nothing else.
- [ ] Both units stay connected for the length of a session. A change to one never reaches the other.
- [ ] Turn one unit off. It is shown as lost, the other stays, and nothing says "unloaded".
- [ ] Turn that unit on again and wait two minutes. It does not connect until someone taps.
- [ ] Turn the iPad's Bluetooth off, then on. Both units are shown as lost, and neither comes back
      alone.
- [ ] Leave the app for 10 seconds, 2 minutes and 10 minutes, and lock the screen. Write down whether
      the links survive and what the app shows on return.
- [ ] Leave the app just after changing a setting. The timer stops while the app is away, so the write
      may be reported as failed although the unit took it. Write down which one happens.
- [ ] Close the app from the app switcher. Write down whether the units notice, and how soon they can
      be found again.
- [ ] Connect to a unit that is switched off. It gives up after 15 seconds, and does not connect when
      the unit is switched on later.
- [ ] Write down the slowest write seen. 8 seconds is a reasoned limit, not a measured one.
- [ ] Write down each unit's id on the iPad and on the Mac. We expect them to differ.
