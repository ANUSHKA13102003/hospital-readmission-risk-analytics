from __future__ import annotations

from contextlib import asynccontextmanager
import json
from pathlib import Path
from typing import Any, Literal

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
import joblib
import pandas as pd
from pydantic import BaseModel, Field, field_validator, model_validator

BASE_DIR = Path(__file__).resolve().parent
DATA_DIR = BASE_DIR / "data"
STATIC_DIR = BASE_DIR / "static"

CONTRAST_PROFILE: dict[str, Any] = {
    "number_inpatient": 1,
    "discharge_group": "Skilled Nursing / ICF",
    "time_in_hospital": 7,
    "number_emergency": 1,
    "number_diagnoses": 9,
    "num_medications": 20,
}


class PredictRequest(BaseModel):
    age_band: Literal["Under 40", "40-49", "50-59", "60-69", "70-79", "80+"] = "60-69"
    gender: Literal["Female", "Male"] = "Female"
    discharge_group: Literal[
        "Discharged to Home",
        "Home Health Service",
        "Skilled Nursing / ICF",
        "Rehab / Inpatient Transfer",
        "Left AMA",
        "Other / Unknown",
    ] = "Discharged to Home"
    diag_1_group: Literal[
        "Diabetes",
        "Injury",
        "Other",
        "Circulatory",
        "Genitourinary",
        "Neoplasms",
        "Digestive",
        "Respiratory",
        "Musculoskeletal",
    ] = "Circulatory"
    admission_type_group: Literal["Emergency", "Urgent", "Elective", "Other / Unknown"] = "Emergency"
    insulin: Literal["No", "Steady", "Up", "Down"] = "No"
    diabetesMed: bool = True
    number_inpatient: int = Field(default=0, ge=0, le=25)
    number_emergency: int = Field(default=0, ge=0, le=80)
    number_outpatient: int = Field(default=0, ge=0, le=50)
    time_in_hospital: int = Field(default=4, ge=1, le=14)
    number_diagnoses: int = Field(default=8, ge=1, le=16)
    num_medications: int = Field(default=15, ge=1, le=85)
    num_lab_procedures: int = Field(default=44, ge=1, le=140)
    num_procedures: int = Field(default=1, ge=0, le=6)

    @field_validator("diabetesMed", mode="before")
    @classmethod
    def _coerce_diabetes_med(cls, v: Any) -> bool:
        if isinstance(v, bool):
            return v
        if v in (1, "1", "Yes", "yes", "true", "True"):
            return True
        if v in (0, "0", "No", "no", "false", "False"):
            return False
        raise ValueError("diabetesMed must be boolean, 'Yes'/'No', or 1/0")


class FinancialScenarioRequest(BaseModel):
    patients_contacted: int = Field(ge=0)
    actual_readmissions_reached: float = Field(ge=0)
    readmission_cost_usd: float = Field(default=15000.0, gt=0)
    call_cost_usd: float = Field(default=225.0, ge=0)
    preventable_share: float = Field(default=0.12, ge=0.0, le=1.0)

    @model_validator(mode="after")
    def validate_reached_within_contacted(self) -> "FinancialScenarioRequest":
        if self.actual_readmissions_reached > self.patients_contacted:
            raise ValueError(
                "actual_readmissions_reached cannot exceed patients_contacted "
                "(each contacted discharge can have at most one 30-day readmission)."
            )
        return self


def calculate_financial_scenario(
    patients_contacted: int,
    actual_readmissions_reached: float,
    readmission_cost_usd: float = 15000.0,
    call_cost_usd: float = 225.0,
    preventable_share: float = 0.12,
) -> dict[str, Any]:
    """Compute transparent scenario-based financial impact and break-even preventability rate."""
    if actual_readmissions_reached > patients_contacted:
        raise ValueError(
            "actual_readmissions_reached cannot exceed patients_contacted "
            "(each contacted discharge can have at most one 30-day readmission)."
        )
    total_calling_cost = patients_contacted * call_cost_usd
    expected_avoided_readmissions = actual_readmissions_reached * preventable_share
    expected_avoided_cost = expected_avoided_readmissions * readmission_cost_usd
    estimated_net_savings = expected_avoided_cost - total_calling_cost
    gross_exposure = actual_readmissions_reached * readmission_cost_usd
    break_even_rate = (total_calling_cost / gross_exposure) if gross_exposure > 0 else None

    return {
        "patients_contacted": int(patients_contacted),
        "total_calling_cost": round(total_calling_cost, 2),
        "expected_readmissions_reached": round(actual_readmissions_reached, 1),
        "expected_avoided_readmissions": round(expected_avoided_readmissions, 1),
        "expected_avoided_cost": round(expected_avoided_cost, 2),
        "estimated_net_savings": round(estimated_net_savings, 2),
        "break_even_preventable_rate": round(break_even_rate, 4) if break_even_rate is not None else None,
        "break_even_preventable_pct": round(100.0 * break_even_rate, 2) if break_even_rate is not None else None,
        "disclaimer": "Scenario-based estimate using adjustable assumptions, not experimentally proven hospital savings.",
    }


