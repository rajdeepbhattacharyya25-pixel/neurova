(() => {
  "use strict";

  const COLORS = {
    "Perfect Merger": "#7fd1a0",
    "Partial Erosion": "#d6c56a",
    "Catastrophic Disruption": "#e58b6b",
    "Hit-and-Run": "#6fb4e0",
  };

  // log-scaled sliders: slider value is log10 of the input value
  const LOG = new Set(["target_mass_me", "mass_ratio", "impact_velocity_kms"]);
  const KEYS = ["target_mass_me", "mass_ratio", "target_density", "projectile_density",
                "impact_velocity_kms", "impact_angle_deg"];

  const PRESETS = [
    { name: "Moon-forming giant impact", v: [0.9, 0.12, 5200, 4500, 10, 45] },
    { name: "Gentle accretion", v: [1.0, 0.05, 3500, 3500, 12, 30] },
    { name: "Grazing hit-and-run", v: [0.8, 0.3, 5000, 5000, 14, 58] },
    { name: "Head-on catastrophe", v: [0.5, 0.8, 3000, 3000, 30, 5] },
    { name: "Icy dwarf-planet impact", v: [0.0022, 0.12, 1900, 1700, 1.5, 45] },
  ];

  const $ = (id) => document.getElementById(id);
  const num = {}, rng = {};
  KEYS.forEach((k) => { num[k] = $(k); rng[k] = $(k + "_r"); });

  const fmt = (x, d = 3) => {
    if (x === 0) return "0";
    const a = Math.abs(x);
    if (a >= 1e6 || a < 1e-3) return x.toExponential(2);
    return a >= 100 ? String(Math.round(x)) : Number(x.toPrecision(d)).toString();
  };

  function setValues(vals) {
    KEYS.forEach((k, i) => {
      num[k].value = fmt(vals[i], 4);
      rng[k].value = LOG.has(k) ? Math.log10(vals[i]) : vals[i];
    });
  }

  function readValues() {
    const out = {};
    KEYS.forEach((k) => { out[k] = parseFloat(num[k].value); });
    return out;
  }

  // keep slider <-> number box in sync
  KEYS.forEach((k) => {
    rng[k].addEventListener("input", () => {
      const v = LOG.has(k) ? Math.pow(10, parseFloat(rng[k].value)) : parseFloat(rng[k].value);
      num[k].value = fmt(v, 4);
      schedule();
    });
    num[k].addEventListener("input", () => {
      const v = parseFloat(num[k].value);
      if (Number.isFinite(v) && (!LOG.has(k) || v > 0)) {
        rng[k].value = LOG.has(k) ? Math.log10(v) : v;
      }
      schedule();
    });
  });

  let timer = null;
  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(predict, 350);
  }

  async function predict() {
    const payload = readValues();
    const err = $("error"), warn = $("warn"), out = $("out");
    err.hidden = true; warn.hidden = true;
    try {
      const res = await fetch("/api/predict", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Request failed");
      render(data);
      out.hidden = false;
    } catch (e) {
      out.hidden = true;
      err.textContent = e.message;
      err.hidden = false;
    }
  }

  function render(d) {
    const chip = $("chip");
    chip.textContent = d.prediction;
    chip.style.background = COLORS[d.prediction];
    $("conf").textContent = (d.confidence * 100).toFixed(1) + "% confidence";
    $("desc").textContent = d.description;

    const bars = $("bars");
    bars.innerHTML = "";
    Object.entries(d.probabilities)
      .sort((a, b) => b[1] - a[1])
      .forEach(([name, p]) => {
        const row = document.createElement("div");
        row.className = "bar";
        row.innerHTML = `<span></span><div class="track"><div class="fill"></div></div><span class="pct"></span>`;
        row.children[0].textContent = name;
        const fill = row.querySelector(".fill");
        fill.style.width = (p * 100).toFixed(1) + "%";
        fill.style.background = COLORS[name];
        row.children[2].textContent = (p * 100).toFixed(1) + "%";
        bars.appendChild(row);
      });

    const x = d.derived;
    $("remnant").textContent = (d.largest_remnant_fraction * 100).toFixed(1) + "% of total mass";
    $("vesc").textContent = x.escape_velocity_kms.toFixed(2) + " km/s";
    $("vratio").textContent = x.velocity_over_escape.toFixed(2);
    $("qratio").textContent = fmt(x.energy_ratio_q_over_qstar, 3);
    $("alpha").textContent = (x.interacting_fraction * 100).toFixed(0) + "%";
    $("ref").textContent = d.physics_reference;

    if (d.warnings.length) {
      $("warn").textContent = d.warnings.join(" ");
      $("warn").hidden = false;
      if (d.inputs_used.impact_velocity_kms) {
        num.impact_velocity_kms.value = fmt(d.inputs_used.impact_velocity_kms, 4);
        rng.impact_velocity_kms.value = Math.log10(d.inputs_used.impact_velocity_kms);
      }
    }
    draw(d);
  }

  // ---- canvas: target, projectile and impact geometry ----------------------
  function draw(d) {
    const c = $("viz"), g = c.getContext("2d");
    const W = c.width, H = c.height;
    g.clearRect(0, 0, W, H);

    const rt = d.derived.target_radius_km, rp = d.derived.projectile_radius_km;
    const theta = (d.inputs_used.impact_angle_deg * Math.PI) / 180;
    // largest body fills ~30 % of the canvas height; the other is drawn to scale (min 5 px)
    const scale = (H * 0.30) / Math.max(rt, rp, 1e-9);
    const Rt = Math.max(rt * scale, 8), Rp = Math.max(rp * scale, 5);
    const cx = W * 0.42, cy = H / 2;

    // dashed approach path
    const dist = Rt + Rp;
    const px = cx + dist * Math.cos(theta), py = cy - dist * Math.sin(theta);
    g.strokeStyle = "rgba(207,214,209,.35)"; g.setLineDash([6, 6]); g.lineWidth = 1;
    g.beginPath(); g.moveTo(W - 20, py); g.lineTo(px, py); g.stroke(); g.setLineDash([]);

    // arrowhead
    g.fillStyle = "rgba(207,214,209,.7)";
    const ax = px + Rp + 40;
    g.beginPath(); g.moveTo(ax, py); g.lineTo(ax + 10, py - 5); g.lineTo(ax + 10, py + 5); g.fill();

    // centre line
    g.strokeStyle = "rgba(155,176,107,.45)";
    g.beginPath(); g.moveTo(cx, cy); g.lineTo(px, py); g.stroke();

    const body = (x, y, r, c1, c2) => {
      const grd = g.createRadialGradient(x - r * .3, y - r * .3, r * .1, x, y, r);
      grd.addColorStop(0, c1); grd.addColorStop(1, c2);
      g.fillStyle = grd; g.beginPath(); g.arc(x, y, r, 0, 7); g.fill();
    };
    body(cx, cy, Rt, "#7fb08d", "#1e5a3a");
    body(px, py, Rp, "#d9c58b", "#7a5f2a");

    g.fillStyle = "#cfd6d1"; g.font = "12px Poppins, sans-serif";
    g.fillText(`Target  R ≈ ${rt.toFixed(0)} km`, 12, 20);
    g.fillText(`Projectile  R ≈ ${rp.toFixed(0)} km`, 12, 38);
    g.fillText(`Angle ${d.inputs_used.impact_angle_deg.toFixed(0)}°`, 12, 56);
  }

  // ---- presets -------------------------------------------------------------
  const box = $("presets");
  PRESETS.forEach((p) => {
    const b = document.createElement("button");
    b.type = "button"; b.textContent = p.name;
    b.addEventListener("click", () => { setValues(p.v); predict(); });
    box.appendChild(b);
  });

  $("form").addEventListener("submit", (e) => { e.preventDefault(); predict(); });

  // ---- model metrics -------------------------------------------------------
  async function loadMetrics() {
    try {
      const m = await (await fetch("/api/metrics")).json();
      const tiles = [
        ["Test accuracy", (m.classification.accuracy * 100).toFixed(1) + "%"],
        ["Macro F1", m.classification.macro_f1.toFixed(3)],
        ["Remnant R²", m.regression.r2.toFixed(3)],
        ["Remnant MAE", (m.regression.mae * 100).toFixed(1) + " pts"],
        ["Training rows", m.dataset.train.toLocaleString()],
      ];
      $("metrics").innerHTML = tiles
        .map(([k, v]) => `<div class="metric"><span>${k}</span><b>${v}</b></div>`).join("");
      $("model-note").textContent =
        `Selected model: ${m.selected_model} (5-fold CV macro-F1 ` +
        `${m.model_selection[m.selected_model].mean.toFixed(3)}). Using only the six raw inputs ` +
        `(no engineered physics features) it still reaches ` +
        `${(m.ablation.raw_only_accuracy * 100).toFixed(1)}% accuracy.`;
    } catch (_) { /* metrics are optional */ }
  }

  setValues(PRESETS[0].v);
  predict();
  loadMetrics();
})();
