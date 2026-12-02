-- =============================================================================
-- Hospital Readmission Risk Analytics — Business SQL Analysis (DuckDB)
-- =============================================================================
-- Source: UCI Diabetes 130-US Hospitals (1999-2008)
-- Target definition: readmitted_30d = 1 when readmitted = '<30', else 0.
-- Exclusion rule: remove discharges ending in death or hospice
--   (discharge_disposition_id IN (11, 13, 14, 19, 20, 21)) because those
--   patients cannot be readmitted.
-- Denominator integrity: every query runs on the cleaned encounter-level table
--   `encounters_clean` (1 row = 1 eligible inpatient discharge, 99,343 rows).
-- Prerequisites: these queries expect DuckDB tables `raw_encounters`,
--   `encounters_clean`, and `discharge_disposition_lookup` to be created first
--   from `data/raw/diabetic_data.csv` and `data/raw/IDS_mapping.csv` (see
--   `analysis.ipynb` data-prep cells or `tests/test_analytics.py`).
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Query 1: Cohort Funnel & Denominator Validation
-- Purpose: Verify raw encounter count, hospice/expired exclusions, eligible
--          discharges, unique patients, and baseline 30-day readmission rate
--          with zero duplicate encounter IDs.
-- -----------------------------------------------------------------------------
SELECT
    (SELECT COUNT(*) FROM raw_encounters) AS raw_encounters,
    (SELECT COUNT(*) FROM raw_encounters
     WHERE discharge_disposition_id IN (11, 13, 14, 19, 20, 21)) AS excluded_death_hospice,
    COUNT(*) AS eligible_discharges,
    COUNT(DISTINCT encounter_id) AS distinct_encounters,
    COUNT(DISTINCT patient_nbr) AS unique_patients,
    SUM(readmitted_30d) AS readmissions_30d,
    ROUND(100.0 * AVG(readmitted_30d), 2) AS readmission_rate_30d_pct
FROM encounters_clean;

-- -----------------------------------------------------------------------------
-- Query 2: Readmission Rate & Contribution by Age Group
-- Purpose: Measure 30-day readmission risk across age bands, compare each
--          bracket against the overall baseline, and calculate each group's
--          share of total 30-day readmissions using window functions.
-- -----------------------------------------------------------------------------
WITH age_stats AS (
    SELECT
        age_band,
        age_order,
        COUNT(*) AS encounters,
        SUM(readmitted_30d) AS readmissions_30d,
        AVG(readmitted_30d) AS readmission_rate
    FROM encounters_clean
    GROUP BY age_band, age_order
)
SELECT
    age_band,
    encounters,
    ROUND(100.0 * encounters / SUM(encounters) OVER (), 1) AS encounter_share_pct,
    readmissions_30d,
    ROUND(100.0 * readmissions_30d / SUM(readmissions_30d) OVER (), 1) AS share_of_total_readmissions_pct,
    ROUND(100.0 * readmission_rate, 2) AS readmission_rate_pct,
    ROUND(100.0 * (readmission_rate - SUM(readmissions_30d) OVER () * 1.0 / SUM(encounters) OVER ()), 2) AS diff_vs_baseline_pts
FROM age_stats
ORDER BY age_order;

-- -----------------------------------------------------------------------------
-- Query 3: Readmission Rate by Previous Inpatient Visits (Past 12 Months)
-- Purpose: Quantify step-by-step risk escalation from 0 to 4+ prior inpatient
--          stays using LAG() and cumulative contribution to total readmissions.
-- -----------------------------------------------------------------------------
WITH inp_stats AS (
    SELECT
        inpatient_bin,
        inpatient_bin_order,
        COUNT(*) AS encounters,
        SUM(readmitted_30d) AS readmissions_30d,
        AVG(readmitted_30d) AS readmission_rate
    FROM encounters_clean
    GROUP BY inpatient_bin, inpatient_bin_order
)
SELECT
    inpatient_bin,
    encounters,
    ROUND(100.0 * encounters / SUM(encounters) OVER (), 1) AS encounter_share_pct,
    readmissions_30d,
    ROUND(100.0 * readmissions_30d / SUM(readmissions_30d) OVER (), 1) AS share_of_total_readmissions_pct,
    ROUND(100.0 * readmission_rate, 2) AS readmission_rate_pct,
    ROUND(100.0 * (readmission_rate - LAG(readmission_rate) OVER (ORDER BY inpatient_bin_order)), 2) AS step_increase_pts,
    ROUND(100.0 * SUM(readmissions_30d) OVER (ORDER BY inpatient_bin_order DESC) / SUM(readmissions_30d) OVER (), 1) AS cumulative_share_from_tier_up_pct
