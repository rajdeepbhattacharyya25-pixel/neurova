(() => {
  "use strict";

  const COLORS = {
    "Perfect Merger": "#9DBD87",
    "Partial Erosion": "#D3A16B",
    "Catastrophic Disruption": "#C97A63",
    "Hit-and-Run": "#7CA3B0",
  };

  // log-scaled sliders: slider value is log10 of the input value
  const LOG = new Set(["target_mass_me", "mass_ratio", "impact_velocity_kms"]);
  const KEYS = [
    "target_mass_me",
    "mass_ratio",
    "target_density",
    "projectile_density",
    "impact_velocity_kms",
    "impact_angle_deg",
  ];
  const LIMITS = {
    target_mass_me: [0.0005, 10.0],
    mass_ratio: [0.01, 1.0],
    target_density: [500.0, 9000.0],
    projectile_density: [500.0, 9000.0],
    impact_velocity_kms: [0.05, 150.0],
    impact_angle_deg: [0.0, 90.0],
  };

  const PRESETS = [
    { name: "Moon-forming giant impact", v: [0.9, 0.12, 5200, 4500, 10, 45] },
    { name: "Gentle accretion", v: [1.0, 0.05, 3500, 3500, 12, 30] },
    { name: "Grazing hit-and-run", v: [0.8, 0.3, 5000, 5000, 14, 58] },
    { name: "Head-on catastrophe", v: [0.5, 0.8, 3000, 3000, 30, 5] },
    { name: "Icy dwarf-planet impact", v: [0.0022, 0.12, 1900, 1700, 1.5, 45] },
  ];

  const $ = (id) => document.getElementById(id);
  const num = {};
  const rng = {};
  KEYS.forEach((k) => {
    num[k] = $(k);
    rng[k] = $(k + "_r");
  });

  const T_CONTACT = 0.55;
  let approachPhase = T_CONTACT; // 0..0.55 = approach, 0.55 = contact, 0.55..1 = outcome
  let replayRaf = null;
  let lastResult = null;
  let activePresetIdx = 0;
  let phaseCacheKey = null;
  let lastPhaseData = null;
  let phaseController = null;

  const clamp = (k, v) => {
    const [lo, hi] = LIMITS[k];
    return Math.min(hi, Math.max(lo, v));
  };

  const fmt = (x, d = 3) => {
    if (x === 0) return "0";
    const a = Math.abs(x);
    if (a >= 1e6 || a < 1e-3) return x.toExponential(2);
    return a >= 100 ? String(Math.round(x)) : Number(x.toPrecision(d)).toString();
  };

  const fmtBounded = (k, x, d = 4) => {
    const [lo, hi] = LIMITS[k];
    const s = fmt(clamp(k, x), d);
    const parsed = parseFloat(s);
    if (!Number.isFinite(parsed) || parsed < lo || parsed > hi) {
      return String(clamp(k, x));
    }
    return s;
  };

  // Deterministic Mission ID derived from the 6 collision inputs
  function computeMissionId(vals) {
    const str = KEYS.map((k) => Number(vals[k]).toPrecision(3)).join("|");
    let h = 2166136261;
    for (let i = 0; i < str.length; i += 1) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return "NV-" + (h >>> 0).toString(16).toUpperCase().padStart(8, "0").slice(0, 6);
  }

  function updateHeaderTelemetry(vals) {
    const missionEl = $("mission-id");
    if (missionEl) missionEl.textContent = computeMissionId(vals);

    const coordsEl = $("sim-coords");
    if (coordsEl) {
      const thetaDisplay = Math.round(vals.impact_angle_deg * 10) / 10;
      coordsEl.textContent =
        `COORDS: M_T ${fmt(vals.target_mass_me, 3)} M_E · ` +
        `V ${fmt(vals.impact_velocity_kms, 3)} KM/S · ` +
        `THETA ${thetaDisplay} DEG`;
    }
  }

  function startUtcClock() {
    const utcEl = $("utc-clock");
    if (!utcEl) return;
    const tick = () => {
      utcEl.textContent = new Date().toISOString().slice(11, 19);
    };
    tick();
    setInterval(tick, 1000);
  }

  function applyLimits(serverLimits) {
    Object.entries(serverLimits).forEach(([k, bounds]) => {
      if (!Array.isArray(bounds) || bounds.length !== 2 || !num[k]) return;
      const [lo, hi] = bounds;
      LIMITS[k] = [lo, hi];
      num[k].min = String(lo);
      num[k].max = String(hi);
      if (LOG.has(k)) {
        rng[k].min = Math.log10(lo).toFixed(6);
        rng[k].max = Math.log10(hi).toFixed(6);
      } else {
        rng[k].min = String(lo);
        rng[k].max = String(hi);
        if (k === "impact_angle_deg") {
          rng[k].step = "0.1";
          num[k].step = "any";
        }
      }
    });
  }

  function setPresetHighlight(idx) {
    activePresetIdx = idx;
    const buttons = $("presets").querySelectorAll("button");
    buttons.forEach((btn, i) => {
      btn.classList.toggle("is-active", i === idx);
    });
  }

  function setValues(vals, presetIdx = -1) {
    KEYS.forEach((k, i) => {
      const bounded = clamp(k, vals[i]);
      num[k].value = fmtBounded(k, bounded, 4);
      rng[k].value = LOG.has(k) ? Math.log10(bounded) : bounded;
    });
    setPresetHighlight(presetIdx);
  }

  function readValues() {
    const out = {};
    KEYS.forEach((k) => {
      out[k] = parseFloat(num[k].value);
    });
    return out;
  }

  function validateClient(payload) {
    for (const k of KEYS) {
      const v = payload[k];
      const [lo, hi] = LIMITS[k];
      if (!Number.isFinite(v)) {
        return `INPUT ERROR // Enter a valid finite number for ${k.replaceAll("_", " ")}.`;
      }
      if (v < lo || v > hi) {
        return `INPUT ERROR // ${k.replaceAll("_", " ")} must be within [${lo}, ${hi}].`;
      }
    }
    return null;
  }

  // keep slider <-> number box in sync
  KEYS.forEach((k) => {
    rng[k].addEventListener("input", () => {
      const raw = LOG.has(k) ? Math.pow(10, parseFloat(rng[k].value)) : parseFloat(rng[k].value);
      const bounded = clamp(k, raw);
      num[k].value = fmtBounded(k, bounded, 4);
      setPresetHighlight(-1);
      schedule();
    });
    num[k].addEventListener("input", () => {
      const v = parseFloat(num[k].value);
      if (Number.isFinite(v) && (!LOG.has(k) || v > 0)) {
        rng[k].value = LOG.has(k) ? Math.log10(clamp(k, v)) : clamp(k, v);
      }
      setPresetHighlight(-1);
      schedule();
    });
    num[k].addEventListener("change", () => {
      clearTimeout(timer);
      predict(true);
    });
  });

  let timer = null;
  let activeController = null;

  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(() => predict(false), 300);
  }

  async function predict(syncActiveInput = false) {
    const payload = readValues();
    const err = $("error");
    const warn = $("warn");
    const out = $("out");
    const clientErr = validateClient(payload);
    if (clientErr) {
      err.textContent = clientErr;
      err.hidden = false;
      warn.hidden = true;
      return;
    }

    err.hidden = true;
    warn.hidden = true;
    if (activeController) activeController.abort();
    activeController = new AbortController();

    try {
      const res = await fetch("/api/predict", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: activeController.signal,
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Request failed");
      lastResult = data;
      render(data, syncActiveInput);
      out.hidden = false;
      if (syncActiveInput) {
        playImpactAnimation();
      }
    } catch (e) {
      if (e.name === "AbortError") return;
      out.hidden = true;
      err.textContent = "SYSTEM ERROR // " + e.message;
      err.hidden = false;
    }
  }

  function render(d, syncActiveInput = false) {
    updateHeaderTelemetry(d.inputs_used);

    const chip = $("chip");
    chip.textContent = d.prediction;
    chip.style.background = COLORS[d.prediction] || "#9DBD87";
    $("conf").textContent = (d.confidence * 100).toFixed(1) + "% CONFIDENCE";
    const stampEl = $("run-stamp");
    if (stampEl) {
      stampEl.textContent = "EPOCH " + new Date().toISOString().slice(11, 19) + " UTC";
    }
    $("desc").textContent = d.description;

    const bars = $("bars");
    bars.replaceChildren();
    Object.entries(d.probabilities)
      .sort((a, b) => b[1] - a[1])
      .forEach(([name, p]) => {
        const row = document.createElement("div");
        row.className = "bar";
        const label = document.createElement("span");
        label.textContent = name.toUpperCase();
        const track = document.createElement("div");
        track.className = "track";
        const fill = document.createElement("div");
        fill.className = "fill";
        fill.style.transform = `scaleX(${Math.max(0, Math.min(1, p)).toFixed(4)})`;
        fill.style.background = COLORS[name] || "#9DBD87";
        track.appendChild(fill);
        const pct = document.createElement("span");
        pct.className = "pct";
        pct.textContent = (p * 100).toFixed(1) + "%";
        row.append(label, track, pct);
        bars.appendChild(row);
      });

    const x = d.derived;
    $("remnant").textContent = (d.largest_remnant_fraction * 100).toFixed(1) + "% total";
    const p10 = typeof d.remnant_p10 === "number" ? d.remnant_p10 : d.largest_remnant_fraction;
    const p90 = typeof d.remnant_p90 === "number" ? d.remnant_p90 : d.largest_remnant_fraction;
    const bandEl = $("remnant-band");
    if (bandEl) {
      bandEl.textContent = `P10-P90: ${(p10 * 100).toFixed(1)}%-${(p90 * 100).toFixed(1)}%`;
    }
    const fillEl = $("band-fill");
    const ptEl = $("band-pt");
    if (fillEl && ptEl) {
      fillEl.style.left = (p10 * 100).toFixed(1) + "%";
      fillEl.style.width = Math.max(1.5, (p90 - p10) * 100).toFixed(1) + "%";
      ptEl.style.left = (d.largest_remnant_fraction * 100).toFixed(1) + "%";
    }
    $("vesc").textContent = x.escape_velocity_kms.toFixed(2) + " km/s";
    $("vratio").textContent = x.velocity_over_escape.toFixed(2);
    $("qratio").textContent = fmt(x.energy_ratio_q_over_qstar, 3);
    $("alpha").textContent = (x.interacting_fraction * 100).toFixed(0) + "%";
    const physRem =
      typeof d.physics_remnant_fraction === "number"
        ? ` (${(d.physics_remnant_fraction * 100).toFixed(0)}%)`
        : "";
    $("ref").textContent = d.physics_reference + physRem;

    if (d.warnings.length) {
      $("warn").textContent = "BOUNDARY NOTICE // " + d.warnings.join(" ");
      $("warn").hidden = false;
      const clampedVel = d.inputs_used.impact_velocity_kms;
      if (clampedVel) {
        rng.impact_velocity_kms.value = Math.log10(clamp("impact_velocity_kms", clampedVel));
        if (syncActiveInput || document.activeElement !== num.impact_velocity_kms) {
          num.impact_velocity_kms.value = fmtBounded("impact_velocity_kms", clampedVel, 4);
        }
      }
    }
    if (!syncActiveInput) {
      draw(d);
    }
    ensurePhaseSpace(d);
  }

  // Resample polyline at uniform Keplerian travel time (dt = ds / v(r))
  function resampleByPhysicalTime(rawPts, rSum, uEff, nOut) {
    if (rawPts.length <= 2) return rawPts;
    const times = [0];
    let totalT = 0;
    const uSqMinus1 = uEff * uEff - 1;
    const speedAt = (pt) => {
      const r = Math.hypot(pt.x, pt.y);
      return Math.sqrt(Math.max(1e-4, uSqMinus1 + rSum / Math.max(r, rSum * 0.1)));
    };
    let vPrev = speedAt(rawPts[0]);
    for (let i = 1; i < rawPts.length; i += 1) {
      const ds = Math.hypot(rawPts[i].x - rawPts[i - 1].x, rawPts[i].y - rawPts[i - 1].y);
      const vCur = speedAt(rawPts[i]);
      totalT += ds / Math.max(0.5 * (vPrev + vCur), 1e-6);
      times.push(totalT);
      vPrev = vCur;
    }
    if (totalT <= 1e-9) return rawPts;
    const out = [];
    let k = 0;
    for (let j = 0; j < nOut; j += 1) {
      const targetT = (totalT * j) / (nOut - 1);
      while (k < times.length - 2 && times[k + 1] < targetT) k += 1;
      const dt = times[k + 1] - times[k];
      const f = dt > 1e-12 ? (targetT - times[k]) / dt : 0;
      out.push({
        x: rawPts[k].x * (1 - f) + rawPts[k + 1].x * f,
        y: rawPts[k].y * (1 - f) + rawPts[k + 1].y * f,
      });
    }
    return out;
  }

  // Locate the conic parameter where a branch starting inside bounds first crosses out
  function findConicBoundaryPhi(phiInside, phiLimit, evalFn, insideFn, steps = 400) {
    let prevPhi = phiInside;
    for (let i = 1; i <= steps; i += 1) {
      const phi = phiInside + ((phiLimit - phiInside) * i) / steps;
      if (!insideFn(evalFn(phi))) {
        let good = prevPhi;
        let bad = phi;
        for (let b = 0; b < 24; b += 1) {
          const mid = 0.5 * (good + bad);
          if (insideFn(evalFn(mid))) good = mid;
          else bad = mid;
        }
        return good;
      }
      prevPhi = phi;
    }
    return phiLimit;
  }

  // Unified volume-conserving largest-remnant radius using actual rho_t, rho_p, and mass_ratio
  function computeRemnantRadiusPx(Rt, Rp, massRatio, rhoT, rhoP, remFrac) {
    const mTargetFrac = 1.0 / (1.0 + massRatio);
    const volRatio = massRatio * (rhoT / Math.max(rhoP, 1e-6));
    let volInTargetUnits;
    if (remFrac <= mTargetFrac) {
      volInTargetUnits = Math.max(0, remFrac / mTargetFrac);
    } else {
      const projAccretedFrac = Math.min(1, (remFrac - mTargetFrac) / Math.max(1e-9, 1 - mTargetFrac));
      volInTargetUnits = 1.0 + projAccretedFrac * volRatio;
    }
    // Preserve exact V_rem = V_t + f_acc * V_p when unfloored, without artificial upper/lower clamps
    const rtVol = Rt * Rt * Rt;
    const rpVol = Rp * Rp * Rp;
    const physicalRatio = Math.cbrt(Math.max(0, volInTargetUnits));
    if (remFrac <= mTargetFrac || Math.abs(rpVol / Math.max(rtVol, 1e-9) - volRatio) < 1e-3) {
      return Rt * physicalRatio;
    }
    const projAccretedFrac = Math.min(1, (remFrac - mTargetFrac) / Math.max(1e-9, 1 - mTargetFrac));
    return Math.cbrt(rtVol + projAccretedFrac * rpVol);
  }

  // ---- Two-body Keplerian hyperbolic/parabolic orbit geometry --------------
  function computeOrbitPoints(rt, rp, thetaDeg, vRatio, maxDistKm, options = {}) {
    const rSum = rt + rp;
    const theta = (thetaDeg * Math.PI) / 180;
    const sinT = Math.sin(theta);
    const u = Math.max(vRatio, 1.0);
    const includeExit = options.includeExit !== undefined ? Boolean(options.includeExit) : true;
    const bounds = options.bounds || {
      inMinX: -0.538 * maxDistKm,
      inMaxX: maxDistKm,
      inMinY: -0.508 * maxDistKm,
      inMaxY: 0.298 * maxDistKm,
      outMinX: -0.573 * maxDistKm,
      outMaxX: 1.064 * maxDistKm,
      outMinY: -0.544 * maxDistKm,
      outMaxY: 0.333 * maxDistKm,
    };

    // Dimensionless conic parameters normalized by rSum = R_t + R_p
    const pNorm = 2 * u * u * sinT * sinT;
    const eSq = 1 + 4 * (u * u - 1) * u * u * sinT * sinT;
    const e = Math.sqrt(Math.max(1.0, eSq));

    const postPoints = [];

    if (sinT < 1e-3) {
      // Head-on radial infall along +x toward contact at (rSum, 0)
      const raw = [];
      const steps = 60;
      const startX = Math.min(maxDistKm, bounds.inMaxX);
      for (let i = 0; i <= steps; i += 1) {
        const frac = i / steps;
        const r = startX * (1 - frac) + rSum * frac;
        raw.push({ x: r, y: 0 });
      }
      return { points: resampleByPhysicalTime(raw, rSum, u, 64), postPoints, e };
    }

    const cosArg = Math.max(-1, Math.min(1, (pNorm - 1) / e));
    const omega = theta + Math.acos(cosArg);
    const cosAsymp = Math.max(-0.999999, Math.min(0, -1 / e));
    const phiAsymp = omega - Math.acos(cosAsymp);

    const evalIn = (phi) => {
      const denom = 1 + e * Math.cos(phi - omega);
      if (denom <= 1e-6) return null;
      const r = (rSum * pNorm) / denom;
      return { x: r * Math.cos(phi), y: -r * Math.sin(phi), r };
    };
    const insideIn = (pt) =>
      pt !== null &&
      pt.x >= bounds.inMinX &&
      pt.x <= bounds.inMaxX &&
      pt.y >= bounds.inMinY &&
      pt.y <= bounds.inMaxY;

    const phiStart = findConicBoundaryPhi(theta, phiAsymp + 1e-5, evalIn, insideIn);
    const nRawIn = 180;
    const rawIn = [];
    for (let i = 0; i <= nRawIn; i += 1) {
      const phi = phiStart + ((theta - phiStart) * i) / nRawIn;
      const pt = evalIn(phi);
      if (pt) {
        rawIn.push({
          x: pt.x,
          y: Math.max(bounds.inMinY, Math.min(bounds.inMaxY, pt.y)),
        });
      }
    }
    const points = resampleByPhysicalTime(rawIn, rSum, u, 96);

    // Grazing Hit-and-Run escape hyperbola with periapsis at contact (phi = theta, r = rSum)
    // so separation monotonically increases (r >= R_t + R_p) out to the viewport edge.
    if (includeExit) {
      const uOut = Math.max(1.12, u * (0.55 + 0.45 * sinT));
      const eOut = 2 * uOut * uOut - 1;
      const cosExitAsymp = Math.max(-0.999999, Math.min(0, -1 / eOut));
      const phiExitLimit = theta + Math.acos(cosExitAsymp) - 1e-5;

      const evalOut = (phi) => {
        const denom = 1 + eOut * Math.cos(phi - theta);
        if (denom <= 1e-6) return null;
        const r = (rSum * (1 + eOut)) / denom;
        return { x: r * Math.cos(phi), y: -r * Math.sin(phi), r };
      };
      const insideOut = (pt) =>
        pt !== null &&
        pt.x >= bounds.outMinX &&
        pt.x <= bounds.outMaxX &&
        pt.y >= bounds.outMinY &&
        pt.y <= bounds.outMaxY;

      const phiEnd = findConicBoundaryPhi(theta, phiExitLimit, evalOut, insideOut);
      const nRawOut = 160;
      const rawOut = [];
      for (let i = 0; i <= nRawOut; i += 1) {
        const phi = theta + ((phiEnd - theta) * i) / nRawOut;
        const pt = evalOut(phi);
        if (pt) rawOut.push({ x: pt.x, y: pt.y });
      }
      const resampledOut = resampleByPhysicalTime(rawOut, rSum, uOut, 64);
      resampledOut.forEach((pt) => postPoints.push(pt));
    }

    return { points, postPoints, e };
  }

  function draw(d) {
    const c = $("viz");
    if (!c) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const W = 560;
    const H = 300;
    if (c.width !== W * dpr || c.height !== H * dpr) {
      c.width = W * dpr;
      c.height = H * dpr;
    }
    const g = c.getContext("2d");
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, W, H);

    // 1. Subtle coordinate grid background
    g.fillStyle = "#0A100F";
    g.fillRect(0, 0, W, H);

    const gridStep = 28;
    g.strokeStyle = "rgba(157, 189, 135, 0.07)";
    g.lineWidth = 1;
    for (let gx = gridStep; gx < W; gx += gridStep) {
      g.beginPath();
      g.moveTo(gx, 0);
      g.lineTo(gx, H);
      g.stroke();
    }
    for (let gy = gridStep; gy < H; gy += gridStep) {
      g.beginPath();
      g.moveTo(0, gy);
      g.lineTo(W, gy);
      g.stroke();
    }

    const rt = d.derived.target_radius_km;
    const rp = d.derived.projectile_radius_km;
    const rSum = rt + rp;
    const thetaDeg = d.inputs_used.impact_angle_deg;
    const theta = (thetaDeg * Math.PI) / 180;
    const b = d.derived.impact_parameter;
    const bCrit = d.derived.critical_impact_parameter;
    const vRatio = d.derived.velocity_over_escape;
    const isHitAndRun = d.prediction === "Hit-and-Run";

    // Target anchor placed with generous incoming approach field on right
    const viewExtentKm = Math.max(rSum * 3.1, rt * 3.6);
    const scale = Math.min((W - 120) / (viewExtentKm * 1.35), (H - 56) / (rSum * 2.5));
    const Rt = Math.max(rt * scale, 10);
    const Rp = Math.max(rp * scale, 5);
    const RsumPx = (rt + rp) * scale;

    const cx = 206;
    const cy = Math.round(H * 0.62);

    // 2. Principal reticle axes centered on target
    g.strokeStyle = "rgba(157, 189, 135, 0.16)";
    g.lineWidth = 1;
    g.beginPath();
    g.moveTo(12, cy);
    g.lineTo(W - 12, cy);
    g.moveTo(cx, 12);
    g.lineTo(cx, H - 12);
    g.stroke();

    // 3. Concentric contact ring (R_t + R_p) and outer 2*(R_t + R_p) range ring
    g.strokeStyle = "rgba(157, 189, 135, 0.24)";
    g.setLineDash([3, 4]);
    g.beginPath();
    g.arc(cx, cy, RsumPx, 0, Math.PI * 2);
    g.stroke();

    g.strokeStyle = "rgba(157, 189, 135, 0.10)";
    g.beginPath();
    g.arc(cx, cy, RsumPx * 2, -Math.PI * 0.55, 0.2);
    g.stroke();
    g.setLineDash([]);

    // 4. Critical grazing corridor b_crit line (y = cy - b_crit * (Rt + Rp))
    const yCrit = cy - bCrit * RsumPx;
    g.strokeStyle = "rgba(211, 161, 107, 0.45)";
    g.setLineDash([4, 4]);
    g.beginPath();
    g.moveTo(cx, yCrit);
    g.lineTo(W - 16, yCrit);
    g.stroke();
    g.setLineDash([]);

    g.fillStyle = "#D3A16B";
    g.font = "500 9.5px 'Azeret Mono', monospace";
    g.fillText(`B_CRIT = ${bCrit.toFixed(2)}`, W - 108, yCrit - 5);

    // Monospace corner telemetry legend placed in bottom-left clear of approach & grazing exit
    const legW = 148;
    const legH = 68;
    const legX = 10;
    const legY = H - legH - 10;
    g.fillStyle = "rgba(10, 16, 15, 0.85)";
    g.fillRect(legX, legY, legW, legH);
    g.strokeStyle = "rgba(157, 189, 135, 0.24)";
    g.lineWidth = 1;
    g.strokeRect(legX, legY, legW, legH);

    const projColor = COLORS[d.prediction] || "#D3A16B";
    g.font = "500 9.2px 'Azeret Mono', monospace";
    g.fillStyle = "#9DBD87";
    g.fillText(`TARGET R  ${rt.toFixed(0)} KM`, legX + 8, legY + 16);
    g.fillStyle = projColor;
    g.fillText(`PROJ R    ${rp.toFixed(0)} KM`, legX + 8, legY + 31);
    g.fillStyle = "#E4EAE5";
    g.fillText(`V/V_ESC   ${vRatio.toFixed(2)}`, legX + 8, legY + 46);
    g.fillStyle = "#A4B3A8";
    g.fillText(`ALPHA     ${(d.derived.interacting_fraction * 100).toFixed(0)}% MASS`, legX + 8, legY + 61);

    // 5. Compute Keplerian hyperbolic/parabolic incoming trajectory
    const maxDistKm = (W - cx - 22) / Math.max(scale, 1e-6);
    const orbitBounds = {
      inMinX: (12 - cx) / scale,
      inMaxX: maxDistKm,
      inMinY: (12 - cy) / scale,
      inMaxY: (H - 12 - cy) / scale,
      outMinX: -cx / scale,
      outMaxX: (W - cx) / scale,
      outMinY: -cy / scale,
      outMaxY: (H - cy) / scale,
    };
    const orbit = computeOrbitPoints(rt, rp, thetaDeg, vRatio, maxDistKm, {
      includeExit: isHitAndRun,
      bounds: orbitBounds,
    });

    const telemEl = $("viz-telemetry");
    const isOutcome = approachPhase > T_CONTACT;
    const approachU = Math.min(1.0, approachPhase / T_CONTACT);
    const kOut = isOutcome ? (approachPhase - T_CONTACT) / (1.0 - T_CONTACT) : 0.0;
    if (telemEl) {
      const stageLabel = !isOutcome
        ? approachPhase >= T_CONTACT - 0.02
          ? "CONTACT"
          : "APPROACH"
        : d.prediction.toUpperCase();
      telemEl.textContent = `${stageLabel} · B/B_CRIT ${(b / bCrit).toFixed(2)} · ECC ${orbit.e.toFixed(2)}`;
    }

    // Post-contact grazing escape trajectory strictly for Hit-and-Run
    if (isHitAndRun && orbit.postPoints.length > 1) {
      g.strokeStyle = "rgba(124, 163, 176, 0.52)";
      g.lineWidth = 1.25;
      g.setLineDash([4, 4]);
      g.beginPath();
      orbit.postPoints.forEach((pt, idx) => {
        const sx = cx + pt.x * scale;
        const sy = cy + pt.y * scale;
        if (idx === 0) g.moveTo(sx, sy);
        else g.lineTo(sx, sy);
      });
      g.stroke();
      g.setLineDash([]);
    }

    // Incoming trajectory curve
    if (orbit.points.length > 1) {
      g.strokeStyle = isOutcome ? "rgba(157, 189, 135, 0.34)" : "rgba(157, 189, 135, 0.68)";
      g.lineWidth = 1.5;
      g.beginPath();
      orbit.points.forEach((pt, idx) => {
        const sx = cx + pt.x * scale;
        const sy = cy + pt.y * scale;
        if (idx === 0) g.moveTo(sx, sy);
        else g.lineTo(sx, sy);
      });
      g.stroke();
    }

    // 6. Position projectile along trajectory according to approachU [0..1]
    let projWorld = { x: rSum * Math.cos(theta), y: -rSum * Math.sin(theta) };
    let tangentWorld = { x: -Math.sin(theta), y: -Math.cos(theta) };
    if (orbit.points.length >= 2) {
      const idxFloat = approachU * (orbit.points.length - 1);
      const i0 = Math.floor(idxFloat);
      const i1 = Math.min(orbit.points.length - 1, i0 + 1);
      const frac = idxFloat - i0;
      projWorld = {
        x: orbit.points[i0].x * (1 - frac) + orbit.points[i1].x * frac,
        y: orbit.points[i0].y * (1 - frac) + orbit.points[i1].y * frac,
      };
      if (i0 < 3) {
        const fwdIdx = Math.min(orbit.points.length - 1, i0 + 3);
        const tailPt = orbit.points[i0];
        const headPt = orbit.points[fwdIdx];
        tangentWorld = { x: headPt.x - tailPt.x, y: headPt.y - tailPt.y };
      } else {
        const prevIdx = Math.max(0, i0 - 3);
        const prevPt = orbit.points[prevIdx];
        tangentWorld = { x: projWorld.x - prevPt.x, y: projWorld.y - prevPt.y };
      }
    }

    const px = cx + projWorld.x * scale;
    const py = cy + projWorld.y * scale;

    // Center-to-center line of impact at contact
    const contactPx = cx + RsumPx * Math.cos(theta);
    const contactPy = cy - RsumPx * Math.sin(theta);
    g.strokeStyle = "rgba(157, 189, 135, 0.36)";
    g.lineWidth = 1;
    g.beginPath();
    g.moveTo(cx, cy);
    g.lineTo(contactPx, contactPy);
    g.stroke();

    // Target body (restrained editorial sphere with crisp vector rim)
    const drawObservatoryBody = (x, y, r, fillInner, fillOuter, strokeColor, alpha = 1) => {
      if (r <= 0.5 || alpha <= 0.02) return;
      g.save();
      g.globalAlpha = alpha;
      const grd = g.createRadialGradient(x - r * 0.25, y - r * 0.25, r * 0.08, x, y, r);
      grd.addColorStop(0, fillInner);
      grd.addColorStop(1, fillOuter);
      g.fillStyle = grd;
      g.beginPath();
      g.arc(x, y, r, 0, Math.PI * 2);
      g.fill();

      g.strokeStyle = strokeColor;
      g.lineWidth = 1.3;
      g.stroke();

      const tick = Math.min(4, r * 0.35);
      g.lineWidth = 0.8;
      g.beginPath();
      g.moveTo(x - tick, y);
      g.lineTo(x + tick, y);
      g.moveTo(x, y - tick);
      g.lineTo(x, y + tick);
      g.stroke();
      g.restore();
    };

    const remFrac = d.largest_remnant_fraction;

    if (!isOutcome) {
      drawObservatoryBody(cx, cy, Rt, "#223A2E", "#101A16", "#9DBD87");
      drawObservatoryBody(px, py, Rp, "#3A3122", "#161410", projColor);

      const vx = tangentWorld.x;
      const vy = tangentWorld.y;
      const vLen = Math.hypot(vx, vy);
      if (vLen > 1e-6) {
        const ux = vx / vLen;
        const uy = vy / vLen;
        const vecLen = Math.min(44, 18 + Math.log10(Math.max(vRatio, 1) + 1) * 26);
        const ax = px + ux * (Rp + vecLen);
        const ay = py + uy * (Rp + vecLen);
        g.strokeStyle = "#E4EAE5";
        g.lineWidth = 1.25;
        g.beginPath();
        g.moveTo(px + ux * Rp, py + uy * Rp);
        g.lineTo(ax, ay);
        g.stroke();

        const head = 6;
        const ang = Math.atan2(uy, ux);
        g.fillStyle = "#E4EAE5";
        g.beginPath();
        g.moveTo(ax, ay);
        g.lineTo(ax - head * Math.cos(ang - 0.45), ay - head * Math.sin(ang - 0.45));
        g.lineTo(ax - head * Math.cos(ang + 0.45), ay - head * Math.sin(ang + 0.45));
        g.closePath();
        g.fill();
      }
    } else {
      const impX = cx + Rt * Math.cos(theta);
      const impY = cy - Rt * Math.sin(theta);

      const shockR = 6 + kOut * Math.max(Rt * 1.9, 58);
      const shockAlpha = Math.max(0, (1 - kOut) * 0.72);
      if (shockAlpha > 0.02) {
        g.save();
        g.strokeStyle = projColor;
        g.globalAlpha = shockAlpha;
        g.lineWidth = 1.4;
        g.beginPath();
        g.arc(impX, impY, shockR, 0, Math.PI * 2);
        g.stroke();
        g.restore();
      }

      const drawDebris = (count, originX, originY, baseAngle, spread, maxDist, color, minAngle = -Infinity, maxAngle = Infinity) => {
        g.save();
        g.fillStyle = color;
        for (let i = 0; i < count; i += 1) {
          const seed = Math.sin(i * 12.9898 + 78.233) * 43758.5453;
          const rnd1 = seed - Math.floor(seed);
          const seed2 = Math.sin(i * 41.123 + 19.7) * 19341.13;
          const rnd2 = seed2 - Math.floor(seed2);
          const a = Math.max(minAngle, Math.min(maxAngle, baseAngle + (rnd1 - 0.5) * spread));
          const dist = (0.25 + 0.75 * rnd2) * maxDist * Math.pow(kOut, 0.75);
          const dx = originX + Math.cos(a) * dist;
          const dy = originY + Math.sin(a) * dist;
          const sz = 1.4 + (i % 3) * 0.85;
          g.globalAlpha = Math.max(0.18, 0.9 - kOut * 0.55);
          g.fillRect(dx - sz / 2, dy - sz / 2, sz, sz);
        }
        g.restore();
      };

      const massRatio = d.inputs_used.mass_ratio;
      const rhoT = d.inputs_used.target_density;
      const rhoP = d.inputs_used.projectile_density;
      const mTargetFrac = 1.0 / (1.0 + massRatio);
      const mProjFrac = 1.0 - mTargetFrac;
      const qRatio = Math.max(0, d.derived.energy_ratio_q_over_qstar || 0);
      const alpha = Math.max(0, Math.min(1, d.derived.interacting_fraction || 0));

      // Unified volume-conserving remnant radius and angle-aligned target recoil
      const rTargetFinal = Math.max(2.5, computeRemnantRadiusPx(Rt, Rp, massRatio, rhoT, rhoP, remFrac));
      const recoilMag = (3.5 + 6.5 * mProjFrac) * (isHitAndRun ? 0.55 : 1.0) * kOut;
      const rx = cx - recoilMag * Math.cos(theta);
      const ry = cy + recoilMag * Math.sin(theta);

      // Debris count scales smoothly with ejected mass fraction (1 - remFrac)
      const ejectedFrac = Math.max(0, Math.min(1, 1 - remFrac));
      const debrisCount = Math.max(2, Math.round(3 + 56 * ejectedFrac));
      // Outward surface normal on canvas (+y down) is -theta; forward grazing shear is -PI/2 - theta
      const outNormal = -theta;
      const outerMinAngle = outNormal - Math.PI * 0.5;
      const outerMaxAngle = outNormal + Math.PI * 0.5;
      const sinT = Math.sin(theta);

      if (d.prediction === "Perfect Merger") {
        const mergeProgress = Math.min(1, kOut / 0.5);
        const rMerged = Rt + (rTargetFinal - Rt) * mergeProgress;
        const mx = contactPx * (1 - mergeProgress) + rx * mergeProgress;
        const my = contactPy * (1 - mergeProgress) + ry * mergeProgress;
        drawObservatoryBody(rx, ry, rMerged, "#2A4737", "#101A16", "#9DBD87");
        if (mergeProgress < 0.95) {
          drawObservatoryBody(mx, my, Rp * (1 - mergeProgress * 0.75), "#3A3122", "#161410", projColor, 1 - mergeProgress);
        }
        const mergeBase = outNormal - 0.25 * (Math.PI * 0.5) * sinT;
        drawDebris(debrisCount, impX, impY, mergeBase, 1.1, Math.max(Rt * 1.1, 36), "#9DBD87", outerMinAngle, outerMaxAngle);
      } else if (d.prediction === "Partial Erosion") {
        const rCore = Rt + (rTargetFinal - Rt) * kOut;
        drawObservatoryBody(rx, ry, rCore, "#263F31", "#101A16", "#D3A16B");
        if (kOut < 0.35) {
          const p = kOut / 0.35;
          drawObservatoryBody(
            contactPx * (1 - p) + impX * p,
            contactPy * (1 - p) + impY * p,
            Rp * (1 - p),
            "#3A3122",
            "#161410",
            "#D3A16B",
            1 - p
          );
        }
        const erosionBase = outNormal - (Math.PI * 0.25) * sinT;
        const erosionSpread = Math.PI * (0.85 - 0.35 * sinT);
        drawDebris(debrisCount, impX, impY, erosionBase, erosionSpread, Math.max(Rt * 2.2, 85), "#D3A16B", outerMinAngle, outerMaxAngle);
      } else if (d.prediction === "Catastrophic Disruption") {
        const shatterProgress = Math.min(1, kOut * 1.25);
        const rCore = Rt + (rTargetFinal - Rt) * shatterProgress;
        drawObservatoryBody(rx, ry, rCore, "#36231D", "#120D0C", "#C97A63");
        if (kOut < 0.28) {
          const p = kOut / 0.28;
          drawObservatoryBody(contactPx, contactPy, Rp * (1 - 0.6 * p), "#3A3122", "#161410", "#C97A63", 1 - p);
        }
        drawDebris(debrisCount, rx, ry, 0, Math.PI * 2, Math.max(Rt * 2.8, 115), "#C97A63");
      } else {
        const settleProgress = Math.min(1, kOut / 0.5);
        const rCore = Rt + (rTargetFinal - Rt) * settleProgress;
        drawObservatoryBody(rx, ry, rCore, "#223A2E", "#101A16", "#9DBD87");

        const accretedProjFrac = remFrac > mTargetFrac ? Math.min(1, (remFrac - mTargetFrac) / Math.max(1e-9, mProjFrac)) : 0;
        const projKeepFrac = Math.max(0.15, (1 - accretedProjFrac) * (1 - 0.35 * Math.min(1, qRatio) * (0.35 + 0.65 * alpha)));
        const rProjFinal = Math.max(2.5, Rp * Math.cbrt(projKeepFrac));
        const rProjCur = Rp + (rProjFinal - Rp) * settleProgress;

        let escWorld = { x: rSum * Math.cos(theta) - kOut * rSum * 1.6, y: -rSum * Math.sin(theta) - kOut * rSum * 0.35 };
        let escTangent = { x: -Math.sin(theta), y: -Math.cos(theta) };
        const exitPad = rProjCur + 10;
        const visExit = orbit.postPoints.filter((pt) => {
          const sx = cx + pt.x * scale;
          const sy = cy + pt.y * scale;
          return sx >= exitPad && sx <= W - exitPad && sy >= exitPad && sy <= H - exitPad;
        });
        const exitTrack = visExit.length >= 2 ? visExit : orbit.postPoints;
        if (exitTrack.length >= 2) {
          const pFloat = kOut * (exitTrack.length - 1);
          const j0 = Math.floor(pFloat);
          const j1 = Math.min(exitTrack.length - 1, j0 + 1);
          const pf = pFloat - j0;
          escWorld = {
            x: exitTrack[j0].x * (1 - pf) + exitTrack[j1].x * pf,
            y: exitTrack[j0].y * (1 - pf) + exitTrack[j1].y * pf,
          };
          const prevJ = Math.max(0, j0 - 3);
          const nextJ = Math.min(exitTrack.length - 1, prevJ + 4);
          escTangent = {
            x: exitTrack[nextJ].x - exitTrack[prevJ].x,
            y: exitTrack[nextJ].y - exitTrack[prevJ].y,
          };
        }
        const ex = cx + escWorld.x * scale;
        const ey = cy + escWorld.y * scale;
        drawObservatoryBody(ex, ey, rProjCur, "#29383E", "#101618", "#7CA3B0");

        const evLen = Math.hypot(escTangent.x, escTangent.y);
        if (evLen > 1e-6) {
          const eux = escTangent.x / evLen;
          const euy = escTangent.y / evLen;
          const eVecLen = Math.min(34, 14 + Math.log10(Math.max(vRatio, 1) + 1) * 20);
          const eax = ex + eux * (rProjCur + eVecLen);
          const eay = ey + euy * (rProjCur + eVecLen);
          g.strokeStyle = "#7CA3B0";
          g.lineWidth = 1.15;
          g.beginPath();
          g.moveTo(ex + eux * rProjCur, ey + euy * rProjCur);
          g.lineTo(eax, eay);
          g.stroke();
          const eHead = 5;
          const eAng = Math.atan2(euy, eux);
          g.fillStyle = "#7CA3B0";
          g.beginPath();
          g.moveTo(eax, eay);
          g.lineTo(eax - eHead * Math.cos(eAng - 0.45), eay - eHead * Math.sin(eAng - 0.45));
          g.lineTo(eax - eHead * Math.cos(eAng + 0.45), eay - eHead * Math.sin(eAng + 0.45));
          g.closePath();
          g.fill();
        }

        const hrBase = outNormal - Math.PI * 0.28;
        const hrSpread = Math.PI * 0.44;
        drawDebris(debrisCount, impX, impY, hrBase, hrSpread, Math.max(Rt * 1.6, 65), "#7CA3B0", outerMinAngle, outNormal);
      }
    }
  }

  // ---- Live Regime Phase-Space Plot (v/v_esc vs impact parameter b) --------
  const PHASE_PAD = { left: 54, right: 16, top: 14, bottom: 32 };
  const PHASE_COLORS = [
    "rgba(157, 189, 135, 0.36)",
    "rgba(211, 161, 107, 0.34)",
    "rgba(201, 122, 99, 0.36)",
    "rgba(124, 163, 176, 0.36)",
  ];

  async function ensurePhaseSpace(d) {
    const inp = d.inputs_used;
    const vRatio = d.derived.velocity_over_escape;
    const vMaxBucket = vRatio > 10 ? Math.min(200, Math.ceil((vRatio * 1.15) / 5) * 5) : 10;
    const key = [
      inp.target_mass_me.toPrecision(4),
      inp.mass_ratio.toPrecision(4),
      Math.round(inp.target_density),
      Math.round(inp.projectile_density),
      vMaxBucket,
    ].join("|");

    if (key === phaseCacheKey && lastPhaseData) {
      drawPhaseSpace(lastPhaseData, d);
      return;
    }

    if (phaseController) phaseController.abort();
    phaseController = new AbortController();
    try {
      const res = await fetch("/api/phase_space", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          target_mass_me: inp.target_mass_me,
          mass_ratio: inp.mass_ratio,
          target_density: inp.target_density,
          projectile_density: inp.projectile_density,
          v_max_ratio: vMaxBucket,
        }),
        signal: phaseController.signal,
      });
      if (!res.ok) return;
      const ps = await res.json();
      phaseCacheKey = key;
      lastPhaseData = ps;
      drawPhaseSpace(ps, d);
    } catch (_) {
      /* ignore aborted or optional phase-space error */
    }
  }

  function drawPhaseSpace(ps, d) {
    const c = $("phase-viz");
    if (!c) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const W = 560;
    const H = 236;
    if (c.width !== W * dpr || c.height !== H * dpr) {
      c.width = W * dpr;
      c.height = H * dpr;
    }
    const g = c.getContext("2d");
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = "#0A100F";
    g.fillRect(0, 0, W, H);

    const pw = W - PHASE_PAD.left - PHASE_PAD.right;
    const ph = H - PHASE_PAD.top - PHASE_PAD.bottom;
    const x0 = PHASE_PAD.left;
    const y0 = PHASE_PAD.top;

    const bVals = ps.b_values;
    const vRatios = ps.v_ratios;
    const vMinLog = Math.log10(vRatios[0]);
    const vMaxLog = Math.log10(vRatios[vRatios.length - 1]);

    const bToX = (b) => x0 + Math.max(0, Math.min(1, b)) * pw;
    const vToY = (vr) => {
      const lv = Math.log10(Math.max(1.0, vr));
      const frac = (lv - vMinLog) / Math.max(vMaxLog - vMinLog, 1e-6);
      return y0 + ph * (1 - Math.max(0, Math.min(1, frac)));
    };

    const nb = bVals.length;
    const nv = vRatios.length;
    const cellW = pw / nb + 0.6;
    for (let r = 0; r < nv; r += 1) {
      const yTop = r + 1 < nv ? vToY(Math.sqrt(vRatios[r] * vRatios[r + 1])) : y0;
      const yBot = r > 0 ? vToY(Math.sqrt(vRatios[r] * vRatios[r - 1])) : y0 + ph;
      const cellH = Math.max(1, yBot - yTop + 0.6);
      for (let col = 0; col < nb; col += 1) {
        const cls = ps.grid[r][col];
        g.fillStyle = PHASE_COLORS[cls] || PHASE_COLORS[0];
        g.fillRect(x0 + (col / nb) * pw, yTop, cellW, cellH);
      }
    }

    g.strokeStyle = "rgba(157, 189, 135, 0.28)";
    g.lineWidth = 1;
    g.strokeRect(x0, y0, pw, ph);

    const xCrit = bToX(ps.b_crit);
    const yHr = vToY(ps.hr_velocity);
    g.strokeStyle = "#D3A16B";
    g.lineWidth = 1.2;
    g.setLineDash([4, 4]);
    g.beginPath();
    g.moveTo(xCrit, y0);
    g.lineTo(xCrit, y0 + ph);
    if (ps.hr_velocity <= vRatios[nv - 1]) {
      g.moveTo(xCrit, yHr);
      g.lineTo(x0 + pw, yHr);
    }
    g.stroke();
    g.setLineDash([]);

    g.font = "500 9px 'Azeret Mono', monospace";
    g.fillStyle = "#D3A16B";
    g.fillText(`b_crit=${ps.b_crit.toFixed(2)}`, Math.min(xCrit + 4, x0 + pw - 74), y0 + 12);

    g.fillStyle = "#7E9184";
    [0, 0.2, 0.4, 0.6, 0.8, 1.0].forEach((bt) => {
      const tx = bToX(bt);
      g.fillText(bt.toFixed(1), tx - 9, y0 + ph + 14);
    });
    g.fillText("IMPACT PARAMETER B = SIN(THETA)", x0 + pw / 2 - 96, H - 5);

    const yTicks = [1, 2, 5, 10, 20, 50, 100].filter((t) => t <= vRatios[nv - 1] * 1.02);
    yTicks.forEach((vt) => {
      const ty = vToY(vt);
      g.fillText(String(vt) + "x", 12, ty + 3);
      g.strokeStyle = "rgba(157, 189, 135, 0.12)";
      g.beginPath();
      g.moveTo(x0, ty);
      g.lineTo(x0 + pw, ty);
      g.stroke();
    });

    const curB = d.derived.impact_parameter;
    const curV = d.derived.velocity_over_escape;
    const cxPt = bToX(curB);
    const cyPt = vToY(curV);

    const phaseTelem = $("phase-telemetry");
    if (phaseTelem) {
      phaseTelem.textContent = `B ${curB.toFixed(2)} · V/V_ESC ${curV.toFixed(2)} (CLICK TO SAMPLE)`;
    }

    g.strokeStyle = "rgba(228, 234, 229, 0.65)";
    g.lineWidth = 1;
    g.beginPath();
    g.moveTo(cxPt, y0);
    g.lineTo(cxPt, y0 + ph);
    g.moveTo(x0, cyPt);
    g.lineTo(x0 + pw, cyPt);
    g.stroke();

    g.fillStyle = COLORS[d.prediction] || "#E4EAE5";
    g.strokeStyle = "#0A100F";
    g.lineWidth = 2;
    g.beginPath();
    g.arc(cxPt, cyPt, 5.5, 0, Math.PI * 2);
    g.fill();
    g.stroke();
  }

  const phaseCanvas = $("phase-viz");
  if (phaseCanvas) {
    phaseCanvas.addEventListener("click", (ev) => {
      if (!lastPhaseData) return;
      const rect = phaseCanvas.getBoundingClientRect();
      const sx = ((ev.clientX - rect.left) / rect.width) * 560;
      const sy = ((ev.clientY - rect.top) / rect.height) * 236;
      const pw = 560 - PHASE_PAD.left - PHASE_PAD.right;
      const ph = 236 - PHASE_PAD.top - PHASE_PAD.bottom;
      const bFrac = Math.max(0, Math.min(0.999, (sx - PHASE_PAD.left) / pw));
      const vFrac = Math.max(0, Math.min(1, 1 - (sy - PHASE_PAD.top) / ph));

      const vRatios = lastPhaseData.v_ratios;
      const vMinLog = Math.log10(vRatios[0]);
      const vMaxLog = Math.log10(vRatios[vRatios.length - 1]);
      const chosenVRatio = Math.pow(10, vMinLog + vFrac * (vMaxLog - vMinLog));
      const chosenTheta = (Math.asin(bFrac) * 180) / Math.PI;
      const chosenV = clamp("impact_velocity_kms", chosenVRatio * lastPhaseData.v_esc_kms);

      let thetaPrecise = clamp("impact_angle_deg", Math.round(chosenTheta * 10) / 10);
      const bCrit = lastPhaseData.b_crit;
      if (typeof bCrit === "number" && bCrit > 0 && bCrit < 1) {
        const bRounded = Math.sin((thetaPrecise * Math.PI) / 180);
        if (bFrac > bCrit && bRounded <= bCrit) {
          thetaPrecise = clamp("impact_angle_deg", Math.ceil(chosenTheta * 10) / 10);
        } else if (bFrac <= bCrit && bRounded > bCrit) {
          thetaPrecise = clamp("impact_angle_deg", Math.floor(chosenTheta * 10) / 10);
        }
      }
      num.impact_angle_deg.value = String(thetaPrecise);
      rng.impact_angle_deg.value = String(thetaPrecise);
      num.impact_velocity_kms.value = fmtBounded("impact_velocity_kms", chosenV, 4);
      rng.impact_velocity_kms.value = Math.log10(chosenV);
      setPresetHighlight(-1);
      predict(true);
    });
  }

  // ---- Timeline scrub & one-shot impact outcome replay -------------------
  function setPhase(val) {
    approachPhase = Math.max(0, Math.min(1, val));
    const slider = $("approach-phase");
    const readout = $("phase-readout");
    if (slider) slider.value = approachPhase.toFixed(2);
    if (readout) readout.textContent = "T=" + approachPhase.toFixed(2);
    if (lastResult) draw(lastResult);
  }

  function playImpactAnimation() {
    if (replayRaf) cancelAnimationFrame(replayRaf);
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reducedMotion) {
      setPhase(1.0);
      return;
    }
    const durationMs = 1750;
    const t0 = performance.now();
    setPhase(0.0);
    const step = (now) => {
      const u = Math.min(1, (now - t0) / durationMs);
      setPhase(u);
      if (u < 1) {
        replayRaf = requestAnimationFrame(step);
      } else {
        replayRaf = null;
      }
    };
    replayRaf = requestAnimationFrame(step);
  }

  const phaseSlider = $("approach-phase");
  if (phaseSlider) {
    phaseSlider.addEventListener("input", () => {
      if (replayRaf) {
        cancelAnimationFrame(replayRaf);
        replayRaf = null;
      }
      setPhase(parseFloat(phaseSlider.value));
    });
  }

  const resetBtn = $("reset-contact");
  if (resetBtn) {
    resetBtn.addEventListener("click", () => {
      if (replayRaf) {
        cancelAnimationFrame(replayRaf);
        replayRaf = null;
      }
      setPhase(T_CONTACT);
    });
  }

  const outcomeBtn = $("reset-outcome");
  if (outcomeBtn) {
    outcomeBtn.addEventListener("click", () => {
      if (replayRaf) {
        cancelAnimationFrame(replayRaf);
        replayRaf = null;
      }
      setPhase(1.0);
    });
  }

  const replayBtn = $("replay-approach");
  if (replayBtn) {
    replayBtn.addEventListener("click", playImpactAnimation);
  }

  // ---- presets -----------------------------------------------------------
  const box = $("presets");
  PRESETS.forEach((p, idx) => {
    const b = document.createElement("button");
    b.type = "button";
    const numSpan = document.createElement("span");
    numSpan.className = "preset-idx";
    numSpan.textContent = String(idx + 1).padStart(2, "0");
    b.appendChild(numSpan);
    b.appendChild(document.createTextNode(" " + p.name));
    b.addEventListener("click", () => {
      setValues(p.v, idx);
      predict(true);
    });
    box.appendChild(b);
  });

  $("form").addEventListener("submit", (e) => {
    e.preventDefault();
    predict(true);
  });
  window.addEventListener("resize", () => {
    if (lastResult) {
      draw(lastResult);
      if (lastPhaseData) drawPhaseSpace(lastPhaseData, lastResult);
    }
  });

  // ---- model metrics & interactive scroll-animated evaluation plots --------
  const EVAL_SHORT_NAMES = [
    ["PERFECT", "MERGER"],
    ["PARTIAL", "EROSION"],
    ["CATASTROPHIC", "DISRUPTION"],
    ["HIT-AND-", "RUN"],
  ];
  const EVAL_FULL_NAMES = [
    "Perfect Merger",
    "Partial Erosion",
    "Catastrophic Disruption",
    "Hit-and-Run",
  ];
  const EVAL_REGIME_COLORS = ["#9DBD87", "#D3A16B", "#C97A63", "#7CA3B0"];
  const SVG_NS = "http://www.w3.org/2000/svg";

  function svgEl(tag, attrs = {}) {
    const el = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) {
      el.setAttribute(k, String(v));
    }
    return el;
  }

  function clamp01(v) {
    return Math.max(0, Math.min(1, v));
  }

  function easeOutCubic(t) {
    const u = 1 - clamp01(t);
    return 1 - u * u * u;
  }

  function easeOutQuart(t) {
    const u = 1 - clamp01(t);
    return 1 - u * u * u * u;
  }

  function lerpColorRgb(hexA, hexB, t) {
    const a = parseInt(hexA.slice(1), 16);
    const b = parseInt(hexB.slice(1), 16);
    const u = clamp01(t);
    const r = Math.round(((a >> 16) & 255) + (((b >> 16) & 255) - ((a >> 16) & 255)) * u);
    const g = Math.round(((a >> 8) & 255) + (((b >> 8) & 255) - ((a >> 8) & 255)) * u);
    const bl = Math.round((a & 255) + ((b & 255) - (a & 255)) * u);
    return `rgb(${r}, ${g}, ${bl})`;
  }

  function showEvalTooltip(title, lines, clientX, clientY) {
    const tip = $("eval-tooltip");
    if (!tip) return;
    tip.replaceChildren();
    const tDiv = document.createElement("div");
    tDiv.className = "eval-tooltip-title";
    tDiv.textContent = title;
    tip.appendChild(tDiv);
    lines.forEach((line) => {
      const lDiv = document.createElement("div");
      lDiv.className = "eval-tooltip-sub";
      lDiv.textContent = line;
      tip.appendChild(lDiv);
    });
    tip.hidden = false;
    const rect = tip.getBoundingClientRect();
    const pad = 14;
    let left = clientX + pad;
    let top = clientY + pad;
    if (left + rect.width > window.innerWidth - 10) {
      left = Math.max(10, clientX - rect.width - pad);
    }
    if (top + rect.height > window.innerHeight - 10) {
      top = Math.max(10, clientY - rect.height - pad);
    }
    tip.style.left = `${left}px`;
    tip.style.top = `${top}px`;
  }

  function hideEvalTooltip() {
    const tip = $("eval-tooltip");
    if (tip) tip.hidden = true;
  }

  function mountConfusionMatrix(m, host) {
    if (!host || !Array.isArray(m.confusion_matrix)) return () => {};
    const cm = m.confusion_matrix;
    const rowSums = cm.map((row) => Math.max(1, row.reduce((a, b) => a + b, 0)));
    const perClass = (m.classification && m.classification.per_class) || {};
    const W = 480;
    const H = 304;
    const padL = 110;
    const padT = 20;
    const size = 244;
    const cellSz = size / 4;

    const svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}` });
    svg.appendChild(
      svgEl("text", {
        x: padL + size / 2,
        y: 13,
        fill: "#7E9184",
        "font-family": "Azeret Mono, monospace",
        "font-size": 9.5,
        "letter-spacing": "0.1em",
        "text-anchor": "middle",
      })
    ).textContent = "PREDICTED REGIME";

    const yAxisLbl = svgEl("text", {
      x: 13,
      y: padT + size / 2,
      fill: "#7E9184",
      "font-family": "Azeret Mono, monospace",
      "font-size": 9.5,
      "letter-spacing": "0.1em",
      "text-anchor": "middle",
      transform: `rotate(-90 13 ${padT + size / 2})`,
    });
    yAxisLbl.textContent = "ACTUAL REGIME";
    svg.appendChild(yAxisLbl);

    const cellUpdaters = [];
    for (let i = 0; i < 4; i += 1) {
      // Y-axis short label
      const yt = svgEl("text", {
        x: padL - 8,
        y: padT + i * cellSz + cellSz / 2 - 4,
        fill: "#A4B3A8",
        "font-family": "Azeret Mono, monospace",
        "font-size": 8.5,
        "text-anchor": "end",
      });
      EVAL_SHORT_NAMES[i].forEach((part, li) => {
        const ts = svgEl("tspan", { x: padL - 8, dy: li === 0 ? 0 : 10 });
        ts.textContent = part;
        yt.appendChild(ts);
      });
      svg.appendChild(yt);

      // X-axis short label
      const xt = svgEl("text", {
        x: padL + i * cellSz + cellSz / 2,
        y: padT + size + 14,
        fill: "#A4B3A8",
        "font-family": "Azeret Mono, monospace",
        "font-size": 7.0,
        "text-anchor": "middle",
      });
      EVAL_SHORT_NAMES[i].forEach((part, li) => {
        const ts = svgEl("tspan", { x: padL + i * cellSz + cellSz / 2, dy: li === 0 ? 0 : 9.5 });
        ts.textContent = part;
        xt.appendChild(ts);
      });
      svg.appendChild(xt);

      for (let j = 0; j < 4; j += 1) {
        const val = cm[i][j] / rowSums[i];
        const rawCount = cm[i][j];
        const cx = padL + j * cellSz;
        const cy = padT + i * cellSz;
        const g = svgEl("g", { class: "cm-cell", tabindex: 0 });
        const fillCol =
          val < 0.45
            ? lerpColorRgb("#0E1814", "#3E6247", val / 0.45)
            : lerpColorRgb("#3E6247", "#9DBD87", (val - 0.45) / 0.55);
        const rect = svgEl("rect", {
          x: cx + 1,
          y: cy + 1,
          width: cellSz - 2,
          height: cellSz - 2,
          fill: fillCol,
          stroke: i === j ? "rgba(157,189,135,0.65)" : "rgba(157,189,135,0.14)",
          "stroke-width": i === j ? 1.2 : 0.7,
        });
        const txt = svgEl("text", {
          x: cx + cellSz / 2,
          y: cy + cellSz / 2 + 4,
          fill: val > 0.52 ? "#0A100F" : "#E4EAE5",
          "font-family": "Azeret Mono, monospace",
          "font-size": 12.5,
          "font-weight": 600,
          "text-anchor": "middle",
        });
        txt.textContent = val.toFixed(2);
        g.append(rect, txt);

        const clsMeta = perClass[EVAL_FULL_NAMES[j]] || {};
        const precText = typeof clsMeta.precision === "number" ? `${(clsMeta.precision * 100).toFixed(1)}%` : "--";
        const f1Text = typeof clsMeta["f1-score"] === "number" ? clsMeta["f1-score"].toFixed(3) : "--";
        const activate = (ev) => {
          host.classList.add("has-hover");
          g.classList.add("is-active");
          rect.setAttribute("stroke", "#D3A16B");
          rect.setAttribute("stroke-width", "1.8");
          const bRect = g.getBoundingClientRect();
          const px = ev.clientX || bRect.left + bRect.width / 2;
          const py = ev.clientY || bRect.top + bRect.height / 2;
          showEvalTooltip(
            `${EVAL_FULL_NAMES[i]} -> ${EVAL_FULL_NAMES[j]}`,
            [
              `Row share: ${(val * 100).toFixed(1)}% (${rawCount.toLocaleString()} / ${rowSums[i].toLocaleString()})`,
              `Pred class precision: ${precText} · F1: ${f1Text}`,
            ],
            px,
            py
          );
        };
        const deactivate = () => {
          host.classList.remove("has-hover");
          g.classList.remove("is-active");
          rect.setAttribute("stroke", i === j ? "rgba(157,189,135,0.65)" : "rgba(157,189,135,0.14)");
          rect.setAttribute("stroke-width", i === j ? "1.2" : "0.7");
          hideEvalTooltip();
        };
        g.addEventListener("pointerenter", activate);
        g.addEventListener("pointermove", activate);
        g.addEventListener("pointerleave", deactivate);
        g.addEventListener("focus", activate);
        g.addEventListener("blur", deactivate);

        svg.appendChild(g);
        const stagger = (i + j) * 0.06;
        cellUpdaters.push((p) => {
          const local = easeOutCubic(clamp01((p - stagger) / 0.58));
          g.style.opacity = String(local);
          txt.textContent = (val * local).toFixed(2);
        });
      }
    }

    // Color scale bar
    const defs = svgEl("defs");
    const grad = svgEl("linearGradient", { id: "cm-scale-grad", x1: 0, y1: 1, x2: 0, y2: 0 });
    [
      [0, "#0E1814"],
      [0.45, "#3E6247"],
      [1, "#9DBD87"],
    ].forEach(([off, col]) => {
      grad.appendChild(svgEl("stop", { offset: `${off * 100}%`, "stop-color": col }));
    });
    defs.appendChild(grad);
    svg.appendChild(defs);
    const barX = padL + size + 18;
    svg.appendChild(
      svgEl("rect", {
        x: barX,
        y: padT,
        width: 11,
        height: size,
        fill: "url(#cm-scale-grad)",
        stroke: "rgba(157,189,135,0.28)",
        "stroke-width": 0.8,
      })
    );
    [0, 0.25, 0.5, 0.75, 1].forEach((tick) => {
      const ty = padT + size * (1 - tick);
      const tLbl = svgEl("text", {
        x: barX + 16,
        y: ty + 3,
        fill: "#7E9184",
        "font-family": "Azeret Mono, monospace",
        "font-size": 8.5,
      });
      tLbl.textContent = tick.toFixed(2);
      svg.appendChild(tLbl);
    });

    host.replaceChildren(svg);
    return (p) => cellUpdaters.forEach((fn) => fn(p));
  }

  function mountImportanceChart(m, host) {
    const items =
      Array.isArray(m.feature_importances) && m.feature_importances.length
        ? m.feature_importances
        : (m.top_features || []).map((d) => ({ feature: d.feature, mean: d.importance, std: 0 }));
    if (!host || !items.length) return () => {};

    const W = 540;
    const H = 310;
    const padL = 166;
    const padR = 46;
    const padT = 12;
    const padB = 34;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;
    const maxVal = Math.max(0.45, Math.max(...items.map((d) => d.mean + (d.std || 0))) * 1.08);
    const stepH = plotH / items.length;
    const barH = Math.max(8, stepH * 0.64);

    const svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}` });
    const ticks = [0, 0.1, 0.2, 0.3, 0.4];
    ticks.forEach((tk) => {
      if (tk > maxVal) return;
      const gx = padL + (tk / maxVal) * plotW;
      svg.appendChild(
        svgEl("line", {
          x1: gx,
          y1: padT,
          x2: gx,
          y2: padT + plotH,
          stroke: "rgba(157,189,135,0.12)",
          "stroke-dasharray": "2 2",
        })
      );
      const tl = svgEl("text", {
        x: gx,
        y: padT + plotH + 14,
        fill: "#7E9184",
        "font-family": "Azeret Mono, monospace",
        "font-size": 8.5,
        "text-anchor": "middle",
      });
      tl.textContent = tk.toFixed(1);
      svg.appendChild(tl);
    });

    svg.appendChild(
      svgEl("rect", {
        x: padL,
        y: padT,
        width: plotW,
        height: plotH,
        fill: "none",
        stroke: "rgba(157,189,135,0.22)",
        "stroke-width": 0.9,
      })
    );

    const xTitle = svgEl("text", {
      x: padL + plotW / 2,
      y: H - 4,
      fill: "#7E9184",
      "font-family": "Azeret Mono, monospace",
      "font-size": 9.5,
      "letter-spacing": "0.09em",
      "text-anchor": "middle",
    });
    xTitle.textContent = "DROP IN MACRO-F1 WHEN SHUFFLED (14 FEATURES)";
    svg.appendChild(xTitle);

    const rowUpdaters = [];
    items.forEach((item, idx) => {
      const cy = padT + idx * stepH + stepH / 2;
      const targetW = Math.max(2.2, (Math.max(0, item.mean) / maxVal) * plotW);
      const g = svgEl("g", { class: "imp-bar-group", tabindex: 0 });

      // Full-row transparent hit strip for effortless hover even on tiny feature bars
      const hit = svgEl("rect", {
        x: 0,
        y: cy - stepH / 2,
        width: W - 8,
        height: stepH,
        fill: "transparent",
      });
      const lbl = svgEl("text", {
        x: padL - 7,
        y: cy + 3,
        fill: idx < 3 ? "#E4EAE5" : "#A4B3A8",
        "font-family": "Azeret Mono, monospace",
        "font-size": 8.4,
        "text-anchor": "end",
      });
      lbl.textContent = item.feature.toUpperCase();

      const bar = svgEl("rect", {
        x: padL,
        y: cy - barH / 2,
        width: targetW,
        height: barH,
        fill: idx < 3 ? "#9DBD87" : "#6F8E65",
        stroke: "rgba(10, 16, 15, 0.7)",
        "stroke-width": 0.6,
      });

      const xLo = padL + (Math.max(0, item.mean - (item.std || 0)) / maxVal) * plotW;
      const xHi = padL + (Math.max(0, item.mean + (item.std || 0)) / maxVal) * plotW;
      const whisker = svgEl("line", {
        x1: xLo,
        y1: cy,
        x2: xHi,
        y2: cy,
        stroke: "#D3A16B",
        "stroke-width": 1.3,
      });
      const valTxt = svgEl("text", {
        x: padL + targetW + 6,
        y: cy + 3,
        fill: idx < 3 ? "#9DBD87" : "#7E9184",
        "font-family": "Azeret Mono, monospace",
        "font-size": 8.4,
      });
      valTxt.textContent = item.mean >= 0.001 ? item.mean.toFixed(3) : item.mean.toFixed(4);

      g.append(hit, lbl, bar, whisker, valTxt);

      const activate = (ev) => {
        host.classList.add("has-hover");
        g.classList.add("is-active");
        bar.setAttribute("fill", "#D3A16B");
        const bRect = g.getBoundingClientRect();
        const px = ev.clientX || bRect.left + bRect.width * 0.6;
        const py = ev.clientY || bRect.top;
        showEvalTooltip(
          `#${idx + 1} · ${item.feature.toUpperCase()}`,
          [
            `Macro-F1 drop: ${item.mean.toFixed(4)} ± ${(item.std || 0).toFixed(4)}`,
            idx < 3 ? "Primary physical regime boundary driver" : "Secondary conditioning signal",
          ],
          px,
          py
        );
      };
      const deactivate = () => {
        host.classList.remove("has-hover");
        g.classList.remove("is-active");
        bar.setAttribute("fill", idx < 3 ? "#9DBD87" : "#6F8E65");
        hideEvalTooltip();
      };
      g.addEventListener("pointerenter", activate);
      g.addEventListener("pointermove", activate);
      g.addEventListener("pointerleave", deactivate);
      g.addEventListener("focus", activate);
      g.addEventListener("blur", deactivate);

      svg.appendChild(g);
      const stagger = idx * 0.032;
      rowUpdaters.push((p) => {
        const local = easeOutCubic(clamp01((p - stagger) / 0.48));
        const curW = targetW * local;
        bar.setAttribute("width", curW.toFixed(2));
        valTxt.setAttribute("x", (padL + curW + 6).toFixed(2));
        valTxt.style.opacity = String(clamp01((local - 0.35) / 0.65));
        whisker.style.opacity = item.std > 0.0005 ? String(clamp01((local - 0.6) / 0.4)) : "0";
      });
    });

    host.replaceChildren(svg);
    return (p) => rowUpdaters.forEach((fn) => fn(p));
  }

  function mountRegressionCanvas(m, hostWrap) {
    const sc = m.regression_scatter;
    const canvas = $("chart-reg-canvas");
    if (!canvas || !hostWrap || !sc || !Array.isArray(sc.y_true)) return () => {};

    let hoveredIdx = -1;
    let lastProgress = 1;
    let cachedGeometry = null;

    const draw = (p) => {
      if (p < 0.85 && hoveredIdx !== -1) hoveredIdx = -1;
      lastProgress = p;
      const box = hostWrap.getBoundingClientRect();
      const cssW = Math.max(280, Math.floor(box.width - 20));
      const cssH = Math.max(220, Math.floor(box.height - 18));
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      if (canvas.width !== Math.round(cssW * dpr) || canvas.height !== Math.round(cssH * dpr)) {
        canvas.width = Math.round(cssW * dpr);
        canvas.height = Math.round(cssH * dpr);
      }

      const ctx = canvas.getContext("2d");
      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, cssW, cssH);

      const padL = 46;
      const padR = 14;
      const padT = 14;
      const padB = 34;
      const plotW = cssW - padL - padR;
      const plotH = cssH - padT - padB;
      const toX = (v) => padL + ((clamp01(v) + 0.02) / 1.04) * plotW;
      const toY = (v) => padT + plotH - ((clamp01(v) + 0.02) / 1.04) * plotH;

      cachedGeometry = { padL, padR, padT, padB, plotW, plotH, toX, toY };

      // Plot background & gridlines
      ctx.fillStyle = "#0D1512";
      ctx.fillRect(padL, padT, plotW, plotH);
      ctx.strokeStyle = "rgba(157, 189, 135, 0.12)";
      ctx.lineWidth = 1;
      ctx.font = '8.5px "Azeret Mono", monospace';
      ctx.fillStyle = "#7E9184";

      [0, 0.2, 0.4, 0.6, 0.8, 1.0].forEach((tk) => {
        const gx = toX(tk);
        const gy = toY(tk);
        ctx.beginPath();
        ctx.moveTo(gx, padT);
        ctx.lineTo(gx, padT + plotH);
        ctx.moveTo(padL, gy);
        ctx.lineTo(padL + plotW, gy);
        ctx.stroke();

        ctx.textAlign = "center";
        ctx.fillText(tk.toFixed(1), gx, padT + plotH + 13);
        ctx.textAlign = "right";
        ctx.fillText(tk.toFixed(1), padL - 6, gy + 3);
      });

      ctx.strokeStyle = "rgba(157, 189, 135, 0.26)";
      ctx.strokeRect(padL, padT, plotW, plotH);

      // Axis titles
      ctx.fillStyle = "#7E9184";
      ctx.textAlign = "center";
      ctx.fillText("ACTUAL LARGEST-REMNANT FRACTION", padL + plotW / 2, cssH - 4);
      ctx.save();
      ctx.translate(11, padT + plotH / 2);
      ctx.rotate(-Math.PI / 2);
      ctx.fillText("PREDICTED (WITH P10–P90 BANDS)", 0, 0);
      ctx.restore();

      // Animated dashed Y = X reference diagonal
      const lineP = easeOutCubic(clamp01(p / 0.48));
      if (lineP > 0) {
        const x0 = toX(0);
        const y0 = toY(0);
        const x1 = toX(lineP);
        const y1 = toY(lineP);
        ctx.save();
        ctx.strokeStyle = "#D3A16B";
        ctx.lineWidth = 1.4;
        ctx.setLineDash([5, 4]);
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.lineTo(x1, y1);
        ctx.stroke();
        ctx.restore();
      }

      // Progressive scatter & conformal P10-P90 bands
      const bandSet = new Set(sc.band_indices || []);
      const sweepT = easeOutCubic(clamp01((p - 0.1) / 0.86));
      const n = sc.y_true.length;
      const limitCount = Math.floor(n * sweepT);

      // Draw P10-P90 whiskers first behind points
      ctx.strokeStyle = "rgba(211, 161, 107, 0.28)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let i = 0; i < limitCount; i += 1) {
        if (!bandSet.has(i)) continue;
        const px = toX(sc.y_true[i]);
        const yLo = toY(sc.p10[i]);
        const yHi = toY(sc.p90[i]);
        ctx.moveTo(px, yLo);
        ctx.lineTo(px, yHi);
      }
      ctx.stroke();

      // Batched scatter dots colored by regime semantics (4 fill flushes/frame)
      for (let c = 0; c < 4; c += 1) {
        ctx.fillStyle = EVAL_REGIME_COLORS[c] || "#9DBD87";
        ctx.globalAlpha = 0.5;
        ctx.beginPath();
        for (let i = 0; i < limitCount; i += 1) {
          if ((sc.true_cls[i] || 0) !== c) continue;
          const px = toX(sc.y_true[i]);
          const py = toY(sc.y_pred[i]);
          const age = clamp01((limitCount - i) / Math.max(1, n * 0.08));
          const r = 1.9 * (0.45 + 0.55 * age);
          ctx.moveTo(px + r, py);
          ctx.arc(px, py, r, 0, Math.PI * 2);
        }
        ctx.fill();
      }
      ctx.globalAlpha = 1;

      // Active hover crosshair + P10-P90 interval highlight
      if (hoveredIdx >= 0 && hoveredIdx < n) {
        const px = toX(sc.y_true[hoveredIdx]);
        const py = toY(sc.y_pred[hoveredIdx]);
        const yLo = toY(sc.p10[hoveredIdx]);
        const yHi = toY(sc.p90[hoveredIdx]);

        ctx.save();
        ctx.strokeStyle = "rgba(157, 189, 135, 0.35)";
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(px, padT);
        ctx.lineTo(px, padT + plotH);
        ctx.moveTo(padL, py);
        ctx.lineTo(padL + plotW, py);
        ctx.stroke();

        ctx.setLineDash([]);
        ctx.strokeStyle = "#D3A16B";
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(px, yLo);
        ctx.lineTo(px, yHi);
        ctx.moveTo(px - 4, yLo);
        ctx.lineTo(px + 4, yLo);
        ctx.moveTo(px - 4, yHi);
        ctx.lineTo(px + 4, yHi);
        ctx.stroke();

        ctx.fillStyle = "#E4EAE5";
        ctx.strokeStyle = "#0A100F";
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(px, py, 4.2, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      }

      // Legend badge inside top-left
      ctx.fillStyle = "rgba(16, 26, 22, 0.9)";
      ctx.fillRect(padL + 8, padT + 8, 178, 36);
      ctx.strokeStyle = "rgba(157, 189, 135, 0.25)";
      ctx.strokeRect(padL + 8, padT + 8, 178, 36);
      ctx.fillStyle = "#D3A16B";
      ctx.textAlign = "left";
      ctx.fillText("-- IDEAL Y=X   | P10-P90", padL + 14, padT + 22);
      ctx.fillStyle = "#A4B3A8";
      ctx.fillText(
        `R2 ${m.regression.r2.toFixed(3)} · COV ${(m.regression.interval_coverage_80 * 100).toFixed(1)}%`,
        padL + 14,
        padT + 36
      );

      ctx.restore();
    };

    const showScatterPoint = (idx, clientX, clientY) => {
      const yt = sc.y_true[idx];
      const yp = sc.y_pred[idx];
      const lo = sc.p10[idx];
      const hi = sc.p90[idx];
      const clsName = EVAL_FULL_NAMES[sc.true_cls[idx]] || "Regime";
      const inBand = yt >= lo && yt <= hi;
      showEvalTooltip(
        `${clsName} · TEST SAMPLE`,
        [
          `Actual: ${(yt * 100).toFixed(1)}% · Predicted: ${(yp * 100).toFixed(1)}%`,
          `80% Band: [${(lo * 100).toFixed(1)}%, ${(hi * 100).toFixed(1)}%] · ${inBand ? "IN BAND" : "OUTSIDE"}`,
        ],
        clientX,
        clientY
      );
    };

    const onPointerMove = (ev) => {
      if (!cachedGeometry || lastProgress < 0.85) return;
      const rect = canvas.getBoundingClientRect();
      const mx = ev.clientX - rect.left;
      const my = ev.clientY - rect.top;
      const { toX, toY } = cachedGeometry;

      let bestIdx = -1;
      let bestDist2 = 22 * 22;
      for (let i = 0; i < sc.y_true.length; i += 1) {
        const dx = toX(sc.y_true[i]) - mx;
        const dy = toY(sc.y_pred[i]) - my;
        const d2 = dx * dx + dy * dy;
        if (d2 < bestDist2) {
          bestDist2 = d2;
          bestIdx = i;
        }
      }
      if (bestIdx !== hoveredIdx) {
        hoveredIdx = bestIdx;
        draw(lastProgress);
      }
      if (bestIdx >= 0) {
        showScatterPoint(bestIdx, ev.clientX, ev.clientY);
      } else {
        hideEvalTooltip();
      }
    };

    const onPointerLeave = () => {
      if (hoveredIdx !== -1) {
        hoveredIdx = -1;
        draw(lastProgress);
      }
      hideEvalTooltip();
    };

    const onKeyDown = (ev) => {
      if (lastProgress < 0.85 || !cachedGeometry) return;
      if (ev.key !== "ArrowRight" && ev.key !== "ArrowLeft") return;
      ev.preventDefault();
      const step = Math.max(1, Math.round(sc.y_true.length / 40));
      if (hoveredIdx < 0) {
        hoveredIdx = ev.key === "ArrowRight" ? 0 : sc.y_true.length - 1;
      } else {
        hoveredIdx = (hoveredIdx + (ev.key === "ArrowRight" ? step : -step) + sc.y_true.length) % sc.y_true.length;
      }
      draw(lastProgress);
      const rect = canvas.getBoundingClientRect();
      const px = rect.left + cachedGeometry.toX(sc.y_true[hoveredIdx]);
      const py = rect.top + cachedGeometry.toY(sc.y_pred[hoveredIdx]);
      showScatterPoint(hoveredIdx, px, py);
    };

    canvas.addEventListener("pointermove", onPointerMove);
    canvas.addEventListener("pointerleave", onPointerLeave);
    hostWrap.addEventListener("keydown", onKeyDown);
    hostWrap.addEventListener("blur", onPointerLeave);
    window.addEventListener("resize", () => draw(lastProgress));
    return draw;
  }

  function mountDistributionChart(m, host) {
    const trainCounts =
      Array.isArray(m.dataset.train_class_counts) && m.dataset.train_class_counts.length === 4
        ? m.dataset.train_class_counts
        : EVAL_FULL_NAMES.map((c) => Math.round((m.dataset.class_balance[c] || 0.25) * m.dataset.train));
    const testCounts = Array.isArray(m.dataset.test_class_counts) ? m.dataset.test_class_counts : null;
    if (!host) return () => {};

    const W = 480;
    const H = 296;
    const padL = 56;
    const padR = 16;
    const padT = 18;
    const padB = 46;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;
    const maxCnt = Math.max(12000, Math.ceil(Math.max(...trainCounts) * 1.15 / 1000) * 1000);
    const totalTrain = Math.max(1, trainCounts.reduce((a, b) => a + b, 0));

    const svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}` });
    [0, 3000, 6000, 9000, 12000].forEach((tk) => {
      if (tk > maxCnt) return;
      const gy = padT + plotH - (tk / maxCnt) * plotH;
      svg.appendChild(
        svgEl("line", {
          x1: padL,
          y1: gy,
          x2: padL + plotW,
          y2: gy,
          stroke: "rgba(157,189,135,0.12)",
          "stroke-dasharray": "2 2",
        })
      );
      const lbl = svgEl("text", {
        x: padL - 7,
        y: gy + 3,
        fill: "#7E9184",
        "font-family": "Azeret Mono, monospace",
        "font-size": 8.5,
        "text-anchor": "end",
      });
      lbl.textContent = tk.toLocaleString();
      svg.appendChild(lbl);
    });

    svg.appendChild(
      svgEl("rect", {
        x: padL,
        y: padT,
        width: plotW,
        height: plotH,
        fill: "none",
        stroke: "rgba(157,189,135,0.22)",
        "stroke-width": 0.9,
      })
    );

    const yAxis = svgEl("text", {
      x: 13,
      y: padT + plotH / 2,
      fill: "#7E9184",
      "font-family": "Azeret Mono, monospace",
      "font-size": 9,
      "letter-spacing": "0.09em",
      "text-anchor": "middle",
      transform: `rotate(-90 13 ${padT + plotH / 2})`,
    });
    yAxis.textContent = "SAMPLES (TRAIN SPLIT)";
    svg.appendChild(yAxis);

    const groupW = plotW / 4;
    const barW = groupW * 0.56;
    const colUpdaters = [];

    trainCounts.forEach((cnt, idx) => {
      const cx = padL + idx * groupW + groupW / 2;
      const colHex = EVAL_REGIME_COLORS[idx];
      const fullH = (cnt / maxCnt) * plotH;
      const g = svgEl("g", { class: "dist-bar-col", tabindex: 0 });

      const bar = svgEl("rect", {
        x: cx - barW / 2,
        y: padT + plotH - fullH,
        width: barW,
        height: fullH,
        fill: colHex,
        stroke: "#0A100F",
        "stroke-width": 0.8,
      });
      const valTxt = svgEl("text", {
        x: cx,
        y: padT + plotH - fullH - 6,
        fill: "#E4EAE5",
        "font-family": "Azeret Mono, monospace",
        "font-size": 10.5,
        "font-weight": 600,
        "text-anchor": "middle",
      });
      valTxt.textContent = cnt.toLocaleString();

      const xLbl = svgEl("text", {
        x: cx,
        y: padT + plotH + 15,
        fill: "#A4B3A8",
        "font-family": "Azeret Mono, monospace",
        "font-size": 8.5,
        "text-anchor": "middle",
      });
      EVAL_SHORT_NAMES[idx].forEach((part, li) => {
        const ts = svgEl("tspan", { x: cx, dy: li === 0 ? 0 : 10 });
        ts.textContent = part;
        xLbl.appendChild(ts);
      });

      g.append(bar, valTxt, xLbl);

      const pct = ((cnt / totalTrain) * 100).toFixed(1);
      const testLine = testCounts
        ? `Test split: ${testCounts[idx].toLocaleString()} rows (${((testCounts[idx] / Math.max(1, m.dataset.test)) * 100).toFixed(1)}%)`
        : `Overall share: ${pct}%`;
      const activate = (ev) => {
        host.classList.add("has-hover");
        g.classList.add("is-active");
        bar.setAttribute("stroke", "#E4EAE5");
        bar.setAttribute("stroke-width", "1.4");
        const bRect = g.getBoundingClientRect();
        const px = ev.clientX || bRect.left + bRect.width / 2;
        const py = ev.clientY || bRect.top;
        showEvalTooltip(
          EVAL_FULL_NAMES[idx],
          [`Train split: ${cnt.toLocaleString()} samples (${pct}%)`, testLine],
          px,
          py
        );
      };
      const deactivate = () => {
        host.classList.remove("has-hover");
        g.classList.remove("is-active");
        bar.setAttribute("stroke", "#0A100F");
        bar.setAttribute("stroke-width", "0.8");
        hideEvalTooltip();
      };
      g.addEventListener("pointerenter", activate);
      g.addEventListener("pointermove", activate);
      g.addEventListener("pointerleave", deactivate);
      g.addEventListener("focus", activate);
      g.addEventListener("blur", deactivate);

      svg.appendChild(g);
      const stagger = idx * 0.085;
      colUpdaters.push((p) => {
        const local = easeOutQuart(clamp01((p - stagger) / 0.56));
        const curH = fullH * local;
        bar.setAttribute("y", (padT + plotH - curH).toFixed(2));
        bar.setAttribute("height", curH.toFixed(2));
        valTxt.setAttribute("y", (padT + plotH - curH - 6).toFixed(2));
        valTxt.textContent = Math.round(cnt * local).toLocaleString();
      });
    });

    host.replaceChildren(svg);
    return (p) => colUpdaters.forEach((fn) => fn(p));
  }

  function setupEvalChoreography(m, kpiCounterUpdaters) {
    const section = $("eval-section");
    const replayBtn = $("replay-eval-plots");
    const drawFns = [
      mountConfusionMatrix(m, $("chart-cm")),
      mountImportanceChart(m, $("chart-imp")),
      mountRegressionCanvas(m, $("chart-reg-wrap")),
      mountDistributionChart(m, $("chart-dist")),
    ];

    let rafId = null;
    const renderAllAt = (p) => {
      kpiCounterUpdaters.forEach((fn) => fn(p));
      drawFns.forEach((fn) => fn(p));
    };

    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const play = () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
      if (section) {
        section.classList.remove("eval-anim-pending");
        section.classList.add("is-revealed");
      }
      if (reducedMotion) {
        renderAllAt(1);
        return;
      }
      const start = performance.now();
      const durationMs = 1220;
      const step = (now) => {
        const t = clamp01((now - start) / durationMs);
        renderAllAt(t);
        if (t < 1) {
          rafId = requestAnimationFrame(step);
        } else {
          rafId = null;
        }
      };
      renderAllAt(0);
      rafId = requestAnimationFrame(step);
    };

    if (replayBtn) {
      replayBtn.addEventListener("click", () => {
        if (section) {
          section.classList.remove("is-revealed");
          void section.offsetWidth;
        }
        play();
      });
    }

    if (reducedMotion || !section || typeof IntersectionObserver !== "function") {
      if (section) section.classList.add("is-revealed");
      renderAllAt(1);
      return;
    }

    // Play once when scrolled into view, starting from cleanly hidden pending state
    section.classList.add("eval-anim-pending");
    renderAllAt(0);
    let hasPlayed = false;
    const io = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting && !hasPlayed) {
            hasPlayed = true;
            io.disconnect();
            play();
            break;
          }
        }
      },
      { threshold: 0.16 }
    );
    io.observe(section);
  }

  async function loadMetrics() {
    const errNode = $("metrics-error");
    try {
      const res = await fetch("/api/metrics");
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const m = await res.json();
      const tiles = [
        ["Test accuracy", m.classification.accuracy * 100, (v) => `${v.toFixed(1)}%`],
        ["Macro F1", m.classification.macro_f1, (v) => v.toFixed(3)],
        ["Remnant R\u00b2", m.regression.r2, (v) => v.toFixed(3)],
        ["Remnant MAE", m.regression.mae * 100, (v) => `${v.toFixed(1)} pts`],
        ["Training rows", m.dataset.train, (v) => Math.round(v).toLocaleString()],
      ];
      const metricsEl = $("metrics");
      metricsEl.replaceChildren();
      const kpiCounterUpdaters = [];
      tiles.forEach(([k, targetVal, fmtFn], idx) => {
        const card = document.createElement("div");
        card.className = "metric";
        card.style.setProperty("--stagger-idx", String(idx));
        const span = document.createElement("span");
        span.textContent = k;
        const b = document.createElement("b");
        b.textContent = fmtFn(targetVal);
        card.append(span, b);
        metricsEl.appendChild(card);
        kpiCounterUpdaters.push((p) => {
          const val = targetVal * easeOutCubic(p);
          b.textContent = fmtFn(val);
        });
      });
      const cov = typeof m.regression.interval_coverage_80 === "number"
        ? ` · P10-P90 COVERAGE ${(m.regression.interval_coverage_80 * 100).toFixed(1)}%`
        : "";
      const dis = typeof m.classification.reconciled_disagreement_rate === "number"
        ? ` · BOUNDARY DISAGREEMENT ${(m.classification.reconciled_disagreement_rate * 100).toFixed(1)}%`
        : "";
      $("model-note").textContent =
        `SELECTED MODEL // ${m.selected_model.toUpperCase()} (5-FOLD NESTED CV MACRO-F1 ` +
        `${m.model_selection[m.selected_model].mean.toFixed(3)})${cov}${dis} · RAW-INPUT ABLATION: ` +
        `${(m.ablation.raw_only_accuracy * 100).toFixed(1)}% ACCURACY.`;
      errNode.hidden = true;
      setupEvalChoreography(m, kpiCounterUpdaters);
    } catch (_) {
      errNode.textContent = "TELEMETRY NOTICE // Could not load training metrics from /api/metrics.";
      errNode.hidden = false;
    }
  }

  function splitTitleIntoLetters(titleEl) {
    const text = (titleEl.textContent || "").trim();
    if (!text) return;
    const frag = document.createDocumentFragment();
    let charIdx = 0;
    const words = text.split(/\s+/);
    words.forEach((word, wIdx) => {
      const wordSpan = document.createElement("span");
      wordSpan.className = "doom-word";
      wordSpan.setAttribute("aria-hidden", "true");
      for (const ch of word) {
        const chSpan = document.createElement("span");
        chSpan.className = "doom-char";
        chSpan.style.setProperty("--char-idx", String(charIdx));
        chSpan.textContent = ch;
        wordSpan.appendChild(chSpan);
        charIdx += 1;
      }
      frag.appendChild(wordSpan);
      if (wIdx < words.length - 1) {
        const space = document.createElement("span");
        space.className = "doom-space";
        space.setAttribute("aria-hidden", "true");
        space.textContent = " ";
        frag.appendChild(space);
      }
    });
    titleEl.replaceChildren(frag);
  }

  async function initDoomLoader() {
    const loader = $("doom-loader");
    if (!loader) {
      document.body.classList.remove("is-loading");
      return;
    }

    const titleEl = $("doom-title");
    if (titleEl) splitTitleIntoLetters(titleEl);

    const paths = loader.querySelectorAll(".doom-draw");
    paths.forEach((path) => {
      const len = typeof path.getTotalLength === "function" ? Math.ceil(path.getTotalLength()) : 260;
      path.style.setProperty("--path-len", String(len));
      path.style.strokeDasharray = String(len);
      path.style.strokeDashoffset = String(len);
      if (path.dataset.delay) path.style.setProperty("--draw-delay", `${path.dataset.delay}ms`);
      if (path.dataset.dur) path.style.setProperty("--draw-dur", `${path.dataset.dur}ms`);
    });

    const pctEl = $("doom-pct");
    let dismissed = false;
    let exitTimer = null;
    let hardCapTimer = null;
    let pctRaf = null;

    const finishHide = () => {
      loader.hidden = true;
      document.body.classList.remove("is-loading");
    };

    const dismiss = () => {
      if (dismissed) return;
      dismissed = true;
      if (exitTimer) clearTimeout(exitTimer);
      if (hardCapTimer) clearTimeout(hardCapTimer);
      if (pctRaf) cancelAnimationFrame(pctRaf);
      if (pctEl) pctEl.textContent = "100%";
      document.removeEventListener("keydown", onKeyDown);
      loader.classList.add("is-exiting");
      document.body.classList.remove("is-loading");
      loader.addEventListener("transitionend", finishHide, { once: true });
      setTimeout(finishHide, 320);
    };

    const onKeyDown = (ev) => {
      if (ev.key === "Escape") dismiss();
    };
    loader.addEventListener("click", dismiss);
    document.addEventListener("keydown", onKeyDown);

    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reducedMotion) {
      loader.classList.add("is-active");
      if (pctEl) pctEl.textContent = "100%";
      exitTimer = setTimeout(dismiss, 240);
      return;
    }

    const tStart = performance.now();
    hardCapTimer = setTimeout(dismiss, 1950);

    if (document.fonts && typeof document.fonts.load === "function") {
      try {
        await Promise.race([
          document.fonts.load('400 42px "Neonderthaw"'),
          new Promise((resolve) => setTimeout(resolve, 180)),
        ]);
      } catch (_) {
        /* continue cleanly with fallback timing */
      }
    }
    if (dismissed) return;

    void loader.offsetWidth;
    loader.classList.add("is-active");

    const fillDurationMs = 1500;
    const animT0 = performance.now() + 40;
    const updatePct = (now) => {
      if (dismissed) return;
      const ratio = Math.min(1, Math.max(0, (now - animT0) / fillDurationMs));
      const pct = Math.round(ratio * 100);
      if (pctEl) pctEl.textContent = String(pct).padStart(3, "0") + "%";
      if (ratio < 1) {
        pctRaf = requestAnimationFrame(updatePct);
      }
    };
    pctRaf = requestAnimationFrame(updatePct);

    const elapsedFontWait = performance.now() - tStart;
    const visibleDelayMs = Math.max(1380, Math.min(1600, 1620 - elapsedFontWait));
    exitTimer = setTimeout(dismiss, visibleDelayMs);
  }

  function mountDoomWatermark() {
    const stage = $("doom-watermark-stage");
    const sourceSvg = document.querySelector("#doom-loader .doom-portrait");
    if (!stage || !sourceSvg) return;

    const svg = sourceSvg.cloneNode(true);
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("focusable", "false");

    const idMap = {};
    svg.querySelectorAll("[id]").forEach((node) => {
      const oldId = node.getAttribute("id");
      const newId = `wm-${oldId}`;
      idMap[oldId] = newId;
      node.setAttribute("id", newId);
    });

    const refAttrs = ["fill", "mask", "stroke", "clip-path"];
    svg.querySelectorAll("*").forEach((node) => {
      refAttrs.forEach((attr) => {
        const val = node.getAttribute(attr);
        if (!val || !val.startsWith("url(#")) return;
        const refId = val.slice(5, -1);
        if (idMap[refId]) {
          node.setAttribute(attr, `url(#${idMap[refId]})`);
        }
      });
      if (node.classList.contains("doom-draw")) {
        node.style.strokeDasharray = "";
        node.style.strokeDashoffset = "";
      }
    });

    stage.replaceChildren(svg);
  }

  function initSectionTabs() {
    const links = Array.from(document.querySelectorAll(".top-nav a[data-nav-target]"));
    if (!links.length) return;

    const sections = links
      .map((link) => ({ id: link.dataset.navTarget, el: document.getElementById(link.dataset.navTarget) }))
      .filter((item) => item.el);
    if (!sections.length) return;

    let activeId = sections[0].id;
    let lockUntil = 0;

    const setActive = (targetId) => {
      activeId = targetId;
      links.forEach((link) => {
        const isCurrent = link.dataset.navTarget === targetId;
        link.classList.toggle("is-active", isCurrent);
        if (isCurrent) {
          link.setAttribute("aria-current", "location");
        } else {
          link.removeAttribute("aria-current");
        }
      });
    };

    links.forEach((link) => {
      link.addEventListener("click", () => {
        const targetId = link.dataset.navTarget;
        if (!targetId) return;
        lockUntil = performance.now() + 450;
        setActive(targetId);
      });
    });

    const syncFromScroll = () => {
      if (performance.now() < lockUntil) return;
      const docEl = document.documentElement;
      if (window.innerHeight + window.scrollY >= docEl.scrollHeight - 24) {
        if (activeId !== "site-footer") setActive("site-footer");
        return;
      }
      const cutoff = 140;
      let nextId = sections[0].id;
      for (const sec of sections) {
        if (sec.el.getBoundingClientRect().top <= cutoff) {
          nextId = sec.id;
        }
      }
      if (nextId !== activeId) setActive(nextId);
    };

    let scrollRaf = null;
    window.addEventListener("scroll", () => {
      if (scrollRaf !== null) return;
      scrollRaf = requestAnimationFrame(() => {
        scrollRaf = null;
        syncFromScroll();
      });
    }, { passive: true });

    syncFromScroll();
  }

  async function init() {
    mountDoomWatermark();
    initDoomLoader();
    initSectionTabs();
    startUtcClock();
    try {
      const res = await fetch("/api/limits");
      if (res.ok) applyLimits(await res.json());
    } catch (_) {
      /* keep default LIMITS */
    }
    setValues(PRESETS[0].v, 0);
    updateHeaderTelemetry(readValues());
    predict(true);
    loadMetrics();
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(() => {
        if (lastResult) {
          draw(lastResult);
          if (lastPhaseData) drawPhaseSpace(lastPhaseData, lastResult);
        }
      });
    }
  }

  init();
})();
