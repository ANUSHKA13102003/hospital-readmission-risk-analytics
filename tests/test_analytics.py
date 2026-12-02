import csv
import json
from pathlib import Path
import unittest

import duckdb
import joblib
import pandas as pd

import app as app_module

BASE_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = BASE_DIR / "data"


class TestFinancialCalculator(unittest.TestCase):
    def test_default_scenario_and_breakeven(self):
        res = app_module.calculate_financial_scenario(
            patients_contacted=1000,
            actual_readmissions_reached=200,
            readmission_cost_usd=15000.0,
            call_cost_usd=225.0,
            preventable_share=0.12,
        )
        # Expected avoided readmissions = 200 * 0.12 = 24
        # Expected avoided cost = 24 * 15,000 = 360,000
        # Calling cost = 1,000 * 225 = 225,000
        # Net savings = 360,000 - 225,000 = 135,000
        # Break-even preventability = 225,000 / (200 * 15,000) = 0.075 (7.5%)
        self.assertEqual(res["total_calling_cost"], 225000.0)
        self.assertEqual(res["expected_avoided_readmissions"], 24.0)
        self.assertEqual(res["expected_avoided_cost"], 360000.0)
        self.assertEqual(res["estimated_net_savings"], 135000.0)
        self.assertAlmostEqual(res["break_even_preventable_rate"], 0.075, places=4)
        self.assertAlmostEqual(res["break_even_preventable_pct"], 7.5, places=2)

    def test_zero_readmissions_handled_gracefully(self):
        res = app_module.calculate_financial_scenario(
            patients_contacted=50,
            actual_readmissions_reached=0,
            readmission_cost_usd=15000.0,
            call_cost_usd=225.0,
            preventable_share=0.12,
        )
        self.assertEqual(res["estimated_net_savings"], -11250.0)
        self.assertIsNone(res["break_even_preventable_rate"])

    def test_readmissions_reached_cannot_exceed_patients_contacted(self):
        with self.assertRaises(ValueError):
            app_module.calculate_financial_scenario(
                patients_contacted=100,
                actual_readmissions_reached=101,
            )
        with self.assertRaises(ValueError):
            app_module.FinancialScenarioRequest(
                patients_contacted=100,
                actual_readmissions_reached=101,
            )


