# Is this real? How the pictures are checked

The explorer claims to show the Mandelbrot set down to 10^1000 and beyond. To be fast, it takes mathematical shortcuts and runs on the graphics processor. This page says how those shortcuts are checked against the slow, obvious computation.

The numbers are from 24 December 2026 and belong to the commit "Hold every tile to the same distance from its orbit", unless a section says otherwise. Repeat the runs to check the version you have.

## What "correct" means here

A pixel's value is how many iterations of z² + c it takes to escape, as a fraction, or "interior" if it does not escape.

- Every pixel must have the exact value of a point less than 1/64 pixel away. "Exact" means plain iteration in full precision. A pixel here is the distance between neighbouring samples.
- Pixels closer than 1/64 pixel to the boundary have no definite value under this rule. They are counted separately and not judged.
- The picture stores fractions of an iteration in steps of 1/4096. That much difference is allowed on top.
- No point outside the set may ever be called interior.

The rule counts in distance, not in iterations. A tiny move changes the count by next to nothing out in the open, and by whole iterations right at the boundary.

"Plain iteration" means z² + c in big-integer fixed-point arithmetic, one step at a time, with no shortcuts (`escapeExact` in `src/math/escape.ts`).

## How far off the values are

The graphics card calculates with 24 significant bits. That moves every point a little, by up to a few millionths of its distance from the reference orbit. So no tile uses an orbit more than 2,304 samples away, measured to its farthest corner. If there is none that near, the tile waits until one has been computed, and the next coarser level stays visible meanwhile.

An emulation of this arithmetic shows why the limit is where it is. It takes pixels at the first 23 places of the atlas, from 10^2 to 10^218, at a given distance from their orbit:

| Distance from the orbit | Pixels judged | 99 % are off by less than (worst place) | Largest shift | Beyond 1/64 pixel (0.0156) |
|---|---|---|---|---|
| 2,304 samples | 30,487 | 0.006 pixels | 0.008 pixels | none |
| 4,608 samples | 29,610 | 0.013 pixels | 0.018 pixels | 4 |
| 8,192 samples | 29,644 | 0.025 pixels | 0.032 pixels | 168 |

The largest shifts were all at one place, Satellite (10^10). Another 45,714 pixels at the five places with the largest shifts, again at 2,304 samples, gave the same result: none was off by more than 0.008 pixels.

The limit used to be 8,192 samples, and that was too much. The next table shows the running application, 1440x900, after pulling the picture aside three times by 1,050 pixels:

| | Farthest orbit | Pixels judged | Wrong | Largest shift |
|---|---|---|---|---|
| Satellite (10^10), before | 7,119 samples | 1,293 | 1 | 0.0164 pixels |
| Satellite, now | 1,816 samples | 1,271 | 0 | 0.0018 pixels |
| Lightning (10^8), before | 2,631 samples | 1,280 | 0 | 0.0044 pixels |
| Lightning, now | 889 samples | 1,278 | 0 | 0.0013 pixels |

Then the whole atlas: all 28 places from 10^2 to 10^1007, each pulled aside by 500 pixels.

| Places | Pixels judged | Wrong | Largest shift | Farthest orbit |
|---|---|---|---|---|
| 1 to 23, from 10^2 to 10^218 | 12,493 | 0 | 0.0048 pixels | 2,287 samples |
| 24 to 28, from 10^302 to 10^1007 | 261 | 0 | 0.0013 pixels | 2,299 samples |

The ten wonders and the unreached place came later, with version 1.1.0. They were checked in the same way, in a window of 800x500 and pulled aside by 300 pixels:

| Places | Pixels judged | Wrong | Largest shift | Farthest orbit |
|---|---|---|---|---|
| 29 to 38, from 10^3.8 to 10^90 | 2,012 | 0 | 0.0026 pixels | 1,165 samples |
| 39, Infinity, at 10^2026 | 60 | 0 | 0.00005 pixels | 845 samples |

Pixels closer than 1/64 of a pixel to the boundary were left out here as well, because there rounding may decide. The address of Infinity was also checked without any code of this repository, by a short Python program: the centre is the nucleus of period 3651 up to the last bit that is stored, 2^-13536.

The scripts behind this section are not part of the repository. The button in the app applies the same rule.

## Limits of the check itself

- It samples random pixels. It does not check every pixel.
- The reference computation lives in the same repository and uses the same big-number type. It does not use the engine's shortcuts, but it is not a second, outside program.
- The engine says which point of the plane each sample stands for.
- The reference stops after 1.2 times the largest escape count among the sampled pixels, plus 100, and at least after 4,000 iterations. A pixel called interior that would escape later than that would not be noticed.

