import type { ChatAttachment } from "./types";

export const ATTACHMENT_LIMIT = 5;
const MAX_FILE_BYTES = 20 * 1024 * 1024;
const MAX_TEXT = 24_000;
const MAX_IMAGE_DATA = 220_000;
const MAX_PIXELS = 36_000_000;
const MAX_PDF_PAGES = 24;
const IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "webp", "gif", "bmp", "avif", "ico"]);

function decodeText(bytes: Uint8Array, truncated = false) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes);
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes, { stream: truncated });
    return /[\0-\x08\x0E-\x1F]/.test(text.slice(0, 2048)) ? null : text;
  } catch {
    return null;
  }
}

async function visualData(canvas: HTMLCanvasElement) {
  for (const quality of [0.86, 0.73, 0.6, 0.45]) {
    const dataUrl = canvas.toDataURL("image/jpeg", quality);
    if (dataUrl.length <= MAX_IMAGE_DATA) return dataUrl;
  }
  const small = document.createElement("canvas");
  small.width = Math.max(1, Math.floor(canvas.width * 0.65));
  small.height = Math.max(1, Math.floor(canvas.height * 0.65));
  small.getContext("2d")?.drawImage(canvas, 0, 0, small.width, small.height);
  const result = small.toDataURL("image/jpeg", 0.55);
  if (result.length > MAX_IMAGE_DATA) throw new Error("Image is too complex. Crop it to the area you want to analyze.");
  return result;
}

function imageCanvas(width: number, height: number) {
  const factor = Math.min(1, 1600 / Math.max(width, height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width * factor));
  canvas.height = Math.max(1, Math.round(height * factor));
  return canvas;
}

async function readImage(file: File) {
  const bitmap = await createImageBitmap(file);
  try {
    if (bitmap.width * bitmap.height > MAX_PIXELS) throw new Error("Image exceeds the 36 megapixel limit.");
    const canvas = imageCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Could not prepare the image in this window.");
    context.fillStyle = "#fff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return { image: await visualData(canvas), detail: bitmap.width + " × " + bitmap.height };
  } finally {
    bitmap.close();
  }
}

async function readPdf(bytes: Uint8Array) {
  const [{ getDocument, PDFWorker }, { default: LocalWorker }] = await Promise.all([
    import("pdfjs-dist"), import("pdfjs-dist/build/pdf.worker.min.mjs?worker&inline"),
  ]);
  const port = new LocalWorker();
  const worker = PDFWorker.create({ port });
  const task = getDocument({ data: bytes, worker, useWasm: false,
    useWorkerFetch: false, maxImageSize: MAX_PIXELS, stopAtErrors: true });
  let timedOut = false;
  const timer = window.setTimeout(() => { timedOut = true; void task.destroy().catch(() => undefined); }, 14_000);
  const pages: string[] = [];
  let total = 0;
  let visited = 0;
  try {
    const pdf = await task.promise;
    for (let number = 1; number <= Math.min(pdf.numPages, MAX_PDF_PAGES) && total < MAX_TEXT; number++) {
      const page = await pdf.getPage(number);
      const content = await page.getTextContent();
      const text = content.items.map((item) => "str" in item ? item.str + (item.hasEOL ? "\n" : " ") : "").join("").trim();
      visited = number;
      if (text) {
        pages.push("Page " + number + "\n" + text);
        total += text.length;
      }
      page.cleanup();
    }
    if (pages.length) {
      const limited = total > MAX_TEXT || visited < pdf.numPages;
      return {
        text: pages.join("\n\n").slice(0, MAX_TEXT),
        detail: limited ? "Extracted an excerpt from the first " + visited + " of " + pdf.numPages + " pages" : pdf.numPages + " pages",
      };
    }

    const page = await pdf.getPage(1);
    const original = page.getViewport({ scale: 1 });
    const canvas = imageCanvas(original.width, original.height);
    const viewport = page.getViewport({ scale: Math.min(canvas.width / original.width, canvas.height / original.height) });
    await page.render({ canvas, viewport, background: "#fff" }).promise;
    return { image: await visualData(canvas), detail: "Scanned PDF · page 1 of " + pdf.numPages };
  } catch (error) {
    if (timedOut) throw new Error("PDF extraction timed out. Try attaching an excerpt.");
    if (error instanceof Error && error.name === "PasswordException") throw new Error("Unlock the PDF before attaching it.");
    throw new Error("Could not extract this PDF. Check that it opens or attach an excerpt.");
  } finally {
    window.clearTimeout(timer);
    await task.destroy().catch(() => undefined);
    worker.destroy();
    port.terminate();
  }
}

function parseXml(bytes: Uint8Array) {
  const xml = new TextDecoder().decode(bytes);
  if (/<!DOCTYPE/i.test(xml)) throw new Error("This document uses a format Studio cannot safely read.");
  const document = new DOMParser().parseFromString(xml, "application/xml");
  if (document.querySelector("parsererror")) throw new Error("Could not parse the embedded document text.");
  return document;
}

const OFFICE_PART = /^(?:word\/(?:document|header\d*|footer\d*|footnotes|endnotes)|ppt\/slides\/slide\d+|xl\/(?:sharedStrings|workbook|worksheets\/sheet\d+)|content)\.xml$/;
const xmlElements = (document: Document | Element, name: string) => Array.from(document.getElementsByTagNameNS("*", name));
const collectText = (document: Document | Element) => xmlElements(document, "t").map((node) => node.textContent ?? "").join("");

