# Hospital Readmission Risk Analytics

**Which discharged diabetic patients will return within 30 days, and what is calling them first worth?**

**[Open the live dashboard](https://readmission-risk-analytics.onrender.com)** · Python · SQL (DuckDB) · scikit-learn · FastAPI · Chart.js

![Dashboard demo](static/demo.gif)

*Free hosting: the first load can take about 30 seconds.*

## Business problem
Hospital care teams can only phone a limited number of patients after discharge, yet some of those patients end up back in hospital within 30 days, which is costly and avoidable. The decision: who should the team call first? This project ranks discharged patients by risk and estimates what that prioritisation is worth.

## The answer in 30 seconds
- **11.4%** of 99,343 hospital stays ended in a return within 30 days (11,314 readmissions).
- **Risk is concentrated.** Patients with 4+ prior inpatient stays return 31.4% of the time overall (24.7% in ages 80+ and 30.1% in 70–79 up to 40.4% in under-40), versus 8.6% with none (5.7% in under-40 up to 9.8% in 70–79 and 10.5% in 80+).
- **Calling the highest-risk patients first is worth about $3.26M** in projected net savings across 99,343 eligible discharges (an estimate; see assumptions below).

## What I recommend
Call patients with a predicted risk of 11.5% or higher first, starting with those who have multiple prior stays. This catches 17.0 readmissions per 100 calls.

## How I did it
**Flow:** UCI data → DuckDB SQL → scikit-learn model → FastAPI → interactive dashboard

1. **Cleaned** 101,766 stays: removed 2,423 hospice/expired discharges (2.4%), treated "?" as missing, leaving 99,343.
2. **Analysed** readmission rates in SQL by age, prior stays, diagnosis and discharge type ([analysis.ipynb](analysis.ipynb)).
3. **Modelled** risk with logistic regression and gradient boosting, using only information known at discharge.
4. **Chose the call cutoff by net cost saved**, not a default 0.5.
5. **Built** an interactive dashboard (designed in Figma) with a risk simulator and savings calculator.

## How I checked my work
- No patient appears in both training and test data (split by patient, asserted in the notebook).
- Model result: ROC-AUC 0.6644; the top 20% highest-risk patients contain 37.9% of all readmissions.
- Checked performance across age and gender groups: ROC-AUC is consistent by gender (0.6676 female, 0.6612 male) and ranges from 0.6247 (80+) to 0.7689 (under 40) across age bands, with mean predicted risk within 0.6 points of observed rates in every group.
- Calibration plot in the notebook.

## Challenges and how I handled them
- **Same patient, many stays.** A random split would leak patients across train and test, so I split by patient ID.
- **Only about 1 in 9 stays is a readmission.** Accuracy looks great by predicting "no" for everyone, so I judged the model on PR-AUC and on how many readmissions the top 20% captures.
- **Moderate predictive power.** I framed the model as a ranking tool for prioritising calls, not a diagnosis, and reported accuracy by age and gender.
- **Unknown real costs.** I made the cost assumptions adjustable and labelled every savings figure as an estimate.

## Assumptions (adjustable in the dashboard)
$15,000 per readmission, $225 per call, 12% preventable readmission share when called (expected share of true 30-day readmissions prevented among reached patients, or $1,800 expected avoided cost per true readmission reached). These are assumptions, not hospital facts.

## Data and limits
UCI Diabetes 130-US Hospitals (1999-2008), licensed under a Creative Commons Attribution 4.0 International (CC BY 4.0) license ([UCI page](https://archive.ics.uci.edu/dataset/296/diabetes+130-us+hospitals+for+years+1999-2008)). Diabetic inpatients only, US hospitals, older data, assumption-based costs. Educational project, not for clinical use.

## Run locally
    pip install -r requirements.txt
    uvicorn app:app --reload
Open http://127.0.0.1:8000 for the dashboard, `/docs` for the interactive API docs, and `analysis.ipynb` for the full analysis.

Built by Anushka · [LinkedIn](https://www.linkedin.com/in/anushka-data-analyst)
