"use strict";

let financeProviders = [];
const requestedFinancePeriod = () => {
  const fields = new FormData(get("finance-report"));
  const query = new URLSearchParams({period: fields.get("period")});
  if (fields.get("scope")) query.set("scope", fields.get("scope"));
  if (fields.get("date")) query.set("date", fields.get("date"));
  return query.toString();
};

function usd(value) {
  if (value === null || value === undefined) return "Pending evidence";
  const text = String(value);
  return "USD " + (text.includes(".") ? text.replace(/0+$/, "").replace(/\.$/, "") : text);
}

function selectFinanceRates() {
  const form = get("finance-rates");
  const provider = financeProviders.find(row => row.slug === form.elements.slug.value);
  if (!provider) return;
  form.elements.schedule.value = provider.schedule || "flat";
  form.elements.policy.value = provider.retail_policy || "fixed";
  form.elements.markup.value = provider.markup_percent || "100";
  form.elements.source.value = provider.source || "";
  for (const section of ["peak", "offpeak", "retail"]) {
    for (const field of ["input", "cached", "output"]) {
      form.elements[section + "_" + field].value = provider[section]?.[field] ?? "";
    }
  }
}

async function refreshFinance(populateEditor = false) {
  if (!get("finance") || !session) return;
  const report = await json("/flashapi/api/finance?" + requestedFinancePeriod());
  get("finance-basis").textContent = report.mode + " report. " + report.start + " through " + report.end_exclusive +
    " (end date excluded). " + (report.costs.final ? "Every recorded provider day has statement coverage." :
      report.costs.uncovered_provider_days + " provider day(s) await a statement.") +
    (report.costs.unknown_requests ? " " + report.costs.unknown_requests + " attempt(s) lack usable cost evidence." : "") +
    (report.unmatched_bills ? " " + report.unmatched_bills + " wallet charge(s) lack a linked attempt." : "");
  table(get("finance-summary"), ["Measure", "Amount"], [
    ["Verified customer deposits", "KES " + report.deposits_kes],
    ["Recorded customer refunds", "KES " + report.refunds_kes],
    ["Earned revenue", usd(report.earned_usd)],
    ["Simulated wallet charges", usd(report.simulated_debits_usd)],
    ["Upstream cost used in this report", usd(report.costs.applied_cost)],
    ["Provider statement totals", usd(report.costs.statement_cost)],
    ["Usage-rated upstream cost", usd(report.costs.rated)],
    ["Statement variance where a statement was supplied", usd(report.costs.statement_variance)],
    ["Gross profit", usd(report.gross_usd)],
    ["Payment processing fees", usd(report.payment_fees_usd)],
    ["Hosting", usd(report.hosting_usd)],
    ["Other operating expenses", usd(report.operating_expenses_usd)],
    ["Operating profit", usd(report.operating_usd)],
    ["Outstanding customer wallet balances now", usd(report.balances.current_customer_wallet_usd)],
    ["Cash-backed balance supported by recorded activity", usd(report.balances.cash_backed_supported_usd)],
    ["Cash ledger amount requiring wallet reconciliation", usd(report.balances.unmatched_cash_usd)],
    ["Current approved KES per USD", report.fx?.kes_per_usd || "Unconfigured"],
  ]);
  table(get("finance-alerts"), ["Alert", "Provider", "Detail"], report.alerts.map(row => [
    row.type, row.provider || "All", row.detail,
  ]));
  financeProviders = report.providers;
  const selector = get("finance-provider");
  const selected = selector.value;
  selector.replaceChildren(...financeProviders.map(provider => new Option(provider.slug, provider.slug)));
  if (financeProviders.some(provider => provider.slug === selected)) selector.value = selected;
  else populateEditor = true;
  if (populateEditor) selectFinanceRates();
  const thresholds = get("finance-thresholds");
  thresholds.elements.min_margin.value = report.settings.min_margin ?? "";
  thresholds.elements.low_balance_usd.value = report.settings.low_balance_usd ?? "";
  const rateTriplet = (prices) => prices ? ["cached", "input", "output"].map(field => prices[field]).join(" / ") : "—";
  table(get("finance-rates-table"), ["Provider", "Peak wholesale", "Off-peak wholesale", "Retail", "Upstream balance"],
    financeProviders.map(row => [
      row.display_name, rateTriplet(row.peak), rateTriplet(row.offpeak), rateTriplet(row.retail),
      row.total_balance === null ? "No observation" : row.currency + " " + row.total_balance + " · " + row.check_result,
    ]));
  for (const [target,key] of [["finance-customers","user_id"],["finance-keys","token_id"],["finance-models","model_name"]]) {
    table(get(target), ["ID or model", "Requests", "Wallet quota charged", "Earned USD", "Assigned cost", "Gross profit", "Unmatched"],
      report.dimensions[key].map(row => [
        row.item, row.calls, row.quota, usd(row.earned_usd), usd(row.assigned_cost), usd(row.gross_usd), row.unmatched,
      ]));
  }
  table(get("finance-requests"), ["Request", "Correlation", "Customer", "Key", "Model", "Period", "Billed quota", "Cost basis", "Cost", "Gross profit"],
    report.requests.map(row => [
      row.request_id, row.correlation, row.user_id, row.token_id, row.model_name, row.pricing_period,
      row.quota, row.cost_basis, usd(row.confirmed_usd ?? row.rated_cost_usd), usd(row.gross_usd),
    ]));
  table(get("finance-reconciliation"), ["Service date", "Provider", "Matched or rated", "Statement", "Variance"],
    report.reconciliation.map(row => [row.date,row.provider,usd(row.usage_or_confirmed),usd(row.statement),usd(row.variance)]));
  table(get("finance-unmatched"), ["Correlation", "Provider", "Model", "Period", "Status", "Rated cost"],
    report.unmatched_attempts.map(row => [row.correlation, row.provider_slug, row.model, row.pricing_period,
      row.outcome, usd(row.rated_cost_usd)]));
}

if (get("finance")) {
  get("finance-provider").addEventListener("change", selectFinanceRates);
  onForm("finance-report", () => refreshFinance());
  onForm("finance-rates", async (values) => {
    const payload = {slug: values.slug, schedule: values.schedule, policy: values.policy,
      markup: values.markup, source: values.source};
    for (const section of ["peak", "offpeak", "retail"]) {
      payload[section] = Object.fromEntries(["input", "cached", "output"].map(field => [field, values[section + "_" + field]]));
    }
    await json("/flashapi/api/finance/rates", payload);
    await refresh();
    await refreshFinance(true);
    notice("Rate revision saved. Apply model pricing in the gateway.");
  });
  for (const action of ["fx","thresholds","calendar","entry","statements"]) {
    onForm("finance-" + action, async (values) => {
      await json("/flashapi/api/finance/" + action, values);
      await refreshFinance();
      notice("Financial settings or evidence recorded.");
    });
  }
}
