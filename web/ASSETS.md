# Third-party assets in the website

| File in `public/` | What it is | Source | Licence |
| --- | --- | --- | --- |
| `fonts/app.woff`, `fonts/landing.woff`, `landing/wall.ttf` | Instrument Sans, cut down to the characters used | "Copyright 2022 The Instrument Sans Project Authors" (github.com/Instrument/instrument-sans) | SIL Open Font License 1.1, text in `fonts/OFL.txt` |
| `landing/c_diff.webp`, `landing/c_nor.webp` | Concrete wall textures, converted to WebP | [Concrete Wall 008](https://polyhaven.com/a/concrete_wall_008) on Poly Haven, by Charlotte Baglioni (photography) and Dario Barresi (processing): `concrete_wall_008_diff_2k.jpg` and `concrete_wall_008_nor_gl_2k.jpg` | [CC0](https://polyhaven.com/license) |
| `landing/studio.hdr` | Studio light for the 3D scene | [Studio Small 08](https://polyhaven.com/a/studio_small_08) on Poly Haven, by Sergej Majboroda: `studio_small_08_1k.hdr`, unchanged | [CC0](https://polyhaven.com/license) |
| `landing/robot.glb` | The 3D robot | Made for Vigil with a Blender script; no third-party parts | The repository's (BSD-3-Clause-Clear, `package.json`) |
| `brand/tesla.svg` | Tesla mark beside the share's name, shape unchanged, shown in the site's text colour | [Simple Icons](https://simpleicons.org/?q=tesla) 15.22.0, `icons/tesla.svg`, unchanged (fetched 2026-12-30) | File: [CC0 1.0](https://github.com/simple-icons/simple-icons/blob/develop/LICENSE.md). The mark is a trademark of Tesla, Inc.; Vigil is not affiliated with or endorsed by Tesla |

Checked on 2026-12-29: the two source JPGs and the HDR in the design folder have the same MD5 as the files Poly Haven's public API lists (`9e834dad5c07a3ba452a2ad0f1454c9f`, `deca87f9fa074c7f041d23178f74ec95`, `de3ba64222895aca876b1d1c2e0cf81a`). `studio.hdr` is that HDR byte for byte; the two WebP files match the JPGs picture for picture.
