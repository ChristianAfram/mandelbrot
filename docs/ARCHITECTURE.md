# Architecture

## The idea in five sentences

One point of the view is iterated with arbitrary-precision arithmetic; this is the reference orbit Z. The graphics card computes for every other point only the difference δ from that orbit, which fits into 32-bit floating-point numbers. Where many iterations behave almost linearly, a pixel skips them in one step. The results are stored as mathematical quantities in tiles, and colour is applied only when the picture is drawn. Nothing blocks: work is cut into pieces that fit a frame, and the screen shows the best data that exists so far.

## Data flow

```mermaid
flowchart LR
  input[Input, autopilot, travel] --> camera[Camera<br>view/camera.ts]
  camera --> pyramid[Tile pyramid<br>view/pyramid.ts]
  pyramid --> iterator[Wavefront iterator<br>gpu/iterator.ts]
  worker[Worker<br>orbits, planner, exact check] --> refs[Reference cache<br>view/references.ts]
  refs --> iterator
  governor[Budget governor<br>gpu/governor.ts] --> iterator
  iterator --> samples[(Sample atlas)]
  samples --> compositor[Compositor<br>gpu/compositor.ts]
  pyramid --> exposure[Exposure<br>view/exposure.ts]
  exposure --> compositor
  compositor --> screen[Canvas]
  native[Native core<br>desktop only] -.-> worker
  native -.-> refs
```

`src/engine.ts` owns the WebGL context and runs the loop: camera, plan tiles, iterate within the budget, adapt exposure, paint.

## The tile pyramid

A tile is a square of samples, 256 texels on a side; a texel is one element of a texture. Level ℓ samples the plane every 2^-ℓ units. A sample holds the iteration count, its fraction, the estimated distance to the set and the direction in which the potential rises (`gpu/shaders/common.ts`). Interior and undecided points have their own markers. There is no colour in it. So zooming, panning, rolling and recolouring reuse tiles, and only new data is computed.

Each level keeps an anchor near the camera as a big integer and addresses its tiles relative to it with ordinary numbers. Each tile has a border of 2 texels that overlaps its neighbours, for filtering. While a tile is missing, coarser or finer tiles stand in for it.

## Three numerical strategies

The level of a tile decides (`view/pyramid.ts`, `gpu/shaders/iterate.ts`).

| Strategy | Levels | What the shader does |
| --- | --- | --- |
| Direct | up to 13 | z² + c in 32-bit floats. No reference orbit. |
| Perturbed | 14 to 58 | δ ← (2Z + δ)·δ + δc in 32-bit floats. |
| Extended | 59 and deeper | The same, with a separate integer exponent for δ. |

The exponent of a GPU float has 8 bits; the extended form keeps its own, so depth does not run into that limit. Coordinates are never held in a JavaScript number. They are `BigInt` fixed-point values (`math/bigfixed.ts`) whose precision grows with the depth.

## Reference orbits, rebasing and linear approximation

`math/orbit.ts` computes the orbit at full precision and stores it as doubles, with an extra exponent for tiny values. The orbit is resumable, so it streams to the GPU in chunks and a tile can start on the first ones. If the point is a nucleus (the centre of a small copy of the set or of a disc), its orbit is exactly periodic and one period serves any number of iterations. One orbit serves every tile whose farthest corner is within 2304 texels of its point, because the rounding errors of the pixels grow with that distance (`view/references.ts`). Tiles further out share an orbit per cell of 2048 x 2048 texels. At great depth a moving picture does not order orbits for its fringe alone, because each can take seconds; the next coarser level stays visible there until the picture rests.

Rebasing: when the full value z = Z + δ becomes smaller than δ, or the orbit data ends, the pixel continues with δ = z from the start of the reference. This removes the errors known as perturbation glitches.

Bivariate linear approximation (BLA): for a block of l iterations, δ(m+l) ≈ A·δ(m) + B·δc while δ and δc stay below two radii (`math/bla.ts`). "Bivariate" means linear in both δ and δc. Blocks have lengths that are powers of two, from 4 upwards. The radius for δc is stored per block, so the table depends on the orbit alone and is never rebuilt while zooming. The in-order layout of the blocks lets the table grow while the GPU already uses it.

