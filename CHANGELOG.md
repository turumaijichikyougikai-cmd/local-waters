# Changelog

All notable changes to **Local Waters** are documented here.

## [v5.0.1] — iOS / iPadOS「地元水槽」v5.0.0 (Build 5) Full Feature Parity & Official Web Launch (2026-12-30)

### Added & Changed
- **Native iOS / iPadOS「地元水槽」v5.0.0 (Build 5) Full v5 Feature Parity (`ios/LocalWaters/`)**:
  - Updated `MARKETING_VERSION` to `"5.0.0"` and `CURRENT_PROJECT_VERSION` to `"5"`.
  - Replaced iOS 16+ SF Symbols with universal iOS 15.0+ safe symbols across `GameTypes.swift` and `LocalWatersPreviewApp.swift`.
  - Added full 7-lure horizontal selector (`LureOption`), 7-spot anatomical hook physics badge (`HookSpotInfo`), `ホールド` stamina bar, `HOOK_OUT` toast & advice, primary `給餌ショー` button on all 6 aquariums, tappable `潮汐` cycle pill, `人魚` sparkle toggle, `急襲` action on `cretaceous`, universal puffer/harisenbon tap, and v5 haptics.
  - Default habitat set to `churaumi` (`美ら海`).
  - Verified on iOS Simulator (`iPhone 17 Pro`, `cv-review --mode ui`: `0` warnings) and signed Release deployed to iPhone / iPad devices.
- **Web Bridge (`web/app.js`)**: Forwarded `lure`, `lures`, `mermaid`, `tide`, and `tideState` over `iosBridge` in `applyMeta()`.
- **Official Website & Release Blog**: Published at `https://womnara.com/local-waters/` and `https://womnara.com/blog/2026-12-local-waters-v5/`.

## [v5.0.0] — World Aquariums, Polar 3D Seas & Master Angler Engine (2026-12-30)

### Major Additions
- **20 Underwater Worlds Including 10 Pure Full-3D Polygon Worlds (`web/world3d.js`, zero 2D photo backdrop)**:
  - **Japan Aquariums**: `churaumi` (Okinawa Kuroshio tank), `hakkeijima` (curved 3D glass Aqua Tube escalator + 96-fish sardine illusion), `kasai` (2,200t donut stadium ring + 38 bluefin tuna), `kaiyukan` (9m central volcanic rock pinnacle + mola sunfish).
  - **World Aquariums**: `georgia` (24,000t Ocean Voyager S-curved tunnel), `atlantis` (sunken fluted Doric temple colonnade, fallen drums & amphitheater casting 2048×2048 3D shadows).
  - **Wild & Polar 3D Seas**: `antarctic` (tabular iceberg arches), `arctic` (upgraded from 2D photo to 3D sea-ice pack ceiling & leads), `okiai` (columnar basalt Kuroshio drop-off & `サラシ` whitewater), `kelp` (giant kelp forest).
  - New seamless PBR maps in `web/assets/env/`: `ice_albedo.webp`, `ice_nr.png`, `ruin_albedo.webp`, `ruin_nr.png`.
- **9 New Full-360° PBR 3D Species (Total 78 `.glb` Models)**:
  - `bluefin_tuna`, `buri`, `kanpachi`, `aji`, `emperor_penguin` (underwater wing-flight + plumage bubble trails), `beluga`, `mola`, `eagle_ray`, `haze`.
- **7 Authentic Japanese Fishing Methods & 7-Spot Anatomical Hook Physics (`src/aquarium_server.cpp`, `web/renderer.js`)**:
  - `aoriika`, `dry_fly`, `streamer_fly`, `live_aji` (live bait panic `前アタリ` & drag-screaming runs), `fukase` (surface conical float plunge), `metal_jig` (one-pitch jerk & fall bites), `ishidai_rig` (bottom urchin taps & full rod bend).
  - 7 anatomical hook spots (`kannuki`, `upper_jaw`, `swallow`, `lip_tip`, `lower_jaw`, `foul_dorsal`, `foul_tail`) with distinct slip/tear/abrade/pull physics and new `HOOK_OUT` terminal state.
  - Mouth-engulfment 3D jaw hinge & gill flare (`uJaw`), subtle cavitation streamlines, and live 60fps `3.2×` macro camera PiP (`#macro-cam`).
- **Ontogenetic Aging, Tide/`サラシ` Ecology, 5-Layer Benthic Grounding & Puffer Startle-Only Fix**:
  - Multi-generation cohorts with GPU aging shader (`uAge`, `uMorphKind`): `サンバソウ → イシダイ → 銀ワサ（クチグロ）`, `イシガキダイ → クチジロ`, 출世魚 stages for `buri`/`kanpachi`/`suzuki`/`chinu`/`bluefin_tuna`/`kue`, and salmonid `銀毛 → 婚姻色・鼻曲がり`.
  - Continuous 4-phase tide cycle (`rising_fast`, `high_slack`, `falling_fast`, `low_slack`), wave-set `サラシ` surges, and natural predation bursts (zero permanent deletion).
  - Benthic perch-and-hop AI + `groundContactAt` slope-normal snapping + ventral AO + speed-gated cycloid leg stepping + contact footprints & silt puffs.
  - Fixed perpetual puffer/harisenbon inflation (startle-only on explicit tap/ripple/strike with 25s cooldown).
