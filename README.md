# TreeSong

A procedural tree generator for RTX Remix. It runs in the browser, with nothing to install.

**[Open TreeSong](https://kim2091.github.io/TreeSong/)**

> TreeSong is in beta. The Remix export was written against the runtime source and has not been tested in a game yet. If something looks wrong, please [open an issue](https://github.com/Kim2091/TreeSong/issues).

## Features

- 12 species: white oak, sugar maple, red maple (autumn), silver birch, American elm, American sycamore, wild cherry, cherry blossom, ginkgo, weeping willow, white ash and quaking aspen
- Opaque leaf geometry, so there is no alpha testing to pay for when path tracing
- Controls for seed, shape, autumn color, leaf wear and bark damage
- 21 bundled barks, and you can drop in your own for the preview, GLB and USD exports
- RTX Remix, GLB and generic USD export

## Getting a tree into RTX Remix

1. Pick a species and adjust it.
2. In **RTX Remix Export**, choose the quality, up axis and units. They should match the game.
3. Click **Export Remix Mod (.zip)**. The first export of a species takes a few seconds while the textures are built.
4. Attach the tree to a game mesh (the anchor), in one of two ways:
   - **Toolkit:** leave the hash empty. Unzip into your project, then add the `.usda` in `assets/` as a reference on the anchor mesh.
   - **Drop-in mod:** enter the anchor mesh's hash before exporting. Unzip into `rtx-remix/mods/<mod name>/`. The tree replaces that mesh.

The export has AperturePBR materials, DDS textures, octahedral normal maps and leaves that transmit light.

| Quality | Leaf geometry | Use for |
|---|---|---|
| Remix Hero | Folded at the midrib | Trees seen up close |
| Remix Lite | Flat blades, simpler wood | Trees repeated many times |

### Limitations

- Moss, lichen and wound colors are vertex colors, so they are not in the Remix export.
- Barks you drop in are replaced by the species' default bark in the Remix export, with a warning.
- Wind is only in the preview.
- The Remix `.usda` is text and can be around 30 MB for a large tree.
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
npm run cli -- --help
```

The Remix file formats are described in [docs/remix-export-contract.md](docs/remix-export-contract.md).

## License and credits

- Code: [MIT](LICENSE)
- Textures: CC0 and MIT, listed per file set in [ASSETS.md](ASSETS.md)
- Includes code derived from [EZ-Tree](https://github.com/dgreenheck/ez-tree) by Daniel Greenheck and a fork of it, see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)
- Bark scans by Charlotte Baglioni, Dario Barresi, Dimitrios Savva and Rob Tuytel from [Poly Haven](https://polyhaven.com)

TreeSong is not affiliated with or endorsed by NVIDIA.
