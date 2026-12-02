(() => {
  let summaryData = null;
  let metricsData = null;
  let activeState = {};
  let calibrationChart = null;
  let capacityChart = null;
  let predSeq = 0;

  const fmtInt = (n) => Number(n).toLocaleString('en-US');
  const fmtCurrency = (n) => {
    const rounded = Math.round(n);
    const sign = rounded < 0 ? '-' : '';
    const abs = Math.abs(rounded);
    return `${sign}$${abs.toLocaleString('en-US')}`;
  };
  const fmtCompactCurrency = (n) => {
    const abs = Math.abs(n);
    if (abs >= 1e6) {
      const scaled = (abs / 1e6).toFixed(2);
      const sign = n < 0 && Number(scaled) > 0 ? '-' : '';
      return `${sign}$${scaled}M`;
    }
    if (abs >= 1e3) {
      const scaled = Math.round(abs / 1e3);
      const sign = n < 0 && scaled > 0 ? '-' : '';
      return `${sign}$${scaled}k`;
    }
    const rounded = Math.round(n);
    const sign = rounded < 0 ? '-' : '';
    return `${sign}$${Math.abs(rounded)}`;
  };

  function tealScale(ratePct) {
    if (ratePct === null || Number.isNaN(ratePct)) {
      return { bg: '#f1f5f9', fg: '#64748b' };
    }
    if (ratePct < 9.5) return { bg: '#f0fdfa', fg: '#0f172a' };
    if (ratePct < 14.5) return { bg: '#ccfbf1', fg: '#0f172a' };
    if (ratePct < 20.0) return { bg: '#5eead4', fg: '#0f172a' };
    if (ratePct < 26.0) return { bg: '#0d9488', fg: '#ffffff' };
    return { bg: '#0f766e', fg: '#ffffff' };
  }

  function updateRangeFill(slider) {
    const min = Number(slider.min);
    const max = Number(slider.max);
    const val = Number(slider.value);
    const pct = ((val - min) * 100) / (max - min);
    slider.style.background = `linear-gradient(to right, #0f766e 0%, #0f766e ${pct}%, #f1f5f9 ${pct}%, #f1f5f9 100%)`;
  }

  function renderHeaderKpis() {
    const k = summaryData.kpis;
    const a = summaryData.assumptions_default;
    const ratePct = (k.readmission_rate_30d * 100).toFixed(2);

    document.getElementById('kpi-rate').textContent = `${ratePct}%`;
    document.getElementById('kpi-rate-note').textContent =
      `${fmtInt(k.readmissions_30d)} returns within 30 days across eligible stays`;

    document.getElementById('kpi-encounters').textContent = fmtInt(k.encounters_analyzed);
    document.getElementById('kpi-encounters-note').textContent =
      `${fmtInt(k.unique_patients)} unique patients (${fmtInt(k.excluded_encounters)} hospice/expired excluded)`;

    document.getElementById('kpi-savings').textContent = fmtCompactCurrency(k.estimated_net_savings_cohort);
    document.getElementById('kpi-savings-note').textContent =
      `Net savings at >=${(k.optimal_threshold * 100).toFixed(1)}% risk cutoff ($${a.readmission_cost_usd / 1000}k / $${a.call_cost_usd} / ${Math.round(a.preventable_share * 100)}% assumptions)`;
  }

  function populateDiagnosisFilter() {
    const sel = document.getElementById('diagnosis-filter');
    sel.innerHTML = '';
    const diagCounts = {};
    for (const row of summaryData.cohorts.by_diagnosis) {
      diagCounts[row.diag_1_group] = row.encounters;
    }

    for (const grp of summaryData.heatmap.diagnosis_groups) {
      const opt = document.createElement('option');
      opt.value = grp;
      const n = grp === 'All Diagnoses' ? summaryData.kpis.encounters_analyzed : diagCounts[grp] || 0;
      opt.textContent = `${grp} (n = ${fmtInt(n)})`;
      sel.appendChild(opt);
    }
    sel.addEventListener('change', () => renderHeatmap(sel.value));
  }

  function renderHeatmap(diagnosisGroup) {
    const container = document.getElementById('heatmap-matrix');
    container.innerHTML = '';
    const hm = summaryData.heatmap;
    const cells = hm.cells_by_diagnosis[diagnosisGroup] || hm.cells_by_diagnosis['All Diagnoses'];
    const lookup = {};
    let totalEnc = 0;
    let totalRdm = 0;
    for (const c of cells) {
      lookup[`${c.age_band}|${c.inpatient_bin}`] = c;
      totalEnc += c.encounters;
      totalRdm += c.readmissions;
    }

    const headRow = document.createElement('div');
    headRow.className = 'heatmap-row';
    const corner = document.createElement('div');
    corner.className = 'heatmap-corner';
    corner.textContent = 'Age \\ Prior stays';
    headRow.appendChild(corner);

    const colTitles = {
      '0': '0 prior stays',
      '1': '1 prior stay',
      '2': '2 prior stays',
      '3': '3 prior stays',
      '4+': '4+ prior stays',
    };
    for (const ib of hm.inpatient_bins) {
      const col = document.createElement('div');
      col.className = 'heatmap-col-head';
      col.textContent = colTitles[ib] || ib;
      headRow.appendChild(col);
    }
    container.appendChild(headRow);

    const basePct = summaryData.kpis.readmission_rate_30d * 100;
    const detailPill = document.getElementById('heatmap-hover-detail');

    for (const age of hm.age_bands) {
      const rowEl = document.createElement('div');
      rowEl.className = 'heatmap-row';

      const ageLbl = document.createElement('div');
      ageLbl.className = 'heatmap-age-label';
      ageLbl.textContent = age.replace('-', '–');
      rowEl.appendChild(ageLbl);

      for (const ib of hm.inpatient_bins) {
        const cellData = lookup[`${age}|${ib}`] || { encounters: 0, readmissions: 0, readmission_rate: null };
        const ratePct = cellData.readmission_rate !== null ? cellData.readmission_rate * 100 : null;
        const { bg, fg } = tealScale(ratePct);

        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'heatmap-cell';
        btn.style.backgroundColor = bg;
        btn.style.color = fg;
        btn.textContent = ratePct !== null && cellData.encounters >= 5 ? `${ratePct.toFixed(1)}%` : 'n<5';

        const describeCell = () => {
          if (cellData.encounters === 0 || ratePct === null) {
            detailPill.textContent = `${age}, ${colTitles[ib]}: 0 encounters`;
            return;
          }
          const lift = (ratePct / basePct).toFixed(1);
          detailPill.textContent =
            `${diagnosisGroup} · ${age} · ${colTitles[ib]}: ${ratePct.toFixed(1)}% (${fmtInt(cellData.readmissions)} / ${fmtInt(cellData.encounters)} stays, ${lift}x avg)`;
        };

        btn.addEventListener('mouseenter', describeCell);
        btn.addEventListener('focus', describeCell);
        btn.addEventListener('click', () => {
          describeCell();
          document.getElementById('sim-age').value = age;
          document.getElementById('sim-inpatient').value = ib === '4+' ? 4 : Number(ib);
          if (diagnosisGroup !== 'All Diagnoses') {
            document.getElementById('sim-diag').value = diagnosisGroup;
          }
          clearActivePreset();
          runPrediction();
        });

        rowEl.appendChild(btn);
      }
      container.appendChild(rowEl);
    }

    const sliceRate = totalEnc > 0 ? ((100 * totalRdm) / totalEnc).toFixed(2) : '0.00';
    document.getElementById('heatmap-footnote').textContent =
      `${diagnosisGroup} 30-day readmission rate: ${sliceRate}% across ${fmtInt(totalEnc)} stays (hospital baseline: ${basePct.toFixed(2)}%).`;
  }

  function populateSelect(id, options) {
    const el = document.getElementById(id);
    el.innerHTML = '';
    for (const val of options) {
      const opt = document.createElement('option');
      opt.value = val;
      opt.textContent = val.replace('-', '–');
      el.appendChild(opt);
    }
  }

  function clearActivePreset() {
    document.querySelectorAll('.preset-btn').forEach((b) => b.classList.remove('active'));
  }

  function applySimulatorValues(values) {
    activeState = { ...summaryData.simulator.defaults, ...values };
    document.getElementById('sim-age').value = activeState.age_band;
    document.getElementById('sim-discharge').value = activeState.discharge_group;
    document.getElementById('sim-diag').value = activeState.diag_1_group;
    document.getElementById('sim-adm').value = activeState.admission_type_group;
    document.getElementById('sim-inpatient').value = activeState.number_inpatient;
    document.getElementById('sim-los').value = activeState.time_in_hospital;
    document.getElementById('sim-diagnoses').value = activeState.number_diagnoses;
    document.getElementById('sim-meds').value = activeState.num_medications;
  }

  function setupSimulator() {
    const opts = summaryData.simulator.options;
    populateSelect('sim-age', opts.age_band);
    populateSelect('sim-discharge', opts.discharge_group);
    populateSelect('sim-diag', opts.diag_1_group);
    populateSelect('sim-adm', opts.admission_type_group);

    const presetWrap = document.getElementById('preset-buttons');
    presetWrap.innerHTML = '';
    summaryData.simulator.presets.forEach((preset, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `preset-btn${idx === 1 ? ' active' : ''}`;
      btn.textContent = preset.name;
      btn.addEventListener('click', () => {
        clearActivePreset();
        btn.classList.add('active');
        applySimulatorValues(preset.values);
        runPrediction();
      });
      presetWrap.appendChild(btn);
    });

    // Default to preset #2 ("Post-SNF Cardiac Stay") to match Figma design context
    const initialPreset = summaryData.simulator.presets[1] || summaryData.simulator.presets[0];
    applySimulatorValues(initialPreset.values);

    document.getElementById('predict-btn').addEventListener('click', () => runPrediction());
    document.getElementById('simulator-form').addEventListener('change', () => {
      clearActivePreset();
      runPrediction();
    });
  }

  async function runPrediction() {
    const reqSeq = ++predSeq;
    const clampInt = (id, min, max, fallback) => {
      const raw = Number.parseInt(document.getElementById(id).value, 10);
      if (Number.isNaN(raw)) return fallback;
      return Math.min(max, Math.max(min, raw));
    };

    const payload = {
      ...summaryData.simulator.defaults,
      ...activeState,
      age_band: document.getElementById('sim-age').value,
      discharge_group: document.getElementById('sim-discharge').value,
      diag_1_group: document.getElementById('sim-diag').value,
      admission_type_group: document.getElementById('sim-adm').value,
      number_inpatient: clampInt('sim-inpatient', 0, 25, 0),
      time_in_hospital: clampInt('sim-los', 1, 14, 4),
      number_diagnoses: clampInt('sim-diagnoses', 1, 16, 7),
      num_medications: clampInt('sim-meds', 1, 85, 15),
    };

    try {
      const data = await fetchJsonWithRetry('/api/predict', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      }, 2, 700);
      if (reqSeq !== predSeq) return;

      document.getElementById('pred-score').textContent = `${data.risk_percent.toFixed(1)}%`;
      const tierEl = document.getElementById('pred-tier');
      tierEl.textContent = `Action Tier: ${data.action_tier}`;
      tierEl.className = data.action_tier === 'Standard Discharge' ? 'tier-badge tier-low' : 'tier-badge';
      document.getElementById('pred-guidance').textContent =
        `${data.action_detail} (${data.relative_vs_baseline.toFixed(2)}x the ${data.baseline_percent}% hospital baseline).`;

      const listEl = document.getElementById('pred-drivers');
      listEl.innerHTML = '';
      for (const drv of data.top_drivers) {
        const li = document.createElement('li');
        const sign = drv.impact_pts > 0 ? '+' : '';
        const tag = drv.impact_pts > 0 ? 'risk' : 'protective';
        li.textContent = `${drv.label} (${sign}${drv.impact_pts.toFixed(1)} pts ${tag})`;
        listEl.appendChild(li);
      }
    } catch (_err) {
      if (reqSeq !== predSeq) return;
      document.getElementById('pred-score').textContent = '—';
      const tierEl = document.getElementById('pred-tier');
      tierEl.textContent = 'Prediction unavailable';
      tierEl.className = 'tier-badge tier-low';
      document.getElementById('pred-guidance').textContent =
        'Could not score current inputs. Click "Estimate 30-Day Readmission Risk" above to retry.';
      document.getElementById('pred-drivers').innerHTML = '';
    }
  }

  function setupCalculator() {
    const defs = summaryData.assumptions_default;
    const rSlider = document.getElementById('calc-readm-cost');
    const cSlider = document.getElementById('calc-call-cost');
    const pSlider = document.getElementById('calc-prevent-pct');
    const capSlider = document.getElementById('calc-capacity-pct');

    rSlider.value = defs.readmission_cost_usd;
    cSlider.value = defs.call_cost_usd;
    pSlider.value = Math.round(defs.preventable_share * 100);
    capSlider.value = defs.nearest_slider_capacity_pct;

    let capacityTouched = false;
    const recalc = () => {
      for (const s of [rSlider, cSlider, pSlider, capSlider]) updateRangeFill(s);

      const readmCost = Number(rSlider.value);
      const callCost = Number(cSlider.value);
      const preventShare = Number(pSlider.value) / 100;
      const capPct = Number(capSlider.value);

      document.getElementById('val-readm-cost').textContent = fmtCurrency(readmCost);
      document.getElementById('val-call-cost').textContent = fmtCurrency(callCost);
      document.getElementById('val-prevent-pct').textContent = `${Math.round(preventShare * 100)}%`;

      const curve = summaryData.decision_curve;
      const scale = summaryData.kpis.encounters_analyzed / curve.test_encounters;
      const isDefaultAssumptions =
        readmCost === defs.readmission_cost_usd &&
        callCost === defs.call_cost_usd &&
        Math.abs(preventShare - defs.preventable_share) < 1e-6;
      const useExact =
        !capacityTouched &&
        isDefaultAssumptions &&
        curve.optimal_policy_exact &&
        !curve.optimal_policy_exact.is_no_call_policy;
      const pt = useExact ? curve.optimal_policy_exact : curve.percentiles[capPct - 1];

      document.getElementById('val-capacity-pct').textContent = useExact
        ? `${(pt.call_share * 100).toFixed(1)}% (optimal >= ${(pt.threshold * 100).toFixed(1)}%)`
        : `${capPct}% (score >= ${(pt.threshold * 100).toFixed(1)}%)`;

      const callsCohort = Math.round(pt.calls_test * scale);
      const caughtCohort = Math.round(pt.readmissions_caught_test * scale);
      const callingCostCohort = callsCohort * callCost;
      const avoidedReadmCohort = caughtCohort * preventShare;
      const avoidedCostCohort = avoidedReadmCohort * readmCost;
      const netCohort = Math.round(avoidedCostCohort - callingCostCohort);
      const netTest = pt.readmissions_caught_test * preventShare * readmCost - pt.calls_test * callCost;
      const grossExposureCohort = caughtCohort * readmCost;
      const breakEvenPct = grossExposureCohort > 0 ? (100 * callingCostCohort) / grossExposureCohort : null;

      const td = metricsData.threshold_decision;
      const caught05Test = (td.default_05_calls_test * td.default_05_caught_per_100_calls) / 100;
      const net05Cohort = Math.round((caught05Test * preventShare * readmCost - td.default_05_calls_test * callCost) * scale);

      document.getElementById('calc-net-savings').textContent = fmtCurrency(netCohort);
      document.getElementById('calc-net-sub').textContent =
        `Across ${fmtInt(summaryData.kpis.encounters_analyzed)} cohort (${fmtCompactCurrency(netTest)} on 20% test set)`;

      document.getElementById('calc-breakeven').textContent =
        breakEvenPct !== null ? `${breakEvenPct.toFixed(1)}%` : '—';
      document.getElementById('calc-breakeven-sub').textContent =
        breakEvenPct !== null && preventShare * 100 >= breakEvenPct
          ? `Below your ${Math.round(preventShare * 100)}% assumption (positive net scenario)`
          : `Above your ${Math.round(preventShare * 100)}% assumption (net negative scenario)`;

      document.getElementById('calc-contacted').textContent = fmtInt(callsCohort);
      document.getElementById('calc-calling-cost').textContent = fmtCurrency(callingCostCohort);
      document.getElementById('calc-caught').textContent =
        `${fmtInt(caughtCohort)} (${pt.caught_per_100_calls.toFixed(1)} / 100 calls)`;
      document.getElementById('calc-avoided-count').textContent = `${Math.round(avoidedReadmCohort).toLocaleString('en-US')} stays`;
      document.getElementById('calc-avoided-cost').textContent = fmtCurrency(avoidedCostCohort);

      const diffVs05 = netCohort - net05Cohort;
      const callShare05Pct = ((100 * td.default_05_calls_test) / curve.test_encounters).toFixed(2);
      const footnoteEl = document.getElementById('calc-footnote');
      if (netCohort < 0) {
        footnoteEl.textContent =
          `At this call capacity, estimated outreach cost exceeds avoided readmission cost (${fmtCurrency(netCohort)} net)—reduce capacity, lower call cost, or require higher preventability to break even.`;
      } else if (diffVs05 >= 0) {
        footnoteEl.textContent =
          `Scenario comparison vs. naive 0.50 cutoff: at 0.50, only ${callShare05Pct}% of discharges get called (${fmtCurrency(net05Cohort)} net), leaving ${fmtCompactCurrency(diffVs05)} on the table under these assumptions.`;
      } else {
        footnoteEl.textContent =
          `Net positive (${fmtCurrency(netCohort)}), though ${fmtCompactCurrency(Math.abs(diffVs05))} below the naive 0.50 cutoff (${fmtCurrency(net05Cohort)} net) under these assumptions.`;
      }
    };

    for (const s of [rSlider, cSlider, pSlider]) {
      s.addEventListener('input', recalc);
    }
    capSlider.addEventListener('input', () => {
      capacityTouched = true;
      recalc();
    });
    recalc();
  }

  function renderTopSegments() {
    const tbody = document.getElementById('top-segments-tbody');
    if (!tbody || !summaryData.cohorts.top_risk_segments) return;
    tbody.innerHTML = '';
    for (const seg of summaryData.cohorts.top_risk_segments) {
      const tr = document.createElement('tr');
      const vals = [
        `#${seg.segment_rank}`,
        seg.prior_stays_tier,
        seg.discharge_group,
        seg.age_band.replace('-', '–'),
        fmtInt(seg.encounters),
        `${seg.readmission_rate_pct.toFixed(1)}%`,
        `${seg.lift_vs_baseline.toFixed(2)}x`,
        `${seg.share_of_total_readmissions_pct.toFixed(2)}%`,
      ];
      vals.forEach((txt) => {
        const td = document.createElement('td');
        td.textContent = txt;
        tr.appendChild(td);
      });
      tbody.appendChild(tr);
    }
  }

  function renderCallingCapacity() {
    const capData = summaryData.calling_capacity;
    if (!capData) return;
    const noteEl = document.getElementById('capacity-note');
    if (noteEl && capData.note) noteEl.textContent = capData.note;

    const tbody = document.getElementById('capacity-tbody');
    if (tbody) {
      tbody.innerHTML = '';
      for (const tier of capData.tiers) {
        const tr = document.createElement('tr');
        const vals = [
          `Top ${tier.capacity_pct}%`,
          fmtInt(tier.patients_selected_test),
          fmtInt(tier.readmissions_captured_test),
          `${(tier.recall * 100).toFixed(1)}%`,
          `${tier.prevalence_pct.toFixed(1)}%`,
          `${tier.lift_vs_baseline.toFixed(2)}x`,
          fmtCurrency(tier.estimated_outreach_cost_test),
        ];
        vals.forEach((txt) => {
          const td = document.createElement('td');
          td.textContent = txt;
          tr.appendChild(td);
        });
        tbody.appendChild(tr);
      }
    }

    const ctx = document.getElementById('capacity-canvas');
    if (ctx && window.Chart) {
      if (capacityChart) capacityChart.destroy();
      const labels = capData.tiers.map((t) => `Top ${t.capacity_pct}%`);
      const recallVals = capData.tiers.map((t) => +(t.recall * 100).toFixed(1));
      const liftVals = capData.tiers.map((t) => t.lift_vs_baseline);

      capacityChart = new window.Chart(ctx, {
        type: 'bar',
        data: {
          labels,
          datasets: [
            {
              label: 'Readmissions Captured (Recall %)',
              data: recallVals,
              backgroundColor: 'rgba(15, 118, 110, 0.82)',
              borderRadius: 6,
              yAxisID: 'y',
            },
            {
              label: 'Lift vs. Baseline (x)',
              data: liftVals,
              type: 'line',
              borderColor: '#0f172a',
              backgroundColor: '#0f172a',
              borderWidth: 2,
              pointRadius: 4,
              yAxisID: 'y1',
            },
          ],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: {
            legend: { position: 'bottom', labels: { boxWidth: 12, font: { family: 'Inter', size: 11 } } },
          },
          scales: {
            y: {
              beginAtZero: true,
              max: 70,
              title: { display: true, text: 'Recall (%)', color: '#475569', font: { family: 'Inter', size: 11 } },
              ticks: { callback: (v) => `${v}%`, color: '#64748b', font: { family: 'Inter', size: 10 } },
              grid: { color: '#f1f5f9' },
            },
            y1: {
              beginAtZero: true,
              max: 2.8,
              position: 'right',
              title: { display: true, text: 'Lift (x)', color: '#0f172a', font: { family: 'Inter', size: 11 } },
              ticks: { callback: (v) => `${v}x`, color: '#64748b', font: { family: 'Inter', size: 10 } },
              grid: { drawOnChartArea: false },
            },
          },
        },
      });
    }
  }

  function renderBusinessInsights() {
    const grid = document.getElementById('insights-grid');
    if (!grid || !summaryData.business_insights) return;
    grid.innerHTML = '';
    for (const item of summaryData.business_insights) {
      const card = document.createElement('article');
      card.className = 'insight-card';

      const head = document.createElement('div');
      head.className = 'insight-head';
      const h3 = document.createElement('h3');
      h3.className = 'insight-title';
      h3.textContent = item.title;
      const pill = document.createElement('span');
      pill.className = 'insight-pill';
      pill.textContent = item.metric;
      head.appendChild(h3);
      head.appendChild(pill);

      const p1 = document.createElement('p');
      p1.className = 'insight-text';
      p1.textContent = `${item.what_data_shows} ${item.why_it_matters}`;

      const p2 = document.createElement('p');
      p2.className = 'insight-rec';
      p2.innerHTML = `<strong>Recommendation:</strong> `;
      p2.appendChild(document.createTextNode(item.recommendation));

      card.appendChild(head);
      card.appendChild(p1);
      card.appendChild(p2);
      grid.appendChild(card);
    }
  }

  function renderModelCard() {
    const hm = metricsData.headline_metrics;
    const td = metricsData.threshold_decision;
    const lr = metricsData.model_comparison.find((m) => m.model === 'Logistic Regression');
    const sp = metricsData.split;

    document.getElementById('mc-model-name').textContent = metricsData.selected_model;
    document.getElementById('mc-rationale').textContent =
      `${metricsData.selection_rationale} Evaluated on ${fmtInt(sp.test_encounters)} held-out encounters (${fmtInt(sp.test_patients)} patients; ${sp.patient_overlap} patient overlap with train).`;

    const hgbVal = metricsData.model_comparison.find((m) => m.model === 'HistGradientBoosting');
    document.getElementById('mc-roc').textContent = hm.roc_auc.toFixed(4);
    document.getElementById('mc-roc-sub').textContent = 'Untouched 20% patient test set';

    document.getElementById('mc-pr').textContent = hm.pr_auc.toFixed(4);
    const prGain = lr && hgbVal ? (hgbVal.val_pr_auc - lr.val_pr_auc).toFixed(4) : '';
    document.getElementById('mc-pr-sub').textContent = prGain
      ? `Val +${prGain} vs LR (${(hm.baseline_rate * 100).toFixed(2)}% test base)`
      : `Baseline ${(hm.baseline_rate * 100).toFixed(2)}%`;

    document.getElementById('mc-top20').textContent = `${(hm.top20_precision * 100).toFixed(2)}%`;
    document.getElementById('mc-top20-sub').textContent = `Captures ${(hm.top20_recall * 100).toFixed(1)}% of readmissions`;

    document.getElementById('mc-yield').textContent = `${td.caught_per_100_calls.toFixed(1)} / 100`;
    document.getElementById('mc-yield-sub').textContent = `Readmissions caught at >= ${td.optimal_threshold.toFixed(3)}`;

    document.getElementById('mc-brier-note').textContent =
      `Brier score: ${hm.brier_score.toFixed(4)} · Predicted deciles track observed rates closely across risk tiers.`;

    // Side-by-side held-out test Model Comparison table
    const cmpBody = document.getElementById('model-compare-tbody');
    if (cmpBody && metricsData.model_comparison) {
      cmpBody.innerHTML = '';
      for (const m of metricsData.model_comparison) {
        const tr = document.createElement('tr');
        const nameTd = document.createElement('td');
        nameTd.textContent = m.model;
        if (m.selected) {
          const badge = document.createElement('span');
          badge.className = 'selected-badge';
          badge.textContent = 'Selected';
          nameTd.appendChild(badge);
        }
        tr.appendChild(nameTd);

        const cols = [
          m.roc_auc.toFixed(4),
          m.pr_auc.toFixed(4),
          `${(m.precision * 100).toFixed(1)}%`,
          `${(m.recall * 100).toFixed(1)}%`,
          m.f1_score.toFixed(4),
          `${(m.recall_at_20 * 100).toFixed(1)}%`,
          `${(m.precision_at_20 * 100).toFixed(1)}%`,
          m.brier_score.toFixed(4),
        ];
        cols.forEach((txt) => {
          const tdEl = document.createElement('td');
          tdEl.textContent = txt;
          tr.appendChild(tdEl);
        });
        cmpBody.appendChild(tr);
      }
    }

    // Validation checks
    const valUl = document.getElementById('mc-validation');
    if (valUl && metricsData.validation_checks) {
      valUl.innerHTML = '';
      for (const chk of metricsData.validation_checks) {
        const li = document.createElement('li');
        li.textContent = chk;
        valUl.appendChild(li);
      }
    }

    // Subgroup fairness table
    const tbody = document.getElementById('fairness-tbody');
    tbody.innerHTML = '';
    for (const row of metricsData.subgroup_performance) {
      const tr = document.createElement('tr');
      const cells = [
        `${row.Group.replace('-', '–')}`,
        fmtInt(row.Encounters),
        `${row['Observed Rate (%)'].toFixed(1)}%`,
        `${row['Mean Predicted (%)'].toFixed(1)}%`,
        row['ROC-AUC'].toFixed(4),
        `${row['Precision >= Top-20% Cutoff (%)'].toFixed(1)}%`,
      ];
      cells.forEach((txt) => {
        const tdEl = document.createElement('td');
        tdEl.textContent = txt;
        tr.appendChild(tdEl);
      });
      tbody.appendChild(tr);
    }

    // Limitations
    const limUl = document.getElementById('mc-limitations');
    limUl.innerHTML = '';
    for (const item of metricsData.limitations) {
      const li = document.createElement('li');
      li.textContent = item;
      limUl.appendChild(li);
    }

    // Calibration Chart (Chart.js)
    const ctx = document.getElementById('calibration-canvas');
    if (ctx && window.Chart) {
      if (calibrationChart) calibrationChart.destroy();
      const pts = metricsData.calibration.map((b) => ({
        x: +(b.mean_predicted * 100).toFixed(2),
        y: +(b.observed_rate * 100).toFixed(2),
        n: b.encounters,
        decile: b.decile,
      }));
      calibrationChart = new window.Chart(ctx, {
        type: 'scatter',
        data: {
          datasets: [
            {
              label: 'Perfect calibration',
              data: [{ x: 3, y: 3 }, { x: 29, y: 29 }],
              type: 'line',
              borderColor: '#94a3b8',
              borderDash: [5, 5],
              borderWidth: 1.5,
              pointRadius: 0,
              fill: false,
            },
            {
              label: 'Observed vs. Predicted (%)',
              data: pts,
              showLine: true,
              borderColor: '#0f766e',
              backgroundColor: '#0f766e',
              borderWidth: 2.2,
              pointRadius: 4,
              pointHoverRadius: 6,
            },
          ],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: {
            legend: { display: false },
            tooltip: {
              callbacks: {
                label: (c) => {
                  const raw = c.raw;
                  if (!raw || !raw.decile) return '';
                  return `Decile ${raw.decile}: Pred ${raw.x}% · Obs ${raw.y}% (n=${fmtInt(raw.n)})`;
                },
              },
            },
          },
          scales: {
            x: {
              type: 'linear',
              min: 3,
              max: 29,
              title: { display: true, text: 'Mean Predicted Risk (%)', color: '#475569', font: { family: 'Inter', size: 11 } },
              ticks: { callback: (v) => `${v}%`, color: '#64748b', font: { family: 'Inter', size: 10 } },
              grid: { color: '#f1f5f9' },
            },
            y: {
              min: 3,
              max: 29,
              title: { display: true, text: 'Observed 30d Rate (%)', color: '#475569', font: { family: 'Inter', size: 11 } },
              ticks: { callback: (v) => `${v}%`, color: '#64748b', font: { family: 'Inter', size: 10 } },
              grid: { color: '#f1f5f9' },
            },
          },
        },
      });
    }
  }

  async function fetchJsonWithRetry(url, options = {}, retries = 3, delayMs = 1000) {
    let lastErr = null;
    for (let attempt = 0; attempt <= retries; attempt += 1) {
      try {
        const resp = await fetch(url, { cache: 'no-store', ...options });
        if (resp.ok) {
          return await resp.json();
        }
        lastErr = new Error(`${url} returned HTTP ${resp.status}`);
        // Retry only on transient server/gateway errors (e.g., Render cold-start 502/503/504)
        if (resp.status < 500 && resp.status !== 429) {
          throw lastErr;
        }
      } catch (err) {
        lastErr = err;
      }
      if (attempt < retries) {
        await new Promise((resolve) => setTimeout(resolve, delayMs * (attempt + 1)));
      }
    }
    throw lastErr || new Error(`Failed to fetch ${url}`);
  }

  async function init() {
    try {
      const [sumData, metData] = await Promise.all([
        fetchJsonWithRetry('/api/summary'),
        fetchJsonWithRetry('/api/metrics'),
      ]);
      summaryData = sumData;
      metricsData = metData;

      renderHeaderKpis();
      populateDiagnosisFilter();
      renderHeatmap('All Diagnoses');
      renderTopSegments();
      renderCallingCapacity();
      setupSimulator();
      setupCalculator();
      renderModelCard();
      renderBusinessInsights();
      await runPrediction();
    } catch (err) {
      console.error('Dashboard initialization failed:', err);
      document.getElementById('kpi-rate-note').textContent = 'Failed to load dashboard data.';
      const tierEl = document.getElementById('pred-tier');
      tierEl.textContent = 'Load failed — click to retry';
      tierEl.className = 'tier-badge tier-low';
      tierEl.style.cursor = 'pointer';
      tierEl.onclick = () => {
        tierEl.onclick = null;
        tierEl.style.cursor = '';
        tierEl.textContent = 'Retrying…';
        init();
      };
      document.getElementById('mc-rationale').textContent =
        'Unable to load model metrics. Click "Load failed — click to retry" above or refresh the page.';
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