## Checking it yourself

**In the app.** Open the Rendering panel (key `I`) and press "Check this picture". The key `V` does both. It compares up to 32 random pixels of the picture in front of you and says how far off they are.

**With the scripts.** You need Node 22.12 or later.

```
npm install
npm install --no-save playwright && npx playwright install chromium
npm run build
npx tsx tests/e2e/challenge.ts --quality=balanced --pictures=pictures
node tests/e2e/dive.mjs --minutes=120
node tests/e2e/interaction.mjs
```

On a machine with a graphics card, add `--headed` to use it.

## The deep zoom challenge

One descent towards a single deep place ("The Far Whorl", 10^1007), stopping at 15 depths. At each stop, 24 random pixels are compared with plain iteration. The script gets the coordinates and depth, but no hint about the reference point to use. Balanced quality, 640x400:

```
npx tsx tests/e2e/challenge.ts --quality=balanced --pictures=pictures
```

| Magnification | Digits | Highest escape count sampled | Judged pixels exact | Undecidable | Largest shift (pixels) | Largest difference (iterations) | Picture finished in |
|---|---|---|---|---|---|---|---|
| 10^1 | 48 | 84 | 24/24 | 0 | 0.0000 | 0.0007 | 10.7 s |
| 10^2 | 48 | 58 | 24/24 | 0 | 0.0000 | 0.0002 | 24.8 s |
| 10^3 | 48 | 190 | 23/23 | 1 | 0.0001 | 0.0042 | 56.8 s |
| 10^6 | 48 | 1,136 | 17/17 | 7 | 0.0002 | 0.0122 | 44.4 s |
| 10^9 | 58 | 922 | 18/18 | 6 | 0.0003 | 0.0038 | 68.8 s |
| 10^12 | 58 | 1,012 | 17/17 | 7 | 0.0002 | 0.0016 | 62.9 s |
| 10^15 | 58 | 1,143 | 22/22 | 2 | 0.0003 | 0.0012 | 61.5 s |
| 10^20 | 67 | 1,361 | 18/18 | 6 | 0.0001 | 0.0020 | 46.8 s |
| 10^30 | 77 | 2,347 | 16/16 | 8 | 0.0001 | 0.0011 | 50.1 s |
| 10^50 | 96 | 10,214 | 22/22 | 2 | 0.0002 | 0.0157 | 77.8 s |
| 10^100 | 144 | 23,286 | 17/17 | 7 | 0.0001 | 0.0011 | 83.8 s |
| 10^200 | 241 | 51,589 | 17/17 | 7 | 0.0001 | 0.0057 | 57.5 s |
| 10^300 | 347 | 78,373 | 19/19 | 5 | 0.0000 | 0.0002 | 62.8 s |
| 10^500 | 549 | 152,429 | 19/19 | 5 | 0.0005 | 0.0066 | 97.7 s |
| 10^1000 | 1,050 | 332,076 | 15/15 | 9 | 0.0001 | 0.0015 | 95.4 s |

In total 288 pixels were judged and 0 were wrong. 72 more were undecidable.

At every depth these checks also passed:

- At least one computed sample per screen pixel, and neighbouring pixels differ (there is real detail).
- The coordinates shown, typed back in, lead to the same pixel (within 0.01 pixel).
- Panning away and back ends on the identical point.
- The camera answers the mouse wheel within two frames.
- No warnings or errors in the console.

## The long dive

Two hours of automatic diving from the home view, without a break, at balanced quality, 640x400 (`node tests/e2e/dive.mjs --minutes=120`). The dive picks its route at random (this run had seed 1291974696), so your run will go elsewhere.

| | |
|---|---|
| Depth reached | 10^520 (1,729 octaves; an octave is a doubling) |
| Mean speed | 0.24 octaves per second |
| Octaves gained in each minute | 30 in the first, then 6 to 21 |
| Pace (1 is full speed, 0 is waiting) | mean 0.35, median 0.34, lowest 0.00 |
| Holes in the view | none seen in 35,953 samples, at most 0.75 s apart |
| Tiles in memory | at most 224 of 224 |
| JavaScript heap | minimum 5 MB in the first quarter, 9 MB in the last, peak 15 MB |
| Turning round with `R` | 60 ms |
| Check after stopping, at 10^520 | 14 of 14 pixels exact, 1 undecidable, 568 digits |
| Console warnings or errors | none |

