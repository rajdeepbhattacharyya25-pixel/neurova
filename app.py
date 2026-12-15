"""Flask web app for the planetary-collision predictor.

Run:  python app.py      then open  http://127.0.0.1:5000
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

import joblib
import numpy as np
import pandas as pd
from flask import Flask, jsonify, render_template, request

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT / "src"))

from features import RAW_FEATURES, build_features  # noqa: E402
from physics import CLASSES, collision_quantities, outcome  # noqa: E402

MODEL_PATH = ROOT / "models" / "collision_model.joblib"
METRICS_PATH = ROOT / "models" / "metrics.json"

# (min, max) accepted for each input; mirrors the training distribution
LIMITS = {
    "target_mass_me": (0.0005, 10.0),
    "mass_ratio": (0.01, 1.0),
    "target_density": (500.0, 9000.0),
    "projectile_density": (500.0, 9000.0),
    "impact_velocity_kms": (0.05, 150.0),
    "impact_angle_deg": (0.0, 90.0),
}

DESCRIPTIONS = {
    "Perfect Merger": "The bodies combine into one; essentially all mass is retained.",
    "Partial Erosion": "A large remnant survives but some mass is ejected into space.",
    "Catastrophic Disruption": "Both bodies are shattered; the largest remnant holds under half the total mass.",
    "Hit-and-Run": "The projectile grazes the target and escapes; the target stays largely intact.",
}

app = Flask(__name__)

if not MODEL_PATH.exists():
    raise SystemExit("Model not found. Train it first:  python src/train.py")
BUNDLE = joblib.load(MODEL_PATH)
CLF, REG = BUNDLE["classifier"], BUNDLE["regressor"]


def parse_inputs(payload: dict):
    """Validate and coerce request JSON. Returns (values, warnings)."""
    values, warnings = {}, []
    for key in RAW_FEATURES:
        if key not in payload:
            raise ValueError(f"Missing field: {key}")
        try:
            val = float(payload[key])
        except (TypeError, ValueError):
            raise ValueError(f"Field '{key}' must be a number")
        if not np.isfinite(val):
            raise ValueError(f"Field '{key}' must be finite")
        lo, hi = LIMITS[key]
        if not lo <= val <= hi:
            raise ValueError(f"Field '{key}' must be between {lo:g} and {hi:g}")
        values[key] = val

    q = collision_quantities(**{
        "m_target_me": values["target_mass_me"], "mass_ratio": values["mass_ratio"],
        "rho_t": values["target_density"], "rho_p": values["projectile_density"],
        "v_kms": values["impact_velocity_kms"], "theta_deg": values["impact_angle_deg"]})
    v_esc_kms = float(q["v_esc"]) / 1e3
    if values["impact_velocity_kms"] < v_esc_kms:
        warnings.append(
            f"Impact velocity was below the mutual escape velocity ({v_esc_kms:.2f} km/s). "
            "Colliding bodies cannot be slower than this, so it was raised to that value.")
        values["impact_velocity_kms"] = v_esc_kms
    return values, warnings


@app.get("/")
def index():
    return render_template("index.html")


@app.get("/api/health")
def health():
    return jsonify(status="ok", model=BUNDLE["selected_model"], trained_at=BUNDLE["trained_at"])


@app.get("/api/metrics")
def metrics():
    if not METRICS_PATH.exists():
        return jsonify(error="metrics.json not found"), 404
    return jsonify(json.loads(METRICS_PATH.read_text()))


@app.get("/api/limits")
def limits():
    return jsonify(LIMITS)


@app.post("/api/predict")
def predict():
    payload = request.get_json(silent=True)
    if not isinstance(payload, dict):
        return jsonify(error="Send a JSON object."), 400
    try:
        values, warnings = parse_inputs(payload)
    except ValueError as exc:
        return jsonify(error=str(exc)), 422

    row = pd.DataFrame([values])
    X = build_features(row)
    proba = CLF.predict_proba(X)[0]
    idx = int(np.argmax(proba))
    remnant = float(np.clip(REG.predict(X)[0], 0.0, 1.0))

    q = collision_quantities(
        values["target_mass_me"], values["mass_ratio"], values["target_density"],
        values["projectile_density"], values["impact_velocity_kms"], values["impact_angle_deg"])
    ref_label, _ = outcome(q)

    return jsonify({
        "prediction": CLASSES[idx],
        "description": DESCRIPTIONS[CLASSES[idx]],
        "confidence": float(proba[idx]),
        "probabilities": {CLASSES[i]: float(p) for i, p in enumerate(proba)},
        "largest_remnant_fraction": remnant,
        "physics_reference": CLASSES[int(np.ravel(ref_label)[0])],
        "derived": {
            "escape_velocity_kms": float(q["v_esc"]) / 1e3,
            "velocity_over_escape": float(q["v_ratio"]),
            "impact_parameter": float(q["impact_parameter"]),
            "critical_impact_parameter": float(q["b_crit"]),
            "interacting_fraction": float(q["alpha"]),
            "energy_ratio_q_over_qstar": float(q["q_ratio"]),
            "target_radius_km": float(q["r_target"]) / 1e3,
            "projectile_radius_km": float(q["r_projectile"]) / 1e3,
            "total_mass_earth": float(q["m_total"]) / 5.972e24,
        },
        "inputs_used": values,
        "warnings": warnings,
    })


if __name__ == "__main__":
    app.run(host="127.0.0.1", port=5000, debug=True)
