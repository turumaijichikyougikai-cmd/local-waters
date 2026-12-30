// WebGL2 aquarium renderer (falls back to WebGL1).
//
// Fish are photographs wrapped on a 32x12 mesh that is inflated into a real 3D body: the mesh gets
// its thickness from the silhouette, bends along a 12-segment spine and is rotated by the simulated
// yaw, so a U-turn shows the fish turning toward or away from the viewer instead of flipping.
// The giants listed in MODELS_3D are real 3D meshes (glTF binaries) that share the same pose, spine and water.
//
// Coordinates: world x right / y down (as sent by the server). Inside the shaders a body is
// F(orward), U(p), S(ide) in body lengths, then X right, Y up, Z toward the viewer.
(() => {
  "use strict";

  const GRID_U = 32;
  const GRID_V = 12;
  const TAU = Math.PI * 2;
  const MODE = { CARANGIFORM: 0, RAJIFORM: 1, CHELONIAN: 2, GLIDER: 3, CEPHALOPOD: 4, CETACEAN: 5, PLESIOSAUR: 6, MERMAID: 7, FLATFISH: 8, BENTHIC: 9, MEDUSA: 10, ANGUILLIFORM: 11, QUADRUPED: 12 };

  // thick: half body width / length.  amp: head and tail sweep, waves along the body, envelope power.
  // pec: pectoral fin root u, v, radius, flutter.  gloss: wet-scale highlight.  beat: cruising tail-beat Hz.
  // perch: lies on the rocks, so the stone it rests on is allowed to be this much nearer without hiding it.
  const SPECIES = {
    manta:         { mode: 1, thick: 0.050, amp: [0.000, 0.05, 3.2, 2.6], pec: [0, 0, 0.1, 0],            gloss: 0.30, beat: 0.25 },
    sea_turtle:    { mode: 2, thick: 0.150, amp: [0.000, 0.00, 1.0, 1.0], pec: [0, 0, 0.1, 0],            gloss: 0.22, beat: 0.35 },
    blue_tang:     { mode: 0, thick: 0.085, amp: [0.010, 0.12, 5.0, 2.1], pec: [0.70, 0.55, 0.13, 0.030], gloss: 0.42, beat: 1.20 },
    clownfish:     { mode: 0, thick: 0.115, amp: [0.022, 0.15, 5.4, 1.6], pec: [0.70, 0.60, 0.16, 0.045], gloss: 0.34, beat: 1.75 },
    moorish_idol:  { mode: 3, thick: 0.060, amp: [0.006, 0.09, 4.6, 2.3], pec: [0.66, 0.55, 0.12, 0.030], gloss: 0.34, beat: 0.90 },
    emperor_angel: { mode: 0, thick: 0.080, amp: [0.006, 0.09, 4.8, 2.4], pec: [0.74, 0.58, 0.13, 0.034], gloss: 0.36, beat: 0.75 },
    silver_jack:   { mode: 0, thick: 0.088, amp: [0.012, 0.14, 5.2, 2.3], pec: [0.70, 0.58, 0.12, 0.012], gloss: 1.00, beat: 1.70 },
    // Japanese rocky shore
    kue:           { mode: 0, thick: 0.128, amp: [0.006, 0.11, 4.0, 2.7], pec: [0.63, 0.57, 0.12, 0.040], gloss: 0.16, beat: 0.42 },
    ishidai:       { mode: 0, thick: 0.084, amp: [0.008, 0.11, 4.9, 2.3], pec: [0.68, 0.64, 0.12, 0.036], gloss: 0.44, beat: 1.20 },
    ishigakidai:   { mode: 0, thick: 0.086, amp: [0.008, 0.11, 4.9, 2.3], pec: [0.68, 0.64, 0.12, 0.036], gloss: 0.38, beat: 1.15 },
    gure:          { mode: 0, thick: 0.098, amp: [0.011, 0.12, 5.1, 2.1], pec: [0.72, 0.58, 0.12, 0.030], gloss: 0.26, beat: 2.00 },
    hiramasa:      { mode: 0, thick: 0.092, amp: [0.008, 0.13, 5.8, 3.0], pec: [0.72, 0.56, 0.08, 0.010], gloss: 0.95, beat: 1.90 },
    kasago:        { mode: 0, perch: 0.12, thick: 0.125, amp: [0.004, 0.06, 4.6, 2.6], pec: [0.62, 0.62, 0.15, 0.065], gloss: 0.14, beat: 0.95 },
    // pec for the squid: where the arms begin (from the mantle tip), arm sway, fin ripple, unused
    aoriika:       { mode: 4, thick: 0.062, amp: [0.000, 0.02, 3.0, 2.0], pec: [0.56, 0.055, 0.020, 0],   gloss: 0.62, beat: 0.80 },
    // Mountain stream and marshland river
    iwana:         { mode: 0, thick: 0.100, amp: [0.012, 0.13, 5.4, 2.1], pec: [0.70, 0.66, 0.10, 0.034], gloss: 0.40, beat: 1.25 },
    yamame:        { mode: 0, thick: 0.092, amp: [0.011, 0.13, 5.6, 2.2], pec: [0.71, 0.66, 0.10, 0.028], gloss: 0.80, beat: 1.60 },
    rainbow_trout: { mode: 0, thick: 0.098, amp: [0.010, 0.13, 5.5, 2.2], pec: [0.71, 0.66, 0.10, 0.026], gloss: 0.66, beat: 1.70 },
    amemasu:       { mode: 0, thick: 0.098, amp: [0.012, 0.13, 5.4, 2.1], pec: [0.70, 0.66, 0.10, 0.034], gloss: 0.48, beat: 1.20 },
    itou:          { mode: 0, thick: 0.092, amp: [0.008, 0.12, 5.8, 2.3], pec: [0.75, 0.66, 0.08, 0.026], gloss: 0.42, beat: 0.50 },
    kajika:        { mode: 0, perch: 0.12, thick: 0.130, amp: [0.004, 0.06, 4.6, 2.5], pec: [0.62, 0.62, 0.16, 0.070], gloss: 0.12, beat: 0.95 },
    // Flies. The streamer borrows the squid's rig: feathers trail from the head and breathe.
    dry_fly:       { mode: 0, thick: 0.060, amp: [0.000, 0.00, 1.0, 1.0], pec: [0, 0, 0.1, 0],            gloss: 0.20, beat: 1.00 },
    streamer_fly:  { mode: 4, thick: 0.045, amp: [0.000, 0.03, 4.0, 1.6], pec: [0.30, 0.060, 0.014, 0],   gloss: 0.34, beat: 1.00 },
    // glint: how much brighter the scales flash in a feeding frenzy.
    // vivid: extra saturation.  lap: how far the two flanks overlap along the outline (hides the seam head-on).
    //  matte: scale at which a hard cut-out edge is smoothed before use.
    // Planted tropical tank. ball: radius of an inflated pufferfish / its length.
    arowana:       { mode: 0, thick: 0.074, amp: [0.013, 0.115, 7.4, 1.35], pec: [0.72, 0.74, 0.12, 0.030], gloss: 0.95, beat: 0.62, vivid: 1.45, lap: 0.20 },
    pirarucu:      { mode: 0, thick: 0.096, amp: [0.006, 0.100, 6.2, 1.70], pec: [0.76, 0.86, 0.09, 0.026], gloss: 0.55, beat: 0.24, vivid: 1.25, lap: 0.20 },
    piranha:       { mode: 0, thick: 0.094, amp: [0.010, 0.120, 4.9, 2.20], pec: [0.66, 0.74, 0.11, 0.030], gloss: 0.95, beat: 1.25, vivid: 1.30, lap: 0.20, glint: 1.6 },
    barramundi:    { mode: 0, thick: 0.100, amp: [0.008, 0.115, 5.0, 2.30], pec: [0.62, 0.62, 0.11, 0.034], gloss: 0.80, beat: 0.62, lap: 0.20 },
    puffer:        { mode: 0, thick: 0.120, amp: [0.002, 0.070, 4.6, 2.70], pec: [0.60, 0.50, 0.14, 0.075], gloss: 0.40, beat: 1.50, vivid: 1.15, ball: 0.335, lap: 0.20 },
    // Whales and dolphins beat their flukes up and down. pec: flipper root u, v, radius, sweep.
    // lift: how far the tail is raised out of the downstroke the photo was taken in.
    blue_whale:    { mode: 5, thick: 0.088, amp: [0.006, 0.070, 2.5, 1.90], pec: [0.68, 0.72, 0.20, 0.030], gloss: 0.26, beat: 0.16, lift: 0.050, matte: 2, lap: 0.42 },
    orca:          { mode: 5, thick: 0.108, amp: [0.010, 0.092, 2.7, 2.00], pec: [0.70, 0.74, 0.18, 0.030], gloss: 0.55, beat: 0.45, lift: 0.085, matte: 1, lap: 0.36 },
    dolphin:       { mode: 5, thick: 0.092, amp: [0.013, 0.100, 2.9, 2.00], pec: [0.68, 0.76, 0.16, 0.026], gloss: 0.55, beat: 1.00, lift: 0.080, matte: 1, lap: 0.36 },
    // Cretaceous sea. bank: roll into a turn.  flex: how far a turn bends the body (a shell not at all).
    mosasaurus:    { mode: 0, thick: 0.115, amp: [0.010, 0.105, 5.4, 1.55], pec: [0.64, 0.72, 0.10, 0.022], gloss: 0.36, beat: 0.28, lap: 0.28, matte: 2, trim: 0.34, bank: 0.42 },
    // Plesiosaurs row with four wings. pec: where the neck begins, its sway, stroke of the wings, reach of a wing across its axis.
    // limbs: shoulder and tip of the front wing, then of the hind wing (u, v).
    elasmosaurus:  { mode: 6, thick: 0.098, amp: [0.002, 0.030, 3.4, 2.00], pec: [0.56, 0.026, 0.40, 0.085], gloss: 0.34, beat: 0.34, lap: 0.36, matte: 2, trim: 0.34, bank: 0.30, limbs: [0.535, 0.50, 0.385, 0.98, 0.285, 0.50, 0.145, 0.86] },
    archelon:      { mode: 2, thick: 0.145, amp: [0.000, 0.00, 1.0, 1.0], pec: [0, 0, 0.1, 0],            gloss: 0.24, beat: 0.28, lap: 0.32, matte: 2, trim: 0.34 },
    kronosaurus:   { mode: 6, thick: 0.130, amp: [0.006, 0.062, 4.0, 1.90], pec: [0.68, 0.007, 0.34, 0.090], gloss: 0.28, beat: 0.34, lap: 0.36, matte: 2, trim: 0.34, bank: 0.28, limbs: [0.63, 0.50, 0.435, 0.98, 0.29, 0.44, 0.115, 0.85] },
    ichthyosaurus: { mode: 0, thick: 0.095, amp: [0.008, 0.125, 5.2, 2.60], pec: [0.66, 0.72, 0.09, 0.016], gloss: 0.65, beat: 1.55, lap: 0.20 },
    // coil: the squid's rig turned round. The shell behind u = pec.x is rigid, the arms ahead of it stream out.
    ammonite:      { mode: 4, thick: 0.150, amp: [0.000, 0.00, 1.0, 1.0], pec: [0.60, 0.050, 0, 1],       gloss: 0.42, beat: 0.40, lap: 0.20, flex: 0 },
    xiphactinus:   { mode: 0, thick: 0.090, amp: [0.008, 0.125, 5.4, 2.40], pec: [0.70, 0.78, 0.09, 0.018], gloss: 0.92, beat: 1.45, lap: 0.20 },
    // The mermaid kicks like a freediver with a monofin: slow, from the ribs down. amp: unused, sweep of the flukes,
    // wave number, envelope power, all measured from the ribs instead of the snout.
    mermaid:        { mode: 7, thick: 0.070, amp: [0.000, 0.096, 4.7, 1.55], pec: [0, 0, 0.1, 0],            gloss: 0.50, beat: 0.48, lap: 0.20, bank: 0.42 },
    // Bait ball
    sardine:        { mode: 0, thick: 0.082, amp: [0.010, 0.14, 5.4, 2.2],   pec: [0.70, 0.58, 0.10, 0.012], gloss: 1.05, glint: 2.2, beat: 2.4, bank: 0.30 },
    // Bioluminescent night
    hotaruika:      { mode: 4, thick: 0.068, amp: [0.000, 0.02, 3.2, 2.0],   pec: [0.54, 0.055, 0.022, 0],   gloss: 0.58, beat: 1.15, glow: 1.45 },
    crystal_jelly:  { mode: 10, thick: 0.22, amp: [0, 0.05, 3.0, 1.5],       pec: [0, 0, 0, 0],              gloss: 0.72, beat: 0.44, glow: 1.80, vivid: 1.18 },
    comb_jelly:     { mode: 10, thick: 0.28, amp: [0, 0.04, 2.6, 1.4],       pec: [0, 0, 0, 1],              gloss: 0.85, beat: 0.50, glow: 1.90, vivid: 1.25 },
    anglerfish:     { mode: 0, thick: 0.16,  amp: [0.006, 0.10, 3.8, 2.4],   pec: [0.60, 0.55, 0.14, 0.04],  gloss: 0.34, beat: 0.65, glow: 0.60, vivid: 1.08 },
    // Japanese coastal swimmers
    suzuki:         { mode: 0, thick: 0.095, amp: [0.008, 0.125, 5.2, 2.4],  pec: [0.70, 0.58, 0.11, 0.020], gloss: 0.94, beat: 1.45, bank: 0.22 },
    chinu:          { mode: 0, thick: 0.096, amp: [0.008, 0.115, 4.9, 2.3],  pec: [0.68, 0.60, 0.12, 0.028], gloss: 0.70, beat: 1.25, bank: 0.18 },
    bora:           { mode: 0, thick: 0.094, amp: [0.010, 0.120, 5.2, 2.3],  pec: [0.70, 0.58, 0.10, 0.020], gloss: 0.82, beat: 1.60 },
    bera:           { mode: 0, thick: 0.088, amp: [0.012, 0.130, 5.3, 2.0],  pec: [0.68, 0.60, 0.12, 0.036], gloss: 0.54, beat: 1.75, vivid: 1.18 },
    kisu:           { mode: 0, thick: 0.082, amp: [0.012, 0.130, 5.6, 2.1],  pec: [0.70, 0.60, 0.10, 0.024], gloss: 0.78, beat: 1.85 },
    // Flatfish (horizontal body lying flat in glTF XZ, dorsal up +Y, mouth +X)
    hirame:         { mode: 8, perch: 0.16, thick: 0.065, amp: [0.005, 0.065, 5.0, 1.4], pec: [0, 0, 0.1, 0], gloss: 0.32, beat: 0.75, vivid: 1.02 },
    karei:          { mode: 8, perch: 0.16, thick: 0.062, amp: [0.005, 0.060, 5.0, 1.4], pec: [0, 0, 0.1, 0], gloss: 0.30, beat: 0.72, vivid: 1.02 },
    // Benthic crawlers (clinging/walking on rock ledges)
    iseebi:         { mode: 9, perch: 0.18, thick: 0.14,  amp: [0, 0.02, 2.8, 1.6],      pec: [0.18, 0.08, 0, 0], gloss: 0.50, beat: 0.50, vivid: 1.12 },
    cleaner_shrimp: { mode: 9, perch: 0.18, thick: 0.11,  amp: [0, 0.03, 3.2, 1.4],      pec: [0.15, 0.10, 0, 1], gloss: 0.62, beat: 1.15, vivid: 1.24 },
    crab:           { mode: 9, perch: 0.18, thick: 0.16,  amp: [0, 0.01, 2.0, 1.2],      pec: [0.25, 0.02, 0, 2], gloss: 0.42, beat: 0.55, vivid: 1.08 },
    starfish:       { mode: 9, perch: 0.18, thick: 0.09,  amp: [0, 0.005, 1.5, 1.2],     pec: [0, 0.01, 0, 3],    gloss: 0.24, beat: 0.18, vivid: 1.20 },
    // Wave 2: Arctic, sharks, eels, pufferfish, lionfish & salmonids
    whale_shark:    { mode: 0, thick: 0.11,  amp: [0.004, 0.095, 3.8, 2.3], pec: [0.64, 0.72, 0.18, 0.015], gloss: 0.34, beat: 0.24, bank: 0.24, glow: 0.22, vivid: 1.04 },
    narwhal:        { mode: 5, thick: 0.095, amp: [0.000, 0.088, 3.0, 2.8], pec: [0.56, 0.72, 0.12, 0.025], lift: 0.05, gloss: 0.48, beat: 0.55, glow: 0.16 },
    polar_bear:     { mode: 12, thick: 0.15, amp: [0.000, 0.025, 2.4, 1.8], pec: [0, 0, 0, 0],              gloss: 0.22, beat: 0.48, glow: 0.30, vivid: 1.02 },
    seal:           { mode: 0, thick: 0.125, amp: [0.008, 0.125, 4.0, 2.0], pec: [0.66, 0.74, 0.14, 0.025], gloss: 0.56, beat: 0.95, bank: 0.55, glow: 0.18 },
    hammerhead:     { mode: 0, thick: 0.092, amp: [0.020, 0.125, 4.8, 2.2], pec: [0.66, 0.74, 0.14, 0.015], gloss: 0.52, beat: 0.85, bank: 0.34 },
    nekozame:       { mode: 0, perch: 0.14, thick: 0.120, amp: [0.006, 0.115, 4.8, 2.2], pec: [0.64, 0.72, 0.16, 0.028], gloss: 0.28, beat: 0.80, vivid: 1.06 },
    sawshark:       { mode: 0, perch: 0.10, thick: 0.085, amp: [0.000, 0.110, 4.8, 2.9], pec: [0.56, 0.72, 0.14, 0.018], gloss: 0.36, beat: 0.95 },
    harisenbon:     { mode: 0, thick: 0.135, amp: [0.003, 0.075, 4.6, 2.6], pec: [0.60, 0.54, 0.14, 0.068], gloss: 0.34, beat: 1.45, vivid: 1.12, ball: 0.355 },
    utsubo:         { mode: 11, perch: 0.12, thick: 0.072, amp: [0.012, 0.110, 8.2, 0.85], pec: [0, 0, 0, 0], gloss: 0.46, beat: 0.68, vivid: 1.10 },
    anago:          { mode: 11, perch: 0.12, thick: 0.062, amp: [0.014, 0.118, 8.8, 0.80], pec: [0, 0, 0, 0], gloss: 0.56, beat: 1.05 },
    unagi:          { mode: 11, perch: 0.12, thick: 0.064, amp: [0.014, 0.118, 8.8, 0.80], pec: [0, 0, 0, 0], gloss: 0.68, beat: 1.08, vivid: 1.06 },
    minokasago:     { mode: 3, thick: 0.095, amp: [0.004, 0.075, 4.2, 2.2], pec: [0.62, 0.56, 0.16, 0.045], gloss: 0.38, beat: 0.62, vivid: 1.16, glow: 1.15 },
    benizake:       { mode: 0, thick: 0.096, amp: [0.010, 0.130, 5.5, 2.2], pec: [0.70, 0.66, 0.10, 0.028], gloss: 0.62, beat: 1.25, vivid: 1.24, bank: 0.22 },
    sakuramasu:     { mode: 0, thick: 0.095, amp: [0.010, 0.130, 5.6, 2.2], pec: [0.70, 0.66, 0.10, 0.028], gloss: 0.84, beat: 1.35, vivid: 1.12, bank: 0.26 },
    sake:           { mode: 0, thick: 0.098, amp: [0.009, 0.128, 5.4, 2.2], pec: [0.70, 0.66, 0.10, 0.026], gloss: 0.58, beat: 1.15, vivid: 1.16, bank: 0.20 },
    brown_trout:    { mode: 0, thick: 0.096, amp: [0.010, 0.130, 5.5, 2.2], pec: [0.70, 0.66, 0.10, 0.028], gloss: 0.56, beat: 1.30, vivid: 1.14, bank: 0.22 },
    kawamasu:       { mode: 0, thick: 0.096, amp: [0.011, 0.132, 5.5, 2.1], pec: [0.70, 0.66, 0.10, 0.030], gloss: 0.54, beat: 1.35, vivid: 1.20, bank: 0.22 },
    // Offshore rock, polar seas and the great aquariums. A tuna is a stiff spindle that beats only its tail;
    // the penguin flies on its flippers; the sunfish sculls with dorsal and anal fin.
    bluefin_tuna:   { mode: 0, thick: 0.128, amp: [0.002, 0.105, 5.4, 3.7], pec: [0.68, 0.56, 0.10, 0.006], gloss: 1.85, beat: 2.10, bank: 0.34 },
    buri:           { mode: 0, thick: 0.105, amp: [0.006, 0.122, 5.6, 3.0], pec: [0.70, 0.58, 0.09, 0.012], gloss: 1.60, beat: 1.75, bank: 0.28 },
    kanpachi:       { mode: 0, thick: 0.108, amp: [0.006, 0.120, 5.5, 2.9], pec: [0.70, 0.58, 0.09, 0.012], gloss: 1.50, beat: 1.60, bank: 0.26 },
    aji:            { mode: 0, thick: 0.090, amp: [0.010, 0.135, 5.5, 2.3], pec: [0.70, 0.58, 0.10, 0.014], gloss: 1.65, beat: 2.30, bank: 0.26 },
    emperor_penguin: { mode: 2, thick: 0.150, amp: [0.000, 0.00, 1.0, 1.0], pec: [0, 0, 0.1, 0],            gloss: 0.42, beat: 0.95, bank: 0.30 },
    beluga:         { mode: 5, thick: 0.118, amp: [0.004, 0.088, 2.8, 2.30], pec: [0.66, 0.72, 0.14, 0.028], gloss: 0.64, beat: 0.50, lift: 0.05, glow: 0.20 },
    mola:           { mode: 3, thick: 0.090, amp: [0.000, 0.028, 2.6, 3.20], pec: [0.62, 0.52, 0.10, 0.020], gloss: 0.48, beat: 0.36, bank: 0.08 },
    eagle_ray:      { mode: 1, thick: 0.060, amp: [0.000, 0.05, 3.2, 2.6], pec: [0, 0, 0.1, 0],            gloss: 0.42, beat: 0.42 },
    // Two more the simulation knows. Until they have bodies of their own they borrow one (see stand in MODELS_3D).
    humpback:       { mode: 5, thick: 0.110, amp: [0.004, 0.078, 2.6, 2.00], pec: [0.66, 0.74, 0.20, 0.030], gloss: 0.34, beat: 0.24, lift: 0.050 },
    napoleon:       { mode: 0, thick: 0.092, amp: [0.006, 0.105, 4.7, 2.3], pec: [0.68, 0.60, 0.13, 0.036], gloss: 0.42, beat: 0.70 },
    // pec.w 4: a goby, which props itself on its pelvic disc and sculls only when it hops
    haze:           { mode: 9, perch: 1, thick: 0.095, amp: [0, 0.05, 5.2, 1.8], pec: [0, 0.03, 0, 4],      gloss: 0.36, beat: 1.10 },
  };

  // Colours are display-space; the shaders square them into approximate linear light.
  // murk: how fast distance swallows colour and contrast (1 = sea water).
  // Species that exist as real 3D bodies: assets/models/<species>.glb, one mesh of length 1 with the nose at
  // x = +0.5, the back at +y and the right flank at +z. Mode, beat and spine wave come from SPECIES; while a
  // model loads, or if it is missing, the photograph above is drawn instead. To add one, drop in the file and
  // add a line here.
  // fore / hind: the pair of flippers whose outermost point lies between x0 and x1; reach is the distance
  // over the skin from there to the shoulder.  amp, lift, gloss, vivid (colour strength): override SPECIES.  bump: relief strength.
  // glow: how much light passes through thin fins and edges (1 = fish).  bank: roll into a turn, which makes scales flash.
  // hair: where trailing hair lies: x of its loose ends and of the hairline, lowest y, distance over the skin from the scalp to a loose lock.
  const MODELS_3D = {
    // The princess, at home in every habitat. fore: her arms, from the hands to the shoulders.
    mermaid:       { fore: [0.04, 0.20, 0.29], hair: [0.20, 0.42, 0.030, 0.17], bump: 0.50, gloss: 0.50, vivid: 1.02, glow: 0.55 },
    // Pelagic ocean (all 3 cetaceans in full 3D)
    blue_whale:    { fore: [0.04, 0.24, 0.16], bump: 0.40, gloss: 0.32, glow: 0.12 },
    orca:          { fore: [0.15, 0.32, 0.13], bump: 0.35, glow: 0.12 },
    dolphin:       { fore: [0.10, 0.28, 0.12], bump: 0.35, gloss: 0.58, glow: 0.15 },
    // Cretaceous sea (all 7 species in full 3D)
    mosasaurus:    { fore: [0.08, 0.26, 0.17], hind: [-0.20, -0.09, 0.13], vivid: 0.60, gloss: 0.50, glow: 0.25 },
    archelon:      { fore: [0.03, 0.30, 0.38], hind: [-0.48, -0.33, 0.20], vivid: 0.82, gloss: 0.32, glow: 0.20 },
    elasmosaurus:  { fore: [-0.08, 0.08, 0.17], hind: [-0.34, -0.18, 0.15], vivid: 0.82, gloss: 0.42, bump: 0.55, glow: 0.25 },
    kronosaurus:   { fore: [0.04, 0.20, 0.21], hind: [-0.32, -0.16, 0.19], vivid: 0.80, gloss: 0.42, bump: 0.60, glow: 0.25 },
    ichthyosaurus: { fore: [0.06, 0.24, 0.14], bump: 0.45, gloss: 0.62, vivid: 0.86, glow: 0.25 },
    ammonite:      { bump: 0.65, gloss: 0.38, vivid: 0.92, glow: 0.45 },
    xiphactinus:   { bump: 0.45, gloss: 0.85, vivid: 0.90, bank: 0.22 },
    // Planted tropical tank (all 5 species in full 3D)
    puffer:        { fore: [0.08, 0.26, 0.11], bump: 0.45, gloss: 0.45 },
    arowana:       { fore: [0.10, 0.28, 0.09], bump: 0.45, gloss: 0.90, vivid: 1.15 },
    pirarucu:      { fore: [0.10, 0.28, 0.08], bump: 0.50, gloss: 0.60, vivid: 1.08 },
    barramundi:    { bump: 0.45, gloss: 0.78, vivid: 0.96 },
    piranha:       { bump: 0.45, gloss: 0.88, vivid: 1.12, bank: 0.22 },
    // Japanese rocky shore / Iso (all 7 species in full 3D)
    kue:           { bump: 0.55, gloss: 0.26, vivid: 0.92, glow: 0.90 },
    ishidai:       { bump: 0.45, gloss: 0.46, vivid: 0.96 },
    ishigakidai:   { bump: 0.45, gloss: 0.42, vivid: 0.94 },
    gure:          { bump: 0.42, gloss: 0.32, vivid: 0.94 },
    hiramasa:      { bump: 0.38, gloss: 0.88, vivid: 0.98, bank: 0.24 },
    kasago:        { fore: [-0.02, 0.16, 0.13], bump: 0.65, gloss: 0.22, vivid: 0.96 },
    aoriika:       { bump: 0.32, gloss: 0.62, vivid: 0.96, glow: 1.25 },
    // Mountain headwaters & Kushiro marshland (all 6 species in full 3D)
    itou:          { bump: 0.45, gloss: 0.46, vivid: 0.96 },
    iwana:         { bump: 0.42, gloss: 0.44, vivid: 0.98, bank: 0.18 },
    yamame:        { bump: 0.40, gloss: 0.74, vivid: 1.00, bank: 0.24 },
    rainbow_trout: { bump: 0.42, gloss: 0.64, vivid: 0.98, bank: 0.20 },
    amemasu:       { bump: 0.42, gloss: 0.48, vivid: 0.98, bank: 0.18 },
    kajika:        { fore: [-0.02, 0.16, 0.13], bump: 0.60, gloss: 0.20, vivid: 0.94 },
    // Coral reef (all 7 species in full 3D)
    manta:         { bump: 0.38, gloss: 0.36, vivid: 0.92, glow: 0.35 },
    sea_turtle:    { fore: [0.02, 0.28, 0.34], hind: [-0.48, -0.30, 0.18], bump: 0.55, gloss: 0.30, vivid: 0.92, glow: 0.35 },
    blue_tang:     { bump: 0.36, gloss: 0.44, vivid: 1.06 },
    clownfish:     { bump: 0.38, gloss: 0.40, vivid: 1.08 },
    moorish_idol:  { bump: 0.36, gloss: 0.38, vivid: 1.02 },
    emperor_angel: { bump: 0.40, gloss: 0.40, vivid: 1.04 },
    silver_jack:   { bump: 0.35, gloss: 0.92, vivid: 0.96, bank: 0.26 },
    // Bait ball
    sardine:        { bump: 0.30, gloss: 1.05, vivid: 0.98, bank: 0.30 },
    // Bioluminescent night
    hotaruika:      { bump: 0.28, gloss: 0.58, vivid: 1.08, glow: 1.45, glowKind: 1 },
    crystal_jelly:  { bump: 0.22, gloss: 0.72, vivid: 1.18, glow: 1.80 },
    comb_jelly:     { bump: 0.24, gloss: 0.85, vivid: 1.25, glow: 1.90 },
    anglerfish:     { bump: 0.58, gloss: 0.34, vivid: 1.08, glow: 0.60, glowKind: 2 },
    // Japanese coastal swimmers
    suzuki:         { bump: 0.38, gloss: 0.94, vivid: 0.98, bank: 0.22 },
    chinu:          { bump: 0.42, gloss: 0.70, vivid: 0.96, bank: 0.18 },
    bora:           { bump: 0.36, gloss: 0.82, vivid: 0.96 },
    bera:           { bump: 0.38, gloss: 0.54, vivid: 1.18 },
    kisu:           { bump: 0.34, gloss: 0.78, vivid: 0.98 },
    // Flatfish
    hirame:         { bump: 0.55, gloss: 0.32, vivid: 1.02 },
    karei:          { bump: 0.55, gloss: 0.30, vivid: 1.02 },
    // Benthic crawlers
    iseebi:         { bump: 0.62, gloss: 0.50, vivid: 1.12 },
    cleaner_shrimp: { bump: 0.40, gloss: 0.62, vivid: 1.24 },
    crab:           { bump: 0.64, gloss: 0.42, vivid: 1.08 },
    starfish:       { bump: 0.68, gloss: 0.24, vivid: 1.20 },
    // Wave 2: Arctic, sharks, eels, pufferfish, lionfish & salmonids (all 17 in full 3D)
    whale_shark:    { bump: 0.45, gloss: 0.34, bank: 0.24, glow: 0.22, vivid: 1.04 },
    narwhal:        { fore: [0.02, 0.18, 0.11], bump: 0.40, gloss: 0.48, glow: 0.16 },
    polar_bear:     { fore: [0.04, 0.28, 0.26], hind: [-0.48, -0.24, 0.20], bump: 0.50, gloss: 0.22, glow: 0.30, vivid: 1.02 },
    seal:           { fore: [0.08, 0.26, 0.13], bump: 0.42, gloss: 0.56, bank: 0.55, glow: 0.18 },
    hammerhead:     { bump: 0.42, gloss: 0.52, bank: 0.34 },
    nekozame:       { bump: 0.58, gloss: 0.28, vivid: 1.06 },
    sawshark:       { bump: 0.50, gloss: 0.36 },
    harisenbon:     { fore: [0.08, 0.26, 0.11], bump: 0.62, gloss: 0.34, vivid: 1.12 },
    utsubo:         { bump: 0.55, gloss: 0.46, vivid: 1.10 },
    anago:          { bump: 0.42, gloss: 0.56 },
    unagi:          { bump: 0.40, gloss: 0.68, vivid: 1.06 },
    minokasago:     { bump: 0.55, gloss: 0.38, vivid: 1.16, glow: 1.15 },
    benizake:       { bump: 0.42, gloss: 0.62, vivid: 1.24, bank: 0.22 },
    sakuramasu:     { bump: 0.40, gloss: 0.84, vivid: 1.12, bank: 0.26 },
    sake:           { bump: 0.44, gloss: 0.58, vivid: 1.16, bank: 0.20 },
    brown_trout:    { bump: 0.42, gloss: 0.56, vivid: 1.14, bank: 0.22 },
    kawamasu:       { bump: 0.42, gloss: 0.54, vivid: 1.20, bank: 0.22 },
    // Offshore rock, polar seas and the great aquariums
    bluefin_tuna:   { bump: 0.30, gloss: 1.85, vivid: 1.02, bank: 0.34, glow: 0.55 },
    buri:           { bump: 0.34, gloss: 1.60, vivid: 1.00, bank: 0.28 },
    kanpachi:       { bump: 0.34, gloss: 1.50, vivid: 1.00, bank: 0.26 },
    aji:            { bump: 0.32, gloss: 1.65, vivid: 1.02, bank: 0.26 },
    emperor_penguin: { fore: [-0.02, 0.22, 0.24], hind: [-0.50, -0.36, 0.09], bump: 0.40, gloss: 0.42, vivid: 1.04, glow: 0.14 },
    beluga:         { fore: [0.06, 0.26, 0.13], bump: 0.22, gloss: 0.64, vivid: 0.96, glow: 0.20 },
    mola:           { bump: 0.46, gloss: 0.48, vivid: 0.94, glow: 0.45 },
    eagle_ray:      { bump: 0.40, gloss: 0.42, vivid: 1.02, glow: 0.35 },
    humpback:       { stand: "blue_whale", fore: [0.04, 0.24, 0.16], bump: 0.50, gloss: 0.34, glow: 0.12 },
    napoleon:       { stand: "bera", bump: 0.42, gloss: 0.42, vivid: 1.04 },
    haze:           { bump: 0.48, gloss: 0.36, vivid: 1.00 },
  };

  // How a species changes with age (uMorphKind). 1 ishidai: bars fade to silver.  2 ishigakidai: spots fade to slate.
  // 3: deeper body and richer patina.  4 salmon: sea-run chrome, later the colours and the hooked jaw of the spawning run.
  const MORPH = {
    ishidai: 1, ishigakidai: 2, kue: 3, buri: 3, kanpachi: 3, suzuki: 3, chinu: 3, bluefin_tuna: 3, sake: 4, benizake: 4, sakuramasu: 4,
  };
  // Modes whose mouth opens; an octopus arm or a crab has no jaw to drop.
  const JAWED = new Set([0, 3, 5, 8, 11]);
  // Animals that rest on the ground, and how they do it: crawlers grip whatever they stand on, the others lie on the bottom.
  const BENTHIC = { crab: 2, iseebi: 2, cleaner_shrimp: 2, starfish: 2, kajika: 1, haze: 1, kasago: 1, hirame: 1, karei: 1 };
  // What hangs between main line and hook of each method: its length, how thick it looks, and its colour if it is no plain nylon.
  const LEADER = {
    aoriika:     { length: 27 },
    dry_fly:     { length: 27 },
    streamer_fly: { length: 27 },
    fukase:      { length: 34, width: 0.72, tint: [0.62, 0.50, 0.50, 0.35] },      // thin fluorocarbon below the split shot
    live_aji:    { length: 58, width: 1.05, tint: [0.55, 0.56, 0.58, 0.40] },
    metal_jig:   { length: 46, width: 1.20, tint: [0.62, 0.52, 0.56, 0.45] },
    ishidai_rig: { length: 70, width: 1.35, tint: [0.035, 0.038, 0.042, 0.97] },      // stainless wire: a parrot beak cuts anything else
  };
  // Where each hook hold sits on a fish: along the body (nose +0.5), height, and how far toward the flank, in body lengths.
  const HOOK_SPOTS = {
    kannuki:     [0.370, -0.012, 0.034],      // corner of the jaw
    upper_jaw:   [0.440, 0.022, 0.010],
    swallow:     [0.290, -0.015, 0.000],
    lip_tip:     [0.485, 0.006, 0.004],
    lower_jaw:   [0.455, -0.038, 0.008],
    foul_dorsal: [0.030, 0.125, 0.004],
    foul_tail:   [-0.370, 0.000, 0.006],
  };
  const BODY_FLOATS = 11;    // per vertex of a 3D body: position, normal, uv, two flippers, thinness
  // Perspective: how large something at depth z (0.18 far .. 1.05 at the lens) is drawn. The server uses the same formula.
  const depthScale = z => lerp(0.34, 1.28, Math.min(1, Math.max(0, (z - 0.18) / 0.87)));
  const DEPTH_SLABS = 256;   // each 3D body gets its own slice of the depth buffer, nearer ones in front

  const LIGHTING = {
    day: {
      grade: [1.00, 1.00, 1.00], sat: 1.05, scatter: [0.027, 0.231, 0.361], sun: [1.00, 0.98, 0.90],
      ambient: [0.80, 0.93, 1.00], caustic: 1.00, ray: [0.095, 0.150, 0.165], bio: 0, murk: 1,
    },
    sunset: {
      grade: [1.10, 0.88, 0.82], sat: 1.06, scatter: [0.230, 0.235, 0.340], sun: [1.02, 0.76, 0.54],
      ambient: [0.86, 0.78, 0.86], caustic: 0.80, ray: [0.170, 0.118, 0.072], bio: 0, murk: 1,
    },
    deepnight: {
      grade: [0.36, 0.48, 0.66], sat: 0.90, scatter: [0.018, 0.070, 0.170], sun: [0.36, 0.48, 0.66],
      ambient: [0.33, 0.45, 0.65], caustic: 0.30, ray: [0.022, 0.040, 0.066], bio: 0, murk: 1,
    },
    biolum: {
      grade: [0.24, 0.38, 0.56], sat: 1.12, scatter: [0.012, 0.075, 0.155], sun: [0.26, 0.38, 0.54],
      ambient: [0.34, 0.50, 0.66], caustic: 0.16, ray: [0.010, 0.034, 0.048], bio: 1, murk: 1,
    },
  };

  // The Kuroshio off a rocky shore is a deeper indigo-teal than a coral lagoon.
  const ISO_LOOK = {
    day:       { scatter: [0.024, 0.157, 0.251], ray: [0.070, 0.118, 0.140], caustic: 0.90 },
    sunset:    { scatter: [0.190, 0.175, 0.255], caustic: 0.70 },
    deepnight: { scatter: [0.012, 0.050, 0.125] },
    biolum:    { scatter: [0.008, 0.055, 0.118] },
  };

  // Snowmelt: emerald-turquoise and so clear that distance hardly matters; hard, dancing light.
  const GENRYU_LOOK = {
    day:       { scatter: [0.110, 0.395, 0.400], sun: [1.03, 1.01, 0.90], ambient: [0.82, 0.95, 0.94], ray: [0.080, 0.128, 0.112], caustic: 1.25, murk: 0.50 },
    sunset:    { scatter: [0.255, 0.290, 0.290], caustic: 0.95, murk: 0.55 },
    deepnight: { scatter: [0.022, 0.092, 0.150], murk: 0.65 },
    biolum:    { scatter: [0.014, 0.095, 0.135], murk: 0.65 },
  };
  // Spring water off the marsh: jade, with a breath of peat amber in the light.
  const KUSHIRO_LOOK = {
    day:       { scatter: [0.125, 0.330, 0.310], sun: [1.02, 0.96, 0.80], ambient: [0.84, 0.92, 0.86], ray: [0.098, 0.124, 0.092], caustic: 0.95, murk: 0.72 },
    sunset:    { scatter: [0.255, 0.255, 0.235], caustic: 0.75, murk: 0.75 },
    deepnight: { scatter: [0.024, 0.078, 0.118], murk: 0.80 },
    biolum:    { scatter: [0.016, 0.082, 0.112], murk: 0.80 },
  };

  // A planted tank under strong lamps: clear teal with green in it. Dirty water turns amber-green (TURBID).
  const AMAZON_LOOK = {
    day:       { scatter: [0.060, 0.330, 0.340], sun: [1.03, 1.00, 0.88], ambient: [0.84, 0.95, 0.92], ray: [0.085, 0.125, 0.110], caustic: 1.05, murk: 0.34 },
    sunset:    { scatter: [0.215, 0.250, 0.230], caustic: 0.80, murk: 0.60 },
    deepnight: { scatter: [0.016, 0.082, 0.128], murk: 0.70 },
    biolum:    { scatter: [0.012, 0.088, 0.116], murk: 0.70 },
  };
  const TURBID = [0.400, 0.410, 0.170];
  // Blue water far from any coast, with cathedral light.
  const OCEAN_LOOK = {
    day:       { scatter: [0.012, 0.270, 0.440], sun: [0.98, 1.00, 0.96], ambient: [0.74, 0.92, 1.04], ray: [0.115, 0.205, 0.240], caustic: 0.85, murk: 0.80 },
    sunset:    { scatter: [0.150, 0.210, 0.350], ray: [0.200, 0.140, 0.095], caustic: 0.65, murk: 0.85 },
    deepnight: { scatter: [0.010, 0.060, 0.160], murk: 0.90 },
    biolum:    { scatter: [0.008, 0.062, 0.148], murk: 0.90 },
  };

  // The Tethys: warm, plankton-rich turquoise that sinks into emerald, under a golden sun.
  const CRETACEOUS_LOOK = {
    day:       { scatter: [0.020, 0.335, 0.345], sun: [1.06, 1.00, 0.82], ambient: [0.76, 0.97, 0.95], ray: [0.175, 0.215, 0.160], caustic: 0.95, murk: 0.66 },
    sunset:    { scatter: [0.185, 0.230, 0.255], ray: [0.225, 0.150, 0.080], caustic: 0.75, murk: 0.75 },
    deepnight: { scatter: [0.010, 0.074, 0.128], murk: 0.82 },
    biolum:    { scatter: [0.008, 0.082, 0.120], murk: 0.82 },
  };

  // Bioluminescent night sea: deep luminous midnight indigo where jellyfish, firefly squid and sardine glints shine.
  const NIGHT_LOOK = {
    day:       { scatter: [0.008, 0.048, 0.115], sun: [0.34, 0.48, 0.72], ambient: [0.28, 0.44, 0.66], caustic: 0.25, ray: [0.024, 0.052, 0.088], bio: 0.95, murk: 0.78 },
    sunset:    { scatter: [0.055, 0.062, 0.135], sun: [0.64, 0.52, 0.62], ambient: [0.46, 0.48, 0.66], caustic: 0.22, ray: [0.065, 0.052, 0.072], bio: 0.80, murk: 0.80 },
    deepnight: { grade: [0.68, 0.76, 0.88], scatter: [0.005, 0.032, 0.092], sun: [0.26, 0.38, 0.58], ambient: [0.24, 0.38, 0.56], caustic: 0.16, ray: [0.016, 0.032, 0.060], bio: 0.95, murk: 0.84 },
    biolum:    { grade: [0.78, 0.94, 1.10], sat: 1.18, scatter: [0.006, 0.052, 0.132], sun: [0.30, 0.50, 0.76], ambient: [0.34, 0.56, 0.80], caustic: 0.20, ray: [0.022, 0.062, 0.096], bio: 1.30, murk: 0.76 },
  };

  // Arctic pack ice sea: crisp glacial cyan-blue under pale polar light.
  const ARCTIC_LOOK = {
    day:       { scatter: [0.035, 0.310, 0.460], sun: [1.00, 1.02, 1.05], ambient: [0.80, 0.96, 1.06], ray: [0.150, 0.220, 0.260], caustic: 0.95, murk: 0.58 },
    sunset:    { scatter: [0.210, 0.270, 0.390], ray: [0.210, 0.160, 0.140], caustic: 0.72, murk: 0.64 },
    deepnight: { scatter: [0.012, 0.072, 0.180], murk: 0.76 },
    biolum:    { scatter: [0.010, 0.080, 0.168], murk: 0.76 },
  };

  // Iriomote subtropical mangrove estuary: warm brackish jade-amber water under dappled canopy light.
  const MANGROVE_LOOK = {
    day:       { scatter: [0.095, 0.265, 0.195], sun: [1.05, 0.96, 0.78], ambient: [0.82, 0.91, 0.80], ray: [0.145, 0.165, 0.095], caustic: 1.05, murk: 0.68 },
    sunset:    { scatter: [0.235, 0.205, 0.145], ray: [0.200, 0.135, 0.070], caustic: 0.82, murk: 0.72 },
    deepnight: { scatter: [0.018, 0.068, 0.078], murk: 0.80 },
    biolum:    { scatter: [0.014, 0.076, 0.082], bio: 0.90, murk: 0.78 },
  };

  // Towering giant kelp forest: crisp emerald-gold cold coastal Pacific water with cathedral sunbeams.
  const KELP_LOOK = {
    day:       { scatter: [0.042, 0.290, 0.295], sun: [1.04, 0.98, 0.82], ambient: [0.78, 0.94, 0.90], ray: [0.155, 0.195, 0.140], caustic: 1.05, murk: 0.62 },
    sunset:    { scatter: [0.195, 0.220, 0.225], ray: [0.210, 0.145, 0.080], caustic: 0.80, murk: 0.68 },
    deepnight: { scatter: [0.012, 0.072, 0.118], murk: 0.78 },
    biolum:    { scatter: [0.010, 0.082, 0.116], bio: 0.95, murk: 0.76 },
  };

  // 1500m hydrothermal vent trench: obsidian-cobalt abyss with subtle warm geothermal scatter tint & vivid biolum.
  const TRENCH_LOOK = {
    day:       { scatter: [0.010, 0.032, 0.082], sun: [0.42, 0.36, 0.34], ambient: [0.28, 0.34, 0.48], caustic: 0.08, ray: [0.032, 0.022, 0.018], bio: 1.35, murk: 0.86 },
    sunset:    { scatter: [0.032, 0.026, 0.068], sun: [0.68, 0.42, 0.26], ambient: [0.34, 0.30, 0.44], caustic: 0.06, ray: [0.055, 0.028, 0.016], bio: 1.30, murk: 0.86 },
    deepnight: { grade: [0.76, 0.78, 0.88], scatter: [0.006, 0.020, 0.062], sun: [0.32, 0.26, 0.28], ambient: [0.22, 0.28, 0.42], caustic: 0.05, ray: [0.022, 0.016, 0.014], bio: 1.35, murk: 0.88 },
    biolum:    { grade: [0.84, 0.94, 1.12], sat: 1.22, scatter: [0.007, 0.038, 0.105], sun: [0.36, 0.44, 0.62], ambient: [0.30, 0.48, 0.68], caustic: 0.08, ray: [0.026, 0.044, 0.066], bio: 1.50, murk: 0.82 },
  };

  // Offshore rock washed by the Kuroshio: hard cobalt light and white water overhead.
  const OKIAI_LOOK = {
    day:       { scatter: [0.016, 0.205, 0.345], sun: [1.04, 1.01, 0.92], ambient: [0.76, 0.93, 1.02], ray: [0.115, 0.180, 0.205], caustic: 1.08, murk: 0.62 },
    sunset:    { scatter: [0.185, 0.195, 0.300], ray: [0.215, 0.140, 0.085], caustic: 0.80, murk: 0.68 },
    deepnight: { scatter: [0.010, 0.056, 0.145], murk: 0.80 },
    biolum:    { scatter: [0.008, 0.062, 0.138], murk: 0.80 },
  };
  // Weddell Sea beneath shelf ice: the clearest water on Earth, blue to violet.
  const ANTARCTIC_LOOK = {
    day:       { scatter: [0.022, 0.255, 0.470], sun: [0.98, 1.02, 1.08], ambient: [0.78, 0.95, 1.10], ray: [0.130, 0.205, 0.260], caustic: 0.82, murk: 0.46 },
    sunset:    { scatter: [0.175, 0.225, 0.410], ray: [0.200, 0.150, 0.150], caustic: 0.66, murk: 0.54 },
    deepnight: { scatter: [0.010, 0.060, 0.190], murk: 0.70 },
    biolum:    { scatter: [0.008, 0.070, 0.176], murk: 0.70 },
  };
  // Filtered sea water behind acrylic under skylights and lamps: clear, and tinted a little by every tank's own light.
  const tankLook = (scatter, sun, murk) => ({
    day:       { scatter, sun, ambient: [0.78, 0.95, 1.04], ray: [0.120, 0.185, 0.215], caustic: 1.02, murk },
    sunset:    { scatter: [scatter[0] + 0.12, scatter[1] * 0.82, scatter[2] * 0.80], caustic: 0.78, murk: murk + 0.06 },
    deepnight: { scatter: [scatter[0] * 0.5, scatter[1] * 0.27, scatter[2] * 0.36], murk: murk + 0.16 },
    biolum:    { scatter: [scatter[0] * 0.4, scatter[1] * 0.30, scatter[2] * 0.34], murk: murk + 0.16 },
  });
  const CHURAUMI_LOOK = tankLook([0.012, 0.235, 0.420], [1.00, 1.01, 0.96], 0.48);
  const HAKKEIJIMA_LOOK = tankLook([0.014, 0.225, 0.385], [1.02, 1.00, 0.94], 0.52);
  const KASAI_LOOK = tankLook([0.010, 0.195, 0.425], [0.99, 1.00, 0.99], 0.50);
  const KAIYUKAN_LOOK = tankLook([0.012, 0.205, 0.375], [0.98, 1.00, 0.98], 0.56);
  const GEORGIA_LOOK = tankLook([0.014, 0.245, 0.435], [1.01, 1.01, 0.96], 0.46);
  const ATLANTIS_LOOK = tankLook([0.022, 0.275, 0.390], [1.05, 1.00, 0.88], 0.50);

  // Everything tied to the backdrop photo, in screen-local world units.
  // vents: where air escapes from the rocks.  surf: x, y, spread of the foam under breaking waves.
  // cave: x, y, radii of picard's cave, whose shade swallows whatever waits inside.
  // surface: where the photo shows the water ending (rivers); bubbles burst and motes stop there.
  // snow: share of drifting motes.  food: what the feed button drops.
  // still: file type of the photo.  abyss: no bottom to receive shadows or return light.
  // afloat: the bottom lies too far below its giants for their shadows to reach it.
  // curtain: x range, foot and top of the wall of air bubbles.
  // depthMap: how assets/depth/<tank>_<screen>.png (0 open water .. 1 nearest rock) translates into the depth z of the
  // animals: everything below floor is open water, floor lies at z = min, the nearest foreground at z = near.
  // world3d: built of polygons by world3d.js; no photograph is ever shown (tank names a stand-in for WebGL1 only).
  const HABITATS = {
    reef: {
      depthMap: { min: 0.30, near: 0.94, floor: 0.20 },
      tank: "tank", look: {}, horizon: { landscape: 0.655, portrait: 0.705 },
      vents: { spock: [[330, 1180], [640, 1330]], scotty: [[450, 1290], [1010, 1310]], picard: [[560, 1440], [980, 1640]] },
      surf: {}, cave: null, snow: 1, food: "pellet",
    },
    genryu: {
      depthMap: { min: 0.38, near: 0.94, floor: 0.20 },
      tank: "genryu", look: GENRYU_LOOK, horizon: { landscape: 0.555, portrait: 0.625 },
      vents: { picard: [[850, 1040], [960, 1000]] },
      surf: { spock: [[330, 900, 150]], picard: [[960, 560, 190], [930, 850, 140]] },
      surface: { spock: 640, scotty: 560, picard: 200 }, cave: null, snow: 0.40, food: "insect",
    },
    kushiro: {
      depthMap: { min: 0.38, near: 0.94, floor: 0.20 },
      tank: "kushiro", look: KUSHIRO_LOOK, horizon: { landscape: 0.545, portrait: 0.600 },
      vents: { scotty: [[930, 1190]] },
      surf: {}, surface: { spock: 560, scotty: 555, picard: 190 }, cave: null, snow: 0.75, food: "insect",
    },
    iso: {
      depthMap: { min: 0.42, near: 0.94, floor: 0.20 },
      tank: "iso", look: ISO_LOOK, horizon: { landscape: 0.690, portrait: 0.720 },
      vents: { spock: [[770, 1390], [1130, 1420]], scotty: [[840, 1250], [1250, 1300]], picard: [[430, 1580], [1010, 1560]] },
      surf: { spock: [[450, 800, 150]], picard: [[860, 260, 130], [710, 510, 110]] },
      cave: ["picard", 815, 1405, 270, 215], snow: 1, food: "krill",
    },
    amazon: {
      depthMap: { min: 0.38, near: 0.94, floor: 0.20 },
      tank: "amazon", still: "jpg", look: AMAZON_LOOK, horizon: { landscape: 0.640, portrait: 0.685 },
      vents: {}, surf: { picard: [[800, 330, 150]] }, cave: null, snow: 0.35, food: "pellet",
      curtain: { screen: "picard", x0: 150, x1: 560, foot: 1590, top: 130 },
    },
    ocean: {
      depthMap: null,
      tank: "ocean", still: "jpg", look: OCEAN_LOOK, horizon: { landscape: 2, portrait: 2 },
      vents: {}, surf: {}, cave: null, snow: 1.25, food: "krill", abyss: true,
    },
    cretaceous: {
      depthMap: { min: 0.36, near: 0.94, floor: 0.20 },
      tank: "cretaceous", still: "webp", look: CRETACEOUS_LOOK, horizon: { landscape: 0.610, portrait: 0.720 },
      vents: { spock: [[512, 1190], [905, 1330]], scotty: [[245, 1455], [1430, 1440]], picard: [[650, 1500], [760, 1105]] },
      surf: {}, cave: null, snow: 1.1, food: "krill", afloat: true,
    },
    night: {
      depthMap: { min: 0.38, near: 0.94, floor: 0.20 },
      tank: "night", still: "webp", look: NIGHT_LOOK, horizon: { landscape: 0.66, portrait: 0.72 },
      vents: { spock: [[520, 1400]], picard: [[720, 1480]] },
      surf: {}, cave: null, snow: 1.45, food: "krill",
    },
    arctic: {
      world3d: true,
      depthMap: { min: 0.38, near: 0.94, floor: 0.20 },
      tank: "arctic", still: "webp", look: ARCTIC_LOOK, horizon: { landscape: 0.68, portrait: 0.72 },
      vents: {}, surf: {}, cave: null, snow: 0.85, food: "krill",
    },
    mangrove: {
      depthMap: { min: 0.38, near: 0.94, floor: 0.20 },
      tank: "mangrove", still: "webp", look: MANGROVE_LOOK, horizon: { landscape: 0.62, portrait: 0.68 },
      vents: { spock: [[480, 1340]], scotty: [[860, 1360]], picard: [[620, 1520]] },
      surf: {}, cave: null, snow: 0.95, food: "krill",
    },
    kelp: {
      world3d: true,
      depthMap: { min: 0.38, near: 0.94, floor: 0.20 },
      tank: "kelp", still: "webp", look: KELP_LOOK, horizon: { landscape: 0.65, portrait: 0.70 },
      vents: { spock: [[640, 1380]], scotty: [[920, 1350]], picard: [[540, 1580]] },
      surf: {}, cave: null, snow: 1.05, food: "krill",
    },
    trench: {
      depthMap: { min: 0.36, near: 0.94, floor: 0.20 },
      tank: "trench", still: "webp", look: TRENCH_LOOK, horizon: { landscape: 0.68, portrait: 0.74 },
      vents: { spock: [[420, 1390], [1080, 1410]], scotty: [[520, 1380], [1140, 1390]], picard: [[480, 1620], [880, 1540]] },
      surf: {}, cave: null, snow: 1.55, food: "krill",
      curtain: { screen: "picard", x0: 420, x1: 920, foot: 1640, top: 220 },
    },
    okiai: {
      world3d: true, depthMap: null, tank: "kelp", look: OKIAI_LOOK, horizon: { landscape: 0.66, portrait: 0.71 },
      vents: {}, surf: {}, cave: null, snow: 1.15, food: "krill",
    },
    antarctic: {
      world3d: true, depthMap: null, tank: "kelp", look: ANTARCTIC_LOOK, horizon: { landscape: 0.66, portrait: 0.71 },
      vents: {}, surf: {}, cave: null, snow: 0.70, food: "krill",
    },
    churaumi: {
      world3d: true, depthMap: null, tank: "kelp", look: CHURAUMI_LOOK, horizon: { landscape: 0.66, portrait: 0.71 },
      vents: {}, surf: {}, cave: null, snow: 0.45, food: "krill",
    },
    hakkeijima: {
      world3d: true, depthMap: null, tank: "kelp", look: HAKKEIJIMA_LOOK, horizon: { landscape: 0.66, portrait: 0.71 },
      vents: {}, surf: {}, cave: null, snow: 0.45, food: "krill",
    },
    kasai: {
      world3d: true, depthMap: null, tank: "kelp", look: KASAI_LOOK, horizon: { landscape: 0.66, portrait: 0.71 },
      vents: {}, surf: {}, cave: null, snow: 0.45, food: "krill",
    },
    kaiyukan: {
      world3d: true, depthMap: null, tank: "kelp", look: KAIYUKAN_LOOK, horizon: { landscape: 0.66, portrait: 0.71 },
      vents: {}, surf: {}, cave: null, snow: 0.55, food: "krill",
    },
    georgia: {
      world3d: true, depthMap: null, tank: "kelp", look: GEORGIA_LOOK, horizon: { landscape: 0.66, portrait: 0.71 },
      vents: {}, surf: {}, cave: null, snow: 0.40, food: "krill",
    },
    atlantis: {
      world3d: true, depthMap: null, tank: "kelp", look: ATLANTIS_LOOK, horizon: { landscape: 0.66, portrait: 0.71 },
      vents: {}, surf: {}, cave: null, snow: 0.50, food: "krill",
    },
  };

  // How the water of each habitat moves. Speeds are world units / s and point away from picard's waterfall.
  // waves: ripples running along the surface.  drift: how fast the photographed surface itself is carried.
  // cycle: seconds before a carried patch is exchanged for a fresh one.  falls: down, downstream.
  // refract / shimmer / foam / weed: strengths.  weedHz: beat of the weeds.  bed: light sliding over stones.
  // swell: to-and-fro of the open sea.  veins: threads of denser water sliding through the open column.
  //  specks, streaks, froth: how many particles ride the current.
  const WATER = {
    genryu:  { waves: 170, drift: 92, cycle: 0.95, falls: [165, 62], refract: 1.00, shimmer: 1.00, foam: 1.0, weed: 4.5, weedHz: 0.85, bed: 105, web: 1.00, swell: 0, veins: 1.0, specks: 190, streaks: 96, froth: 900 },
    kushiro: { waves: 88, drift: 50, cycle: 1.50, falls: [0, 0], refract: 0.80, shimmer: 0.70, foam: 0.0, weed: 11.0, weedHz: 0.42, bed: 76, web: 0.85, swell: 0, veins: 0.75, specks: 160, streaks: 72, froth: 110 },
    iso:     { waves: 46, drift: 20, cycle: 2.00, falls: [92, 40], refract: 0.85, shimmer: 0.34, foam: 0.9, weed: 8.0, weedHz: 0.20, bed: 16, web: 0.55, swell: 13, veins: 0, specks: 0, streaks: 0, froth: 0 },
    reef:    { waves: 24, drift: 9, cycle: 2.60, falls: [0, 0], refract: 0.45, shimmer: 0.20, foam: 0.0, weed: 0.0, weedHz: 0.20, bed: 7, web: 0.50, swell: 5, veins: 0, specks: 0, streaks: 0, froth: 0 },
    amazon:  { waves: 34, drift: 13, cycle: 2.30, falls: [84, 30], refract: 0.75, shimmer: 0.46, foam: 0.7, weed: 8.5, weedHz: 0.17, bed: 11, web: 0.80, swell: 4, veins: 0, specks: 0, streaks: 0, froth: 0 },
    ocean:   { waves: 52, drift: 20, cycle: 2.80, falls: [0, 0], refract: 1.25, shimmer: 0.55, foam: 0.0, weed: 0.0, weedHz: 0.12, bed: 14, web: 0.00, swell: 26, veins: 0, specks: 0, streaks: 0, froth: 0 },
    cretaceous: { waves: 50, drift: 19, cycle: 2.70, falls: [0, 0], refract: 1.15, shimmer: 0.52, foam: 0.0, weed: 10.0, weedHz: 0.15, bed: 13, web: 0.70, swell: 15, veins: 0, specks: 0, streaks: 0, froth: 0 },
    night:   { waves: 42, drift: 16, cycle: 2.6,  falls: [0, 0], refract: 1.0,  shimmer: 0.50, foam: 0.0, weed: 0.0,  weedHz: 0.14, bed: 10, web: 0.35, swell: 14, veins: 0, specks: 0, streaks: 0, froth: 0 },
    arctic:   { waves: 42, drift: 14, cycle: 2.8,  falls: [0, 0], refract: 0.95, shimmer: 0.45, foam: 0.0, weed: 0.0,  weedHz: 0.14, bed: 12, web: 0.55, swell: 16, veins: 0, specks: 0, streaks: 0, froth: 0 },
    mangrove: { waves: 34, drift: 18, cycle: 2.3,  falls: [0, 0], refract: 0.82, shimmer: 0.48, foam: 0.0, weed: 4.0,  weedHz: 0.20, bed: 18, web: 0.82, swell: 6,  veins: 0.25, specks: 90, streaks: 0, froth: 0 },
    kelp:     { waves: 44, drift: 17, cycle: 2.7,  falls: [0, 0], refract: 1.05, shimmer: 0.54, foam: 0.0, weed: 10.5, weedHz: 0.16, bed: 15, web: 0.76, swell: 18, veins: 0, specks: 48, streaks: 0, froth: 0 },
    trench:   { waves: 28, drift: 10, cycle: 3.1,  falls: [0, 0], refract: 0.85, shimmer: 0.24, foam: 0.0, weed: 0.0,  weedHz: 0.12, bed: 6,  web: 0.08, swell: 7,  veins: 0.45, specks: 110, streaks: 0, froth: 0 },
    okiai:      { waves: 58, drift: 24, cycle: 2.4, falls: [0, 0], refract: 1.1, shimmer: 0.56, foam: 0.0, weed: 0.0, weedHz: 0.14, bed: 16, web: 0.7, swell: 24, veins: 0, specks: 0, streaks: 0, froth: 0 },
    antarctic:  { waves: 34, drift: 11, cycle: 3.0, falls: [0, 0], refract: 0.9, shimmer: 0.4, foam: 0.0, weed: 0.0, weedHz: 0.14, bed: 9, web: 0.5, swell: 12, veins: 0, specks: 0, streaks: 0, froth: 0 },
    churaumi:   { waves: 26, drift: 9, cycle: 2.8, falls: [0, 0], refract: 0.7, shimmer: 0.36, foam: 0.0, weed: 0.0, weedHz: 0.14, bed: 8, web: 0.62, swell: 5, veins: 0, specks: 0, streaks: 0, froth: 0 },
    hakkeijima: { waves: 26, drift: 9, cycle: 2.8, falls: [0, 0], refract: 0.7, shimmer: 0.36, foam: 0.0, weed: 0.0, weedHz: 0.14, bed: 8, web: 0.62, swell: 5, veins: 0, specks: 0, streaks: 0, froth: 0 },
    kasai:      { waves: 30, drift: 12, cycle: 2.7, falls: [0, 0], refract: 0.74, shimmer: 0.38, foam: 0.0, weed: 0.0, weedHz: 0.14, bed: 9, web: 0.62, swell: 6, veins: 0, specks: 0, streaks: 0, froth: 0 },
    kaiyukan:   { waves: 24, drift: 8, cycle: 2.9, falls: [0, 0], refract: 0.7, shimmer: 0.34, foam: 0.0, weed: 0.0, weedHz: 0.14, bed: 7, web: 0.55, swell: 5, veins: 0, specks: 0, streaks: 0, froth: 0 },
    georgia:    { waves: 24, drift: 8, cycle: 2.9, falls: [0, 0], refract: 0.7, shimmer: 0.34, foam: 0.0, weed: 0.0, weedHz: 0.14, bed: 7, web: 0.6, swell: 4, veins: 0, specks: 0, streaks: 0, froth: 0 },
    atlantis:   { waves: 26, drift: 9, cycle: 2.8, falls: [0, 0], refract: 0.72, shimmer: 0.4, foam: 0.0, weed: 0.0, weedHz: 0.14, bed: 8, web: 0.66, swell: 5, veins: 0, specks: 0, streaks: 0, froth: 0 },
  };

  // Which parts of each photo move, outlined in image fractions as [weight, x, y, x, y, ...].
  // surface: seen from below, carried by the current (the trees above it only ripple).  falls: white water.
  // fixed: logs and stones among the weeds, too green for colour alone to tell apart.
  // far: height at which the surface meets its horizon.  trim: leaves cut off by the frame stay put there.
  // crinoids: sea lilies among the stones; they sway whatever their colour, so they are outlined closely.
  // weed: where plants grow; colour decides which pixels are leaves.  bed: stone, sand and wood, which never move.
  const SCENERY = {
    genryu_spock: {
      surface: [[0.30, 0.10, 0, 1, 0, 1, 0.01, 0.80, 0.09, 0.70, 0.13, 0.57, 0.14, 0.45, 0.135, 0.34, 0.12, 0.20, 0.07],
        [1, 0, 0, 0.10, 0, 0.20, 0.07, 0.34, 0.12, 0.45, 0.135, 0.57, 0.14, 0.70, 0.13, 0.80, 0.09, 1, 0.01, 1, 0.42, 0.56, 0.43, 0.50, 0.42, 0.30, 0.43, 0.15, 0.42, 0.08, 0.34, 0, 0.30]],
      falls: [[1, 0.07, 0.33, 0.30, 0.30, 0.50, 0.33, 0.50, 0.46, 0.44, 0.54, 0.31, 0.59, 0.24, 0.55, 0.18, 0.49, 0.13, 0.41]],
      weed: [[0.25, 0, 0.70, 0.35, 0.62, 0.55, 0.60, 0.55, 0.75, 0.40, 1, 0, 1]],
      bed: [[1, 0, 0.33, 0.06, 0.36, 0.11, 0.40, 0.16, 0.52, 0.30, 0.46, 0.50, 0.46, 0.55, 0.55, 0.63, 0.60, 0.66, 0.66, 1, 0.63, 1, 1, 0, 1]],
    },
    genryu_scotty: {
      surface: [[1, 0, 0, 1, 0, 1, 0.42, 0, 0.42]],
      weed: [[0.30, 0.12, 0.70, 0.30, 0.60, 0.45, 0.58, 0.47, 0.75, 0.30, 0.82], [0.30, 0.53, 0.60, 0.60, 0.54, 0.80, 0.57, 0.84, 0.66, 0.75, 0.76, 0.60, 0.76]],
      bed: [[1, 0, 0.56, 0.20, 0.59, 0.30, 0.58, 0.37, 0.56, 0.43, 0.60, 0.53, 0.60, 0.60, 0.525, 0.68, 0.53, 0.85, 0.62, 1, 0.57, 1, 1, 0, 1]],
    },
    genryu_picard: {
      surface: [[0.30, 0, 0, 1, 0, 0.88, 0.05, 0.78, 0.09, 0.62, 0.11, 0.45, 0.12, 0.35, 0.10, 0.10, 0.10, 0, 0.08],
        [1, 0, 0.08, 0.10, 0.10, 0.35, 0.10, 0.45, 0.12, 0.62, 0.11, 0.78, 0.09, 0.88, 0.05, 1, 0.02, 1, 0.26, 0.92, 0.33, 0.68, 0.36, 0.55, 0.39, 0.50, 0.41, 0, 0.41]],
      falls: [[1, 0.50, 0.20, 0.65, 0.12, 0.80, 0.08, 0.95, 0.10, 1, 0.17, 1, 0.27, 0.92, 0.34, 0.91, 0.45, 0.89, 0.56, 0.76, 0.54, 0.65, 0.49, 0.62, 0.42, 0.66, 0.35, 0.50, 0.30],
        [0.6, 0.38, 0.405, 0.56, 0.405, 0.52, 0.45, 0.46, 0.47]],
      weed: [[0.25, 0.55, 0.55, 0.80, 0.50, 1, 0.40, 1, 0.70, 0.60, 0.75]],
      bed: [[1, 0, 0.60, 0.30, 0.60, 0.40, 0.50, 0.54, 0.42, 0.61, 0.43, 0.65, 0.52, 0.80, 0.56, 0.93, 0.45, 0.95, 0.33, 1, 0.30, 1, 1, 0, 1]],
    },
    kushiro_spock: {
      fixed: [[1, 0, 0.47, 0.04, 0.46, 0.05, 0.41, 0.06, 0.41, 0.07, 0.455, 0.20, 0.44, 0.27, 0.40, 0.30, 0.35, 0.34, 0.35, 0.31, 0.42, 0.31, 0.46, 0.40, 0.47, 0.44, 0.46, 0.52, 0.425, 0.54, 0.45, 0.47, 0.50, 0.44, 0.52, 0.38, 0.55, 0.30, 0.62, 0.18, 0.63, 0.23, 0.72, 0.22, 0.76, 0.10, 0.69, 0, 0.71],
        [1, 0.51, 0.66, 0.54, 0.63, 0.62, 0.69, 0.60, 0.72]],
      surface: [[1, 0, 0, 1, 0, 1, 0.42, 0.52, 0.41, 0.45, 0.37, 0.36, 0.33, 0.28, 0.33, 0, 0.32]],
      weed: [[0.7, 0, 0.33, 0.28, 0.34, 0.26, 0.43, 0, 0.47], [0.7, 0.30, 0.40, 0.42, 0.41, 0.42, 0.47, 0.31, 0.47],
        [1, 0.20, 0.62, 0.38, 0.60, 0.42, 0.50, 0.50, 0.50, 0.66, 0.49, 0.67, 0.56, 0.60, 0.62, 0.65, 0.62, 0.65, 0.76, 0.50, 0.75, 0.30, 0.90, 0.20, 0.74]],
      bed: [[1, 0, 0.43, 0.24, 0.42, 0.30, 0.34, 0.35, 0.35, 0.40, 0.46, 0.53, 0.42, 0.55, 0.50, 0.66, 0.60, 1, 0.59, 1, 1, 0, 1]],
    },
    kushiro_scotty: {
      fixed: [[1, 0.24, 0.80, 0.24, 0.78, 0.30, 0.75, 0.37, 0.72, 0.33, 0.67, 0.34, 0.65, 0.40, 0.69, 0.42, 0.655, 0.46, 0.655, 0.48, 0.69, 0.50, 0.70, 0.50, 0.64, 0.54, 0.62, 0.58, 0.64, 0.58, 0.67, 0.70, 0.62, 0.70, 0.65, 0.60, 0.70, 0.50, 0.73, 0.40, 0.76, 0.40, 0.82, 0.36, 0.84, 0.33, 0.82, 0.34, 0.79],
        [1, 0.50, 0.58, 0.60, 0.59, 0.62, 0.56, 0.69, 0.55, 0.70, 0.62, 0.52, 0.60], [1, 0.42, 1, 0.56, 0.85, 0.60, 0.87, 0.51, 1], [1, 0.43, 0.93, 0.44, 0.89, 0.48, 0.89, 0.49, 0.94, 0.46, 0.97]],
      surface: [[1, 0, 0, 1, 0, 1, 0.42, 0, 0.42]],
      weed: [[1, 0.12, 0.70, 0.20, 0.52, 0.35, 0.50, 0.45, 0.44, 0.60, 0.44, 0.80, 0.50, 0.90, 0.65, 0.86, 0.83, 0.70, 0.90, 0.38, 0.91, 0.40, 0.72]],
      bed: [[1, 0, 0.51, 0.20, 0.51, 0.35, 0.49, 0.80, 0.49, 1, 0.51, 1, 1, 0, 1]],
    },
    kushiro_picard: {
      fixed: [[1, 0.39, 0.57, 0.43, 0.555, 0.60, 0.60, 0.68, 0.61, 0.80, 0.64, 0.80, 0.69, 0.72, 0.67, 0.58, 0.65, 0.40, 0.605], [1, 0.23, 0.71, 0.45, 0.65, 0.48, 0.62, 0.55, 0.64, 0.57, 0.70, 0.53, 0.72, 0.30, 0.735],
        [1, 0.60, 0.60, 0.90, 0.50, 1, 0.47, 1, 0.80, 0.80, 0.76, 0.66, 0.79, 0.61, 0.765, 0.76, 0.66, 0.70, 0.62]],
      surface: [[0.45, 0, 0, 1, 0, 1, 0.06, 0.80, 0.11, 0.65, 0.14, 0.50, 0.13, 0.30, 0.11, 0.10, 0.06, 0, 0.04],
        [1, 0, 0.04, 0.10, 0.06, 0.30, 0.11, 0.50, 0.13, 0.65, 0.14, 0.80, 0.11, 1, 0.06, 1, 0.28, 0.84, 0.31, 0.60, 0.38, 0.45, 0.41, 0, 0.41]],
      weed: [[1, 0.30, 0.42, 0.50, 0.40, 0.50, 0.46, 0.40, 0.49, 0.36, 0.56, 0.50, 0.60, 0.49, 0.67, 0.30, 0.67, 0.28, 0.55],
        [1, 0.78, 0.29, 0.92, 0.30, 0.92, 0.50, 0.62, 0.60, 0.70, 0.48], [1, 0.42, 0.69, 0.70, 0.69, 0.65, 0.75, 0.42, 0.74]],
      bed: [[1, 0, 0.58, 0.30, 0.57, 0.38, 0.55, 0.60, 0.58, 1, 0.48, 1, 1, 0, 1]],
    },
    reef_spock: { far: 0.26, surface: [[0.7, 0, 0, 1, 0, 1, 0.26, 0, 0.26]] },
    reef_scotty: { far: 0.26, surface: [[0.7, 0, 0, 1, 0, 1, 0.26, 0, 0.26]] },
    reef_picard: { far: 0.26, surface: [[0.7, 0, 0, 1, 0, 1, 0.09, 0.82, 0.10, 0.76, 0.16, 0.66, 0.20, 0.58, 0.25, 0, 0.26]] },
    iso_spock: {
      far: 0.36, kelp: true,
      surface: [[1, 0, 0, 1, 0, 1, 0.36, 0.46, 0.38, 0.38, 0.34, 0.29, 0.29, 0.21, 0.25, 0.10, 0.18, 0, 0.12]],
      falls: [[0.7, 0.20, 0.23, 0.30, 0.24, 0.45, 0.37, 0.42, 0.40, 0.31, 0.33]],
      weed: [[1, 0.05, 0.85, 0.18, 0.75, 0.30, 0.73, 0.38, 0.75, 0.40, 0.64, 0.45, 0.63, 0.50, 0.70, 0.55, 0.69, 0.66, 0.75, 0.66, 0.90, 0.60, 0.95, 0.55, 0.82, 0.40, 0.80, 0.40, 0.98, 0.10, 1]],
      bed: [[1, 0, 0.13, 0.10, 0.20, 0.20, 0.25, 0.29, 0.31, 0.40, 0.38, 0.45, 0.50, 0.60, 0.60, 0.70, 0.68, 1, 0.64, 1, 1, 0, 1]],
    },
    iso_scotty: {
      far: 0.28, kelp: true,
      surface: [[1, 0, 0, 1, 0, 1, 0.28, 0, 0.28]],
      weed: [[1, 0.67, 0.50, 0.75, 0.49, 0.79, 0.56, 0.79, 0.65, 0.75, 0.62, 0.68, 0.56], [1, 0.56, 0.64, 0.66, 0.64, 0.68, 0.74, 0.60, 0.78, 0.56, 0.74], [0.8, 0.25, 0.52, 0.31, 0.51, 0.31, 0.58, 0.26, 0.58]],
      bed: [[1, 0, 0.61, 0.20, 0.58, 0.33, 0.47, 0.40, 0.42, 0.50, 0.45, 0.56, 0.57, 0.68, 0.54, 0.80, 0.66, 1, 0.61, 1, 1, 0, 1]],
    },
    iso_picard: {
      far: 0.31, kelp: true,
      surface: [[1, 0, 0, 1, 0, 0.96, 0.03, 0.84, 0.08, 0.76, 0.14, 0.74, 0.20, 0.66, 0.23, 0.55, 0.30, 0, 0.31]],
      falls: [[1, 0.48, 0, 0.96, 0, 0.90, 0.05, 0.82, 0.08, 0.76, 0.14, 0.74, 0.22, 0.66, 0.25, 0.55, 0.32, 0.42, 0.25, 0.50, 0.12]],
      weed: [[1, 0.48, 0.42, 0.65, 0.39, 0.78, 0.38, 0.70, 0.50, 0.60, 0.55, 0.47, 0.52], [1, 0.80, 0.30, 1, 0.26, 1, 0.38, 0.88, 0.37]],
      bed: [[1, 0, 0.62, 0.30, 0.60, 0.42, 0.45, 0.55, 0.32, 0.67, 0.25, 0.76, 0.17, 0.85, 0.09, 1, 0.03, 1, 1, 0, 1]],
    },
    amazon_spock: {
      trim: true,
      far: 0.27,
      surface: [[1, 0.55, 0, 1, 0, 1, 0.27, 0.62, 0.27, 0.59, 0.20, 0.52, 0.17], [0.8, 0.13, 0, 0.55, 0, 0.52, 0.17, 0.40, 0.21, 0.30, 0.20, 0.20, 0.16, 0.14, 0.12]],
      fixed: [[1, 0.06, 0.21, 0.20, 0.22, 0.21, 0.36, 0.10, 0.36], [1, 0.30, 0.31, 0.50, 0.19, 0.59, 0.20, 0.50, 0.29, 0.47, 0.38, 0.35, 0.37],
        [1, 0.43, 0.56, 0.56, 0.54, 0.70, 0.44, 0.70, 0.51, 0.56, 0.60, 0.44, 0.61], [1, 0.54, 0.65, 0.60, 0.68, 0.70, 0.80, 0.70, 0.90, 0.60, 0.80]],
      weed: [[1, 0, 0.27, 0.05, 0.30, 0.18, 0.40, 0.20, 0.55, 0.12, 0.70, 0, 0.68], [1, 0.18, 0.20, 0.31, 0.20, 0.32, 0.34, 0.45, 0.42, 0.45, 0.55, 0.26, 0.55, 0.20, 0.42],
        [1, 0.42, 0.33, 0.58, 0.36, 0.56, 0.46, 0.44, 0.46], [1, 0.54, 0.46, 0.68, 0.48, 0.68, 0.70, 0.56, 0.66], [1, 0.10, 0.58, 0.46, 0.60, 0.44, 0.78, 0.14, 0.74]],
      bed: [[1, 0, 0.10, 0.12, 0.13, 0.20, 0.18, 0.28, 0.33, 0.36, 0.36, 0.50, 0.20, 0.58, 0.21, 0.49, 0.30, 0.47, 0.36, 0.56, 0.48, 0.70, 0.45, 0.70, 0.52, 0.62, 0.62, 0.70, 0.63, 1, 0.63, 1, 1, 0, 1]],
    },
    amazon_scotty: {
      trim: true,
      far: 0.34,
      surface: [[1, 0, 0, 1, 0, 1, 0.34, 0, 0.34]],
      fixed: [[1, 0.09, 0.73, 0.26, 0.70, 0.34, 0.72, 0.46, 0.83, 0.40, 0.86, 0.10, 0.82], [1, 0.62, 0.70, 0.78, 0.72, 0.86, 0.70, 0.95, 0.74, 0.95, 0.84, 0.70, 0.88]],
      weed: [[1, 0, 0.48, 0.10, 0.56, 0.20, 0.66, 0.22, 0.73, 0.09, 0.80, 0.04, 0.88, 0, 0.88], [1, 1, 0.50, 0.90, 0.58, 0.78, 0.66, 0.77, 0.72, 0.90, 0.74, 0.97, 0.84, 1, 0.84]],
      bed: [[1, 0, 0.72, 0.10, 0.70, 0.25, 0.67, 0.75, 0.67, 0.90, 0.70, 1, 0.72, 1, 1, 0, 1]],
    },
    amazon_picard: {
      trim: true,
      far: 0.32,
      surface: [[1, 0, 0, 0.94, 0, 0.90, 0.07, 0.80, 0.14, 0.74, 0.26, 0.66, 0.32, 0, 0.32]],
      falls: [[0.9, 0.52, 0.05, 0.70, 0.03, 0.86, 0.05, 0.84, 0.12, 0.76, 0.20, 0.72, 0.28, 0.62, 0.30, 0.58, 0.16]],
      fixed: [[1, 0.60, 0.34, 0.76, 0.26, 0.84, 0.10, 1, 0.05, 1, 0.34, 0.84, 0.50, 0.68, 0.62, 0.55, 0.68, 0.36, 0.70, 0.24, 0.68, 0.45, 0.66, 0.60, 0.60, 0.70, 0.48, 0.71, 0.38, 0.60, 0.40]],
      weed: [[1, 0.38, 0.38, 0.52, 0.39, 0.70, 0.39, 0.70, 0.50, 0.60, 0.60, 0.30, 0.67, 0.38, 0.56], [1, 0.84, 0.36, 1, 0.33, 1, 0.70, 0.86, 0.64, 0.80, 0.56], [1, 0.45, 0.76, 0.62, 0.74, 1, 0.70, 1, 0.95, 0.80, 0.94]],
      bed: [[1, 0, 0.685, 0.24, 0.68, 0.55, 0.62, 0.70, 0.50, 0.72, 0.38, 0.60, 0.40, 0.60, 0.36, 0.72, 0.32, 0.80, 0.16, 0.90, 0.08, 1, 0.05, 1, 1, 0, 1]],
    },
    ocean_spock: { far: 0.40, surface: [[1, 0, 0, 1, 0, 1, 0.40, 0, 0.40]] },
    ocean_scotty: { far: 0.42, surface: [[1, 0, 0, 1, 0, 1, 0.42, 0, 0.42]] },
    ocean_picard: { far: 0.32, surface: [[1, 0, 0, 1, 0, 1, 0.32, 0, 0.32]] },
    cretaceous_spock: {
      far: 0.34, kelp: true,
      surface: [[1, 0, 0, 1, 0, 1, 0.34, 0.41, 0.34, 0.38, 0.25, 0.30, 0.235, 0.22, 0.235, 0.21, 0.10, 0.13, 0.075, 0.05, 0.09, 0, 0.13]],
      weed: [[1, 0, 0.12, 0.06, 0.09, 0.13, 0.08, 0.215, 0.13, 0.215, 0.20, 0.12, 0.22, 0.13, 0.39, 0.20, 0.42, 0.20, 0.495, 0.11, 0.51, 0, 0.50],
        [1, 0.12, 0.25, 0.34, 0.24, 0.36, 0.29, 0.29, 0.34, 0.285, 0.49, 0.13, 0.50], [0.8, 0.30, 0.34, 0.395, 0.33, 0.38, 0.48, 0.30, 0.49]],
      crinoids: [[0.42, 0.185, 0.565, 0.205, 0.55, 0.23, 0.58, 0.215, 0.615, 0.19, 0.615], [0.42, 0.255, 0.57, 0.275, 0.555, 0.30, 0.585, 0.28, 0.615, 0.26, 0.605],
        [0.42, 0.295, 0.60, 0.315, 0.585, 0.33, 0.62, 0.315, 0.645, 0.30, 0.635], [0.36, 0.523, 0.57, 0.545, 0.555, 0.565, 0.585, 0.555, 0.60, 0.53, 0.60]],
      bed: [[1, 0, 0.53, 0.14, 0.52, 0.20, 0.50, 0.42, 0.51, 0.43, 0.53, 0.50, 0.56, 0.52, 0.60, 0.575, 0.615, 0.60, 0.69, 0.65, 0.76, 0.68, 0.81, 0.78, 0.82, 0.84, 0.90, 1, 0.93, 1, 1, 0, 1]],
    },
    cretaceous_scotty: {
      far: 0.40, kelp: true,
      surface: [[1, 0, 0, 1, 0, 1, 0.40, 0, 0.40]],
      weed: [[1, 0.145, 0.91, 0.15, 0.86, 0.18, 0.845, 0.18, 0.89, 0.165, 0.915], [1, 0.05, 1, 0.06, 0.92, 0.08, 0.92, 0.08, 1], [1, 0.915, 0.90, 0.92, 0.80, 0.955, 0.79, 0.95, 0.90], [0.8, 0.83, 1, 0.85, 0.925, 0.875, 0.94, 0.88, 1]],
      bed: [[1, 0, 0.86, 0.09, 0.86, 0.15, 0.91, 0.22, 0.90, 0.30, 0.935, 0.38, 0.97, 0.50, 0.93, 0.62, 0.90, 0.72, 0.86, 0.85, 0.82, 1, 0.76, 1, 1, 0, 1]],
    },
    cretaceous_picard: {
      far: 0.32, kelp: true,
      surface: [[1, 0, 0, 1, 0, 1, 0.115, 0.90, 0.14, 0.84, 0.18, 0.74, 0.20, 0.60, 0.235, 0.52, 0.275, 0.49, 0.31, 0, 0.32]],
      weed: [[1, 0.755, 0.215, 0.76, 0.20, 0.80, 0.19, 0.86, 0.19, 0.85, 0.21, 0.80, 0.225], [1, 0.735, 0.355, 0.745, 0.325, 0.80, 0.345, 0.785, 0.365], [1, 0.67, 0.545, 0.68, 0.515, 0.74, 0.525, 0.755, 0.565, 0.72, 0.575],
        [1, 0.50, 0.59, 0.51, 0.565, 0.55, 0.57, 0.56, 0.60, 0.53, 0.605], [0.8, 0.42, 0.52, 0.44, 0.50, 0.47, 0.475, 0.51, 0.475, 0.51, 0.50]],
      crinoids: [[0.40, 0.695, 0.665, 0.715, 0.648, 0.735, 0.662, 0.73, 0.677, 0.705, 0.677], [0.40, 0.90, 0.575, 0.925, 0.562, 0.942, 0.575, 0.935, 0.587, 0.91, 0.587]],
      bed: [[1, 0.36, 1, 0.42, 0.88, 0.43, 0.62, 0.45, 0.58, 0.43, 0.55, 0.45, 0.51, 0.51, 0.48, 0.50, 0.30, 0.57, 0.285, 0.58, 0.255, 0.70, 0.225, 0.80, 0.215, 0.86, 0.20, 0.88, 0.17, 0.94, 0.14, 1, 0.12, 1, 1]],
    },
    night_spock:  { far: 0.32, surface: [[0.85, 0, 0, 1, 0, 1, 0.32, 0, 0.32]] },
    night_scotty: { far: 0.34, surface: [[0.85, 0, 0, 1, 0, 1, 0.34, 0, 0.34]] },
    night_picard: { far: 0.28, surface: [[0.85, 0, 0, 1, 0, 1, 0.28, 0, 0.28]] },
    arctic_spock:  { far: 0.22, surface: [[0.45, 0.18, 0, 0.86, 0, 0.86, 0.18, 0.18, 0.18]] },
    arctic_scotty: { far: 0.24, surface: [[0.50, 0.14, 0, 0.86, 0, 0.86, 0.20, 0.14, 0.20]] },
    arctic_picard: { far: 0.20, surface: [[0.45, 0.12, 0, 0.82, 0, 0.82, 0.16, 0.12, 0.16]] },
    mangrove_spock: {
      far: 0.24,
      surface: [[0.75, 0, 0, 1, 0, 1, 0.22, 0, 0.24]],
      weed: [[0.85, 0.05, 0.22, 0.92, 0.22, 0.92, 0.88, 0.05, 0.88]],
      bed: [[1, 0, 0.80, 0.20, 0.78, 0.50, 0.76, 0.80, 0.78, 1, 0.80, 1, 1, 0, 1]],
    },
    mangrove_scotty: {
      far: 0.30,
      surface: [[0.80, 0, 0, 1, 0, 1, 0.30, 0, 0.30]],
      weed: [[0.65, 0.02, 0.28, 0.35, 0.30, 0.35, 0.78, 0.02, 0.78], [0.75, 0.68, 0.28, 1, 0.28, 1, 0.82, 0.68, 0.82]],
      bed: [[1, 0, 0.78, 0.25, 0.74, 0.55, 0.72, 0.85, 0.74, 1, 0.76, 1, 1, 0, 1]],
    },
    mangrove_picard: {
      far: 0.26,
      surface: [[0.75, 0, 0, 1, 0, 1, 0.24, 0, 0.26]],
      weed: [[0.85, 0.12, 0.20, 0.92, 0.20, 0.92, 0.86, 0.12, 0.86]],
      bed: [[1, 0, 0.82, 0.30, 0.78, 0.60, 0.76, 1, 0.78, 1, 1, 0, 1]],
    },
    kelp_spock: {
      far: 0.24, kelp: true,
      surface: [[0.75, 0, 0, 1, 0, 1, 0.22, 0, 0.24]],
      weed: [[1, 0.0, 0.08, 0.36, 0.08, 0.36, 0.84, 0.0, 0.84], [1, 0.42, 0.08, 0.88, 0.08, 0.88, 0.80, 0.42, 0.80]],
      bed: [[1, 0, 0.80, 0.25, 0.74, 0.52, 0.72, 0.80, 0.78, 1, 0.84, 1, 1, 0, 1]],
    },
    kelp_scotty: {
      far: 0.26, kelp: true,
      surface: [[0.70, 0.25, 0, 0.78, 0, 0.78, 0.22, 0.25, 0.22]],
      weed: [[1, 0.0, 0.06, 0.34, 0.06, 0.34, 0.86, 0.0, 0.86], [1, 0.38, 0.10, 0.52, 0.10, 0.52, 0.84, 0.38, 0.84], [1, 0.62, 0.06, 1.0, 0.06, 1.0, 0.86, 0.62, 0.86]],
      bed: [[1, 0, 0.84, 0.25, 0.80, 0.50, 0.82, 0.78, 0.78, 1, 0.82, 1, 1, 0, 1]],
    },
    kelp_picard: {
      far: 0.22, kelp: true,
      surface: [[0.65, 0.25, 0, 1.0, 0, 1.0, 0.22, 0.25, 0.22]],
      weed: [[1, 0.34, 0.08, 0.62, 0.08, 0.62, 0.88, 0.34, 0.88]],
      bed: [[1, 0, 0.76, 0.32, 0.82, 0.58, 0.86, 1.0, 0.82, 1.0, 1.0, 0, 1.0], [1, 0, 0, 0.34, 0, 0.24, 0.22, 0, 0.28]],
    },
    trench_spock: {
      far: 0.52,
      bed: [[1, 0, 0.70, 0.35, 0.68, 0.70, 0.74, 1, 0.72, 1, 1, 0, 1]],
    },
    trench_scotty: {
      far: 0.50,
      bed: [[1, 0, 0.64, 0.35, 0.60, 0.70, 0.62, 1, 0.64, 1, 1, 0, 1]],
    },
    trench_picard: {
      far: 0.44,
      bed: [[1, 0.56, 0, 1, 0, 1, 1, 0.48, 1, 0.56, 0.45]],
    },
  };

  // ------------------------------------------------------------------ shaders
  const COMMON = `
    uniform vec4 uView;        // world x, y, w, h of this monitor
    vec3 lin(vec3 c) { return c * c; }
    vec3 disp(vec3 c) { return sqrt(max(c, 0.0)); }
  `;

  // One tileable caustic web; four phases advance at unrelated speeds.
  const CAUSTIC = `
    uniform vec4 uCausticPhase;
    uniform vec4 uCausticPhaseB;
    float web(vec2 q, vec4 ph) {
      vec2 p = mod(q * 6.2831853, 6.2831853) - 250.0;
      vec2 i = p;
      float c = 1.0;
      for (int n = 0; n < 4; n++) {
        float t = ph[n];
        i = p + vec2(cos(t - i.x) + sin(t + i.y), sin(t - i.y) + cos(t + i.x));
        c += 1.0 / length(vec2(p.x * 0.005 / sin(i.x + t), p.y * 0.005 / cos(i.y + t)));
      }
      c = 1.17 - pow(c / 4.0, 1.4);
      return pow(abs(c), 8.0);
    }
    // Two layers interfering: bright only where both focus, so the tiling never shows.
    // carried: how far the current has taken the pattern, in tiles of either layer (see drifted()).
    float caustics(vec2 w, vec4 carried) {
      float a = web(w / 210.0 - carried.xy, uCausticPhase);
      float b = web(mat2(0.80, -0.60, 0.60, 0.80) * w / 287.0 + 0.37 - carried.zw, uCausticPhaseB);
      return min(1.7, min(a, b) * 0.9 + (a + b) * 0.42);
    }
  `;

  const RIPPLE = `
    uniform vec4 uRipple[4];   // world x, y, radius, strength
    vec2 rippleSlope(vec2 w) {
      vec2 s = vec2(0.0);
      for (int i = 0; i < 4; i++) {
        vec4 r = uRipple[i];
        if (r.w <= 0.0) continue;
        vec2 d = (w - r.xy) * vec2(1.0, 1.25);
        float l = length(d) + 0.001;
        float x = (l - r.z) / 20.0;
        s += d / l * sin(x * 2.2) * exp(-x * x * 0.55) * r.w;
      }
      return s;
    }
  `;

  const SCREEN_VS = `
    attribute vec2 aPos;
    varying vec2 vWorld;
    uniform vec4 uView;
    void main() {
      vWorld = uView.xy + vec2(aPos.x * 0.5 + 0.5, 0.5 - aPos.y * 0.5) * uView.zw;
      gl_Position = vec4(aPos, 0.0, 1.0);
    }
  `;

  // The photo is carried, not redrawn: every pixel looks a little upstream of itself. Two copies half a
  // cycle apart are cross-faded, each being reset while the other covers for it, so the surface keeps
  // running downstream for ever. The mask decides what may move; stone and wood stay where they are.
  // All waves live in world coordinates and continue across the bezels.
  const BACKDROP_FS = COMMON + CAUSTIC + RIPPLE + `
    varying vec2 vWorld;
    uniform sampler2D uTank;
    uniform sampler2D uMask;   // surface, falls, weed, bed
    uniform sampler2D uWave;   // slope x, slope y, froth, height; tileable
    uniform vec4 uCover;       // tank texture uv scale, offset
    uniform vec3 uGrade;
    uniform float uSat, uCaustic, uBio, uHorizon;
    uniform vec4 uSway;
    uniform float uFlowDir;    // +1 the current runs to the right, -1 to the left
    uniform vec4 uWaveShift;   // distance run by the long and the short ripples, in tiles
    uniform vec4 uFrothShift;  // the same for two layers of white water
    uniform vec4 uBedShift;    // travel of the light patches; travel and strength of the veins
    uniform vec4 uBedWeb, uWebShift;
    uniform vec4 uCarry;       // cycle position, reach per cycle: surface x, falls x, falls y
    uniform vec4 uWater;       // refraction, shimmer, foam, light on the bed
    uniform vec4 uWeed;        // two phases, reach, swell
    uniform vec4 uTurbid;      // colour and share of suspended waste (0 = clear)
    void main() {
      vec2 s = (vWorld - uView.xy) / uView.zw;
      vec2 slope = rippleSlope(vWorld);
      vec4 m = texture2D(uMask, clamp(s, 0.001, 0.999) * uCover.xy + uCover.zw);
      float surface = m.r, falls = m.g * uWater.z, weed = m.b, bed = m.a;

      vec4 lng = texture2D(uWave, vWorld / vec2(1160.0, 300.0) - uWaveShift.xy);
      vec4 sht = texture2D(uWave, vWorld / vec2(540.0, 128.0) + 0.37 - uWaveShift.zw + (lng.rg - 0.5) * 0.06);
      vec2 wave = (lng.rg - 0.5) * 1.25 + (sht.rg - 0.5) * 0.85;
      float froth = texture2D(uWave, vWorld / vec2(460.0, 760.0) - uFrothShift.xy + wave * 0.05).b;
      float spray = texture2D(uWave, vWorld / vec2(210.0, 390.0) + 0.21 - uFrothShift.zw + wave * 0.08).b;

      // Displacement in world units.
      vec2 push = (sht.rg - 0.5) * 2.2;                                       // the whole view is seen through water
      push += wave * vec2(26.0, 11.0) * uWater.x * surface;
      push += (vec2(froth, spray) - 0.5) * vec2(11.0, 14.0) * falls;
      float along = vWorld.x * uFlowDir;
      float beat = along * 0.0120 + vWorld.y * 0.0060 - uWeed.x, flick = along * 0.0310 - vWorld.y * 0.0110 - uWeed.y;
      push += vec2(sin(beat) + 0.42 * sin(flick), 0.42 * cos(beat + 0.7) + 0.24 * cos(flick)) * (0.55 + 0.90 * lng.a) * uWeed.z * weed;
      push.x += uWeed.w * (surface + weed);
      vec2 carry = vec2(uCarry.y * surface * (1.0 - falls) + uCarry.z * falls, uCarry.w * falls);

      float k1 = fract(uCarry.x + (lng.a - 0.5) * 0.45), k2 = fract(k1 + 0.5);
      vec2 base = s + push / uView.zw + slope * 0.010, run = carry / uView.zw;
      vec2 uv1 = clamp(base - run * (k1 - 0.5), 0.001, 0.999) * uCover.xy + uCover.zw;
      vec2 uv2 = clamp(base - run * (k2 - 0.5), 0.001, 0.999) * uCover.xy + uCover.zw;
      float w2 = abs(2.0 * k1 - 1.0);
      vec3 raw = lin(mix(texture2D(uTank, uv1).rgb, texture2D(uTank, uv2).rgb, w2));
      float around = dot(lin(texture2D(uTank, uv1, 4.5).rgb), vec3(0.25, 0.60, 0.15));
      vec3 c = raw;
      float luma = dot(c, vec3(0.25, 0.60, 0.15));

      // Light on stones and sand. The bright net frozen into the photo is dimmed and lit again by
      // patches that travel with the current, then a living net is laid over it.
      float patches = smoothstep(0.30, 0.72, texture2D(uWave, vWorld / vec2(640.0, 270.0) - uBedShift.xy + wave * 0.03).a);
      float frozen = smoothstep(0.02, 0.22, luma - around);
      c *= mix(1.0, (0.80 + 0.42 * patches) * (1.0 - frozen * (0.26 - 0.46 * patches)), bed * min(1.0, uWater.w));
      float below = s.y - uHorizon;
      if (below > 0.004) {
        float z = 1.0 / (below + 0.055);
        vec2 floorPos = vec2((vWorld.x - uView.x - uView.z * 0.5) * z * 0.13, z * 92.0) + wave * 14.0;
        float ground = mix(smoothstep(0.10, 0.42, luma), smoothstep(0.008, 0.16, around), bed) * smoothstep(0.004, 0.10, below);
        c *= 1.0 + (caustics(floorPos, uBedWeb) - 0.24) * 1.15 * uWater.w * ground * uCaustic;
      }
      // Glitter where the waves meet the air.
      float top = max(smoothstep(0.42, 0.0, s.y) * 0.5, surface);
      if (top > 0.01 && below <= 0.004) c *= 1.0 + (caustics(vec2(vWorld.x * 0.40, vWorld.y * 1.4), uWebShift) - 0.2) * 0.26 * top * uCaustic;

      // Crests turn toward the sky for a moment and flash silver, all of them running downstream.
      float ridge = 1.0 - abs(2.0 * sht.a - 1.0);
      float crest = pow(ridge, 7.0) * smoothstep(0.50, 0.78, lng.a) + 0.55 * pow(1.0 - abs(2.0 * lng.a - 1.0), 16.0) * smoothstep(0.45, 0.75, sht.a);
      float open = smoothstep(0.35, 0.95, surface) * (1.0 - 0.8 * falls);
      c *= 1.0 + ((lng.a - 0.5) * 0.70 + (sht.a - 0.5) * 0.45) * open * uWater.y;
      c += vec3(0.74, 0.90, 0.94) * crest * open * uWater.y * (0.035 + 0.55 * around);

      // Open water is not empty: silky veins, drawn out along the current, slide past.
      float vein = texture2D(uWave, vWorld / vec2(2400.0, 330.0) + wave * vec2(0.012, 0.045) - vec2(uBedShift.z, 0.0)).a;
      float column = (1.0 - surface) * (1.0 - 0.72 * bed) * uBedShift.w;
      c *= 1.0 + (vein - 0.50) * 0.80 * column;
      c += vec3(0.018, 0.040, 0.040) * smoothstep(0.50, 1.0, vein) * column;

      // White water boils: clots of foam and dark gaps tumble down and away.
      float boil = froth * 0.62 + spray * 0.52;
      c *= 1.0 + (boil - 0.62) * (0.55 + 0.9 * lng.a) * falls;
      c += vec3(0.80, 0.93, 0.97) * smoothstep(0.62, 1.02, boil) * falls * smoothstep(0.05, 0.40, around) * 0.26;

      // Waste afloat: contrast drowns in amber-green light, most of all in the distance.
      if (uTurbid.a > 0.0) {
        float far = mix(0.72, 1.0, smoothstep(0.75, 0.0, bed)) * (0.88 + 0.24 * lng.a);
        vec3 soup = lin(uTurbid.rgb) * (0.42 + 1.9 * around + 0.35 * luma);
        c = mix(c * mix(vec3(1.0), vec3(0.94, 0.90, 0.52), uTurbid.a), soup, uTurbid.a * far * 0.86);
      }

      c = mix(vec3(dot(c, vec3(0.3, 0.55, 0.15))), c, uSat) * lin(uGrade);
      // Night bloom: living coral answers in its own colour.
      if (uBio > 0.0) {
        float mx = max(raw.r, max(raw.g, raw.b)), mn = min(raw.r, min(raw.g, raw.b));
        float coral = smoothstep(0.02, 0.16, raw.r - raw.b * 0.55) * smoothstep(0.25, 0.65, (mx - mn) / (mx + 0.02));
        float breath = 0.65 + 0.35 * sin(vWorld.x * 0.011 + vWorld.y * 0.017 + uSway.w);
        c += coral * breath * uBio * mix(vec3(0.00, 0.20, 0.22), vec3(0.16, 0.05, 0.24), smoothstep(0.05, 0.45, raw.r)) * luma * 2.2;
      }
      c += max(0.0, slope.x * -0.4 + slope.y * -0.8) * 0.05 * lin(uGrade);
      OUT = vec4(disp(c), 1.0);
    }
  `;

  // The swimming spine, shared by the photographs and the 3D bodies.
  const SPINE = `
    uniform float uPhase, uBend, uLift;   // uLift, cetaceans: resting height of the flukes
    uniform vec4 uAmp;         // head sweep, tail sweep, wave number, envelope power
    const float PIVOT = 0.42;  // centre of mass, measured from the snout

    // Direction of the spine at s (0 snout .. 1 tail), relative to the heading.
    float spine(float s, float gain) {
      // Lateral wave z(s) = A(s) sin(k s - phase) with a carangiform envelope, travelling tailward.
      float e = pow(max(s, 1e-4), uAmp.w);
      float A = (uAmp.x + uAmp.y * e) * gain;
      float dA = uAmp.y * uAmp.w * e / max(s, 0.02) * gain;
      float w = uAmp.z * s - uPhase;
      float slope = dA * sin(w) + A * uAmp.z * cos(w);
      // Turning: the rear follows the path the head has already swum.
      float back = max(0.0, s - PIVOT) / (1.0 - PIVOT);
      float front = max(0.0, PIVOT - s) / PIVOT;
      return -atan(slope) - uBend * (1.05 * pow(back + 1e-5, 1.35) - 0.20 * front);
    }
    // Cetaceans: the same wave stands upright. The back and peduncle rise and fall, y(s) = A(s) sin(k s - phase),
    // and the flukes, hinged at the end of the spine, trail the stroke by a quarter beat.
    float heave(float s, float gain) {
      float e = pow(max(s, 1e-4), uAmp.w);
      float A = (uAmp.x + uAmp.y * e) * gain;
      float dA = uAmp.y * uAmp.w * e / max(s, 0.02) * gain;
      float w = uAmp.z * s - uPhase;
      float back = max(0.0, s - PIVOT) / (1.0 - PIVOT);
      float slope = dA * sin(w) + A * uAmp.z * cos(w) + uLift * 2.0 * back / (1.0 - PIVOT);
      float fluke = smoothstep(0.84, 0.97, s) * 0.42 * gain * sin(uAmp.z - uPhase - 0.5);
      return -atan(slope) + fluke;
    }
    vec2 turn(vec2 p, float a) { float c = cos(a), s = sin(a); return vec2(c * p.x - s * p.y, s * p.x + c * p.y); }
  `;

  const FISH_VS = SPINE + `
    attribute vec3 aMesh;      // u (0 tail .. 1 head), v (0 back .. 1 belly), relief height
    uniform vec4 uView;
    uniform vec3 uPos;         // world x, y, drawn body length
    uniform vec3 uShape;       // height / length, half thickness, side (+1 / -1)
    uniform vec4 uCrop;        // sprite uv scale, offset
    uniform float uSpeedNorm, uSwimMode, uYaw, uPitch, uRoll, uTilt;
    uniform vec4 uPec;
    uniform float uFrenzy;     // 0 calm .. 1 fighting for its life
    uniform vec2 uPuff;        // pufferfish: 0 slim .. 1 ball; radius of the ball / length
    uniform vec4 uLimb[2];     // plesiosaurs: shoulder and tip of the front and the hind wing
    varying vec2 vUv;          // body uv
    varying vec2 vTex;
    varying vec2 vWorld;
    varying vec3 vFwd, vUp, vOut;
    varying float vRound;      // how much steeper the relief has become

    const float WING = 1.7;    // manta: sideways reach per unit of height in the photo

    // Flipper hinged at the shoulder; the blade bends progressively toward the tip.
    void flipper(inout vec2 p, inout float lat, vec2 root, vec2 tip, float width, float stroke, float sweep) {
      vec2 axis = tip - root;
      float len = length(axis);
      vec2 dir = axis / len;
      vec2 d = p - root;
      float along = clamp(dot(d, dir) / len, 0.0, 1.15);
      float off = abs(d.x * dir.y - d.y * dir.x);
      float w = pow(along, 1.35) * smoothstep(width, width * 0.45, off);
      vec2 r = turn(d * (1.0 - 0.16 * w * (0.5 + 0.5 * sweep)), stroke * w);
      p = mix(p, root + r, step(0.0001, w));
      lat += w * 0.10 * sweep;
    }

    void main() {
      float s = 1.0 - aMesh.x;
      float v = aMesh.y;
      float aspect = uShape.x, side = uShape.z;
      float gain = mix(0.30, 1.0, clamp(uSpeedNorm, 0.0, 1.0)) + 0.30 * max(0.0, uSpeedNorm - 1.0);
      gain *= 1.0 + 0.55 * uFrenzy;
      float up = (0.5 - v) * aspect;
      float lat = 0.0;         // sideways offset from the spine (+ toward the visible flank)
      float along = 0.0;       // offset along the spine (+ forward)

      bool rajiform = uSwimMode > 0.5 && uSwimMode < 1.5;
      if (rajiform) {
        // Rajiform: the stroke rolls outward from the midline and backward along the wing.
        float mid = mix(0.47, 0.66, aMesh.x);
        float q = v < mid ? (mid - v) / mid : (v - mid) / (1.0 - mid);
        float w = pow(q, 1.55);
        float ph = uPhase - 1.15 * q - 0.9 * s;
        float flap = sin(ph) + 0.16 * sin(2.0 * ph + 0.6);
        up += flap * w * 0.105 * gain;
        along -= w * 0.030 * cos(ph) * gain;
        // The photo looks down on a level animal: lay the wings out sideways (near wing toward the
        // viewer) and keep only the height the camera tilt does not already explain.
        lat += (v - mid) * aspect * WING;
        up += (v - mid) * aspect * WING * uTilt + aMesh.z * uShape.y;
        up -= 0.012 * sin(uPhase - 0.4) * gain;   // body rides against the stroke
      } else if (uSwimMode > 1.5 && uSwimMode < 2.5) {
        // Chelonian: rigid shell, front flippers row together, rear flippers trim.
        vec2 p = vec2(aMesh.x, up);
        float g = mix(0.45, 1.0, clamp(uSpeedNorm, 0.0, 1.2));
        float stroke = sin(uPhase) * 0.46 * g;
        flipper(p, lat, vec2(0.66, 0.02 * aspect), vec2(0.42, -0.50 * aspect), 0.17, -stroke, cos(uPhase));
        flipper(p, lat, vec2(0.80, 0.08 * aspect), vec2(0.745, -0.32 * aspect), 0.10, -stroke * 0.8, -cos(uPhase));
        float rear = smoothstep(0.24, 0.0, aMesh.x) * smoothstep(0.35, 0.6, v);
        p.y += rear * 0.022 * sin(uPhase + 1.9) * g;
        float neck = smoothstep(0.76, 1.0, aMesh.x) * smoothstep(0.62, 0.40, v);
        p.y += neck * 0.010 * sin(uPhase + 0.8);
        along = p.x - aMesh.x;
        up = p.y - 0.010 * sin(uPhase - 0.5) * g;
      } else if (uSwimMode > 5.5 && uSwimMode < 6.5) {
        // Plesiosaur: four wings fly it through the water, the hind pair half a beat behind; the neck snakes ahead.
        vec2 p = vec2(aMesh.x, up);
        float g = mix(0.50, 1.0, clamp(uSpeedNorm, 0.0, 1.2));
        for (int i = 0; i < 2; i++) {
          float ph = uPhase - 2.2 * float(i);
          vec2 root = vec2(uLimb[i].x, (0.5 - uLimb[i].y) * aspect), tip = vec2(uLimb[i].z, (0.5 - uLimb[i].w) * aspect);
          flipper(p, lat, root, tip, uPec.w, -sin(ph) * uPec.z * g, cos(ph));
        }
        float neck = max(0.0, aMesh.x - uPec.x) / (1.0 - uPec.x);
        float reach = neck * neck * (3.0 - 2.0 * neck), curl = 5.2 * neck - uPhase;
        p.y += reach * uPec.y * (sin(curl) + 0.35 * sin(1.7 * curl + 0.8));
        lat += reach * uPec.y * 1.3 * sin(0.8 * curl - 1.1);
        along = p.x - aMesh.x;
        up = p.y - 0.007 * sin(uPhase - 0.5) * g;
      } else if (uSwimMode > 3.5 && uSwimMode < 4.5 && uPec.w > 0.5) {
        // Ammonite: the coil is stone; head and arms, ahead of it, give way to the jet and stream along.
        float arms = smoothstep(uPec.x, 1.0, aMesh.x), head = smoothstep(0.50, 0.68, aMesh.x);
        float jet = sin(uPhase), own = v * 9.0 + sin(v * 27.0) * 0.9;     // each arm keeps its own time
        float axis = 0.13 * aspect;                                         // half height of the crown of arms, below the middle
        up = mix(up, -axis + (up + axis) * (1.03 - 0.17 * jet), arms);
        up += arms * uPec.y * (0.75 * sin(5.5 * aMesh.x - uPhase) + 0.45 * sin(9.0 * aMesh.x - 2.0 * uPhase + own));
        lat += arms * uPec.y * 1.2 * sin(7.0 * aMesh.x - 2.0 * uPhase + own + 1.1);
        along += head * 0.010 * jet + arms * 0.028 * jet;
      } else if (uSwimMode > 3.5 && uSwimMode < 4.5) {
        // Squid, mantle first: the mantle pumps, its side fins ripple and the arms trail loosely behind.
        float arms = smoothstep(uPec.x, 1.0, s);
        float mantle = smoothstep(uPec.x + 0.04, uPec.x - 0.10, s);
        float jet = sin(uPhase);
        float wild = 1.0 + 1.9 * uFrenzy;
        up *= 1.0 + 0.10 * jet * mantle * sin(3.14159 * clamp(s / uPec.x, 0.0, 1.0));
        // Arms gather while the jet fires and fan out as it refills.
        up *= mix(1.0, 1.05 - 0.30 * jet + 0.25 * uFrenzy, arms);
        float own = v * 5.0 + sin(v * 23.0) * 0.8;     // each arm keeps its own time
        float sway = sin(6.0 * s - uPhase) + 0.55 * uFrenzy * sin(11.0 * s - 3.0 * uPhase + own) + 0.30 * sin(8.0 * s - 2.0 * uPhase + own);
        up += arms * arms * uPec.y * wild * sway;
        lat += arms * arms * uPec.y * 1.3 * wild * sin(7.0 * s - 2.0 * uPhase + own + 1.1);
        along += arms * 0.035 * jet;
        float edge = smoothstep(0.45, 1.0, abs(v - 0.5) * 2.0);
        lat += edge * mantle * uPec.z * sin(15.0 * s - 3.0 * uPhase);
        up += edge * mantle * uPec.z * 0.30 * sin(15.0 * s - 3.0 * uPhase + 1.2);
      } else if ((uSwimMode > 4.5 && uSwimMode < 5.5) || (uSwimMode > 6.5 && uSwimMode < 7.5)) {
        // Flippers steer: they sweep slowly at the shoulder, half a beat behind the tail.
        vec2 d = vec2(aMesh.x - uPec.x, (v - uPec.y) * aspect);
        float blade = smoothstep(0.55, 0.95, v) * smoothstep(uPec.z, 0.0, abs(d.x)) * uPec.w;
        up += blade * 0.8 * sin(uPhase - 2.2) * gain;
        along -= blade * 0.9 * cos(uPhase - 2.2) * gain;
        lat += blade * (0.8 + 0.5 * sin(uPhase - 1.4));
      } else {
        // Bony fish: soft fins trail the body wave, pectorals scull.
        float edge = abs(v - 0.5) * 2.0;
        float soft = smoothstep(0.55, 1.0, edge) * smoothstep(0.15, 0.75, s);
        lat += soft * 0.022 * sin(7.0 * s - uPhase - 0.9) * gain;
        if (uSwimMode > 2.5 && uSwimMode < 3.5) {
          // Trailing dorsal banner: light, late and loose.
          float banner = smoothstep(0.34, 0.02, v) * smoothstep(0.34, 1.0, s);
          lat += banner * 0.085 * sin(6.0 * s - uPhase - 1.3);
          up += banner * (0.026 * sin(5.2 * s - uPhase - 0.5) + 0.014 * sin(9.0 * s - 2.0 * uPhase));
        }
        vec2 d = vec2(aMesh.x - uPec.x, (v - uPec.y) * aspect);
        float fin = smoothstep(uPec.z, 0.0, length(d)) * uPec.w;
        float scull = 2.0 * uPhase;
        lat += fin * (0.9 + 0.9 * sin(scull));
        along -= fin * 0.55 * sin(scull);
        up += fin * 0.60 * cos(scull);
      }

      // Inflation: every cross-section of the trunk grows into the matching slice of a sphere, while
      // snout, tail and fins keep their size and end up sitting on the ball.
      float girth = aMesh.z * uShape.y;
      vRound = 1.0;
      if (uPuff.x > 0.0) {
        float R = uPuff.y, x = aMesh.x - 0.585;
        float slice = sqrt(max(0.0, R * R - x * x));
        float slim = aspect * 0.445 * (1.0 - 0.62 * pow(min(1.0, abs(x) / 0.40), 2.0));   // half height of the calm trunk
        float swell = max(1.0, (slice + 0.02) / slim);
        float fins = smoothstep(0.30, 0.10, aMesh.x);
        up = mix(up, (up + 0.012) * mix(swell, 1.0, fins), uPuff.x);
        // One factor per column for both sides of the outline, so the flanks keep closing exactly along it.
        float trunk = max(uShape.y, slice * 1.04), ball = aMesh.z * trunk;
        ball = mix(ball, max(ball, sqrt(max(0.0, trunk * trunk - up * up))), 0.60 * smoothstep(0.0, 0.45, aMesh.z));
        girth = mix(girth, ball, uPuff.x);
        along += uPuff.x * 0.055 * smoothstep(0.32, 0.0, aMesh.x);   // the tail is drawn in
        vRound = mix(1.0, 2.3, uPuff.x);
      }

      vec3 p, f, u, o;
      float ds = (s - PIVOT) / 12.0;
      if ((uSwimMode > 4.5 && uSwimMode < 5.5) || (uSwimMode > 6.5 && uSwimMode < 7.5)) {
        // Vertical stroke plus a sideways lean into the turn, walked along the spine in three dimensions.
        vec3 joint = vec3(0.0);
        for (int i = 0; i < 12; i++) {
          float q = PIVOT + (float(i) + 0.5) * ds;
          float a = heave(q, gain), b = -uBend * (q - PIVOT);
          joint -= vec3(cos(a) * cos(b), sin(a), cos(a) * sin(b)) * ds;
        }
        float a = heave(s, gain), b = -uBend * (s - PIVOT);
        f = vec3(cos(a) * cos(b), sin(a), cos(a) * sin(b));
        u = vec3(-sin(a) * cos(b), cos(a), -sin(a) * sin(b));
        o = vec3(-sin(b), 0.0, cos(b)) * side;
        p = joint + f * along + u * up + o * (girth + lat);
      } else {
      // Walk the 12-segment spine from the centre of mass to this vertex.
      vec2 joint = vec2(0.0);
      for (int i = 0; i < 12; i++) {
        float a = spine(PIVOT + (float(i) + 0.5) * ds, gain);
        joint -= vec2(cos(a), sin(a)) * ds;
      }
      float a = spine(s, gain);
      vec2 tangent = vec2(cos(a), sin(a));
      vec2 normal = vec2(-tangent.y, tangent.x);
      vec2 fs = joint + tangent * along + normal * side * (rajiform ? lat : girth + lat);

      p = vec3(fs.x, up, fs.y);
      f = vec3(tangent.x, 0.0, tangent.y);
      u = vec3(0.0, 1.0, 0.0);
      o = rajiform ? vec3(0.0, 0.80, 0.60 * side) : vec3(normal.x, 0.0, normal.y) * side;
      }

      #define POSE(q) q.yz = turn(q.yz, uRoll); q.xy = turn(q.xy, uPitch); q.xz = turn(q.xz, uYaw);
      POSE(p) POSE(f) POSE(u) POSE(o)
      vFwd = f; vUp = u; vOut = o;

      // Mild perspective plus an eye-level tilt: we look down on low fish and up at high ones.
      float persp = 1.0 / (1.0 - p.z * 0.24);
      vec2 w = uPos.xy + uPos.z * vec2(p.x * persp, -(p.y * persp - p.z * uTilt));
      vWorld = w;
      vUv = aMesh.xy;
      vTex = aMesh.xy * uCrop.xy + uCrop.zw;
      vec2 n = (w - uView.xy) / uView.zw;
      gl_Position = vec4(n.x * 2.0 - 1.0, 1.0 - n.y * 2.0, 0.0, 1.0);
    }
  `;

  // What stands between the viewer and an animal: rock, coral, driftwood and plants of the photo, from its depth map.
  const TERRAIN = `
    uniform sampler2D uTerrainDepth, uMask;
    uniform vec4 uDepthCal;    // depth of the farthest and of the nearest terrain, where the map begins to count, 1 = has a map
    uniform float uClear;      // 1: always this side of everything (whatever is on the line)

    float terrainAt(vec2 uv, float bias) {
      // The mirrored water surface looks solid to the depth estimate; the mask of the surface takes it out again.
      // Its soft lower fringe (below 0.14) reaches over the tops of boulders and must not wear them away.
      float solid = texture2D(uTerrainDepth, uv, bias).r * (1.0 - smoothstep(0.14, 0.30, texture2D(uMask, uv).r));
      return solid > uDepthCal.z ? mix(uDepthCal.x, uDepthCal.y, smoothstep(uDepthCal.z, 0.95, solid)) : 0.0;
    }
    // x: how much of something at depth z is hidden here.  y: how deep it sits in the shade of a rock close by.
    vec2 hidden(vec2 world, float z) {
      if (uDepthCal.w < 0.5) return vec2(0.0);
      vec2 uv = clamp((world - uView.xy) / uView.zw, 0.001, 0.999) * uCover.xy + uCover.zw;
      z += uClear;
      // Narrow, or an animal brushing along a rock would turn to glass; the outline of a rock is soft in the map itself.
      return vec2(smoothstep(z - 0.005, z + 0.011, terrainAt(uv, 0.0)), smoothstep(z - 0.07, z + 0.10, terrainAt(uv, 3.6)));
    }
  `;

  // The water around an animal and between it and the viewer, shared by the photographs and the 3D bodies.
  const WATER_COLUMN = `
    uniform sampler2D uTank;
    uniform vec4 uCover, uCave, uTurbid;
    uniform vec3 uGrade, uScatter;
    uniform float uDepth, uMurk;

    // In-scattered light takes the colour of the open water around the fish. It is capped so pale
    // sand behind a distant fish never shines through it.
    vec3 surroundings(vec2 world) {
      vec2 s = clamp((world - uView.xy) / uView.zw, 0.0, 1.0);
      vec3 water = lin(texture2D(uTank, s * uCover.xy + uCover.zw, 7.0).rgb) * lin(uGrade);
      return min(water, lin(uScatter) * 2.6 + 0.004);
    }
    vec3 submerge(vec3 c, vec3 water, float far, vec2 world) {
      // Beer-Lambert absorption (red dies first), then in-scattered water light.
      // The far blue has a colour of its own, whatever stands beside the animal in the picture.
      vec3 scatter = mix(lin(uScatter), water, 0.62 - 0.34 * far);
      // Clear water still swallows the far end of the view, so murk counts for less there than up close.
      float murk = mix(uMurk, 1.0, 0.32);
      float path = (0.05 + far * 2.10) * murk;
      c *= exp(-vec3(1.05, 0.30, 0.15) * path);
      float fog = 1.0 - exp(-(0.015 + 1.55 * pow(far, 1.40)) * murk);
      c = mix(c, scatter, fog);
      if (uTurbid.a > 0.0) {
        float haze = uTurbid.a * (0.34 + 0.42 * far);
        c = mix(c * mix(vec3(1.0), vec3(0.96, 0.92, 0.58), uTurbid.a), (lin(uTurbid.rgb) * 0.62 + water * 0.5) * lin(uGrade), haze);
      }

      // Deep inside the cave only a trace of blue light is left.
      if (uCave.z > 0.0) {
        float inside = smoothstep(1.12, 0.45, length((world - uCave.xy) / uCave.zw)) * smoothstep(0.90, 0.76, uDepth);
        c = mix(c, c * vec3(0.16, 0.22, 0.27), inside);
      }
      return c;
    }
  `;

  const FISH_FS = COMMON + CAUSTIC + WATER_COLUMN + TERRAIN + `
    varying vec2 vUv;
    varying vec2 vTex;
    varying vec2 vWorld;
    varying vec3 vFwd, vUp, vOut;
    varying float vRound;
    uniform sampler2D uSkin, uRelief;
    uniform vec3 uSun, uAmbient;
    uniform float uCaustic, uBio, uGloss, uGround, uSat, uOpacity;
    uniform vec4 uSway, uWebShift;

    void main() {
      float far = clamp((1.02 - uDepth) / 0.82, 0.0, 1.0);
      vec2 rock = hidden(vWorld, uDepth);
      if (rock.x > 0.985) discard;
      // Distance softens the photo slightly: scattering blurs, and a crisp edge reads as a sticker.
      vec4 skin = texture2D(uSkin, vTex, far * 1.15 - 0.45);
      if (skin.a < 0.012) discard;
      vec3 albedo = lin(min(skin.rgb / skin.a, 1.0));

      vec4 relief = texture2D(uRelief, vUv);
      vec2 g = (relief.gb - 0.5) * 5.0 * vRound;
      vec3 N = normalize(vOut - g.x * vFwd - g.y * vUp);
      float body = relief.r;
      float back = smoothstep(0.15, 0.85, 1.0 - vUv.y);

      vec3 water = surroundings(vWorld);

      // Sun from above, sky-blue fill, and light returned by pale sand to the belly.
      vec3 L = normalize(vec3(-0.22, 0.90, 0.38));
      float wrap = clamp(dot(N, L) * 0.60 + 0.40, 0.0, 1.0);
      float sky = N.y * 0.5 + 0.5;
      vec3 sun = lin(uSun), ambient = lin(uAmbient);
      vec3 light = ambient * mix(0.40, 0.78, sky) + sun * wrap * 0.80;
      light += ambient * vec3(0.95, 1.0, 0.92) * uGround * (1.0 - sky) * 0.45;
      light *= mix(0.66, 1.0, smoothstep(1.02, 0.52, vUv.y + (0.5 - sky) * 0.25));   // ventral shade
      vec3 c = mix(vec3(dot(albedo, vec3(0.3, 0.55, 0.15))), albedo, uSat) * light;

      // Fin membranes glow a little with the light behind them.
      float membrane = 1.0 - smoothstep(0.04, 0.34, body);
      c += albedo * (water * 1.5 + sun * 0.10) * membrane * 0.45;

      // Caustic web sliding over the back, in world space so it continues across monitors.
      float web = caustics(vWorld * vec2(1.15, 1.5) + N.xy * 26.0, uWebShift);
      float lit = back * smoothstep(-0.25, 0.65, N.y + 0.25) * mix(1.0, 0.55, far);
      c += (albedo * 1.15 + 0.030) * sun * web * lit * uCaustic * 5.0;
      c *= 1.0 - 0.20 * lit * uCaustic;

      // Wet scales: broad sheen plus a tighter glint broken up by the scale pattern.
      vec3 H = normalize(L + vec3(0.0, 0.0, 1.0));
      float nh = max(dot(N, H), 0.0);
      float grain = 0.45 + 1.1 * smoothstep(0.10, 0.75, dot(albedo, vec3(0.33)));
      float sheen = pow(nh, 9.0) * 0.16 + pow(nh, 42.0) * 0.34 * grain * (0.6 + web);
      c += sun * vec3(0.86, 0.97, 1.0) * sheen * uGloss * mix(0.35, 1.0, body);

      // Downwelling light grazing the dorsal contour.
      float edge = 1.0 - smoothstep(0.03, 0.42, body);
      float rim = edge * smoothstep(0.10, 0.80, N.y) * back;
      c += mix(ambient, sun, 0.5) * vec3(0.62, 0.92, 1.0) * rim * (0.16 + 0.30 * web * uCaustic);

      c = submerge(c, water, far, vWorld);

      if (uBio > 0.0) {
        float run = 0.5 + 0.5 * sin(vUv.x * 17.0 + uSway.w * 2.0 + vUv.y * 5.0);
        float skinLight = smoothstep(0.02, 0.45, dot(albedo, vec3(0.33)));
        float line = edge * (0.10 + 0.55 * skinLight) * (0.45 + 0.55 * sky) + 0.10 * skinLight;
        vec3 glow = mix(vec3(0.02, 0.46, 0.56), vec3(0.62, 0.30, 0.05), smoothstep(0.62, 0.95, sin(vUv.x * 9.0 - uSway.w) * 0.5 + 0.5));
        c += glow * line * (0.25 + 0.75 * run * run) * uBio * mix(0.62, 0.35, far);
      }

      c *= 1.0 - 0.42 * rock.y;
      float alpha = skin.a * mix(0.86, 1.0, smoothstep(0.02, 0.22, body)) * uOpacity * (1.0 - rock.x);
      OUT = vec4(disp(c) * alpha, alpha);
    }
  `;

  // ------------------------------------------------------------------ 3D bodies
  const W3D_PROJECT = window.KelpWorld3D?.PROJECT_GLSL || `
    const float FOCAL3D = 1800.0;
    const float X0_3D = 2200.0;
    const float Y0_3D = 820.0;
    uniform vec3 uCam3D;
    vec4 project3D(vec3 P, vec4 view, out vec2 wScreen, out float dZ) { dZ = 1800.0; wScreen = P.xy; return vec4(0.0, 0.0, 0.0, 1.0); }
  `;
  const W3D_WATER = window.KelpWorld3D?.WATER_OPTICS_GLSL || `
    uniform vec3 uCam3D;
    vec3 water3D(vec3 P, vec3 sc, vec3 sn, vec3 am) { return lin(sc); }
    vec3 submerge3D(vec3 c, vec3 P, vec3 sc, vec3 sn, vec3 am, float m) { return c; }
  `;
  const W3D_SHADOW = window.KelpWorld3D?.SHADOW_SAMPLE_GLSL || `
    uniform sampler2D uShadowMap;
    float sampleShadow3D(vec4 sc) { return 1.0; }
  `;
  // A point of the picture at depth z, as a place in the 3D world: the inverse of the camera at rest.
  const W3D_PLACE = `
    vec3 place3D(vec2 w, float z) {
      float ds = mix(0.34, 1.28, clamp((z - 0.18) / 0.87, 0.0, 1.0));
      float k = 1.0 / max(0.28, ds);
      return vec3(X0_3D + (w.x - X0_3D) * k, Y0_3D + (w.y - Y0_3D) * k, FOCAL3D * k);
    }
  `;
  const IDENTITY4 = new Float32Array([1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1]);

  const BODY_VS = SPINE + W3D_PROJECT + `
    attribute vec3 aPoint;     // x nose +0.5 .. tail -0.5, y back, z right flank
    attribute vec3 aNormal;
    attribute vec2 aUv;
    attribute vec2 aLimb;      // fore and hind flipper: 0 body .. 1 tip
    attribute float aThin;     // 0 solid flesh .. 1 a membrane that lets light through
    uniform vec4 uView;
    uniform vec3 uPos;         // world x, y, drawn body length
    uniform vec3 uRoot[2];     // right shoulder and right hip; the left ones are mirrored
    uniform vec4 uPec;         // species-specific fin / cephalopod parameters
    uniform vec2 uPuff;        // 3D pufferfish inflation: 0 slim .. 1 ball; target radius
    uniform float uSpeedNorm, uFrenzy, uSwimMode, uYaw, uPitch, uRoll, uTilt;
    uniform float uWorld3D, uSize3D, uShadowPass;
    uniform vec3 uPos3D;
    uniform mat4 uLightVP;
    uniform vec4 uSway;        // slow phases of the shared clock
    uniform float uJaw;        // 0 shut .. 1 mouth thrown open to engulf
    uniform float uAge, uMorphKind, uKype;   // 0 juvenile .. 1 old; see MORPH; 1 = a male that grows a hooked jaw
    varying vec3 vRest;        // the point on the body at rest
    varying float vMaw;        // 0 upper jaw .. 1 lower jaw
    varying vec2 vLimb;        // aLimb, for the skin
    varying vec2 vTex;
    varying vec2 vWorld;
    varying vec3 vNormal;
    varying vec3 vBody;        // turned body in body lengths: x right, y up, z toward the viewer
    varying vec2 vPlace;       // 0 snout .. 1 tail, 0 back .. 1 belly
    varying float vThin;
    varying vec3 vPos3D;
    varying vec4 vShadow3D;

    // A flipper hinged at its root, in the space of the right side. up lifts the tip, back sweeps it
    // tailward, nose raises the leading edge.
    vec3 wing(vec3 p, vec3 root, float w, float up, float back, float nose) {
      float k = smoothstep(0.0, 0.55, w);
      vec3 d = p - root;
      d.xy = turn(d.xy, nose * k);
      d.zy = turn(d.zy, up * k);
      d.xz = turn(d.xz, back * k);
      return root + d;
    }

    // The mermaid. Everything ahead of the ribs is the still point her eyes need; the kick begins below them and
    // grows as it runs down the spine into the flukes.
    const float RIBS = 0.24;
    float kick(float s, float gain) {
      float d = max(s - RIBS, 1e-4), e = pow(d / (1.0 - RIBS), uAmp.w);
      float w = uAmp.z * s - uPhase;
      float slope = uAmp.y * gain * e * (uAmp.w / d * sin(w) + uAmp.z * cos(w));
      // The flukes are a hydrofoil on a soft hinge: they feather a quarter beat behind the stroke.
      return -atan(slope) + smoothstep(0.79, 0.96, s) * 0.36 * gain * sin(uAmp.z - uPhase - 1.45);
    }
    float lean(float s) { return -uBend * 1.25 * max(0.0, s - RIBS); }

    vec3 mermaid(vec3 p) {
      float arm = aLimb.x, hair = aLimb.y, side = p.z < 0.0 ? -1.0 : 1.0;
      float effort = clamp(uSpeedNorm, 0.0, 1.4), gain = mix(0.34, 1.0, smoothstep(0.1, 1.0, effort)) + 0.25 * max(0.0, effort - 1.0);
      float calm = 1.0 - smoothstep(0.35, 1.05, effort);

      // Arms: at rest they drift open and scull, never quite in step; under way they are drawn in along the body.
      if (arm > 0.0) {
        float slow = side > 0.0 ? uSway.z : uSway.z + 1.9, drift = side > 0.0 ? uSway.y : uSway.y + 0.8;
        float lag = 0.75 * arm;                                      // the hand follows the shoulder
        vec3 root = uRoot[0], d = vec3(p.x, p.y, p.z * side) - root;
        float shoulder = smoothstep(0.0, 0.34, arm), elbow = smoothstep(0.42, 0.72, arm);
        float open = calm * (0.24 + 0.20 * sin(slow - lag)) + 0.05 * sin(uPhase - 1.2 - lag);
        float raise = calm * (0.16 + 0.22 * sin(drift - lag)) - (1.0 - calm) * 0.02 + 0.04 * sin(uPhase - 2.0 - lag);
        float reach = calm * (0.10 + 0.16 * sin(slow + 1.3 - lag)) - (1.0 - calm) * 0.26 + 0.05 * sin(uPhase - 0.6 - lag);
        d.xy = turn(d.xy, reach * shoulder + (0.10 + 0.12 * sin(drift + 0.9)) * calm * elbow);
        d.zy = turn(d.zy, raise * shoulder);
        d.xz = turn(d.xz, (0.10 - open - side * uBend * 0.18) * shoulder + (0.10 + 0.10 * sin(slow - 0.9)) * calm * elbow);
        p = root + d;
        p.z *= side;
      }

      // Hair: weightless, so it lifts, opens into a halo when she slows, and lets slow waves run out to its ends.
      if (hair > 0.0) {
        float w = hair * hair, l = 0.43 - p.x, own = p.z * 17.0 + p.y * 9.0;
        p.y += hair * (0.012 + 0.020 * calm) + w * (0.016 * sin(15.0 * l - uPhase) + 0.012 * sin(19.0 * l - 2.0 * uSway.x + own * 0.6) + 0.004 * sin(31.0 * l - 3.0 * uSway.y - own));
        p.z += w * (0.015 * sin(13.0 * l - uPhase + 1.4) + 0.013 * sin(18.0 * l - 2.0 * uSway.w + own * 0.7)) + p.z * w * (0.10 + 0.30 * calm);
        p.x -= w * 0.012 * (1.0 + sin(uPhase - 0.8));
      }

      // The head looks where she is going and takes the scalp along; loose hair is left behind in the turn.
      float head = smoothstep(0.330, 0.425, p.x + 0.35 * max(0.0, p.y - 0.06)) * (1.0 - arm);
      head = mix(head, 1.0 - 0.75 * hair, smoothstep(0.0, 0.25, hair));
      p.xz = vec2(0.345, 0.0) + turn(p.xz - vec2(0.345, 0.0), uBend * 0.42 * head);
      p.xy = vec2(0.345, 0.045) + turn(p.xy - vec2(0.345, 0.045), head * (0.035 * sin(uPhase - 1.0) * gain - 0.55 * uPitch));   // she keeps her eyes on the horizon
      p.z += uBend * 0.075 * hair * hair;

      // Hang the rest on the spine. An arm belongs to the shoulder it grows from, loose hair to the head.
      float s = mix(0.5 - p.x, RIBS - 0.02, max(smoothstep(0.0, 0.05, arm), smoothstep(0.0, 0.30, hair)));
      if (s <= RIBS) return p - vec3(0.5 - PIVOT, 0.0, 0.0);
      float along = p.x - (0.5 - s), ds = (s - RIBS) / 12.0;
      vec3 joint = vec3(PIVOT - RIBS, 0.0, 0.0);
      for (int i = 0; i < 12; i++) {
        float q = RIBS + (float(i) + 0.5) * ds, a = kick(q, gain), b = lean(q);
        joint -= vec3(cos(a) * cos(b), sin(a), cos(a) * sin(b)) * ds;
      }
      // The thin outer blades give way to the water, each by as much as it is far from the keel.
      p.y += smoothstep(0.82, 0.93, s) * p.z * p.z * 3.4 * gain * cos(uAmp.z - uPhase - 0.35);
      float a = kick(s, gain), b = lean(s);
      return joint + vec3(cos(a) * cos(b), sin(a), cos(a) * sin(b)) * along
                   + vec3(-sin(a) * cos(b), cos(a), -sin(a) * sin(b)) * p.y
                   + vec3(-sin(b), 0.0, cos(b)) * p.z;
    }

    // Anguilliform (eels): serpentine full-body S-wave smoothly gated behind the head so jaws stay steady.
    float eelSpine(float s, float gain) {
      float head = smoothstep(0.08, 0.22, s);
      float e = pow(max(s, 1e-4), uAmp.w);
      float A = (uAmp.x + uAmp.y * e) * gain * head;
      float dA = uAmp.y * uAmp.w * e / max(s, 0.05) * gain * head;
      float w = uAmp.z * s - uPhase;
      float slope = dA * sin(w) + A * uAmp.z * cos(w);
      float back = max(0.0, s - PIVOT) / (1.0 - PIVOT);
      float front = max(0.0, PIVOT - s) / PIVOT;
      return -atan(slope) - uBend * (1.15 * pow(back + 1e-5, 1.25) - 0.18 * front);
    }

    vec3 swim(vec3 p) {
      if (uSwimMode > 6.5 && uSwimMode < 7.5) return mermaid(p);
      // Medusa (crystal jelly / comb jelly): bell sits at +Y, tentacles hang down -Y; rotates about dome axis.
      if (uSwimMode > 9.5 && uSwimMode < 10.5) {
        float bell = smoothstep(-0.08, 0.44, p.y);
        float pulse = sin(uPhase);
        p.xz *= 1.0 - 0.19 * pulse * bell;
        p.y += 0.038 * pulse * bell;
        float tent = smoothstep(0.06, -0.48, p.y);
        p.x += tent * tent * 0.042 * sin(6.5 * tent - uPhase + p.z * 9.0);
        p.z += tent * tent * 0.038 * cos(5.8 * tent - uPhase + p.x * 8.0);
        return p;
      }
      // Benthic crawlers (spiny lobster, cleaner shrimp, crab, starfish): solidly grounded with subtle micro-motion.
      if (uSwimMode > 8.5 && uSwimMode < 9.5) {
        // Legs move only while the animal does; at rest every foot stays planted where it was put down.
        float walk = clamp(uSpeedNorm * 1.6, 0.0, 1.0);
        if (uPec.w > 3.5) {
          // Goby: the front half is propped on the pelvic disc, the rear sculls in a hop; the pectorals fan now and then.
          float s = 0.5 - p.x, rear = smoothstep(0.30, 1.0, s);
          p.z += rear * rear * (0.085 * walk * sin(5.2 * s - uPhase) - uBend * 0.22);
          float fan = smoothstep(0.045, 0.12, abs(p.z)) * smoothstep(0.02, 0.10, p.x) * smoothstep(0.34, 0.22, p.x);
          p.y += fan * uPec.y * (0.25 + 0.75 * walk) * sin(uPhase * 1.6 + (p.z > 0.0 ? 0.0 : 1.2)) * step(0.0, p.y + 0.04);
        } else if (uPec.w < 1.5) {
          float ant = smoothstep(uPec.x, 0.48, p.x) * smoothstep(-0.02, 0.18, p.y);
          p.z += ant * uPec.y * sin(uPhase + p.x * 6.0);
          p.y += ant * uPec.y * 0.45 * cos(uPhase * 1.1 + p.z * 8.0);
          float tailTip = smoothstep(-0.22, -0.48, p.x);
          p.y += tailTip * 0.012 * sin(uPhase * 0.8 + p.x * 5.0);
          // Each leg swings forward through the air for half its cycle and pushes, flat on the ground, for the other half.
          float legs = smoothstep(-0.02, -0.10, p.y) * smoothstep(0.03, 0.09, abs(p.z)) * walk;
          float gait = uPhase * 2.4 + p.x * 18.0 + (p.z > 0.0 ? 0.0 : 3.14159);
          p.x -= legs * 0.014 * cos(gait);
          p.y += legs * 0.022 * max(0.0, sin(gait));
        } else if (uPec.w < 2.5) {
          // Crab: four pairs step sideways in alternating tetrads, lifted only on the way forward.
          float outer = smoothstep(0.18, 0.48, length(p.xz)) * walk;
          float gait = uPhase * 2.2 + floor((p.x + 0.5) * 9.0) * 3.14159 + (p.z > 0.0 ? 0.0 : 1.5708);
          p.y += outer * 0.030 * max(0.0, sin(gait));
          p.z -= outer * 0.018 * cos(gait);
        } else {
          p.y += uPec.y * 0.35 * sin(uPhase) * smoothstep(-0.05, 0.08, p.y);
        }
        return p - vec3(0.5 - PIVOT, 0.0, 0.0);
      }
      float left = p.z < 0.0 ? 1.0 : 0.0, mirror = 1.0 - 2.0 * left;
      float gain = mix(0.30, 1.0, clamp(uSpeedNorm, 0.0, 1.0)) + 0.30 * max(0.0, uSpeedNorm - 1.0);
      gain *= 1.0 + 0.55 * uFrenzy;
      float g = mix(0.45, 1.0, clamp(uSpeedNorm, 0.0, 1.2));
      // Flatfish (hirame / karei): horizontal body in XZ (+Y dorsal up, +X mouth), vertical wave + fin fringe ripple.
      if (uSwimMode > 7.5 && uSwimMode < 8.5) {
        float s = 0.5 - p.x;
        float w = pow(max(s, 1e-4), 1.35) * g;
        p.y += (0.015 + 0.058 * w) * sin(5.2 * s - uPhase);
        float fringe = smoothstep(0.14, 0.34, abs(p.z));
        p.y += fringe * 0.022 * g * sin(9.0 * s - uPhase * 1.15 - abs(p.z) * 4.0);
        p.z += -uBend * 0.32 * max(0.0, s - PIVOT) * max(0.0, s - PIVOT);
        return p - vec3(0.5 - PIVOT, 0.0, 0.0);
      }
      bool rajiform = uSwimMode > 0.5 && uSwimMode < 1.5;
      bool chelonian = uSwimMode > 1.5 && uSwimMode < 2.5;
      bool glider = uSwimMode > 2.5 && uSwimMode < 3.5;
      bool cephalopod = uSwimMode > 3.5 && uSwimMode < 4.5;
      bool cetacean = uSwimMode > 4.5 && uSwimMode < 5.5;
      bool plesiosaur = uSwimMode > 5.5 && uSwimMode < 6.5;
      bool anguilliform = uSwimMode > 10.5 && uSwimMode < 11.5;
      bool quadruped = uSwimMode > 11.5 && uSwimMode < 12.5;
      float fore = aLimb.x, hind = aLimb.y;

      // Rajiform (Manta ray): wide horizontal wings roll outward from midline and backward along the chord.
      if (rajiform) {
        float s = 0.5 - p.x;
        float q = clamp(abs(p.z) / 0.54, 0.0, 1.0);
        float w = pow(q, 1.55);
        float ph = uPhase - 1.15 * q - 0.9 * s;
        float flap = sin(ph) + 0.16 * sin(2.0 * ph + 0.6);
        p.y += flap * w * 0.145 * gain - 0.012 * sin(uPhase - 0.4) * gain;
        p.x -= w * 0.028 * cos(ph) * gain;
        // Whip tail gently trails the glide and turn.
        float tail = smoothstep(-0.16, -0.48, p.x);
        p.z += tail * (0.036 * sin(4.5 * s - uPhase) - uBend * 0.35);
        p.y += tail * 0.016 * cos(3.5 * s - uPhase);
        return p - vec3(0.5 - PIVOT, 0.0, 0.0);
      }

      // Cephalopods: Ammonite (rigid coiled shell + streaming front arms) or Squid (mantle jet + trailing arms).
      if (cephalopod) {
        if (uPec.w > 0.5) {
          float arms = smoothstep(0.06, 0.46, p.x);
          float head = smoothstep(-0.02, 0.18, p.x);
          float jet = sin(uPhase), own = p.y * 18.0 + p.z * 21.0;
          p.yz *= mix(1.0, 1.03 - 0.15 * jet, arms);
          p.y += arms * uPec.y * (0.75 * sin(5.5 * (p.x + 0.5) - uPhase) + 0.42 * sin(9.0 * (p.x + 0.5) - 2.0 * uPhase + own));
          p.z += arms * uPec.y * 1.15 * sin(7.0 * (p.x + 0.5) - 2.0 * uPhase + own + 1.1);
          p.x += head * 0.008 * jet + arms * 0.022 * jet;
          return p - vec3(0.5 - PIVOT, 0.0, 0.0);
        } else {
          float s = 0.5 - p.x;
          float arms = smoothstep(uPec.x, 1.0, s);
          float mantle = smoothstep(uPec.x + 0.04, uPec.x - 0.10, s);
          float jet = sin(uPhase), wild = 1.0 + 0.8 * uFrenzy;
          p.yz *= 1.0 + 0.08 * jet * mantle * sin(3.14159 * clamp(s / max(uPec.x, 0.1), 0.0, 1.0));
          p.yz *= mix(1.0, 1.04 - 0.24 * jet + 0.22 * uFrenzy, arms);
          float own = p.y * 5.0 + p.z * 6.0;     // low, or an arm shears into a blade
          float sway = sin(6.0 * s - uPhase) + 0.34 * uFrenzy * sin(11.0 * s - 3.0 * uPhase + own) + 0.28 * sin(8.0 * s - 2.0 * uPhase + own);
          p.y += arms * arms * uPec.y * wild * sway;
          p.z += arms * arms * uPec.y * 1.25 * wild * sin(7.0 * s - 2.0 * uPhase + own + 1.1) - uBend * arms * 0.28;
          p.x -= arms * 0.026 * jet;
          float fin = smoothstep(0.05, 0.16, abs(p.z)) * mantle;
          p.y += fin * uPec.z * 1.1 * sin(15.0 * s - 3.0 * uPhase);
          return p - vec3(0.5 - PIVOT, 0.0, 0.0);
        }
      }

      // 3D radial inflation for a startled pufferfish: swells trunk into a sphere while snout, tail & fins ride outside.
      if (uPuff.x > 0.0) {
        vec3 c = vec3(0.06, -0.01, 0.0);
        vec3 d = p - c;
        float trunk = smoothstep(-0.34, -0.06, p.x) * smoothstep(0.46, 0.20, p.x) * (1.0 - 0.85 * fore);
        float r = length(d) + 1e-4;
        float target = max(r, uPuff.y * (0.88 + 0.14 * (1.0 - abs(d.x) / max(uPuff.y, 0.1))));
        p = mix(p, c + d * (target / r), uPuff.x * trunk * 0.92);
      }

      // Trailing dorsal banner for Moorish idol.
      if (glider) {
        float banner = smoothstep(0.08, 0.42, p.y) * smoothstep(0.12, -0.50, p.x);
        float s = 0.5 - p.x;
        p.z += banner * 0.075 * sin(6.0 * s - uPhase - 1.3);
        p.y += banner * 0.022 * sin(5.2 * s - uPhase - 0.5);
      }

      p.z *= mirror;
      if (chelonian) {
        // Underwater flight: down and back, up and forward, the blade twisting at each end of the stroke and
        // its tip lagging behind. The hind pair trims. The shell stays rigid.
        float ph = uPhase - 0.75 * fore;
        p = wing(p, uRoot[0], fore, 0.10 + 0.56 * g * sin(ph), g * (0.10 - 0.26 * sin(ph + 0.7) + 0.07 * sin(2.0 * ph)), 0.42 * g * cos(ph));
        p = wing(p, uRoot[1], hind, 0.17 * g * sin(uPhase + 1.9 - 0.5 * hind), 0.12 * g * cos(uPhase + 1.9) - uBend * mirror * 1.5, 0.16 * g * cos(uPhase + 1.9));
      } else if (plesiosaur) {
        // Four-wing underwater flight: both sides row together, hind flippers half a beat behind the fore pair.
        float pf = uPhase - 0.65 * fore, ph = uPhase - 2.2 - 0.65 * hind;
        p = wing(p, uRoot[0], fore, 0.06 + 0.46 * g * sin(pf), g * (0.06 - 0.20 * sin(pf + 0.7)), 0.34 * g * cos(pf));
        p = wing(p, uRoot[1], hind, 0.04 + 0.40 * g * sin(ph), g * (0.05 - 0.18 * sin(ph + 0.7)) - uBend * mirror * 0.5, 0.30 * g * cos(ph));
      } else if (cetacean) {
        // Flippers steer: they sweep slowly at the shoulder, half a beat behind the tail.
        float ph = uPhase - 2.2 - 0.4 * fore;
        p = wing(p, uRoot[0], fore, 0.17 * gain * sin(ph), 0.12 * gain * cos(ph), 0.12 * gain * cos(ph) - uBend * mirror * 0.35);
        // The fluke tips give way to the water.
        p.y += smoothstep(-0.40, -0.48, p.x) * p.z * p.z * 1.3 * gain * cos(uAmp.z - uPhase);
      } else if (quadruped) {
        // Polar bear: alternating left/right front-paw underwater dog-paddle + streamlined hind-leg kick.
        float ph = uPhase + 3.14159 * left;
        p = wing(p, uRoot[0], fore, -0.10 + 0.48 * g * sin(ph), 0.28 * g * cos(ph), 0.30 * g * cos(ph));
        p = wing(p, uRoot[1], hind, 0.14 * g * sin(ph + 1.5), 0.08 * g * cos(ph + 1.5), 0.14 * g * cos(ph + 1.5));
      } else if (!anguilliform) {
        // Paddles feather in turn, left against right, and are pressed to the body in a charge.
        float ph = uPhase + 3.14159 * left, tuck = 0.45 * uFrenzy;
        p = wing(p, uRoot[0], fore, 0.20 * g * sin(ph - 0.5 * fore), tuck + 0.13 * g * cos(ph), 0.24 * g * cos(ph) - uBend * mirror * 0.45);
        p = wing(p, uRoot[1], hind, 0.17 * g * sin(ph - 1.7 - 0.5 * hind), tuck + 0.11 * g * cos(ph - 1.7), 0.20 * g * cos(ph - 1.7) + uBend * mirror * 0.30);
      }
      p.z *= mirror;

      if (quadruped) {
        // Steady torso with gentle breathing bob and slight neck turn into uBend.
        float head = smoothstep(0.24, 0.46, p.x);
        p.xz = vec2(0.26, 0.0) + turn(p.xz - vec2(0.26, 0.0), uBend * 0.65 * head);
        p.y += 0.008 * sin(uPhase * 0.5) - 0.006 * g * sin(uPhase - 0.4);
        return p - vec3(0.5 - PIVOT, 0.0, 0.0);
      }
      if (chelonian) {
        // The neck looks into the turn and nods against the stroke.
        float neck = smoothstep(0.25, 0.44, p.x);
        vec2 d = vec2(p.x - 0.27, p.z);
        p.xz = vec2(0.27, 0.0) + turn(d, uBend * 2.2 * neck);
        p.y += neck * 0.010 * sin(uPhase + 0.8) - 0.014 * g * sin(uPhase - 0.5);
        return p - vec3(0.5 - PIVOT, 0.0, 0.0);
      }
      if (plesiosaur) {
        // Long neck glides gracefully ahead of the shoulders while the trunk rides the wing strokes.
        float neckStart = max(0.06, uRoot[0].x + 0.06);
        float neck = smoothstep(neckStart, 0.48, p.x);
        float curl = 5.0 * neck - uPhase;
        p.y += neck * 0.028 * (sin(curl) + 0.35 * sin(1.7 * curl + 0.8)) - 0.010 * g * sin(uPhase - 0.5);
        p.z += neck * 0.036 * sin(0.8 * curl - 1.1);
      }

      // Hang every cross-section on the bent spine. A flipper is carried whole by the section of its root.
      float s = 0.5 - p.x;
      if (!anguilliform) {
        s = mix(s, 0.5 - uRoot[0].x, smoothstep(0.0, 0.4, fore));
        s = mix(s, 0.5 - uRoot[1].x, smoothstep(0.0, 0.4, hind));
      }
      float along = p.x - (0.5 - s), ds = (s - PIVOT) / 12.0;
      vec3 joint = vec3(0.0);
      for (int i = 0; i < 12; i++) {
        float q = PIVOT + (float(i) + 0.5) * ds;
        float a = cetacean ? heave(q, gain) : 0.0;
        float b = cetacean ? -uBend * (q - PIVOT) : anguilliform ? eelSpine(q, gain) : spine(q, gain);
        joint -= vec3(cos(a) * cos(b), sin(a), cos(a) * sin(b)) * ds;
      }
      float a = cetacean ? heave(s, gain) : 0.0;
      float b = cetacean ? -uBend * (s - PIVOT) : anguilliform ? eelSpine(s, gain) : spine(s, gain);
      return joint + vec3(cos(a) * cos(b), sin(a), cos(a) * sin(b)) * along
                   + vec3(-sin(a) * cos(b), cos(a), -sin(a) * sin(b)) * p.y
                   + vec3(-sin(b), 0.0, cos(b)) * p.z;
    }

    // What the years do to the outline, before anything moves.
    vec3 ripen(vec3 p) {
      if (uMorphKind < 0.5) return p;
      if (uMorphKind < 1.5) {              // old ishidai: a hump rises behind the head
        p.y += 0.022 * smoothstep(0.58, 0.88, uAge) * smoothstep(-0.02, 0.12, p.x) * smoothstep(0.34, 0.20, p.x) * smoothstep(0.02, 0.10, p.y);
      } else if (uMorphKind > 2.5 && uMorphKind < 3.5) {
        p.yz *= 1.0 + 0.09 * smoothstep(0.65, 0.90, uAge) * smoothstep(-0.42, -0.18, p.x) * smoothstep(0.52, 0.30, p.x);
      } else if (uMorphKind > 3.5) {       // cock salmon: the snout lengthens and bends down over the lower jaw, which curves up to meet it
        float k = uKype * smoothstep(0.65, 0.92, uAge), snout = smoothstep(0.34, 0.48, p.x), lower = smoothstep(0.006, -0.022, p.y);
        p.y += k * (1.0 - lower) * 0.018 * (sin(snout * 3.14159) - 1.5 * snout * snout * snout);
        p.x += k * (1.0 - lower) * 0.020 * snout * snout;
        p.y += k * lower * 0.016 * snout * snout * snout;
      }
      return p;
    }
    // The strike: the lower jaw drops on its hinge, the upper lip is thrust forward and the gill covers flare, and all of it sucks.
    float mandible(vec3 p) { return smoothstep(0.006, -0.022, p.y) * (1.0 - aLimb.x); }      // the gape opens at y = -0.008
    vec3 gape(vec3 p) {
      if (uJaw < 0.004) return p;
      float lower = mandible(p), jawMask = lower * smoothstep(0.20, 0.47, p.x);
      p.y -= uJaw * 0.095 * jawMask;
      p.x -= uJaw * 0.030 * jawMask;
      float lip = (1.0 - lower) * smoothstep(0.30, 0.48, p.x) * smoothstep(0.11, 0.03, p.y);
      p.x += uJaw * 0.024 * lip;
      p.y += uJaw * 0.013 * lip;
      float gill = smoothstep(0.10, 0.16, p.x) * smoothstep(0.28, 0.20, p.x) * smoothstep(0.03, 0.05, abs(p.z)) * (1.0 - aLimb.x);
      p.z += uJaw * 0.038 * gill * sign(p.z);
      return p;
    }
    vec3 live(vec3 p) { return swim(gape(ripen(p))); }

    void main() {
      // The normal follows whatever the body does: two short steps along the skin are carried through the motion.
      const float STEP = 0.004;
      vec3 t1 = normalize(cross(aNormal, abs(aNormal.y) < 0.8 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0)));
      vec3 t2 = cross(aNormal, t1);
      vec3 p = live(aPoint);
      vec3 n = cross(live(aPoint + t1 * STEP) - p, live(aPoint + t2 * STEP) - p);

      #define POSE(q) q.yz = turn(q.yz, uRoll); q.xy = turn(q.xy, uPitch); q.xz = turn(q.xz, uYaw);
      POSE(p) POSE(n)
      vNormal = normalize(n);
      vBody = p;
      vTex = aUv;
      vThin = aThin;
      vLimb = aLimb;
      vRest = aPoint;
      vMaw = mandible(aPoint);
      vPlace = vec2(0.5 - aPoint.x, 0.5 - 0.5 * aNormal.y);

      if (uWorld3D > 0.5) {
        vec3 P3 = uPos3D + uSize3D * vec3(p.x, -p.y, -p.z);
        vPos3D = P3;
        vShadow3D = uLightVP * vec4(P3, 1.0);
        if (uShadowPass > 0.5) {
          gl_Position = vShadow3D;
          return;
        }
        float dZ;
        gl_Position = project3D(P3, uView, vWorld, dZ);
        return;
      }

      // The same mild perspective and eye-level tilt as the photographs.
      vPos3D = vec3(0.0);
      vShadow3D = vec4(0.0);
      float persp = 1.0 / (1.0 - p.z * 0.24);
      vec2 w = uPos.xy + uPos.z * vec2(p.x * persp, -(p.y * persp - p.z * uTilt));
      vWorld = w;
      vec2 c = (w - uView.xy) / uView.zw;
      gl_Position = vec4(c.x * 2.0 - 1.0, 1.0 - c.y * 2.0, clamp(-p.z * 1.2, -0.999, 0.999), 1.0);
    }
  `;

  const BODY_SHADOW_FS = COMMON + `
    void main() { OUT = vec4(1.0); }
  `;

  const BODY_FS = COMMON + CAUSTIC + WATER_COLUMN + TERRAIN + W3D_WATER + W3D_SHADOW + `
    varying vec2 vTex;
    varying vec2 vWorld;
    varying vec3 vNormal, vBody;
    varying vec2 vPlace;
    varying float vThin;
    varying vec2 vLimb;
    varying vec3 vPos3D;
    varying vec4 vShadow3D;
    uniform float uWorld3D;
    uniform sampler2D uSkin, uOrm, uBump;
    uniform float uMermaid, uFade;      // 1 for the mermaid; how much of her is here
    uniform vec3 uPos, uSun, uAmbient;
    uniform float uCaustic, uBio, uGloss, uGround, uSat, uTilt, uBumpiness, uGlow;
    uniform float uSwimMode, uPhase, uGlowKind;
    uniform float uJaw, uAge, uMorphKind, uGroundContact;
    uniform vec2 uBelly;       // lowest and highest point of the body at rest
    uniform vec4 uPec;
    uniform vec4 uSway, uWebShift;
    varying vec3 vRest;
    varying float vMaw;

    // Tangent-space relief without stored tangents: the frame comes from screen derivatives.
    vec3 bumped(vec3 N, float strength) {
      vec3 b = texture2D(uBump, vTex, 0.9).xyz * 2.0 - 1.0;
      vec3 px = dFdx(vBody), py = dFdy(vBody);
      vec2 tx = dFdx(vTex), ty = dFdy(vTex);
      vec3 qx = cross(py, N), qy = cross(N, px);
      vec3 T = qx * tx.x + qy * ty.x, B = qx * tx.y + qy * ty.y;
      float size = max(dot(T, T), dot(B, B));
      if (size <= 0.0) return N;
      // Slivers in the atlas hold extreme slopes that only suit the original surface; let them fade out.
      b.xy *= strength * smoothstep(0.30, 0.80, b.z);
      return normalize((T * b.x - B * b.y) * inversesqrt(size) + N * max(b.z, 0.3));
    }

    // Two creatures in one: a woman's skin and hair, and below the waist the tail of something that has always lived here.
    void princess(float far, vec2 rock) {
      vec3 photo = lin(texture2D(uSkin, vTex, far * 0.8 - 0.45).rgb), orm = texture2D(uOrm, vTex).rgb;
      float s = vPlace.x, lum = dot(photo, vec3(0.30, 0.55, 0.15));
      float arm = smoothstep(0.0, 0.05, vLimb.x);
      float tail = smoothstep(0.335, 0.385, s) * (1.0 - arm);
      float scales = max(tail, smoothstep(0.25, 0.70, orm.b) * (1.0 - arm));         // the bodice too
      float hair = (1.0 - scales) * (1.0 - smoothstep(0.022, 0.060, lum)) * step(s, 0.36);
      float flesh = (1.0 - scales) * (1.0 - hair);
      float veil = smoothstep(0.80, 0.93, s) * tail;
      float ao = mix(mix(0.62, 1.0, orm.r), mix(0.45, 1.0, orm.r), scales);

      vec3 G = normalize(vNormal), N = bumped(G, uBumpiness * mix(1.0, 0.25, flesh));
      vec3 V = normalize(vec3(0.0, uTilt, 1.0)), L = normalize(vec3(-0.22, 0.90, 0.38));
      float facing = clamp(dot(G, V), 0.0, 1.0), nl = dot(N, L), sky = N.y * 0.5 + 0.5;
      float nv = clamp(dot(N, V), 0.0, 1.0), rimward = 1.0 - max(nv, facing);
      vec3 water = uWorld3D > 0.5 ? water3D(vPos3D, uScatter, uSun, uAmbient) : surroundings(vWorld);
      float sh = uWorld3D > 0.5 ? sampleShadow3D(vShadow3D) : 1.0;
      vec3 tint = mix(vec3(1.0), water / max(max(water.r, water.g), max(water.b, 0.001)), 0.16) * 1.10;
      vec3 sun = lin(uSun) * tint, ambient = lin(uAmbient) * tint;
      vec2 fall = vec2(vWorld.x * 1.15, vWorld.y * 0.60 + vBody.z * uPos.z * 1.15) + N.xy * 16.0;
      float net = caustics(fall, uWebShift) * sh;
      float day = clamp(dot(sun, vec3(0.33)) * 1.15, 0.0, 1.0);

      // --- tail: mother-of-pearl over sea green ---
      // The photo only gives the scales, measured against their own surroundings; the hue runs from a dark back to a pale belly.
      float near_ = dot(lin(texture2D(uSkin, vTex, 3.6).rgb), vec3(0.30, 0.55, 0.15));
      float hip = scales * smoothstep(0.285, 0.325, s);
      float grain = mix(0.55, clamp(0.5 + 1.05 * (lum - near_) / (near_ + 0.06), 0.0, 1.0), hip), belly = smoothstep(0.42, -0.62, G.y);
      vec3 deep = vec3(0.004, 0.070, 0.078), mid = vec3(0.022, 0.270, 0.225), pearl = vec3(0.60, 0.66, 0.54);
      vec3 green = mix(mix(deep, mid, 0.30 + 0.70 * grain), mix(mid, pearl, 0.35 + 0.65 * grain), 0.04 + 0.62 * belly + 0.26 * smoothstep(0.55, 0.95, grain));
      vec3 nacre = 0.5 + 0.5 * cos(6.2832 * (vec3(0.02, 0.36, 0.52) + 0.95 * rimward + 0.42 * N.y + 0.9 * s) + 2.2 * (grain - 0.5));
      nacre = mix(vec3(0.18, 0.78, 0.62), mix(vec3(0.26, 0.74, 0.88), vec3(1.20, 0.62, 0.50), nacre.r), nacre.g);   // emerald, aquamarine, rose gold
      vec3 fin = mix(photo * vec3(1.06, 0.98, 1.00), mix(mid * 1.4, vec3(0.66, 0.46, 0.44), smoothstep(0.84, 0.98, s)), 0.42);
      vec3 bodice = mix(photo, mix(pearl, mid * 1.6, 0.35) * lum * 1.35, 0.62);
      vec3 shell = mix(bodice, mix(mix(photo * 0.7, green, 0.90), fin, veil), hip);

      vec3 albedo = mix(photo, shell, scales);
      albedo = mix(vec3(dot(albedo, vec3(0.30, 0.55, 0.15))), albedo, uSat);

      // --- light ---
      float wrap = clamp(nl * 0.60 + 0.40, 0.0, 1.0);
      vec3 light = ambient * mix(0.42, 0.78, sky) * ao + sun * wrap * 0.80 * mix(0.28, 1.0, sh) * mix(0.6, 1.0, ao);
      light += ambient * vec3(0.95, 1.0, 0.92) * uGround * (1.0 - sky) * 0.45 * ao;
      light += (ambient * 0.09 + water * 0.55) * (1.0 - 0.5 * sky) * uGlow * mix(1.0, 0.6, scales);
      vec3 c = albedo * light;

      // Blood under the skin: light that enters it comes out warmer and farther round, also on the shaded side.
      vec3 round_ = clamp((vec3(nl) + vec3(0.62, 0.36, 0.26)) / vec3(1.62, 1.36, 1.26), 0.0, 1.0);
      vec3 under = sun * round_ * 0.86 + ambient * (0.34 + 0.30 * sky) * vec3(1.16, 0.96, 0.90) + sun * vec3(0.30, 0.135, 0.085) * (1.0 - round_.g) * 0.55;
      under += (ambient * 0.20 + sun * 0.16) * vec3(1.10, 0.95, 0.86) * facing;                     // what the bright water before her sends back
      vec3 rosy = albedo * vec3(1.20, 1.02, 0.95);
      c = mix(c, rosy * under * mix(0.80, 1.0, ao), flesh);
      c += flesh * albedo * vec3(0.95, 0.42, 0.28) * sun * pow(rimward, 2.5) * (0.12 + 0.30 * smoothstep(-0.2, 0.6, nl));
      c = mix(c, albedo * light * 1.25 + vec3(0.0020, 0.0032, 0.0042) * day, hair);

      // Fluke: a veil with the bright water behind it.
      float gauze = veil * mix(0.65, 1.0, vThin), behind = clamp(0.60 - 0.55 * nl, 0.0, 1.0);
      c = mix(c, water * 1.15 + c * 0.25, 0.28 * gauze);
      c += (mix(albedo, vec3(dot(albedo, vec3(0.33))), -0.3) * 0.9 + 0.03) * (sun * (0.12 + 0.55 * behind) + water * 1.6) * gauze * 0.62;

      // Caustics play over shoulders, back and tail; softer on skin than on scales.
      float lit = smoothstep(0.0, 0.70, N.y) * ao * mix(1.0, 0.55, far);
      c += (albedo * 1.15 + 0.030) * sun * net * lit * uCaustic * (5.0 - 2.4 * flesh - 4.2 * hair);
      c *= 1.0 - 0.16 * lit * uCaustic * (1.0 - 0.6 * flesh);

      // Shine: wet skin barely, hair along its strands, scales like small mirrors.
      vec3 H = normalize(L + V);
      float nh = max(dot(N, H), 0.0), mirror = max(dot(reflect(-V, N), L), 0.0);
      c += flesh * sun * (pow(nh, 14.0) * 0.050 + pow(nh, 60.0) * 0.060) * ao;
      c += hair * sun * vec3(0.86, 0.92, 1.0) * (pow(nh, 12.0) * 0.016 + pow(nh, 44.0) * 0.050 * (0.6 + net)) * (0.4 + 0.6 * orm.r);
      c += hair * (water * 0.45 + ambient * 0.05) * pow(rimward, 4.0) * (0.30 + 0.70 * sky);
      float sheen = scales * (1.0 - 0.75 * veil);
      c += sheen * sun * mix(vec3(0.90, 1.0, 0.98), nacre, 0.55) * (pow(nh, 16.0) * 0.12 + pow(nh, 70.0) * 0.34 * (0.5 + net) + pow(mirror, 10.0) * 0.06) * (0.25 + 0.75 * grain) * uGloss * 2.0 * ao;
      c += scales * nacre * (ambient * 0.60 + water * 0.9) * (0.16 + 1.25 * pow(rimward, 1.5)) * (0.15 + 0.85 * grain) * mix(1.0, 0.45, veil) * mix(0.55, 1.0, tail) * ao;
      c += mix(ambient, sun, 0.5) * vec3(0.62, 0.92, 1.0) * smoothstep(0.58, 0.97, rimward) * smoothstep(0.10, 0.80, N.y) * (0.12 + 0.26 * net * uCaustic) * (1.0 - 0.6 * flesh);

      // The water takes red first. Eyes that have adapted to it give a familiar face some of that back.
      c = mix(c, c * vec3(1.30, 1.06, 0.96), flesh * (0.5 + 0.5 * far));
      c = uWorld3D > 0.5 ? submerge3D(c * lin(uGrade), vPos3D, uScatter, uSun, uAmbient, uMurk) : submerge(c, water, far * mix(0.96, 0.88, flesh), vWorld);

      if (uBio > 0.0) {
        c *= 1.0 - (0.30 + 0.28 * scales) * uBio;
        // Living light: pearl and cyan, breathing slowly from the waist into the veil and out along the hair.
        float run = 0.5 + 0.5 * sin(s * 15.0 - uSway.w * 2.0), slow = 0.75 + 0.25 * sin(uSway.y + s * 4.0);
        vec3 cyan = vec3(0.05, 0.62, 0.74), white = vec3(0.30, 0.84, 0.86), rose = vec3(0.66, 0.34, 0.62);
        vec3 hue = mix(mix(cyan, white, run * 0.55), rose, 0.30 * smoothstep(0.4, 1.0, nacre.r) * scales);
        float lace = scales * (1.0 - veil) * (0.05 + 0.50 * exp(-pow((grain - 0.42) / 0.20, 2.0)) * mix(0.35, 1.0, hip) + 0.95 * pow(rimward, 1.6));
        float gown = veil * (0.30 + 0.55 * smoothstep(0.10, 0.60, lum) + 0.50 * pow(rimward, 1.5));
        float halo = hair * (0.75 * pow(rimward, 3.0) + (0.03 + 0.14 * smoothstep(0.55, 0.95, sin(vLimb.y * 21.0 - uSway.w * 2.0) * 0.5 + 0.5)) * vLimb.y);
        c += (hue * (lace * (0.45 + 0.75 * run * run) + gown * 0.95) + cyan * halo) * slow * uBio * mix(1.0, 0.6, far);
        c += flesh * (albedo * vec3(0.30, 0.42, 0.44) * (0.35 + 0.65 * facing) * 0.55 + cyan * 0.20 * pow(rimward, 2.6)) * uBio;      // her own glow lights her face
      }
      c *= 1.0 - 0.42 * rock.y;
      float alpha = uFade * (1.0 - 0.26 * gauze * (1.0 - rimward)) * (1.0 - rock.x);
      OUT = vec4(disp(mix(water, c, 0.35 + 0.65 * uFade)) * alpha, alpha);
    }

    const vec3 LUMA = vec3(0.30, 0.55, 0.15);
    float grit(vec2 p) { return fract(sin(dot(floor(p), vec2(12.9898, 78.233))) * 43758.5453); }

    // The dress of each age. shine: how much more the scales mirror. BODY_FS only exists in WebGL2, so textureLod is safe.
    vec3 dressed(vec3 albedo, inout float shine) {
      float young, old, lum = dot(albedo, LUMA), side = smoothstep(0.80, 0.25, vPlace.y);
      // Scale relief without the pattern: the skin against its own blur.
      vec3 relief = clamp(albedo / max(lin(textureLod(uSkin, vTex, 1.8).rgb), vec3(0.018)), 0.55, 1.75);
      vec3 tone = lin(textureLod(uSkin, vTex, 4.2).rgb);
      float toneLum = max(dot(tone, LUMA), 0.012);
      float eye = smoothstep(0.050, 0.030, length((vRest.xy - vec2(0.352, 0.034)) * vec2(1.0, 1.1))) * smoothstep(0.045, 0.012, lum);
      float muzzle = vRest.x - 0.62 * max(0.0, vRest.y + 0.012) - 0.25 * max(0.0, -0.045 - vRest.y);      // white climbs from the lips, not over the eye
      if (uMorphKind < 1.5) {
        young = smoothstep(0.30, 0.10, uAge);
        float pale = smoothstep(0.030, 0.150, lum);
        albedo = mix(albedo, mix(albedo * 0.38, albedo * vec3(1.30, 1.10, 0.66) + vec3(0.026, 0.016, 0.000), pale), young);
        old = smoothstep(0.58, 0.86, uAge);
        // Silver of an old male: the bars are levelled out of the blurred skin, only a breath of them is left.
        vec3 flat_ = tone * mix(1.0, 0.120 / toneLum, 0.88);
        vec3 pewter = mix(vec3(0.172, 0.160, 0.132), vec3(0.058, 0.057, 0.050), smoothstep(-0.05, 0.15, vRest.y));
        vec3 silver = mix(flat_, pewter, 0.74) * relief;
        albedo = mix(albedo, silver, old * (1.0 - eye));
        shine += 0.55 * old;
        float snout = old * smoothstep(0.355, 0.430, muzzle) * (1.0 - eye);
        albedo = mix(albedo, vec3(0.016, 0.017, 0.020) * mix(vec3(1.0), relief, 0.45), snout);
        shine -= 0.45 * snout;
      } else if (uMorphKind < 2.5) {
        young = smoothstep(0.30, 0.10, uAge);
        albedo = mix(albedo, mix(albedo * 0.45, albedo * vec3(1.18, 1.10, 0.86), smoothstep(0.03, 0.15, lum)), young);
        old = smoothstep(0.58, 0.86, uAge);
        vec3 slate = mix(vec3(0.092, 0.098, 0.080), vec3(0.036, 0.042, 0.036), side) * mix(1.0, toneLum / 0.10, 0.12);
        albedo = mix(albedo, slate * relief, old * (1.0 - eye) * 0.94);
        float snout = old * smoothstep(0.350, 0.415, muzzle) * (1.0 - eye);
        albedo = mix(albedo, vec3(0.80, 0.79, 0.75) * mix(vec3(1.0), relief, 0.5), snout);
        shine -= 0.5 * snout;
      } else if (uMorphKind < 3.5) {
        old = smoothstep(0.65, 0.92, uAge);
        // The patina follows the fish: blue backs turn to indigo steel, brown ones to bronze, the flanks take olive gold.
        vec3 patina = mix(vec3(1.22, 0.98, 0.66), vec3(0.72, 0.86, 1.34), smoothstep(-0.004, 0.030, tone.b - tone.r));
        patina = mix(vec3(1.16, 1.08, 0.72), patina, side);
        albedo = mix(albedo, albedo * patina * mix(1.0, 0.80, side), old * 0.72 * (1.0 - eye));
        shine += 0.18 * old;
      } else {
        young = smoothstep(0.40, 0.18, uAge);
        // Fresh from the sea: every colour hides under guanine silver, only the back stays steel blue.
        vec3 chrome = mix(vec3(0.430, 0.465, 0.480), vec3(0.050, 0.092, 0.120), smoothstep(0.005, 0.080, vRest.y)) * mix(1.0, dot(relief, LUMA), 0.8);
        albedo = mix(albedo, chrome, young * 0.95 * (1.0 - eye) * (1.0 - vThin * 0.6));
        shine += 0.95 * young;
        old = smoothstep(0.65, 0.92, uAge);
        float trunk = smoothstep(0.30, 0.18, vRest.x) * (1.0 - 0.5 * vThin), blotch = 0.5 + 0.5 * sin(vRest.x * 38.0 + 3.0 * sin(vRest.y * 26.0));
        vec3 bride = mix(vec3(0.360, 0.028, 0.026), vec3(0.150, 0.016, 0.034), blotch * 0.65) * mix(0.75, 1.25, clamp(toneLum * 5.0, 0.0, 1.0));
        vec3 head = mix(albedo, vec3(0.060, 0.085, 0.050) * relief, 0.55);
        albedo = mix(albedo, mix(head, bride * relief, trunk), old * 0.80 * (1.0 - eye));
        shine -= 0.45 * old;
      }
      return albedo;
    }

    void main() {
      // A giant seen end-on reaches deep into the water: its far end is veiled more than its near end.
      float far = clamp((1.02 - uDepth) / 0.82 - vBody.z * uPos.z / 2600.0, 0.0, 1.0);
      // Likewise its near end may already be in front of a rock that still hides the rest.
      vec2 rock = uWorld3D > 0.5 ? vec2(0.0) : hidden(vWorld, uDepth + vBody.z * uPos.z / 2200.0);
      if (rock.x > 0.985) discard;
      if (uMermaid > 0.5) { princess(far, rock); return; }
      vec3 albedo = lin(texture2D(uSkin, vTex, far * 1.15 - 0.45).rgb);
      vec3 orm = texture2D(uOrm, vTex).rgb;
      float shine = 1.0, maw = 0.0;
      if (uMorphKind > 0.5) albedo = dressed(albedo, shine);
      // Inside the open mouth: the skin stretched between the jaws is no skin but the throat behind it.
      if (uJaw > 0.05) {
        float gap = 4.0 * vMaw * (1.0 - vMaw), wide = smoothstep(0.05, 0.28, uJaw);
        // Seen from the side the front of the gape is simply open; further back the cheek is stretched across it.
        if (gap > 0.34 && vRest.x > mix(0.470, 0.395, wide) && vRest.y < 0.010) discard;
        maw = smoothstep(0.335, 0.380, vRest.x) * smoothstep(0.30, 0.70, gap) * wide * step(vRest.y, 0.010);
        if (!gl_FrontFacing) maw = 1.0;                    // the lining of mouth and throat (p.x > 0.28 is all that shows)
        albedo = mix(albedo, vec3(0.24, 0.05, 0.06), maw);
        shine *= 1.0 - 0.7 * maw;
      }
      // Whatever lies on the bottom wears some of it: sand settles on the fringe of a flatfish.
      if (uGroundContact > 0.0 && uSwimMode > 7.5 && uSwimMode < 8.5) {
        float fringe = smoothstep(0.10, 0.30, abs(vRest.z)) * smoothstep(-0.02, 0.01, vRest.y + 0.02);
        float grains = 0.45 + 0.55 * grit(vRest.xz * 420.0);
        albedo = mix(albedo, vec3(0.46, 0.40, 0.29) * (0.7 + 0.5 * grit(vRest.zx * 610.0)), 0.22 * uGroundContact * fringe * grains * 1.6);
      }
      float ao = mix(0.35, 1.0, orm.r) * (1.0 - 0.66 * maw * smoothstep(0.50, 0.30, vRest.x)), rough = clamp(orm.g, 0.12, 0.95);

      vec3 G = normalize(vNormal), N = bumped(G, uBumpiness);
      vec3 V = normalize(vec3(0.0, uTilt, 1.0));
      float body = clamp(dot(G, V), 0.0, 1.0);        // 0 on the outline .. 1 facing us
      vec3 water = uWorld3D > 0.5 ? water3D(vPos3D, uScatter, uSun, uAmbient) : surroundings(vWorld);
      float sh = uWorld3D > 0.5 ? sampleShadow3D(vShadow3D) : 1.0;

      // Sun from above, sky-blue fill, and light returned by pale sand to the belly.
      vec3 L = normalize(vec3(-0.22, 0.90, 0.38));
      float wrap = clamp(dot(N, L) * 0.60 + 0.40, 0.0, 1.0);
      float sky = N.y * 0.5 + 0.5;
      // A bare albedo, unlike a photo taken under water, still has to be lit by water: both lights are cooled.
      vec3 tint = mix(vec3(1.0), water / max(max(water.r, water.g), max(water.b, 0.001)), 0.20) * 1.10;
      vec3 sun = lin(uSun) * tint, ambient = lin(uAmbient) * tint;
      vec3 light = ambient * mix(0.40, 0.78, sky) * ao + sun * wrap * 0.80 * mix(0.26, 1.0, sh) * mix(0.6, 1.0, ao);
      light += ambient * vec3(0.95, 1.0, 0.92) * uGround * (1.0 - sky) * 0.45 * ao;
      light *= mix(0.66, 1.0, smoothstep(-0.75, 0.25, G.y));    // ventral shade
      light += (ambient * 0.09 + water * 0.55) * (1.0 - 0.5 * sky) * uGlow;      // water glows from every side: no belly goes black
      // Where the belly meets the ground no light gets in between.
      float sole = uGroundContact * smoothstep(0.22, 0.0, (vRest.y - uBelly.x) / max(0.02, uBelly.y - uBelly.x));
      light *= 1.0 - 0.62 * sole;
      ao *= 1.0 - 0.5 * sole;
      vec3 skin = mix(vec3(dot(albedo, vec3(0.3, 0.55, 0.15))), albedo, uSat);
      vec3 c = skin * light;

      // Fin membranes and thin edges are lit from behind as well: sun through the web, water light all round.
      float edgeOn = 1.0 - smoothstep(0.02, 0.40, body);
      float thin = clamp(vThin + 0.35 * edgeOn, 0.0, 1.0) * uGlow;
      float behind = clamp(0.55 - 0.60 * dot(N, L), 0.0, 1.0);
      float clear = 1.0 - smoothstep(0.03, 0.26, max(skin.r, max(skin.g, skin.b)));          // pigment hides the water, a dark membrane does not
      c = mix(c, water * 1.10, 0.20 * clear * thin * (1.0 - 0.6 * edgeOn));
      vec3 stained = max(mix(vec3(dot(skin, vec3(0.3, 0.55, 0.15))), skin, 1.25), 0.0);      // light gains colour on its way through
      c += (stained * 0.95 + 0.022) * (sun * (0.10 + 0.60 * behind) + water * 1.4 + ambient * 0.10) * thin * 0.55 * mix(0.6, 1.0, ao);

      // The caustic web falls from above and drapes over the back, in world space so it continues across monitors.
      vec2 fall = vec2(vWorld.x * 1.15, vWorld.y * 0.60 + vBody.z * uPos.z * 1.15) + N.xy * 16.0;
      float web = caustics(fall, uWebShift) * sh;
      float lit = smoothstep(0.0, 0.70, N.y) * ao * mix(1.0, 0.55, far);
      c += (albedo * 1.15 + 0.030) * sun * web * lit * uCaustic * 5.0;
      c *= 1.0 - 0.20 * lit * uCaustic;

      // Wet skin: a broad sheen and a glint, both as tight as the skin is smooth, and the water mirrored at grazing angles.
      float nh = max(dot(N, normalize(L + V)), 0.0), smooth_ = 1.0 - rough;
      float sheen = pow(nh, mix(6.0, 16.0, smooth_)) * 0.24 + pow(nh, mix(22.0, 90.0, smooth_)) * mix(0.18, 0.60, smooth_) * (0.6 + web);
      float gloss = uGloss * max(0.0, shine);
      c += sun * vec3(0.86, 0.97, 1.0) * sheen * gloss * ao * sh;
      // Silver scales are small mirrors: a flank that banks toward the light throws the bright surface back.
      float mirror = max(dot(reflect(-V, N), L), 0.0);
      float silver = smoothstep(0.35, 0.90, gloss) * smoothstep(0.02, 0.30, dot(albedo, vec3(0.33)));
      c += sun * mix(vec3(0.90, 0.98, 1.0), skin * 2.0, 0.35) * (pow(mirror, 12.0) * 0.20 + pow(mirror, 48.0) * 0.34 * (0.5 + web)) * silver * max(1.0, gloss) * ao * sh;
      float rimward = 1.0 - max(clamp(dot(N, V), 0.0, 1.0), body);
      float graze = pow(rimward, 5.0);
      c += (water * 1.3 + ambient * 0.06 * sky) * graze * mix(0.10, 0.45, smooth_) * ao;

      // Downwelling light grazing the dorsal contour.
      float edge = 1.0 - smoothstep(0.03, 0.42, body);
      float rim = edge * smoothstep(0.10, 0.80, N.y);
      c += mix(ambient, sun, 0.5) * vec3(0.62, 0.92, 1.0) * rim * (0.16 + 0.30 * web * uCaustic);

      c = uWorld3D > 0.5 ? submerge3D(c * lin(uGrade), vPos3D, uScatter, uSun, uAmbient, uMurk) : submerge(c, water, far, vWorld);

      if (uBio > 0.0) {
        float run = 0.5 + 0.5 * sin((1.0 - vPlace.x) * 17.0 + uSway.w * 2.0 + vPlace.y * 5.0);
        float skinLight = smoothstep(0.02, 0.45, dot(albedo, vec3(0.33)));
        float line = edge * (0.10 + 0.55 * skinLight) * (0.45 + 0.55 * sky) + 0.10 * skinLight;
        vec3 glow = mix(vec3(0.02, 0.46, 0.56), vec3(0.62, 0.30, 0.05), smoothstep(0.62, 0.95, sin((1.0 - vPlace.x) * 9.0 - uSway.w) * 0.5 + 0.5));
        c += glow * line * (0.25 + 0.75 * run * run) * uBio * mix(0.62, 0.35, far);
        // A thin film of light on the outline and in the fins; its colour drifts with the angle, as on a comb jelly.
        float film = edgeOn * edgeOn * (0.35 + 0.65 * sky) + 0.20 * vThin * uGlow;
        vec3 hue = 0.5 + 0.5 * cos(5.0 * body + 2.4 * N.y + 7.0 * vPlace.x - uSway.w + vec3(2.6, 0.6, 5.9));
        c += hue * vec3(0.11, 0.50, 0.70) * film * uBio * mix(0.30, 0.14, far);
      }

      // Self-luminous photophores (hotaruika = 1, anglerfish = 2), igniting regardless of ambient darkness.
      if (uGlowKind > 0.5 && uGlowKind < 1.5) {
        float blueDom = smoothstep(albedo.r * 1.05, albedo.r * 1.35 + 0.02, albedo.b) * smoothstep(0.03, 0.08, albedo.b);
        float dotMask = (albedo.b > albedo.r * 1.15 && albedo.b > 0.04) ? max(blueDom, 0.60) : blueDom * 0.35;
        float pulse = 0.68 + 0.32 * sin(uPhase * 1.8 + vPlace.x * 14.0 + vBody.y * 12.0);
        float boost = (0.95 + 0.55 * uBio) * mix(1.0, 0.58, far);
        c += vec3(0.08, 0.72, 1.0) * dotMask * (0.85 + 1.45 * albedo.b) * pulse * boost;
        c += vec3(0.04, 0.42, 0.85) * pow(rimward, 2.2) * (0.18 + 0.25 * uBio) * pulse * mix(1.0, 0.55, far);
      } else if (uGlowKind > 1.5) {
        float lureZone = smoothstep(0.32, 0.14, vPlace.x);
        float bulbTex = (vPlace.x < 0.28 && max(albedo.g, albedo.b) > 0.06 && albedo.b > albedo.r * 0.8) ? 1.0 : 0.0;
        float bulbSoft = smoothstep(0.04, 0.14, max(albedo.g, albedo.b)) * smoothstep(albedo.r * 0.7, albedo.r * 1.0 + 0.02, albedo.b);
        float esca = lureZone * max(bulbTex, bulbSoft);
        float flicker = 0.78 + 0.22 * sin(uPhase * 2.2 + uSway.w * 2.0);
        vec3 escaHue = mix(vec3(0.18, 0.92, 0.98), vec3(1.0, 0.82, 0.38), smoothstep(0.12, 0.45, albedo.r + albedo.g * 0.5));
        float boost = (1.10 + 0.55 * uBio) * mix(1.0, 0.62, far);
        c += escaHue * esca * (1.20 + 1.60 * max(albedo.g, albedo.b)) * flicker * boost;
        float jawBounce = smoothstep(0.42, 0.10, vPlace.x) * (1.0 - esca) * smoothstep(-0.2, 0.6, N.x + N.y * 0.6);
        c += vec3(0.06, 0.48, 0.64) * (albedo * 0.8 + 0.05) * jawBounce * 0.42 * flicker * boost;
      }

      // Medusa bioluminescence & gelatinous translucency (crystal jelly & rainbow comb jelly).
      if (uSwimMode > 9.5 && uSwimMode < 10.5) {
        float medStrength = 0.68 + 0.52 * uBio;
        float fres = pow(rimward, 1.4);
        if (uPec.w > 0.5) {
          vec3 rainbow = 0.5 + 0.5 * cos(22.0 * vPlace.y - uPhase * 3.0 + vec3(0.0, 2.094, 4.189) + abs(vBody.x) * 8.0);
          float rib = 0.45 + 0.55 * pow(0.5 + 0.5 * sin(abs(vBody.x) * 32.0 + abs(vBody.z) * 32.0), 3.0);
          float dome = smoothstep(-0.35, 0.35, vBody.y);
          c += rainbow * (0.28 * rib * dome + 0.48 * fres) * medStrength * mix(1.0, 0.55, far);
          c += vec3(0.08, 0.46, 0.98) * fres * (0.55 + 0.45 * medStrength) * mix(1.0, 0.55, far);
        } else {
          float canopy = smoothstep(-0.18, 0.38, vBody.y);
          float radial = 0.5 + 0.5 * sin(atan(vBody.z, vBody.x + 1e-5) * 12.0 + uPhase * 0.6);
          vec3 jellyHue = mix(vec3(0.04, 0.72, 0.90), vec3(0.32, 0.98, 0.85), 0.35 + 0.45 * radial * canopy + 0.20 * sin(uPhase));
          c += jellyHue * (0.24 * canopy * (0.5 + 0.5 * radial) + 0.62 * fres) * medStrength * mix(1.0, 0.55, far);
        }
        c *= 1.0 - 0.42 * rock.y;
        float alpha = clamp(0.70 + 0.30 * rimward, 0.68, 1.0) * (1.0 - rock.x);
        OUT = vec4(disp(c) * alpha, alpha);
        return;
      }

      c *= 1.0 - 0.42 * rock.y;
      OUT = vec4(disp(c), 1.0) * (1.0 - rock.x);
    }
  `;

  const PARTICLE_VS = W3D_PROJECT + W3D_PLACE + `
    attribute vec2 aCorner;
    attribute vec4 aBox;       // world x, y, half width, half height
    attribute vec4 aInfo;      // kind, opacity, seed, depth
    uniform vec4 uView;
    uniform float uWorld3D;
    varying vec2 vCorner;
    varying vec2 vWorld;
    varying vec4 vInfo;
    void main() {
      vCorner = aCorner;
      vInfo = aInfo;
      vWorld = aBox.xy + aCorner * aBox.zw;
      if (uWorld3D > 0.5) {
        vec2 ws; float dZ;
        gl_Position = project3D(place3D(vWorld, aInfo.w), uView, ws, dZ);
        return;
      }
      vec2 n = (vWorld - uView.xy) / uView.zw;
      gl_Position = vec4(n.x * 2.0 - 1.0, 1.0 - n.y * 2.0, 0.0, 1.0);
    }
  `;

  const PARTICLE_FS = COMMON + `
    varying vec2 vCorner;
    varying vec2 vWorld;
    varying vec4 vInfo;
    uniform sampler2D uTank;
    uniform vec4 uCover;
  ` + TERRAIN + `
    uniform vec3 uGrade, uSun, uAmbient, uScatter;
    uniform float uBio, uWorld3D;
    vec3 tank(vec2 world, float bias) {
      if (uWorld3D > 0.5) return mix(lin(uScatter), lin(uAmbient), 0.35);
      vec2 s = clamp((world - uView.xy) / uView.zw, 0.002, 0.998);
      return lin(texture2D(uTank, s * uCover.xy + uCover.zw, bias).rgb);
    }
    // The tackle box: everything of kind 15 and up. w is always the depth, z an angle (whole turns carry a second value).
    vec2 spun(vec2 p, float a) { float ca = cos(a), sa = sin(a); return vec2(ca * p.x + sa * p.y, ca * p.y - sa * p.x); }
    float bar(vec2 p, vec2 a, vec2 b, float w) {       // a rod from a to b
      vec2 d = b - a;
      return smoothstep(w, w * 0.45, length(p - a - d * clamp(dot(p - a, d) / dot(d, d), 0.0, 1.0)));
    }
    float hookShape(vec2 p, float w) {                 // eye at the origin, shank along +x, bend and point below
      float arc = abs(length(p - vec2(0.62, 0.26)) - 0.26);
      float bend = smoothstep(w, w * 0.45, arc) * step(0.60, p.x);
      return max(max(bar(p, vec2(0.05, 0.0), vec2(0.62, 0.0), w), bend), max(bar(p, vec2(0.62, 0.52), vec2(0.40, 0.50), w), bar(p, vec2(0.40, 0.50), vec2(0.50, 0.40), w)));
    }
    vec4 gear(float kind, vec2 p, float r, float alpha) {
      vec3 sun = lin(uSun), amb = lin(uAmbient);
      float ang = mod(vInfo.z, 6.2831853), extra = floor(vInfo.z / 6.2831853) / 64.0;
      vec2 q = spun(p, ang);
      if (kind < 15.5) {                       // water rushing into a mouth: a tapering streak along x
        float body = exp(-pow((q.y - 0.10 * (1.0 - q.x * q.x)) * (9.0 + 7.0 * (q.x + 1.0)), 2.0)) * smoothstep(-1.0, -0.2, q.x) * smoothstep(0.98, 0.55, q.x);
        float a = body * alpha;
        return vec4(disp(amb * 0.80 + sun * 0.45) * a, a * 0.55);
      }
      if (kind < 16.5) {                       // cone float: yellow top above the water, vermilion body, dark foot
        float h = p.y * 0.5 + 0.5;             // 0 top .. 1 foot
        float width = mix(0.60, 0.12, smoothstep(0.42, 1.0, h)) * smoothstep(-0.02, 0.18, h) + 0.02;
        float body = smoothstep(width + 0.05, width - 0.05, abs(q.x)) * step(0.02, h) * step(h, 0.985);
        vec3 paint = h < 0.30 ? vec3(0.95, 0.74, 0.04) : h < 0.74 ? vec3(0.90, 0.13, 0.03) : vec3(0.05, 0.05, 0.06);
        paint = mix(paint, vec3(0.86), smoothstep(0.018, 0.008, abs(h - 0.74)));
        float round = sqrt(max(0.0, 1.0 - pow(q.x / max(width, 0.05), 2.0)));
        vec3 c = paint * (amb * 0.55 + sun * (0.30 + 0.75 * round)) + sun * pow(max(0.0, 1.0 - length((q - vec2(-0.18, -0.38)) * vec2(2.6, 1.7))), 3.0) * 0.75;
        float a = body * alpha;
        return vec4(disp(c) * a, a);
      }
      if (kind < 17.5) {                       // metal jig, tied at x = -0.92: a slanted, faceted slab of foil with twin assist hooks at its head
        float s = (q.x + 0.42) / 1.30, w = 0.175 * sqrt(max(0.0, 1.0 - pow((s - 0.55) / 0.60, 2.0))) + 0.004;
        float body = smoothstep(w, w - 0.035, abs(q.y)) * step(-0.05, s) * step(s, 1.05);
        float facet = floor((q.y / max(w, 0.03) + 1.0) * 1.5), turn = extra * 6.2831853;
        float flash = pow(max(0.0, sin(turn * 3.0 + facet * 1.9 + s * 2.2)), 6.0);
        vec3 foil = mix(vec3(0.10, 0.24, 0.52), vec3(0.66, 0.72, 0.76), smoothstep(-0.7, 0.4, q.y / max(w, 0.03)));
        foil = mix(foil, 0.5 + 0.5 * cos(6.2831853 * (vec3(0.0, 0.33, 0.67) + s * 1.7 + turn * 0.5 + facet * 0.21)) * vec3(0.8, 0.95, 1.1), 0.20);
        foil *= 0.82 + 0.18 * step(0.5, fract(s * 15.0 + q.y * 6.0));
        float eye = length(q - vec2(-0.27, -0.02));
        foil = mix(foil, vec3(0.92, 0.90, 0.70), smoothstep(0.060, 0.045, eye));
        foil = mix(foil, vec3(0.01), smoothstep(0.034, 0.022, eye));
        vec3 c = foil * (amb * 0.60 + sun * 0.62) + (sun * 1.1 + amb * 0.3) * flash;
        float ring = smoothstep(0.022, 0.010, abs(length(q - vec2(-0.60, 0.0)) - 0.055)), knot = bar(q, vec2(-0.92, 0.0), vec2(-0.64, 0.0), 0.022);
        float swing = 0.45 * sin(turn * 2.0);
        float hooks = max(hookShape(spun(q - vec2(-0.60, 0.02), 0.85 + swing) * 1.9, 0.075), hookShape(spun(q - vec2(-0.60, -0.02), -0.55 + swing) * vec2(1.9, -1.9), 0.075));
        float metal = max(max(ring, knot), hooks);
        c = mix(c, vec3(0.42, 0.46, 0.50) * (amb * 0.6 + sun * 0.9), metal * (1.0 - body));
        float a = max(body, metal) * alpha;
        return vec4(disp(c) * a, a);
      }
      if (kind < 18.5) {                       // long-spined sea urchin, a ball of needles
        float th = atan(p.y, p.x), n = 34.0, cell = floor(th / 6.2831853 * n), off = fract(th / 6.2831853 * n) - 0.5;
        float len = 0.62 + 0.36 * fract(sin(cell * 12.99) * 43758.5), wag = 0.16 * sin(vInfo.z + cell * 2.4) * r;
        float wide = 0.034 * (1.0 - 0.72 * r / len) / (max(r, 0.12) * 6.2831853 / n);
        float spine = smoothstep(wide * 1.5, wide * 0.6, abs(off + wag * 0.5)) * smoothstep(len + 0.03, len - 0.03, r);
        float test = smoothstep(0.35, 0.30, r);
        float shell = sqrt(max(0.0, 1.0 - pow(r / 0.35, 2.0)));
        vec3 c = mix(vec3(0.016, 0.010, 0.026), vec3(0.020, 0.012, 0.028), test) * (amb * 0.8 + sun * (0.5 + 0.8 * max(0.0, -p.y)));
        c += test * sun * pow(max(0.0, dot(normalize(vec3(p, shell * 0.4 + 0.01)), normalize(vec3(-0.3, -0.7, 0.6)))), 18.0) * 0.12;
        c += spine * (1.0 - test) * sun * vec3(0.050, 0.036, 0.060) * smoothstep(0.35, 0.9, r);
        float a = max(test, spine * 0.92) * alpha;
        return vec4(disp(c) * a, a);
      }
      if (kind < 19.5) {                       // forged hook
        float a = hookShape(q * 1.06 + vec2(0.10, 0.18), 0.085) * alpha;
        return vec4(disp(vec3(0.46, 0.50, 0.54) * (amb * 0.6 + sun * 0.95)) * a, a);
      }
      if (kind < 20.5) {                       // where a body touches the ground
        float a = (exp(-r * r * 3.4) - 0.033) * alpha;
        return vec4(vec3(0.006, 0.030, 0.045) * max(0.0, a), max(0.0, a));
      }
      if (kind < 21.5) {                       // cloud of fine sediment
        float lump = 0.70 + 0.30 * sin(q.x * 4.0 + vInfo.z * 3.0) * sin(q.y * 5.0 - vInfo.z * 2.0);
        float a = max(0.0, exp(-r * r * 2.6) - 0.075) * lump * alpha;
        return vec4(disp(vec3(0.40, 0.35, 0.26) * (amb * 0.62 + sun * 0.34)) * a, a * 0.92);
      }
      if (kind < 22.5) {                       // milky water full of air, under a breaking wave
        float curd = 0.62 + 0.38 * sin(q.x * 5.0 + 2.0 * sin(q.y * 4.0 + vInfo.z)) * sin(q.y * 6.0 - vInfo.z * 1.3);
        float a = max(0.0, exp(-r * r * 2.4) - 0.09) * curd * alpha;
        return vec4(disp(amb * vec3(0.70, 0.86, 0.92) + sun * 0.18) * a, a * 0.80);
      }
      if (kind < 23.5) {                       // pear-shaped bottom sinker
        float h = p.y * 0.5 + 0.5, w = 0.70 * smoothstep(0.0, 0.70, h) * sqrt(max(0.0, 1.0 - pow(max(0.0, (h - 0.62) / 0.38), 2.0))) + 0.05;
        float body = smoothstep(w + 0.05, w - 0.06, abs(p.x)) * step(0.02, h) * step(h, 0.99);
        float round = sqrt(max(0.0, 1.0 - pow(p.x / max(w, 0.06), 2.0)));
        vec3 c = vec3(0.10, 0.115, 0.13) * (amb * 0.6 + sun * (0.25 + 1.1 * round * (1.0 - 0.6 * h))) + sun * pow(max(0.0, 1.0 - length((p - vec2(-0.20, -0.05)) * vec2(3.0, 1.8))), 3.0) * 0.30;
        float a = body * alpha;
        return vec4(disp(c) * a, a);
      }
      // barrel swivel: two rings and a brass barrel
      float rings = max(smoothstep(0.13, 0.06, abs(length(q - vec2(-0.62, 0.0)) - 0.25)), smoothstep(0.13, 0.06, abs(length(q - vec2(0.62, 0.0)) - 0.25)));
      float barrel = smoothstep(0.26, 0.18, abs(q.y)) * smoothstep(0.42, 0.34, abs(q.x));
      vec3 c = mix(vec3(0.44, 0.47, 0.50), vec3(0.62, 0.46, 0.16), barrel) * (amb * 0.55 + sun * (0.55 + 0.5 * smoothstep(0.2, -0.2, q.y)));
      float a = max(rings, barrel) * alpha;
      return vec4(disp(c) * a, a);
    }
    void main() {
      float r2 = dot(vCorner, vCorner);
      if (r2 > 1.0) discard;
      float r = sqrt(r2), rock = 0.0;
      // Shadows and bubbles know their depth. A shadow lies on the ground, which is as deep as its owner.
      if (uWorld3D < 0.5 && ((vInfo.x > 2.5 && vInfo.x < 3.5) || (vInfo.x > 0.5 && vInfo.x < 1.5) || (vInfo.x > 6.5 && vInfo.x < 7.5)))
        rock = hidden(vWorld, vInfo.w + (vInfo.x > 2.5 && vInfo.x < 3.5 ? 0.07 : 0.0)).x;
      if (rock > 0.985) discard;
      vec3 grade = lin(uGrade);
      if (vInfo.x < 0.5) {                     // marine snow
        float soft = exp(-r2 * 3.2) - 0.04;
        vec3 c = mix(lin(uAmbient) * vec3(0.55, 0.78, 0.85), vec3(0.05, 0.95, 0.90), uBio * step(0.72, fract(vInfo.z * 7.3)));
        float a = max(0.0, soft) * vInfo.y;
        OUT = vec4(disp(c) * a, a * 0.55);
      } else if (vInfo.x < 1.5) {              // air bubble: a lens that shows the tank upside down
        float z = sqrt(1.0 - r2);
        vec3 N = vec3(vCorner.x, -vCorner.y, z);
        vec3 inside = tank(vWorld - vCorner * (70.0 + 130.0 * r2), 3.0) * grade;
        float fresnel = pow(1.0 - z, 2.4);
        vec3 c = inside * (0.85 + 0.5 * N.y) + lin(uAmbient) * fresnel * (0.55 + 0.55 * N.y);
        c += lin(uSun) * pow(max(dot(N, normalize(vec3(-0.35, 0.72, 0.60))), 0.0), 60.0) * 1.6;
        c += lin(uAmbient) * pow(max(dot(N, normalize(vec3(0.40, -0.70, 0.55))), 0.0), 24.0) * 0.22;
        float a = (0.20 + 0.75 * fresnel + 0.2 * r2) * smoothstep(1.0, 0.90, r) * vInfo.y;
        OUT = vec4(disp(c) * a, a);
      } else if (vInfo.x < 2.5) {              // food pellet
        float z = sqrt(1.0 - r2);
        float lump = 0.80 + 0.20 * sin(vCorner.x * 7.0 + vInfo.z) * sin(vCorner.y * 6.0 + vInfo.z * 1.7);
        float d = clamp(-vCorner.y * 0.65 + z * 0.45 + 0.18, 0.05, 1.0);
        vec3 c = vec3(0.50, 0.24, 0.085) * lump * (d * lin(uSun) + 0.30 * lin(uAmbient));
        float a = smoothstep(1.0, 0.80, r) * vInfo.y;
        OUT = vec4(disp(c) * a, a);
      } else if (vInfo.x > 14.75) {
        OUT = gear(vInfo.x, vCorner, r, vInfo.y);
      } else if (vInfo.x > 13.5) {             // scale torn loose: a silver (14) or red (14.4) flake that flashes as it spins
        float ca = cos(vInfo.z), sa = sin(vInfo.z), face = abs(sin(vInfo.z * 2.3));
        vec2 q = vec2(ca * vCorner.x - sa * vCorner.y, (sa * vCorner.x + ca * vCorner.y) / (0.18 + 0.42 * face));
        float flake = smoothstep(0.70, 0.52, length(q));
        float star = 0.7 * pow(face, 16.0) * exp(-abs(vCorner.x) * 9.0 - abs(vCorner.y) * 4.0);
        vec3 c = mix(vec3(0.70, 0.76, 0.74), vec3(0.62, 0.10, 0.05), step(14.2, vInfo.x)) * (0.30 + 0.85 * pow(face, 4.0)) * lin(uSun);
        float a = min(1.0, flake * 0.88 + star) * vInfo.y;
        OUT = vec4(disp(c + star * 0.6 * lin(uSun)) * a, a);
      } else if (vInfo.x > 12.5) {             // strip of squid: pale, translucent, softly folding
        float ca = cos(vInfo.z), sa = sin(vInfo.z);
        vec2 q = vec2(ca * vCorner.x - sa * vCorner.y, sa * vCorner.x + ca * vCorner.y) * 1.08;
        q.y += 0.20 * sin(q.x * 3.2 + vInfo.z * 1.7);
        float strip = smoothstep(1.0, 0.66, length(vec2(pow(abs(q.x), 1.6), q.y / (0.27 + 0.05 * q.x))));
        float skin = smoothstep(0.05, 0.28, -q.y);
        vec3 c = mix(vec3(0.86, 0.82, 0.76), vec3(0.72, 0.42, 0.42), skin * 0.55) * (0.46 * lin(uSun) + 0.52 * lin(uAmbient));
        float a = strip * vInfo.y * (0.62 + 0.28 * skin);
        OUT = vec4(disp(c) * a, a);
      } else if (vInfo.x > 11.5) {             // feeder fish: a sliver of silver with a dark eye; w: swims right (1) or left (0)
        vec2 q = vec2(vCorner.x * (vInfo.w * 2.0 - 1.0), vCorner.y);
        q.y += 0.10 * sin(q.x * 3.0 - vInfo.z) * smoothstep(0.5, -1.0, q.x);
        float girth = 0.44 * sqrt(max(0.0, 1.0 - pow((q.x - 0.18) / 0.78, 2.0)));
        float body = smoothstep(0.05, -0.05, abs(q.y) - girth);
        float fork = smoothstep(-0.42, -0.60, q.x) * step(-0.98, q.x) * smoothstep(0.10, 0.0, abs(abs(q.y) - (-q.x - 0.50) * 0.85) - 0.10);
        float eye = smoothstep(0.10, 0.06, length(q - vec2(0.70, -0.08)));
        vec3 c = mix(vec3(0.62, 0.70, 0.68), vec3(0.20, 0.30, 0.24), smoothstep(-0.02, -0.34, q.y));
        c += vec3(0.55) * smoothstep(0.10, 0.0, abs(q.y + 0.02)) * step(-0.5, q.x);
        c = mix(c, vec3(0.02), eye) * (0.62 * lin(uSun) + 0.55 * lin(uAmbient));
        float a = max(body, fork * 0.55) * vInfo.y;
        OUT = vec4(disp(c) * a, a);
      } else if (vInfo.x > 10.5) {             // scrap of leaf or bark, rolling along
        float ca = cos(vInfo.z), sa = sin(vInfo.z);
        vec2 q = vec2(ca * vCorner.x - sa * vCorner.y, sa * vCorner.x + ca * vCorner.y);
        q.y = (q.y - 0.25 * q.x * q.x + 0.08) / (0.16 + 0.22 * abs(sin(vInfo.z * 0.7)));
        float leaf = smoothstep(1.0, 0.65, length(vec2(q.x * 1.08, q.y / (1.05 - 0.75 * q.x * q.x))));
        vec3 c = mix(vec3(0.30, 0.19, 0.06), vec3(0.24, 0.30, 0.07), vInfo.w) * (0.75 - 0.35 * q.y) * (0.55 * lin(uSun) + 0.55 * lin(uAmbient));
        float a = leaf * vInfo.y;
        OUT = vec4(disp(c) * a, a);
      } else if (vInfo.x > 9.5) {              // thread of current: aerated water drawn out along the flow
        float bow = vInfo.w * (vCorner.x * vCorner.x - 0.35) + 0.16 * sin(vCorner.x * 5.0 + vInfo.z);
        float core = exp(-pow((vCorner.y - bow) * 3.4, 2.0)) * pow(1.0 - vCorner.x * vCorner.x, 2.0) * (1.0 - vCorner.y * vCorner.y);
        float beads = 0.62 + 0.38 * sin(vCorner.x * 23.0 + vInfo.z * 3.0) * sin(vCorner.x * 9.0 - vInfo.z);
        float a = core * beads * vInfo.y * smoothstep(0.004, 0.10, dot(tank(vWorld, 5.0), vec3(0.25, 0.60, 0.15)));   // only lit water shows it
        OUT = vec4(disp(lin(uAmbient) * 0.62 + lin(uSun) * 0.30) * a, a * 0.55);
      } else if (vInfo.x > 8.5) {              // ring spreading over the surface, seen at a grazing angle
        // Bright crest with a dark trough inside it, so it shows against sky and deep water alike.
        float crest = exp(-pow((r - 0.84) / 0.075, 2.0)), trough = exp(-pow((r - 0.66) / 0.10, 2.0));
        float lit = 0.75 - 0.25 * vCorner.y;
        float a = min(1.0, crest * lit) * vInfo.y, d = trough * 0.45 * vInfo.y;
        OUT = vec4(disp(lin(uAmbient) * 0.8 + lin(uSun) * 0.5) * a, clamp(a * 0.75 + d, 0.0, 1.0));
      } else if (vInfo.x > 7.5) {              // insect: a mayfly on the film, or a nymph tumbling below it
        float fly = step(0.5, vInfo.w);
        float turn = fly > 0.5 ? 0.25 * sin(vInfo.z) : vInfo.z;
        float ca = cos(turn), sa = sin(turn);
        vec2 q = vec2(ca * vCorner.x - sa * vCorner.y, sa * vCorner.x + ca * vCorner.y) * 1.12;
        float curl = q.y - (0.30 * q.x * q.x - 0.10) * mix(1.0, -0.7, fly) - 0.28 * fly;
        float taper = mix(0.15, 0.24, 1.0 - fly) * (1.0 - 0.55 * smoothstep(0.1, -0.7, q.x));
        float body = smoothstep(1.0, 0.70, length(vec2((q.x - 0.10) / 0.62, curl / taper)));
        float tails = smoothstep(0.05, 0.015, abs(abs(curl) - 0.30 * max(0.0, -q.x - 0.45))) * step(q.x, -0.42) * step(-1.0, q.x) * 0.6;
        float legs = smoothstep(0.06, 0.02, abs(abs(q.x - 0.28) - 0.14 - 0.12 * abs(curl))) * step(abs(curl), 0.42) * 0.45;
        vec2 wq = q - vec2(-0.04, -0.34);      // upright wings, like a small sail
        float wing = fly * smoothstep(1.0, 0.80, length(vec2((wq.x + 0.35 * wq.y) / 0.34, wq.y / 0.56)));
        vec3 dark = mix(vec3(0.20, 0.13, 0.055), vec3(0.34, 0.26, 0.10), fly) * (0.80 + 0.20 * sin(q.x * 21.0));
        vec3 light = 0.60 * lin(uSun) + 0.60 * lin(uAmbient);
        float solid = max(body, max(tails, legs));
        vec3 c = mix(vec3(0.62, 0.60, 0.44), dark, solid) * light;
        float a = max(solid * 0.95, wing * 0.50) * smoothstep(1.0, 0.9, r) * vInfo.y;
        OUT = vec4(disp(c) * a, a);
      } else if (vInfo.x > 6.5) {              // foam: tiny bubbles, white because they scatter everything
        float core = smoothstep(1.0, 0.35, r);
        float glint = exp(-dot(vCorner + vec2(0.30, 0.38), vCorner + vec2(0.30, 0.38)) * 9.0);
        vec3 c = lin(uAmbient) * vec3(0.66, 0.84, 0.92) * (0.70 - 0.30 * vCorner.y) + lin(uSun) * glint * 0.7;
        float a = core * vInfo.y;
        OUT = vec4(disp(c) * a, a * 0.92);
      } else if (vInfo.x > 5.5) {              // krill: a curled, translucent red-pink flake
        float ca = cos(vInfo.z), sa = sin(vInfo.z);
        vec2 q = vec2(ca * vCorner.x - sa * vCorner.y, sa * vCorner.x + ca * vCorner.y) * 1.15;
        q.y += 0.55 * q.x * q.x - 0.18;
        float width = 0.36 * (1.0 - 0.45 * smoothstep(-0.2, 1.0, q.x));
        float shape = smoothstep(1.0, 0.72, length(vec2(q.x, q.y / width)));
        float seg = 0.84 + 0.16 * sin(q.x * 17.0);
        float eye = smoothstep(0.17, 0.09, length(q - vec2(-0.70, 0.02)));
        vec3 c = mix(vec3(0.86, 0.20, 0.17), vec3(0.95, 0.48, 0.42), smoothstep(0.1, -0.2, q.y)) * seg;
        c = mix(c, vec3(0.03), eye) * (0.55 * lin(uSun) + 0.60 * lin(uAmbient));
        float a = shape * vInfo.y * 0.92;
        OUT = vec4(disp(c) * a, a);
      } else if (vInfo.x > 4.5) {              // glint of the hook: a small four-point star
        float star = exp(-abs(vCorner.x) * 11.0) * exp(-abs(vCorner.y) * 3.5) + exp(-abs(vCorner.y) * 11.0) * exp(-abs(vCorner.x) * 3.5);
        float a = max(0.0, star + 0.6 * exp(-r2 * 26.0) - 0.03) * (1.0 - r2) * vInfo.y;
        OUT = vec4(disp(lin(uSun) * 0.8 + lin(uAmbient) * 0.4) * min(a, 1.0), min(a, 1.0) * 0.5);
      } else if (vInfo.x > 3.5) {              // lead sinker
        float z = sqrt(1.0 - r2);
        vec3 N = vec3(vCorner.x, -vCorner.y, z);
        vec3 L = normalize(vec3(-0.30, 0.80, 0.52));
        vec3 c = vec3(0.045, 0.055, 0.065) * (0.35 * lin(uAmbient) + max(dot(N, L), 0.0) * lin(uSun) * 2.2);
        c += lin(uSun) * pow(max(dot(N, normalize(L + vec3(0.0, 0.0, 1.0))), 0.0), 26.0) * 0.32;
        float a = smoothstep(1.0, 0.84, r) * vInfo.y;
        OUT = vec4(disp(c) * a, a);
      } else {                                 // contact shadow, only where pale sand can receive it
        float sand = smoothstep(0.05, 0.24, dot(tank(vWorld, 3.0), vec3(0.25, 0.60, 0.15)));
        float a = (exp(-r2 * 3.0) - 0.05) * vInfo.y * sand;
        OUT = vec4(vec3(0.004, 0.055, 0.090) * a, max(0.0, a));
      }
      OUT *= 1.0 - rock;
    }
  `;

  // Fishing line: a ribbon about one monofilament wide with soft edges. A fly line starts as a thick
  // golden-olive cord and tapers through the leader into a tippet that is barely there.
  const LINE_VS = W3D_PROJECT + W3D_PLACE + `
    attribute vec4 aPoint;     // world x, y, side (-1 / +1), distance along the line
    uniform vec4 uView;
    uniform float uWorld3D, uLineZ;
    varying vec2 vSide;
    varying vec2 vWorld;
    void main() {
      vSide = aPoint.zw;
      vWorld = aPoint.xy;
      if (uWorld3D > 0.5) {
        vec2 ws; float dZ;
        gl_Position = project3D(place3D(aPoint.xy, uLineZ), uView, ws, dZ);
        return;
      }
      vec2 n = (aPoint.xy - uView.xy) / uView.zw;
      gl_Position = vec4(n.x * 2.0 - 1.0, 1.0 - n.y * 2.0, 0.0, 1.0);
    }
  `;

  const LINE_FS = COMMON + `
    varying vec2 vSide;
    varying vec2 vWorld;
    uniform vec3 uSun, uAmbient;
    uniform float uAlpha, uTaut, uShine;
    uniform vec2 uFly;         // 1 / length, share of the length that is fly line (0 = plain nylon)
    uniform vec4 uTint;        // colour of a leader that is no nylon (wire, pink fluorocarbon) and how much of it shows
    void main() {
      float core = smoothstep(1.0, 0.15, abs(vSide.x));
      // Nylon catches the sun in short stretches; under load they run along the line.
      float g = 0.5 + 0.5 * sin(vSide.y * 0.021 + uShine) * sin(vSide.y * 0.0083 - uShine * 0.6);
      float shine = 0.30 + 0.70 * g * g + 0.35 * uTaut;
      vec3 c = lin(uAmbient) * vec3(0.70, 0.90, 0.96) + lin(uSun) * 0.35 * shine;
      float a = core * uAlpha * (0.34 + 0.34 * shine);
      if (uTint.a > 0.0) {
        c = mix(c, uTint.rgb * (lin(uAmbient) * 0.7 + lin(uSun) * (0.3 + 0.7 * shine)), uTint.a);
        a = mix(a, core * uAlpha * 0.94, uTint.a);
      }
      if (uFly.y > 0.0) {
        float s = vSide.y * uFly.x;
        float cord = smoothstep(uFly.y + 0.05, uFly.y - 0.05, s);
        float round = sqrt(max(0.0, 1.0 - vSide.x * vSide.x));
        vec3 olive = vec3(0.40, 0.33, 0.055) * (lin(uAmbient) * 0.55 + lin(uSun) * (0.35 + 0.75 * round * (0.7 + 0.3 * vSide.x)));
        c = mix(c, olive, cord);
        float tippet = mix(0.62, 0.34, smoothstep(uFly.y, 1.0, s)) + 0.30 * uTaut * shine;
        a = uAlpha * mix(core * tippet, smoothstep(1.0, 0.55, abs(vSide.x)) * 0.94, cord);
      }
      OUT = vec4(disp(c) * a, a * 0.9);
    }
  `;

  const AIR_FS = COMMON + RIPPLE + `
    varying vec2 vWorld;
    uniform vec3 uRay;
    uniform vec4 uRayPhase;
    uniform vec3 uScatter;
    uniform float uDither, uVeil;
    float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
    void main() {
      // Shafts are smooth interference along the slanted sun direction, so they have no edges at all.
      float a = vWorld.x - vWorld.y * 0.36;
      float broad = 0.5 + 0.5 * sin(a * 0.0052 + uRayPhase.x + 0.8 * sin(a * 0.0019 - uRayPhase.y));
      float fine = 0.5 + 0.5 * sin(a * 0.0171 - uRayPhase.z + 1.3 * sin(a * 0.0063 + uRayPhase.x));
      float hair = 0.5 + 0.5 * sin(a * 0.0530 + uRayPhase.w + 1.7 * sin(a * 0.0147 - uRayPhase.z));
      float shaft = broad * broad * (0.30 + 0.70 * fine * fine) * (0.72 + 0.28 * hair);
      float fall = exp(-vWorld.y / 880.0) * smoothstep(1750.0, 700.0, vWorld.y);
      vec3 c = uRay * shaft * fall * 1.9;
      vec2 slope = rippleSlope(vWorld);
      c += vec3(0.75, 0.95, 1.0) * max(0.0, -slope.y * 0.8 - slope.x * 0.4) * 0.16;

      vec2 q = (vWorld - uView.xy) / uView.zw - vec2(0.5, 0.48);
      float vignette = smoothstep(0.42, 0.95, length(q * vec2(1.02, 1.08))) * 0.42;
      c += (hash(gl_FragCoord.xy + uDither) - 0.5) / 160.0;   // breaks up gradient banding
      // Between habitats the view sinks into open water and clears again.
      vec3 deep = mix(uScatter * 1.35, uScatter * 0.55, clamp(q.y + 0.5, 0.0, 1.0));
      OUT = vec4(mix(max(c, 0.0), deep, uVeil), mix(vignette, 1.0, uVeil));
    }
  `;

  // ------------------------------------------------------------------ helpers
  const lerp = (a, b, t) => a + (b - a) * t;
  const fract = x => x - Math.floor(x);
  const mod = (x, m) => ((x % m) + m) % m;
  const hash = n => fract(Math.sin(n * 127.1 + 311.7) * 43758.5453);
  const phase = (time, speed) => (time * speed) % TAU;

  // Chamfer distance to the silhouette edge, on a grid padded by one empty cell.
  // `outside` is the distance assumed beyond the image border.
  function distanceField(solid, w, h, outside = 0) {
    const W = w + 2, d = new Float32Array(W * (h + 2)).fill(outside);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) d[(y + 1) * W + x + 1] = solid[y * w + x] ? 1e6 : 0;
    const D = Math.SQRT2;
    for (let i = W + 1; i < d.length - W - 1; i++) {
      if (d[i]) d[i] = Math.min(d[i], d[i - 1] + 1, d[i - W] + 1, d[i - W - 1] + D, d[i - W + 1] + D);
    }
    for (let i = d.length - W - 2; i > W; i--) {
      if (d[i]) d[i] = Math.min(d[i], d[i + 1] + 1, d[i + W] + 1, d[i + W + 1] + D, d[i + W - 1] + D);
    }
    const out = new Float32Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) out[y * w + x] = d[(y + 1) * W + x + 1];
    return out;
  }

  function boxBlur(src, w, h, r, passes) {
    let a = src, b = new Float32Array(src.length);
    for (let p = 0; p < passes * 2; p++) {
      const horizontal = p % 2 === 0;
      const n = horizontal ? w : h, lines = horizontal ? h : w, step = horizontal ? 1 : w, jump = horizontal ? w : 1;
      for (let l = 0; l < lines; l++) {
        const base = l * jump;
        let sum = 0;
        for (let i = -r; i <= r; i++) sum += i >= 0 && i < n ? a[base + i * step] : 0;
        for (let i = 0; i < n; i++) {
          b[base + i * step] = sum / (2 * r + 1);
          if (i + r + 1 < n) sum += a[base + (i + r + 1) * step];
          if (i - r >= 0) sum -= a[base + (i - r) * step];
        }
      }
      [a, b] = [b, a === src ? new Float32Array(src.length) : a];
    }
    return a;
  }

  // Tileable field of ripples. R, G: slope.  B: clotted froth.  A: height.
  const SAMPLERS = new Set(["uTank", "uSkin", "uRelief", "uMask", "uWave", "uOrm", "uBump", "uTerrainDepth", "uShadowMap"]);
  const WAVE_SIZE = 256;
  function waveField() {
    const n = WAVE_SIZE, size = n * n;
    const height = new Float32Array(size), sx = new Float32Array(size), sy = new Float32Array(size), froth = new Float32Array(size);
    // Adds one plane wave. Whole numbers of waves along both sides make the sum repeat exactly at the border.
    const wave = (k, seed, use) => {
      const dir = hash(seed + 60.5) * TAU, kx = Math.round(k * Math.cos(dir)), ky = Math.round(k * Math.sin(dir));
      const off = hash(seed + 120.5) * TAU, col = new Float32Array(n * 2);
      for (let x = 0; x < n; x++) { col[x * 2] = Math.sin(kx * x / n * TAU + off); col[x * 2 + 1] = Math.cos(kx * x / n * TAU + off); }
      for (let y = 0, p = 0; y < n; y++) {
        const s = Math.sin(ky * y / n * TAU), c = Math.cos(ky * y / n * TAU);
        for (let x = 0; x < n; x++, p++) use(p, col[x * 2] * c + col[x * 2 + 1] * s, col[x * 2 + 1] * c - col[x * 2] * s, kx, ky);
      }
    };
    for (let i = 0; i < 44; i++) {
      const k = 1.5 + 11 * hash(i + 0.5) ** 1.6, amp = Math.max(1, k) ** -1.35;
      wave(k, i, (p, sin, cos, kx, ky) => { height[p] += sin * amp; sx[p] += cos * amp * kx; sy[p] += cos * amp * ky; });
    }
    // Froth: bright creases where random swells of ever smaller size cross zero, like the walls between bubbles.
    for (let octave = 0; octave < 4; octave++) {
      const f = new Float32Array(size), count = 16, base = 3.5 * 2 ** octave;
      for (let i = 0; i < count; i++) wave(base * (1 + hash(i + octave * 40 + 300.5)), i + octave * 40 + 400, (p, sin) => { f[p] += sin; });
      const amp = 0.66 ** octave / Math.sqrt(count / 2);
      for (let p = 0; p < size; p++) froth[p] -= Math.abs(f[p]) * amp;
    }
    const out = new Uint8Array(size * 4);
    [sx, sy, froth, height].forEach((field, ch) => {
      const sorted = Float32Array.from(field).sort(), lo = sorted[Math.floor(size * 0.01)], hi = sorted[Math.floor(size * 0.99)];
      for (let p = 0; p < size; p++) out[p * 4 + ch] = Math.max(0, Math.min(255, Math.round((field[p] - lo) / (hi - lo) * 255)));
    });
    return out;
  }

  // Paints the outlines of SCENERY at low resolution and lets the photo refine them.
  function sceneryMask(img, scenery) {
    const w = img.width > img.height ? 480 : 300, h = Math.round(w * img.height / img.width), size = w * h;
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(img, 0, 0, w, h);
    const photo = ctx.getImageData(0, 0, w, h).data;
    const paint = shapes => {
      ctx.globalCompositeOperation = "source-over";
      ctx.fillStyle = "#000";
      ctx.fillRect(0, 0, w, h);
      ctx.globalCompositeOperation = "lighten";
      for (const [weight, ...xy] of shapes || []) {
        ctx.beginPath();
        for (let i = 0; i < xy.length; i += 2) ctx.lineTo(xy[i] * w, xy[i + 1] * h);
        const g = Math.round(weight * 255);
        ctx.fillStyle = `rgb(${g},${g},${g})`;
        ctx.fill();
      }
      const px = ctx.getImageData(0, 0, w, h).data, field = new Float32Array(size);
      for (let p = 0; p < size; p++) field[p] = px[p * 4] / 255;
      return field;
    };
    const step = (a, b, x) => { const k = Math.max(0, Math.min(1, (x - a) / (b - a))); return k * k * (3 - 2 * k); };
    const bed = boxBlur(paint(scenery.bed), w, h, 2, 2), still = boxBlur(paint(scenery.bed), w, h, 5, 2);
    let surface = paint(scenery.surface), falls = paint(scenery.falls), weed = paint(scenery.weed);
    for (let p = 0; p < size; p++) {
      const r = photo[p * 4] / 255, g = photo[p * 4 + 1] / 255, b = photo[p * 4 + 2] / 255;
      const leaf = Math.max(step(0.07, 0.19, (g - Math.max(r * 0.98, b)) / (g + 0.12)), scenery.kelp ? step(0.10, 0.34, (r - b) / (r + 0.10)) : 0);
      surface[p] *= 1 - step(0.02, 0.45, still[p]);
      falls[p] *= step(0.27, 0.52, (r + g + b) / 3);
      weed[p] *= leaf;
      if (scenery.trim) weed[p] *= step(0, 0.03, Math.min(p % w, w - 1 - p % w) / w);      // nothing to pull in from beyond the frame
    }
    const far = scenery.far || 0.42;           // the surface thins out toward its horizon
    for (let p = 0; p < size; p++) surface[p] *= 1 - 0.85 * step(far * 0.60, far, Math.floor(p / w) / h);
    surface = boxBlur(surface, w, h, 6, 2);
    falls = boxBlur(falls, w, h, 5, 2);
    weed = boxBlur(weed, w, h, 3, 2);
    const fixed = boxBlur(paint(scenery.fixed), w, h, 1, 2);
    for (let p = 0; p < size; p++) weed[p] *= 1 - step(0.02, 0.50, fixed[p]);
    if (scenery.crinoids) {
      const lilies = boxBlur(paint(scenery.crinoids), w, h, 2, 2);
      for (let p = 0; p < size; p++) weed[p] = Math.max(weed[p], lilies[p]);
    }
    const out = new Uint8Array(size * 4);
    for (let p = 0; p < size; p++) {
      out[p * 4] = surface[p] * 255;
      out[p * 4 + 1] = falls[p] * 255;
      out[p * 4 + 2] = Math.min(1, weed[p] * 1.25) * 255;
      out[p * 4 + 3] = bed[p] * 255;
    }
    return { data: out, width: w, height: h };
  }

  // A cut-out shown larger than life betrays its stair-stepped mask and the dark seam along it. The mask is
  // drawn in and rounded off by about two pixels, and the seam takes its colour from the skin just inside.
  // trim: coverage at which the new edge begins; lower values spare teeth and claws.
  function smoothEdge(img, scale, trim = 0.52) {
    const w = Math.round(img.width * scale), h = Math.round(img.height * scale), size = w * h, r = Math.max(1, Math.round(1.5 * scale));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(img, 0, 0, w, h);
    const pixels = ctx.getImageData(0, 0, w, h), px = pixels.data;
    const solid = new Uint8Array(size), alpha = new Float32Array(size);
    for (let i = 0; i < size; i++) { alpha[i] = px[i * 4 + 3] / 255; solid[i] = alpha[i] > 0.5 ? 1 : 0; }
    const depth = distanceField(solid, w, h), seam = 3.2 * scale;
    const inner = Float32Array.from(depth, d => (d > seam ? 1 : 0)), share = boxBlur(inner, w, h, r * 2, 2);
    for (let ch = 0; ch < 3; ch++) {
      const skin = boxBlur(inner.map((k, i) => k * px[i * 4 + ch]), w, h, r * 2, 2);
      for (let i = 0; i < size; i++) {
        if (inner[i] || share[i] < 0.004 || !alpha[i]) continue;
        const k = Math.min(1, (seam - depth[i]) / (seam * 0.5));
        px[i * 4 + ch] += (skin[i] / share[i] - px[i * 4 + ch]) * k;
      }
    }
    const soft = boxBlur(alpha, w, h, r, 2);
    for (let i = 0; i < size; i++) {
      const k = Math.min(1, Math.max(0, (soft[i] - trim) / 0.42));
      px[i * 4 + 3] = Math.min(alpha[i], k * k * (3 - 2 * k)) * 255;
    }
    ctx.putImageData(pixels, 0, 0);
    return canvas;
  }

  function loadImage(url) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error(`cannot load ${url}`));
      img.src = url;
    });
  }

  // ------------------------------------------------------------------ glTF binaries
  // Reads the first primitive of a GLB 2.0 file: positions, normals, uvs, indices and up to three images.
  async function parseGLB(data) {
    const head = new DataView(data);
    if (data.byteLength < 20 || head.getUint32(0, true) !== 0x46546c67 || head.getUint32(4, true) !== 2) throw new Error("not a GLB 2.0 file");
    let json = null, bin = 0;
    for (let at = 12, end = Math.min(data.byteLength, head.getUint32(8, true)); at + 8 <= end;) {
      const size = head.getUint32(at, true), type = head.getUint32(at + 4, true);
      if (type === 0x4e4f534a) json = JSON.parse(new TextDecoder().decode(new Uint8Array(data, at + 8, size)));
      else if (type === 0x004e4942 && !bin) bin = at + 8;
      at += 8 + size;
    }
    if (!json || !bin) throw new Error("GLB without a JSON or BIN chunk");
    if (json.extensionsRequired?.length) throw new Error(`GLB needs ${json.extensionsRequired}`);

    const TYPES = { 5121: Uint8Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array };
    const WIDTH = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };
    const read = (index, float) => {
      const a = json.accessors[index], view = json.bufferViews[a.bufferView], Type = TYPES[a.componentType], n = WIDTH[a.type];
      if (!Type || !n || (float && Type !== Float32Array)) throw new Error(`GLB accessor ${index} has an unsupported type`);
      const from = bin + (view.byteOffset || 0) + (a.byteOffset || 0), row = n * Type.BYTES_PER_ELEMENT, stride = view.byteStride || row;
      if (stride === row) return new Type(data.slice(from, from + a.count * row));
      const out = new Uint8Array(a.count * row);
      for (let i = 0; i < a.count; i++) out.set(new Uint8Array(data, from + i * stride, row), i * row);
      return new Type(out.buffer);
    };
    const image = async ref => {
      const source = json.images?.[json.textures?.[ref?.index]?.source];
      if (!source) return null;
      const view = json.bufferViews[source.bufferView];
      const blob = new Blob([new Uint8Array(data, bin + (view.byteOffset || 0), view.byteLength)], { type: source.mimeType });
      return createImageBitmap(blob, { colorSpaceConversion: "none", premultiplyAlpha: "none" });
    };

    const primitive = json.meshes[0].primitives[0], at = primitive.attributes, material = json.materials?.[primitive.material] || {};
    const pbr = material.pbrMetallicRoughness || {};
    const position = read(at.POSITION, true), indices = read(primitive.indices);
    const [base, orm, normal] = await Promise.all([pbr.baseColorTexture, pbr.metallicRoughnessTexture || material.occlusionTexture, material.normalTexture].map(image));
    return {
      position, normal: read(at.NORMAL, true), uv: read(at.TEXCOORD_0, true),
      indices: indices instanceof Uint8Array ? new Uint16Array(indices) : indices, images: { base, orm, normal },
    };
  }

  // Finds the flippers of a body and interleaves position, normal, uv and how far out on either pair a vertex
  // lies. Distance is measured over the skin, so a flipper never drags along the flank or shell it passes.
  function rigBody({ position: P, normal: N, uv: T, indices, images }, make) {
    const count = P.length / 3, vertices = new Float32Array(count * BODY_FLOATS), thin = membranes(P, N), roots = new Float32Array(6);
    const weld = new Int32Array(count), first = new Map();      // vertices split by uv seams count as one
    for (let i = 0; i < count; i++) {
      const key = `${P[i * 3]},${P[i * 3 + 1]},${P[i * 3 + 2]}`;
      if (!first.has(key)) first.set(key, i);
      weld[i] = first.get(key);
      vertices.set([P[i * 3], P[i * 3 + 1], P[i * 3 + 2], N[i * 3], N[i * 3 + 1], N[i * 3 + 2], T[i * 2], T[i * 2 + 1], 0, 0, thin[i]], i * BODY_FLOATS);
    }
    [make.fore, make.hind].forEach((limb, pair) => {
      if (!limb) return;
      const [x0, x1, reach] = limb, far = new Float64Array(count).fill(Infinity);
      let right = -1, left = -1;
      for (let i = 0; i < count; i++) {
        const x = P[i * 3], z = P[i * 3 + 2];
        if (x < x0 || x > x1) continue;
        if (right < 0 || z > P[right * 3 + 2]) right = i;
        if (left < 0 || z < P[left * 3 + 2]) left = i;
      }
      if (right < 0) return;
      far[weld[right]] = far[weld[left]] = 0;
      for (let moved = true; moved;) {
        moved = false;
        for (let k = 0; k < indices.length; k++) {
          const a = weld[indices[k]], b = weld[indices[k % 3 === 2 ? k - 2 : k + 1]];
          if (Math.min(far[a], far[b]) > reach) continue;
          const d = Math.hypot(P[a * 3] - P[b * 3], P[a * 3 + 1] - P[b * 3 + 1], P[a * 3 + 2] - P[b * 3 + 2]);
          if (far[a] + d < far[b]) { far[b] = far[a] + d; moved = true; }
          else if (far[b] + d < far[a]) { far[a] = far[b] + d; moved = true; }
        }
      }
      // The joint sits in the middle of the ring of skin where the flipper meets the body.
      let ring = 0;
      const root = [0, 0, 0];
      for (let i = 0; i < count; i++) {
        const w = Math.max(0, 1 - far[weld[i]] / reach);
        vertices[i * BODY_FLOATS + 8 + pair] = w;
        if (w > 0 && w < 0.15 && P[i * 3 + 2] > 0) {
          for (let c = 0; c < 3; c++) root[c] += P[i * 3 + c];
          ring++;
        }
      }
      if (ring) roots.set(root.map(v => v / ring), pair * 3);
    });
    if (make.hair && images.base) {
      const loose = looseHair({ position: P, uv: T, indices, images }, weld, make.hair);
      for (let i = 0; i < count; i++) vertices[i * BODY_FLOATS + 9] = loose[i];
    }
    // The sole: the lowest skin of the trunk and legs, leaving out the few vertices of a trailing fin tip.
    const heights = Float32Array.from({ length: count }, (_, i) => P[i * 3 + 1]).sort();
    const belly = [heights[Math.floor(count * 0.015)], heights[Math.floor(count * 0.985)]];
    return { vertices, roots, belly };
  }

  // Hair is told from skin by its darkness. How freely a lock may drift is the way over its surface to the nearest
  // skin: nothing at the hairline, face, neck and shoulders, most at the ends. So hair never pulls skin along.
  function looseHair({ position: P, uv: T, indices, images }, weld, [end, line, low, reach]) {
    const SIDE = 512, count = weld.length, canvas = document.createElement("canvas");
    canvas.width = canvas.height = SIDE;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(images.base, 0, 0, SIDE, SIDE);
    const px = ctx.getImageData(0, 0, SIDE, SIDE).data, light = new Float32Array(count), n = new Uint8Array(count);
    const at = v => Math.min(SIDE - 1, Math.max(0, Math.floor(v * SIDE)));
    for (let i = 0; i < count; i++) {
      const k = (at(T[i * 2 + 1]) * SIDE + at(T[i * 2])) * 4;
      light[weld[i]] += (px[k] * 0.30 + px[k + 1] * 0.55 + px[k + 2] * 0.15) / 255;
      n[weld[i]]++;
    }
    const far = new Float64Array(count).fill(Infinity);
    for (let i = 0; i < count; i++) if (weld[i] === i && light[i] / n[i] > 0.27) far[i] = 0;
    for (let moved = true; moved;) {
      moved = false;
      for (let k = 0; k < indices.length; k++) {
        const a = weld[indices[k]], b = weld[indices[k % 3 === 2 ? k - 2 : k + 1]];
        if (far[a] === far[b] || Math.min(far[a], far[b]) > reach) continue;
        const d = Math.hypot(P[a * 3] - P[b * 3], P[a * 3 + 1] - P[b * 3 + 1], P[a * 3 + 2] - P[b * 3 + 2]);
        if (far[a] + d < far[b]) { far[b] = far[a] + d; moved = true; }
        else if (far[b] + d < far[a]) { far[a] = far[b] + d; moved = true; }
      }
    }
    const step = (a, b, x) => { const k = Math.min(1, Math.max(0, (x - a) / (b - a))); return k * k * (3 - 2 * k); };
    return Float32Array.from(weld, (w, i) => step(0.012, reach, far[w]) * step(line, end, P[i * 3]) * step(low, low + 0.03, P[i * 3 + 1]));
  }

  // How far through the body it is from each vertex to the skin on the other side, as 0 solid .. 1 membrane.
  function membranes(P, N) {
    const count = P.length / 3, thin = new Float32Array(count), REACH = 0.045, SIDE = 0.022, grid = new Map();
    const cell = (x, y, z) => (Math.floor(x / REACH) + 64) * 16384 + (Math.floor(y / REACH) + 64) * 128 + Math.floor(z / REACH) + 64;
    for (let i = 0; i < count; i++) {
      const key = cell(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]), list = grid.get(key);
      if (list) list.push(i); else grid.set(key, [i]);
    }
    for (let i = 0; i < count; i++) {
      const x = P[i * 3], y = P[i * 3 + 1], z = P[i * 3 + 2], nx = N[i * 3], ny = N[i * 3 + 1], nz = N[i * 3 + 2];
      let depth = REACH;
      for (let a = -1; a < 2; a++) for (let b = -1; b < 2; b++) for (let c = -1; c < 2; c++) {
        for (const j of grid.get(cell(x + a * REACH, y + b * REACH, z + c * REACH)) || []) {
          if (nx * N[j * 3] + ny * N[j * 3 + 1] + nz * N[j * 3 + 2] > -0.35) continue;      // not the opposite side
          const dx = x - P[j * 3], dy = y - P[j * 3 + 1], dz = z - P[j * 3 + 2], through = dx * nx + dy * ny + dz * nz;
          if (through < 0 || through > depth || dx * dx + dy * dy + dz * dz - through * through > SIDE * SIDE) continue;
          depth = through;
        }
      }
      const k = Math.min(1, Math.max(0, (0.034 - depth) / 0.024));
      thin[i] = k * k * (3 - 2 * k);
    }
    return thin;
  }

  // ------------------------------------------------------------------ renderer
  class ReefRenderer {
    constructor(canvas) {
      this.canvas = canvas;
      this.quality = 1;
      this.view = { x: 0, y: 0, w: 1600, h: 1034 };
      this.look = structuredClone(LIGHTING.day);
      this.lookTarget = LIGHTING.day;
      this.sprites = new Map();
      this.models = new Map();
      this.tankImage = null;
      this.habitat = "genryu";
      this.flow = 0;           // river current, world units / s
      this.lighting = "day";
      this.veil = 1;
      this.vents = [];
      this.surf = [];
      this.plume = [];         // bubbles stirred up by the fishing
      this.plumeClock = null;
      this.silt = [];          // sediment raised by animals that hop on the bottom
      this.treads = new Map(); // id -> where a bottom dweller stood last
      this.tank = null;        // state of the raised tank: { clarity, aeration, surge }
      this.haze = 0;           // drawn turbidity, 0 .. 1
      this.air = { on: true, since: -Infinity, level: 1 };
      this.frame = 0;
      this.attitude = new Map();     // id -> the pitch last drawn
      this.window = null;      // the part of the monitor that is shown, in world units; null = all of it
      this.gyro = { x: 0, y: 0, toX: 0, toY: 0 };     // tilt of a hand-held screen, radians
      this.pointer = { x: 0, y: 0, toX: 0, toY: 0 };  // desktop parallax pointer (-1..+1)
      this.camOverride = null; // optional fixed camera offset [x,y,z] for deterministic QA
      this.is3D = false;

      const opts = { alpha: false, antialias: true, depth: true, stencil: false, powerPreference: "high-performance" };
      this.gl = canvas.getContext("webgl2", opts);
      this.gl2 = ReefRenderer.webgl2 = !!this.gl;
      if (!this.gl) this.gl = canvas.getContext("webgl", opts);
      if (!this.gl) throw new Error("WebGL is not available");

      this.lost = false;
      canvas.addEventListener("webglcontextlost", e => { e.preventDefault(); this.lost = true; });
      canvas.addEventListener("webglcontextrestored", () => {
        this._setup();
        if (this.world3d) this.world3d = new window.KelpWorld3D(this.gl, this);
        if (HABITATS[this.habitat]?.world3d) { this.world3d?.setTheme?.(this.habitat); this.world3d?.ensureAssets(); }
        if (this.tankImage) this._uploadTank();
        for (const s of this.sprites.values()) if (s.source) this._uploadSprite(s);
        this.models.clear();     // fetched again on the next frame
        this.lost = false;
      });
      this._setup();
      this.world3d = (this.gl2 && window.KelpWorld3D) ? new window.KelpWorld3D(this.gl, this) : null;
    }

    _setup() {
      const gl = this.gl;
      this.aniso = gl.getExtension("EXT_texture_filter_anisotropic");
      this.programs = {
        backdrop: this._program(SCREEN_VS, BACKDROP_FS),
        fish: this._program(FISH_VS, FISH_FS),
        body: this.gl2 ? this._program(BODY_VS, BODY_FS) : null,
        bodyShadow: this.gl2 ? this._program(BODY_VS, BODY_SHADOW_FS) : null,
        particle: this._program(PARTICLE_VS, PARTICLE_FS),
        line: this._program(LINE_VS, LINE_FS),
        air: this._program(SCREEN_VS, AIR_FS),
      };
      this.quad = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, this.quad);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
      this.particleBuffer = gl.createBuffer();
      this.lineBuffer = gl.createBuffer();

      // Same triangles in two orders, so whichever end is nearer to the viewer is painted last.
      const order = headLast => {
        const idx = [];
        for (let k = 0; k < GRID_U; k++) {
          const i = headLast ? k : GRID_U - 1 - k;
          for (let j = 0; j < GRID_V; j++) {
            const a = j * (GRID_U + 1) + i, b = a + 1, c = a + GRID_U + 1, d = c + 1;
            idx.push(a, b, c, b, d, c);
          }
        }
        const buf = gl.createBuffer();
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, buf);
        gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(idx), gl.STATIC_DRAW);
        return buf;
      };
      this.meshHeadLast = order(true);
      this.meshTailLast = order(false);
      this.indexCount = GRID_U * GRID_V * 6;
      this.tankTexture = this.maskTexture = this.terrainTexture = null;
      this.waveTexture = this._dataTexture(waveField(), WAVE_SIZE, WAVE_SIZE, gl.REPEAT);
      gl.disable(gl.DEPTH_TEST);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    }

    _program(vs, fs) {
      const gl = this.gl;
      const headV = this.gl2
        ? "#version 300 es\nprecision highp float;\n#define attribute in\n#define varying out\n"
        : "precision highp float;\n";
      const headF = this.gl2
        ? "#version 300 es\nprecision highp float;\n#define varying in\n#define texture2D texture\nout vec4 fragColor;\n#define OUT fragColor\n"
        : "precision highp float;\n#define OUT gl_FragColor\n";
      const compile = (type, src) => {
        const sh = gl.createShader(type);
        gl.shaderSource(sh, src);
        gl.compileShader(sh);
        if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS) && !gl.isContextLost()) {
          throw new Error(`shader: ${gl.getShaderInfoLog(sh)}`);
        }
        return sh;
      };
      const p = gl.createProgram();
      gl.attachShader(p, compile(gl.VERTEX_SHADER, headV + vs));
      gl.attachShader(p, compile(gl.FRAGMENT_SHADER, headF + fs));
      gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS) && !gl.isContextLost()) {
        throw new Error(`link: ${gl.getProgramInfoLog(p)}`);
      }
      const u = {}, a = {};
      for (let i = 0, n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); i < n; i++) {
        const name = gl.getActiveUniform(p, i).name.replace("[0]", "");
        u[name] = gl.getUniformLocation(p, name);
      }
      for (let i = 0, n = gl.getProgramParameter(p, gl.ACTIVE_ATTRIBUTES); i < n; i++) {
        const name = gl.getActiveAttrib(p, i).name;
        a[name] = gl.getAttribLocation(p, name);
      }
      return { p, u, a };
    }

    _texture(source, premultiply) {
      const gl = this.gl;
      if (!this.gl2) {
        // WebGL1 can only mipmap power-of-two textures.
        const pot = n => 2 ** Math.min(11, Math.round(Math.log2(n)));
        const c = document.createElement("canvas");
        c.width = pot(source.width);
        c.height = pot(source.height);
        c.getContext("2d").drawImage(source, 0, 0, c.width, c.height);
        source = c;
      }
      const t = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, premultiply);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      if (this.aniso) gl.texParameterf(gl.TEXTURE_2D, this.aniso.TEXTURE_MAX_ANISOTROPY_EXT, 8);
      return t;
    }

    _dataTexture(data, w, h, wrap) {
      const gl = this.gl, t = gl.createTexture(), tiled = wrap === gl.REPEAT;
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
      if (tiled) gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, tiled ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap);
      return t;
    }

    static isWorld3D(habitat) { return !!HABITATS[habitat]?.world3d; }
    static depthMap(habitat, screen) {
      const h = HABITATS[habitat] || HABITATS.genryu;
      return h.depthMap ? `assets/depth/${h.tank}_${screen}.png` : null;
    }
    static still(habitat, screen) {
      const h = HABITATS[habitat] || HABITATS.genryu;
      if (h.world3d && window.KelpWorld3D && ReefRenderer.webgl2) return null;      // no photograph of a world made of polygons
      return `assets/${h.tank}_${screen}.${h.still || "webp"}`;
    }

    // ---------------------------------------------------------------- assets
    // Shows the backdrop of one monitor in one habitat; the old one stays up until the new one is ready.
    async setTank(screen, habitat) {
      const key = HABITATS[habitat] ? habitat : "genryu";
      if (this.screen === screen && this.tankKey === key) return;
      this.screen = screen;
      this.tankKey = key;
      this.pendingTank = true;
      try {
        if (HABITATS[key].world3d && this.world3d) {
          // From one world to the next: let the view sink into open water before the ground changes under it.
          if (this.is3D && this.habitat !== key && this.veil < 0.9) await new Promise(done => setTimeout(done, 260));
          if (this.tankKey !== key || this.screen !== screen) return;
          const themed = this.world3d.setTheme?.(key);
          await this.world3d.ensureAssets();
          await themed;
          if (this.tankKey !== key || this.screen !== screen) return;
          this.habitat = key;
          this.world3d.setTheme?.(this.habitat);      // another switch may have come and gone while the assets loaded
          this._clearTraces();
          if (!this.tankTexture) {
            this.tankTexture = this._dataTexture(new Uint8Array([12, 42, 44, 255]), 1, 1, this.gl.CLAMP_TO_EDGE);
            this.maskTexture = this._dataTexture(new Uint8Array([0, 0, 0, 0]), 1, 1, this.gl.CLAMP_TO_EDGE);
            this.terrainTexture = this._dataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1, this.gl.CLAMP_TO_EDGE);
          }
          if (!this.tankImage) this.tankImage = { width: 1600, height: 1034 };
          this._aim(false);
          this._place();
          this.pendingTank = false;
          return;
        }
        // Photo and depth map change places together; without a map everything simply swims in front of the photo.
        const map = ReefRenderer.depthMap(key, screen);
        const [img, terrain] = await Promise.all([
          loadImage(ReefRenderer.still(key, screen)),
          map ? loadImage(map).catch(err => { console.warn(err.message); return null; }) : null,
        ]);
        if (this.tankKey !== key || this.screen !== screen) return;      // switched again meanwhile
        this.tankImage = img;
        this.terrainImage = terrain;
        this.habitat = key;
        this._clearTraces();
        this._aim(!this.tankTexture);
        this._place();
        if (!this.lost) this._uploadTank();
        this.pendingTank = false;
      } catch (err) {
        if (this.tankKey === key) { this.tankKey = null; this.pendingTank = false; }
        throw err;
      }
    }
    // Whatever hung in the water of the last place stays there.
    _clearTraces() {
      this.plume.length = 0;
      this.silt.length = 0;
      this.shocks = [];
      this.treads.clear();
    }
    _uploadTank() {
      if (this.tankTexture) this.gl.deleteTexture(this.tankTexture);
      this.tankTexture = this._texture(this.tankImage, false);
      if (this.maskTexture) this.gl.deleteTexture(this.maskTexture);
      const mask = sceneryMask(this.tankImage, SCENERY[`${this.habitat}_${this.screen}`]);
      this.maskTexture = this._dataTexture(mask.data, mask.width, mask.height, this.gl.CLAMP_TO_EDGE);
      if (this.terrainTexture) this.gl.deleteTexture(this.terrainTexture);
      this.terrainTexture = this.terrainImage ? this._texture(this.terrainImage, false)
        : this._dataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1, this.gl.CLAMP_TO_EDGE);
    }

    // Loads assets/fish/<key>.png once; a missing sprite is retried so it can be dropped in live.
    async ensureSprite(key) {
      this._ensureModel(key);
      const known = this.sprites.get(key);
      if (known && !known.source && this.models.get(key)?.ready) return;      // the body is here, nobody misses the photo
      if (known && (known.source || known.loading || performance.now() < known.retryAt)) return;
      const sprite = { key, spec: SPECIES[key] || SPECIES.blue_tang, loading: true, source: null, retryAt: 0 };
      this.sprites.set(key, sprite);
      try {
        const img = await loadImage(`assets/fish/${MODELS_3D[key]?.stand || key}.png`);
        const cut = sprite.spec.matte ? smoothEdge(img, sprite.spec.matte, sprite.spec.trim) : img;
        this._sculpt(sprite, cut);
        sprite.source = cut;
        if (!this.lost) this._uploadSprite(sprite);
      } catch (err) {
        sprite.source = null;
        sprite.retryAt = performance.now() + 5000;
        console.warn(err.message);
      }
      sprite.loading = false;
    }

    // Loads assets/models/<key>.glb once for the species that have one. Needs WebGL2; the photo stands in until then.
    async _ensureModel(key) {
      const make = MODELS_3D[key], known = this.models.get(key);
      if (!make || !this.gl2 || this.lost || (known && (known.ready || known.loading || performance.now() < known.retryAt))) return;
      const model = { key, make, loading: true, ready: false, retryAt: 0 };
      this.models.set(key, model);
      try {
        let res = await fetch(`assets/models/${key}.glb`);
        if (!res.ok && make.stand) res = await fetch(`assets/models/${make.stand}.glb`);
        if (!res.ok) throw new Error(`cannot load ${key}.glb (${res.status})`);
        const glb = await parseGLB(await res.arrayBuffer());
        const { vertices, roots, belly } = rigBody(glb, make);
        if (this.lost || this.models.get(key) !== model) return;     // the context went away meanwhile
        const gl = this.gl, buffer = (target, data) => {
          const b = gl.createBuffer();
          gl.bindBuffer(target, b);
          gl.bufferData(target, data, gl.STATIC_DRAW);
          return b;
        };
        const texture = (image, blank) => image ? this._texture(image, false) : this._dataTexture(new Uint8Array(blank), 1, 1, gl.CLAMP_TO_EDGE);
        const vao = gl.createVertexArray(), a = this.programs.body.a;
        gl.bindVertexArray(vao);
        const vbo = buffer(gl.ARRAY_BUFFER, vertices), ebo = buffer(gl.ELEMENT_ARRAY_BUFFER, glb.indices), stride = BODY_FLOATS * 4;
        this._attribute(a.aPoint, 3, stride, 0);
        this._attribute(a.aNormal, 3, stride, 12);
        this._attribute(a.aUv, 2, stride, 24);
        this._attribute(a.aLimb, 2, stride, 32);
        this._attribute(a.aThin, 1, stride, 40);
        gl.bindVertexArray(null);
        Object.assign(model, {
          roots, belly, vao, vbo, ebo, spec: { ...SPECIES[key], ...make },
          count: glb.indices.length, indexType: glb.indices.BYTES_PER_ELEMENT === 4 ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT,
          skin: texture(glb.images.base, [150, 150, 150, 255]), orm: texture(glb.images.orm, [255, 140, 0, 255]),
          bump: texture(glb.images.normal, [128, 128, 255, 255]), ready: true,
        });
        for (const image of Object.values(glb.images)) image?.close();
      } catch (err) {
        model.retryAt = performance.now() + 30000;
        console.warn(err.message);
      }
      model.loading = false;
    }

    // Finds the animal inside the padded photo and derives a rounded relief from its outline.
    _sculpt(sprite, img) {
      const c = document.createElement("canvas");
      const ctx = c.getContext("2d", { willReadFrequently: true });
      const read = (w, h, sx, sy, sw, sh) => {
        c.width = w;
        c.height = h;
        ctx.drawImage(img, sx, sy, sw, sh, 0, 0, w, h);
        return ctx.getImageData(0, 0, w, h).data;
      };
      const pw = 512, ph = Math.max(16, Math.round(512 * img.height / img.width));
      const probe = read(pw, ph, 0, 0, img.width, img.height);
      let x0 = pw, x1 = 0, y0 = ph, y1 = 0;
      for (let y = 0; y < ph; y++) for (let x = 0; x < pw; x++) {
        if (probe[(y * pw + x) * 4 + 3] > 26) {
          if (x < x0) x0 = x;
          if (x > x1) x1 = x;
          if (y < y0) y0 = y;
          if (y > y1) y1 = y;
        }
      }
      if (x1 <= x0 || y1 <= y0) throw new Error(`${sprite.key}.png is empty`);
      x0 = Math.max(0, x0 - 2) / pw; x1 = Math.min(pw, x1 + 3) / pw;
      y0 = Math.max(0, y0 - 2) / ph; y1 = Math.min(ph, y1 + 3) / ph;
      sprite.crop = [x1 - x0, y1 - y0, x0, y0];
      sprite.aspect = ((y1 - y0) * img.height) / ((x1 - x0) * img.width);

      const w = 192, h = Math.max(24, Math.round(192 * sprite.aspect));
      const px = read(w, h, x0 * img.width, y0 * img.height, (x1 - x0) * img.width, (y1 - y0) * img.height);
      const solid = new Uint8Array(w * h);
      for (let i = 0; i < solid.length; i++) solid[i] = px[i * 4 + 3] > 110 ? 1 : 0;
      const dist = distanceField(solid, w, h);
      let deepest = 1;
      for (const d of dist) if (d > deepest) deepest = d;
      let relief = new Float32Array(w * h);
      for (let i = 0; i < relief.length; i++) {
        const t = Math.min(1, Math.max(0, (dist[i] / deepest - 0.10) / 0.82));   // fins stay thin
        relief[i] = Math.sqrt(1 - (1 - t) * (1 - t));
      }
      relief = boxBlur(relief, w, h, 3, 2);

      const at = (x, y) => relief[Math.min(h - 1, Math.max(0, y)) * w + Math.min(w - 1, Math.max(0, x))];
      const map = new Uint8ClampedArray(w * h * 4);
      const slope = sprite.spec.thick * w / 2 * 1.35;
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        map[i] = at(x, y) * 255;
        map[i + 1] = ((at(x + 1, y) - at(x - 1, y)) * slope / 5 + 0.5) * 255;
        map[i + 2] = ((at(x, y - 1) - at(x, y + 1)) * slope / 5 + 0.5) * 255;
        map[i + 3] = 255;
      }
      sprite.relief = new ImageData(map, w, h);

      const lap = sprite.spec.lap || 0.09;
      const mesh = new Float32Array((GRID_U + 1) * (GRID_V + 1) * 3);
      let k = 0;
      for (let j = 0; j <= GRID_V; j++) for (let i = 0; i <= GRID_U; i++) {
        mesh[k++] = i / GRID_U;
        mesh[k++] = j / GRID_V;
        // The small bias makes the flanks overlap a little at the outline instead of leaving a slit.
        mesh[k++] = at(Math.round(i / GRID_U * (w - 1)), Math.round(j / GRID_V * (h - 1))) * (1 + lap) - lap;
      }
      // Vertices outside the outline get a negative height, extrapolated so that the surface crosses
      // zero right on the outline: the two flanks then close along it without a gap.
      const hollow = distanceField(solid.map(v => 1 - v), w, h, 1e6);
      const cell = (i, j) => Math.round(j / GRID_V * (h - 1)) * w + Math.round(i / GRID_U * (w - 1));
      const heights = Float32Array.from({ length: mesh.length / 3 }, (_, n) => mesh[n * 3 + 2]);
      for (let j = 0; j <= GRID_V; j++) for (let i = 0; i <= GRID_U; i++) {
        const c = cell(i, j);
        if (solid[c]) continue;
        let sum = 0, n = 0;
        for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) {
          if (i + a < 0 || i + a > GRID_U || j + b < 0 || j + b > GRID_V) continue;
          const q = cell(i + a, j + b);
          if (!solid[q]) continue;
          sum += Math.max(0, heights[(j + b) * (GRID_U + 1) + i + a]) * hollow[c] / Math.max(1.5, dist[q]);
          n++;
        }
        mesh[(j * (GRID_U + 1) + i) * 3 + 2] = n ? -Math.min(0.8, sum / n) - lap : -lap;
      }
      sprite.mesh = mesh;
    }

    _uploadSprite(sprite) {
      const gl = this.gl;
      sprite.skin = this._texture(sprite.source, true);
      const canvas = document.createElement("canvas");
      canvas.width = sprite.relief.width;
      canvas.height = sprite.relief.height;
      canvas.getContext("2d").putImageData(sprite.relief, 0, 0);
      sprite.reliefTexture = this._texture(canvas, false);
      sprite.vbo = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, sprite.vbo);
      gl.bufferData(gl.ARRAY_BUFFER, sprite.mesh, gl.STATIC_DRAW);
    }

    // ---------------------------------------------------------------- scene state
    setView(view, screens, flow = 0) {
      this.view = this.monitor = view;
      this.window = null;
      this.flow = flow;
      this.layout = screens || {};
      this.screens = Object.values(this.layout);
      this.plume.length = 0;
      this._place();
    }
    // Shows only a part of the monitor given to setView. Called every frame by the iPhone app.
    setWindow(part) { this.window = part; }
    // Tilting the phone lets the viewer look past near fish at what is behind them; at most 0.12 rad.
    setGyroTilt(gx, gy) {
      const limit = v => Math.max(-0.12, Math.min(0.12, Number.isFinite(v) ? v : 0));
      this.gyro.toX = limit(gx);
      this.gyro.toY = limit(gy);
    }
    setPointerParallax(px, py) {
      const lim = v => Math.max(-1, Math.min(1, Number.isFinite(v) ? v : 0));
      this.pointer.toX = lim(px);
      this.pointer.toY = lim(py);
    }
    // Moves the window with the tilt, so the scene swings about the depth at which the line hangs.
    _look(dt) {
      const g = this.gyro, k = 1 - Math.exp(-dt / 0.14);
      g.x += (g.toX - g.x) * k;
      g.y += (g.toY - g.y) * k;
      const p = this.pointer, kp = 1 - Math.exp(-dt / 0.25);
      p.x += (p.toX - p.x) * kp;
      p.y += (p.toY - p.y) * kp;
      if (this.window) this.view = this.window;
    }
    // How far something at depth z appears to shift when the screen is tilted, in world units.
    _parallax(z) {
      const reach = (0.88 - z) * 300;
      return [this.gyro.x * reach, this.gyro.y * reach];
    }
    // Which part of the photo belongs to the view: scale and offset of its texture coordinates.
    _cover(sx, sy) {
      const m = this.monitor, v = this.view;
      if (!this.window) return [sx, sy, (1 - sx) / 2, (1 - sy) / 2];
      const [px, py] = this._parallax(0.40);         // the back wall is the farthest thing there is
      return [sx * v.w / m.w, sy * v.h / m.h, (1 - sx) / 2 + sx * (v.x - m.x - px) / m.w, (1 - sy) / 2 + sy * (v.y - m.y - py) / m.h];
    }
    // Puts everything that belongs to the backdrop photo into world coordinates.
    _place() {
      const h = HABITATS[this.habitat], layout = this.layout || {};
      const spread = table => Object.entries(layout).flatMap(([name, s]) => (table[name] || []).map(([x, y, r]) => ({ x: s.x + x, y, r, top: s.y })));
      this.vents = spread(h.vents);
      this.surf = spread(h.surf);
      this.surfaces = h.surface ? Object.entries(layout).map(([name, s]) => ({ x0: s.x, x1: s.x + s.w, y: h.surface[name] })) : [];
      const c = h.cave, home = c && layout[c[0]];
      this.cave = home ? [home.x + c[1], c[2], c[3], c[4]] : [0, 0, 0, 0];
    }
    // Height of the water surface in the photo, or -Infinity where the whole picture is under water.
    surfaceAt(x) {
      for (const s of this.surfaces) if (x >= s.x0 && x < s.x1) return s.y;
      return -Infinity;
    }
    setLighting(mode, instant = false) {
      this.lighting = LIGHTING[mode] ? mode : "day";
      this._aim(instant);
    }
    _aim(instant) {
      this.lookTarget = { ...LIGHTING[this.lighting], ...HABITATS[this.habitat].look[this.lighting] };
      if (instant) this.look = structuredClone(this.lookTarget);
    }
    // Where a point of the body is drawn: x nose +0.5 .. tail -0.5, y back, z right flank, in body lengths. It follows the
    // same spine, pose and perspective as the vertex shader, so a hook set in a tail beats with it.
    static bodyPoint(f, x, y, z = 0) {
      const spec = { ...(SPECIES[f.sp] || SPECIES.blue_tang), ...MODELS_3D[f.sp] }, len = ReefRenderer.drawnLength(f), PIVOT = 0.42;
      const cetacean = spec.mode === MODE.CETACEAN, eel = spec.mode === MODE.ANGUILLIFORM, bends = spec.mode === MODE.CARANGIFORM || spec.mode === MODE.GLIDER || cetacean || eel;
      let q = [x - (0.5 - PIVOT), y, z];
      if (bends) {
        const effort = f.effort || 0, [sweep, reach, waves, power] = spec.amp, bend = (f.bend || 0) * (spec.flex ?? 1), lift = spec.lift || 0;
        const gain = (lerp(0.30, 1, Math.min(1, Math.max(0, effort))) + 0.30 * Math.max(0, effort - 1)) * (1 + 0.55 * (f.frenzy || 0));
        const angles = s => {
          const e = Math.max(s, 1e-4) ** power, w = waves * s - (f.phase || 0), head = eel ? Math.min(1, Math.max(0, (s - 0.08) / 0.14)) : 1;
          const slope = (reach * power * e / Math.max(s, eel ? 0.05 : 0.02) * Math.sin(w) + (sweep + reach * e) * waves * Math.cos(w)) * gain * head;
          const back = Math.max(0, s - PIVOT) / (1 - PIVOT), front = Math.max(0, PIVOT - s) / PIVOT;
          if (cetacean) return [-Math.atan(slope + lift * 2 * back / (1 - PIVOT)), -bend * (s - PIVOT)];
          return [0, -Math.atan(slope) - bend * (eel ? 1.15 * back ** 1.25 - 0.18 * front : 1.05 * back ** 1.35 - 0.20 * front)];
        };
        const s = 0.5 - x, ds = (s - PIVOT) / 12, joint = [0, 0, 0];
        for (let i = 0; i < 12; i++) {
          const [a, b] = angles(PIVOT + (i + 0.5) * ds);
          joint[0] -= Math.cos(a) * Math.cos(b) * ds; joint[1] -= Math.sin(a) * ds; joint[2] -= Math.cos(a) * Math.sin(b) * ds;
        }
        const [a, b] = angles(s), sa = Math.sin(a), ca = Math.cos(a), sb = Math.sin(b), cb = Math.cos(b);
        q = [joint[0] - sa * cb * y - sb * z, joint[1] + ca * y, joint[2] - sa * sb * y + cb * z];
      }
      const roll = (f.bend || 0) * (spec.bank || 0.10), cr = Math.cos(roll), sr = Math.sin(roll), cp = Math.cos(f.pitch), sp = Math.sin(f.pitch), cy = Math.cos(f.yaw), sy = Math.sin(f.yaw);
      let [px, py, pz] = [q[0], cr * q[1] - sr * q[2], sr * q[1] + cr * q[2]];
      [px, py] = [cp * px - sp * py, sp * px + cp * py];
      [px, pz] = [cy * px - sy * pz, sy * px + cy * pz];
      if (ReefRenderer.world3D) {      // true perspective: the nearer end of a long body is drawn larger
        const k = 1 / (1 - pz * len / 1800);
        return [f.x + ((f.x - 2200) * (k - 1)) + len * px * k, f.y + ((f.y - 820) * (k - 1)) - len * py * k];
      }
      const persp = 1 / (1 - pz * 0.24), tilt = 0.10 + Math.max(-0.16, Math.min(0.16, (f.y - 1000) / 4200));
      return [f.x + len * px * persp, f.y - len * (py * persp - pz * tilt)];
    }
    // Snout of a drawn fish, for attaching the line; the jaw sits a little below the axis.
    static mouth(f, reach = 0.415) { return ReefRenderer.bodyPoint(f, reach + 0.08, -0.045); }
    // Where a hook of the given hold sits on the drawn fish. hside: which corner of the mouth (+1 / "R" its right, -1 / "L" its left).
    static hookPoint(fish, hookSpot, hside = 0) {
      const spot = HOOK_SPOTS[hookSpot];
      if (!spot) return ReefRenderer.mouth(fish);
      const side = ReefRenderer.hookSide(fish, hside), jaw = fish.jaw || 0;
      const drop = hookSpot === "lower_jaw" ? 0.075 * jaw : hookSpot === "kannuki" ? 0.030 * jaw : 0;
      return ReefRenderer.bodyPoint(fish, spot[0], spot[1] - drop, spot[2] * side);
    }
    // +1 the fish's right flank, -1 its left; without word from the server, the one we can see.
    static hookSide(fish, hside) {
      const named = { L: -1, R: 1 }[String(hside)[0]?.toUpperCase()] ?? Math.sign(Number(hside) || 0);
      return named || (Math.cos(fish.yaw) >= 0 ? 1 : -1);
    }
    // Where a point of the world lands on the canvas, in its own pixels, and how many of them one world unit takes there.
    projectWorld(wx, wy, z = 0.88) {
      const v = this.view, px = this.canvas.width / v.w, py = this.canvas.height / v.h, cam = this.shared?.uCam3D;
      let x = wx, y = wy, near = 1;
      if (this.is3D && cam) {
        const k = 1 / Math.max(0.28, depthScale(z)), d = 1800 * k, away = Math.max(620, d - cam[2]);
        near = d / away;
        x = 2200 + cam[0] + ((wx - 2200) * k - cam[0]) * 1800 / away;
        y = 820 + cam[1] + ((wy - 820) * k - cam[1]) * 1800 / away;
      }
      return { cx: (x - v.x) * px, cy: (y - v.y) * py, scale: px * near };
    }
    beatHz(key) { return (SPECIES[key] || SPECIES.blue_tang).beat; }

    resize(cssW, cssH, dpr) {
      const w = Math.max(1, Math.round(cssW * dpr * this.quality));
      const h = Math.max(1, Math.round(cssH * dpr * this.quality));
      if (this.canvas.width !== w || this.canvas.height !== h) {
        this.canvas.width = w;
        this.canvas.height = h;
      }
    }

    // Height at which the photo shows the sand at the given depth. The server sends it for depth 0.3, 0.4 .. 1.0.
    _sandY(x, depth) {
      const s = this.screens?.find(q => x >= q.x && x < q.x + q.w), rows = s?.ground;
      if (rows) {
        const u = Math.min(rows.length - 1, Math.max(0, (depth - 0.3) * 10)), i = Math.min(rows.length - 2, Math.floor(u));
        return lerp(rows[i], rows[i + 1], u - i);
      }
      const k = Math.min(1, Math.max(0, (depth - 0.45) / 0.6));
      return s?.orient === "portrait" ? lerp(1430, 1880, k) : lerp(1220, 1515, k);
    }

    // ---------------------------------------------------------------- drawing
    // scene: { time, dt, fish: [{sp,x,y,z,size,yaw,pitch,bend,phase,effort,frenzy,mat,jaw}], foods: [[id,x,y]],
    //          ripples: [{x,y,age}], bursts: [{kind,x,y}] that begin this frame,
    //          tide: null | { st, label, lv, flow, act, sarashi },
    //          tank: null | { clarity, aeration, surge: seconds since the water change began },
    //          rig: null | { st, lure, age, tx, ty, x, y, z, ten, bait, hook, hside, hold, panic, jaw, fy, body: {x,y,len,yaw} | null } }
    draw(scene) {
      const gl = this.gl;
      if (this.lost || !this.tankTexture) return;
      this.frame++;
      this._blendLook(scene.dt);
      this._steady(scene.fish, scene.dt);
      this._keepTank(scene);
      this.veil += ((this.pendingTank ? 1 : 0) - this.veil) * (1 - Math.exp(-scene.dt / (this.pendingTank ? 0.10 : 0.55)));
      if (this.veil < 0.004) this.veil = 0;
      gl.viewport(0, 0, this.canvas.width, this.canvas.height);
      gl.clear(gl.DEPTH_BUFFER_BIT);
      this.slab = 0;

      const t = this.time = scene.time;
      this._look(scene.dt);
      const v = this.view, m = this.monitor || v;
      const imgAspect = this.tankImage.width / this.tankImage.height, viewAspect = m.w / m.h;
      const sx = Math.min(1, viewAspect / imgAspect), sy = Math.min(1, imgAspect / viewAspect);
      const ripples = new Float32Array(16);
      scene.ripples.slice(-4).forEach((r, i) => {
        const k = r.age / 1.7;
        const power = r.power || 1;            // > 1: a shock wave runs farther and hits harder
        ripples.set([r.x, r.y, 14 + r.age * 150 * power, k < 1 ? (1 - k) * (1 - k) * Math.min(1, r.age * 9) * (0.3 + 0.7 * power) : 0], i * 4);
      });
      const L = this.look;
      this.is3D = ReefRenderer.world3D = !!(HABITATS[this.habitat].world3d && this.world3d?.ready);
      const cam3D = this.camOverride ? this.camOverride : [
        42.0 * Math.sin(t * 0.21) + 15.0 * Math.sin(t * 0.53 + 1.2) - 240.0 * this.gyro.x + 48.0 * this.pointer.x,
        22.0 * Math.cos(t * 0.17 + 0.6) + 8.0 * Math.sin(t * 0.47) - 180.0 * this.gyro.y + 30.0 * this.pointer.y,
        36.0 * Math.sin(t * 0.14 + 2.1),
      ];
      this.shared = {
        uView: [v.x, v.y, v.w, v.h],
        uCover: this._cover(sx, sy),
        uGrade: L.grade, uScatter: L.scatter, uSun: L.sun, uAmbient: L.ambient,
        uSat: L.sat, uCaustic: L.caustic, uBio: L.bio, uRay: this.is3D ? [0, 0, 0] : L.ray, uMurk: L.murk,
        uCausticPhase: [phase(t, -0.92), phase(t, -0.34), phase(t, 0.21), phase(t, 0.29)],
        uCausticPhaseB: [phase(t, -0.71), phase(t, 0.27), phase(t, -0.23), phase(t, 0.41)],
        uSway: [phase(t, 0.83), phase(t, 0.57), phase(t, 0.39), phase(t, 0.71)],
        uRayPhase: [phase(t, 0.071), phase(t, 0.113), phase(t, 0.167), phase(t, 0.231)],
        uRipple: ripples,
        uDither: this.frame % 61,
        uHorizon: this._horizon(HABITATS[this.habitat].horizon[m.h > m.w ? "portrait" : "landscape"]),
        uCave: this.cave, uVeil: this.veil,
        ...this._water(t),
        uTurbid: [...TURBID, this.haze],
        uTank: 0, uSkin: 1, uRelief: 2, uMask: 3, uWave: 4, uOrm: 2, uBump: 5, uTerrainDepth: 6, uShadowMap: 7,
        uDepthCal: this._terrain(), uClear: 0,
        uWorld3D: this.is3D ? 1 : 0, uShadowPass: 0, uCam3D: cam3D,
        uLightVP: this.world3d?.lightVP || IDENTITY4,
      };
      if (this.is3D) {
        // Pure Full-3D Polygon World: shadow map + water dome + triplanar seabed + Snell's-window ceiling + TRELLIS 2 rocks + interactive kelp!
        this.world3d.setSarashi?.(scene.tide?.sarashi || 0);
        this.world3d.beginFrame(scene, cam3D);
        this.shared.uLightVP = this.world3d.lightVP;
        gl.activeTexture(gl.TEXTURE7);
        gl.bindTexture(gl.TEXTURE_2D, this.world3d.shadowTex);
        // Contact shadows lie on the ground, so they are laid down before anything stands on them.
        gl.enable(gl.DEPTH_TEST);
        gl.depthMask(false);
        this._particles(this._benthicFootprints(scene.fish));
        gl.depthMask(true);
        // Save real hardware Z-buffer for unified fish/rock/kelp occlusion.
        this._fish(scene.fish);
        this.world3d.drawShafts(cam3D, t);
        // Everything thin or translucent: tested against the solid world, never written into it.
        gl.enable(gl.DEPTH_TEST);
        gl.depthMask(false);
        this._particles(this._sarashi(t, scene.tide));
        this._particles(this._benthicSilt(t, scene.fish));
        if (scene.rig) {
          this._line(scene.rig, t);
          this._particles(this._tackle(scene.rig, t));
        }
        this._suctionVortex(t, scene.rig, scene.fish);
        this._particles(this._ambient(t, scene.foods));
        this._wake(t, scene.fish);
        this._penguinWake(t, scene.fish);
        this._mermaidWake(t, scene.fish);
        this._bearWake(t, scene.fish);
        this._particles(this._stir(t, scene.rig, scene.bursts || []));
        gl.depthMask(true);
        gl.disable(gl.DEPTH_TEST);
        // Vignette, dither & smooth habitat-transition veil (uRay is zeroed above so no flat 2D shafts draw).
        this._screenPass(this.programs.air);
        return;
      }
      gl.activeTexture(gl.TEXTURE6);
      gl.bindTexture(gl.TEXTURE_2D, this.terrainTexture);
      gl.activeTexture(gl.TEXTURE3);
      gl.bindTexture(gl.TEXTURE_2D, this.maskTexture);
      gl.activeTexture(gl.TEXTURE4);
      gl.bindTexture(gl.TEXTURE_2D, this.waveTexture);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.tankTexture);

      this._screenPass(this.programs.backdrop);
      if (!HABITATS[this.habitat].abyss && !HABITATS[this.habitat].afloat) this._particles(this._shadows(scene.fish));
      this._particles(this._benthicFootprints(scene.fish));
      this._particles(this._current(t, false));
      this._particles(this._sarashi(t, scene.tide));
      this._particles(this._shock(t, scene.bursts || []));
      const rig = scene.rig;
      if (rig) {
        // The line hangs at the depth of the bait: nearer fish pass in front of it.
        this._fish(scene.fish.filter(f => f.z <= rig.z + 1e-6));
        this._line(rig, t);
        this._particles(this._tackle(rig, t));
        this._fish(scene.fish.filter(f => f.z > rig.z + 1e-6));
      } else {
        this._fish(scene.fish);
      }
      this._particles(this._benthicSilt(t, scene.fish));
      this._suctionVortex(t, rig, scene.fish);
      this._particles(this._current(t, true));
      this._particles(this._ambient(t, scene.foods));
      this._particles(this._curtain(t));
      if (HABITATS[this.habitat].abyss) this._wake(t, scene.fish);
      if (this.habitat === "cretaceous") this._chase(t, scene.fish);
      this._penguinWake(t, scene.fish);
      this._mermaidWake(t, scene.fish);
      this._bearWake(t, scene.fish);
      this._particles(this._stir(t, rig, scene.bursts || []));
      this._particles(this._surge(t, scene.tank));
      this._screenPass(this.programs.air);
    }

    _terrain() {
      const d = HABITATS[this.habitat].depthMap;
      return d && this.terrainImage ? [d.min, d.near, d.floor, 1] : [0, 0, 1, 0];
    }

    // Given as a share of the monitor's height, wanted as a share of the view's.
    _horizon(share) {
      const m = this.monitor, v = this.view;
      return this.window ? (share * m.h - (v.y - m.y)) / v.h : share;
    }

    // Follows the water quality of the raised tank; everywhere else the water is what it always was.
    _keepTank({ tank, dt, time }) {
      const own = this.habitat === "amazon" && tank;
      const want = own ? Math.min(1, Math.max(0, (96 - tank.clarity) / 78)) ** 0.85 : 0;
      this.haze = own && this.tank ? this.haze + (want - this.haze) * (1 - Math.exp(-dt / 0.5)) : want;
      if (this.haze < 0.004) this.haze = 0;
      if (own && tank.aeration !== this.air.on) this.air = { on: tank.aeration, since: this.tank ? time : -Infinity, level: this.air.level };
      this.air.level += ((this.air.on ? 1 : 0) - this.air.level) * (1 - Math.exp(-dt / 1.5));
      this.tank = own ? tank : null;
    }

    // Away from picard and its waterfall, also where the server reports no current.
    get flowDir() {
      if (this.flow) return Math.sign(this.flow);
      const p = this.layout?.picard;
      return p && p.x === 0 ? 1 : -1;
    }

    // Everything that moves the water, as functions of the shared clock. Distances are wrapped here, in
    // double precision, so the shaders never see a large number however long the server has been up.
    _water(t) {
      const w = WATER[this.habitat], dir = this.flowDir;
      const surge = w.swell * (Math.sin(t * 0.80) + 0.35 * Math.sin(t * 1.37 + 1.1));
      const run = (speed, tile) => fract((dir * speed * t + surge) / tile);
      // The two caustic layers tile every 210 and 287 units; the second is turned by 37 degrees.
      const drifted = speed => [run(speed, 210), 0, fract(dir * speed * t * 0.80 / 287), fract(dir * speed * t * -0.60 / 287)];
      return {
        uFlowDir: dir,
        uWaveShift: [run(w.waves, 1160), fract(t * 0.021), run(w.waves * 1.45, 540), fract(-t * 0.034)],
        uFrothShift: [run(w.falls[1], 460), fract(w.falls[0] * 1.3 * t / 760), run(w.falls[1] * 1.6, 210), fract(w.falls[0] * 2.1 * t / 390)],
        uBedShift: [run(w.bed, 640), fract(t * 0.013), run(Math.abs(this.flow) * 2.1, 2400), w.veins],
        uWebShift: drifted(w.bed),
        uBedWeb: drifted(w.bed * 0.55),
        uCarry: [fract(t / w.cycle), dir * w.drift * w.cycle, dir * w.falls[1] * w.cycle * 0.8, w.falls[0] * w.cycle * 0.62],
        uWater: [w.refract, w.shimmer * (this.tank ? 0.62 + 0.55 * this.air.level : 1), w.foam, w.web],
        uWeed: [phase(t, w.weedHz * TAU), phase(t, w.weedHz * TAU * 1.83), w.weed, surge],
      };
    }

    _blendLook(dt) {
      const k = 1 - Math.exp(-dt / 0.75);
      for (const [name, to] of Object.entries(this.lookTarget)) {
        if (Array.isArray(to)) to.forEach((x, i) => { this.look[name][i] = lerp(this.look[name][i], x, k); });
        else this.look[name] = Math.abs(to - this.look[name]) < 0.002 ? to : lerp(this.look[name], to, k);
      }
    }

    _use(prog) {
      const gl = this.gl;
      gl.useProgram(prog.p);
      for (const name in prog.u) {
        const val = this.shared[name];
        if (val === undefined) continue;
        const loc = prog.u[name];
        if (SAMPLERS.has(name)) gl.uniform1i(loc, val);
        else if (typeof val === "number") gl.uniform1f(loc, val);
        else if (val.length === 3) gl.uniform3fv(loc, val);
        else if (name === "uLightVP") gl.uniformMatrix4fv(loc, false, val);
        else gl.uniform4fv(loc, val);
      }
    }

    _attribute(loc, size, stride, offset) {
      if (loc === undefined) return;
      this.gl.enableVertexAttribArray(loc);
      this.gl.vertexAttribPointer(loc, size, this.gl.FLOAT, false, stride, offset);
    }
    _release(prog) { for (const n in prog.a) this.gl.disableVertexAttribArray(prog.a[n]); }

    _screenPass(prog) {
      const gl = this.gl;
      this._use(prog);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.quad);
      this._attribute(prog.a.aPos, 2, 0, 0);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      this._release(prog);
    }

    static drawnLength(f) { return f.size * depthScale(f.z); }

    _visible(x, y, r) {
      const v = this.view;
      return x > v.x - r && x < v.x + v.w + r && y > v.y - r && y < v.y + v.h + r;
    }

    _fish(fish) {
      const gl = this.gl, prog = this.programs.fish, u = prog.u;
      const list = fish.filter(f => {
        return (this.models.get(f.sp)?.ready || this.sprites.get(f.sp)?.skin) && this._visible(f.x, f.y, ReefRenderer.drawnLength(f) * 0.95 + (this.is3D ? 160 : 0));
      }).sort((a, b) => a.z - b.z || a.id - b.id);

      let bound = null;        // the sprite whose buffers are set; null while the sprite program is not in use
      const close = () => {
        if (bound) this._release(prog);
        bound = null;
      };
      gl.enable(gl.CULL_FACE);
      for (let i = 0; i < list.length; i++) {
        const f = list[i];
        if (this.models.get(f.sp)?.ready) {
          close();
          let end = i + 1;
          while (end < list.length && end - i < DEPTH_SLABS && this.models.get(list[end].sp)?.ready) end++;
          this._bodies(list.slice(i, end));
          i = end - 1;
          continue;
        }
        if (!bound) this._use(prog);
        const s = this.sprites.get(f.sp), spec = s.spec, t = this.time;
        if (s !== bound) {
          bound = s;
          gl.activeTexture(gl.TEXTURE1);
          gl.bindTexture(gl.TEXTURE_2D, s.skin);
          gl.activeTexture(gl.TEXTURE2);
          gl.bindTexture(gl.TEXTURE_2D, s.reliefTexture);
          gl.bindBuffer(gl.ARRAY_BUFFER, s.vbo);
          this._attribute(prog.a.aMesh, 3, 0, 0);
          gl.uniform4fv(u.uCrop, s.crop);
          gl.uniform4fv(u.uAmp, spec.amp);
          gl.uniform4fv(u.uPec, spec.pec);
          gl.uniform1f(u.uSwimMode, spec.mode);
          gl.uniform1f(u.uGloss, spec.gloss);
          if (spec.limbs) gl.uniform4fv(u.uLimb, spec.limbs);
          gl.uniform1f(u.uSat, this.look.sat * (spec.vivid || 1));
        }
        const cos = Math.cos(f.yaw), sin = Math.sin(f.yaw);
        this._pose(u, f, spec);
        gl.uniform2f(u.uPuff, spec.ball ? f.puff || 0 : 0, spec.ball || 0.3);
        if (spec.glint) gl.uniform1f(u.uGloss, spec.gloss * (1 + spec.glint * (f.frenzy || 0) * (0.5 + 0.5 * Math.sin(t * 9 + f.id * 2.4))));

        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, sin >= 0 ? this.meshHeadLast : this.meshTailLast);
        if (spec.mode === MODE.RAJIFORM) {
          // One flat wing plane per facing; they dissolve into each other while the manta is head-on.
          gl.disable(gl.CULL_FACE);
          const k = Math.min(1, Math.max(0, cos / 0.6 + 0.5)), right = k * k * (3 - 2 * k);
          for (const [side, share] of [[-1, 1 - right], [1, right]]) {
            if (share <= 0) continue;
            gl.uniform3f(u.uShape, s.aspect, spec.thick, side);
            gl.uniform1f(u.uOpacity, Math.min(1, share * 2));
            gl.drawElements(gl.TRIANGLES, this.indexCount, gl.UNSIGNED_SHORT, 0);
          }
          gl.enable(gl.CULL_FACE);
          continue;
        }
        gl.uniform1f(u.uOpacity, spec.mode === MODE.MERMAID ? 1 - (f.puff || 0) : 1);
        // Far flank first. Back-face culling keeps each flank to the pixels it really covers.
        for (const side of cos >= 0 ? [-1, 1] : [1, -1]) {
          gl.frontFace(side > 0 ? gl.CW : gl.CCW);
          gl.uniform3f(u.uShape, s.aspect, spec.thick, side);
          gl.drawElements(gl.TRIANGLES, this.indexCount, gl.UNSIGNED_SHORT, 0);
        }
      }
      close();
      gl.disable(gl.CULL_FACE);
    }

    // Only the cock grows a hooked jaw. The server may say so in the name of the stage; otherwise every other fish is one.
    static isMale(f) {
      const name = f.name || "";
      return /鼻曲|雄|オス/.test(name) || (!/雌|メス/.test(name) && f.id % 2 === 0);
    }

    // How a bottom dweller stands: height at which its sole lies on the ground, lie of the land under it, and how firmly
    // it touches (0 afloat .. 1 planted). Worked out once per animal and frame; null for whatever swims or hangs on the line.
    _footing(f) {
      const how = BENTHIC[f.sp];
      if (!how || f.held || f.id < 0) return null;
      if (f.footing !== undefined) return f.footing;
      const len = ReefRenderer.drawnLength(f), scale = depthScale(f.z), belly = this.models.get(f.sp)?.belly, sole = belly ? -belly[0] : 0.10;
      const clampTo = (v, m) => Math.max(-m, Math.min(m, v)), cy = Math.cos(f.yaw), sy = Math.sin(f.yaw);
      const here = this.is3D ? this.world3d.groundContactAt?.(f.x, f.z) : null;
      let ground, pitch = 0, roll = 0;
      if (here) {
        ground = Number.isFinite(here.simY) ? here.simY : 820 + (here.metricY - 820) * scale;
        // slopePitch: climb toward the right of the picture, slopeRoll: climb away from the lens; turned here into the animal's own axes.
        const gx = -Math.tan(here.slopePitch || 0), gd = -Math.tan(here.slopeRoll || 0);
        pitch = clampTo(Math.atan(-(gx * cy - gd * sy)), 0.62);
        roll = clampTo(Math.atan(-gx * sy - gd * cy), 0.62);
      } else {
        // The ground of a photograph is only known as a height for each depth; across a monitor it is level.
        ground = this._sandY(f.x, f.z);
        const gx = clampTo((this._sandY(f.x + 40, f.z) - this._sandY(f.x - 40, f.z)) / 80, 0.25);
        const rise = clampTo((this._sandY(f.x, f.z + 0.05) - this._sandY(f.x, f.z - 0.05)) / 900, 0.12);
        pitch = clampTo(Math.atan(-(gx * cy)) + rise * sy * 0.5, 0.30);
        roll = clampTo(Math.atan(-gx * sy) + rise * cy * 0.5, 0.30);
      }
      const rest = ground - sole * len, gap = rest - f.y, k = Math.min(1, Math.max(0, (gap - 40 * scale) / (80 * scale)));
      let hold = 1 - k * k * (3 - 2 * k);
      if (!here && gap < -60) hold = 0;                     // lies on a ledge of the photo that the ground table does not know
      // A crawler clings to whatever it is on, also to a ledge far above the sand.
      const contact = how === 2 ? Math.max(hold, 0.85) : hold;
      const level = how === 2 && hold < 0.5;
      return f.footing = { y: lerp(f.y, rest, hold), sole, ground: level ? f.y + sole * len : ground, pitch: level ? 0 : pitch, roll: level ? 0 : roll, contact };
    }

    // Where an animal is, which way it faces and how it is swimming: the same for a photograph and a 3D body.
    _pose(u, f, spec) {
      const gl = this.gl;
      const bank = spec.mode === MODE.RAJIFORM ? 0.42 : spec.mode === MODE.CHELONIAN ? 0.30 : spec.mode === MODE.CETACEAN ? 0.34 : (spec.mode === MODE.BENTHIC || spec.mode === MODE.MEDUSA) ? 0.02 : spec.mode === MODE.QUADRUPED ? 0.16 : spec.bank || 0.10;
      const g = this.gyro, free = f.held || f.id < 0 ? 0 : 1;      // whatever is tied to the line stays with it
      const [px, py] = free ? this._parallax(f.z) : [0, 0];
      const foot = this._footing(f), y = foot ? foot.y : f.y, contact = foot ? foot.contact : 0;
      gl.uniform3f(u.uPos, f.x + px, y + py, ReefRenderer.drawnLength(f));
      if (this.is3D && u.uPos3D && window.KelpWorld3D) {
        const [X3, Y3, D3] = window.KelpWorld3D.simToMetric(f.x, y, f.z);
        gl.uniform3f(u.uPos3D, X3, Y3, D3);
        gl.uniform1f(u.uSize3D, ReefRenderer.drawnLength(f) * (D3 / window.KelpWorld3D.FOCAL));
      }
      gl.uniform1f(u.uPhase, f.phase);
      gl.uniform1f(u.uBend, f.bend * (spec.mode === MODE.RAJIFORM ? 0.25 : spec.mode === MODE.CHELONIAN ? 0.12 : spec.flex ?? 1));
      gl.uniform1f(u.uSpeedNorm, f.effort);
      gl.uniform1f(u.uFrenzy, f.frenzy || 0);
      gl.uniform1f(u.uLift, spec.lift || 0);
      gl.uniform1f(u.uYaw, f.yaw + g.x * free);
      gl.uniform1f(u.uPitch, foot ? lerp(f.pitch, foot.pitch, contact) : f.pitch);
      gl.uniform1f(u.uRoll, foot ? lerp(f.bend * bank, foot.roll, contact) : f.bend * bank);
      if (u.uAge) {
        const kind = MORPH[f.sp] || 0;
        gl.uniform1f(u.uAge, f.mat ?? 0.5);
        gl.uniform1f(u.uMorphKind, kind);
        gl.uniform1f(u.uKype, kind === 4 && ReefRenderer.isMale(f) ? 1 : 0);
        gl.uniform1f(u.uJaw, JAWED.has(spec.mode) ? Math.min(1, Math.max(0, f.jaw || 0)) : 0);
      }
      gl.uniform1f(u.uGroundContact, contact);
      const belly = this.models.get(f.sp)?.belly;
      if (belly) gl.uniform2f(u.uBelly, belly[0], belly[1]);
      const eye = Math.max(-0.16, Math.min(0.16, (f.y - 1000) / 4200));
      gl.uniform1f(u.uTilt, (spec.mode === MODE.RAJIFORM ? 0.40 : 0.10 + eye) + g.y * free);
      gl.uniform1f(u.uDepth, f.z);
      gl.uniform1f(u.uClear, f.id < 0 || f.held ? 1 : Math.max(f.clear || 0, spec.perch || 0));
      const gap = (foot?.ground ?? this._sandY(f.x, f.z)) - y;
      gl.uniform1f(u.uGround, HABITATS[this.habitat].abyss ? 0 : Math.exp(-Math.max(0, gap) / 230));
    }

    // A run of 3D bodies, far to near. Each gets its own slice of the depth range, in front of every body behind it,
    // so between animals the painter's order of the sprites still decides, whatever order they are drawn in.
    // That leaves the order free to go species by species: program, mesh, skin and build are set once for each.
    drawBodiesShadow(fish, lightVP) {
      const gl = this.gl, prog = this.programs.bodyShadow;
      if (!prog || !window.KelpWorld3D) return;
      const u = prog.u;
      gl.useProgram(prog.p);
      gl.uniform1f(u.uWorld3D, 1);
      gl.uniform1f(u.uShadowPass, 1);
      gl.uniformMatrix4fv(u.uLightVP, false, lightVP);
      gl.uniform4fv(u.uSway, this.shared.uSway);
      const shoals = new Map();
      for (const f of fish) {
        if (!this.models.get(f.sp)?.ready) continue;
        if (!shoals.has(f.sp)) shoals.set(f.sp, []);
        shoals.get(f.sp).push(f);
      }
      gl.disable(gl.CULL_FACE);
      for (const [key, shoal] of shoals) {
        const model = this.models.get(key), spec = model.spec;
        gl.bindVertexArray(model.vao);
        gl.uniform4fv(u.uAmp, spec.amp);
        gl.uniform4fv(u.uPec, spec.pec);
        gl.uniform1f(u.uSwimMode, spec.mode);
        gl.uniform2f(u.uPuff, 0, spec.ball || 0.3);
        gl.uniform3fv(u.uRoot, model.roots);
        for (const f of shoal) {
          this._pose(u, f, spec);
          if (spec.ball) gl.uniform2f(u.uPuff, f.puff || 0, spec.ball);
          gl.drawElements(gl.TRIANGLES, model.count, model.indexType, 0);
        }
      }
      gl.bindVertexArray(null);
    }

    _bodies(run) {
      const gl = this.gl, prog = this.programs.body, u = prog.u;
      if (!this.is3D && this.slab + run.length > DEPTH_SLABS) {
        gl.clear(gl.DEPTH_BUFFER_BIT);
        this.slab = 0;
      }
      const shoals = new Map();
      for (let i = run.length - 1; i >= 0; i--) {      // nearest first: what it hides is never shaded
        const f = run[i];
        if (!shoals.has(f.sp)) shoals.set(f.sp, []);
        shoals.get(f.sp).push([f, this.slab + i]);
      }
      if (!this.is3D) this.slab += run.length;

      this._use(prog);
      gl.enable(gl.DEPTH_TEST);
      gl.depthMask(true);
      gl.frontFace(gl.CCW);
      if (this.is3D) gl.depthRange(0, 1);
      for (const [key, shoal] of shoals) {
        const model = this.models.get(key), spec = model.spec;
        gl.bindVertexArray(model.vao);
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, model.skin);
        gl.activeTexture(gl.TEXTURE2);
        gl.bindTexture(gl.TEXTURE_2D, model.orm);
        gl.activeTexture(gl.TEXTURE5);
        gl.bindTexture(gl.TEXTURE_2D, model.bump);
        if (this.is3D && this.world3d) {
          gl.activeTexture(gl.TEXTURE7);
          gl.bindTexture(gl.TEXTURE_2D, this.world3d.shadowTex);
        }
        gl.uniform4fv(u.uAmp, spec.amp);
        gl.uniform4fv(u.uPec, spec.pec);
        gl.uniform1f(u.uSwimMode, spec.mode);
        gl.uniform1f(u.uGloss, spec.gloss);
        gl.uniform1f(u.uBumpiness, spec.bump ?? 0.85);
        gl.uniform1f(u.uGlow, spec.glow ?? 1);
        gl.uniform1f(u.uGlowKind, spec.glowKind || 0);
        gl.uniform1f(u.uSat, this.look.sat * (spec.vivid || 1));
        gl.uniform2f(u.uPuff, 0, spec.ball || 0.3);
        gl.uniform3fv(u.uRoot, model.roots);
        gl.uniform1f(u.uMermaid, spec.mode === MODE.MERMAID ? 1 : 0);
        for (const [f, slab] of shoal) {
          this._pose(u, f, spec);
          if (spec.mode === MODE.MERMAID) gl.uniform1f(u.uFade, 1 - (f.puff || 0));      // she comes and goes softly
          if (spec.ball) gl.uniform2f(u.uPuff, f.puff || 0, spec.ball);
          if (spec.glint && !spec.ball) gl.uniform1f(u.uGloss, spec.gloss * (1 + spec.glint * (f.frenzy || 0) * (0.5 + 0.5 * Math.sin(this.time * 9 + f.id * 2.4))));
          const agape = JAWED.has(spec.mode) && f.jaw > 0.04;      // one looks into the mouth: its lining has to be there
          if (agape) gl.disable(gl.CULL_FACE);
          if (!this.is3D) gl.depthRange(1 - (slab + 1) / DEPTH_SLABS, 1 - slab / DEPTH_SLABS);
          if ((spec.mode === MODE.MERMAID && f.puff > 0) || spec.mode === MODE.MEDUSA) {      // translucent: only outermost skin may show
            gl.colorMask(false, false, false, false);
            gl.drawElements(gl.TRIANGLES, model.count, model.indexType, 0);
            gl.colorMask(true, true, true, true);
            gl.depthFunc(gl.LEQUAL);
          }
          gl.drawElements(gl.TRIANGLES, model.count, model.indexType, 0);
          if (agape) gl.enable(gl.CULL_FACE);
          gl.depthFunc(gl.LESS);
        }
      }
      gl.bindVertexArray(null);
      gl.depthRange(0, 1);
      gl.disable(gl.DEPTH_TEST);
    }

    // A body has mass: its nose rises and dips no faster than its length allows. The slope of a path is unknown
    // while a fish faces the viewer, so without this it would snap to its new pitch as it comes out of the turn.
    // A fish on the hook or in a charge is thrown about as hard as it likes.
    _steady(fish, dt) {
      const seen = this.attitude, now = this.frame;
      for (const f of fish) {
        if (f.id < 0) continue;                 // bait hangs on the line
        const last = seen.get(f.id);
        if (last && last.sp === f.sp && now - last.frame < 30) {
          const len = Math.min(400, f.size), free = Math.min(1, (f.frenzy || 0) * 5);
          const top = lerp(1.5, 0.6, len / 400) * dt, step = (f.pitch - last.pitch) * (1 - Math.exp(-dt / (0.06 + len / 1100)));
          f.pitch = lerp(last.pitch + Math.max(-top, Math.min(top, step)), f.pitch, free);
        }
        seen.set(f.id, { sp: f.sp, pitch: f.pitch, frame: now });
      }
      if (now % 600 === 0) for (const [id, a] of seen) if (now - a.frame > 60) seen.delete(id);
    }

    // ---------------------------------------------------------------- particles
    // Everything here is a pure function of the shared server time, so all monitors agree.
    _shadows(fish) {
      const out = [];
      for (const f of fish) {
        const len = ReefRenderer.drawnLength(f);
        const sand = this._sandY(f.x, f.z);
        const gap = Math.max(0, sand - f.y);
        // Seen from afar the same gap is higher, and the water between veils the shadow.
        const near = Math.min(1, Math.max(0, (f.z - 0.32) / 0.28)), scale = depthScale(f.z);
        const strength = 0.95 * Math.exp(-gap / (210 * scale)) * near * near * (3 - 2 * near);
        if (strength < 0.03) continue;
        const spread = 1 + gap / (600 * scale);
        const rx = len * (0.16 + 0.44 * Math.abs(Math.cos(f.yaw))) * spread;
        if (this._visible(f.x, sand, rx)) out.push(f.x + gap * 0.10, sand, rx, len * 0.115 * spread, 3, strength / spread, 0, f.z);
      }
      return out;
    }

    // Tight, dark patches right under whatever stands on the ground. Crawlers get one for every leg that carries them.
    _benthicFootprints(fish) {
      const out = [];
      for (const f of fish) {
        const foot = this._footing(f);
        if (!foot || foot.contact < 0.12) continue;
        const len = ReefRenderer.drawnLength(f), c = Math.cos(f.yaw), s = Math.sin(f.yaw), y = foot.y + foot.sole * len, z = Math.min(1.05, f.z + 0.012);
        if (!this._visible(f.x, y, len + 160)) continue;
        const flat = SPECIES[f.sp].mode === MODE.FLATFISH, a = foot.contact;
        const rx = len * (0.13 + (flat ? 0.33 : 0.27) * Math.abs(c)), ry = Math.max(2, len * (flat ? 0.085 : 0.050));
        out.push(f.x, y + ry * 0.12, rx, ry, 20, 0.62 * a, 0, z, f.x, y, rx * 0.62, ry * 0.55, 20, 0.50 * a, 0, z);
        if (BENTHIC[f.sp] === 2 && f.sp !== "starfish") for (let i = 0; i < 6; i++) {
          const u = 0.20 - 0.17 * (i % 3), side = i < 3 ? -1 : 1, w = 0.24 * side;
          out.push(f.x + (u * c - w * s) * len, y + (u * s + w * c) * len * 0.12, len * 0.045, len * 0.016, 20, 0.60 * a, 0, z);
        }
      }
      return out;
    }

    // Fine sediment leaps up where a bottom dweller lands or darts away, hangs, and settles again.
    _benthicSilt(t, fish) {
      const seen = this.treads;
      for (const f of fish) {
        const foot = this._footing(f);
        if (!foot) continue;
        const last = seen.get(f.id), dt = last ? t - last.t : 0;
        if (!last || dt < 0 || dt > 0.5) { seen.set(f.id, { x: f.x, y: f.y, t, v: 0, contact: foot.contact, puff: -Infinity }); continue; }
        if (dt < 0.03) continue;
        const len = ReefRenderer.drawnLength(f), v = Math.hypot(f.x - last.x, f.y - last.y) / dt;
        const landed = foot.contact > 0.6 && last.contact < 0.35, darted = foot.contact > 0.3 && v > Math.max(70, len * 0.9) && last.v < v * 0.45;
        if ((landed || darted) && t - last.puff > 0.9 && len > 12) {
          last.puff = t;
          for (let i = 0; i < 12 && this.silt.length < 360; i++) {
            const h = k => hash(f.id * 3.1 + i * 7.7 + k * 13.3 + Math.floor(t * 4) % 997);
            this.silt.push({ x: f.x + (h(1) - 0.5) * len * 0.7, y: foot.y + foot.sole * len, z: f.z + 0.02 * (h(2) - 0.3), t0: t, r: len * (0.05 + 0.07 * h(3)), life: 1.5 + 1.7 * h(4),
              vx: (h(5) - 0.5) * len * 0.8 - (darted ? Math.sign(f.x - last.x) * len * 0.35 : 0), up: len * (0.04 + 0.13 * h(6)), seed: h(7) * TAU });
          }
        }
        Object.assign(last, { x: f.x, y: f.y, t, v, contact: foot.contact });
      }
      if (this.frame % 600 === 0) for (const [id, s] of seen) if (t - s.t > 5) seen.delete(id);
      const out = [];
      this.silt = this.silt.filter(s => t >= s.t0 && t - s.t0 < s.life);
      for (const s of this.silt) {
        const age = t - s.t0, k = age / s.life, ease = 1 - Math.exp(-age * 3), r = s.r * (0.6 + 2.6 * Math.sqrt(k));
        const x = s.x + s.vx * ease * 0.5 + this.flow * 0.5 * age, y = s.y - s.up * Math.sin(Math.min(1, k * 1.4) * Math.PI * 0.5) - r * 0.15;
        if (this._visible(x, y, r + 100)) out.push(x, y, r * 1.25, r * 0.80, 21, 0.46 * Math.min(1, age * 9) * (1 - k) ** 1.5, s.seed, Math.min(1.04, s.z));
      }
      return out;
    }

    // Sarashi: the white apron a swell leaves along a rock. Air is driven under in clots, hangs as milk and fizzes away.
    _sarashi(t, tide) {
      const level = Math.min(1, Math.max(0, tide?.sarashi || 0)), out = [];
      if (level < 0.03 || (!this.is3D && !this.surf.length)) return out;
      const SPAN = 4400, carry = (Number(tide.flow) || 0) * 24, beat = 0.72 + 0.28 * Math.sin(t * 0.74);      // the swell breathes
      const top = (x, z) => {
        const s = this.screens?.find(q => x >= q.x && x < q.x + q.w), edge = (s?.y ?? 0) - 24;
        return this.is3D ? Math.max(edge, 820 - 1060 * depthScale(z)) : edge + (s?.h ?? 1000) * 0.10;
      };
      const spots = this.surf, place = (h, spread) => {
        if (!this.is3D && h(1) < 0.75) { const s = spots[Math.floor(h(2) * spots.length)]; return [s.x + (h(3) - 0.5) * s.r * 3.4 * spread, s.y - s.r * 0.6]; }
        const clump = Math.floor(h(2) * 7), x = mod((clump + 0.5) / 7 * SPAN + (h(3) + h(4) - 1) * 330 * spread + carry * t, SPAN);
        return [x, null];
      };
      for (let i = 0, n = Math.round(20 * level) + 3; i < n; i++) {
        const cycle = 5 + 4 * hash(i + 0.7), clock = t / cycle + hash(i + 5.1), lap = Math.floor(clock), k = clock - lap, h = q => hash(i * 2.7 + q * 11.9 + (lap % 997) * 0.61);
        const z = 0.36 + 0.48 * h(5), [x, y0] = place(h, 1), r = (80 + 130 * h(6)) * (0.7 + 0.6 * k), y = (y0 ?? top(x, z)) + 30 + 150 * h(7) * (1 - Math.exp(-k * 3)) - 60 * k * k;
        if (this._visible(x, y, r * 1.7)) out.push(x, y, r * 1.7, r * 0.72, 22, 0.40 * level * beat * Math.sin(Math.PI * k) ** 0.8, h(8) * TAU, z);
      }
      for (let i = 0, n = Math.round(760 * level); i < n; i++) {
        const cycle = 2.2 + 3.0 * hash(i + 0.7), clock = t / cycle + hash(i + 5.1), lap = Math.floor(clock), k = clock - lap, h = q => hash(i * 1.37 + q * 9.3 + (lap % 997) * 0.77);
        const z = 0.34 + 0.56 * h(5), [x0, y0] = place(h, 1.15), plunge = 1 - Math.exp(-k * 5.5), r = 1.0 + 3.4 * h(6) ** 2.6;
        const x = x0 + 16 * Math.sin(t * 0.9 + i) * k + carry * cycle * k * 0.4, y = (y0 ?? top(x0, z)) + plunge * (40 + 330 * h(7) ** 1.7) * (0.5 + 0.5 * level) - k * k * (70 + r * 18);
        if (this._visible(x, y, r + 60)) out.push(x, y, r, r * (r > 3 ? 0.86 : 1), r > 3.2 ? 1 : 7, (r > 3.2 ? 0.8 : 0.58) * beat * Math.min(1, k * 9) * (1 - k) ** 0.8, i, z);
      }
      return out;
    }

    // A mouth thrown open drags the water in with it: streaks converge on the gape, torn scales glint, spent water leaves by the gills.
    _suctionVortex(t, rig, fish) {
      const out = [];
      let shown = 0;
      for (const f of fish) {
        const jaw = Math.min(1, f.jaw || 0);
        if (jaw <= 0.25 || f.id < 0 || shown > 7) continue;
        const len = ReefRenderer.drawnLength(f), [mx, my] = ReefRenderer.bodyPoint(f, 0.485, -0.028 - 0.03 * jaw), [bx, by] = ReefRenderer.bodyPoint(f, 0.20, -0.028);
        const dx = mx - bx, dy = my - by, reach = Math.min(210, 26 + len * 0.38), power = (jaw - 0.25) / 0.75, z = Math.min(1.05, f.z + 0.015);
        if (!this._visible(mx, my, reach + 160)) continue;
        shown++;
        const heading = Math.atan2(dy, dx), facing = Math.min(1, Math.hypot(dx, dy) / (0.28 * len));
        for (let i = 0; i < 12; i++) {
          const h = hash(i * 3.3 + f.id), k = fract(t * (2.1 + 0.9 * h) + h * 7), fan = ((i + 0.5) / 12 - 0.5) * (4.2 - 2.2 * facing) * (1 - 0.42 * k);
          const a = heading + fan, r = reach * 0.72 * (1 - k) ** 1.35 + 0.02 * len, size = reach * (0.055 + 0.095 * Math.sin(Math.PI * k));
          out.push(mx + Math.cos(a) * r, my + Math.sin(a) * r, size, size, 15, (0.06 + 0.11 * h) * power * Math.sin(Math.PI * k), mod(a + Math.PI + 0.35 * (1 - k) * Math.sign(fan), TAU), z);
        }
        const flakes = 3 + Math.round(3 * power);
        for (let i = 0; i < flakes; i++) {
          const h = q => hash(i * 5.9 + f.id * 1.7 + q * 3.1), k = fract(t * 0.8 + h(1)), a = heading + (h(2) - 0.5) * 3.4, r = reach * (0.10 + 0.62 * k);
          out.push(mx + Math.cos(a) * r, my + Math.sin(a) * r + 14 * k * k, 3.4 + 3.2 * h(3), 3.4 + 3.2 * h(3), 14, power * Math.sin(Math.PI * k), (t * (5 + 3 * h(4)) + i) % TAU, z);
        }
        for (const side of [-1, 1]) {
          const [gx, gy] = ReefRenderer.bodyPoint(f, 0.17, -0.02, 0.055 * side);
          for (let i = 0; i < 9; i++) {
            const h = q => hash(i * 4.1 + side * 2.3 + f.id + q * 6.7), k = fract(t * 1.7 + h(1)), back = len * 0.26 * k;
            const r = (0.8 + 1.9 * h(2) ** 2) * depthScale(f.z);
            out.push(gx - Math.cos(heading) * back + (h(3) - 0.5) * 9, gy - Math.sin(heading) * back + (h(4) - 0.5) * len * 0.05 - 12 * k, r, r, 7, 0.75 * power * (1 - k) * Math.min(1, k * 8), i, z);
          }
        }
        // Crumbs of the bait go in with the water.
        if (rig?.bait && rig.kid === f.id) for (let i = 0; i < 4; i++) {
          const k = fract(t * 2.3 + i * 0.27), h = hash(i + 9.3);
          out.push(lerp(rig.x, mx, k) + (h - 0.5) * 18 * (1 - k), lerp(rig.y, my, k) + (hash(i + 2.2) - 0.5) * 16 * (1 - k), 1.6, 1.6, 7, power * (1 - k), i, z);
        }
      }
      this._particles(out);
      return out;
    }

    // Air pressed out of the plumage: silver threads of the finest bubbles run off a penguin's wingtips and shoulders.
    _penguinWake(t, fish) {
      if (this.plumeClock === null || t < this.plumeClock || t - this.plumeClock > 1) return;
      const LATTICE = 1 / 60, from = Math.floor(this.plumeClock / LATTICE) + 1, end = Math.floor(t / LATTICE);
      const flock = Math.max(1, fish.filter(f => f.sp === "emperor_penguin").length);
      let birds = 0;
      for (const f of fish) {
        if (f.sp !== "emperor_penguin" || birds >= 9) continue;
        const len = ReefRenderer.drawnLength(f);
        if (!this._visible(f.x, f.y, len + 200)) continue;
        birds++;
        const cy = Math.cos(f.yaw), back = -cy * (16 + 26 * Math.min(1.4, f.effort || 0));
        for (let n = from; n <= end; n++) for (const side of [-1, 1]) {
          const h = k => hash((n % 99991) * 1.93 + k * 12.7 + side * 3.1 + f.id * 0.77);
          if (h(0) > (0.22 + 0.42 * Math.min(1.2, f.effort || 0)) * Math.min(1, 4 / flock) || this.plume.length >= 900) continue;      // leaves room for other bubbles
          // The tip follows the same stroke as the flipper in the vertex shader.
          const beat = (f.phase || 0) - 0.75, up = 0.08 + 0.17 * Math.sin(beat), tip = h(1) < 0.72;
          const [x, y] = tip ? ReefRenderer.bodyPoint(f, 0.02 + 0.05 * h(2), up * 0.9, side * (0.20 + 0.03 * h(3))) : ReefRenderer.bodyPoint(f, 0.05 - 0.40 * h(2), 0.05 + 0.04 * h(3), side * 0.05);
          this.plume.push({ x, y, seed: n % 997, t0: n * LATTICE, z: Math.min(1.05, f.z + 0.01), r: (0.55 + 1.15 * h(4) ** 2.2) * depthScale(f.z), life: 0.9 + 1.5 * h(5), down: 8 * (h(6) - 0.5), vx: back });
        }
      }
    }

    _ambient(t, foods) {
      const out = [];
      const add = (x, y, r, kind, alpha, seed, depth) => { if (this._visible(x, y, r)) out.push(x, y, r, r, kind, alpha, seed, depth); };

      // Marine snow; one in ten is close to the lens and out of focus.
      const bio = this.look.bio;
      const place = HABITATS[this.habitat], motes = Math.round(620 * place.snow);
      for (let i = 0; i < motes; i++) {
        const a = hash(i), b = hash(i + 700.5), c = hash(i + 1400.25), near = i % 10 === 0;
        const x = mod(a * 4400 + t * ((b - 0.5) * 13 + this.flow * (1.0 + 0.8 * c)) + 22 * Math.sin(t * 0.19 + a * 40), 4400);
        const y = mod(b * 1920 + t * (3 + c * 8) + 9 * Math.sin(t * 0.33 + c * 30), 1920);
        if (y < this.surfaceAt(x) + 8) continue;
        const twinkle = 0.7 + 0.3 * Math.sin(t * (0.5 + a) + b * 50);
        if (near) add(x, y, 7 + c * 11, 0, 0.055 * twinkle, a, 1);
        else add(x, y, 1.3 + c * c * 2.6 + bio * 1.4, 0, (0.16 + 0.34 * a + bio * 0.35) * twinkle, a, b);
      }

      // Trains of bubbles; larger ones rise faster and swell as the pressure drops.
      this.vents.forEach((vent, vi) => {
        const top = Math.max(this.surfaceAt(vent.x), this.screens.find(s => vent.x >= s.x && vent.x < s.x + s.w)?.orient === "portrait" ? 30 : 520);
        for (let i = 0; i < 34; i++) {
          const train = Math.floor(i / 6), seed = vi * 50 + i;
          const r = 2.0 + 6.2 * hash(seed + 9.1) ** 2;
          const speed = 74 + r * 9;
          const life = (vent.y - top) / speed;
          const cycle = life + 5;
          const clock = t + hash(vi * 7 + train) * 23 + (i % 6) * 0.23;
          const age = mod(clock, cycle);
          if (age > life || hash(Math.floor(clock / cycle) * 3.7 + seed) < 0.34) continue;
          const rise = age * speed;
          const wob = Math.min(1, age * 0.8) * (3 + r * 0.9);
          const x = vent.x + (hash(seed + 3.3) - 0.5) * 34 + wob * Math.sin(age * (4.6 - r * 0.22) + seed) + rise * 0.02
            + this.flow * 1.1 * (age - 0.6 * (1 - Math.exp(-age / 0.6)));
          const fade = Math.min(1, age * 4) * Math.min(1, (life - age) * 2.5);
          add(x, vent.y - rise, r * (1 + rise / 2600), 1, fade, seed, 1.1);
        }
      });

      // Foam driven under by the waves that break on the rocks; it hangs, then drifts back up.
      this.surf.forEach((s, si) => {
        for (let i = 0; i < 90; i++) {
          const seed = si * 200 + i, cycle = 3.4 + 3.2 * hash(seed + 0.7);
          const clock = t / cycle + hash(seed + 5.1), lap = Math.floor(clock), k = clock - lap;
          const a = hash(seed + lap * 1.37), b = hash(seed + lap * 2.11 + 40);
          const plunge = 1 - Math.exp(-k * 5);
          const x = s.x + (a - 0.5) * 2 * s.r + 14 * Math.sin(t * 0.8 + seed) * k + this.flow * 1.3 * cycle * k * k;
          const y = s.y - s.r * 0.55 + plunge * (0.35 + b) * s.r * 1.3 - k * k * 80;
          add(x, y, 1.0 + 1.9 * hash(seed + 8.8), 7, 0.36 * Math.min(1, k * 8) * (1 - k), seed, 1.1);
        }
      });

      for (const [id, x, y, floats, heading] of foods) {
        if (floats >= 10) {                    // the raised tank: 10 + pellet, krill, live fish, squid
          const kind = floats - 10, spin = (hash(id + 0.5) * TAU + t * (hash(id + 3) - 0.5) * 2.2) % TAU;
          if (kind === 0) add(x, y, 4.6 + 1.6 * hash(id), 2, 1, id % 31, 0.9);
          else if (kind === 1) add(x, y, 6.6 + 3.0 * hash(id), 6, 0.95, spin, 0.9);
          else if (kind === 2) { if (this._visible(x, y, 24)) out.push(x, y, 21 + 6 * hash(id), 10 + 3 * hash(id), 12, 1, (t * (16 + 6 * hash(id)) + id) % TAU, heading < 0 ? 0 : 1); }
          else add(x, y, 13 + 5 * hash(id), 13, 0.95, spin, 0.9);
        } else if (place.food === "insect") {
          const spin = floats ? t * 1.7 + id : (hash(id + 0.5) * TAU + t * (hash(id + 3) - 0.5) * 2.4) % TAU;
          add(x, y, (floats ? 8.2 : 6.6) + 2.0 * hash(id), 8, 0.95, spin, floats ? 1 : 0);
        } else if (place.food === "krill") add(x, y, 5.2 + 2.6 * hash(id), 6, 0.95, (hash(id + 0.5) * TAU + t * (hash(id + 3) - 0.5) * 3.2) % TAU, 0.9);
        else add(x, y, 3.6 + 1.7 * hash(id), 2, 1, id % 31, 0.9);
      }
      return out;
    }

    // The wall of air at the back of picard. Bubbles released before the pump stopped still finish their way up.
    _curtain(t) {
      const out = [], c = HABITATS[this.habitat].curtain, home = c && this.layout?.[c.screen];
      if (!home || !this.tank) return out;
      for (let i = 0; i < 1150; i++) {
        const r = 1.7 + 7.2 * hash(i + 0.31) ** 3.2, speed = 118 + r * 15, life = (c.foot - c.top) / speed + 0.4 * hash(i + 9.7);
        const clock = t / life + hash(i + 4.4), lap = Math.floor(clock), age = (clock - lap) * life, born = t - age;
        if (this.air.on ? born < this.air.since : born >= this.air.since) continue;
        const h = k => hash(i * 1.31 + k * 9.1 + (lap % 997) * 0.71);
        const rise = age * speed, k = rise / (c.foot - c.top);
        const jet = Math.round(h(1) * 17) / 17;                 // holes of the air pipe
        const lean = 26 * Math.sin(t * 0.31 + k * 2.6) * k + 60 * (h(2) - 0.5) * k;
        const x = home.x + lerp(c.x0, c.x1, jet) + 12 * (h(3) - 0.5) + lean + (2 + r) * Math.sin(age * (6.4 - r * 0.45) + i);
        const size = r * (1 + 0.35 * k), y = c.foot + 26 * Math.sin(jet * 5) - rise;
        if (!this._visible(x, y, size)) continue;
        const fade = Math.min(1, age * 6) * Math.min(1, (life - age) * 2.2);
        out.push(x, y, size, size * (r > 3.4 ? 0.84 : 1), r > 3.6 ? 1 : 7, fade * (r > 3.6 ? 1 : 0.62), i, 0.7);
      }
      return out;
    }

    // Fresh water rushing in: for some seconds bubbles sweep up through all three monitors.
    _surge(t, tank) {
      const out = [], age = tank?.surge;
      if (this.habitat !== "amazon" || age === undefined || age === null || age > 6.5) return out;
      for (let i = 0; i < 1500; i++) {
        const born = 2.6 * hash(i + 0.9) ** 1.4, a = age - born;
        if (a < 0) continue;
        const r = 1.6 + 7.5 * hash(i + 2.2) ** 3, x0 = hash(i + 5.6) * 4400, foot = this._sandY(x0, 0.5 + 0.5 * hash(i + 7.1)) + 30;
        const y = foot - (230 + r * 26) * a - 60 * a * a, life = 3.6;
        if (a > life) continue;
        const x = x0 + 60 * Math.sin(a * 1.7 + x0 * 0.004) * a * 0.6 + (3 + r) * Math.sin(a * (8 - r * 0.5) + i);
        if (!this._visible(x, y, r)) continue;
        out.push(x, y, r, r * (r > 4 ? 0.86 : 1), r > 2.8 ? 1 : 7, Math.min(1, a * 5) * Math.min(1, (life - a) * 1.4) * (r > 2.8 ? 0.95 : 0.6), i, 1.1);
      }
      return out;
    }

    // Tiny bubbles peel off a whale's flukes and flippers and hang in its wake.
    _wake(t, fish) {
      const whale = fish.find(f => f.sp === "blue_whale");
      if (!whale || this.plumeClock === null || t < this.plumeClock || t - this.plumeClock > 1) return;
      const len = ReefRenderer.drawnLength(whale), c = Math.cos(whale.yaw), LATTICE = 1 / 60;
      for (let n = Math.floor(this.plumeClock / LATTICE) + 1, end = Math.floor(t / LATTICE); n <= end; n++) {
        const h = k => hash((n % 99991) * 1.71 + k * 13.3), tail = h(0) < 0.6;
        const u = tail ? -0.50 - 0.05 * h(1) : 0.10 + 0.14 * h(1), v = tail ? 0.075 + 0.05 * h(2) : 0.10 + 0.03 * h(2);
        if (this.plume.length < 1200) this.plume.push({ x: whale.x + c * u * len, y: whale.y + v * len, seed: n % 997, t0: n * LATTICE, r: (0.9 + 1.5 * h(3) ** 2) * depthScale(whale.z), life: 2.2 + 2.6 * h(4), down: 16 * h(5), vx: c * 34, z: whale.z });
      }
    }

    // The finest bubbles slip off the tips of the mermaid's flukes, most of them while the blade is moving fastest.
    // Where the tips are follows from the same wave as in the vertex shader.
    _mermaidWake(t, fish) {
      const m = fish.find(f => f.sp === "mermaid");
      if (!m || this.plumeClock === null || t < this.plumeClock || t - this.plumeClock > 1) return;
      const len = ReefRenderer.drawnLength(m), LATTICE = 1 / 60, [, sweep, waves] = SPECIES.mermaid.amp;
      const cy = Math.cos(m.yaw), sy = Math.sin(m.yaw), cp = Math.cos(m.pitch), sp = Math.sin(m.pitch);
      for (let n = Math.floor(this.plumeClock / LATTICE) + 1, end = Math.floor(t / LATTICE); n <= end; n++) {
        const h = k => hash((n % 99991) * 2.17 + k * 11.9);
        const beat = m.phase - (t - n * LATTICE) * TAU * SPECIES.mermaid.beat * m.effort, rush = Math.abs(Math.cos(waves - beat));
        if (h(0) > (0.10 + 0.42 * rush * rush) * Math.min(1, m.effort) * (1 - (m.puff || 0))) continue;
        const x = -0.56 + 0.05 * h(1), y = 0.012 + sweep * Math.min(1.1, 0.3 + 0.7 * m.effort) * Math.sin(waves - beat);
        const z = (h(2) < 0.5 ? -1 : 1) * (0.045 + 0.040 * h(3)) + m.bend * 0.32, fx = x * cp - y * sp;
        const tilt = 0.10 + Math.max(-0.16, Math.min(0.16, (m.y - 1000) / 4200)), depth = fx * sy + z * cy;
        if (this.plume.length < 1200) this.plume.push({
          x: m.x + (fx * cy - z * sy) * len, y: m.y - (x * sp + y * cp - depth * tilt) * len, seed: n % 997, t0: n * LATTICE,
          z: m.z, r: (0.6 + 1.2 * h(4) ** 2.4) * depthScale(m.z), life: 1.5 + 2.1 * h(5), down: 10 * (h(6) - 0.5) - 14 * Math.cos(waves - beat), vx: -cy * 10 + 12 * (h(7) - 0.5),
        });
      }
    }

    // Soft streams of fine bubbles trail off a swimming polar bear's paddling paws and fur.
    _bearWake(t, fish) {
      const bear = fish.find(f => f.sp === "polar_bear");
      if (!bear || this.plumeClock === null || t < this.plumeClock || t - this.plumeClock > 1) return;
      const len = ReefRenderer.drawnLength(bear), c = Math.cos(bear.yaw), LATTICE = 1 / 45;
      for (let n = Math.floor(this.plumeClock / LATTICE) + 1, end = Math.floor(t / LATTICE); n <= end; n++) {
        const h = k => hash((n % 99991) * 2.53 + k * 14.1);
        if (h(0) > 0.45 + 0.35 * Math.min(1, bear.effort)) continue;
        const frontPaw = h(1) < 0.65;
        const u = frontPaw ? 0.08 + 0.16 * h(2) : -0.38 + 0.14 * h(2);
        const v = frontPaw ? 0.12 + 0.07 * h(3) : 0.10 + 0.06 * h(3);
        if (this.plume.length < 1200) this.plume.push({
          x: bear.x + c * u * len, y: bear.y + v * len, seed: n % 997, t0: n * LATTICE,
          z: bear.z, r: (0.7 + 1.3 * h(4) ** 2.2) * depthScale(bear.z), life: 1.6 + 2.2 * h(5),
          down: 10 + 18 * h(6), vx: -c * (18 + 24 * h(7)),
        });
      }
    }

    // A mosasaur leaves a few bubbles when it cruises, and a boiling trail when it charges.
    _chase(t, fish) {
      const m = fish.find(f => f.sp === "mosasaurus");
      if (!m || this.plumeClock === null || t < this.plumeClock || t - this.plumeClock > 1) return;
      const len = ReefRenderer.drawnLength(m), LATTICE = 1 / 60, rage = m.frenzy || 0, each = 1 + Math.round(5 * rage);
      const fx = Math.cos(m.yaw) * Math.cos(m.pitch), fy = -Math.sin(m.pitch);
      for (let n = Math.floor(this.plumeClock / LATTICE) + 1, end = Math.floor(t / LATTICE); n <= end; n++) for (let i = 0; i < each; i++) {
        const h = k => hash((n % 99991) * 1.71 + k * 13.3 + i * 5.9);
        if (rage < 0.1 && h(9) < 0.65) continue;
        const u = h(0) < 0.55 ? -0.46 - 0.10 * h(1) : h(0) < 0.8 ? 0.02 + 0.14 * h(1) : 0.30 + 0.12 * h(1), off = (h(2) - 0.42) * (0.10 + 0.05 * rage);
        if (this.plume.length < 1200) this.plume.push({ x: m.x + (fx * u - fy * off) * len, y: m.y + (fy * u + Math.abs(fx) * off) * len, seed: n % 997 + i, t0: n * LATTICE,
          z: m.z, r: (0.9 + (1.5 + 3.6 * rage) * h(3) ** 2) * depthScale(m.z), life: 1.6 + 2.0 * h(4), down: 16 * h(5) + 60 * rage * (h(6) - 0.4), vx: Math.cos(m.yaw) * (34 + 60 * rage * h(7)) });
      }
    }

    // Rings of the strike and of struggling prey, spreading over the surface as seen from below.
    _shock(t, bursts) {
      this.shocks = (this.shocks || []).filter(s => t - s.t0 < s.life && t >= s.t0 - 0.5);
      for (const b of bursts) {
        if (b.kind === "mosasaurus_strike") for (let i = 0; i < 4; i++) this.shocks.push({ x: b.x, y: b.y + 6, t0: b.t + i * 0.17, life: 1.9, reach: 760 - i * 110, alpha: 0.66 - i * 0.11 });
        else if (b.kind === "mosasaurus_prey") this.shocks.push({ x: b.x, y: b.y - 6, t0: b.t, life: 1.5, reach: b.big ? 210 : 120, alpha: b.big ? 0.62 : 0.42 });
      }
      const out = [];
      for (const s of this.shocks) {
        const k = (t - s.t0) / s.life;
        if (k <= 0) continue;
        const r = 20 + s.reach * k ** 0.62;
        if (this._visible(s.x, s.y, r)) out.push(s.x, s.y, r, r * 0.24, 9, s.alpha * (1 - k) ** 1.4 * Math.min(1, k * 12), 0, 0.9);
      }
      return out;
    }

    // What a river carries: threads of aerated water, sunlit specks, scraps of leaf and the froth of the
    // waterfall. Each is a function of the shared clock in world coordinates, so it leaves one monitor
    // exactly where it enters the next. Half of it passes behind the fish, half in front.
    _current(t, front) {
      const w = WATER[this.habitat], out = [];
      if (!this.flow || !w.streaks) return out;
      const dir = this.flowDir, speed = Math.abs(this.flow), SPAN = 5000, MARGIN = 300;
      // Standing meanders of the stream; everything follows the same lines.
      const meander = (x, y) => 24 * Math.sin(x * 0.0043 + y * 0.0021 + 0.9) + 10 * Math.sin(x * 0.0117 - y * 0.0034);
      const bow = (x, y) => 24 * 0.0043 * Math.cos(x * 0.0043 + y * 0.0021 + 0.9) + 10 * 0.0117 * Math.cos(x * 0.0117 - y * 0.0034);
      const add = (x, y, rx, ry, kind, alpha, seed, extra) => {
        if (!this._visible(x, y, rx)) return;
        const room = y - this.surfaceAt(x) - 6;       // fades out just under the film
        if (room > 0) out.push(x, y, rx, ry, kind, alpha * Math.min(1, room / 50), seed, extra);
      };
      const carried = (i, salt, pace) => {
        const raw = hash(i * 1.7 + salt) * SPAN + dir * pace * t, lap = Math.floor(raw / SPAN);
        return [raw - lap * SPAN - MARGIN, hash(i * 2.3 + salt + (lap % 997) * 0.61)];
      };
      const half = front ? 0 : 1;

      for (let i = half; i < w.streaks; i += 2) {
        const depth = hash(i + 31.7), wide = i % 6 < 2;
        const [x, b] = carried(i, 11.3, speed * (2.5 - 1.1 * depth));
        const y0 = 190 + (b * 0.65 + depth * 0.35) * 1450, y = y0 + meander(x, y0);
        const breath = 0.55 + 0.45 * Math.sin(t * (0.7 + depth) + i * 2.4);
        const rx = (wide ? 170 : 85) + 110 * hash(i + 5.5);
        const open = 1 - 0.8 * Math.min(1, Math.max(0, (y - 930) / 260));      // a pale thread across dark stone looks like a scratch
        add(x, y, rx, wide ? 20 + 14 * depth : 6 + 5 * depth, 10, (wide ? 0.30 : 0.56) * breath * open, i * 1.9, Math.max(-0.5, Math.min(0.5, bow(x, y0) * 3)));
      }
      for (let i = half; i < w.specks; i += 2) {
        const c = hash(i + 77.1), pace = speed * (2.2 - 1.0 * c);
        const [x, b] = carried(i, 53.9, pace);
        const y0 = 190 + b * 1500, y = y0 + meander(x, y0) + 5 * Math.sin(t * 2.1 + i);
        if (i % 13 < 2) add(x, y, 4.5 + 4 * c, 4.5 + 4 * c, 11, 0.85, (t * (0.9 + c) + i) % (TAU * 10), c);
        else add(x, y, 7 + 8 * c, 1.7 + 1.1 * c, 0, 0.60 + 0.35 * Math.sin(t * (1.3 + c) + i * 3.1), c, 1);     // drawn out by their speed
      }

      // Froth: driven down by the falls, tumbling, then taken along by the current until it dissolves.
      const source = this.layout.picard;
      if (!source) return out;
      const falls = w.falls[0] > 0;
      for (let i = half; i < w.froth; i += 2) {
        const life = 5 + 38 * hash(i + 3.9) ** 2.2, clock = t / life + hash(i + 17.3), lap = Math.floor(clock), age = (clock - lap) * life;
        const h = k => hash(i * 1.93 + k * 13.7 + (lap % 997) * 0.77);
        const pace = speed * (1.5 + 0.8 * h(1)), slack = 1.4 + h(2);
        const x0 = source.x + (falls ? 640 + 440 * h(3) : 1240 * h(3)), y0 = falls ? 470 + 330 * h(4) : 260 + 900 * h(4);
        const x = x0 + dir * pace * (age - slack * (1 - Math.exp(-age / slack)));
        const fury = falls ? Math.exp(-age * 0.55) : 0.15;
        const r = 1.2 + 3.8 * h(5) ** 3;
        const y = y0 + (falls ? (170 + 560 * h(6)) * (1 - Math.exp(-age * 1.25)) : 0) + meander(x, y0) - meander(x0, y0)
          - age * (2 + r * 2.4) + fury * 24 * Math.sin(age * (5 + 3 * h(7)) + i);
        const fade = Math.min(1, age * 3) * Math.min(1, (life - age) * 0.7);
        add(x + fury * 20 * Math.cos(age * 6 + i), y, r, r * (r > 2.6 ? 0.88 : 1), r > 2.6 ? 1 : 7, fade * (r > 2.6 ? 0.95 : 0.80), i, 0.9);
      }
      return out;
    }

    // ---------------------------------------------------------------- fishing
    // Slack line bows with the current; past half tension it straightens and starts to sing.
    _line(rig, t) {
      this.sinker = this.floats = null;
      const N = 56, x0 = rig.tx, y0 = rig.ty - 6, [x1, y1] = rig.exit || [rig.x, rig.y];      // a swallowed hook: the line leaves by the mouth
      const dx = x1 - x0, dy = y1 - y0, len = Math.hypot(dx, dy);
      if (len < 4) return;
      const k = Math.min(1, Math.max(0, (rig.ten - 0.5) / 0.3)), slack = 1 - k * k * (3 - 2 * k);
      const fly = rig.lure === "dry_fly" || rig.lure === "streamer_fly", dry = rig.lure === "dry_fly";
      const broke = rig.st === "BROKE_OFF" && !fly;      // a fly line comes back whole
      // On the water a dry line drops from the rod and then lies along the film, all the way to the fly.
      const lie = dry && rig.bait && !rig.played && rig.st !== "BROKE_OFF" && rig.st !== "LANDED" ? 1 : 0;
      const free = broke ? Math.min(1, rig.age * 5) : 0;
      const bow = slack * Math.min(90, len * 0.085) * (0.75 + 0.35 * Math.sin(t * 0.63)) * (1 - free);
      const sing = (1 - slack) * 1.7;
      const px = [], py = [];
      for (let i = 0; i <= N; i++) {
        const s = i / N, belly = Math.sin(Math.PI * s);
        let off = bow * belly * (0.72 + 0.56 * s) + slack * 3.0 * Math.sin(s * 9 - t * 1.4) * belly;
        off += sing * belly * Math.sin(t * 91 + s * 3) + sing * 0.6 * Math.sin(TAU * 1.5 * s) * Math.sin(t * 143);
        // A severed line whips: loose coils run up it from the broken end.
        off += free * Math.exp(-rig.age * 0.8) * 34 * s * s * Math.sin(s * 15 - rig.age * 13);
        if (lie) {
          const drop = 1 - (1 - s) ** 4;
          px.push(x0 + dx * (0.35 * s + 0.65 * s * s) + 5 * belly * Math.sin(s * 11 - t * 0.9));
          py.push(y0 + dy * drop + belly * (2.6 * Math.sin(s * 17 + t * 2.1) + 1.4 * Math.sin(s * 31 - t * 2.9)));
          continue;
        }
        px.push(x0 + dx * s + off * dy / len);
        py.push(y0 + dy * s - off * dx / len * 0.6);
      }
      // A float rides where the line passes through the film; when it is pulled under, that place goes down with it.
      if (rig.lure === "fukase") {
        const fy = Number.isFinite(rig.fy) && rig.fy > 0 ? rig.fy : rig.ty;
        let i = 1;
        while (i < N - 2 && py[i] < fy) i++;
        const s = Math.min(1, Math.max(0, (fy - py[i - 1]) / (py[i] - py[i - 1] || 1)));
        this.floats = [lerp(px[i - 1], px[i], s), fy];
      }
      // About 1.9 physical pixels wide at any display scale.
      const fine = Math.max(0.95, 1.25 * this.view.w / this.canvas.width);
      const cord = dry ? 0.42 : 0.60;          // the rest is leader and tippet
      const alpha = broke ? Math.max(0, 1 - rig.age / 2.3) : 1, load = 1 - slack;
      this._ribbon(px, py, 0, N, t, { alpha, load, cord: fly ? cord : 0, z: this._before(rig), half: s => !fly ? fine : fine * lerp(2.1, 0.72, Math.min(1, Math.max(0, (s - cord + 0.10) / 0.30))) });
      // The sinker rides on the line a fixed way above the hook, also where the line is slack and curls.
      const above = LEADER[rig.lure] || LEADER.aoriika;
      let e = N, left = above.length;
      while (e > 1) {
        const piece = Math.hypot(px[e] - px[e - 1], py[e] - py[e - 1]);
        if (piece >= left) break;
        left -= piece;
        e--;
      }
      const share = Math.min(1, left / (Math.hypot(px[e] - px[e - 1], py[e] - py[e - 1]) || 1));
      this.sinker = [lerp(px[e], px[e - 1], share), lerp(py[e], py[e - 1], share)];
      if (above.tint) {      // wire or fluorocarbon between sinker and hook
        const lx = [this.sinker[0], ...px.slice(e)], ly = [this.sinker[1], ...py.slice(e)];
        this._ribbon(lx, ly, 0, lx.length - 1, t, { alpha, load, cord: 0, z: Math.min(1.05, this._before(rig) + 0.004), half: () => fine * above.width, tint: above.tint });
      }
    }

    // Draws the polyline from..to as a ribbon; half gives half its width at each share of the way.
    _ribbon(px, py, from, to, t, { alpha, load, cord, z, half, tint }) {
      const gl = this.gl, prog = this.programs.line, n = to - from + 1;
      if (n < 2) return;
      const data = new Float32Array(n * 8);
      let q = 0, run = 0;
      for (let i = from; i <= to; i++) {
        const a = Math.max(from, i - 1), b = Math.min(to, i + 1), w = half((i - from) / (to - from));
        const tx = px[b] - px[a], ty = py[b] - py[a], tl = Math.hypot(tx, ty) || 1;
        if (i > from) run += Math.hypot(px[i] - px[i - 1], py[i] - py[i - 1]);
        for (const side of [-1, 1]) {
          data[q++] = px[i] - ty / tl * w * side;
          data[q++] = py[i] + tx / tl * w * side;
          data[q++] = side;
          data[q++] = run;
        }
      }
      this._use(prog);
      gl.uniform1f(prog.u.uAlpha, alpha);
      gl.uniform1f(prog.u.uTaut, load);
      gl.uniform2f(prog.u.uFly, 1 / Math.max(1, run), cord);
      gl.uniform1f(prog.u.uShine, phase(t, 1.1 + 5 * load));
      gl.uniform1f(prog.u.uLineZ, z);
      gl.uniform4fv(prog.u.uTint, tint || [0, 0, 0, 0]);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.lineBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
      this._attribute(prog.a.aPoint, 4, 0, 0);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, n * 2);
      this._release(prog);
    }

    // Depth at which the line and its hook are drawn: in front of the flank they are fixed to, unless that flank is turned away.
    _before(rig) {
      if (!rig.body || rig.bait) return rig.z;
      return Math.min(1.06, rig.z + (rig.away ? 0 : 0.012 + 0.00008 * rig.body.len));
    }

    // The hardware on the line. Squid, horse mackerel and flies are bodies of their own; everything else is drawn here.
    _tackle(rig, t) {
      const out = [], z = this._before(rig), near = Math.min(1.07, z + 0.012), g = depthScale(z) / 1.1, held = !rig.bait;
      const wet = rig.st === "DROPPING" || rig.st === "DANGLING" || rig.st === "STRIKE" || (rig.bait && rig.st !== "BROKE_OFF" && rig.st !== "LANDED");
      if (rig.lure === "dry_fly") out.push(...this._rings(rig, t));
      if (rig.st === "BROKE_OFF" || (rig.st === "HOOK_OUT" && held)) return out;
      const [sx, sy] = this.sinker || [rig.x, rig.y - 27], panic = rig.panic || 0;
      const glint = 0.45 + 0.55 * Math.max(0, Math.sin(t * 5.3)) ** 3;
      // Along the line, away from the bait: the way a hook is pulled.
      const pull = Math.atan2(sy - rig.y, sx - rig.x);

      if (rig.lure === "aoriika") {
        out.push(sx, sy, 4.6, 6.4, 4, 1, 0, z, rig.x, rig.y - 1, 11, 11, 5, glint * (held ? 0.55 : 0.95), 0, near);
      } else if (rig.lure === "fukase") {
        if (this.floats && rig.st !== "LANDED") {
          const [fx, fy] = this.floats, tilt = 0.10 * Math.sin(t * 1.9) + 0.05 * Math.sin(t * 3.7), film = rig.film ?? rig.ty, sunk = Math.max(0, fy - film);
          for (let n = Math.floor(t / 0.9); n * 0.9 > t - 2.4 && wet && sunk < 24; n--) {      // rings spread over the film each time it bobs
            const k = (t - n * 0.9) / 2.4, r = 20 + 74 * k ** 0.7;
            out.push(fx, film + 3, r, r * 0.25, 9, 0.62 * (1 - k) ** 1.3 * Math.min(1, k * 9), n, z);
          }
          out.push(fx, fy + 1.6 * Math.sin(t * 2.6), 19, 23, 16, 1, mod(tilt, TAU), near);
        }
        out.push(sx, sy, 3.3, 3.3, 4, 1, 0, z);
        if (!held) {
          const sway = 0.35 * Math.sin(t * 1.7) + 0.5 * panic * Math.sin(t * 23);
          out.push(rig.x, rig.y + 4, 9 * g, 9 * g, 19, 0.95, mod(Math.PI / 2 + sway * 0.4, TAU), z, rig.x + 1, rig.y + 7, 15 * g, 15 * g, 6, 1, mod(0.9 + sway, TAU), near);
        }
      } else if (rig.lure === "live_aji") {
        out.push(sx, sy, 7.5, 7.5, 24, 1, mod(pull, TAU), z);
        if (!held) {
          out.push(rig.x, rig.y - 2, 8 * g, 8 * g, 19, 0.9, mod(pull + Math.PI, TAU), near);
          if (panic > 0.2) for (let i = 0; i < 4; i++) {      // its flank flashes with every beat of a tail that wants away
            const beat = Math.max(0, Math.sin(t * (21 + 3 * i) + i * 2)) ** 6 * Math.min(1, (panic - 0.2) * 2.2);
            if (beat > 0.05) out.push(rig.x - 8 + 22 * i * Math.cos(t * 3 + i), rig.y + (hash(i + 0.4) - 0.5) * 26, 9 + 9 * beat, 9 + 9 * beat, 5, beat, 0, near);
          }
        }
      } else if (rig.lure === "metal_jig") {
        // Jerked, it shoots up head first; let go, it falls flat and flutters like a dying fish.
        const jerk = held ? 1 : Math.min(1, Math.max(0, ((rig.ten || 0) - 0.22) / 0.34)), flat = rig.x >= rig.tx ? 0.30 : Math.PI - 0.30;
        const hang = held ? Math.PI / 2 + 0.30 * Math.sin(t * 4.3) : lerp(flat + 0.55 * Math.sin(t * 6.1), Math.PI / 2 + 0.28 * Math.sin(t * 9.0), jerk);
        const r = 37 * g, spin = Math.floor(mod(t * (held ? 14 : 44 + 30 * jerk), 64));
        out.push(rig.x + Math.cos(hang) * r * 0.92, rig.y + Math.sin(hang) * r * 0.92, r, r, 17, 1, mod(hang, TAU) + TAU * spin, near);
        out.push(sx, sy, 6, 6, 24, 0.9, mod(pull, TAU), z);
      } else if (rig.lure === "ishidai_rig") {
        out.push(sx, sy + 9, 9, 13, 23, 1, 0, z);
        if (!held) {
          const r = 33 * g, roll = 0.16 * Math.sin(t * 1.1) + (rig.st === "DROPPING" ? t * 1.6 : 0) + 0.3 * panic * Math.sin(t * 17);
          out.push(rig.x, rig.y + r * 0.30, r, r, 18, 1, mod(roll, TAU), near);
        }
      }
      if (held && rig.body && rig.hook !== "swallow") {      // the hook, home in the jaw: its bend catches the light
        const r = 8.5 * g;
        out.push(rig.x, rig.y, r, r, 19, 0.95, mod(pull + Math.PI, TAU), near, rig.x, rig.y, 9, 9, 5, 0.55 * glint, 0, near);
      }
      return out;
    }

    // Small rings run out from a floating fly; they travel with the water, and so with the fly.
    _rings(rig, t) {
      const out = [];
      if (rig.played && Math.abs(rig.y - this.surfaceAt(rig.x)) > 60) return out;      // sent below the film
      if (!rig.bait || (rig.st !== "DROPPING" && rig.st !== "DANGLING" && rig.st !== "STRIKE")) return out;
      const landed = t - rig.age + 0.3 - (rig.st === "DROPPING" ? 0 : 10);
      const every = 0.85, life = 2.3;
      for (let n = Math.floor(t / every); n * every > t - life; n--) {
        const born = n * every, k = (t - born) / life;
        if (born < landed) continue;
        const r = 14 + 70 * k ** 0.7;
        out.push(rig.x + (rig.tx < rig.x ? 17 : -17), rig.y + 6, r, r * 0.27, 9, 0.50 * (1 - k) ** 1.3 * Math.min(1, k * 9), n, rig.z);
      }
      return out;
    }

    // Bubbles born from the action. They are seeded by a fixed time lattice, and each one's path is a
    // function of its birth, so two monitors showing the same spot show the same bubbles.
    _stir(t, rig, bursts) {
      const born = (x, y, seed, o) => {
        if (this.plume.length < 1200) this.plume.push({ x, y, seed, t0: o.t0 ?? t, r: o.r, life: o.life, down: o.down || 0, vx: o.vx || 0, scale: o.scale });
      };
      if (this.plumeClock === null || t < this.plumeClock || t - this.plumeClock > 1) this.plumeClock = t;
      const rates = { DROPPING: 38, DANGLING: 7, STRIKE: 300, FIGHTING: 270, LANDED: 210, BROKE_OFF: 70, HOOK_OUT: 90 };
      const flyRates = { DROPPING: 12, DANGLING: 0, STRIKE: 230, FIGHTING: 130, LANDED: 26, BROKE_OFF: 40, HOOK_OUT: 60 };
      if (rig && rig.lure !== "aoriika") Object.assign(rates, flyRates);
      const rate = rig ? (rates[rig.st] || 0) * (rig.st === "BROKE_OFF" || rig.st === "HOOK_OUT" ? Math.exp(-rig.age * 1.6) : 1) : 0;
      const LATTICE = 1 / 300;
      for (let n = Math.floor(this.plumeClock / LATTICE) + 1, end = Math.floor(t / LATTICE); n <= end; n++) {
        const h = k => hash((n % 99991) * 1.13 + k * 17.7);
        if (h(0) > rate * LATTICE) continue;
        const t0 = n * LATTICE, body = rig.body;
        if (rig.bait || !body) born(rig.x + (h(1) - 0.5) * 16, rig.y - 14 - h(2) * 22, n % 997, { t0, r: 0.9 + 1.9 * h(3) ** 2, life: 1.3 + 1.6 * h(4) });
        else {
          // Along the thrashing body, thickest at the gills and the tail.
          const u = h(1) < 0.45 ? 0.16 + 0.16 * h(2) : (h(2) - 0.52) * 0.95;
          const c = Math.cos(body.yaw);
          born(body.x + c * u * body.len, body.y + (h(3) - 0.5) * body.len * 0.32, n % 997,
            { t0, r: 1.1 + 5.2 * h(4) ** 3, life: 1.1 + 2.3 * h(5), vx: (h(6) - 0.5) * 90, down: (h(7) - 0.3) * 30 });
        }
      }
      this.plumeClock = t;
      for (const b of bursts) {
        // A rise breaks the surface; a take in midwater only stirs it.
        if (b.kind === "water_change" || b.kind === "feeding_show" || b.kind === "drag_run") continue;
        if (b.kind === "predation" || b.kind === "hook_out") { this._breathe({ ...b, kind: "frenzy" }, born); continue; }
        if (b.kind === "gulp" || b.kind === "puff" || b.kind === "frenzy") { this._breathe(b, born); continue; }
        if (b.kind === "mosasaurus_strike" || b.kind === "mosasaurus_prey") { this._breach(b, born); continue; }
        const rise = b.kind === "fly_take" && !b.big, splash = b.kind === "splash" || rise;
        const n = rise ? 150 : splash ? 110 : b.kind === "strike" || b.kind === "fly_take" ? 90 : b.kind === "fly_cast" ? 9 : 30;
        for (let i = 0; i < n; i++) {
          const h = k => hash(i * 3.71 + k * 11.3 + (b.t * 7.7) % 1000);
          if (splash) born(b.x + (h(1) - 0.5) * 150 * h(2), b.y + 4 + h(3) * 14, i, { r: 1.2 + 4.6 * h(4) ** 2, life: 1.0 + 2.2 * h(5), down: 40 + 210 * h(6) ** 1.6, vx: (h(7) - 0.5) * 70 });
          else born(b.x + (h(1) - 0.5) * 70, b.y + (h(2) - 0.5) * 60, i, { r: 1.1 + 4.8 * h(3) ** 2, life: 0.9 + 1.8 * h(4), vx: (h(5) - 0.5) * 230, down: (h(6) - 0.5) * 90 });
        }
      }
      const out = [];
      this.plume = this.plume.filter(p => t - p.t0 < p.life && t >= p.t0 - 0.5);
      for (const p of this.plume) {
        const age = Math.max(0, t - p.t0), ease = 1 - Math.exp(-age * 3.2);
        if (p.scale !== undefined) {           // a scale tumbles away and sinks
          const x = p.x + p.vx * ease * 0.6 + 7 * Math.sin(age * 4 + p.seed), y = p.y + p.down * ease * 0.6 + 22 * age;
          if (this._visible(x, y, p.r)) out.push(x, y, p.r, p.r, p.scale ? 14.4 : 14, Math.min(1, (p.life - age) * 1.8), (age * (5 + p.seed % 5) + p.seed) % TAU, p.z ?? 1.05);
          continue;
        }
        const rise = (46 + p.r * 17) * Math.max(0, age - 0.18 * (1 - Math.exp(-age * 5)));
        const x = p.x + p.vx * ease * 0.45 + this.flow * 0.8 * age + Math.min(1, age * 2) * (2 + p.r) * Math.sin(age * (6.5 - p.r * 0.4) + p.seed);
        const y = p.y + p.down * ease - rise;
        const r = p.r * (1 + age * 0.10), fade = Math.min(1, age * 14) * Math.min(1, (p.life - age) * 2.2);
        if (!this._visible(x, y, r) || y < this.surfaceAt(x) - 4) continue;
        out.push(x, y, r, r * (p.r > 3 ? 0.86 : 1), p.r > 3.6 && p.seed % 3 ? 1 : 7, fade * (p.r > 3 ? 0.80 : 0.66), p.seed, p.z ?? 1.1);
      }
      return out;
    }

    // Struggling prey, or twenty tonnes of reptile breaking the surface: air is torn down in a boiling cloud.
    _breach(b, born) {
      const strike = b.kind === "mosasaurus_strike", n = strike ? 1050 : b.big ? 70 : 26;
      if (strike && this.plume.length > 150) this.plume.splice(0, this.plume.length - 150);     // the burst comes first
      for (let i = 0; i < n; i++) {
        const h = k => hash(i * 3.17 + k * 9.7 + (b.t * 7.7) % 1000);
        if (!strike) { born(b.x + (h(1) - 0.5) * 120 * h(2), b.y + 14 * h(3), i, { r: 1.1 + 3.4 * h(4) ** 2, life: 0.8 + 1.5 * h(5), down: 20 + 120 * h(6) ** 1.6, vx: (h(7) - 0.5) * 120 }); continue; }
        const a = Math.PI * h(1), force = 60 + 540 * h(2) ** 1.8;
        born(b.x + (h(3) - 0.5) * 240, b.y + 90 * h(4) ** 2, i, { t0: b.t + 0.45 * h(8) ** 2, r: 1.8 + 14 * h(5) ** 3.2, life: 1.5 + 2.9 * h(6), vx: Math.cos(a) * force * 1.5, down: Math.sin(a) * force * 0.75 });
      }
    }

    // Bubbles of the raised tank: a pirarucu's breath, a frightened puffer, a feeding frenzy.
    _breathe(b, born) {
      const n = b.kind === "gulp" ? 130 : b.kind === "puff" ? 26 : 34;
      for (let i = 0; i < n; i++) {
        const h = k => hash(i * 2.93 + k * 7.7 + (b.t * 7.7) % 1000);
        if (b.kind === "gulp") {
          // Air escapes from the gills in a gush that is first dragged under.
          born(b.x + (h(1) - 0.5) * 120 * h(2), b.y + 6 + 30 * h(3), i, { t0: b.t + 0.7 * h(8) ** 2, r: 1.4 + 6.4 * h(4) ** 2, life: 1.1 + 2.4 * h(5), down: 30 + 170 * h(6) ** 1.5, vx: (h(7) - 0.5) * 130 });
        } else if (b.kind === "puff") {
          const a = h(1) * TAU;
          born(b.x + 40 * Math.cos(a), b.y + 30 * Math.sin(a), i, { r: 1.0 + 2.6 * h(2) ** 2, life: 0.8 + 1.2 * h(3), vx: 80 * Math.cos(a), down: 50 * Math.sin(a) });
        } else {
          born(b.x + (h(1) - 0.5) * 70, b.y + (h(2) - 0.5) * 60, i, { r: 1.0 + 3.8 * h(3) ** 2, life: 0.8 + 1.3 * h(4), vx: (h(5) - 0.5) * 260, down: (h(6) - 0.4) * 120 });
          if (i % 2 === 0) born(b.x + (h(1) - 0.5) * 60, b.y + (h(2) - 0.5) * 50, i, { r: 5 + 4 * h(3), life: 0.9 + 1.0 * h(4), vx: (h(6) - 0.5) * 300, down: (h(5) - 0.5) * 200, scale: h(7) < 0.4 ? 1 : 0 });
        }
      }
    }

    _particles(items) {
      if (!items.length) return;
      const gl = this.gl, prog = this.programs.particle;
      const n = items.length / 8;
      const data = new Float32Array(n * 60);
      const corners = [-1, -1, 1, -1, -1, 1, 1, -1, 1, 1, -1, 1];
      let k = 0;
      for (let i = 0; i < n; i++) {
        for (let c = 0; c < 6; c++) {
          data[k++] = corners[c * 2];
          data[k++] = corners[c * 2 + 1];
          for (let j = 0; j < 8; j++) data[k++] = items[i * 8 + j];
        }
      }
      this._use(prog);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.particleBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
      this._attribute(prog.a.aCorner, 2, 40, 0);
      this._attribute(prog.a.aBox, 4, 40, 8);
      this._attribute(prog.a.aInfo, 4, 40, 24);
      gl.drawArrays(gl.TRIANGLES, 0, n * 6);
      this._release(prog);
    }
  }

  ReefRenderer.parseGLB = parseGLB;
  window.ReefRenderer = ReefRenderer;
})();
