"use strict";

const target = document.getElementById("pricing-models");
const note = document.getElementById("pricing-note");

function price(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return "—";
  return "$" + number.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 8 });
}

function card(model) {
  const box = document.createElement("article");
  box.className = "price-card";
  const title = document.createElement("h2");
  title.textContent = model.display_name;
  const identifier = document.createElement("code");
  identifier.className = "model-id";
  identifier.textContent = model.model;
  box.append(title, identifier);
  const category = model.category || (model.simulated ? "simulated" : "standard");
  const labels = { uncensored: "Uncensored", standard: "Standard", simulated: "Simulated route" };
  if (labels[category]) {
    const pill = document.createElement("span");
    pill.className = "pill";
    pill.textContent = labels[category];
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
    note.textContent = "Prices are in USD per 1 million tokens. Card payments are charged in USD through Stripe Checkout.";
    if (!models.length) {
      target.textContent = "Models are being prepared. Check back soon.";
      return;
    }
    target.replaceChildren(...models.map((model) => card(model)));
  } catch (error) {
    note.textContent = "";
    target.textContent = error.message;
  }
}

load();