FROM inp_stats
ORDER BY inpatient_bin_order;

-- -----------------------------------------------------------------------------
-- Query 4: Direct Comparison — 0 Prior Inpatient Visits vs. 4+ Prior Visits
-- Purpose: Compare patients with no prior inpatient visits against frequent
--          utilizers (4+ stays) overall and verify the lift ratio.
-- -----------------------------------------------------------------------------
WITH two_groups AS (
    SELECT
        CASE
            WHEN number_inpatient = 0 THEN '0 prior inpatient visits'
            WHEN number_inpatient >= 4 THEN '4+ prior inpatient visits'
        END AS utilization_group,
        COUNT(*) AS encounters,
        SUM(readmitted_30d) AS readmissions_30d,
        AVG(readmitted_30d) AS readmission_rate
    FROM encounters_clean
    WHERE number_inpatient = 0 OR number_inpatient >= 4
    GROUP BY 1
)
SELECT
    utilization_group,
    encounters,
    readmissions_30d,
    ROUND(100.0 * readmission_rate, 2) AS readmission_rate_pct,
    ROUND(readmission_rate / MIN(readmission_rate) OVER (), 2) AS relative_risk_vs_zero
FROM two_groups
ORDER BY readmission_rate;

-- -----------------------------------------------------------------------------
-- Query 5: Readmission Rate by Discharge Disposition (Joined with IDS_mapping)
-- Purpose: Compare routine home discharges against post-acute care transfers
--          (skilled nursing, rehab, home health, AMA) and measure their share
--          of total 30-day readmissions.
-- -----------------------------------------------------------------------------
WITH joined_discharges AS (
    SELECT
        e.discharge_group,
        COALESCE(d.description, 'Unmapped / Missing') AS mapped_disposition,
        e.readmitted_30d
    FROM encounters_clean e
    LEFT JOIN discharge_disposition_lookup d USING (discharge_disposition_id)
),
grouped AS (
    SELECT
        discharge_group,
        COUNT(*) AS encounters,
        SUM(readmitted_30d) AS readmissions_30d,
        AVG(readmitted_30d) AS readmission_rate
    FROM joined_discharges
    GROUP BY discharge_group
)
SELECT
    DENSE_RANK() OVER (ORDER BY readmission_rate DESC) AS risk_rank,
    discharge_group,
    encounters,
    ROUND(100.0 * encounters / SUM(encounters) OVER (), 1) AS encounter_share_pct,
    readmissions_30d,
    ROUND(100.0 * readmissions_30d / SUM(readmissions_30d) OVER (), 1) AS share_of_total_readmissions_pct,
    ROUND(100.0 * readmission_rate, 2) AS readmission_rate_pct,
    ROUND(readmission_rate / (SUM(readmissions_30d) OVER () * 1.0 / SUM(encounters) OVER ()), 2) AS lift_vs_baseline
FROM grouped
ORDER BY readmission_rate DESC;

