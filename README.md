# iluhify

Turns an image into a Voronoi portrait of Ilya. Runs in the browser. Export to PNG or animated GIF.

## Run

```bash
bun install
bun run dev
```

Build: `bun run build` -> `dist/`. Typecheck: `bun run typecheck`.

## Algorithm

Pixel assignment, particle simulation, and Voronoi rendering are adapted from [Spu7Nix/obamify](https://github.com/Spu7Nix/obamify) (MIT). See [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md).

Key files:

- `src/lib/genetic.ts`: pixel assignment (genetic swap optimizer)
- `src/lib/sim/MorphSim.ts`: particle simulation
- `src/lib/render/VoronoiRenderer.ts`: WebGL2 Voronoi renderer
