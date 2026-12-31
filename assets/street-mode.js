// Q4 City — Street Explorer Mode (Google Maps Pegman drop-in, walk & drive)
(function () {
  'use strict';

  const VEH_NAMES = [
    'Sedan', 'Hatchback', 'Coupe', 'SUV', 'Taxi', 'Delivery Van',
    'City Bus', 'Coach', 'Tram', 'Truck', 'Box Truck', 'Pickup',
    'Sports Car', 'Police Car', 'Ambulance', 'Fire Truck'
  ];

  // State
  const S = {
    active: false,
    dragging: false,
    dragStartX: 0,
    dragStartY: 0,
    dragMoved: false,
    dropPos: null,       // {x, y, z}
    // Player
    px: 0, py: 0, pz: 0,
    vy: 0,
    onGround: true,
    yaw: 0,
    walkPhase: 0,
    speed: 0,
    dropBounce: 0,
    // Camera
    camYaw: 0,
    camPitch: 0.0,
    camDist: 1.45,
    camMode: 0,          // 0 = 3rd-person chase (car), 1 = hood (car)
    savedRig: null,
    // Vehicle
    inCar: false,
    carSpeed: 0,
    carSteer: 0,
    carYaw: 0,
    carPitch: 0,
    carRoll: 0,
    carPos: null,        // {x, y, z} when parked or driving
    carKind: 0,
    carColor: 0xe63946,
    carMesh: null,
    carHeadlights: null,
    spawnCycle: 0,
    nearbyCar: null,     // { kind, x, y, z, yaw, color, isParked }
    // Input
    keys: new Set(),
    joyX: 0,
    joyY: 0,
    sprint: false,
    brake: false,
    // Scene objects
    sceneRef: null,
    charGroup: null,
    parts: null,
    markerGroup: null,
    // UI
    uiReady: false,
    els: {},
    orbitPtr: null,
    orbitLastX: 0,
    orbitLastY: 0,
    audioCtx: null,
    lastNearCheck: 0
  };

  function bridge() {
    return window.__Q4_BRIDGE && window.__Q4_BRIDGE.game ? window.__Q4_BRIDGE : null;
  }

  function groundHeight(game, wx, wz) {
    const city = game.city;
    if (!city) return 0;
    const N = city.N;
    const gx = Math.max(0.5, Math.min(N - 0.5, wx + N / 2));
    const gz = Math.max(0.5, Math.min(N - 0.5, wz + N / 2));
    let h = city.heightAt(gx, gz);
    // Lift slightly on road/bridge tiles so feet/wheels sit flush on asphalt
    const tx = Math.floor(gx), tz = Math.floor(gz);
    if (tx >= 0 && tz >= 0 && tx < N && tz < N) {
      const idx = tz * N + tx;
      if (city.S.road[idx] > 0) {
        if (city.S.terr[idx] === 1) h = Math.max(h, 0.5);
        h += 0.006;
      }
    }
    return h;
  }

  function clampToWorld(game, wx, wz) {
    const lim = (game.city ? game.city.N / 2 : 90) - 2;
    return [
      Math.max(-lim, Math.min(lim, wx)),
      Math.max(-lim, Math.min(lim, wz))
    ];
  }

  // ---------------------------------------------------------------------------
  // 3D Meshes (built with Q4 City's native SN + iP builder so art & shadows match!)
  // ---------------------------------------------------------------------------
  function buildBoxMesh(T, w, h, d, colorHex, yOffset) {
    const sn = new T.SN();
    sn.box(0, yOffset || 0, 0, w, h, d, { c: colorHex });
    const geo = T.iP(sn.finish());
    const mat = new T.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.72,
      metalness: 0.05
    });
    const m = new T.Mesh(geo, mat);
    m.castShadow = true;
    m.receiveShadow = true;
    return m;
  }

  function ensureSceneObjects(b) {
    const scene = b.game.world.scene;
    if (S.sceneRef === scene && S.charGroup) return;

    // Clean old references if user loaded a new city
    S.sceneRef = scene;
    S.charGroup = null;
    S.carMesh = null;
    S.markerGroup = null;
    S.carPos = null;
    S.inCar = false;

    const T = b.THREE;

    // --- Stylized 3D Character (~0.24 units tall, matching Q4 City scale!) ---
    const g = new T.Group();
    g.name = 'street-player';

    // Legs (pivoted at hip)
    const legL = new T.Group();
    legL.position.set(-0.028, 0.095, 0);
    legL.add(buildBoxMesh(T, 0.036, 0.095, 0.04, '#243447', -0.048));
    legL.add(buildBoxMesh(T, 0.038, 0.022, 0.056, '#1c1f24', -0.09));

    const legR = new T.Group();
    legR.position.set(0.028, 0.095, 0);
    legR.add(buildBoxMesh(T, 0.036, 0.095, 0.04, '#243447', -0.048));
    legR.add(buildBoxMesh(T, 0.038, 0.022, 0.056, '#1c1f24', -0.09));

    // Body container (for subtle walk bob)
    const body = new T.Group();
    // Jacket torso (vibrant amber/orange like Pegman!)
    body.add(buildBoxMesh(T, 0.092, 0.105, 0.054, '#f59e0b', 0.148));
    // Backpack
    body.add(buildBoxMesh(T, 0.068, 0.075, 0.032, '#1e293b', 0.152));
    body.children[body.children.length - 1].position.z = -0.038;
    // Head
    body.add(buildBoxMesh(T, 0.068, 0.068, 0.068, '#f3c6a5', 0.236));
    // Hair / Cap
    body.add(buildBoxMesh(T, 0.074, 0.026, 0.074, '#1e293b', 0.268));
    const brim = buildBoxMesh(T, 0.068, 0.01, 0.032, '#1e293b', 0.258);
    brim.position.z = 0.038;
    body.add(brim);

    // Arms (pivoted at shoulder)
    const armL = new T.Group();
    armL.position.set(-0.062, 0.19, 0);
    armL.add(buildBoxMesh(T, 0.03, 0.09, 0.032, '#d97706', -0.042));

    const armR = new T.Group();
    armR.position.set(0.062, 0.19, 0);
    armR.add(buildBoxMesh(T, 0.03, 0.09, 0.032, '#d97706', -0.042));

    body.add(armL, armR);
    g.add(legL, legR, body);
    g.scale.setScalar(0.4);
    g.visible = false;
    scene.add(g);

    S.charGroup = g;
    S.parts = { legL, legR, armL, armR, body };

    // --- Google Maps-style golden drop target beacon ---
    const mg = new T.Group();
    mg.name = 'pegman-drop-marker';
    const ringSn = new T.SN();
    ringSn.cyl(0, 0.02, 0, 0.55, 0.04, { c: '#fbbf24', seg: 24 });
    const ringGeo = T.iP(ringSn.finish());
    const ringMat = new T.MeshBasicMaterial({ color: 0xfbbf24, transparent: true, opacity: 0.7 });
    const ring = new T.Mesh(ringGeo, ringMat);
    const beamSn = new T.SN();
    beamSn.cyl(0, 0.05, 0, 0.12, 3.2, { c: '#fde68a', seg: 12 });
    const beamGeo = T.iP(beamSn.finish());
    const beamMat = new T.MeshBasicMaterial({ color: 0xfde68a, transparent: true, opacity: 0.35 });
    const beam = new T.Mesh(beamGeo, beamMat);
    mg.add(ring, beam);
    mg.visible = false;
    scene.add(mg);
    S.markerGroup = mg;
  }

  function createOrUpdateCarMesh(b, kind, colorHex) {
    const T = b.THREE;
    const world = b.game.world;
    const scene = world.scene;

    if (S.carMesh) {
      scene.remove(S.carMesh);
      S.carMesh = null;
    }

    const group = new T.Group();
    group.name = 'street-player-car';

    // Clone Q4 City's native vehicle mesh so it matches the game's exact art style!
    const srcInst = world.cars && world.cars.meshes && world.cars.meshes[kind];
    let bodyMesh;
    if (srcInst && srcInst.geometry && srcInst.material) {
      const mat = srcInst.material.clone();
      mat.color = new T.Color(colorHex);
      bodyMesh = new T.Mesh(srcInst.geometry, mat);
      bodyMesh.castShadow = true;
      bodyMesh.receiveShadow = true;
      // Native Q4 City vehicle geometry faces +X; rotate -90 deg so +Z is forward
      bodyMesh.rotation.y = -Math.PI / 2;
      group.add(bodyMesh);
    } else {
      // Fallback stylized car if instanced meshes not ready
      const c = buildBoxMesh(T, 0.3, 0.16, 0.56, '#e63946', 0.11);
      group.add(c);
    }

    // Subtle headlight beams for night driving
    const hlSn = new T.SN();
    hlSn.box(-0.08, 0.03, 0.65, 0.14, 0.01, 0.85, { c: '#fff3c4' });
    hlSn.box(0.08, 0.03, 0.65, 0.14, 0.01, 0.85, { c: '#fff3c4' });
    const hlMat = new T.MeshBasicMaterial({
      color: 0xffe8a3,
      transparent: true,
      opacity: 0,
      depthWrite: false
    });
    const hl = new T.Mesh(T.iP(hlSn.finish()), hlMat);
    group.add(hl);
    S.carHeadlights = hlMat;

    scene.add(group);
    S.carMesh = group;
    S.carKind = kind;
    S.carColor = colorHex;
  }

  // ---------------------------------------------------------------------------
  // Find nearest passing AI car or parked player car
  // ---------------------------------------------------------------------------
  function findNearestCar(b) {
    let best = null;
    let bestDistSq = 3.4 * 3.4;

    // 1. Check player's own parked car first
    if (S.carPos && S.carMesh) {
      const dx = S.carPos.x - S.px;
      const dz = S.carPos.z - S.pz;
      const d2 = dx * dx + dz * dz;
      if (d2 < bestDistSq) {
        bestDistSq = d2;
        best = {
          isParked: true,
          kind: S.carKind,
          x: S.carPos.x,
          y: S.carPos.y,
          z: S.carPos.z,
          yaw: S.carYaw,
          color: S.carColor
        };
      }
    }

    // 2. Scan live passing AI cars from world.cars.meshes (0..15)
    const carsMgr = b.game.world.cars;
    if (carsMgr && carsMgr.meshes) {
      const tmpColor = new b.THREE.Color();
      const maxKind = Math.min(16, carsMgr.meshes.length);
      for (let k = 0; k < maxKind; k++) {
        if (k === 8) continue; // skip rail tram
        const mesh = carsMgr.meshes[k];
        if (!mesh || !mesh.count) continue;
        const arr = mesh.instanceMatrix.array;
        for (let i = 0; i < mesh.count; i++) {
          const o = i * 16;
          const cx = arr[o + 12];
          const cy = arr[o + 13];
          const cz = arr[o + 14];
          const dx = cx - S.px;
          const dz = cz - S.pz;
          const d2 = dx * dx + dz * dz;
          if (d2 < bestDistSq) {
            bestDistSq = d2;
            // Forward vector of native +X vehicle is (arr[o+0], arr[o+2])
            const fx = arr[o + 0];
            const fz = arr[o + 2];
            const yaw = Math.atan2(fx, fz);
            let colHex = 0xe63946;
            if (mesh.instanceColor) {
              mesh.getColorAt(i, tmpColor);
              colHex = tmpColor.getHex();
            }
            best = {
              isParked: false,
              kind: k,
              x: cx,
              y: cy,
              z: cz,
              yaw: yaw,
              color: colHex
            };
          }
        }
      }
    }

    return best;
  }

  // ---------------------------------------------------------------------------
  // Enter / Exit Street Mode & Vehicles
  // ---------------------------------------------------------------------------
  function enterStreetMode(wx, wz) {
    const b = bridge();
    if (!b) return;
    ensureSceneObjects(b);

    const rig = b.game.world.rig;
    if (!S.active) {
      S.savedRig = {
        tx: rig.tx, tz: rig.tz, dist: rig.dist, yaw: rig.yaw, pitch: rig.pitch
      };
      S.camYaw = rig.yaw;
      S.camPitch = 0.0;
      S.camDist = 1.45;
    }

    const [cx, cz] = clampToWorld(b.game, wx, wz);
    S.px = cx;
    S.pz = cz;
    S.py = groundHeight(b.game, cx, cz);
    S.vy = 0;
    S.onGround = true;
    S.yaw = S.camYaw;
    S.dropBounce = 0.55; // smooth drop-in swoop
    S.inCar = false;
    S.active = true;
    window.__Q4_STREET_ACTIVE = true;

    // First-person walking: local mesh stays hidden
    S.charGroup.visible = false;
    S.charGroup.position.set(S.px, S.py, S.pz);

    // Hide city-builder cursor/hover while in Street Mode
    if (b.game.stopFollow) b.game.stopFollow();

    updateUIVisibility();
  }

  function exitStreetMode() {
    if (!S.active) return;
    const b = bridge();
    S.active = false;
    S.inCar = false;
    S.keys.clear();
    S.joyX = S.joyY = 0;
    S.sprint = S.brake = false;
    window.__Q4_STREET_ACTIVE = false;

    if (S.charGroup) S.charGroup.visible = false;
    if (S.markerGroup) S.markerGroup.visible = false;
    if (S.carMesh && b && b.game && b.game.world && b.game.world.scene) {
      b.game.world.scene.remove(S.carMesh);
    }
    S.carMesh = null;
    S.carPos = null;
    S.carHeadlights = null;
    S.nearbyCar = null;

    if (b && S.savedRig) {
      const rig = b.game.world.rig;
      rig.tx = S.px;
      rig.tz = S.pz;
      rig.dist = Math.max(12, S.savedRig.dist);
      rig.yaw = S.camYaw;
      rig.pitch = Math.max(0.45, S.savedRig.pitch);
    }
    updateUIVisibility();
  }

  function enterVehicle(target) {
    const b = bridge();
    if (!b || !target) return;
    if (!target.isParked) {
      createOrUpdateCarMesh(b, target.kind, target.color);
    }
    S.carPos = { x: target.x, y: groundHeight(b.game, target.x, target.z), z: target.z };
    S.carYaw = target.yaw;
    S.carSpeed = 0;
    S.carSteer = 0;
    S.carPitch = 0;
    S.carRoll = 0;
    S.inCar = true;
    S.charGroup.visible = false;
    S.camDist = 1.45;
    S.camPitch = 0.28;
    S.camYaw = S.carYaw + Math.PI;
    updateUIVisibility();
  }

  function exitVehicle() {
    if (!S.inCar) return;
    const b = bridge();
    S.inCar = false;
    S.carSpeed = 0;
    // Step out to the left side of the car in first-person
    const sideX = Math.cos(S.carYaw) * 0.32;
    const sideZ = -Math.sin(S.carYaw) * 0.32;
    const [nx, nz] = b ? clampToWorld(b.game, S.carPos.x + sideX, S.carPos.z + sideZ) : [S.carPos.x, S.carPos.z];
    S.px = nx;
    S.pz = nz;
    S.py = b ? groundHeight(b.game, nx, nz) : S.carPos.y;
    S.vy = 0;
    S.onGround = true;
    S.yaw = S.carYaw;
    S.camYaw = S.carYaw;
    S.camPitch = 0.0;
    S.charGroup.visible = false;
    updateUIVisibility();
  }

  function spawnPlayerCar() {
    const b = bridge();
    if (!b || !S.active) return;
    const funKinds = [12, 0, 4, 3, 13, 5, 2, 11]; // Sports, Sedan, Taxi, SUV, Police, Van, Coupe, Pickup
    const kind = funKinds[S.spawnCycle++ % funKinds.length];
    const palette = [0xe63946, 0x2563eb, 0xf59e0b, 0x10b981, 0x8b5cf6, 0xf8fafc, 0xf97316, 0x06b6d4];
    const color = kind === 4 ? 0xfacc15 : kind === 13 ? 0xf8fafc : palette[S.spawnCycle % palette.length];
    const fx = Math.sin(S.yaw), fz = Math.cos(S.yaw);
    const [sx, sz] = clampToWorld(b.game, S.px + fx * 0.9, S.pz + fz * 0.9);
    createOrUpdateCarMesh(b, kind, color);
    const target = {
      isParked: true,
      kind,
      x: sx,
      y: groundHeight(b.game, sx, sz),
      z: sz,
      yaw: S.yaw,
      color
    };
    enterVehicle(target);
  }

  function playHorn(silentBroadcast) {
    if (!silentBroadcast && window.__Q4_COOP_HORN) window.__Q4_COOP_HORN();
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      if (!S.audioCtx) S.audioCtx = new AC();
      const ctx = S.audioCtx;
      if (ctx.state === 'suspended') ctx.resume();
      const now = ctx.currentTime;
      [392, 493.88].forEach((freq) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(freq, now);
        gain.gain.setValueAtTime(0.001, now);
        gain.gain.linearRampToValueAtTime(0.07, now + 0.02);
        gain.gain.setValueAtTime(0.07, now + 0.22);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.3);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now);
        osc.stop(now + 0.32);
      });
    } catch (_) {}
  }

  // ---------------------------------------------------------------------------
  // Main Per-Frame Tick (called right before world.render())
  // ---------------------------------------------------------------------------
  window.__Q4_STREET_TICK = function (dt) {
    const b = bridge();
    if (!b) return;
    if (!S.uiReady) initUI();

    // Show Pegman button only when a city is loaded (hide on main menu), anchored cleanly above #mini
    const inGame = !!(b.game && b.game.city && b.game.world);
    const mini = document.getElementById('mini');
    let miniOffset = 20;
    if (mini && mini.offsetParent !== null) {
      const mr = mini.getBoundingClientRect();
      if (mr.height > 10) miniOffset = Math.ceil(window.innerHeight - mr.top) + 12;
    }
    if (S.els.pegWrap) {
      S.els.pegWrap.style.display = inGame && !S.active ? 'flex' : 'none';
      S.els.pegWrap.style.bottom = miniOffset + 'px';
    }
    if (S.els.acts) {
      S.els.acts.style.bottom = miniOffset + 'px';
    }

    // Animate drop marker while dragging Pegman
    if (S.dragging && S.markerGroup && S.dropPos) {
      S.markerGroup.visible = true;
      S.markerGroup.position.set(S.dropPos.x, S.dropPos.y + 0.02, S.dropPos.z);
      const pulse = 1 + Math.sin(performance.now() * 0.01) * 0.14;
      S.markerGroup.scale.set(pulse, 1, pulse);
    } else if (S.markerGroup) {
      S.markerGroup.visible = false;
    }

    if (!S.active) return;

    ensureSceneObjects(b);
    const step = Math.min(dt || 0.016, 0.05);

    // Gather movement input (WASD / Arrows + virtual joystick)
    let inFwd = -S.joyY;
    let inRight = S.joyX;
    if (S.keys.has('w') || S.keys.has('arrowup')) inFwd += 1;
    if (S.keys.has('s') || S.keys.has('arrowdown')) inFwd -= 1;
    if (S.keys.has('d') || S.keys.has('arrowright')) inRight += 1;
    if (S.keys.has('a') || S.keys.has('arrowleft')) inRight -= 1;
    inFwd = Math.max(-1, Math.min(1, inFwd));
    inRight = Math.max(-1, Math.min(1, inRight));

    if (S.keys.has('q')) S.camYaw += step * 1.8;
    if (S.keys.has('e') && !S.nearbyCar && !S.inCar) S.camYaw -= step * 1.8;

    const sprinting = S.sprint || S.keys.has('shift');
    const braking = S.brake || S.keys.has(' ');

    if (S.inCar && S.carPos && S.carMesh) {
      // --- DRIVING PHYSICS ---
      const maxFwd = 9.5;   // ~60 mph feel at Q4 City scale
      const maxRev = -3.2;
      const accel = 7.5;
      const drag = braking ? 12.0 : 2.6;

      if (inFwd > 0.05) {
        S.carSpeed += inFwd * accel * step;
      } else if (inFwd < -0.05) {
        S.carSpeed += inFwd * (S.carSpeed > 0.2 ? 11.0 : 5.0) * step;
      } else {
        const drop = drag * step;
        if (Math.abs(S.carSpeed) <= drop) S.carSpeed = 0;
        else S.carSpeed -= Math.sign(S.carSpeed) * drop;
      }
      if (braking && Math.abs(S.carSpeed) > 0.05) {
        S.carSpeed *= Math.max(0, 1 - step * 6);
      }
      S.carSpeed = Math.max(maxRev, Math.min(maxFwd, S.carSpeed));

      // Smooth steering
      const targetSteer = -inRight;
      S.carSteer += (targetSteer - S.carSteer) * Math.min(1, step * 10);
      const speedFactor = Math.min(1, Math.abs(S.carSpeed) / 1.4);
      const highSpeedDamp = 1 / (1 + Math.abs(S.carSpeed) * 0.09);
      const turnRate = 2.65 * speedFactor * highSpeedDamp * (S.carSpeed >= 0 ? 1 : -1);
      S.carYaw += S.carSteer * turnRate * step;

      const fx = Math.sin(S.carYaw), fz = Math.cos(S.carYaw);
      const [nx, nz] = clampToWorld(b.game, S.carPos.x + fx * S.carSpeed * step, S.carPos.z + fz * S.carSpeed * step);
      S.carPos.x = nx;
      S.carPos.z = nz;
      const gh = groundHeight(b.game, nx, nz);
      S.carPos.y = gh;

      // Align car pitch/roll to terrain slope + cornering body roll
      const hFwd = groundHeight(b.game, nx + fx * 0.35, nz + fz * 0.35);
      const hBack = groundHeight(b.game, nx - fx * 0.35, nz - fz * 0.35);
      const slopePitch = -Math.atan2(hFwd - hBack, 0.7);
      const targetRoll = -S.carSteer * Math.min(1, Math.abs(S.carSpeed) / 5) * 0.08;
      S.carPitch += (slopePitch - S.carPitch) * Math.min(1, step * 12);
      S.carRoll += (targetRoll - S.carRoll) * Math.min(1, step * 10);

      S.carMesh.position.set(S.carPos.x, S.carPos.y, S.carPos.z);
      S.carMesh.rotation.order = 'YXZ';
      S.carMesh.rotation.set(S.carPitch, S.carYaw, S.carRoll);

      // Night headlights
      if (S.carHeadlights) {
        const night = b.game.world.atmo ? b.game.world.atmo.night : 0;
        S.carHeadlights.opacity = night > 0.25 ? Math.min(0.55, (night - 0.25) * 0.8) : 0;
      }

      // Keep player coords synced to car
      S.px = S.carPos.x;
      S.py = S.carPos.y;
      S.pz = S.carPos.z;
      S.yaw = S.carYaw;

      // Gently auto-follow behind car while driving (unless user is actively orbiting)
      if (!S.orbitPtr && Math.abs(S.carSpeed) > 0.35) {
        const desiredYaw = S.carYaw + Math.PI;
        let diff = desiredYaw - S.camYaw;
        while (diff > Math.PI) diff -= Math.PI * 2;
        while (diff < -Math.PI) diff += Math.PI * 2;
        S.camYaw += diff * Math.min(1, step * 3.8);
      }

      // Update speedometer HUD
      if (S.els.speedo) {
        const mph = Math.round(Math.abs(S.carSpeed) * 6.5);
        S.els.speedo.textContent = mph + ' MPH';
      }
    } else {
      // --- FIRST-PERSON WALKING PHYSICS ---
      const moveLen = Math.hypot(inFwd, inRight);
      const maxWalk = sprinting ? 2.1 : 0.95;
      // Forward look vector on XZ plane: (sin(camYaw), cos(camYaw))
      const cfX = Math.sin(S.camYaw), cfZ = Math.cos(S.camYaw);
      const crX = -Math.cos(S.camYaw), crZ = Math.sin(S.camYaw);
      S.yaw = S.camYaw;

      if (moveLen > 0.05) {
        const norm = Math.min(1, moveLen);
        const dx = (cfX * inFwd + crX * inRight) / moveLen;
        const dz = (cfZ * inFwd + crZ * inRight) / moveLen;
        const spd = maxWalk * norm;
        S.speed = spd;
        const [nx, nz] = clampToWorld(b.game, S.px + dx * spd * step, S.pz + dz * spd * step);
        S.px = nx;
        S.pz = nz;
        S.walkPhase += step * spd * 11.5;
      } else {
        S.speed *= Math.max(0, 1 - step * 12);
      }

      // Vertical jump & gravity
      const gh = groundHeight(b.game, S.px, S.pz);
      if (S.dropBounce > 0) {
        S.dropBounce = Math.max(0, S.dropBounce - step * 2.2);
        const arc = S.dropBounce * S.dropBounce * 1.8;
        S.py = gh + arc;
        S.onGround = S.dropBounce === 0;
      } else {
        S.vy -= 7.0 * step;
        S.py += S.vy * step;
        if (S.py <= gh) {
          S.py = gh;
          S.vy = 0;
          S.onGround = true;
        }
      }

      S.charGroup.visible = false;
      S.charGroup.position.set(S.px, S.py, S.pz);
      S.charGroup.rotation.y = S.yaw;

      // Periodically scan for nearby passing/parked cars (every 120ms)
      const now = performance.now();
      if (now - S.lastNearCheck > 120) {
        S.lastNearCheck = now;
        S.nearbyCar = findNearestCar(b);
        updateNearbyPrompt();
      }
    }

    // --- UPDATE 3D CAMERA & SHADOW FOCUS ---
    const rig = b.game.world.rig;
    const cam = rig.cam;

    // Keep rig.target & rig.sd synced so Q4 City's directional shadows & tree LOD follow the player sharply!
    rig.tx = rig.sx = S.px;
    rig.tz = rig.sz = S.pz;
    rig.sy = S.py + 0.12;
    rig.sd = S.inCar ? 22 : 16;
    rig.target.set(S.px, S.py + 0.12, S.pz);

    if (!S.inCar) {
      // First-person eye-level camera (human scale ~0.105 units tall)
      const bob = S.onGround ? Math.sin(S.walkPhase) * Math.min(1, S.speed / 0.9) * 0.006 : 0;
      const eyeY = S.py + 0.105 + bob;
      const cosP = Math.cos(S.camPitch);
      const lookX = S.px + Math.sin(S.camYaw) * cosP * 10;
      const lookY = eyeY + Math.sin(S.camPitch) * 10;
      const lookZ = S.pz + Math.cos(S.camYaw) * cosP * 10;
      cam.position.set(S.px, eyeY, S.pz);
      cam.lookAt(lookX, lookY, lookZ);
      cam.near = 0.015;
    } else if (S.camMode === 1) {
      // Car hood view
      const fx = Math.sin(S.carYaw), fz = Math.cos(S.carYaw);
      cam.position.set(S.px + fx * 0.08, S.py + 0.16, S.pz + fz * 0.08);
      cam.lookAt(S.px + fx * 6, S.py + 0.13, S.pz + fz * 6);
      cam.near = 0.02;
    } else {
      // 3rd-person car chase camera
      const focusY = S.py + 0.14;
      const dist = S.camDist;
      const cosP = Math.cos(S.camPitch);
      const cx = S.px + dist * cosP * Math.sin(S.camYaw);
      const cz = S.pz + dist * cosP * Math.cos(S.camYaw);
      let cy = focusY + dist * Math.sin(S.camPitch);
      const minCy = groundHeight(b.game, cx, cz) + 0.12;
      if (cy < minCy) cy = minCy;
      cam.position.set(cx, cy, cz);
      cam.lookAt(S.px, focusY, S.pz);
      cam.near = 0.03;
    }
    cam.updateProjectionMatrix();
  };

  // ---------------------------------------------------------------------------
  // UI: Google Maps Pegman Drag Button + Street Controls (Desktop & Android Touch)
  // ---------------------------------------------------------------------------
  function initUI() {
    if (S.uiReady) return;
    S.uiReady = true;

    const style = document.createElement('style');
    style.textContent = `
      #q4-peg-wrap{position:fixed;right:16px;bottom:92px;z-index:42;display:none;flex-direction:column;align-items:center;gap:4px;user-select:none;-webkit-user-select:none;touch-action:none}
      #q4-peg-btn{width:52px;height:52px;border-radius:16px;border:2px solid rgba(251,191,36,.85);background:linear-gradient(180deg,rgba(28,39,60,.94),rgba(13,19,32,.96));box-shadow:0 8px 22px rgba(0,0,0,.45),0 0 0 1px rgba(255,255,255,.08) inset;display:flex;align-items:center;justify-content:center;cursor:grab;transition:transform .15s,box-shadow .15s;padding:0}
      #q4-peg-btn:hover{transform:translateY(-2px) scale(1.04);box-shadow:0 10px 26px rgba(251,191,36,.28)}
      #q4-peg-btn:active{cursor:grabbing;transform:scale(.95)}
      #q4-peg-lbl{font:600 10px/1 Outfit,system-ui,sans-serif;color:#fde68a;background:rgba(13,19,32,.85);padding:3px 7px;border-radius:8px;letter-spacing:.03em;pointer-events:none;white-space:nowrap}
      #q4-peg-ghost{position:fixed;z-index:99;pointer-events:none;display:none;transform:translate(-50%,-85%);filter:drop-shadow(0 8px 14px rgba(0,0,0,.6))}
      #q4-st-hud{position:fixed;inset:0;z-index:45;pointer-events:none;display:none;font-family:Outfit,system-ui,sans-serif}
      #q4-st-top{position:absolute;top:72px;left:50%;transform:translateX(-50%);display:flex;align-items:center;gap:10px;pointer-events:auto}
      .q4-st-pill{background:rgba(13,19,32,.86);backdrop-filter:blur(10px);color:#eef3fb;border:1px solid rgba(255,255,255,.14);border-radius:14px;padding:7px 14px;font-size:13px;font-weight:600;display:flex;align-items:center;gap:8px;box-shadow:0 6px 20px rgba(0,0,0,.35)}
      .q4-st-btn{cursor:pointer;border:1px solid rgba(255,255,255,.18);background:rgba(24,35,54,.9);color:#eef3fb;border-radius:12px;padding:8px 14px;font:600 13px/1 Outfit,system-ui,sans-serif;pointer-events:auto;touch-action:manipulation;transition:transform .1s,background .15s}
      .q4-st-btn:active{transform:scale(.94)}
      .q4-st-btn.accent{background:linear-gradient(135deg,#f59e0b,#d97706);color:#0d1320;border-color:#fde68a}
      .q4-st-btn.danger{background:rgba(220,38,38,.88);border-color:rgba(252,165,165,.45)}
      #q4-st-prompt{position:absolute;bottom:118px;left:50%;transform:translateX(-50%);display:none;pointer-events:auto}
      #q4-st-joy{position:absolute;left:22px;bottom:22px;width:124px;height:124px;border-radius:50%;background:rgba(13,19,32,.48);border:2px solid rgba(255,255,255,.22);pointer-events:auto;touch-action:none;display:flex;align-items:center;justify-content:center}
      #q4-st-knob{width:50px;height:50px;border-radius:50%;background:radial-gradient(circle at 35% 35%,#fde68a,#f59e0b);box-shadow:0 4px 14px rgba(0,0,0,.45);pointer-events:none;transform:translate(0,0)}
      #q4-st-acts{position:absolute;right:18px;bottom:22px;display:flex;flex-direction:column;align-items:flex-end;gap:10px;pointer-events:auto}
      #q4-st-row{display:flex;gap:8px}
      #q4-st-hint{position:absolute;bottom:14px;left:50%;transform:translateX(-50%);font-size:11px;color:rgba(226,232,240,.75);background:rgba(13,19,32,.65);padding:4px 10px;border-radius:10px;white-space:nowrap}
      @media (pointer:coarse){#q4-st-hint{display:none}}
    `;
    document.head.appendChild(style);

    const pegSVG = `<svg width="28" height="34" viewBox="0 0 28 34" fill="none" xmlns="http://www.w3.org/2000/svg">
      <circle cx="14" cy="6.5" r="5" fill="#FBBF24" stroke="#0D1320" stroke-width="1.6"/>
      <path d="M6.5 16.5C6.5 13.5 9.2 12 14 12C18.8 12 21.5 13.5 21.5 16.5L20 23H17.5V31.5H10.5V23H8L6.5 16.5Z" fill="#F59E0B" stroke="#0D1320" stroke-width="1.6" stroke-linejoin="round"/>
    </svg>`;

    // Pegman draggable launcher
    const pegWrap = document.createElement('div');
    pegWrap.id = 'q4-peg-wrap';
    pegWrap.innerHTML = `<button id="q4-peg-btn" title="Drag onto the city to walk & drive (or click)">${pegSVG}</button><div id="q4-peg-lbl">Drag to walk</div>`;
    document.body.appendChild(pegWrap);

    const ghost = document.createElement('div');
    ghost.id = 'q4-peg-ghost';
    ghost.innerHTML = pegSVG;
    document.body.appendChild(ghost);

    // Street Mode HUD
    const hud = document.createElement('div');
    hud.id = 'q4-st-hud';
    hud.innerHTML = `
      <div id="q4-st-top">
        <div class="q4-st-pill" id="q4-st-status">Walking</div>
        <div class="q4-st-pill" id="q4-st-speedo" style="display:none">0 MPH</div>
        <button class="q4-st-btn" id="q4-st-cam" style="display:none">View (V)</button>
        <button class="q4-st-btn danger" id="q4-st-exit">Exit Street</button>
      </div>
      <div id="q4-st-prompt"><button class="q4-st-btn accent" id="q4-st-enter-btn">Enter Car (E)</button></div>
      <div id="q4-st-joy"><div id="q4-st-knob"></div></div>
      <div id="q4-st-acts">
        <div id="q4-st-row">
          <button class="q4-st-btn" id="q4-st-horn" style="display:none">Horn (H)</button>
          <button class="q4-st-btn accent" id="q4-st-car">Spawn Car (C)</button>
        </div>
        <div id="q4-st-row">
          <button class="q4-st-btn" id="q4-st-sprint">Sprint</button>
          <button class="q4-st-btn" id="q4-st-jump">Jump</button>
        </div>
      </div>
      <div id="q4-st-hint">WASD Move · Drag Mouse Orbit · Scroll Zoom · Shift Sprint · Space Jump/Brake · E Enter/Exit Car · C Spawn Car · Esc Exit</div>
    `;
    document.body.appendChild(hud);

    S.els = {
      pegWrap,
      pegBtn: pegWrap.querySelector('#q4-peg-btn'),
      ghost,
      hud,
      status: hud.querySelector('#q4-st-status'),
      speedo: hud.querySelector('#q4-st-speedo'),
      camBtn: hud.querySelector('#q4-st-cam'),
      exitBtn: hud.querySelector('#q4-st-exit'),
      prompt: hud.querySelector('#q4-st-prompt'),
      enterBtn: hud.querySelector('#q4-st-enter-btn'),
      carBtn: hud.querySelector('#q4-st-car'),
      hornBtn: hud.querySelector('#q4-st-horn'),
      sprintBtn: hud.querySelector('#q4-st-sprint'),
      jumpBtn: hud.querySelector('#q4-st-jump'),
      joy: hud.querySelector('#q4-st-joy'),
      knob: hud.querySelector('#q4-st-knob'),
      acts: hud.querySelector('#q4-st-acts')
    };

    // --- Pegman Drag & Drop (Google Maps style!) ---
    S.els.pegBtn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const b = bridge();
      if (!b || !b.game.world) return;
      ensureSceneObjects(b);
      S.dragging = true;
      S.dragMoved = false;
      S.dragStartX = e.clientX;
      S.dragStartY = e.clientY;
      S.dropPos = null;
      S.els.ghost.style.display = 'block';
      S.els.ghost.style.left = e.clientX + 'px';
      S.els.ghost.style.top = e.clientY + 'px';
      try { S.els.pegBtn.setPointerCapture(e.pointerId); } catch (_) {}
    });

    window.addEventListener('pointermove', (e) => {
      if (!S.dragging) return;
      if (Math.hypot(e.clientX - S.dragStartX, e.clientY - S.dragStartY) > 10) {
        S.dragMoved = true;
      }
      S.els.ghost.style.left = e.clientX + 'px';
      S.els.ghost.style.top = e.clientY + 'px';
      const b = bridge();
      if (b && b.game.world && b.game.world.pickPoint) {
        const pt = b.game.world.pickPoint(e.clientX, e.clientY);
        if (pt) S.dropPos = { x: pt.x, y: groundHeight(b.game, pt.x, pt.z), z: pt.z };
      }
    });

    window.addEventListener('pointerup', (e) => {
      if (!S.dragging) return;
      S.dragging = false;
      S.els.ghost.style.display = 'none';
      const b = bridge();
      if (!b || !b.game.world) return;
      if (S.dragMoved && S.dropPos) {
        enterStreetMode(S.dropPos.x, S.dropPos.z);
      } else if (!S.dragMoved) {
        // Quick tap/click: drop right at current camera target
        const rig = b.game.world.rig;
        enterStreetMode(rig.sx, rig.sz);
      }
      S.dropPos = null;
    });

    // --- Virtual Joystick (Touch & Mouse) ---
    let joyPtr = null;
    const updateJoy = (clientX, clientY) => {
      const rect = S.els.joy.getBoundingClientRect();
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      const maxR = rect.width * 0.4;
      let dx = clientX - cx;
      let dy = clientY - cy;
      const len = Math.hypot(dx, dy);
      if (len > maxR) { dx = (dx / len) * maxR; dy = (dy / len) * maxR; }
      S.els.knob.style.transform = `translate(${dx}px, ${dy}px)`;
      S.joyX = dx / maxR;
      S.joyY = dy / maxR;
    };
    S.els.joy.addEventListener('pointerdown', (e) => {
      e.preventDefault(); e.stopPropagation();
      joyPtr = e.pointerId;
      try { S.els.joy.setPointerCapture(e.pointerId); } catch (_) {}
      updateJoy(e.clientX, e.clientY);
    });
    S.els.joy.addEventListener('pointermove', (e) => {
      if (e.pointerId !== joyPtr) return;
      e.preventDefault(); e.stopPropagation();
      updateJoy(e.clientX, e.clientY);
    });
    const endJoy = (e) => {
      if (e.pointerId !== joyPtr) return;
      joyPtr = null;
      S.joyX = 0; S.joyY = 0;
      S.els.knob.style.transform = 'translate(0,0)';
    };
    S.els.joy.addEventListener('pointerup', endJoy);
    S.els.joy.addEventListener('pointercancel', endJoy);

    // --- Action Buttons ---
    S.els.exitBtn.addEventListener('click', (e) => { e.stopPropagation(); exitStreetMode(); });
    S.els.enterBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (S.inCar) exitVehicle();
      else if (S.nearbyCar) enterVehicle(S.nearbyCar);
    });
    S.els.carBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (S.inCar) exitVehicle();
      else spawnPlayerCar();
    });
    S.els.hornBtn.addEventListener('click', (e) => { e.stopPropagation(); playHorn(); });
    S.els.camBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      S.camMode = (S.camMode + 1) % 2;
    });
    S.els.jumpBtn.addEventListener('pointerdown', (e) => {
      e.preventDefault(); e.stopPropagation();
      if (S.inCar) S.brake = true;
      else if (S.onGround) { S.vy = 1.65; S.onGround = false; }
    });
    S.els.jumpBtn.addEventListener('pointerup', () => { S.brake = false; });
    S.els.jumpBtn.addEventListener('pointercancel', () => { S.brake = false; });

    S.els.sprintBtn.addEventListener('pointerdown', (e) => {
      e.preventDefault(); e.stopPropagation();
      S.sprint = true;
      S.els.sprintBtn.classList.add('accent');
    });
    const endSprint = () => { S.sprint = false; S.els.sprintBtn.classList.remove('accent'); };
    S.els.sprintBtn.addEventListener('pointerup', endSprint);
    S.els.sprintBtn.addEventListener('pointercancel', endSprint);

    // --- Orbit camera on canvas drag & wheel zoom while in Street Mode ---
    window.addEventListener('pointerdown', (e) => {
      if (!S.active) return;
      if (e.target.closest && (e.target.closest('#q4-st-hud') && e.target.id !== 'q4-st-hud')) return;
      // Intercept canvas clicks so city builder doesn't place roads/buildings
      if (e.target.tagName === 'CANVAS') {
        e.stopPropagation();
        S.orbitPtr = e.pointerId;
        S.orbitLastX = e.clientX;
        S.orbitLastY = e.clientY;
      }
    }, true);

    window.addEventListener('pointermove', (e) => {
      if (!S.active || e.pointerId !== S.orbitPtr) return;
      e.stopPropagation();
      const dx = e.clientX - S.orbitLastX;
      const dy = e.clientY - S.orbitLastY;
      S.orbitLastX = e.clientX;
      S.orbitLastY = e.clientY;
      S.camYaw -= dx * 0.0055;
      if (S.inCar) {
        S.camPitch = Math.max(0.06, Math.min(1.15, S.camPitch + dy * 0.005));
      } else {
        S.camPitch = Math.max(-1.05, Math.min(1.15, S.camPitch - dy * 0.005));
      }
    }, true);

    const endOrbit = (e) => {
      if (e.pointerId === S.orbitPtr) S.orbitPtr = null;
    };
    window.addEventListener('pointerup', endOrbit, true);
    window.addEventListener('pointercancel', endOrbit, true);

    window.addEventListener('wheel', (e) => {
      if (!S.active) return;
      e.preventDefault();
      e.stopPropagation();
      if (S.inCar) {
        S.camDist = Math.max(0.6, Math.min(6, S.camDist * (e.deltaY > 0 ? 1.12 : 0.89)));
      }
    }, { capture: true, passive: false });

    // --- Keyboard Controls ---
    window.addEventListener('keydown', (e) => {
      if (!S.active) return;
      if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.tagName === 'SELECT' || e.target.isContentEditable)) return;
      const k = e.key.toLowerCase();
      if (k === 'escape') {
        e.preventDefault(); e.stopPropagation();
        exitStreetMode();
        return;
      }
      if (k === 'e') {
        e.preventDefault(); e.stopPropagation();
        if (S.inCar) exitVehicle();
        else if (S.nearbyCar) enterVehicle(S.nearbyCar);
        return;
      }
      if (k === 'c') {
        e.preventDefault(); e.stopPropagation();
        spawnPlayerCar();
        return;
      }
      if (k === 'h' && S.inCar) {
        e.preventDefault();
        playHorn();
        return;
      }
      if (k === 'v' && S.inCar) {
        e.preventDefault();
        S.camMode = (S.camMode + 1) % 2;
        return;
      }
      if (k === ' ' && !S.inCar && S.onGround) {
        e.preventDefault();
        S.vy = 1.65;
        S.onGround = false;
      }
      S.keys.add(k);
    }, true);

    window.addEventListener('keyup', (e) => {
      S.keys.delete(e.key.toLowerCase());
    }, true);
  }

  function updateNearbyPrompt() {
    if (!S.els.prompt) return;
    if (S.active && !S.inCar && S.nearbyCar) {
      const name = VEH_NAMES[S.nearbyCar.kind] || 'Car';
      S.els.enterBtn.textContent = S.nearbyCar.isParked ? `Get back in ${name} (E)` : `Get in ${name} (E)`;
      S.els.prompt.style.display = 'block';
    } else {
      S.els.prompt.style.display = 'none';
    }
  }

  function updateUIVisibility() {
    if (!S.uiReady) return;
    S.els.hud.style.display = S.active ? 'block' : 'none';
    S.els.pegWrap.style.display = S.active ? 'none' : 'flex';
    const dock = document.getElementById('dock');
    if (dock) dock.style.display = S.active ? 'none' : '';
    const tip = document.getElementById('tip');
    if (tip && S.active) tip.classList.add('hidden');
    S.els.status.textContent = S.inCar ? `Driving ${VEH_NAMES[S.carKind] || 'Car'}` : 'Walking';
    S.els.speedo.style.display = S.inCar ? 'flex' : 'none';
    S.els.camBtn.style.display = S.inCar ? 'inline-block' : 'none';
    S.els.hornBtn.style.display = S.inCar ? 'inline-block' : 'none';
    S.els.carBtn.textContent = S.inCar ? 'Exit Car (E)' : 'Spawn Car (C)';
    S.els.jumpBtn.textContent = S.inCar ? 'Brake' : 'Jump';
    S.els.sprintBtn.style.display = S.inCar ? 'none' : 'inline-block';
    updateNearbyPrompt();
  }

  window.__Q4_STREET_GET_STATE = function () {
    return {
      active: S.active,
      inCar: S.inCar,
      x: S.px,
      y: S.py,
      z: S.pz,
      yaw: S.yaw,
      speed: S.inCar ? S.carSpeed : S.speed,
      walkPhase: S.walkPhase,
      carKind: S.carKind,
      carColor: S.carColor,
      carPitch: S.carPitch,
      carRoll: S.carRoll
    };
  };
  window.__Q4_STREET_PLAY_HORN = function () { playHorn(true); };
})();
