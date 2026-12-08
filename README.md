# Photonics DMX - Stage Lights for YARG, Rock Band 3 (Enhanced), and Music Visualization

<img width="1280" height="720" alt="dmx-loop" src="https://github.com/user-attachments/assets/e6b30f19-f74c-4ade-9a56-b6df8f36fbd6" />

<img width="3052" height="2378" alt="dmx-preview-v080" src="https://github.com/user-attachments/assets/d292247f-e21e-45c1-b984-fd7b86a37e46" />

Photonics is a purpose built DMX light sequencer / controller for use with YARG, Rock Band 3 Enhanced, or as a music visualizer. It uses in-game lighting data, or audio analysis, to drive DMX lights in time to the music.

It comes with a library of built-in lighting cues to create as close to a plug-and-play DMX experience as possible.
For power users, there is also a cue editor for creating your own lighting effects.

If you're interested in using DMX lights, but don't want to create all the lighting cues yourself in applications
like LightJams or QLC+, and want something larger and more powerful than the Rock Band Stage Kit, it could be the solution for you!

For more information or the Quickstart guide, please visit the project site: [Photonics.rocks](https://photonics.rocks)

If you have questions, feel free to reach out in our [Discord Server](https://discord.gg/2Vyqc2hYcK).

## What Will I Need To Use It?

To get a basic kit up-and-running, you'll need about $100 worth of gear! Please see the [DMX Buyers Guide](https://photonics.rocks/docs/hardware-prerequisites-dmx-buyers-guide/) for the details.

## DMX Output

Photonics supports DMX output over sACN, ArtNet, Enttec Pro USB, OpenDMX (FTDI). There's also a live 2D & 3D DMX preview in the app.

If you don't have the hardware already, we recommend you look at sACN network adapters over USB based solutions.

New to DMX? See our [Understanding DMX Basics](https://photonics.rocks/docs/understanding-dmx-basics/) guide for an intro.

## Before You Begin…

If this is your first foray into real-world lighting for rhythm games, and you primarily use YARG, you may want to first take a look at the [YALCY](https://github.com/YARC-Official/YALCY) project.

YALCY is Yet Another Lighting Controller for YARG, and is the official way of integrating lighting effects with YARG.
When used with the [FatsCo Light Show and Strobe Light](https://fatsco.tech/), you get a show very similar to the original Rock Band Stage Kit.

If you're ready to move up to larger, theatre style stage lighting, then read on!

## Downloading and Playing

Grab the release for your OS and install. For YARG you can run Photonics on the same computer as YARG.

Please take a look at the [Quickstart Guide](https://photonics.rocks/docs/photonics-quick-start-guide/) for instructions on getting up and running.

### Installing on Windows

If the first time you run Photonics on your PC it shows you an error:

> Microsoft Defender SmartScreen prevented an unrecognized app from starting. Running this app might put your PC at risk.

This is Windows blocking the app because it's not signed. To install, click `More info` and then `Run anyway`.

### Installing on Mac

If the first time you run Photonics your Mac shows you an error saying:

> Apple could not verify "Photonics" is free of malware that may harm your Mac or compromise your privacy.

or

> "Photonics" is damaged and can't be opened. You should move it to the Trash.

This is Gatekeeper blocking the app because it's not signed with an Apple Developer certificate. To bypass this warning you need to open your terminal and run: `xattr -r -d com.apple.quarantine /Applications/Photonics.app`

## Setting Up Your Lights

For detailed instructions on setting up your lights, please see the [Adding Your Lights](https://photonics.rocks/docs/photonics-quick-start-guide/#Adding-Your-Lights) section in the guide.

Most lights are basic RGB, Red / Green / Blue. If your lights have extra colour channels such as White or Amber, you can add a basic RGB light then add the extra channels in the light's template under `DMX Setup > Light Templates`.

Pick the layout that matches how your lights are mounted under `DMX Setup > Light Layout`. The `Stacked` layout is for lights on a truss or T-bar where some fire up and others fire down. On your first run, check that the layout matches your real lights.

The only time a mismatch between the light layout and your real lights can become an issue is with moving heads: inverted (down-firing) lights need to interpret the motion data differently than up-firing. If this is not accounted for, your lights may aim right when you expect them to aim left, etc.

If you have regular, non-moving PAR or spot style lights, these will only look incorrect in the 3D preview if not set up correctly.

### DMX Accessories

Photonics supports DMX accessories such as fog machines, hazers, cold spark machines, flames, silk simulated flames, etc. You can refer to the [DMX Accessories](https://photonics.rocks/docs/photonics-quick-start-guide/#DMX-Accessories) section of the guide for more details. These can be triggered by in-game cues, events, or manually by keypress.

You can also use this section if you have unusual lights that Photonics doesn't directly support, such as spinners: you could use a specific cue, like Big Rock Ending, to turn on the spinner channels causing the lights to spin while this cue is active.

## Playing YARG vs. Rock Band 3 (Enhanced)

How Photonics works is a bit different between the games:

### YARG:

Uses the same YARG UDP data stream and cue triggers as YALCY. You will need to enable the `UDP Data Stream` in `Settings > All Settings > Experimental`. See [Playing YARG](https://photonics.rocks/docs/playing-yarg/) for more on setting up YARG.

YARG supports multiple groups of cues (the visual effects): the `Stage Kit` group mimics the original Stage Kit effects. Additional cue groups provide alternative interpretations of these cues. They're inspired by, but do not match, the original Stage Kit. This provides greater variation in your light shows as you play. If you're a purist, you can enable `Stage Kit Mode` to restrict Photonics to the SK style lighting cues instead.

You can enable/disable the individual cue groups and cues you like. In Advanced Mode you can also set a probability for how often each group plays.

### Rock Band 3:

You will need to be running [Rock Band 3 Enhanced](https://rb3e.rbenhanced.rocks/) to use Photonics. Stock RB3 does not send the necessary lighting data over the network.

Before you start playing, you will need to edit the `rb3e.ini` configuration file to enable lighting data over the network.

Unlike YARG, RB3E specifies the specific colours of each of the LEDs found on the original Stage Kit rather than lighting cue names. Photonics runs RB3E in one of two modes:

- `Cue` mode, the default, uses Photonics' RB3 lighting cues, which go beyond the original Stage Kit look. The SK LED's state act as cue triggers / modifiers.
- `Direct (Stage Kit)` mode maps this data against the available DMX lights in your rig, using colour blending when two or more Stage Kit colour banks enable the same LED. E.g. Green 1 and Blue 1 on the Stage Kit will become Cyan on DMX Light 1.

You can also edit the RB3 cues or write your own in the Cue Editor.

Please see [Playing RB3](https://photonics.rocks/docs/playing-rock-band-3-enhanced/) for more information.

## Music Visualization

Photonics includes audio-reactive cues, acting as a visualizer for music coming from any audio source. This feature is aimed towards visualizing for rhythm games not directly supported (eg. Clone Hero, Frets on Fire, etc), but can also be used as a general purpose music visualizer.

Audio lighting, moving heads and the Cue Editor are in Advanced Mode. Turn it on under `Preferences > Advanced`.

There are two primary audio modes: `Manual` and `Game Mode`. Manual will only run the specific lighting cue you select, good if you just want a specific cue running while listening to music. Game will automatically select different cues and change them on the beat. No two play-throughs are exactly the same!

## DMX Lighting Fixture Support

Photonics supports DMX lights that use discrete colour channels, such as common RGB PAR lights. Lights with additional colour channels, such as White, Amber, etc, are also supported! You can even add multiple channels for the same colour should your fixture have more than one colour element. For the White channel specifically, you have a choice of setting this to be used in combination with the RGB channels for white (producing the brightest white), or independently (producing a less bright, but as accurate-to-your-fixture white as possible).

You can also use lights with unusual channel configurations, eg. lights with no Master Dimmer or lights that have multiple dimmers!

**Gobo / colour wheel based lights are NOT supported.**

### Moving Head Support

Photonics also supports moving head lights, specifically those that provide pan and tilt capabilities. These add an extra dimension to the light show!

### Got a Funky DMX Fixture?

There is an almost infinite number of variations and unusual DMX lights. While Photonics won't support all of their possible features directly, they are almost always still usable with Photonics. They may look a little different, but still create an enjoyable light show.

Moving Heads that spin in circles will be the most challenging to implement. You can either use them without motion as regular lights, or allocate a Fixed Value channel that lets you assign a static DMX value to be sent. You can use this to assign a slow rotation to your light (for example). This would cause the light to spin indefinitely while Photonics is running.

## Cue Editor

<img width="4224" height="2750" alt="cue-editor" src="https://github.com/user-attachments/assets/02e09126-9662-4303-a3fd-313d3902d1f8" />

Create your own cues for YARG, Rock Band 3, or Music Visualization. Photonics includes a powerful node-based cue editor.
Please see our [Discord Server](https://discord.gg/2Vyqc2hYcK) or [Photonics.rocks](https://photonics.rocks/docs/table-of-contents/#The-Cue-Editor) for more information on how to use this feature.

## Status

Photonics is in Beta. If you run into a bug, please [report it on GitHub](https://github.com/NullCarrierNC/photonics-dmx/issues/new) or let us know on [Discord](https://discord.gg/2Vyqc2hYcK).

See the [Project Status](https://photonics.rocks/project-status/) for more details.

## License

Photonics is licensed under the [GPLv3](https://www.gnu.org/licenses/gpl-3.0.en.html) (or later). See the LICENSE file for details.

### External Licenses

Some libraries/assets that are packaged with the source code have licenses that must be included.

| Link                                                                          | License            | Use                                  |
| ----------------------------------------------------------------------------- | ------------------ | ------------------------------------ |
| [dmx-ts](https://github.com/node-dmx/dmx-ts)                                  | MIT license        | ArtNet and Enttec Pro USB Support    |
| [sacn](https://github.com/k-yle/sACN)                                         | Apache 2.0 license | sACN DMX over network                |
| [enttec-open-dmx-usb](https://github.com/moritzruth/node-enttec-open-dmx-usb) | MIT license        | OpenDMX (FTDI) USB output            |
| [@electron-toolkit/utils](https://github.com/alex8088/electron-toolkit)       | MIT license        | Electron utilities                   |
| [react](https://github.com/facebook/react)                                    | MIT license        | UI framework                         |
| [react-dom](https://github.com/facebook/react)                                | MIT license        | UI rendering                         |
| [jotai](https://github.com/pmndrs/jotai)                                      | MIT license        | State Management                     |
| [reactflow](https://github.com/xyflow/xyflow)                                 | MIT license        | Node-based cue editor UI             |
| [react-resizable-panels](https://github.com/bvaughn/react-resizable-panels)   | MIT license        | Resizable editor panels              |
| [@dnd-kit](https://github.com/clauderic/dnd-kit)                              | MIT license        | Drag and drop ordering               |
| [CodeMirror](https://github.com/codemirror/dev)                               | MIT license        | JSON editing in the cue editor       |
| [three](https://github.com/mrdoob/three.js)                                   | MIT license        | 3D DMX preview rendering             |
| [@react-three/fiber](https://github.com/pmndrs/react-three-fiber)             | MIT license        | React renderer for three.js          |
| [@react-three/drei](https://github.com/pmndrs/drei)                           | MIT license        | 3D preview helpers                   |
| [@react-three/postprocessing](https://github.com/pmndrs/react-postprocessing) | MIT license        | 3D preview post-processing           |
| [postprocessing](https://github.com/pmndrs/postprocessing)                    | Zlib license       | 3D preview post-processing effects   |
| [ajv](https://github.com/ajv-validator/ajv)                                   | MIT license        | JSON schema validation for node cues |
| [ajv-formats](https://github.com/ajv-validator/ajv-formats)                   | MIT license        | AJV format extensions                |
| [chokidar](https://github.com/paulmillr/chokidar)                             | MIT license        | File watching for cue hot-reload     |
| [react-icons](https://github.com/react-icons/react-icons)                     | MIT license        | UI Icons                             |
| [fast-deep-equal](https://github.com/epoberezkin/fast-deep-equal)             | MIT license        | Deep equality checks                 |
| [semver](https://github.com/npm/node-semver)                                  | ISC license        | Version checks for in-app notices    |

## Building it Yourself

Photonics is built with [Electron-Vite](https://electron-vite.org/).

To build it yourself, clone the Git repo at: [https://github.com/NullCarrierNC/photonics-dmx.git](https://github.com/NullCarrierNC/photonics-dmx.git)

### Install

```bash
$ npm install
```

### Development

```bash
$ npm run dev
```

Electron no longer downloads its binary during `npm install`, so the first `npm run dev` fetches it (roughly 110 MB). Later runs skip the download.

### Build

```bash
# For windows
$ npm run build:win

# For macOS
$ npm run build:mac

# For Linux (AppImage and deb)
$ npm run build:linux
```

### Lint and Type Check

```bash
$ npm run lint
# CI uses read-only lint (no --fix)
$ npm run lint:check
$ npm run typecheck
# Prettier formatting, also enforced in CI
$ npm run format:check
```

### Running Tests

```bash
# Run all tests
$ npm test

# Run tests in watch mode (automatically re-run tests when code changes)
$ npm run test:watch

# Run tests with code coverage
$ npm run test:coverage
```