def _describe_feature(col: str, val: Any, vs_contrast: bool = False) -> str:
    if col == "number_inpatient":
        if val == 0:
            return "Zero prior inpatient stays in past 12 months" + (" (vs. 1 stay)" if vs_contrast else "")
        return f"{val} prior inpatient stay{'s' if val != 1 else ''} in the past 12 months"
    if col == "discharge_group":
        if val == "Discharged to Home":
            return "Discharged directly to home" + (" (vs. skilled nursing)" if vs_contrast else "")
        return f"Discharged to {val} instead of home"
    if col == "number_emergency":
        if val == 0:
            return "Zero prior emergency room visits in past year"
        return f"{val} emergency room visit{'s' if val != 1 else ''} in the past year"
    if col == "number_outpatient":
        return f"{val} prior outpatient visit{'s' if val != 1 else ''} in the past year"
    if col == "time_in_hospital":
        return f"{val}-day inpatient length of stay"
    if col == "number_diagnoses":
        return f"{val} active diagnoses coded at discharge"
    if col == "num_medications":
        return f"{val} distinct medications administered"
    if col == "num_lab_procedures":
        return f"{val} lab procedures performed during stay"
    if col == "num_procedures":
        return f"{val} non-lab clinical procedure{'s' if val != 1 else ''}"
    if col == "age_band":
        return f"Patient age bracket: {val}"
    if col == "diag_1_group":
        return f"Primary diagnosis group: {val}"
    if col == "admission_type_group":
        return f"{val} hospital admission"
    if col == "insulin":
        if val in ("Up", "Down"):
            return f"Insulin dosage titrated ({val.lower()}) during stay"
        if val == "Steady":
            return "Maintained on steady inpatient insulin"
        return "No inpatient insulin required"
    if col == "diabetesMed":
        return "Discharged on active diabetes medication" if bool(val) else "No diabetes medication ordered"
    if col == "gender":
        return f"Patient sex recorded as {val}"
    return f"{col}: {val}"


@asynccontextmanager
async def lifespan(app: FastAPI):
    summary_path = DATA_DIR / "summary.json"
    metrics_path = DATA_DIR / "metrics.json"
    model_path = DATA_DIR / "model.joblib"

    for required in (summary_path, metrics_path, model_path):
        if not required.exists():
            raise RuntimeError(f"Missing required artifact at startup: {required}")

    app.state.summary = json.loads(summary_path.read_text(encoding="utf-8"))
    app.state.metrics = json.loads(metrics_path.read_text(encoding="utf-8"))
    app.state.model_bundle = joblib.load(model_path)
    yield


app = FastAPI(
    title="Hospital Readmission Risk — Healthcare Analytics API",
    description="Which discharged patients will return within 30 days, and what is calling them first worth?",
    version="1.0.0",
    lifespan=lifespan,
)


@app.middleware("http")
async def add_cache_control_headers(request: Request, call_next):
    response = await call_next(request)
    path = request.url.path
    if path.startswith("/api/"):
        response.headers["Cache-Control"] = "no-store"
    elif path == "/" or path.startswith("/static/"):
        response.headers["Cache-Control"] = "no-cache, must-revalidate"
    return response


app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")


@app.get("/", include_in_schema=False)
def serve_dashboard() -> FileResponse:
    index_file = STATIC_DIR / "index.html"
    if not index_file.exists():
        raise HTTPException(status_code=404, detail="Dashboard index.html not found.")
    return FileResponse(index_file)


@app.get("/health")
def health_check(request: Request) -> dict[str, Any]:
    bundle = getattr(request.app.state, "model_bundle", None)
    return {
        "status": "ok",
        "model_loaded": bundle is not None,
        "selected_model": bundle["model_name"] if bundle else None,
    }


@app.get("/api/summary")
def get_summary(request: Request) -> dict[str, Any]:
    return request.app.state.summary


