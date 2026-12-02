# Hospital Readmission Risk Analytics

**Which discharged diabetic patients will return within 30 days, and what is calling them first worth?**

**[Open the live dashboard](https://readmission-risk-analytics.onrender.com)** · Healthcare Analytics · Python · SQL (DuckDB) · scikit-learn · FastAPI · Chart.js

![Dashboard demo](static/demo.gif)

*Free hosting note: the first load on Render can take ~30 seconds while the free instance wakes up.*

---

## 1. Project Overview & Business Problem
Hospital care-management teams have limited nurse calling capacity after patient discharge, yet roughly **1 in 9 diabetic inpatient stays** ends in an unplanned readmission within 30 days. Calling every patient is impractical; calling at random wastes staff time.

This end-to-end **healthcare analytics** project answers two operational questions:
1. **Who should care teams call first?** Rank discharged patients by 30-day readmission risk using only discharge-time data, and quantify the trade-off across Top 10%, 20%, 30%, and 40% calling capacities.
2. **What is prioritized outreach worth under adjustable assumptions?** Model scenario-based net savings and the **break-even preventability rate** required to cover outreach costs.

---

## 2. Dataset & Source Attribution
- **Source:** [UCI Machine Learning Repository — Diabetes 130-US Hospitals for Years 1999–2008](https://archive.ics.uci.edu/dataset/296/diabetes+130-us+hospitals+for+years+1999-2008) (`diabetic_data.csv` + `IDS_mapping.csv`).
- **License:** Creative Commons Attribution 4.0 International (**CC BY 4.0**).
- **Cohort Funnel (Validated in DuckDB):**
  - Raw inpatient encounters: **101,766**
  - Excluded (discharged to death or hospice, `discharge_disposition_id` in `11, 13, 14, 19, 20, 21`): **2,423** (`2.38%`)
  - Eligible encounters analyzed: **99,343** across **69,990** unique patients (`?` treated as missing)
  - 30-day readmissions (`readmitted = '<30'`): **11,314** (**11.39%** baseline rate)

---

## 3. Technology Stack & Architecture
**Pipeline flow:** `UCI Raw CSVs → DuckDB SQL (analysis.sql & analysis.ipynb) → scikit-learn Pipeline (data/model.joblib) → FastAPI (app.py) → Interactive 7-Section Dashboard (static/)`

- **SQL & Data Engineering:** DuckDB (`analysis.sql`), Pandas, NumPy
- **Machine Learning & Calibration:** scikit-learn (`LogisticRegression`, `HistGradientBoostingClassifier`, `GroupShuffleSplit`), Joblib
- **Backend API:** FastAPI, Pydantic, Uvicorn (`/`, `/health`, `/api/summary`, `/api/metrics`, `/api/predict`, `/api/financial-impact`, `/docs`)
- **Frontend & Visualization:** HTML, CSS, vanilla JavaScript, Chart.js (light healthcare design, responsive desktop & mobile)
- **Automated Testing:** Python `unittest` (`tests/test_analytics.py`)

---

## 4. Business Analytics Using SQL (`analysis.sql`)
All cohort metrics are organized in commented DuckDB SQL ([`analysis.sql`](analysis.sql)) using CTEs, `CASE WHEN`, `GROUP BY`, `LEFT JOIN`, and window functions (`SUM() OVER()`, `LAG()`, `ROW_NUMBER()`). To execute `analysis.sql`, first load `data/raw/diabetic_data.csv` and `data/raw/IDS_mapping.csv` into DuckDB tables `raw_encounters`, `encounters_clean`, and `discharge_disposition_lookup` (automated in [`analysis.ipynb`](analysis.ipynb) and [`tests/test_analytics.py`](tests/test_analytics.py)):

- **Prior inpatient visits (strongest risk signal):** Patients with **4+ prior inpatient stays** return **31.36%** of the time (`n = 3,543`) versus **8.59%** with **0 prior stays** (`n = 66,245`) — a **3.65x** relative risk. Although 4+ prior-stay patients represent just **3.6%** of discharges, they account for **9.8%** of all 30-day readmissions.
- **Discharge disposition:** **Rehab / Inpatient Transfer** (**20.85%**, `1.83x` lift) and **Skilled Nursing / ICF** (**14.68%**, `1.29x` lift) return far more often than routine **Home** discharges (**9.30%**), together driving **30.1%** of all readmissions.
- **Diagnosis category:** Primary **Diabetes** admissions have the highest rate (**13.10%**), while **Circulatory** admissions (**11.69%**) drive the largest absolute volume (**30.7%** of all returns, `3,469` readmissions).
- **Gender:** Female **11.46%** (`n = 53,454`, `54.2%` of returns) vs. Male **11.30%** (`n = 45,886`, `45.8%` of returns).
- **Highest-risk multi-factor segment (`n >= 150`):** `4+ prior stays + Discharged to Home + Under 40` (**40.34%** 30-day rate, `3.54x` lift, `n = 352`).

---

## 5. Calling Capacity Analysis (Held-Out Test Set)
Evaluated strictly on untouched held-out evaluation predictions (`n = 19,802` encounters; `11.19%` test baseline rate). **Note:** The highest-risk queue is a prioritization list for care-management outreach, not a guaranteed list of patients who will be readmitted.

| Calling Capacity | Patients Selected | Actual Readmissions Captured | Recall | Precision (Prevalence) | Lift vs. Baseline | Est. Call Cost ($225/call assumption) |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: |
| **Top 10%** | 1,980 | 507 | 22.9% | 25.6% | 2.29x | $445,500 |
| **Top 20%** | 3,960 | 839 | 37.9% | 21.2% | 1.89x | $891,000 |
| **Top 30%** | 5,941 | 1,118 | 50.5% | 18.8% | 1.68x | $1,336,725 |
| **Top 40%** | 7,921 | 1,349 | 60.9% | 17.0% | 1.52x | $1,782,225 |

---

## 6. Model Evaluation & Validation
- **Leakage prevention:** 3-way `GroupShuffleSplit` by `patient_nbr` across Train (`63,807` stays / `44,793` patients), Validation (`15,734` / `11,199`), and untouched Test (`19,802` / `13,998`) with **0 patient overlap**. Only discharge-time features are used.
- **Model selection rule (locked on validation data):** Ship `HistGradientBoostingClassifier` only if validation PR-AUC beats `LogisticRegression` by at least `+0.01`; otherwise ship Logistic Regression for explainability. `HistGradientBoosting` beat Logistic Regression by **+0.0126** (`0.2242` vs. `0.2116` on validation), so it was selected.

### Side-by-Side Comparison (Same Untouched Held-Out Test Set, Validation Threshold `0.115`)

| Model | ROC-AUC | PR-AUC | Precision | Recall | F1-Score | Recall@20% | Precision@20% | Brier Score |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Logistic Regression | 0.6583 | 0.2076 | 17.6% | 52.3% | 0.2630 | 37.4% | 20.9% | 0.0959 |
| **HistGradientBoosting (Selected)** | **0.6644** | **0.2183** | 17.0% | **61.2%** | **0.2665** | **37.9%** | **21.2%** | **0.0950** |

- **Subgroup check:** Across gender, ROC-AUC is `0.6676` (Female, `n = 10,645`) and `0.6612` (Male, `n = 9,157`); across age bands, ROC-AUC ranges from `0.6247` (`80+`, `n = 3,834`) to `0.7689` (`Under 40`, `n = 1,284`). **Important:** Similar ROC-AUC across age or gender groups does **not** prove clinical fairness; subgroup disparities require dedicated clinical auditing.

---

## 7. Financial Impact Assumptions (Scenario-Based Estimates)
All financial numbers are **scenario-based estimates** driven by adjustable sliders in the dashboard—never experimentally proven hospital savings:
- **Default assumptions:** `$15,000` per readmission, `$225` per follow-up call, `12%` preventable readmission share among reached patients (`$1,800` expected avoided cost per true readmission reached).
- **Scenario output at the validation-selected `11.5%` cutoff (~40.2% capacity; cost-optimal only under the default `$15k / $225 / 12%` assumptions):**
  - On the untouched test set (`n = 19,802`): `7,961` calls, `1,356` readmissions reached (`17.0` per 100 calls), `$649,575` estimated net savings (`$3.26M` scaled across the `99,343`-stay cohort).
  - **Break-even preventability rate:** **8.8%** (`8.81%`) — outreach remains net-positive in this scenario as long as follow-up calls prevent at least `8.8%` of reached readmissions.

---

## 8. Run Locally & Run Automated Tests
```bash
pip install -r requirements.txt
uvicorn app:app --reload
```
- Dashboard: `http://127.0.0.1:8000`
- Interactive API Docs (Swagger UI): `http://127.0.0.1:8000/docs`
- Full narrative notebook: [`analysis.ipynb`](analysis.ipynb)
- Organized DuckDB SQL queries (run against tables created by `analysis.ipynb` / `tests/test_analytics.py`): [`analysis.sql`](analysis.sql)

Run the automated validation test suite (verifies SQL-vs-JSON consistency, financial formulas & break-even math, zero patient overlap, calling capacity monotonicity, and FastAPI endpoints):
```bash
python -m unittest discover -s tests -v
```

---

## 9. Limitations
1. **Historical dataset (1999–2008):** Clinical workflows, readmission penalties, and ICD-9 coding have evolved since collection.
2. **Diabetic inpatients only:** Results do not generalize automatically to non-diabetic hospital populations.
3. **US hospital cohort:** Findings reflect 130 US hospitals and may not transfer directly to other health systems.
4. **Observational data:** Retrospective data cannot establish causal intervention effectiveness; financial savings depend on adjustable assumptions.
5. **Educational project only:** Not clinically validated and **not approved for clinical use**.

---

Built by Anushka · [LinkedIn](https://www.linkedin.com/in/anushka-data-analyst)
