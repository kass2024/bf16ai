"use strict";

const target = document.getElementById("pricing-models");
const note = document.getElementById("pricing-note");

function price(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return "—";
  return "$" + number.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 8 });
}

function kes(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return "—";
  return "KES " + number.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function card(model, rate) {
  const box = document.createElement("article");
  box.className = "price-card";
  const title = document.createElement("h2");
  title.textContent = model.display_name;
  const identifier = document.createElement("code");
  identifier.className = "model-id";
  identifier.textContent = model.model;
  box.append(title, identifier);
  if (model.simulated) {
    const pill = document.createElement("span");
    pill.className = "pill";
    pill.textContent = "Simulated route";
    box.append(pill);
  }
  const list = document.createElement("dl");
  const rows = [
    ["Input", model.input],
    ["Cached input", model.cached],
    ["Output", model.output],
  ];
  for (const [label, value] of rows) {
    const term = document.createElement("dt");
    term.textContent = label;
    const detail = document.createElement("dd");
    const usd = document.createElement("strong");
    usd.textContent = price(value);
    detail.append(usd);
    if (rate) {
      const local = document.createElement("span");
      local.textContent = "≈ " + kes(Number(value) * Number(rate));
      detail.append(" ", local);
    }
    const unit = document.createElement("span");
    unit.className = "unit";
    unit.textContent = "per 1M tokens";
    detail.append(" ", unit);
    list.append(term, detail);
  }
  box.append(list);
  return box;
}

async function load() {
  try {
    const response = await fetch("/flashapi/api/catalog", { headers: { Accept: "application/json" } });
    if (!response.ok) throw new Error("Pricing is not available right now.");
    const catalog = await response.json();
    const models = Array.isArray(catalog.models) ? catalog.models : [];
    const rate = catalog.kes_per_usd;
    note.textContent = rate
      ? "KES estimates use the configured wallet rate of " + Number(rate).toLocaleString() + " KES per USD. Your deposit quote is fixed when you create an order."
      : "Prices are in USD. A Kenyan shilling deposit quote is fixed when you create an order.";
    if (!models.length) {
      target.textContent = "Models are being prepared. Check back soon.";
      return;
    }
    target.replaceChildren(...models.map((model) => card(model, rate)));
  } catch (error) {
    note.textContent = "";
    target.textContent = error.message;
  }
}

load();