## How interior points are proven

A point that has not escaped is not called interior for that reason. There are three tests.

1. The main cardioid and the period-2 disc have closed formulas. `math/components.ts` expands them per tile at full precision.
2. Inside a component the orbit is attracted to a cycle, so the product of the multipliers 2z along the orbit collapses. The threshold is −(24 + 2·log2(n+1)) on a base-2 logarithm.
3. Close to the edge of a component this takes too long. When an orbit returns to where it was p iterations ago, Newton's method solves f^p(w) = w. A converged cycle whose multiplier λ has |λ| < 1, with a margin for rounding, proves membership.

These are numerical tests with safety margins, not formal proofs. A point that passes none of them stays undecided. The CPU evaluator used for previews (`math/escape.ts`) has only the second test.

## The wavefront iterator and its budget

`gpu/iterator.ts` runs tiles in fixed slots. Every pass advances all running pixels by the same number of loop steps and stores their full state. This makes the work progressive and cancellable: a job can be dropped between two passes, and a raised iteration limit continues where it stopped. If the budget is too small for a whole tile, a pass covers only some rows. When few pixels of a tile remain, the tile is shown and those pixels are packed into dense blocks of 64 × 64, which frees the slot.

`gpu/governor.ts` sets the budget of each frame. It uses GPU timer queries where the browser offers them, and otherwise separates the cost of iteration and drawing by regression over recent frames. Finished work is detected with fences and asynchronous readbacks, so the main loop does not wait for the GPU. The exception is the exact check, which reads single pixels synchronously.

The budget follows the measured time per step, with a few precautions. The clock starts with the first command of a frame, because some renderers, such as WebKitGTK without a graphics card, do the work while they are called. It grows by at most 35 % per frame, and halves when the card falls behind. Timers that count too coarsely and read zero still count as a short time. Tiny passes are not used as a measure, because they show only what it costs to start one. After a second without work the budget starts lower, since the card may have clocked down. `tests/e2e/hardware.mjs` runs the engine against a simulated card of any speed and shows how busy it is.

## Adaptive limits and resolution

The first iteration limit of a tile comes from its parent's result, or from hints: earlier tiles, the reference orbit and the level (`Pyramid.expect`). After each measurement the iterator doubles the limit while points still escape late, or while a visible share is open at a moderate limit (`TileIterator.digest`).

The quality setting gives a range of texels per screen pixel: moving views use the lower end, resting views are supersampled up to the upper end. If drawing alone takes too much of a frame during motion, the engine lowers the internal resolution (`Engine.adaptResolution`). The camera also slows down when the data falls behind.

## Where it ends

Finite hardware has an end somewhere. These are the bounds in the code. Time and memory run out long before a dive meets the first one.

| What | Bound | Beyond it |
| --- | --- | --- |
| Exponent of an extended number on the GPU | 2^−(2^29), a magnification of about 10^161,000,000 | Nothing is computed any more. |
| A magnification that is typed in | 2^(2^20), about 10^315,000 | It is cut to this value. |
| Stored values of one reference orbit | 2^24 | Pixels continue from the start of the orbit. That is exact, but slower. |
| Iterations of one pixel | 2^26 | It stays undecided: drawn like its neighbours, and never called interior. |

## Colour and exposure

The compositor computes colour from the samples: the smooth iteration count picks the hue, the distance the light on the boundary, the field direction the relief. Then follow bloom, a filmic tone curve, vignette and dither. Escape counts grow without bound, so `view/exposure.ts` maps them relative to what is visible and follows changes smoothly. It measures patches that always have the same size in relation to the view, so a place has the same colours in every window, at every quality and in every file. Only the mapping adapts, never the data. `gpu/develop.ts` applies the same formulas on the CPU for thumbnails. There are eight palettes (`gpu/palettes.ts`).

## The planner behind the endless dive

`explore/planner.ts` always heads for a nucleus. The structure around one is rich, its orbit is periodic, and its size is known in advance. `explore/scout.ts` searches around a known orbit in double precision: it finds the lowest period in a disc, refines the position with Newton steps and measures size, orientation and kind. `math/nucleus.ts` then brings the nucleus to full precision; each Newton step about doubles the number of correct digits.

