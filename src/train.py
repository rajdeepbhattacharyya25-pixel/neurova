"""Train, tune, evaluate and save the planetary-collision models.

Run:  python src/train.py
Outputs:
    models/collision_model.joblib   classifier + regressor + metadata
    models/metrics.json             all evaluation numbers used by the web app
    static/plots/*.png              figures shown in the web app
"""
from __future__ import annotations

import argparse
import json
import time
import warnings
from datetime import datetime, timezone
from pathlib import Path

import joblib
import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
import pandas as pd
from sklearn.ensemble import (HistGradientBoostingClassifier,
                              HistGradientBoostingRegressor,
                              RandomForestClassifier)
from sklearn.inspection import permutation_importance
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import (accuracy_score, classification_report,
                             confusion_matrix, f1_score, log_loss,
                             mean_absolute_error, r2_score)
from sklearn.model_selection import (RandomizedSearchCV, StratifiedKFold,
                                     cross_val_score, train_test_split)
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler

from data_generator import generate
from features import ALL_FEATURES, RAW_FEATURES, build_features
from physics import CLASSES

warnings.filterwarnings("ignore")
ROOT = Path(__file__).resolve().parents[1]
SEED = 42

# plot theme matching the web app
BG, PANEL, TEXT, GREEN = "#04261a", "#06331f", "#cfd6d1", "#5fae7a"
plt.rcParams.update({
    "figure.facecolor": BG, "axes.facecolor": PANEL, "savefig.facecolor": BG,
    "text.color": TEXT, "axes.labelcolor": TEXT, "xtick.color": TEXT,
    "ytick.color": TEXT, "axes.edgecolor": "#2f6b4a", "font.size": 10,
})


def load_data(n: int) -> pd.DataFrame:
    path = ROOT / "data" / "collisions.csv"
    if path.exists():
        df = pd.read_csv(path)
        print(f"Loaded {len(df):,} rows from {path.name}")
        return df
    print("No dataset found, generating one ...")
    path.parent.mkdir(exist_ok=True)
    df = generate(n, SEED)
    df.to_csv(path, index=False)
    return df


def plot_confusion(cm, path):
    cmn = cm / cm.sum(axis=1, keepdims=True)
    fig, ax = plt.subplots(figsize=(6.2, 5.2))
    im = ax.imshow(cmn, cmap="Greens", vmin=0, vmax=1)
    ax.set_xticks(range(4), [c.replace(" ", "\n") for c in CLASSES], fontsize=8)
    ax.set_yticks(range(4), CLASSES, fontsize=8)
    ax.set_xlabel("Predicted"), ax.set_ylabel("Actual")
    for i in range(4):
        for j in range(4):
            ax.text(j, i, f"{cmn[i, j]:.2f}", ha="center", va="center",
                    color="black" if cmn[i, j] > 0.5 else TEXT)
    ax.set_title("Confusion matrix (row-normalised, test set)")
    fig.colorbar(im, ax=ax, fraction=0.046)
    fig.tight_layout()
    fig.savefig(path, dpi=140)
    plt.close(fig)


def plot_importance(names, means, stds, path):
    order = np.argsort(means)
    fig, ax = plt.subplots(figsize=(6.6, 5.2))
    ax.barh(np.array(names)[order], means[order], xerr=stds[order], color=GREEN,
            ecolor="#a7d8b8")
    ax.set_xlabel("Drop in macro-F1 when feature is shuffled")
    ax.set_title("Permutation feature importance")
    fig.tight_layout()
    fig.savefig(path, dpi=140)
    plt.close(fig)


def plot_regression(y_true, y_pred, path):
    fig, ax = plt.subplots(figsize=(5.4, 5.2))
    ax.scatter(y_true, y_pred, s=4, alpha=0.25, color=GREEN)
    ax.plot([0, 1], [0, 1], "--", color="#e5c07b", lw=1)
    ax.set_xlabel("Actual largest-remnant fraction")
    ax.set_ylabel("Predicted")
    ax.set_title("Largest remnant mass fraction (test set)")
    fig.tight_layout()
    fig.savefig(path, dpi=140)
    plt.close(fig)