All checks of the script passed. The dive ran on 4 processor cores without a graphics card, shared with other tests, so its speed says little about your machine. A hole shorter than the gap between two samples could have been missed. The heap figure covers the page's main thread only, not the background workers or graphics memory.

This run used the commit "Compute every tile from a nearby orbit". Two things have changed since. Dragging by hand looks further ahead, and a moving picture deeper than 10^270 no longer uses orbits at twice the distance.

## Controls, interior and edge behaviour

`node tests/e2e/interaction.mjs` passed all its 68 checks. It exercises mouse, keyboard, touch, the dive, bookmarks, typed coordinates, palettes, and recovery from a lost graphics context. Its exactness check is small (after the graphics context is restored). The large test of pixels at the edge of the interior is listed under "Earlier results".

## The installers

The workflow `build` installs each package on a fresh virtual machine of GitHub, starts the application and checks it from the inside (`tests/e2e/desktop.mjs`). Results of 23 December 2026:

| | Web view | Pixels exact | Dive in 25 s | Films |
|---|---|---|---|---|
| Windows, installer | WebView2 158, Direct3D 11 without a graphics card | 10^2: 30/30, 10^31: 26/26, 10^162: 29/29 | 7.1 octaves | H.264, VP9 |
| Fedora 45, `.rpm` | WebKitGTK 2.54.5 | 10^2: 31/31, 10^31: 26/26, 10^162: 25/25 | 13.7 octaves | H.264, VP9 |
| Ubuntu 22.04, AppImage | WebKitGTK 2.50.4 | 10^2: 29/29, 10^162: 27/27 | 8.2 octaves | VP9 only |

Each run also made and saved a film, and entered and left fullscreen. These machines draw with the processor, so the speeds say nothing about a graphics card.

## Speed, on a simulated graphics card

No graphics card was at hand. `tests/e2e/hardware.mjs` therefore runs the real engine against a simulated clock, display and card. It answers one question: does the engine keep a card of a given speed busy, or does it waste time by itself?

| Assumed card | Display | First view complete | Flight from the home view to 10^20 | Pictures per second |
|---|---|---|---|---|
| 5 · 10^9 steps per second | 1920x1080, 60 Hz | 0.65 s | there after 13.2 s | 56 to 60 |
| 100 · 10^9 | 1920x1080, 60 Hz | 0.48 s | there after 4.3 s, complete after 4.4 s | 60 |
| 500 · 10^9 | 3840x2160, 60 Hz | 0.65 s | there after 4.3 s, complete after 4.3 s | 60 |

A step is one iteration of one pixel, weighted by the cost of the method in use. The rows stand roughly for a weak laptop chip, a gaming card of the middle class and a fast one. **That assignment is a guess.** The simulation leaves out driver overhead and shader compilation, and work outside of the graphics card looks faster than it is. Read the table as a test of the engine, not as a promise about your machine.

The scene `drag` pulls the home view aside for 3 seconds, by 1,500 pixels per second (`--scene=home,drag --speed=20 --size=960x600`). No part of the picture is ever empty, and on average it is 0.01 levels behind its full sharpness. Before the engine looked ahead by the speed of the hand, up to 20 % was empty, and the picture was 0.47 levels behind.

## Earlier results of the same engine

These were measured before, and were **not repeated** for this page.

- Independent brute-force comparison of 175,619 pixels in 1,000 random views and 5,601 pixels in deep views: 0 wrong.
- About 118,000 checks of pixels at the edge of the interior: 0 wrong.
- The native Rust core and the TypeScript version agree bit for bit on 40,000 logarithms, the orbits of all atlas places and 300 exact iterations.
- WebKitGTK 2.52 (the engine on Fedora): 112 of 112 pixels right from 10^2 to 10^302.
- The desktop application itself on Linux with the native core: 132 of 132 pixels right from 10^2 to 10^302.

## What was not tested

- **Real graphics cards.** Everything here ran on an emulated GPU, on 4 processor cores shared with other work, or against a simulated card. Frame rates and speeds on real graphics cards are unknown. The times in the tables say little about your machine.
- **Other graphics drivers.** Graphics processors differ in how they compute. Correctness on yours is not proven by this page. The button in the app checks it.
- **Real Windows and Fedora computers.** The installers ran on virtual machines only.
- **Firefox, and Safari on a Mac or iPhone.** The web version was tested in Chromium, and in WebKitGTK on Linux.
- **Every pixel and every place.** The challenge follows one path. The checks are samples.
- **Depths beyond 10^1000**, except at the three places of the collection that lie there.