-- -----------------------------------------------------------------------------
-- Query 6: Readmission Rate by Primary Diagnosis Category (ICD-9 Chapters)
-- Purpose: Identify which clinical diagnosis groups have the highest 30-day
--          readmission rate and which contribute the largest volume of returns.
-- -----------------------------------------------------------------------------
WITH diag_stats AS (
    SELECT
        diag_1_group,
        COUNT(*) AS encounters,
        SUM(readmitted_30d) AS readmissions_30d,
        AVG(readmitted_30d) AS readmission_rate
    FROM encounters_clean
    GROUP BY diag_1_group
)
SELECT
    RANK() OVER (ORDER BY readmission_rate DESC) AS risk_rank,
    diag_1_group,
    encounters,
    ROUND(100.0 * encounters / SUM(encounters) OVER (), 1) AS volume_share_pct,
    readmissions_30d,
    ROUND(100.0 * readmissions_30d / SUM(readmissions_30d) OVER (), 1) AS share_of_total_readmissions_pct,
    ROUND(100.0 * readmission_rate, 2) AS readmission_rate_pct
FROM diag_stats
ORDER BY readmission_rate DESC;

-- -----------------------------------------------------------------------------
-- Query 7: Readmission Rate by Gender
-- Purpose: Check baseline 30-day readmission rates and volume contribution
--          across recorded gender categories (excluding rare invalid codes).
-- -----------------------------------------------------------------------------
WITH gender_stats AS (
    SELECT
        COALESCE(gender, 'Unknown / Missing') AS gender_group,
        COUNT(*) AS encounters,
        SUM(readmitted_30d) AS readmissions_30d,
        AVG(readmitted_30d) AS readmission_rate
    FROM encounters_clean
    GROUP BY 1
)
SELECT
    gender_group,
    encounters,
    ROUND(100.0 * encounters / SUM(encounters) OVER (), 1) AS encounter_share_pct,
    readmissions_30d,
    ROUND(100.0 * readmissions_30d / SUM(readmissions_30d) OVER (), 1) AS share_of_total_readmissions_pct,
    ROUND(100.0 * readmission_rate, 2) AS readmission_rate_pct,
    ROUND(100.0 * (readmission_rate - SUM(readmissions_30d) OVER () * 1.0 / SUM(encounters) OVER ()), 2) AS diff_vs_baseline_pts
FROM gender_stats
WHERE encounters >= 100
ORDER BY encounters DESC;

-- -----------------------------------------------------------------------------
-- Query 8: Highest-Risk Patient Segments (Actionable Care-Management Pockets)
-- Purpose: Combine prior inpatient utilization, discharge destination, and age
--          band to surface high-risk segments (minimum 150 encounters for
--          statistical stability) with lift vs. overall hospital baseline.
-- -----------------------------------------------------------------------------
WITH baseline AS (
    SELECT
        AVG(readmitted_30d) AS base_rate,
        SUM(readmitted_30d) AS total_readmissions
    FROM encounters_clean
),
segments AS (
    SELECT
        CASE
            WHEN number_inpatient >= 4 THEN '4+ prior stays'
            WHEN number_inpatient BETWEEN 2 AND 3 THEN '2-3 prior stays'
            WHEN number_inpatient = 1 THEN '1 prior stay'
            ELSE '0 prior stays'
        END AS prior_stays_tier,
        discharge_group,
        age_band,
        COUNT(*) AS encounters,
        SUM(readmitted_30d) AS readmissions_30d,
        AVG(readmitted_30d) AS readmission_rate
    FROM encounters_clean
    GROUP BY 1, 2, 3
    HAVING COUNT(*) >= 150
)
SELECT
    RANK() OVER (ORDER BY s.readmission_rate DESC) AS segment_rank,
    s.prior_stays_tier,
    s.discharge_group,
    s.age_band,
    s.encounters,
    s.readmissions_30d,
    ROUND(100.0 * s.readmission_rate, 2) AS readmission_rate_pct,
    ROUND(s.readmission_rate / b.base_rate, 2) AS lift_vs_baseline,
    ROUND(100.0 * s.readmissions_30d / b.total_readmissions, 2) AS share_of_total_readmissions_pct
FROM segments s
CROSS JOIN baseline b
ORDER BY s.readmission_rate DESC
LIMIT 10;