- **14 Soundscapes, Synchronized Feeding Show & Redesigned Single-Line Liquid Glass UI**:
  - Added `aquarium` and `antarctic` soundscapes (Weddell seal FM calls, iceberg groan, penguin dives), enriched `arctic` with beluga whistles, plus suction-strike, drag-scream, hook-slip & feeding-show foley.
  - Redesigned single-line Liquid Glass command bar (`#dock`, 0px overflow across `1080–2056px` and `390px`), 4 popovers (`水辺・海`, `水族館`, `釣法・潮`, `光・音響`), synchronized `feeding_show`, and live encyclopedia (`#guide`, `G` key).
  - Updated `ios/LocalWaters/Sources/GameTypes.swift` & `CodexPreview` for all 20 habitats.
- **Verification**:
  - Standalone & `AQUARIUM_EMBEDDED` C++20 builds: 0 warnings.
  - HTTP/SSE tests: 2,246/2,246; fast-forward simulation: ~1.23M checks 0 failures; `tests/fishing_game_test.mjs`: 6/6 pass.
  - Ego Lite WebGL2 QA: 78/78 `.glb` HTTP 200, 20/20 habitats `gl.getError() === 0`, `cv-review --mode ui`: 0 warnings.

## [v4.1.0] — Pure Full-3D Polygon World Pilot (`kelp` / 昆布森) (2026-12-30)

### Major Architecture Upgrade
- **100% Pure Full-3D Polygon Underwater World (`web/world3d.js`, `kelp` habitat)**:
  - Eliminated the 2D backdrop photograph and 2D depth cutout in `kelp` (`昆布森`), unifying seabed terrain, TRELLIS 2 rock/arch props, interactive giant kelp forest, overhead water surface, volumetric light shafts, and all 3D creatures inside **one shared Euclidean 3D frustum and hardware Z-buffer (`gl.DEPTH_TEST`)** with off-axis multi-monitor continuity across 3 Macs.
  - Added subtle shared-clock diving parallax plus desktop pointer and mobile gyroscope 3D parallax (`cv-review compare` `68.03%` multi-depth parallax shift across frozen time).
- **TRELLIS 2 Full-360° PBR Environment Assets (`web/assets/env/`, 8.6 MB total)**:
  - `kelp_arch.glb` (9,497 tris), `kelp_boulder_a.glb` (7,500 tris), `kelp_spire.glb` (7,496 tris) canonicalized intact in Blender 5.2.1 (`kept=1/1`, zero pinholes).
  - Seamless two-octave triplanar coastal granite & rippled ocean sand PBR textures (`kelp_rock_albedo.webp`, `kelp_rock_nr.png`, `kelp_sand_albedo.webp`, `kelp_sand_nr.png`) with dynamic `picard` portrait canyon drop tracking `cycle_order`.
  - Botanical translucent golden-amber `Macrocystis pyrifera` frond RGBA atlas (`kelp_frond_atlas.png`) with corrugated bullations, serrated margins, and pear-shaped basal pneumatocyst gas bladder.
- **Interactive 3D Giant Kelp Forest, Real 3D Shadows & Snell's Window**:
  - 84 organic helical 3D stipes + 1,967 instanced corrugated backlit kelp blades swaying in Pacific groundswell and **physically parting in real 3D** around swimming creatures (`uSwimPos` / `uSwimVel[24]` for mermaid, seals, salmon, suzuki, sharks, and sardine bait balls).
  - `2048×2048` `DEPTH_COMPONENT24` directional 3D shadow map with PCF soft shadows cast by rocks, kelp canopy, and swimming creatures onto the seabed, rock arches, and fish (zero feedback-loop errors via dedicated dummy shadow binding during shadow passes).
  - Displaced overhead 3D Gerstner ocean wave ceiling with Snell's window & total internal reflection, plus 3D shadow-modulated volumetric god-ray curtains.
- **Bug Fix**: Fixed `uRipple` (`vec4[4]`, length 16) inadvertently triggering `gl.uniformMatrix4fv` in `renderer.js::_use()`. Restored crisp interactive ripples across all 12 habitats with `gl.getError() === 0`.
- **Synced C++20 Grounding**: Updated `kKelpGround`, `kKelpRocks`, and `kelp` upper swim bound (`{585, 585, 225}`) in `src/aquarium_server.cpp` to match `world3d.js`'s exact analytical heightfield and 3D boulder ledges.
- **Verification**:
  - Standalone & `AQUARIUM_EMBEDDED` C++20 builds: 0 warnings.
  - Ego Lite WebGL2 QA: `gl.getError() === 0` across all 3 screens × 4 lightings + photo-habitat regressions (`reef`, `arctic`, `trench`); Retina DPR 2 (`2400×1552`) median `0.3ms`.
  - OpenCV `cv-review`: `highlight_clip_pct: 0.0%`, `crushed_black_pct: 0.0%`, `grid_artifact_score: 5.69–6.13` (down from `20.00` on 2D photos), 3D parallax diff `68.03%`.