class TestArtifactsAndValidation(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.summary = json.loads((DATA_DIR / "summary.json").read_text(encoding="utf-8"))
        cls.metrics = json.loads((DATA_DIR / "metrics.json").read_text(encoding="utf-8"))
        cls.bundle = joblib.load(DATA_DIR / "model.joblib")

    def test_zero_patient_overlap_and_validation_checks(self):
        self.assertEqual(self.metrics["split"]["patient_overlap"], 0)
        self.assertGreaterEqual(len(self.metrics["validation_checks"]), 5)
        self.assertGreaterEqual(len(self.metrics["limitations"]), 5)

    def test_calling_capacity_tiers_monotonic_recall(self):
        tiers = self.summary["calling_capacity"]["tiers"]
        self.assertEqual([t["capacity_pct"] for t in tiers], [10, 20, 30, 40])
        recalls = [t["recall"] for t in tiers]
        self.assertEqual(recalls, sorted(recalls))
        # Higher-risk top 10% must have higher lift than top 40%
        self.assertGreater(tiers[0]["lift_vs_baseline"], tiers[-1]["lift_vs_baseline"])

    def test_model_comparison_has_both_models_and_all_metrics(self):
        comp = self.metrics["model_comparison"]
        self.assertEqual(len(comp), 2)
        required = {
            "model", "roc_auc", "pr_auc", "precision", "recall",
            "f1_score", "recall_at_20", "precision_at_20", "brier_score", "selected",
        }
        for row in comp:
            self.assertTrue(required.issubset(row.keys()))

    def test_fastapi_handlers_and_predictions(self):
        app_module.app.state.summary = self.summary
        app_module.app.state.metrics = self.metrics
        app_module.app.state.model_bundle = self.bundle
        req = type("DummyReq", (), {"app": app_module.app})()

        health = app_module.health_check(req)
        self.assertTrue(health["model_loaded"])
        self.assertEqual(health["status"], "ok")

        pred = app_module.predict_readmission(
            app_module.PredictRequest(
                age_band="70-79",
                discharge_group="Skilled Nursing / ICF",
                diag_1_group="Circulatory",
                number_inpatient=2,
            ),
            req,
        )
        self.assertGreater(pred["risk_percent"], 0.0)
        self.assertEqual(len(pred["top_drivers"]), 3)

    def test_static_cache_busting_present(self):
        html = (BASE_DIR / "static" / "index.html").read_text(encoding="utf-8")
        self.assertIn("/static/style.css?v=", html)
        self.assertIn("/static/script.js?v=", html)


class TestSQLMatchesPython(unittest.TestCase):
    def test_analysis_sql_matches_exported_summary(self):
        raw_csv = DATA_DIR / "raw" / "diabetic_data.csv"
        raw_map = DATA_DIR / "raw" / "IDS_mapping.csv"
        if not (raw_csv.exists() and raw_map.exists()):
            self.skipTest("Raw UCI files not present locally in data/raw/")

        con = duckdb.connect()
        lookup = {"admission_type_id": [], "discharge_disposition_id": [], "admission_source_id": []}
        missing = {"NULL", "Not Available", "Not Mapped", "Unknown/Invalid"}
        active = None
        with raw_map.open("r", encoding="utf-8") as fh:
            for row in csv.reader(fh):
                if not row or not row[0].strip():
                    continue
                tok = row[0].strip()
                if tok in lookup:
                    active = tok
                    continue
                if active and len(row) >= 2:
                    d = row[1].strip()
                    lookup[active].append((int(tok), None if d in missing else d))
        for k, recs in lookup.items():
            tbl = k.replace("_id", "_lookup")
            con.register(f"t_{tbl}", pd.DataFrame(recs, columns=[k, "description"]))
            con.execute(f"CREATE TABLE {tbl} AS SELECT * FROM t_{tbl}")

        con.execute(
            f"CREATE TABLE raw_encounters AS SELECT * FROM read_csv_auto('{raw_csv.as_posix()}', nullstr='?', sample_size=-1, types={{'diag_1':'VARCHAR','diag_2':'VARCHAR','diag_3':'VARCHAR','max_glu_serum':'VARCHAR','A1Cresult':'VARCHAR'}})"
        )
        con.execute("""
            CREATE TABLE encounters_clean AS
            SELECT
                encounter_id, patient_nbr,
                CASE WHEN gender IN ('Male','Female') THEN gender ELSE NULL END AS gender,
                CASE WHEN age IN ('[0-10)','[10-20)','[20-30)','[30-40)') THEN 'Under 40'
                     WHEN age='[40-50)' THEN '40-49' WHEN age='[50-60)' THEN '50-59'
                     WHEN age='[60-70)' THEN '60-69' WHEN age='[70-80)' THEN '70-79' ELSE '80+' END AS age_band,
                CASE WHEN age IN ('[0-10)','[10-20)','[20-30)','[30-40)') THEN 1
                     WHEN age='[40-50)' THEN 2 WHEN age='[50-60)' THEN 3
                     WHEN age='[60-70)' THEN 4 WHEN age='[70-80)' THEN 5 ELSE 6 END AS age_order,
                discharge_disposition_id,
                CASE WHEN discharge_disposition_id=1 THEN 'Discharged to Home'
                     WHEN discharge_disposition_id IN (6,8) THEN 'Home Health Service'
                     WHEN discharge_disposition_id IN (3,4,15,24) THEN 'Skilled Nursing / ICF'
                     WHEN discharge_disposition_id IN (2,5,22,23,27,28,29,30) THEN 'Rehab / Inpatient Transfer'
                     WHEN discharge_disposition_id=7 THEN 'Left AMA' ELSE 'Other / Unknown' END AS discharge_group,
                number_inpatient,
                CASE WHEN number_inpatient>=4 THEN '4+' ELSE CAST(number_inpatient AS VARCHAR) END AS inpatient_bin,
                LEAST(number_inpatient, 4) AS inpatient_bin_order,
                CASE WHEN diag_1 IS NULL THEN 'Other' WHEN STARTS_WITH(diag_1,'250') THEN 'Diabetes'
                     WHEN STARTS_WITH(diag_1,'V') OR STARTS_WITH(diag_1,'E') THEN 'Other'
                     WHEN TRY_CAST(SPLIT_PART(diag_1,'.',1) AS INTEGER) BETWEEN 390 AND 459 OR TRY_CAST(SPLIT_PART(diag_1,'.',1) AS INTEGER)=785 THEN 'Circulatory'
                     WHEN TRY_CAST(SPLIT_PART(diag_1,'.',1) AS INTEGER) BETWEEN 460 AND 519 OR TRY_CAST(SPLIT_PART(diag_1,'.',1) AS INTEGER)=786 THEN 'Respiratory'
                     WHEN TRY_CAST(SPLIT_PART(diag_1,'.',1) AS INTEGER) BETWEEN 520 AND 579 OR TRY_CAST(SPLIT_PART(diag_1,'.',1) AS INTEGER)=787 THEN 'Digestive'
                     WHEN TRY_CAST(SPLIT_PART(diag_1,'.',1) AS INTEGER) BETWEEN 800 AND 999 THEN 'Injury'
                     WHEN TRY_CAST(SPLIT_PART(diag_1,'.',1) AS INTEGER) BETWEEN 710 AND 739 THEN 'Musculoskeletal'
                     WHEN TRY_CAST(SPLIT_PART(diag_1,'.',1) AS INTEGER) BETWEEN 580 AND 629 OR TRY_CAST(SPLIT_PART(diag_1,'.',1) AS INTEGER)=788 THEN 'Genitourinary'
                     WHEN TRY_CAST(SPLIT_PART(diag_1,'.',1) AS INTEGER) BETWEEN 140 AND 239 THEN 'Neoplasms' ELSE 'Other' END AS diag_1_group,
                CASE WHEN readmitted='<30' THEN 1 ELSE 0 END AS readmitted_30d
            FROM raw_encounters
            WHERE discharge_disposition_id NOT IN (11,13,14,19,20,21)
        """)

        sql_text = (BASE_DIR / "analysis.sql").read_text(encoding="utf-8")
        stmts = [s.strip() for s in sql_text.split(";") if s.strip() and not all(ln.strip().startswith("--") or not ln.strip() for ln in s.strip().splitlines())]
        self.assertEqual(len(stmts), 8)

        funnel = con.execute(stmts[0]).df().iloc[0]
        summary = json.loads((DATA_DIR / "summary.json").read_text(encoding="utf-8"))
        self.assertEqual(int(funnel["eligible_discharges"]), summary["kpis"]["encounters_analyzed"])
        self.assertEqual(int(funnel["distinct_encounters"]), summary["kpis"]["encounters_analyzed"])
        self.assertEqual(int(funnel["readmissions_30d"]), summary["kpis"]["readmissions_30d"])


if __name__ == "__main__":
    unittest.main()
