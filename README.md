<h1 align="center">Infinite Mandelbrot</h1>

<p align="center">
  <b>Fall into the edge of the Mandelbrot set. It has no bottom.</b><br>
  A real-time deep-zoom explorer for Windows, Linux and the browser.
</p>

<p align="center">
  <a href="#infinity">Infinity</a> &nbsp;·&nbsp;
  <a href="#ten-wonders">Ten wonders</a> &nbsp;·&nbsp;
  <a href="#what-you-can-do">What you can do</a> &nbsp;·&nbsp;
  <a href="#is-it-real">Is it real?</a> &nbsp;·&nbsp;
  <a href="#how-it-works">How it works</a> &nbsp;·&nbsp;
  <a href="#get-it">Get it</a> &nbsp;·&nbsp;
  <a href="#keys">Keys</a> &nbsp;·&nbsp;
  <a href="#build-it-yourself">Build it</a>
</p>

<p align="center">
  <img src="docs/pictures/dive.webp" width="100%" alt="Animation: the camera falls from the whole Mandelbrot set into Seahorse Valley, past violet lace and golden spirals, and comes to rest at a small copy of the whole set.">
</p>
<p align="center">
  <sub>Filmed with the app, magnification added. The fall ends at a complete copy of the set, 460,000 times smaller than the one it started from. From there it could begin again.</sub>
</p>

Take a point *c*, start with *z* = 0, and keep replacing *z* by *z*² + *c*. If the numbers stay small for ever, the point belongs to the Mandelbrot set and is black. If they run away, its colour shows how soon. That one line of mathematics has an edge with new detail at every magnification, and this app lets you fly into it: by hand, or on a dive that goes on by itself.

## Infinity

<p align="center">
  <a href="docs/pictures/infinity.webp"><img src="docs/pictures/infinity.webp" width="100%" alt="A glowing figure of eight lying on its side, like the sign for infinity: golden outline, violet spirals along the rim, blue rays all around, and a smaller one of its kind in the middle."></a>
</p>

At a magnification of **10<sup>2026</sup>** the set writes ∞. If this picture fills your screen, the whole set is more than 10<sup>1998</sup> times as wide as the observable universe.

