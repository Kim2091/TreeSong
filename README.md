# TreeSong

A procedural tree generator for RTX Remix. It runs in the browser, with nothing to install.

**[Open TreeSong](https://kim2091.github.io/TreeSong/)**

> TreeSong is in beta. The Remix export was written against the runtime source and has not been tested in a game yet. If something looks wrong, please [open an issue](https://github.com/Kim2091/TreeSong/issues).

## Features

- 12 species: white oak, sugar maple, red maple (autumn), silver birch, American elm, American sycamore, wild cherry, cherry blossom, ginkgo, weeping willow, white ash and quaking aspen
- Opaque leaf geometry, so there is no alpha testing to pay for when path tracing
- High Poly and Ultra trees for close-ups, with modeled lobes, teeth, stalks and flower parts
- Controls for seed, shape, leaf density, autumn color, leaf wear and bark damage
- Bare trees without leaves, with crooked twigs and fine side twigs
- Wounds, torn bark, broken branches and knot holes with their own exposed wood textures, in every export
- 21 bundled barks, and you can drop in your own for the preview, GLB and USD exports
- RTX Remix, GLB and generic USD export

## Getting a tree into RTX Remix

1. Pick a species and adjust it.
2. In **RTX Remix Export**, choose the quality, up axis and units. They should match the game.
3. Click **Export Remix Mod (.zip)**. The first export of a species takes a few seconds while the textures are built.
4. Attach the tree to a game mesh (the anchor), in one of two ways:
   - **Toolkit:** leave the hash empty. Unzip into your project, then add the `.usdc` in `assets/` as a reference on the anchor mesh.
   - **Drop-in mod:** enter the anchor mesh's hash before exporting. Unzip into `rtx-remix/mods/<mod name>/`. The tree replaces that mesh.

The export has AperturePBR materials, DDS textures, octahedral normal maps and leaves that transmit light.

| Quality | Triangles per tree | Geometry | Use for |
|---|---|---|---|
| Ultra | 1.8M to 4.3M | Fine serration, smooth curves, the smoothest wood | A few showcase trees |
| High Poly | 0.7M to 1.7M | Modeled lobes and teeth, curved blades, leaf stalks, round twigs | Trees the camera gets close to |
| Hero (default) | 75k to 265k | Simple outlines, folded at the midrib | Most trees |
| Lite | 60k to 220k | Simple outlines, simpler wood | Trees repeated many times |

The triangle counts are for the 12 species at 100% leaf density. **Leaf Density** goes from 50% to 250% and leaves the branches as they are. Dense trees are capped at 3M triangles for High Poly and 6M for Ultra, and leaves are thinned to fit.

High Poly and Ultra need more memory and VRAM, in the browser and in the game. In the browser they take a few seconds to build and show, and the largest exports can need several GB of RAM.

### Trees from earlier versions

Limbs now grow outward and up without arches, loops or hooked ends. A seed or a saved preset from before this change gives a different tree with the same species, size and settings. It has somewhat more leaves, so exports without a triangle limit get larger. Weeping willow, birch and elm keep their hanging ends.

### Bare trees

Three controls under **Architecture & Foliage** are off by default:

- **Leaves** set to **Bare tree** leaves them out of the preview and of every export.
- **Crooked Twigs** makes thin branches straight between their buds, with a small turn at each one. About 70% suits most species. Trunk and thick limbs stay as they are.
- **Fine Side Twigs** adds short twigs at the buds, in opposite pairs on maple and ash. They carry no leaves. LOD1, LOD2 and Lite leave them out. At LOD0 they take triangles from the leaves.

### Replacing an exported tree

Close the game and the Toolkit before you overwrite an exported `.usdc`. Windows doesn't allow overwriting it while either has it loaded.

### Limitations

- Moss, lichen and extra cavity shading are vertex colors, so they are not in the Remix export. Wounds and broken wood are textured, so they are.
- Barks you drop in are replaced by the species' default bark in the Remix export, with a warning. They don't change exposed wood.
- Wind is only in the preview.
- The Remix `.usdc` can be about 250 MB at 6M triangles.
- **Export USD** writes text. At Ultra it can reach 1 GB and freeze the page for up to a minute. GLB is smaller and faster.
- **Export USD** and **USD 3-LODs** make generic USD for DCC tools. Remix can't use their materials.

## Development

Requires Node.js 22 or newer. You only need this to work on TreeSong or to use the command line.

```bash
npm install
npm run dev     # http://localhost:5175
npm test
npm run build
```

Command line export:

```bash
npm run cli -- list
npm run cli -- generate --species white_oak --format remix --up-axis Z --units in
npm run cli -- batch --all --format glb
npm run cli -- generate --species sugar_maple --leafless --twig-bends 0.7 --fine-twigs 0.6
npm run cli -- --help
```

The Remix file formats are described in [docs/remix-export-contract.md](docs/remix-export-contract.md).

## License and credits

- Code: [MIT](LICENSE)
- Textures: CC0 and MIT, listed per file set in [ASSETS.md](ASSETS.md)
- Includes code derived from [EZ-Tree](https://github.com/dgreenheck/ez-tree) by Daniel Greenheck and a fork of it, see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)
- Bark scans by Charlotte Baglioni, Dario Barresi, Dimitrios Savva and Rob Tuytel from [Poly Haven](https://polyhaven.com)

TreeSong is not affiliated with or endorsed by NVIDIA.
