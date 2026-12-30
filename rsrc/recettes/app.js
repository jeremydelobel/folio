// Read-only viewer. The Tools app encrypts the ledger (AES-256-GCM) before upload;
// the key only exists in the link, after the #, which browsers never send to a server.
const DATA_URL = "https://raw.githubusercontent.com/jeremydelobel/livre-recettes-partage/main/livre.json";
const REFRESH_MS = 5 * 60 * 1000; // GitHub caches the file for 5 minutes.
const AMOUNT = 2;
const DATES = [3, 4];

// Display names for the export headers, which have no accents.
const LABELS = ["N° de facture", "Client", "Montant", "Date d’émission", "Date d’encaissement", "Mode de paiement", "Fichier PDF"];

const $ = (id) => document.getElementById(id);
const euros = new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR" });
const dateTime = new Intl.DateTimeFormat("fr-FR", { dateStyle: "long", timeStyle: "short" });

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
  return JSON.parse(new TextDecoder().decode(plain));
}

function element(tag, text) {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

function formatCell(value, column) {
  if (value === "") return "—";
  if (column === AMOUNT) return euros.format(value);
  if (DATES.includes(column)) return value.split("-").reverse().join("/");
  return value;
}

function currentYear() {
  return book.years.find(({ year }) => year === selectedYear);
}

function render() {
  $("status").textContent = `Mis à jour le ${dateTime.format(new Date(book.updatedAt))}`;
  $("status").classList.remove("book__status--error");

  if (!book.years.length) {
    $("status").textContent += ". Aucune facture encaissée pour le moment.";
    $("content").hidden = true;
    return;
  }

  if (!currentYear()) selectedYear = book.years[0].year;
  const { rows } = currentYear();

  $("years").replaceChildren(...book.years.map(({ year }) => {
    const button = element("button", year);
    button.type = "button";
    button.setAttribute("aria-pressed", String(year === selectedYear));
    button.addEventListener("click", () => {
      selectedYear = year;
      render();
      $("years").querySelector('[aria-pressed="true"]').focus();
    });
    return button;
  }));

  $("total").textContent = euros.format(rows.reduce((sum, row) => sum + (Number(row[AMOUNT]) || 0), 0));
  $("count").textContent = String(rows.length);
  $("headers").replaceChildren(...LABELS.map((label) => {
    const header = element("th", label);
    header.scope = "col";
    return header;
  }));
  $("rows").replaceChildren(...rows.map((row) => {
    const line = document.createElement("tr");
    line.append(...row.map((value, column) => {
      const cell = element("td", formatCell(value, column));
      cell.dataset.label = LABELS[column];
      return cell;
    }));
    return line;
  }));
  $("content").hidden = false;
}

function showError(error) {
  const isLinkError = error instanceof LinkError;
  // A failed refresh keeps the last version on screen; a wrong key does not.
  if (book && !isLinkError) return;
  book = null;
  $("content").hidden = true;
  $("status").textContent = isLinkError
    ? error.message
    : "Le livre des recettes n’a pas pu être chargé. Vérifie ta connexion, puis recharge la page.";
  $("status").classList.add("book__status--error");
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
  download(fromBase64(currentYear().xlsx), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "xlsx");
});
$("download-csv").addEventListener("click", () => download(currentYear().csv, "text/csv;charset=utf-8", "csv"));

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
