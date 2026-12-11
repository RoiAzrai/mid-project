// Browser only: turns the rendered summary page into an A4 PDF file. The libraries load on the first
// download, not with the page. The text is drawn as an image, so the Heebo type and the logo come out as
// they look on screen; the PDF's text cannot be selected or searched.
export const PAGE_MARGIN_TOP_MM = 14;
export const PAGE_MARGIN_BOTTOM_MM = 16;
export const PAGE_MARGIN_SIDE_MM = 15;
const PAGE_WIDTH_MM = 210;
const PAGE_HEIGHT_MM = 297;
const CONTENT_WIDTH_MM = PAGE_WIDTH_MM - 2 * PAGE_MARGIN_SIDE_MM; // 180
const CONTENT_HEIGHT_MM = PAGE_HEIGHT_MM - PAGE_MARGIN_TOP_MM - PAGE_MARGIN_BOTTOM_MM; // 267
// Image pixels per CSS pixel: 2 gives about 190 dpi on the printed page.
const PIXEL_RATIO = 2;

/**
 * The slices of a page that fit: each one ends at a block edge (the top or bottom of a paragraph,
 * list item, heading, list of details or footer), so no line is cut in two. A block taller than a
 * page is cut at the page's end, the only place a cut is forced.
 */
export function pageCuts(edges: number[], height: number, pageHeight: number): [number, number][] {
  if (height <= pageHeight) return [[0, height]];
  const cuts = [...new Set([0, height, ...edges.filter((edge) => edge > 0 && edge < height)])].sort((a, b) => a - b);
  const slices: [number, number][] = [];
  let start = 0;
  while (start < height) {
    if (height - start <= pageHeight) {
      slices.push([start, height]);
      break;
    }
    const limit = start + pageHeight;
    const fits = cuts.filter((cut) => cut > start && cut <= limit);
    const end = fits.length > 0 ? fits[fits.length - 1] : limit; // only a block taller than the page is cut inside
    slices.push([start, end]);
    start = end;
  }
  return slices;
}

function loadImage(source: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("image"));
    image.src = source;
  });
}

/** The summary page, as an A4 PDF. The node is measured as it is laid out. */
export async function renderSummaryPdf(node: HTMLElement): Promise<Blob> {
  const [{ toPng }, { jsPDF }] = await Promise.all([import("html-to-image"), import("jspdf")]);
  await document.fonts.ready; // Heebo must be loaded before the page is drawn
  const box = node.getBoundingClientRect();
  const image = await loadImage(await toPng(node, { pixelRatio: PIXEL_RATIO, backgroundColor: "#ffffff", cacheBust: false }));

  const mmPerCss = CONTENT_WIDTH_MM / box.width; // the page is laid out in CSS pixels
  const pxPerCss = image.naturalWidth / box.width; // the picture is PIXEL_RATIO times larger
  const edges = Array.from(node.querySelectorAll("p, li, h1, h2, dl, footer")).flatMap((element) => {
    const rect = element.getBoundingClientRect();
    return [rect.top - box.top, rect.bottom - box.top];
  });

  const pdf = new jsPDF({ unit: "mm", format: "a4", orientation: "portrait", compress: true });
  pageCuts(edges, box.height, CONTENT_HEIGHT_MM / mmPerCss).forEach(([start, end], at) => {
    if (at > 0) pdf.addPage();
    const canvas = document.createElement("canvas");
    canvas.width = image.naturalWidth;
    canvas.height = Math.round((end - start) * pxPerCss);
    const context = canvas.getContext("2d");
    if (!context) throw new Error("canvas");
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, start * pxPerCss, image.naturalWidth, canvas.height, 0, 0, canvas.width, canvas.height);
    pdf.addImage(canvas.toDataURL("image/jpeg", 0.92), "JPEG", PAGE_MARGIN_SIDE_MM, PAGE_MARGIN_TOP_MM, CONTENT_WIDTH_MM, (end - start) * mmPerCss);
  });
  return pdf.output("blob");
}

/** Saves a file the way the browser downloads it. A blob URL, released at once: the content is never in a URL. */
export function saveBlob(fileName: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.click();
  URL.revokeObjectURL(url);
}