From a nucleus the journey goes on in one of three ways: turn to another nucleus beside the course, visit the copy of the set and leave through the structure around it, or enter one of its valleys. Small previews (`explore/preview.ts`) judge the candidates.

The dive does not run out of places because every copy of the set carries the whole structure again, including further copies. What limits it is cost. Inside a copy of period p, periods repeat in multiples of p, so the planner enters one only when that stays affordable; otherwise periods only add up. `explore/autopilot.ts` keeps a path of legs and plans the next one before the camera needs it. The same path can be flown backwards.

## The worker and the assistant seam

Orbits, planning, scans, discoveries and the exact check run in a web worker (`worker/serve.ts`), as generator tasks in slices of 10 ms with priorities. If a worker is not allowed, the same code runs on the main thread.

The loops with big integers have one seam, `help.assistant` in `math/assist.ts`, with two calls: `arrive` (one period of a Newton step) and `orbit` (a whole orbit). In a browser it is empty and TypeScript does the work. In the desktop application the worker sends these requests to the main thread, which forwards them to Rust. Streamed orbits and the exact check go from the main thread to Rust directly (`worker/client.ts`). The Rust core in `desktop/core` returns results that are identical to the last bit; `tests/native/core.test.ts` compares both.

## The desktop shell

`desktop/app` is a Tauri 2 application that shows the same page.

- IPC (calls between page and native code): coordinates travel as hexadecimal integers, orbits and tables as binary (`platform/native.ts`, `platform/wire.ts`, `app/src/orbits.rs`). `core/src/library.rs` caches orbits, so the renderer and the planner share one computation. The exact check uses all cores.
- Files (`app/src/files.rs`): a file is written while it is computed, under a `.part` name, and renamed when complete. If its name then belongs to a file that cannot be replaced, it gets the next free one. The window asks before it closes on an unfinished file, and removes it only then.
- Start on difficult Linux graphics drivers (`app/src/rescue.rs`): each start leaves a note that is settled once pictures have been on screen for a few seconds, or when the window closes in an orderly way. After an unsettled start the next one tries a more compatible renderer setting of WebKitGTK. The setting that worked is kept until the application or NVIDIA driver version changes.
- A second start brings the first window to the front, which also settles the note that the second one has left. The window size and position are remembered.

## Export

`src/export/studio.ts` turns the current view into files: PNG pictures up to 15360 px, and MP4 films that fall from the whole set down to the view, or climb back up. Every pixel of every frame is computed.

**The stage** (`stage.ts`) borrows the engine. On the screen a picture has to be there in time; in a file it has to be complete. So the stage stops the engine's clock, asks the pyramid for exactly the tiles of one picture (`Pyramid.demand`), keeps the GPU busy with larger portions than a live frame could afford, and draws only when nothing is missing. Tiles for the pictures to come are computed ahead of time. When the job ends, the live view continues where it was. A graphics context that is lost draws nothing without saying so, so the stage asks after every picture; a job whose context was reset fails instead of leaving a hole in the file.

**Films** (`film.ts`, `course.ts`). The camera follows the same kind of path as a flight between two places, at constant perceived speed, and rests at both ends. A new level of detail does not pop up: it fades in over a third of an octave while the level below is still sharp, and the filter keeps a constant width in pixels. The exposure adapts in film time. WebCodecs encodes the frames (`codec.ts` picks H.264, else VP9, else AV1), and `mp4.ts` writes them front to back, so a film never has to fit into memory. A film that is stopped can be kept as far as it got.

**Pictures** (`poster.ts`) are computed in parts of about 1024 x 512 px and written row by row by `png.ts`. The parts have no seams, for two reasons: samples lie on the grid of the pyramid, which knows nothing of parts, and whatever refers to the picture as a whole (glow, vignette, line width) comes from a small version that is computed first. Colours are those of the screen.

**Files** (`src/platform/files.ts`) are written while they are being computed: through the Rust side in the desktop application, through a file handle where the browser offers one, and otherwise as a download at the end. Each file carries the exact location in its metadata; dropping it onto the window flies there (`note.ts`).

