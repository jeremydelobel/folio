// Read-only viewer. The Tools app encrypts the ledger (AES-256-GCM) before upload;
// the key only exists in the link, after the #, which browsers never send to a server.
const DATA_URL = "https://raw.githubusercontent.com/jeremydelobel/livre-recettes-partage/main/livre.json";
const REFRESH_MS = 5 * 60 * 1000; // GitHub caches the file for 5 minutes.
const ALL_YEARS = "all";

const $ = (id) => document.getElementById(id);
const euros = new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR" });
const wholeEuros = new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR", maximumFractionDigits: 0 });
const monthName = new Intl.DateTimeFormat("fr-FR", { month: "long", year: "numeric" });
const dateTime = new Intl.DateTimeFormat("fr-FR", { dateStyle: "medium", timeStyle: "short" });

let book = null;
let selectedYear = null;
let lastLoad = 0;

class LinkError extends Error {}

const fromBase64 = (text) => Uint8Array.from(atob(text), (char) => char.charCodeAt(0));

async function readKey() {
  const text = location.hash.slice(1).replace(/-/g, "+").replace(/_/g, "/");
  try {
    return await crypto.subtle.importKey("raw", fromBase64(text), "AES-GCM", false, ["decrypt"]);
  } catch {
    throw new LinkError("Ce lien est incomplet. Demande à Jérémy de te renvoyer le lien entier.");
  }
}

async function loadBook() {
  const key = await readKey();
  const response = await fetch(DATA_URL, { cache: "no-cache" });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const { iv, data } = await response.json();
  let plain;
  try {
    plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromBase64(iv) }, key, fromBase64(data));
  } catch {
    throw new LinkError("Ce lien n’est plus valable. Demande le nouveau lien à Jérémy.");
  }
  const next = JSON.parse(new TextDecoder().decode(plain));
  if (!next.invoices) throw new LinkError("Le livre des recettes doit être renvoyé depuis une version plus récente de Tools.");
  return next;
}

// The markup below mirrors the ledger view of the Tools app, minus its editing controls.
function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
}

const hasAmount = ({ amount }) => typeof amount === "number";
const sumAmounts = (invoices) => invoices.reduce((sum, { amount }) => sum + (amount || 0), 0);
const formatAmount = (invoice) => (hasAmount(invoice) ? euros.format(invoice.amount) : "—");
const formatDate = (value) => (value ? value.split("-").reverse().join("/") : "—");
const plural = (count, singular, many) => `${count} ${count === 1 ? singular : many}`;
const currentYear = () => String(new Date().getFullYear());

function listYears() {
  const years = new Set([currentYear(), ...book.years.map(({ year }) => year)]);
  return [...years].sort().reverse();
}

function visibleInvoices() {
  const search = $("search").value.trim().toLowerCase();
  const found = book.invoices.filter(({ number, client, file }) =>
    [number, client, file].filter(Boolean).join(" ").toLowerCase().includes(search)
  );
  const byDateThenFile = (key) => (left, right) =>
    (right[key] || "").localeCompare(left[key] || "") ||
    (right.issued || "").localeCompare(left.issued || "") ||
    (left.file || "").localeCompare(right.file || "", "fr");

  return {
    unpaid: found.filter(({ paid }) => !paid).sort(byDateThenFile("issued")),
    paid: found
      .filter(({ paid }) => paid && (selectedYear === ALL_YEARS || paid.startsWith(selectedYear)))
      .sort(byDateThenFile("paid"))
  };
}

function renderSummary({ unpaid, paid }) {
  const metrics = [
    ["Total encaissé", euros.format(sumAmounts(paid)), "paid"],
    ["En attente", euros.format(sumAmounts(unpaid)), "pending"],
    ["Factures affichées", unpaid.length + paid.length, ""],
    ["Période", selectedYear === ALL_YEARS ? "Toutes" : selectedYear, ""]
  ];
  $("summary").innerHTML = metrics.map(([label, value, tone]) => `
    <div class="summary-metric" data-tone="${tone}">
      <span class="summary-label">${label}</span>
      <strong class="summary-value">${escapeHtml(value)}</strong>
    </div>`).join("");
}