async function readOffice(bytes: Uint8Array) {
  const { unzipSync } = await import("fflate");
  let expanded = 0;
  let selected = 0;
  let limited = false;
  const parts = unzipSync(bytes, {
    filter(part) {
      if (!OFFICE_PART.test(part.name)) return false;
      if (part.originalSize > 2_000_000 || expanded + part.originalSize > 5_000_000 || selected >= 30) {
        limited = true;
        return false;
      }
      selected++;
      expanded += part.originalSize;
      return true;
    },
  });
  const entries = Object.keys(parts).sort((left, right) => left.localeCompare(right, "en", { numeric: true }));
  const sharedStrings = parts["xl/sharedStrings.xml"]
    ? xmlElements(parseXml(parts["xl/sharedStrings.xml"]), "si").map(collectText) : [];
  const book = parts["xl/workbook.xml"] ? xmlElements(parseXml(parts["xl/workbook.xml"]), "sheet") : [];
  const blocks: string[] = [];
  if (book.length) blocks.push("Worksheet names: " + book.map((sheet) => sheet.getAttribute("name")).join(", "));
  for (const name of entries) {
    if (name === "xl/sharedStrings.xml" || name === "xl/workbook.xml") continue;
    const xml = parseXml(parts[name]);
    let text: string;
    if (name.startsWith("xl/")) {
      text = xmlElements(xml, "row").map((row) => xmlElements(row, "c").map((cell) => {
        const value = xmlElements(cell, "v")[0]?.textContent ?? "";
        const type = cell.getAttribute("t");
        const displayed = type === "s" ? sharedStrings[Number(value)] ?? "" : type === "inlineStr" ? collectText(cell) : value;
        return (cell.getAttribute("r") || "?") + "=" + displayed;
      }).join("\t")).join("\n");
    } else {
      text = xmlElements(xml, "p").map((paragraph) => name === "content.xml"
        ? paragraph.textContent || "" : collectText(paragraph)).filter(Boolean).join("\n");
    }
    if (text.trim()) blocks.push(name.replace(/^.*\//, "").replace(/\.xml$/, "") + "\n" + text);
    if (blocks.join("\n").length > MAX_TEXT) { limited = true; break; }
  }
  const body = blocks.join("\n\n");
  return { text: body.slice(0, MAX_TEXT), detail: limited ? "Document excerpt" : "Extracted document text" };
}

export async function prepareAttachment(file: File): Promise<ChatAttachment> {
  if (!file.size) throw new Error("The file is empty.");
  if (file.size > MAX_FILE_BYTES) throw new Error("Each attachment can be up to 20 MB.");
  const extension = file.name.split(".").pop()?.toLowerCase() || "";
  const name = (file.name || "Pasted image").replace(/[\u0000-\u001f\u007f]/g, "").slice(0, 160);
  const base = { id: crypto.randomUUID(), name, size: file.size };
  const signature = new Uint8Array(await file.slice(0, 1024).arrayBuffer());
  const header = new TextDecoder("latin1").decode(signature);
  if (header.includes("%PDF-")) {
    const parsed = await readPdf(new Uint8Array(await file.arrayBuffer()));
    return { ...base, ...parsed, kind: "PDF" };
  }
  if (header.startsWith("PK") && /^(docx|docm|xlsx|xlsm|pptx|pptm|odt|ods|odp)$/.test(extension)) {
    const parsed = await readOffice(new Uint8Array(await file.arrayBuffer()));
    return { ...base, ...parsed, kind: extension.toUpperCase(),
      detail: parsed.text ? parsed.detail : "No text could be extracted; only the file details are available" };
  }
  if (file.type.startsWith("image/") || IMAGE_EXTENSIONS.has(extension)) {
    if (extension === "svg" || file.type === "image/svg+xml") {
      const text = decodeText(new Uint8Array(await file.slice(0, 120_000).arrayBuffer()));
      return { ...base, kind: "SVG", text: text?.slice(0, MAX_TEXT), detail: "Vector source excerpt" };
    }
    try {
      return { ...base, ...(await readImage(file)), kind: "Image" };
    } catch (error) {
      if (error instanceof Error && !(error instanceof DOMException)) throw error;
      return { ...base, kind: "Image", detail: "Image could not be decoded; only the file details are available" };
    }
  }

  const sample = new Uint8Array(await file.slice(0, 120_000).arrayBuffer());
  const text = decodeText(sample, file.size > sample.length);
  if (text !== null) {
    const limited = file.size > sample.length || text.length > MAX_TEXT;
    return { ...base, kind: "Text", text: text.slice(0, MAX_TEXT), detail: limited ? "Text excerpt" : "Full text" };
  }
  const signatureType = header.startsWith("PK") ? "ZIP archive" : header.startsWith("MZ") ? "Windows executable" :
    header.startsWith("ID3") ? "MP3 audio" : header.slice(4, 8) === "ftyp" ? "MP4 container" : "";
  return { ...base, kind: signatureType || (extension ? extension.slice(0, 16).toUpperCase() : "Binary file"),
    detail: "Detected from the file name or signature; only the file details are available" };
}
