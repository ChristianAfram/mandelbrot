# Infinite Mandelbrot

Infinite Mandelbrot is a real-time explorer of the Mandelbrot set without a fixed zoom limit. The Mandelbrot set is the set of points c for which the rule z → z² + c, started at zero, stays bounded. You can fly into its edge by hand or let the program dive on its own. It ships as a desktop application for Windows and Linux (Tauri 2 with a native Rust core) and as a web page that is one single HTML file.

## Why it is not a trick

The pictures are computed, not invented: no stored video, no repeating loop, no generated detail. Coordinates are arbitrary-precision numbers, with as many digits as the depth demands. One reference orbit (the sequence of values of z for one point) is followed at full precision, and the graphics card computes for every pixel its small difference from that orbit. This is called perturbation. A button in the app, "Check this picture" (key V), compares random pixels with plain exact iteration and reports how many agree. The limits are practical ones: deeper places take longer to compute and need more memory, so the dive slows down there. A pixel that is not decided yet is not guessed.

## What you can do

- Fly by hand with mouse, trackpad, touch or keyboard.
- Start an automatic dive that does not end, and reverse it at any moment.
- Get discoveries: new destinations found while you look, and rings around small copies of the set.
- Visit an atlas of 28 places, from 60× to 10^1007, and ten wonders without an equal in the set.
- Go where nobody had been before: to the place at 10^2026 where the set writes ∞.
- Keep bookmarks, look back through the log, or type coordinates.
- Choose one of eight palettes.
- Switch to cinema mode, which hides all controls.
- Export pictures up to 15360 px and zoom films.
- Drop such a file onto the window to fly back to where it was made.
- Share a place as a link that keeps every digit.

## How to get it

| System | File | Install |
| --- | --- | --- |
| Windows | installer (`.exe`) | Run it. It installs for the current user. It is not signed, so Windows may warn about an unknown publisher: choose "More info", then "Run anyway". |
| Fedora | `.rpm` | `sudo dnf install ./<file>.rpm` |
| Other Linux | AppImage | Make it executable (`chmod +x`) and run it. |
| Any system with a browser | one `.html` file | Open it, for example with a double-click. |

The GitHub Actions workflow `.github/workflows/build.yml` builds the installers and offers them as artifacts. For a version tag (`v*`) it also attaches them to a draft release, which a person publishes.

## Build it yourself

You need Node.js 22.12 or newer. For the desktop application you also need a stable Rust toolchain.

- Fedora: `sudo dnf install webkit2gtk4.1-devel gtk3-devel openssl-devel librsvg2-devel libxdo-devel rpm-build`
- Windows: the MSVC build tools. The WebView2 runtime is part of Windows 11.

```sh
npm install
npm run dev        # development server
npm run build      # type check, then the single file dist/index.html
npx tauri build    # desktop application and installers, under desktop/target/release/
```

## Keys

| Key | Action |
| --- | --- |
| Space | Start or pause the dive |
| R | Reverse at once |
| [ and ] | Slower, faster |
| + and − | Zoom in, zoom out |
| W A S D or arrow keys | Move |
| , and . | Roll the camera |
| N | Discover a new place |
| B | Bookmark this view |
| X | Save this view as a picture or a film |
| Backspace | Back; with Shift, forward |
| H | Reset the view |
| P | Next palette; with Shift, the one before |
| V | Check the picture against exact arithmetic |
| C | Cinema mode |
| F | Fullscreen |

Pointer: press and hold to fall towards the pointer (right button or Shift climbs), use the wheel or pinch to zoom, drag to move, twist two fingers to roll, double-click to glide closer.

## Tests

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

## Requirements

WebGL2, the graphics interface of the browser. A real graphics card is recommended. Frame rates have not been measured on real hardware yet, so this document claims none.

## More

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): how it works.
- [docs/VERIFICATION.md](docs/VERIFICATION.md): how correctness is checked.

## Fonts

IBM Plex Sans, IBM Plex Mono and STIX Two Text, under the SIL Open Font License. The font files and their licences are in `src/ui/fonts/`.
