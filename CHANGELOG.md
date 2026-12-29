# Changelog

All notable changes to **Local Waters** are documented here.

## [v2.0.0] — Full 3D Local Waters Engine (2026-12-29)

### Major Upgrades
- **Full-360° Native WebGL2 3D GLB Renderer (Zero Dependencies)**:
  - Upgraded **all 35 swimming species** across all 7 habitats from 2.5D sprites to full-360° PBR 3D `.glb` models (BaseColor + Normal + AO/Roughness/Metallic) with zero-dependency binary glTF 2.0 parsing and true depth-buffered self-occlusion.
  - Head-on U-turns (`yaw ≈ ±90°`) now render with full volumetric anatomy instead of flattening.
- **Clade-Specific GPU Vertex Deformation**:
  - **Cetaceans** (`blue_whale`, `orca`, `dolphin`): vertical fluke heave + flexible fluke tips + steering flippers.
  - **Prehistoric & Marine Reptiles** (`mosasaurus`, `archelon`, `elasmosaurus`, `kronosaurus`, `sea_turtle`): geodesic surface-distance flipper segmentation (zero carapace tearing), four-flipper plesiosaur flight + sinuous neck sway, serpentine mosasaur charge.
  - **Rajiform / Gliders / Cephalopods / Bony Fish** (`manta`, `moorish_idol`, `aoriika`, `ammonite`, `puffer`, `kue`, `itou`, trout, reef & tropical fish): wide wing-chord waves, trailing dorsal banners, jet-propelled mantle & 3D tentacles, 3D radial pufferfish inflation, carangiform tail waves, and backlit fin translucency.
- **3 New Habitats Added (Total 7 Worlds)**:
  - **Tropical Fish Raising Sim (`amazon`)**: persistent water chemistry (`temp_c`, `ph`, `no2`, `o2`, `clarity`, `filter_health`), 4 feed types, water-change bubble surge, piranha feeding frenzy, pufferfish click-to-inflate, and per-fish growth chart (`K` key).
  - **Pelagic Megafauna Ocean (`ocean`)**: sunlit cathedral rays with 3D Blue Whale, Orcas, and Bottlenose Dolphins.
  - **Cretaceous Prehistoric Sea (`cretaceous`)**: Mosasaurus surface-breach ambush (`I` key), Archelon, Elasmosaurus, Kronosaurus, Ichthyosaurus, Ammonite, and Xiphactinus.
- **3-Mac Physical Spatial Surround Audio**:
  - All 3 Macs output synchronized role-voiced spatial audio (Left / Center / Right-Vertical) with world-X distance attenuation and underwater low-pass damping.
- **Top-Anchored macOS Liquid Glass Controller**:
  - Redesigned floating control capsule anchored at `top: 28px` (zero collision with macOS Dock) with multi-layer translucent Liquid Glass optics.
- **Meta-Inspection & Recursive Self-Improvement**:
  - Cross-model + OpenCV (`cv-review`) audit across all 7 habitats, GPU draw-state batching for 120fps-class performance, backlit 3D subsurface optics, and community biotope contribution guide (`CONTRIBUTING.md`).

## [v1.0.0] — Initial Open-Source Release (2026-12-28)
- Multi-Mac C++20 60Hz simulation server + 30Hz SSE sync (`genryu`, `kushiro`, `iso`, `reef`).
- Live river current shader (flowing water surface, waterfall froth, swaying weeds, drifting caustics).
- Japanese fly fishing (`genryu`/`kushiro`) and live-squid Kue fishing (`iso`).
- 6-mode procedural Web Audio soundscape + native macOS `WKWebView` viewer.