def plot_distribution(counts, path):
    fig, ax = plt.subplots(figsize=(6.2, 3.6))
    ax.bar([c.replace(" ", "\n") for c in CLASSES], counts, color=GREEN)
    ax.set_ylabel("Samples")
    ax.set_title("Class distribution (training set)")
    fig.tight_layout()
    fig.savefig(path, dpi=140)
    plt.close(fig)


def main(n: int, quick: bool):
    t0 = time.time()
    df = load_data(n)
    y_cls = df["outcome"].to_numpy()
    y_reg = df["largest_remnant_fraction"].to_numpy()
    X = build_features(df)

    X_tr, X_te, yc_tr, yc_te, yr_tr, yr_te = train_test_split(
        X, y_cls, y_reg, test_size=0.2, stratify=y_cls, random_state=SEED)
    print(f"Train {len(X_tr):,} | Test {len(X_te):,} | Features {X.shape[1]}")

    cv = StratifiedKFold(5, shuffle=True, random_state=SEED)

    # ---- 1. model selection -------------------------------------------------
    print("\n[1/4] Cross-validated model comparison (macro-F1, 5-fold)")
    hgb_search = RandomizedSearchCV(
        HistGradientBoostingClassifier(random_state=SEED),
        {"learning_rate": [0.03, 0.05, 0.1, 0.15],
         "max_iter": [200, 300, 500],
         "max_leaf_nodes": [15, 31, 63],
         "l2_regularization": [0.0, 0.1, 1.0],
         "min_samples_leaf": [20, 40, 80]},
        n_iter=4 if quick else 10, cv=3, scoring="f1_macro",
        random_state=SEED, n_jobs=-1)
    hgb_search.fit(X_tr, yc_tr)
    best_hgb = hgb_search.best_estimator_

    candidates = {
        "Logistic Regression": make_pipeline(
            StandardScaler(), LogisticRegression(max_iter=2000)),
        "Random Forest": RandomForestClassifier(
            n_estimators=150 if quick else 300, min_samples_leaf=2,
            n_jobs=-1, random_state=SEED),
        "Gradient Boosting (tuned)": best_hgb,
    }
    cv_results = {}
    for name, est in candidates.items():
        scores = cross_val_score(est, X_tr, yc_tr, cv=cv, scoring="f1_macro", n_jobs=-1)
        cv_results[name] = {"mean": float(scores.mean()), "std": float(scores.std())}
        print(f"  {name:28s} {scores.mean():.4f} +/- {scores.std():.4f}")
    best_name = max(cv_results, key=lambda k: cv_results[k]["mean"])
    print(f"  -> selected: {best_name}")

    clf = candidates[best_name].fit(X_tr, yc_tr)

    # ---- 2. test-set evaluation --------------------------------------------
    print("\n[2/4] Held-out test evaluation")
    pred = clf.predict(X_te)
    proba = clf.predict_proba(X_te)
    cm = confusion_matrix(yc_te, pred)
    report = classification_report(yc_te, pred, target_names=CLASSES, output_dict=True)
    cls_metrics = {
        "accuracy": float(accuracy_score(yc_te, pred)),
        "macro_f1": float(f1_score(yc_te, pred, average="macro")),
        "log_loss": float(log_loss(yc_te, proba)),
        "per_class": {c: {k: float(report[c][k]) for k in ("precision", "recall", "f1-score", "support")}
                      for c in CLASSES},
    }
    print(f"  accuracy {cls_metrics['accuracy']:.4f} | macro-F1 {cls_metrics['macro_f1']:.4f} "
          f"| log-loss {cls_metrics['log_loss']:.4f}")

    reg = HistGradientBoostingRegressor(
        learning_rate=0.08, max_iter=400, max_leaf_nodes=31, random_state=SEED)
    reg.fit(X_tr, yr_tr)
    rp = np.clip(reg.predict(X_te), 0, 1)
    reg_metrics = {"r2": float(r2_score(yr_te, rp)),
                   "mae": float(mean_absolute_error(yr_te, rp)),
                   "rmse": float(np.sqrt(np.mean((yr_te - rp) ** 2)))}
    print(f"  remnant fraction: R2 {reg_metrics['r2']:.4f} | MAE {reg_metrics['mae']:.4f}")

    # ---- 3. ablation: can the model learn without physics features? ---------
    print("\n[3/4] Ablation: raw 6 inputs only (no engineered physics features)")
    raw_clf = HistGradientBoostingClassifier(**{
        k: v for k, v in hgb_search.best_params_.items()}, random_state=SEED)
    raw_clf.fit(X_tr[RAW_FEATURES], yc_tr)
    raw_pred = raw_clf.predict(X_te[RAW_FEATURES])
    ablation = {"raw_only_accuracy": float(accuracy_score(yc_te, raw_pred)),
                "raw_only_macro_f1": float(f1_score(yc_te, raw_pred, average="macro"))}
    print(f"  raw-only accuracy {ablation['raw_only_accuracy']:.4f} | "
          f"macro-F1 {ablation['raw_only_macro_f1']:.4f}")

    # ---- 4. plots + save ----------------------------------------------------
    print("\n[4/4] Plots and saving")
    plots = ROOT / "static" / "plots"
    plots.mkdir(parents=True, exist_ok=True)
    plot_confusion(cm, plots / "confusion_matrix.png")
    plot_regression(yr_te, rp, plots / "remnant_regression.png")
    plot_distribution(np.bincount(yc_tr, minlength=4), plots / "class_distribution.png")

    sample = np.random.default_rng(SEED).choice(len(X_te), size=min(2500, len(X_te)), replace=False)
    imp = permutation_importance(clf, X_te.iloc[sample], yc_te[sample], n_repeats=5,
                                 scoring="f1_macro", random_state=SEED, n_jobs=-1)
    plot_importance(ALL_FEATURES, imp.importances_mean, imp.importances_std,
                    plots / "feature_importance.png")

    metrics = {
        "trained_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "dataset": {"rows": int(len(df)), "train": int(len(X_tr)), "test": int(len(X_te)),
                    "features": ALL_FEATURES,
                    "class_balance": {CLASSES[i]: float(np.mean(y_cls == i)) for i in range(4)}},
        "model_selection": cv_results,
        "selected_model": best_name,
        "best_hyperparameters": {k: (v.item() if hasattr(v, "item") else v)
                                 for k, v in hgb_search.best_params_.items()},
        "classification": cls_metrics,
        "confusion_matrix": cm.tolist(),
        "regression": reg_metrics,
        "ablation": ablation,
        "top_features": sorted(
            ({"feature": f, "importance": float(m)} for f, m in zip(ALL_FEATURES, imp.importances_mean)),
            key=lambda d: -d["importance"])[:6],
    }
    models = ROOT / "models"
    models.mkdir(exist_ok=True)
    (models / "metrics.json").write_text(json.dumps(metrics, indent=2))
    joblib.dump({"classifier": clf, "regressor": reg, "features": ALL_FEATURES,
                 "classes": CLASSES, "selected_model": best_name,
                 "trained_at": metrics["trained_at"]}, models / "collision_model.joblib",
                compress=3)
    print(f"Saved models/ and static/plots/  ({time.time() - t0:.0f}s total)")


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--n", type=int, default=40000, help="rows if dataset must be generated")
    ap.add_argument("--quick", action="store_true", help="smaller search for a fast run")
    args = ap.parse_args()
    main(args.n, args.quick)
