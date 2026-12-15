"""Feature engineering shared by training and the web app."""
from __future__ import annotations

import numpy as np
import pandas as pd

from physics import collision_quantities

RAW_FEATURES = [
    "target_mass_me",
    "mass_ratio",
    "target_density",
    "projectile_density",
    "impact_velocity_kms",
    "impact_angle_deg",
]

ENGINEERED_FEATURES = [
    "escape_velocity_kms",
    "velocity_over_escape",
    "impact_parameter",
    "b_over_bcrit",
    "interacting_fraction",
    "log10_energy_ratio",
    "log10_total_mass_me",
    "target_mass_fraction",
]

ALL_FEATURES = RAW_FEATURES + ENGINEERED_FEATURES


def build_features(df: pd.DataFrame) -> pd.DataFrame:
    """Add physically motivated features to the six raw inputs."""
    q = collision_quantities(
        df["target_mass_me"], df["mass_ratio"],
        df["target_density"], df["projectile_density"],
        df["impact_velocity_kms"], df["impact_angle_deg"],
    )
    out = df[RAW_FEATURES].copy()
    out["escape_velocity_kms"] = q["v_esc"] / 1e3
    out["velocity_over_escape"] = q["v_ratio"]
    out["impact_parameter"] = q["impact_parameter"]
    out["b_over_bcrit"] = q["impact_parameter"] / q["b_crit"]
    out["interacting_fraction"] = q["alpha"]
    out["log10_energy_ratio"] = np.log10(np.clip(q["q_ratio"], 1e-12, None))
    out["log10_total_mass_me"] = np.log10(q["m_total"] / 5.972e24)
    out["target_mass_fraction"] = q["target_mass_fraction"]
    return out[ALL_FEATURES]
