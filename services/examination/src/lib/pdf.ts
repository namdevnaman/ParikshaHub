import PDFDocument from "pdfkit";
import QRCode from "qrcode";

export interface AdmitCardPdfInput {
  boardName: string;
  examName: string;
  cardId: string;
  version: number;
  rollNumber: string;
  candidateName: string;
  dob: string;
  photo: Buffer | null;
  photoIsJpeg?: boolean;
  centreName: string;
  centreCode: string;
  centreAddress: string;
  districtName: string;
  shiftCode: string;
  examDate: string;
  reportingTime: string;
  startTime: string;
  endTime: string;
  seatNo: number;
  verifyUrl: string;
}

const INK = "#171614";
const MUTED = "#6B655C";
const HAIRLINE = "#D9D2C5";
const ACCENT = "#B23A2A";

export async function buildAdmitCardPdf(input: AdmitCardPdfInput): Promise<Buffer> {
  const qrBuffer = await QRCode.toBuffer(input.verifyUrl, {
    errorCorrectionLevel: "M",
    margin: 1,
    width: 260,
    color: { dark: INK, light: "#FFFFFF" },
  });

  const doc = new PDFDocument({ size: "A4", margin: 0, info: { Title: `Admit Card ${input.rollNumber}`, Author: input.boardName } });
  const chunks: Buffer[] = [];
  doc.on("data", (chunk: Buffer) => chunks.push(chunk));
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });

  const W = 595.28;
  const H = 841.89;
  const M = 44;

  // Header band
  doc.rect(0, 0, W, 118).fill(INK);
  doc.fillColor("#F7F4EE").font("Helvetica-Bold").fontSize(11).text("SAPTAGIRI STATE RECRUITMENT BOARD", M, 34, { characterSpacing: 1.6 });
  doc.font("Helvetica").fontSize(9).fillColor("#C9C2B6").text(input.examName, M, 54);
  doc.font("Helvetica-Bold").fontSize(24).fillColor("#FFFFFF").text("ADMIT CARD", M, 72);
  doc.font("Helvetica").fontSize(8).fillColor("#C9C2B6").text(`CARD ${input.cardId.slice(0, 8).toUpperCase()}  ·  VERSION ${input.version}`, W - M - 190, 80, { width: 190, align: "right" });

  // Photo frame
  const photoX = W - M - 96;
  const photoY = 138;
  doc.roundedRect(photoX, photoY, 96, 118, 4).fill("#EFEAE0");
  if (input.photo) {
    try {
      doc.save();
      doc.roundedRect(photoX, photoY, 96, 118, 4).clip();
      doc.image(input.photo, photoX, photoY, { fit: [96, 118], align: "center", valign: "center" });
      doc.restore();
    } catch {
      drawInitials(doc, input.candidateName, photoX, photoY, 96, 118);
    }
  } else {
    drawInitials(doc, input.candidateName, photoX, photoY, 96, 118);
  }
  doc.rect(photoX, photoY, 96, 118).lineWidth(0.7).stroke(HAIRLINE);

  // Candidate block
  let y = 142;
  doc.fillColor(MUTED).font("Helvetica").fontSize(8).text("CANDIDATE", M, y, { characterSpacing: 1.2 });
  y += 14;
  doc.fillColor(INK).font("Helvetica-Bold").fontSize(19).text(input.candidateName, M, y, { width: W - M * 2 - 112 });
  y += 27;
  doc.font("Helvetica").fontSize(9).fillColor(MUTED).text("ROLL NUMBER", M, y, { characterSpacing: 1 });
  y += 13;
  doc.font("Courier-Bold").fontSize(14).fillColor(INK).text(input.rollNumber, M, y);
  y += 22;
  doc.font("Helvetica").fontSize(9).fillColor(MUTED).text(`Date of birth  ${formatDate(input.dob)}`, M, y);
  y += 20;

  // Details strip
  doc.moveTo(M, y).lineTo(W - M, y).lineWidth(0.7).stroke(HAIRLINE);
  y += 16;

  const colW = (W - M * 2) / 3;
  drawField(doc, M, y, "SHIFT", input.shiftCode);
  drawField(doc, M + colW, y, "EXAM DATE", formatDate(input.examDate));
  drawField(doc, M + colW * 2, y, "REPORTING TIME", input.reportingTime);
  y += 48;
  drawField(doc, M, y, "PAPER TIMING", `${input.startTime} – ${input.endTime}`);
  drawField(doc, M + colW, y, "SEAT NUMBER", String(input.seatNo));
  drawField(doc, M + colW * 2, y, "CENTRE CODE", input.centreCode);
  y += 58;

  // Centre block
  doc.roundedRect(M, y, W - M * 2, 104, 6).fill("#F4F0E7");
  doc.fillColor(MUTED).font("Helvetica").fontSize(8).text("EXAMINATION CENTRE", M + 18, y + 16, { characterSpacing: 1.2 });
  doc.fillColor(INK).font("Helvetica-Bold").fontSize(13).text(input.centreName, M + 18, y + 31, { width: W - M * 2 - 36 });
  doc.font("Helvetica").fontSize(9.5).fillColor("#3F3A33").text(input.centreAddress, M + 18, y + 51, { width: W - M * 2 - 36 });
  doc.font("Helvetica").fontSize(9).fillColor(MUTED).text(`${input.districtName} district`, M + 18, y + 84);
  y += 126;

  // Instructions + QR
  const colLeft = W - M * 2 - 154;
  doc.fillColor(INK).font("Helvetica-Bold").fontSize(10).text("Instructions to the candidate", M, y);
  doc.font("Helvetica").fontSize(8.6).fillColor("#3F3A33");
  const instructions = [
    "Carry this admit card and one original photo identity document to the centre.",
    "Report at the reporting time above. Entry closes 30 minutes before the paper starts.",
    "Electronic devices, calculators, notes and smart watches are not permitted.",
    "Use only a blue or black ballpoint pen on the answer sheet. Do not write on the barcode.",
    "This card is valid only while the QR code below verifies as VALID.",
  ];
  instructions.forEach((line, i) => {
    doc.text(`${i + 1}.`, M, y + 18 + i * 16);
    doc.text(line, M + 14, y + 18 + i * 16, { width: colLeft - 14 });
  });

  const qrX = W - M - 128;
  doc.image(qrBuffer, qrX, y - 6, { width: 128 });
  doc.font("Helvetica").fontSize(7.5).fillColor(MUTED).text("Scan to verify this card", qrX, y + 124, { width: 128, align: "center" });

  // Footer
  const footY = H - 54;
  doc.moveTo(M, footY - 14).lineTo(W - M, footY - 14).lineWidth(0.7).stroke(HAIRLINE);
  doc.fillColor(MUTED).font("Helvetica").fontSize(7.5).text(
    "This is a computer-generated document. Verify at " + input.verifyUrl.replace(/^https?:\/\//, "").split("/").slice(0, 2).join("/") + "/verify",
    M,
    footY,
    { width: W - M * 2 - 100 },
  );
  doc.fillColor(ACCENT).font("Helvetica-Bold").fontSize(7.5).text(input.boardName, W - M - 160, footY, { width: 160, align: "right" });

  doc.end();
  return done;
}

function drawField(doc: PDFKit.PDFDocument, x: number, y: number, label: string, value: string) {
  doc.fillColor(MUTED).font("Helvetica").fontSize(7.5).text(label, x, y, { characterSpacing: 1 });
  doc.fillColor(INK).font("Helvetica-Bold").fontSize(12).text(value, x, y + 12, { width: 160 });
}

function drawInitials(doc: PDFKit.PDFDocument, name: string, x: number, y: number, w: number, h: number) {
  const initials = name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() || "")
    .join("");
  doc.fillColor("#8A8173").font("Helvetica-Bold").fontSize(30).text(initials, x, y + h / 2 - 18, { width: w, align: "center" });
}

function formatDate(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" }).format(d);
}