// First segment up to the VAT limit, second one up to the micro-enterprise ceiling.
// The search does not affect it.
function renderThresholds() {
  const year = selectedYear === ALL_YEARS ? currentYear() : selectedYear;
  const limits = book.rules.limits[year];
  $("thresholds").hidden = !limits;
  if (!limits) return;

  const { vatLimit, microCeiling } = limits;
  const total = sumAmounts(book.invoices.filter(({ paid }) => paid?.startsWith(year)));
  const clamp = (ratio) => Math.min(Math.max(ratio, 0), 1);
  const segments = [
    { label: "TVA immédiate", limit: vatLimit, ratio: clamp(total / vatLimit), exceeded: "Seuil franchi, TVA à facturer" },
    { label: "Plafond micro", limit: microCeiling, ratio: clamp((total - vatLimit) / (microCeiling - vatLimit)), exceeded: "Plafond dépassé" }
  ];

  $("thresholds").innerHTML = `
    <header class="threshold-header">
      <span class="summary-label">Seuils ${escapeHtml(year)}</span>
      <span>${euros.format(total)} encaissés</span>
    </header>
    <div class="threshold-gauge">${segments.map(({ label, limit, ratio, exceeded }) => {
      const isExceeded = total > limit;
      const status = isExceeded ? exceeded : `Reste ${wholeEuros.format(limit - total)}`;
      return `
        <div class="threshold-segment" data-tone="${isExceeded ? "exceeded" : ratio >= 0.8 ? "near" : "ok"}">
          <div class="threshold-track" role="meter" aria-label="${label}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(ratio * 100)}" aria-valuetext="${status}"><span class="threshold-fill"></span></div>
          <div class="threshold-legend">
            <span>${label} <strong>${wholeEuros.format(limit)}</strong></span>
            <span class="threshold-status">${status}</span>
          </div>
        </div>`;
    }).join("")}</div>`;

  // Set from script: the page's security policy blocks inline style attributes.
  $("thresholds").querySelector(".threshold-gauge").style.gridTemplateColumns = `${vatLimit}fr ${microCeiling - vatLimit}fr`;
  $("thresholds").querySelectorAll(".threshold-fill").forEach((fill, index) => {
    fill.style.width = `${(segments[index].ratio * 100).toFixed(1)}%`;
  });
}

function renderTable(invoices) {
  return `
    <div class="table-shell">
      <table>
        <colgroup><col class="col-number" /><col /><col class="col-issued" /><col class="col-paid" /><col class="col-amount" /></colgroup>
        <thead><tr><th scope="col">Facture</th><th scope="col">Client</th><th scope="col">Émission</th><th scope="col">Paiement</th><th scope="col" class="align-right">Montant</th></tr></thead>
        <tbody>${invoices.map((invoice) => `
          <tr>
            <td class="cell-number">
              <div class="invoice-ref${invoice.number ? "" : " is-missing"}">${escapeHtml(invoice.number || "Numéro à compléter")}</div>
              ${invoice.number ? "" : `<span class="invoice-fallback">${escapeHtml(invoice.file)}</span>`}
              ${invoice.needsReview ? '<span class="table-flag">À vérifier</span>' : ""}
            </td>
            <td class="cell-client">${escapeHtml(invoice.client || "—")}</td>
            <td class="cell-date" data-label="Émission">${escapeHtml(formatDate(invoice.issued))}</td>
            <td class="cell-date" data-label="Paiement">${invoice.paid ? escapeHtml(formatDate(invoice.paid)) : "En attente"}</td>
            <td class="cell-amount align-right">${formatAmount(invoice)}</td>
          </tr>`).join("")}
        </tbody>
      </table>
    </div>`;
}

const renderEmpty = (text) => `<div class="empty-state">${text}</div>`;

