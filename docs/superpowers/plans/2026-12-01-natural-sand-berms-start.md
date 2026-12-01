# Natural Sand, Berms and Start Ride Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Publish a naturally textured, grounded and rideable PUSSY/PRO scene with physical berms and a first ride beginning at the approved start gate.

**Architecture:** Extend the authoritative ribbon generator so berms and grade limits are shared by visual and collision geometry. Ground the ribbon edges against the imported terrain in Blender, derive collision from the finished surface, clear physical corridor obstacles, and expose the separate start arm to the browser ride path.

**Tech Stack:** Python 3, ezdxf, NumPy/SciPy, Blender Python, glTF/GLB, Three.js, pytest, Playwright CLI.

---

### Task 1: Lock geometry requirements with failing tests

**Files:**
- Modify: `work/pussy_pro_3d/test_track_surface.py`
- Modify: `work/gameprep_web/test_build_viewer_data.py`

- [ ] Add tests asserting 14 separated turn descriptors, an outer-edge berm at every descriptor, maximum centreline grades of `tan(32°)` for PUSSY and `tan(38°)` for PRO, and finite welded meshes.
- [ ] Add tests asserting the start arm begins at `(157.8435, 129.9245, 3.0329)`, ends at `(151.5190, 239.5674, 3.0600)`, measures `131.687 ± 0.05 m`, and is the first section of the ride payload.
- [ ] Run `python3 -m pytest -q work/pussy_pro_3d/test_track_surface.py work/gameprep_web/test_build_viewer_data.py`; verify the new assertions fail because berm/start APIs and ride data do not exist.

### Task 2: Generate rideable berm and start geometry

**Files:**
- Modify: `work/pussy_pro_3d/track_surface.py`
- Modify: `work/gameprep_web/build_viewer_data.py`

- [ ] Add deterministic turn detection from the sampled closed axis and return station, signed curvature and strength for 14 turns.
- [ ] Add a smooth outer-berm height field with a crest inside the outer edge, zero height at the centre/edge, and variant-specific height.
- [ ] Limit feature-offset gradients iteratively to the approved PUSSY/PRO grade ratios without altering authoritative XY.
- [ ] Add `build_start_ribbon()` from `Z_BASE_START`, `START-left` and `START-right` and expose its centreline as `start_runs` plus `ride_length_m` in `route.json`.
- [ ] Re-run the focused tests; verify all geometry and payload assertions pass.

### Task 3: Build natural, grounded visual and matching collision

**Files:**
- Modify: `work/pussy_pro_3d/build_scene.py`
- Modify: `work/pussy_pro_3d/prepare_game_scene.py`
- Modify: `work/pussy_pro_3d/validate_game_scene.py`

- [ ] Generate and pack a deterministic tileable sand albedo image, assign planar UVs and one high-roughness natural material to both variants.
- [ ] Raycast the imported `Ground` and blend every outer ribbon row down to terrain so jumps are earth-connected rather than floating sheets.
- [ ] Build and ground the start-arm surface, keeping it free of programmed obstacles.
- [ ] Derive collision meshes from the final grounded visual meshes so berms and edge blends match exactly.
- [ ] Move intersecting vegetation, poles, gantries and other non-ground objects to a hidden reversible collection when they violate the course corridor or 3 m overhead clearance.
- [ ] Extend validation to reject signal-colour track materials, surface/collision mismatch, ungrounded edges and uncleared corridor obstacles.
- [ ] Run Blender builds to new output names, validate the blend and both GLBs, and inspect renders of A3, T9, a representative berm and the start gate.

### Task 4: Start browser ride at the gate and publish

**Files:**
- Modify: `gameprep/viewer.js`
- Replace: `gameprep/pussy.glb`
- Replace: `gameprep/pro.glb`
- Replace: `gameprep/route.json`
- Modify: `work/gameprep_web/browser_smoke.py`

- [ ] Use the open start-arm points before the closed route for ride sampling, distance and camera movement; keep marker focus on main-lap stations.
- [ ] Fit overview/top cameras to both the start arm and main loop.
- [ ] Extend the smoke test to assert the initial ride camera is at `START-G`, total ride distance includes the start arm, and PUSSY/PRO switches preserve the ride state.
- [ ] Run Python tests, Blender validation, `node --check`, Impeccable detector, desktop/mobile browser smoke and visual inspection.
- [ ] Commit and push only after all fresh verification passes, then verify the public GitHub Pages assets and create the required dated handoff.

## Self-review

- Spec coverage: natural material, grounded earth body, 14 berms, obstacle clearance, start-arm ride, collision equality and publication all have explicit tasks.
- Placeholder scan: no TBD/TODO or unspecified implementation steps remain.
- Type consistency: `start_runs`, `ride_length_m`, turn descriptors and final-surface collision are named consistently across generator, tests and viewer.
