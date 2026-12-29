# Changelog

All notable changes to **Local Waters** are documented here.

## [v3.0.0] — True 3D Scale, 4× Depth Perspective & AI Terrain Occlusion (2026-12-29)

### Major Architecture Upgrades
- **AI 3D Terrain Depth Map Occlusion (`web/assets/depth/*.png` + `web/renderer.js`)**:
  - Generated calibrated `Depth-Anything-V2-Large` depth maps for all 21 backdrops (7 habitats × 3 displays, ~25–65 KB each).
  - Fragment shaders (`BODY_FS` & `FISH_FS`) compare per-pixel 3D creature depth against solid terrain depth (excluding water-surface reflections via `SCENERY` mask) with tight anti-aliased water-edge feathering (`-0.005/+0.011`).
  - Creatures now genuinely swim **through and behind the coral arch (`reef`), behind mossy river boulders (`genryu`), behind submerged driftwood (`kushiro`/`amazon`), and out from behind rocky cave cliffs (`iso`)**.
  - Hooked/fighting fish are smoothly brought to foreground `z = 0.92` so fishing lines and fights remain 100% unobstructed.
- **True Real-World Biological Scale Hierarchy (`src/aquarium_server.cpp`)**:
  - Unified physical camera FOV scales across all 7 habitats:
    - `cretaceous` (~22m vista): Mosasaurus 16m (`~1020`, **5.8×** Mermaid), Elasmosaurus 13m (`~780`), Kronosaurus 11m (`~700`), Archelon 4.5m (`~340`), Mermaid 2.2m (`175`).
    - `ocean` (~26m vista): Blue Whale 27m (`~1480`, **8.5×** Mermaid), Orca 8m (`~490`), Dolphin 3m (`~225`), Mermaid 2.2m (`175`).
    - `reef` / `iso` / `genryu` / `kushiro` / `amazon`: true dive-camera proportions (`Mermaid ~280–290`, `Manta ~440`, `Kue ~245`, `Itou ~230`, `Clownfish ~42`).
- **True 3.8× Camera Depth Perspective, Horizon Floor Table & Speed Parallax**:
  - Expanded Z-volume (`z ∈ [0.22, 1.02]`) with `0.34× → 1.28×` perspective scaling, depth-calibrated floor elevation table (far creatures never float over foreground sand), parallax swim speed scaling, and full-volume Beer-Lambert underwater fog.
  - Retina DPR 2 GPU median **1.28–1.66ms**, `gl.getError() === 0`, normal + `AQUARIUM_EMBEDDED` (iPhone) builds 0 warnings.

## [v2.2.0] — Cinema-Grade Biological 3D Mermaid Princess (2026-12-29)

### Added
- **Ultra-High-Precision Biological 3D Mermaid (`mermaid.glb`, 34,966 tris, 2K PBR)**:
  - Canonicalized with a true horizontal cetacean dolphin fluke, cleanly separated articulated arms/hands, and dorsal flowing hair plume.
- **Cinema Underwater Biomechanics (`MODE.MERMAID`)**:
  - Freediver monofin vertical traveling wave from core through muscular tail into a 90°-lagged flexible horizontal fluke while keeping head & gaze vestibulo-ocular stabilized.
  - Weightless asymmetric underwater arm ballet and buoyant multi-frequency hair halo with turn lag.
  - Dual-material biological shader: warm human-skin subsurface scattering on upper torso/face transitioning seamlessly at the waist into pearlescent iridescent scales, backlit translucent fluke veil, and bioluminescent glow.
  - Deterministic fluke micro-bubble wake across monitor bezels (~0.14ms GPU cost at Retina resolution).
- **C++20 Graceful Patrol AI & `人魚` Toggle (`N` key)**:
  - Unhurried 3-screen sweeping patrol with gentle curiosity toward user water clicks/ripples, smooth 1.3s fade-in/fade-out, per-habitat state (default ON in `ocean` and `reef`, toggleable in all 7 habitats across all synced Macs).
  - Top Liquid Glass controller verified in 2 rows across 52 conditions (`1080px–2056px` widths, 0 overflow).

## [v2.1.0] — Native iPhone 3D Fishing Game & Codex Cloud UI Preview (2026-12-29)

### Major Upgrades
- **Standalone Native iOS App (`ios/LocalWaters/`)**:
  - Embeds the zero-dependency C++20 engine (`AQUARIUM_EMBEDDED`) + native WebGL2 renderer + all 35 full-360° 3D `.glb` models inside a ~51 MB offline-capable SwiftUI iOS app (`xcodegen` project, iOS 17.0+).
  - **1-Tap Mode Switch**: Switch seamlessly between **Standalone (Offline Fishing)** and **Mac 3-Screen LAN Sync** (`spock` / `scotty` / `picard`).
- **Interactive 3D Fishing Game Mechanics (`src/aquarium_server.cpp` + `web/`)**:
  - Playable across 5 3D habitats: `iso` (live Aoriika squid vs Kue/Ishidai/Hiramasa/Gure/Kasago), `genryu` (Dry Fly vs Iwana/Yamame/Rainbow Trout), `kushiro` (Streamer vs Itou/Amemasu), `reef` (Lure vs Silver Jack/Tropical Reef fish), and `cretaceous` (Ancient Lure vs Xiphactinus/Ichthyosaurus/Ammonite).
  - Tap-to-cast water targeting, golden countdown **Hookset (`アワセ！`)** window, live tension & progress meters, 3-step drag (`弱/中/強`), press-and-hold **Reel (`長押しで巻く`)**, line-break / slack-escape physics, and persistent **Catch Encyclopedia (`釣果図鑑`)** with `cm` / `kg` / `C–SSS` ranks.
  - CoreMotion gyroscope 3D camera parallax + CoreHaptics/UIImpactFeedbackGenerator bite & drag feedback + procedural Web Audio reel drag clicks.
- **Codex Cloud iOS Live Preview Support (`ios/CodexPreview/`)**:
  - Self-contained Pure SwiftUI HUD playground (`LocalWatersPreviewApp.swift`) so contributors can live-preview and iterate on the Liquid Glass fishing HUD directly from ChatGPT iOS -> Codex Cloud without Xcode.

## [v2.0.0] — Full 35-Species 3D Local Waters Engine (2026-12-29)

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
