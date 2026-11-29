# Hospital Readmission Risk — Healthcare Analytics

**Which discharged patients will return within 30 days, and what is calling them first worth?**  
**Live App:** https://readmission-risk-analytics.onrender.com *(first load may take ~30 seconds due to free-tier cold start)*

Built with: Python, SQL (DuckDB), scikit-learn, FastAPI, Chart.js

![Hospital Readmission Risk Analytics Demo](static/demo.gif)

## What I Found
- **Where risk concentrates:** Across **99,343** eligible US hospital discharges (**69,990** unique patients; **2,423** hospice/expired stays excluded), **11.39%** (**11,314**) return within 30 days—escalating **3.65x** from **8.59%** with zero prior inpatient stays (12m) to **31.36%** with 4+ prior stays, and reaching **20.85%** after rehab/inpatient facility transfers vs. **9.30%** for routine home discharges.
- **Validation-selected discharge model:** On a 3-way patient-grouped split (`64%` train / `16%` validation / `20%` untouched test, **0** overlapping patients), `HistGradientBoostingClassifier` beat Logistic Regression on validation PR-AUC (**0.2242** vs. **0.2116**, **+0.0126 >= 0.01** selection rule) and achieved **0.6644 ROC-AUC**, **0.2183 PR-AUC**, and **21.21% precision** in the top 20% of risk on untouched test patients (capturing **37.9%** of all 30-day readmissions).
- **Value of calling first (assumption-based):** Under adjustable planning assumptions (**\$15,000** readmission cost, **\$225** nurse follow-up call bundle cost, **12%** preventable share), calling discharges at predicted risk **>= 11.5%** (**40.2%** of stays) catches **17.0 readmissions per 100 calls** and yields an estimated **\$3,258,799** in cohort net savings (**\$649,575** on the 20% test set) vs. **\$162,545** at a textbook `0.50` cutoff.

## Why It Matters
Ranking discharges by calibrated 30-day return risk lets nurse care-management teams focus scarce 48-hour follow-up calls on the post-acute transfers and repeat-inpatient patients where outreach generates positive net savings instead of calling too few patients at `0.50` or everyone indiscriminately.

## How It Works
1. **Clean & query with DuckDB (`analysis.ipynb`):** Downloads the UCI archive into `data/raw/` (gitignored), maps `IDS_mapping.csv` codes, treats `"?"` as `NULL`, excludes hospice/expired dispositions (`11, 13, 14, 19, 20, 21`), and slices risk with SQL CTEs, joins, and window functions.
2. **Select & evaluate without patient leakage:** Splits strictly by `patient_nbr`, selects `HistGradientBoostingClassifier` on validation PR-AUC (`+0.01` rule), and evaluates ROC-AUC, PR-AUC, top-20% precision, decile calibration, and age/gender fairness on untouched test patients.
3. **Optimize outreach threshold by net savings:** Sweeps probability thresholds on validation data using explicit cost **assumptions** (`$15,000` readmission, `$225` call bundle, `12%` preventable share) and exports `data/summary.json`, `data/metrics.json`, and `data/model.joblib`.
4. **Serve interactive decision tools (`app.py` + `static/`):** FastAPI loads the precomputed JSON and `joblib` pipeline once at startup to power the diagnosis-filtered heatmap, plain-English risk simulator, and live assumption calculator.

## Run Locally
Requires Python 3.12+.
```bash
git clone https://github.com/ANUSHKA13102003/hospital-readmission-risk-analytics.git && cd hospital-readmission-risk-analytics
pip install -r requirements.txt
uvicorn app:app --reload
```

## Limitations
- **Historical window (1999–2008):** Clinical workflows, transitional care incentives, and diagnosis coding (ICD-9) have evolved since data collection.
- **Diabetic US inpatient scope:** Covers 1-to-14-day diabetic encounters across 130 US hospitals only; does not generalize to non-diabetic, pediatric, or international stays.
- **Unobserved factors & assumption-based economics:** Lacks outpatient pharmacy fill adherence and social determinants; all cost and preventable-share figures are **adjustable assumptions**, not clinical or accounting facts. Educational only—not for clinical use.

## Data Credit & License
- **Source:** Clore, J., Cios, K., DeShazo, J., & Strack, B. (2014). *Diabetes 130-US Hospitals for Years 1999-2008* [Dataset]. UCI Machine Learning Repository. https://doi.org/10.24432/C5230J.
- **Original Study:** Beata Strack, Jonathan P. DeShazo, Chris Gennings, Juan L. Olmo, Sebastian Ventura, Krzysztof J. Cios, and John N. Clore, *"Impact of HbA1c Measurement on Hospital Readmission Rates: Analysis of 70,000 Clinical Database Patient Records,"* BioMed Research International, vol. 2014, Article ID 781670, 11 pages, 2014.
- **License:** *This dataset is licensed under a Creative Commons Attribution 4.0 International (CC BY 4.0) license.*