## The unreached place

The collection in `src/app/atlas` has three shelves: the atlas, ten wonders, and one place called Infinity, at 10^2026. That one was not found by zooming around. It was constructed, in three steps:

1. **The picture.** Next to a small copy of the set, its surroundings appear once more, transformed by the square root: angles are halved, and everything is there twice, on opposite sides of the centre. The square root of a ring that runs through the centre is a lemniscate, the sign ∞. A search went through rings next to small copies on the needle and through copies on the rims of these rings, and compared the results with an ideal ∞.
2. **The depth.** Close to the chosen copy, a fine thread ends in a tip whose orbit lands on the fixed point β = (1 + √(1 − 4c)) / 2. Towards such a tip there is an endless sequence of copies, each 16 times smaller than the one before, and all of them see the same surroundings. So the picture can be had at any depth; the copy with period 3651 has it at 10^2026.
3. **The address.** Newton's method gives the centre of that copy with 13,536 bits. The view needs more than 4,000 digits of it.

`tests/unit/atlas.test.ts` checks that the centres of the wonders and of this place are true nuclei.

## Map of the folders

| Path | Content |
| --- | --- |
| `src/math/` | Fixed point, orbits, BLA, nuclei, CPU escape time |
| `src/gpu/` | Iterator, governor, compositor, palettes, shaders |
| `src/view/` | Camera, flights, tile pyramid, reference cache, exposure |
| `src/worker/` | Compute service and its client |
| `src/explore/` | Planner, scout, autopilot, previews, places |
| `src/app/` | Application logic, controls, travel, discovery, atlas |
| `src/ui/` | Interface, panels, fonts |
| `src/platform/` | Browser or desktop |
| `src/export/` | Pictures and films |
| `desktop/core/`, `desktop/app/` | Rust core; Tauri shell |
| `scripts/` | Atlas generation and test fixtures |
| `tests/` | Unit, native and end-to-end tests |
| `docs/pictures/` | Pictures of the README |

`vite.config.ts` puts scripts, styles and assets into `dist/index.html`.

## Invariants

- Coordinates stay exact. Do not pass them through a `number`.
- Values that can be tiny (orbit entries, derivatives) keep their own exponent.
- Tiles hold mathematical samples only. Colour is applied at display time.
- A point is interior only if a test proves it. Otherwise it is escaped or open.
- Nothing on the main thread waits for a long computation or for the GPU.
- Native and TypeScript results agree to the bit, including the rounding of right shifts and `log2`. Change both sides together and run `npm run test:native`.
- Constants are repeated in `math/constants.ts`, the shaders and the Rust core (bailout radius 2^10, BLA tolerance and block sizes). Keep them equal.
- The BLA layout does not depend on the final length of the orbit.
- The binary formats in `platform/wire.ts` match `desktop/core/src/orbit.rs`.
- The stored form of a place (`explore/places.ts`) is used by bookmarks and `app/atlas/places.json`. Changing it breaks both.
- Pictures of the collection are numbered like the places in `places.json`. New places go to the end of the list.
- The build is one HTML file. The build fails if a file would be left outside it.

## Why TypeScript and Rust?

Microseconds per orbit step:

| Precision (bits) | TypeScript `BigInt` | Rust as WebAssembly | Rust native |
| ---: | ---: | ---: | ---: |
| 128 | 0.45 | 0.13 | 0.08 |
| 256 | 0.55 | 0.43 | 0.10 |
| 512 | 1.28 | 0.96 | 0.20 |
| 1024 | 2.15 | 2.39 | 0.45 |
| 2048 | 4.74 | 7.19 | 1.29 |
| 4096 | 13.6 | 25.2 | 4.6 |
| 8192 | 23.3 | 72.5 | 17.7 |

A rewrite would gain nothing overall, because the pixels are computed on the graphics card in either case. Only the loops with big integers profit, so exactly those are native in the desktop application. In the browser, WebAssembly is slower than `BigInt` from 1024 bits upwards, so the web version stays with TypeScript. The native core can time its own orbit steps (`time` command in `desktop/core/src/main.rs`); the WebAssembly build used for the comparison is not part of the repository.
