# Is this real? How the pictures are checked

The explorer claims to show the Mandelbrot set down to 10^1000 and beyond. To be fast, it takes mathematical shortcuts and runs on the graphics processor. This page says how those shortcuts are checked against the slow, obvious computation.

The challenge and the long dive below used one frozen build of 23 December 2026 (the commit "Let the end-to-end tests run on any build"). The code has changed since. Repeat the runs to check the version you have.

## What "correct" means here

A pixel's value is how many iterations of z² + c it takes to escape, as a fraction, or "interior" if it does not escape.

- Every pixel must have the exact value of a point less than 1/64 pixel away. "Exact" means plain iteration in full precision. A pixel here is the distance between neighbouring samples.
- Pixels closer than 1/64 pixel to the boundary have no definite value under this rule. They are counted separately and not judged.
- No point outside the set may ever be called interior.

"Plain iteration" means z² + c in big-integer fixed-point arithmetic, one step at a time, with no shortcuts (`escapeExact` in `src/math/escape.ts`).

## How far off the values are

The graphics card calculates with 24 significant bits. That moves every point a little, by up to a few millionths of its distance from the reference orbit. Close to the boundary, even such a tiny move changes the iteration count noticeably. So no tile may use an orbit more than 2,304 samples away. If there is none that near, the tile waits until one has been computed. There is one exception: while the camera moves deeper than 10^270, where an orbit can take seconds, twice that distance will do.

An emulation of the arithmetic shows why this limit is where it is. It compared pixels at the first 23 places of the atlas, from 10^2 to 10^218, at a given distance from their orbit:

| Distance from the orbit | Pixels | 99 % are off by less than | Largest shift | Places with a pixel beyond 1/64 pixel |
|---|---|---|---|---|
| 2,304 samples | 30,608 | 0.007 pixels | 0.014 pixels | 0 of 23 |
| 4,608 samples | 29,563 | 0.023 pixels | 0.17 pixels | 5 of 23, all between 10^8 and 10^45 |

The limit used to be 8,192 samples, and that was too much. After pulling the picture at Satellite (10^10) to the side three times, 2 of 1,349 pixels were off by more than 1/64 pixel. The same test today:

| Pulled aside by 3,150 pixels | Farthest orbit | Pixels judged | Wrong | Largest shift |
|---|---|---|---|---|
| Satellite, before | 6,805 samples | 1,349 | 2 | 0.0172 pixels |
| Satellite, now | 1,765 samples | 1,361 | 0 | 0.0032 pixels |
| Lightning, now | 1,598 samples | 1,395 | 0 | 0.0025 pixels |

An earlier version of this page asked for agreement within 0.05 iterations. That was the wrong measure: at Lightning, 1 to 3 % of the pixels miss it, all of them next to the boundary, although none is off by more than 1/200 pixel. The tables below were made with that older rule, and their samples passed it.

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
node tests/e2e/dive.mjs --minutes=12 --quality=draft --size=480x300
node tests/e2e/interaction.mjs
```

On a machine with a graphics card, add `--headed` to use it.

## The deep zoom challenge

One descent towards a single deep place ("The Far Whorl", 10^1007), stopping at 15 depths. At each stop, 24 random pixels are compared with plain iteration. The script gets the coordinates and depth, but no hint about the reference point to use.

Run at balanced quality, 640x400, in three parts:

```
npx tsx tests/e2e/challenge.ts --quality=balanced --pictures=pictures --depths=1,2,3,6,9,12,15,20,30,50,100
npx tsx tests/e2e/challenge.ts --quality=balanced --pictures=pictures --depths=200,300,500
npx tsx tests/e2e/challenge.ts --quality=balanced --pictures=pictures --depths=1000
```

| Magnification | Digits | Highest escape count sampled | Judged pixels exact | Undecidable | Worst error (iterations) | Picture finished in |
|---|---|---|---|---|---|---|
| 10^1 | 48 | 0 | 24/24 | 0 | 0.0000 | 8.2 s |
| 10^2 | 48 | 360 | 22/22 | 2 | 0.0002 | 15.9 s |
| 10^3 | 48 | 476 | 19/19 | 5 | 0.0020 | 57.8 s |
| 10^6 | 48 | 537 | 21/21 | 3 | 0.0124 | 60.7 s |
| 10^9 | 58 | 784 | 19/19 | 5 | 0.0023 | 76.8 s |
| 10^12 | 58 | 854 | 17/17 | 7 | 0.0016 | 74.9 s |
| 10^15 | 58 | 1,093 | 21/21 | 3 | 0.0057 | 81.0 s |
| 10^20 | 67 | 1,615 | 19/19 | 5 | 0.0065 | 51.0 s |
| 10^30 | 77 | 2,373 | 19/19 | 5 | 0.0007 | 59.2 s |
| 10^50 | 96 | 10,918 | 17/17 | 7 | 0.0084 | 108.2 s |
| 10^100 | 144 | 23,139 | 18/18 | 6 | 0.0040 | 124.7 s |
| 10^200 | 241 | 51,301 | 19/19 | 5 | 0.0197 | 59.9 s |
| 10^300 | 347 | 78,699 | 17/17 | 7 | 0.0033 | 89.3 s |
| 10^500 | 549 | 152,191 | 20/20 | 4 | 0.0013 | 184.5 s |
| 10^1000 | 1,050 | 332,393 | 19/19 | 5 | 0.0025 | 122.3 s |

In total 291 pixels were judged and 0 were wrong. 69 more were undecidable.

At 10^1 all 24 sampled pixels were interior (hence the escape count 0). That row says nothing about escape counts. Much of that view is inside the set.

At every depth these checks also passed:

- At least one computed sample per screen pixel, and neighbouring pixels differ (there is real detail).
- The coordinates shown, typed back in, lead to the same pixel (within 0.01 pixel).
- Panning away and back ends on the identical point.
- The camera answers the mouse wheel within two frames.
- No warnings or errors in the console.

## The long dive

The automatic dive from the home view, for 12 minutes, at draft quality, 480x300 (`tests/e2e/dive.mjs`). The dive picks its route at random (this run had seed 1005874745), so your run will go elsewhere.

| | |
|---|---|
| Depth reached | 10^24.2 (80 octaves; an octave is a doubling) |
| Mean speed | 0.11 octaves per second |
| Pace (1 is full speed, 0 is waiting) | mean 0.18, median 0.11, lowest 0.00 |
| Octaves gained in each minute | 32, 8, 3, 6, 3, 5, 4, 4, 6, 3, 3, 3 |
| Holes in the view | none seen in 3,578 samples |
| Tiles in memory | at most 157 of 224 |
| JavaScript heap | minimum 4 MB in the first quarter, 5 MB in the last, peak 7 MB |
| Turning round with `R` | 53 ms |
| Check after stopping, at 10^24.2 | 38 of 38 pixels exact, 10 undecidable, worst 0.0224, 67 digits |
| Console warnings or errors | none |

All checks of the script passed. But the dive was slow here. After the first minute it crawled, often waiting for the picture to catch up.

Two of these numbers are weaker than they look. Samples were meant to be 0.2 s apart but were up to 0.91 s apart, so a very short hole could have been missed. The heap figure covers the page's main thread only, not the background workers or graphics memory.

## Controls, interior and edge behaviour

`node tests/e2e/interaction.mjs` passed all its checks on the same build. It exercises mouse, keyboard, touch, the dive, bookmarks, typed coordinates, palettes, and recovery from a lost graphics context. Its exactness check is small (after the graphics context is restored). The large test of pixels at the edge of the interior is in the next section.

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
- **Depths beyond 10^1000.**