## [v4.0.0] — 12 3D Worlds, 69 Full-3D Species & 12 Scene-Reactive Hydrophone Soundscapes (2026-12-30)

### Major Additions
- **3 Brand-New Panoramic 3D Worlds (Total 12 Habitats & 36 AI Terrain Depth Maps)**:
  - **`mangrove` (`紅樹林` — Iriomote Subtropical Mangrove Estuary)**: submerged prop-root cathedral with `barramundi`, `suzuki`, `chinu`, `bora`, `unagi`, `sardine`, `puffer`, `bera`, `crab`, and `cleaner_shrimp`.
  - **`kelp` (`昆布森` — Towering Giant Kelp Forest)**: sunlit emerald-gold kelp canopy with `seal`, `mermaid`, `sardine` bait ball, `suzuki`, `benizake`, `sake`, `sakuramasu`, `nekozame`, `kasago`, `karei`, `harisenbon`, `iseebi`, `crab`, and `starfish`.
  - **`trench` (`熱水` — 1,500m Hydrothermal Vent Trench)**: abyssal basalt black-smoker vents with `anglerfish`, `hotaruika`, `comb_jelly`, `crystal_jelly`, `sawshark`, `anago`, `ammonite`, vent `crab`, `cleaner_shrimp`, and `starfish`.
  - **`night` (`夜の海` — Bioluminescent Nocturnal Sea)** & **`arctic` (`北極` — Sea-Ice Leads)** joining all 7 existing habitats with calibrated `Depth-Anything-V2-Large` depth maps (36 total `.png` maps).
- **33 New Full-360° PBR 3D Species (Total 69 `.glb` Models)**:
  - **Icons & Polar/Sharks**: `polar_bear` (`QUADRUPED` dog-paddle), `narwhal`, `seal`, `whale_shark`, `hammerhead`, `nekozame`, `sawshark`.
  - **All-Star Salmonids**: `benizake`, `sakuramasu`, `sake`, `brown_trout`, `kawamasu`.
  - **Eels, Pufferfish & Lionfish**: `utsubo`, `anago`, `unagi` (`ANGUILLIFORM` serpentine motion), `harisenbon` (tap/predator-triggered 3D spiky inflation), `minokasago`.
  - **Japanese Coastal, Benthic & Bioluminescent Life**: `sardine` (3D toroidal swirling bait ball with predator cleave & `bait_raid` vacuole split), `hotaruika`, `crystal_jelly`, `comb_jelly` (rainbow ctenophore diffraction), `anglerfish`, `suzuki`, `chinu`, `bora`, `bera`, `kisu`, `hirame`, `karei`, `iseebi`, `cleaner_shrimp`, `crab`, `starfish`.
- **12-Mode Hydrophone-Grade Acoustic Physics & 16Hz Live Scene-Reactive Engine (`web/audio.js`)**:
  - 12 biome-matched soundscapes: `keiryu`, `shitsugen`, `mangrove`, `coral`, `kelp`, `churaumi`, `whale`, `primeval`, `ambient`, `trench`, `arctic`, `suikinkutsu`.
  - Multi-tap early-reflection underwater convolver IR, asymmetric surf + blowhole sub-boom + cobble wash, hollow stone/root gurgle resonators, dispersive sea-ice fracture groans (`420Hz → 48Hz`), black-smoker geothermal jet & mantle tremor, blue-whale infrasonic pulses (`18–54Hz`), and biome birds/frogs (`カワセミ`/`タンチョウ`/`アカショウビン`/`カジカガエル`).
  - **Live 16Hz `updateScene(scene, meta)` coupling**: giant creature hydrodynamic pass-by wake, sardine bait-ball murmuration & `bait_raid` scatter burst, polar-bear paw-stroke slosh sync, creature-anchored cetacean/seal vocalization panning, lighting-reactive reverb & biolum pings, `amazon` aeration/frenzy coupling, and fighting fishing-line tension hum.
- **Expanded Dock, iOS & Quarry Tables**:
  - 12 habitat pills + 12 soundscape pills in a 2-row macOS Liquid Glass dock verified `0px` overflow across `1080px–2056px`.
  - `kQuarry` expanded to 62 entries across 9 fishable worlds; `ios/LocalWaters/` & `CodexPreview` updated to 12 habitats (`MARKETING_VERSION: 4.0.0`).
- **Verification**:
  - Standalone & `AQUARIUM_EMBEDDED` C++20 builds: 0 warnings.
  - 69 `.glb` (`model/gltf-binary`), 36 depth `.png`, 12 habitats × 4 lightings (`gl.getError() === 0` 48/48), 12-mode `OfflineAudioContext` RMS/spectral test (0 NaNs, max peak `0.297`), Ego Lite + `cv-review` QA across showcase & dock renders.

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