@app.get("/api/metrics")
def get_metrics(request: Request) -> dict[str, Any]:
    return request.app.state.metrics


@app.post("/api/financial-impact")
def compute_financial_impact(payload: FinancialScenarioRequest) -> dict[str, Any]:
    return calculate_financial_scenario(
        patients_contacted=payload.patients_contacted,
        actual_readmissions_reached=payload.actual_readmissions_reached,
        readmission_cost_usd=payload.readmission_cost_usd,
        call_cost_usd=payload.call_cost_usd,
        preventable_share=payload.preventable_share,
    )


@app.post("/api/predict")
def predict_readmission(payload: PredictRequest, request: Request) -> dict[str, Any]:
    bundle = request.app.state.model_bundle
    pipeline = bundle["pipeline"]
    feature_cols: list[str] = bundle["feature_cols"]
    baseline: dict[str, Any] = bundle["baseline_profile"]
    opt_threshold: float = float(bundle["optimal_threshold"])
    high_threshold: float = float(bundle.get("high_priority_threshold", 0.20))
    base_rate: float = float(bundle["baseline_rate"])

    patient_dict = payload.model_dump()
    patient_row = {col: patient_dict[col] for col in feature_cols}
    base_row = {col: baseline[col] for col in feature_cols}
    rows: list[dict[str, Any]] = [patient_row, base_row]
    meta: list[tuple[str, bool, int, int]] = []

    for col in feature_cols:
        if patient_row[col] != base_row[col]:
            minus_j = dict(patient_row)
            minus_j[col] = base_row[col]
            plus_j = dict(base_row)
            plus_j[col] = patient_row[col]
            idx_minus = len(rows)
            rows.append(minus_j)
            idx_plus = len(rows)
            rows.append(plus_j)
            meta.append((col, False, idx_minus, idx_plus))
        elif col in CONTRAST_PROFILE and patient_row[col] != CONTRAST_PROFILE[col]:
            contrast_row = dict(patient_row)
            contrast_row[col] = CONTRAST_PROFILE[col]
            idx_c = len(rows)
            rows.append(contrast_row)
            meta.append((col, True, idx_c, idx_c))

    batch_df = pd.DataFrame(rows, columns=feature_cols)
    probs = pipeline.predict_proba(batch_df)[:, 1]
    risk = float(probs[0])
    p_base = float(probs[1])

    direct_drivers: list[dict[str, Any]] = []
    contrast_drivers: list[dict[str, Any]] = []
    for col, is_contrast, idx_a, idx_b in meta:
        if is_contrast:
            delta_pts = round(100.0 * (risk - float(probs[idx_a])), 2)
        else:
            loo = risk - float(probs[idx_a])
            loi = float(probs[idx_b]) - p_base
            delta_pts = round(100.0 * 0.5 * (loo + loi), 2)
        if abs(delta_pts) < 0.05:
            continue
        entry = {
            "feature": col,
            "label": _describe_feature(col, patient_row[col], vs_contrast=is_contrast),
            "impact_pts": delta_pts,
            "direction": "increases_risk" if delta_pts > 0 else "reduces_risk",
        }
        if is_contrast:
            contrast_drivers.append(entry)
        else:
            direct_drivers.append(entry)

    direct_drivers.sort(key=lambda d: abs(d["impact_pts"]), reverse=True)
    contrast_drivers.sort(key=lambda d: abs(d["impact_pts"]), reverse=True)
    top_drivers = (direct_drivers + contrast_drivers)[:3]

    if risk >= high_threshold:
        action_tier = "Priority Call + 7-Day Clinic"
        action_detail = "Schedule 24–48h nurse outreach call, pharmacist medication review, and 7-day clinic visit."
    elif risk >= opt_threshold:
        action_tier = "48h Nurse Call"
        action_detail = f"Above {100 * opt_threshold:.1f}% cost-optimal threshold: schedule structured 48-hour nurse transition call."
    else:
        action_tier = "Standard Discharge"
        action_detail = f"Below {100 * opt_threshold:.1f}% call threshold: provide standard discharge instructions and portal check-in."

    return {
        "risk_score": round(risk, 4),
        "risk_percent": round(100.0 * risk, 1),
        "baseline_percent": round(100.0 * base_rate, 2),
        "relative_vs_baseline": round(risk / base_rate, 2),
        "optimal_threshold": opt_threshold,
        "action_tier": action_tier,
        "action_detail": action_detail,
        "top_drivers": top_drivers,
    }
