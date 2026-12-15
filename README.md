# Prediction of Planetary Collisions (ML + Flask)

Predicts the outcome of a collision between two planetary bodies from six inputs:
target mass, projectile/target mass ratio, both densities, impact velocity, impact angle.

* **Classifier** (4 outcomes): Perfect Merger, Partial Erosion, Catastrophic Disruption, Hit-and-Run
* **Regressor**: largest-remnant mass fraction
* **Web app**: Flask + HTML/CSS/JS, live prediction, probabilities, model metrics and plots

## Run in VS Code

1. Open this folder (File > Open Folder).
2. Install the recommended extensions when VS Code prompts (see `.vscode/extensions.json`):
   Python, Pylance, Python Debugger, Black Formatter, Prettier, REST Client.
3. Terminal > New Terminal, then:

```bash
python -m venv .venv
# Windows:      .venv\Scripts\activate
# macOS/Linux:  source .venv/bin/activate
pip install -r requirements.txt

python src/data_generator.py --n 40000   # build dataset  (data/collisions.csv)
python src/train.py                      # train + evaluate (~2 min); add --quick for a fast run
python app.py                            # open http://127.0.0.1:5000
```

Press `Ctrl+Shift+P` > "Python: Select Interpreter" and pick `.venv`.
You can also use Run and Debug (F5) with the included launch configs.

## Structure

```
app.py               Flask server and JSON API (/api/predict, /api/metrics, /api/health)
src/physics.py       scaling laws used to label data and as a physics reference
src/features.py      feature engineering shared by training and serving
src/data_generator.py synthetic dataset generator
src/train.py         model comparison, tuning, evaluation, plots, saving
models/              trained model + metrics.json
static/, templates/  front end
api_tests.http       API requests (REST Client extension)
```

## Method

* Models compared with 5-fold CV on macro-F1: Logistic Regression, Random Forest, tuned
  Gradient Boosting (randomised search). Best one is chosen automatically and scored once on a
  held-out 20 % test set.
* Engineered physics features (escape velocity, v/v_esc, impact parameter, interacting mass
  fraction, energy ratio Q/Q*) are added; an ablation reports performance on raw inputs only.
* Labels carry random uncertainty (material strength, regime boundaries, measurement noise) so
  the task is not a trivially sharp function.

## Honest limitations

No public labelled catalogue of planetary collisions exists. The training data is synthetic,
generated from simplified scaling laws, so the model reproduces those laws; it is not validated
against real SPH simulations. To upgrade it, replace `data/collisions.csv` with SPH results
(same columns) and re-run `python src/train.py`.