The place was not found by flying around. It was constructed. Next to a small copy of the set, its surroundings appear a second time, transformed by the square root, and the square root of a ring through the centre is a lemniscate: the sign for infinity. So the search was for the right ring, and then for a copy deep enough to see it. The address has more than 4,000 digits and was computed for this collection. Nobody comes across that by chance. [How the place was found](docs/ARCHITECTURE.md#the-unreached-place)

## Ten wonders

Each of them is special for a reason of its own. In the app they are one click away, under **Places**.

<table>
  <tr>
    <td width="50%" valign="top"><img src="docs/pictures/edge-of-chaos.webp" width="100%" alt="A chain of black discs, each smaller than the last, running into blue and golden branches."><br><b>Edge of Chaos</b> · 6,352×<br>Discs shrink by 4.669 each time. Where they end, chaos begins.</td>
    <td width="50%" valign="top"><img src="docs/pictures/sunflower.webp" width="100%" alt="A violet centre from which 21 spiral arms of pink and golden florets turn outwards."><br><b>Sunflower</b> · 7,296×<br>21 arms in steps of nearly the golden angle, as in a real sunflower.</td>
  </tr>
  <tr>
    <td valign="top"><img src="docs/pictures/snowflake.webp" width="100%" alt="Six golden arms with small side branches meet in one point, like a snow crystal."><br><b>Snowflake</b> · 100,000×<br>Six arms like a snow crystal: a crossing of three branches, doubled.</td>
    <td valign="top"><img src="docs/pictures/blue-pearl.webp" width="100%" alt="A blue oval filled with bright pearls, set into a golden star with long thin rays."><br><b>Blue Pearl</b> · 10<sup>8</sup><br>A blue world in a golden star. Zoom in four times: its pearls are spirals.</td>
  </tr>
  <tr>
    <td valign="top"><img src="docs/pictures/butterfly.webp" width="100%" alt="Four golden wings with curled violet edges, perfectly symmetrical around a cross."><br><b>Butterfly</b> · 10<sup>9</sup><br>It sits on the one line where the set mirrors itself exactly.</td>
    <td valign="top"><img src="docs/pictures/phoenix.webp" width="100%" alt="Golden and violet feathers curl around a common centre against dark blue."><br><b>Phoenix</b> · 10<sup>27</sup><br>Feathers of fire: every curl ends in a smaller one.</td>
  </tr>
  <tr>
    <td valign="top"><img src="docs/pictures/night-garden.webp" width="100%" alt="Dark blue leaves with fine veins between bands of golden and violet lace."><br><b>Night Garden</b> · 10<sup>29</sup><br>Dark leaves with fine veins, fenced in by golden lace.</td>
    <td valign="top"><img src="docs/pictures/fireworks.webp" width="100%" alt="Golden bursts like palm fronds surround a small sun, on black and blue."><br><b>Fireworks</b> · 10<sup>46</sup><br>Palms of light around a golden sun, stopped in mid-air.</td>
  </tr>
  <tr>
    <td valign="top"><img src="docs/pictures/binary-star.webp" width="100%" alt="Two golden suns with star-shaped cores inside one glowing shell, joined by a bright bridge."><br><b>Binary Star</b> · 10<sup>83</sup><br>Two suns in one shell, joined by a bridge of light.</td>
    <td valign="top"><img src="docs/pictures/nerve-cell.webp" width="100%" alt="A golden cell body with long branching threads that end in small tufts, like a neuron."><br><b>Nerve Cell</b> · 10<sup>90</sup><br>It looks like a neuron, but nobody drew it: this is <i>z</i>² + <i>c</i>.</td>
  </tr>
</table>

<details>
<summary><b>And the atlas: 28 more places, from 60× to 10<sup>1006</sup></b></summary>
<br>

<table>
  <tr>
    <td width="25%" align="center" valign="top"><img src="src/app/atlas/1.webp" width="100%" alt="A small black copy of the set with golden lightning around it."><br><sub><b>On the Needle</b><br>60×</sub></td>
    <td width="25%" align="center" valign="top"><img src="src/app/atlas/2.webp" width="100%" alt="Golden trunks and spirals along a black edge."><br><sub><b>Elephant Valley</b><br>200×</sub></td>
    <td width="25%" align="center" valign="top"><img src="src/app/atlas/3.webp" width="100%" alt="Spirals shaped like seahorses between two black discs."><br><sub><b>Seahorse Valley</b><br>250×</sub></td>
    <td width="25%" align="center" valign="top"><img src="src/app/atlas/4.webp" width="100%" alt="A star of many golden and violet arms."><br><sub><b>Starfish</b><br>600×</sub></td>
  </tr>
  <tr>
    <td width="25%" align="center" valign="top"><img src="src/app/atlas/5.webp" width="100%" alt="A blue spiral inside a violet and golden rim."><br><sub><b>Triple Spiral</b><br>3,000×</sub></td>
    <td width="25%" align="center" valign="top"><img src="src/app/atlas/6.webp" width="100%" alt="Golden leaves and fine blue threads beside black discs."><br><sub><b>Needle Narrows</b><br>10<sup>4</sup></sub></td>
    <td width="25%" align="center" valign="top"><img src="src/app/atlas/7.webp" width="100%" alt="A thin violet chain that ends in curls, on dark blue."><br><sub><b>Seahorse Tail</b><br>10<sup>4</sup></sub></td>
    <td width="25%" align="center" valign="top"><img src="src/app/atlas/8.webp" width="100%" alt="A wide golden spiral with a violet heart."><br><sub><b>Golden Spiral</b><br>10<sup>5</sup></sub></td>
  </tr>
  <tr>
    <td width="25%" align="center" valign="top"><img src="src/app/atlas/9.webp" width="100%" alt="A black copy of the set among golden spirals."><br><sub><b>Spiral Copy</b><br>10<sup>5</sup></sub></td>
    <td width="25%" align="center" valign="top"><img src="src/app/atlas/10.webp" width="100%" alt="Lightning in blue and gold."><br><sub><b>Lightning</b><br>10<sup>7</sup></sub></td>
    <td width="25%" align="center" valign="top"><img src="src/app/atlas/11.webp" width="100%" alt="A bright blue lozenge with two white spirals in a violet and golden frame."><br><sub><b>Satellite</b><br>10<sup>10</sup></sub></td>
    <td width="25%" align="center" valign="top"><img src="src/app/atlas/12.webp" width="100%" alt="Two violet eddies in golden lace."><br><sub><b>Twin Eddies</b><br>10<sup>22</sup></sub></td>
  </tr>
  <tr>
    <td width="25%" align="center" valign="top"><img src="src/app/atlas/13.webp" width="100%" alt="A bridge of violet and golden lace over black."><br><sub><b>Lace Bridge</b><br>10<sup>27</sup></sub></td>
    <td width="25%" align="center" valign="top"><img src="src/app/atlas/14.webp" width="100%" alt="A square violet courtyard with four arms."><br><sub><b>The Courtyard</b><br>10<sup>31</sup></sub></td>
    <td width="25%" align="center" valign="top"><img src="src/app/atlas/15.webp" width="100%" alt="A winding band of gold and violet."><br><sub><b>Winding Stair</b><br>10<sup>35</sup></sub></td>
    <td width="25%" align="center" valign="top"><img src="src/app/atlas/16.webp" width="100%" alt="A square violet medallion with a blue heart."><br><sub><b>The Medallion</b><br>10<sup>44</sup></sub></td>
  </tr>
  <tr>
    <td width="25%" align="center" valign="top"><img src="src/app/atlas/17.webp" width="100%" alt="A golden sun of coral branches."><br><sub><b>Coral Sun</b><br>10<sup>50</sup></sub></td>
    <td width="25%" align="center" valign="top"><img src="src/app/atlas/18.webp" width="100%" alt="A violet crest with a wheel in the middle."><br><sub><b>Winter Crest</b><br>10<sup>50</sup></sub></td>
    <td width="25%" align="center" valign="top"><img src="src/app/atlas/19.webp" width="100%" alt="A ring of violet spirals around a bright centre."><br><sub><b>Wheel of Spirals</b><br>10<sup>54</sup></sub></td>
    <td width="25%" align="center" valign="top"><img src="src/app/atlas/20.webp" width="100%" alt="A cross of violet spirals with golden gaps."><br><sub><b>Googol</b><br>10<sup>100</sup></sub></td>
  </tr>
  <tr>
    <td width="25%" align="center" valign="top"><img src="src/app/atlas/21.webp" width="100%" alt="A pink star in a golden ring, with lightning around it."><br><sub><b>Lightning Star</b><br>10<sup>106</sup></sub></td>
    <td width="25%" align="center" valign="top"><img src="src/app/atlas/22.webp" width="100%" alt="Two blue whirlpools joined by violet and golden lace."><br><sub><b>Twin Whirlpools</b><br>10<sup>161</sup></sub></td>
    <td width="25%" align="center" valign="top"><img src="src/app/atlas/23.webp" width="100%" alt="A column of violet coral between blue arches."><br><sub><b>Coral Column</b><br>10<sup>217</sup></sub></td>
    <td width="25%" align="center" valign="top"><img src="src/app/atlas/24.webp" width="100%" alt="A round violet rosette with a blue heart, on gold."><br><sub><b>The Rosette</b><br>10<sup>302</sup></sub></td>
  </tr>
  <tr>
    <td width="25%" align="center" valign="top"><img src="src/app/atlas/25.webp" width="100%" alt="A golden star with four corners and a glowing pink centre."><br><sub><b>Ember Star</b><br>10<sup>330</sup></sub></td>
    <td width="25%" align="center" valign="top"><img src="src/app/atlas/26.webp" width="100%" alt="Two spirals joined like an hourglass."><br><sub><b>Hourglass</b><br>10<sup>514</sup></sub></td>
    <td width="25%" align="center" valign="top"><img src="src/app/atlas/27.webp" width="100%" alt="A string of bright pearls across deep blue."><br><sub><b>String of Pearls</b><br>10<sup>1005</sup></sub></td>
    <td width="25%" align="center" valign="top"><img src="src/app/atlas/28.webp" width="100%" alt="A large violet whorl with a small curl below it."><br><sub><b>The Far Whorl</b><br>10<sup>1006</sup></sub></td>
  </tr>
</table>

</details>

## What you can do

<p align="center">
  <img src="docs/pictures/app.webp" width="100%" alt="The app twice. In a desktop window, the whole set with the list of places open beside it. At the size of a phone, the place Fireworks with its magnification, its coordinates and the controls for the dive.">
</p>
<p align="center"><sub>The list of places in a desktop window, and Fireworks in the web version at the size of a phone.</sub></p>

- **Fly** with mouse, trackpad, touch or keyboard, or start a dive that does not end. Turn it round at any moment.
- **Discover** places of your own. The app finds destinations while you look, and puts rings around small copies of the set.
- **Visit** the 39 places of the collection, from 60× to 10<sup>2026</sup>.
- **Return** with bookmarks, through the log of your journey, or by typing coordinates.
- **Export** pictures up to 15360 px and films of the way down. Drop such a file onto the window, and the app flies back to where it was made.
- **Share** a place as a link that keeps every digit.
- **Lean back** in cinema mode, which hides all controls.

<p align="center">
  <img src="docs/pictures/palettes.webp" width="100%" alt="The same place in eight palettes: Observatory, Nebula, Abyss, Event Horizon, Gilded, Aurora, Spectrograph and Silver Gelatin.">
</p>
<p align="center"><sub>One place in all eight palettes. They change the light, never the shape.</sub></p>

## Is it real?

Yes. Here is the same spot twice, at a magnification of 10<sup>15</sup>:

<table>
  <tr>
    <th width="50%">Ordinary 64-bit numbers</th>
    <th width="50%">Infinite Mandelbrot</th>
  </tr>
  <tr>
    <td><img src="docs/pictures/float64.webp" width="100%" alt="Coarse vertical stripes and blocks. Only the rough outline of a ring can be guessed."></td>
    <td><img src="docs/pictures/exact.webp" width="100%" alt="The same view in full detail: a tiny copy of the set inside a violet and golden ring, with fine branches all around."></td>
  </tr>
</table>

Ordinary numbers have about 16 digits. Down here, that is not enough to tell neighbouring pixels apart. This app keeps as many digits as the depth demands, so the picture stays sharp at 10<sup>15</sup>, at 10<sup>1000</sup> and beyond.

- **Nothing is invented.** In the app there is no stored video, no repeating loop and no generated detail. A pixel that is not decided yet is not guessed.
- **It has been checked.** At all 39 places, 14,826 random pixels were compared with *z*² + *c* computed step by step at full precision. None was wrong. [How this was done, and what was not tested](docs/VERIFICATION.md)
- **You can check it, too.** Press <kbd>V</kbd>: the app picks random pixels of the picture in front of you, computes them the slow and obvious way, and tells you how many agree.
- **It has limits, and shows them.** Deeper places take longer to compute and need more memory, so the dive slows down there. What ends it is time or memory, never a switch to made-up detail.

## How it works

At 10<sup>1000</sup> a coordinate has more than a thousand digits. Computing every pixel with such numbers would take far too long. So the app does it for one point nearby, and for each pixel the graphics card computes just the tiny difference to that point. This is called perturbation:

```math
\delta_{n+1} = (2 Z_n + \delta_n)\,\delta_n + \delta_c
```

Here *Z* is the one orbit at full precision, *δ* the difference of a pixel to it, and *δ*<sub>*c*</sub> how far apart the two points lie. Such a difference needs only a few digits, and a graphics card can handle those.

```mermaid
flowchart LR
  view["<b>Your view</b><br/>as many digits as<br/>the depth demands"] --> orbit["<b>One orbit</b><br/>at full precision"]
  orbit --> card["<b>Graphics card</b><br/>every pixel as a<br/>tiny difference"]
  card --> tiles["<b>Tiles</b><br/>numbers,<br/>not colours"]
  tiles --> light["<b>Colour and light</b><br/>palette, relief, glow"]
```

Where many steps behave almost like a single one, a pixel skips them at once. And because the tiles hold numbers instead of colours, zooming, turning and changing the palette reuse what is already there.

It is written in TypeScript and WebGL2 without any runtime library. The desktop app is built with Tauri 2 and adds a native Rust core for the long numbers. [The whole design](docs/ARCHITECTURE.md)

## Get it

Open the latest successful run of the [build workflow](https://github.com/ChristianAfram/mandelbrot/actions/workflows/build.yml) and take your installer from the artifacts at the bottom of the page.

| System | Artifact | Install |
| --- | --- | --- |
| **Windows** | `installer-windows-nsis` | Run the `.exe`. It installs for the current user. It is not signed, so Windows may warn about an unknown publisher: choose "More info", then "Run anyway". |
| **Fedora** | `installer-fedora-rpm` | `sudo dnf install ./<file>.rpm` |
| **Other Linux** | `installer-linux-appimage` | Make the AppImage executable (`chmod +x`) and run it. |
| **Any browser** | none, [build it](#build-it-yourself) | Open the one file `dist/index.html`, for example with a double-click. |

GitHub keeps artifacts of this workflow for 14 days. After that, a new run makes new ones. For a version tag (`v*`) the workflow also attaches the installers to a draft release, which a person publishes.

The app needs WebGL2, and a real graphics card is recommended. Frame rates have not been measured on real hardware yet, so this page claims none. The web version has been tested in Chromium and WebKitGTK, not yet in Firefox or Safari, and not on a real phone.

## Keys

| Key | Action | Key | Action |
| --- | --- | --- | --- |
| <kbd>Space</kbd> | Start or pause the dive | <kbd>L</kbd> | Places |
| <kbd>R</kbd> | Reverse at once | <kbd>N</kbd> | Discover a new place |
| <kbd>[</kbd> <kbd>]</kbd> | Slower, faster | <kbd>B</kbd> | Bookmark this view |
| <kbd>+</kbd> <kbd>−</kbd> | Zoom in, zoom out | <kbd>Backspace</kbd> | Back; with <kbd>Shift</kbd>, forward |
| <kbd>W</kbd> <kbd>A</kbd> <kbd>S</kbd> <kbd>D</kbd> or arrows | Move | <kbd>X</kbd> | Save a picture or a film |
| <kbd>,</kbd> <kbd>.</kbd> | Roll the camera | <kbd>V</kbd> | Check the picture |
| <kbd>H</kbd> | Reset the view | <kbd>C</kbd> | Cinema mode |
| <kbd>P</kbd> | Next palette; with <kbd>Shift</kbd>, the one before | <kbd>F</kbd> | Fullscreen |
| <kbd>I</kbd> | Rendering quality | <kbd>?</kbd> | Help |

**Mouse and touch:** press and hold to fall towards the pointer (right button or <kbd>Shift</kbd> climbs), use the wheel or pinch to zoom, drag to move, twist two fingers to roll, double-click to glide closer.

## Build it yourself

You need Node.js 22.12 or newer. For the desktop app you also need a stable Rust toolchain and these:

- Fedora: `sudo dnf install webkit2gtk4.1-devel gtk3-devel openssl-devel librsvg2-devel libxdo-devel rpm-build`
- Windows: the MSVC build tools. The WebView2 runtime is part of Windows 11.

```sh
npm install
npm run dev        # development server
npm run build      # type check, then the single file dist/index.html
npx tauri build    # desktop app and installers, under desktop/target/release/
```

<details>
<summary><b>Run the tests</b></summary>
<br>

```sh
npm test                 # unit tests
npm run test:native      # builds the Rust core and compares it with the TypeScript code
cargo test --manifest-path desktop/Cargo.toml --workspace   # Rust tests

npm install --no-save playwright && npx playwright install chromium
npm run build
npm run test:browser     # operates the page and exports pictures and a film
npm run test:depth       # compares pixels from 10x to 10^1000 with exact arithmetic
node tests/e2e/hardware.mjs --speed=100   # the engine against a simulated graphics card
```

The scripts in `tests/e2e/` drive the built application in a real browser or the desktop window. Each file starts with its options.

</details>

## More

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): how it works, in detail.
- [docs/VERIFICATION.md](docs/VERIFICATION.md): how correctness is checked, and what has not been tested.

The interface is set in IBM Plex Sans, IBM Plex Mono and STIX Two Text, under the SIL Open Font License. The font files and their licences are in `src/ui/fonts/`.