function renderMonths(invoices) {
  const months = new Map();
  for (const invoice of invoices) {
    const key = invoice.paid.slice(0, 7);
    months.set(key, [...(months.get(key) || []), invoice]);
  }

  return [...months].map(([key, group]) => {
    const [year, month] = key.split("-").map(Number);
    const total = sumAmounts(group);
    const { socialRates, trainingRate } = book.rules;
    // Rounded per line, as on the URSSAF declaration.
    const urssaf = Math.round(total * socialRates[key]) + Math.round(total * trainingRate);
    const missing = group.filter((invoice) => !hasAmount(invoice)).length;
    return `
      <section class="month-block">
        <header class="month-header">
          <div class="month-heading">
            <h3>${escapeHtml(monthName.format(new Date(year, month - 1, 1)))}</h3>
            <span>${plural(group.length, "facture", "factures")}</span>
            ${missing ? `<span class="total-warning">${plural(missing, "montant", "montants")} à compléter</span>` : ""}
          </div>
          <div class="month-totals">
            <span>URSSAF <strong class="is-negative">${euros.format(urssaf)}</strong></span>
            <span>Total <strong class="is-positive">${euros.format(total)}</strong></span>
          </div>
        </header>
        ${renderTable(group)}
      </section>`;
  }).join("");
}

const exportFiles = () => book.years.find(({ year }) => year === selectedYear);

function renderInvoices() {
  const visible = visibleInvoices();
  renderSummary(visible);
  renderThresholds();
  $("unpaid").innerHTML = visible.unpaid.length ? renderTable(visible.unpaid) : renderEmpty("Aucune facture en attente.");
  $("paid").innerHTML = visible.paid.length ? renderMonths(visible.paid) : renderEmpty("Aucune facture encaissée sur cette période.");
  $("unpaid-count").textContent = visible.unpaid.length;
  $("paid-count").textContent = visible.paid.length;

  for (const id of ["download-xlsx", "download-csv"]) {
    $(id).disabled = !exportFiles();
    $(id).title = exportFiles() ? "" : "Choisis une année avec des factures encaissées";
  }
}

function render() {
  const years = listYears();
  if (selectedYear !== ALL_YEARS && !years.includes(selectedYear)) selectedYear = currentYear();
  $("year").replaceChildren(...[ALL_YEARS, ...years].map((year) => new Option(year === ALL_YEARS ? "Toutes" : year, year)));
  $("year").value = selectedYear;
  $("updated-at").textContent = dateTime.format(new Date(book.updatedAt));
  renderInvoices();
  $("status").hidden = true;
  $("actions").hidden = false;
  $("content").hidden = false;
}

function showError(error) {
  const isLinkError = error instanceof LinkError;
  // A failed refresh keeps the last version on screen; a wrong key does not.
  if (book && !isLinkError) return;
  book = null;
  $("content").hidden = true;
  $("actions").hidden = true;
  $("status").hidden = false;
  $("status").textContent = isLinkError
    ? error.message
    : "Le livre des recettes n’a pas pu être chargé. Vérifie ta connexion, puis recharge la page.";
  $("status").classList.add("banner-error");
}

async function refresh() {
  lastLoad = Date.now();
  try {
    const next = await loadBook();
    if (next.updatedAt === book?.updatedAt) return;
    book = next;
    render();
  } catch (error) {
    showError(error);
  }
}

function download(content, type, extension) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([content], { type }));
  link.download = `livre-recettes-${selectedYear}.${extension}`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
}

$("download-xlsx").addEventListener("click", () => {
  download(fromBase64(exportFiles().xlsx), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "xlsx");
});
$("download-csv").addEventListener("click", () => download(exportFiles().csv, "text/csv;charset=utf-8", "csv"));

$("search").addEventListener("input", renderInvoices);
$("year").addEventListener("change", () => {
  selectedYear = $("year").value;
  renderInvoices();
});

const refreshIfStale = () => {
  if (!document.hidden && Date.now() - lastLoad >= REFRESH_MS) void refresh();
};
setInterval(refreshIfStale, 60_000);
document.addEventListener("visibilitychange", refreshIfStale);
window.addEventListener("hashchange", () => {
  book = null;
  void refresh();
});
void refresh();
