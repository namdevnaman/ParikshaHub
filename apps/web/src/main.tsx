import React, {
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import { createRoot } from "react-dom/client";
import {
  ShieldCheck,
  ArrowRight,
  FileText,
  CreditCard,
  Ticket,
  ListChecks,
  Bell,
  LayoutDashboard,
  LogOut,
  RefreshCw,
  Menu,
  Users,
  Clock3,
  CheckCircle2,
  Building2,
  ScanLine,
  KeyRound,
  ClipboardCheck,
  Gauge,
  Scale,
  Send,
  X,
  ChevronDown,
  ChevronRight,
} from "lucide-react";
import "./tokens.css";
import "./styles.css";
import { formatTimestamp, recordLink } from "./record-format";

type Data = Record<string, any>;
type User = { name: string; email: string; role: string };
const DEMO_USERS: Array<{ email: string; name: string; role: string }> = [
  {
    email: "candidate@pariksha.local",
    name: "Aarav Sharma",
    role: "Candidate",
  },
  {
    email: "admin@pariksha.local",
    name: "Ananya Verma",
    role: "Examination administrator",
  },
  {
    email: "result@pariksha.local",
    name: "Raghav Menon",
    role: "Result administrator",
  },
  {
    email: "finance@pariksha.local",
    name: "Meera Iyer",
    role: "Finance officer",
  },
  {
    email: "scan@pariksha.local",
    name: "Vikram Das",
    role: "Scanning operator",
  },
  {
    email: "reviewer@pariksha.local",
    name: "Sana Qureshi",
    role: "Answer sheet reviewer",
  },
  {
    email: "expert@pariksha.local",
    name: "Dr. Arjun Rao",
    role: "Subject expert",
  },
  { email: "helpdesk@pariksha.local", name: "Priya Nair", role: "Helpline" },
  {
    email: "dept@pariksha.local",
    name: "Home Department Cell",
    role: "Recruiting department · DEP01",
  },
  {
    email: "dept-finance@pariksha.local",
    name: "Finance Department Cell",
    role: "Recruiting department · DEP02",
  },
];
const initials = (name: string) =>
  name
    .replace(/^Dr\.\s*/, "")
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w[0])
    .join("")
    .toUpperCase();
const roleLabel = (role: string) =>
  role
    .toLowerCase()
    .replaceAll("_", " ")
    .replace(/^./, (c) => c.toUpperCase());
const ACRONYMS: Record<string, string> = {
  id: "ID",
  qr: "QR",
  url: "URL",
  dob: "Date of birth",
  api: "API",
  uuid: "ID",
  sms: "SMS",
  whatsapp: "WhatsApp",
};
const KEEP_UPPER = new Set([
  "SC",
  "ST",
  "EWS",
  "PWD",
  "OBC",
  "UR",
  "PDF",
  "HUB",
  "ID",
  "QR",
  "URL",
  "API",
  "UUID",
]);
const human = (key: string) =>
  key.replaceAll("_", "").toLowerCase() === "photokey"
    ? "Photograph"
    : key
        .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
        .replaceAll("_", " ")
        .split(" ")
        .filter((w) => w.toLowerCase() !== "paise")
        .map(
          (w) =>
            ACRONYMS[w.toLowerCase()] ||
            (KEEP_UPPER.has(w)
              ? w
              : /^[A-Z]{2,}$/.test(w)
                ? w[0] + w.slice(1).toLowerCase()
                : w),
        )
        .join(" ")
        .replace(/^./, (c) => c.toUpperCase());

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const UUID_GLOBAL_RE =
  /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const isInternalIdKey = (key: string) =>
  key === "id" || /(^|[^a-z])id$/i.test(key) || /Id$/.test(key);

function fmtDateOnly(isoDate: string): string {
  const d = new Date(isoDate + "T00:00:00");
  if (Number.isNaN(d.getTime())) return isoDate;
  return d.toLocaleDateString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
}
function fmtValue(raw: string | number, key?: string): ReactNode {
  if (typeof raw === "number") {
    if (key && /paise$/i.test(key))
      return (
        "₹" +
        (raw / 100).toLocaleString("en-IN", {
          minimumFractionDigits: 2,
          maximumFractionDigits: 2,
        })
      );
    return Number.isInteger(raw)
      ? raw.toLocaleString("en-IN")
      : raw.toLocaleString("en-IN", { maximumFractionDigits: 4 });
  }
  const s = raw;
  if (
    key?.replaceAll("_", "").toLowerCase() === "photokey" &&
    s.startsWith("photos/")
  ) {
    return <span title={s}>Uploaded</span>;
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return fmtDateOnly(s);
  const timestamp = formatTimestamp(s);
  if (timestamp !== null) return timestamp;
  if (
    UUID_RE.test(s) ||
    (/^[A-Za-z0-9_-]{24,}$/.test(s) &&
      key &&
      /token|key|hash|checksum/i.test(key))
  )
    return (
      <span className="idval" title={s}>
        {s.length > 18 ? s.slice(0, 8) + "…" + s.slice(-4) : s}
      </span>
    );
  if (/^[A-Z][A-Z_]{2,}$/.test(s)) return human(s);
  const link = recordLink(s);
  if (link) {
    if (link.cardId) return <CardDownloadLink id={link.cardId} title={s} />;
    return (
      <a
        className="urlval"
        href={s}
        target={s.startsWith("http") ? "_blank" : undefined}
        rel="noreferrer"
        title={s}
      >
        {link.label}
      </a>
    );
  }
  // Storage paths and keys often embed UUIDs or content hashes; show a short
  // readable fragment and keep the full value in the tooltip.
  const short = s
    .replace(UUID_GLOBAL_RE, (m) => m.slice(0, 8) + "…")
    .replace(/\b[0-9a-f]{24,}\b/gi, (m) => m.slice(0, 8) + "…");
  if (short !== s) return <span title={s}>{short}</span>;
  return s;
}
async function api(path: string, method = "GET", body?: unknown) {
  if (
    !path.startsWith("/") ||
    new URL(path, location.origin).origin !== location.origin
  )
    throw new Error("Invalid request address.");
  const token = sessionStorage.getItem("ph-token");
  const headers: Record<string, string> = token
    ? { Authorization: "Bearer " + token }
    : {};
  if (body instanceof File) headers["Content-Type"] = body.type;
  else if (body !== undefined) headers["Content-Type"] = "application/json";
  const response = await fetch(path, {
    method,
    headers,
    body:
      body instanceof File
        ? body
        : body === undefined
          ? undefined
          : JSON.stringify(body),
  });
  if (!response.ok) {
    let error;
    try {
      error = await response.json();
    } catch {}
    const details = Array.isArray(error?.details)
      ? error.details
          .filter((issue: Data) => issue.message)
          .map(
            (issue: Data) =>
              `${human(issue.path || "Field")}: ${issue.message}`,
          )
          .join("; ")
      : "";
    throw Object.assign(
      new Error(
        details || error?.message || `Request failed (${response.status})`,
      ),
      { status: response.status },
    );
  }
  return response.json();
}
function useData(path: string, revision = 0) {
  const [data, setData] = useState<Data | null>(null),
    [error, setError] = useState(""),
    [status, setStatus] = useState(0),
    [loading, setLoading] = useState(true);
  const request = useRef(0);
  const previousPath = useRef(path);
  const refresh = async () => {
    const id = ++request.current;
    setLoading(true);
    setError("");
    try {
      const result = await api(path);
      if (id === request.current) {
        setData(result);
        setStatus(0);
      }
    } catch (e) {
      if (id === request.current) {
        setError((e as Error).message);
        setStatus((e as { status?: number }).status || 0);
      }
    } finally {
      if (id === request.current) setLoading(false);
    }
  };
  useEffect(() => {
    if (previousPath.current !== path) {
      previousPath.current = path;
      setData(null);
    }
    void refresh();
    return () => {
      ++request.current;
    };
  }, [path, revision]);
  return { data, error, loading, refresh, status };
}
const positiveStatuses = new Set([
  "READY",
  "VALID",
  "PAID",
  "FINAL",
  "CONFIRMED",
  "COMPLETE",
  "COMPLETED",
  "PUBLISHED",
  "SUCCESS",
  "DELIVERED",
  "ALLOCATED",
  "ACTIVE",
  "PRESENT",
  "WAIVED",
  "REFUNDED",
  "SCORED",
  "APPROVED",
  "UPHELD",
  "PAYMENT_CONFIRMED",
  "NONE",
]);
const negativeStatuses = new Set([
  "FAILED",
  "REVOKED",
  "CANCELLED",
  "CORRUPT",
  "REJECTED",
  "QUARANTINED",
  "ABORTED",
  "ABSENT",
  "UNPAID",
  "INACTIVE",
]);
function Status({ value }: { value: string }) {
  return (
    <span
      className={`status ${positiveStatuses.has(value) ? "positive" : negativeStatuses.has(value) ? "negative" : "neutral"}`}
    >
      {human(value)}
    </span>
  );
}
const PRIMITIVE = new Set(["string", "number", "boolean"]);
const isPrimitive = (v: any) => v == null || PRIMITIVE.has(typeof v);
const OBJECT_SUMMARY_KEYS = [
  "code",
  "name",
  "candidateName",
  "districtName",
  "title",
  "shiftCode",
  "centreCode",
  "applicationNo",
  "rollNumber",
];
function Value({
  value,
  fieldKey,
  compact,
}: {
  value: any;
  fieldKey?: string;
  compact?: boolean;
}): ReactNode {
  if (value == null) return <span className="muted">—</span>;
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (
    typeof value === "string" &&
    /status$/i.test(fieldKey || "") &&
    /^[A-Z_]{3,}$/.test(value)
  )
    return <Status value={value} />;
  if (typeof value === "number") return fmtValue(value, fieldKey);
  if (typeof value === "string") {
    // Internal identifiers are referenced, not read: keep them short, mono
    // and unwrapped so they never break a column into a vertical line.
    if (isInternalIdKey(fieldKey || "") && UUID_RE.test(value))
      return (
        <span className="idval" title={value}>
          {value.slice(0, 8)}…
        </span>
      );
    return fmtValue(value, fieldKey);
  }
  if (typeof value === "object") {
    if (Array.isArray(value) && value.every(isPrimitive)) {
      if (!value.length) return <span className="muted">None</span>;
      const listed = value
        .map((v) =>
          typeof v === "boolean" ? (v ? "Yes" : "No") : String(v ?? "—"),
        )
        .join(", ");
      if (listed.length > 80)
        return (
          <span title={listed.length > 600 ? listed.slice(0, 600) + "…" : listed}>
            {value
              .slice(0, 5)
              .map((v) =>
                typeof v === "boolean" ? (v ? "Yes" : "No") : String(v ?? "—"),
              )
              .join(", ")}{" "}
            … ({value.length.toLocaleString("en-IN")} items)
          </span>
        );
      return listed;
    }
    if (compact) {
      if (Array.isArray(value))
        return (
          <span className="muted">
            {value.length} {value.length === 1 ? "item" : "items"}
          </span>
        );
      const summary = OBJECT_SUMMARY_KEYS.map((k) => value[k]).find(
        (v) => typeof v === "string" || typeof v === "number",
      );
      if (summary != null) return String(summary);
      const count = Object.keys(value).length;
      return (
        <span className="muted">
          {count} {count === 1 ? "field" : "fields"}
        </span>
      );
    }
    const entries = Array.isArray(value)
      ? value.map((v, i) => [String(i), v] as [string, any])
      : Object.entries(value);
    const shown = entries.filter(
      ([k, v]) =>
        !(isInternalIdKey(k) && typeof v === "string" && UUID_RE.test(v)),
    );
    return (
      <details className="objview">
        <summary>
          {Array.isArray(value)
            ? `${value.length} ${value.length === 1 ? "record" : "records"}`
            : "Details"}
        </summary>
        <dl>
          {shown.slice(0, 40).map(([k, v]) => (
            <div key={k}>
              <dt>{human(k)}</dt>
              <dd>
                <Value value={v} fieldKey={k} />
              </dd>
            </div>
          ))}
        </dl>
      </details>
    );
  }
  return String(value);
}
function Fields({ data }: { data: Data | null | undefined }) {
  const entries = Object.entries(data || {}).filter(
    ([k, v]) =>
      v !== undefined &&
      v !== null &&
      !(isInternalIdKey(k) && typeof v === "string" && UUID_RE.test(v)),
  );
  if (!entries.length) return <p className="muted">No details recorded.</p>;
  return (
    <dl className="fields">
      {entries.map(([k, v]) => (
        <div key={k}>
          <dt>{human(k)}</dt>
          <dd>
            <Value value={v} fieldKey={k} />
          </dd>
        </div>
      ))}
    </dl>
  );
}
type RecordDetail = { title: string; data: any; record: Data | null };
type OpenRecord = (title: string, data: any, record?: Data | null) => void;
type RecordActions = (record: Data, done: () => void) => ReactNode;

function recordTitle(record: Data, fallback = true): string {
  if (!record || Array.isArray(record))
    return fallback ? "Record details" : "";
  for (const k of [
    "applicationNo",
    "rollNumber",
    "candidateName",
    "name",
    "code",
    "shiftCode",
    "centreCode",
    "districtName",
    "title",
    "email",
  ]) {
    const v = record[k];
    if (typeof v === "string" && v.trim()) return v;
    if (typeof v === "number") return String(v);
  }
  if (!fallback) return "";
  if (typeof record.id === "string" && record.id)
    return typeof record.status === "string"
      ? `${human(record.status)} · ${record.id.slice(0, 8)}…`
      : `${record.id.slice(0, 8)}…`;
  return "Record details";
}

function previewRows(data: Data, count = 3): [string, any][] {
  return Object.entries(data)
    .filter(([k, v]) =>
      v === null
        ? false
        : ["string", "number", "boolean"].includes(typeof v) &&
          !(isInternalIdKey(k) && typeof v === "string" && UUID_RE.test(v)),
    )
    .slice(0, count);
}

function DetailModal({
  detail,
  onClose,
  onOpen,
  actionsForRecord,
}: {
  detail: RecordDetail;
  onClose: () => void;
  onOpen: OpenRecord;
  actionsForRecord?: RecordActions;
}) {
  const closeRef = useRef<HTMLButtonElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onCloseRef.current();
        return;
      }
      if (e.key !== "Tab" || !cardRef.current) return;
      const focusable = Array.from(
        cardRef.current.querySelectorAll<HTMLElement>(
          'button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), summary, [tabindex]:not([tabindex="-1"])',
        ),
      ).filter((el) => el.offsetParent !== null);
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = prevOverflow;
      previous?.focus?.();
    };
  }, []);
  const record = detail.record;
  const actions =
    record && actionsForRecord ? actionsForRecord(record, onClose) : null;
  const status =
    record && typeof record.status === "string" && /^[A-Z_]{3,}$/.test(record.status)
      ? record.status
      : null;
  return (
    <div
      className="modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={cardRef}
        className="modal-card"
        role="dialog"
        aria-modal="true"
        aria-label={detail.title}
      >
        <div className="modal-head">
          <div className="modal-title">
            <h2>{detail.title}</h2>
            {status && <Status value={status} />}
          </div>
          <button
            ref={closeRef}
            type="button"
            className="icon-btn modal-close"
            aria-label="Close details"
            onClick={onClose}
          >
            <X size={19} />
          </button>
        </div>
        <div className="modal-body">
          <Records
            data={detail.data}
            onOpen={onOpen}
            actionsForRecord={actionsForRecord}
          />
        </div>
        {actions && <div className="modal-actions">{actions}</div>}
      </div>
    </div>
  );
}

function Records({
  data,
  onOpen,
  actionsForRecord,
  columns,
  empty,
}: {
  data: any;
  onOpen?: OpenRecord;
  actionsForRecord?: RecordActions;
  columns?: string[];
  empty?: ReactNode;
}) {
  const [detail, setDetail] = useState<RecordDetail | null>(null);
  const [query, setQuery] = useState("");
  const open: OpenRecord =
    onOpen ??
    ((title, d, record = null) => setDetail({ title, data: d, record }));
  if (data == null) return <p className="muted">No data available.</p>;
  let content: ReactNode;
  if (Array.isArray(data)) {
    if (!data.length)
      return (
        empty ?? (
          <div className="empty">
            <FileText size={24} />
            <strong>No records yet</strong>
            <span>Records will appear here as processing progresses.</span>
          </div>
        )
      );
    if (data[0] == null || typeof data[0] !== "object") {
      content = (
        <ul>
          {data.map((v, i) => (
            <li key={i}>
              <Value value={v} />
            </li>
          ))}
        </ul>
      );
    } else {
      const visibleKeys = Object.keys(data[0]).filter((k) => {
        if (!isInternalIdKey(k)) return true;
        const sample = data.find((r: Data) => r[k] != null)?.[k];
        return !(typeof sample === "string" && UUID_RE.test(sample));
      });
      let keys = visibleKeys.length
        ? visibleKeys
        : Object.keys(data[0]);
      if (columns?.length) {
        const preferred = columns.filter((k) => keys.includes(k));
        if (preferred.length) keys = preferred;
      }
      const q = query.trim().toLowerCase();
      const rows: Data[] = q
        ? data.filter((r: Data) =>
            JSON.stringify(r).toLowerCase().includes(q),
          )
        : data;
      content = (
        <div className="records-table-wrap">
          <label className="record-filter">
            Filter records
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Name, code, status, reference"
            />
          </label>
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>
                    <span className="sr-only">Details</span>
                  </th>
                  {keys.map((k) => (
                    <th key={k}>{human(k)}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const title = recordTitle(r);
                  return (
                    <tr
                      key={r.id || data.indexOf(r)}
                      className="record-row"
                      title={`View ${title}`}
                      onClick={(e) => {
                        if (
                          (e.target as HTMLElement).closest(
                            "a,summary,.urlval",
                          )
                        )
                          return;
                        open(title, r, r);
                      }}
                    >
                      <td className="row-action">
                        <button
                          type="button"
                          className="icon-btn"
                          aria-label={`View details for ${title}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            open(title, r, r);
                          }}
                        >
                          <ChevronRight size={17} />
                        </button>
                      </td>
                      {keys.map((k) => (
                        <td key={k}>
                          <Value value={r[k]} fieldKey={k} compact />
                        </td>
                      ))}
                    </tr>
                  );
                })}
                {!rows.length && (
                  <tr>
                    <td className="muted" colSpan={keys.length + 1}>
                      No records match “{query}”.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      );
    }
  } else {
    // In card view, internal UUID identifiers are noise (names, numbers and
    // codes identify the record); empty fields are skipped as well.
    const entries = Object.entries(data).filter(
      ([key, v]) =>
        v !== null &&
        v !== undefined &&
        v !== "" &&
        !(isInternalIdKey(key) && typeof v === "string" && UUID_RE.test(v)),
    );
    // A paginated list endpoint returns an envelope ({items, total, limit,
    // offset}); render its table directly instead of a summary card.
    const PAGINATION_KEYS = new Set([
      "total",
      "limit",
      "offset",
      "page",
      "pageSize",
      "count",
    ]);
    const arrayEntries = Object.entries(data).filter(([, v]) =>
      Array.isArray(v),
    );
    const isEnvelope =
      arrayEntries.length === 1 &&
      Object.entries(data).every(
        ([k, v]) =>
          Array.isArray(v) ||
          (PAGINATION_KEYS.has(k) &&
            ["number", "string"].includes(typeof v)),
      );
    content = isEnvelope ? (
      <Records
        data={arrayEntries[0][1]}
        onOpen={open}
        actionsForRecord={actionsForRecord}
        columns={columns}
        empty={empty}
      />
    ) : entries.length ? (
      <div className="dash-grid">
        {entries.map(([key, v]) => {
          if (Array.isArray(v) && !v.length)
            return (
              <div className="stat-card" key={key}>
                <span>{human(key)}</span>
                <strong className="stat-text">
                  <span className="muted">None</span>
                </strong>
              </div>
            );
          if (Array.isArray(v)) {
            const peek = v
              .slice(0, 3)
              .map((item) =>
                item && typeof item === "object"
                  ? recordTitle(item, false)
                  : String(item),
              )
              .filter(Boolean)
              .join(" · ");
            return (
              <button
                type="button"
                className="summary-card"
                key={key}
                onClick={() => open(human(key), v, null)}
              >
                <span className="summary-kind">{human(key)}</span>
                <strong className="stat-value">
                  {v.length.toLocaleString("en-IN")}
                </strong>
                <span className="muted">
                  {v.length === 1 ? "record" : "records"}
                </span>
                {peek && (
                  <span className="summary-peek" title={peek}>
                    {peek}
                  </span>
                )}
                <span className="card-cta">
                  View records <ArrowRight size={15} />
                </span>
              </button>
            );
          }
          if (v !== null && typeof v === "object") {
            const preview = previewRows(v as Data);
            const visibleFields = Object.entries(v).filter(
              ([k2, v2]) =>
                !(
                  isInternalIdKey(k2) &&
                  typeof v2 === "string" &&
                  UUID_RE.test(v2)
                ),
            ).length;
            const extra = visibleFields - preview.length;
            return (
              <button
                type="button"
                className="summary-card"
                key={key}
                onClick={() => open(human(key), v, data as Data)}
              >
                <span className="summary-kind">{human(key)}</span>
                {preview.length > 0 && (
                  <span className="summary-preview">
                    {preview.map(([k2, v2]) => (
                      <span className="summary-row" key={k2}>
                        <span>{human(k2)}</span>
                        <strong title={String(v2)}>
                          <Value value={v2} fieldKey={k2} />
                        </strong>
                      </span>
                    ))}
                  </span>
                )}
                {extra > 0 && (
                  <span className="muted summary-extra">
                    +{extra} more {extra === 1 ? "field" : "fields"}
                  </span>
                )}
                <span className="card-cta">
                  View details <ArrowRight size={15} />
                </span>
              </button>
            );
          }
          return (
            <div className="stat-card" key={key}>
              <span>{human(key)}</span>
              <strong
                className={
                  typeof v === "number" ? "stat-value" : "stat-text"
                }
              >
                <Value value={v} fieldKey={key} />
              </strong>
            </div>
          );
        })}
      </div>
    ) : (
      <div className="empty">
        <FileText size={24} />
        <strong>Nothing to show yet</strong>
        <span>Details will appear here once they are recorded.</span>
      </div>
    );
  }
  return (
    <>
      {content}
      {!onOpen && detail && (
        <DetailModal
          detail={detail}
          onClose={() => setDetail(null)}
          onOpen={open}
          actionsForRecord={actionsForRecord}
        />
      )}
    </>
  );
}
function DataPanel({
  path,
  title,
  revision = 0,
  children,
  actionsForRecord,
  columns,
  empty,
}: {
  path: string;
  title: string;
  revision?: number;
  children?: (data: Data, refresh: () => void) => ReactNode;
  actionsForRecord?: RecordActions;
  columns?: string[];
  empty?: ReactNode;
}) {
  const [offset, setOffset] = useState(0);
  const [pageSize, setPageSize] = useState(50);
  const [openPanel, setOpenPanel] = useState(true);
  const bodyId = useId().replaceAll(":", "");
  const pagePath = offset
    ? `${path}${path.includes("?") ? "&" : "?"}offset=${offset}&limit=${pageSize}`
    : path;
  const { data, error, loading, refresh, status } = useData(pagePath, revision);
  const retryable =
    status === 0 || status >= 500 || status === 408 || status === 429;
  const paginated =
    typeof data?.limit === "number" && typeof data?.offset === "number";
  const count = paginated
    ? Object.values(data!).find(Array.isArray)?.length || 0
    : 0;
  const hasNext =
    paginated &&
    (typeof data?.total === "number"
      ? data.offset + count < data.total
      : count === data.limit);
  return (
    <section className="panel">
      <div className="panel-head">
        <h2 className="panel-heading">
          <button
            type="button"
            className="panel-toggle"
            aria-expanded={openPanel}
            aria-controls={bodyId}
            onClick={() => setOpenPanel(!openPanel)}
          >
            <ChevronDown
              size={18}
              className={"panel-chevron" + (openPanel ? "" : " collapsed")}
            />
            <span className="panel-title">{title}</span>
          </button>
        </h2>
        <button
          className="icon-btn"
          title="Refresh"
          aria-label="Refresh"
          onClick={refresh}
          disabled={loading}
          aria-busy={loading}
        >
          <RefreshCw size={17} />
        </button>
      </div>
      {openPanel && (
        <div id={bodyId} className="panel-body">
          {error ? (
            <div className="error" role="alert">
              <span>{error}</span>
              {retryable && (
                <>
                  {" "}
                  <button type="button" onClick={refresh}>
                    Retry
                  </button>
                </>
              )}
            </div>
          ) : loading && !data ? (
            <div className="loading" aria-busy="true" role="status">
              Loading records…
            </div>
          ) : data ? (
        children ? (
          children(data, refresh)
        ) : (
          <Records
            data={data}
            actionsForRecord={actionsForRecord}
            columns={columns}
            empty={empty}
          />
        )
      ) : null}
      {paginated && (count > 0 || Number(data?.total) > 0) && (
        <div className="pagination">
          <button
            disabled={loading || !offset}
            onClick={() => {
              setPageSize(data!.limit);
              setOffset(Math.max(0, offset - data!.limit));
            }}
          >
            Previous
          </button>
          <span>
            {count
              ? `${(data!.offset + 1).toLocaleString("en-IN")}–${(data!.offset + count).toLocaleString("en-IN")}`
              : "0 records"}
            {typeof data?.total === "number"
              ? ` of ${data.total.toLocaleString("en-IN")}`
              : ""}
          </span>
          <button
            disabled={loading || !hasNext}
            onClick={() => {
              setPageSize(data!.limit);
              setOffset(data!.offset + data!.limit);
            }}
          >
            Next
          </button>
        </div>
          )}
        </div>
      )}
    </section>
  );
}
function Action({
  label,
  method = "POST",
  path,
  body = {},
  refresh,
  confirm,
  danger,
  onDone,
}: {
  label: string;
  method?: string;
  path: string;
  body?: unknown;
  refresh?: () => void;
  confirm?: string;
  danger?: boolean;
  onDone?: () => void;
}) {
  const [busy, setBusy] = useState(false),
    [message, setMessage] = useState(""),
    [failed, setFailed] = useState(false),
    [armed, setArmed] = useState(false);
  return (
    <div className="action">
      <button
        className={danger ? "danger-btn" : undefined}
        disabled={busy}
        aria-busy={busy}
        title={armed ? confirm : undefined}
        onClick={async () => {
          if (confirm && !armed) {
            setArmed(true);
            setMessage("");
            return;
          }
          setBusy(true);
          setMessage("");
          try {
            await api(path, method, body);
            setFailed(false);
            setMessage("Request accepted.");
            refresh?.();
            onDone?.();
          } catch (e) {
            setFailed(true);
            setMessage((e as Error).message);
          } finally {
            setBusy(false);
            setArmed(false);
          }
        }}
      >
        {busy ? "Working…" : armed ? `Confirm: ${label}` : label}
      </button>
      {armed && !busy && (
        <span className="confirm-hint" role="status">
          {confirm}
        </span>
      )}
      {message && (
        <span role="status" className={failed ? "error" : "success"}>
          {message}
        </span>
      )}
    </div>
  );
}
function Login({ onLogin }: { onLogin: (u: User) => void }) {
  const [mode, setMode] = useState<"pick" | "password" | "register">("pick");
  const [email, setEmail] = useState(""),
    [pass, setPass] = useState(""),
    [error, setError] = useState(""),
    [busyEmail, setBusyEmail] = useState<string | null>(null),
    [busy, setBusy] = useState(false);
  const register = mode === "register";
  async function enter(resp: Data) {
    sessionStorage.setItem("ph-token", resp.token);
    onLogin(resp.user);
  }
  async function pick(email: string) {
    setBusyEmail(email);
    setError("");
    try {
      await enter(await api("/api/app/auth/demo-login", "POST", { email }));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusyEmail(null);
    }
  }
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setError("");
    const form = new FormData(e.currentTarget);
    try {
      await enter(
        await api(
          "/api/app/auth/" + (register ? "register" : "login"),
          "POST",
          register
            ? {
                email,
                password: pass,
                name: form.get("name"),
                dob: form.get("dob"),
                phone: String(form.get("phone") || "").trim() || undefined,
              }
            : { email, password: pass },
        ),
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="login-shell">
      <aside className="login-aside">
        <Brand inverse />
        <div>
          <h1>Check your application, admit card and result.</h1>
          <p>Sign in to apply, pay the fee and download your admit card.</p>
          <div className="aside-rule" />
          <div className="aside-item">
            <ShieldCheck size={22} /> Check application and fee payment
          </div>
          <div className="aside-item">
            <Clock3 size={22} /> Download admit card and view centre
          </div>
          <div className="aside-item">
            <CheckCircle2 size={22} /> Check result and selection status
          </div>
        </div>
        <span className="aside-label">Saptagiri State Recruitment Board</span>
      </aside>
      <main className="login-main">
        <div className="signin">
          <h2>
            {register
              ? "Create an account"
              : mode === "password"
                ? "Sign in with password"
                : "Select a user"}
          </h2>
          <p className="muted">
            {register
              ? "Register to start your examination application."
              : mode === "password"
                ? "For a registered account."
                : "Select an account to sign in."}
          </p>
          <div className="login-links">
            {mode === "pick" && (
              <>
                <button
                  className="text-btn"
                  onClick={() => {
                    setMode("password");
                    setError("");
                  }}
                >
                  Sign in with email &amp; password
                </button>
                <button
                  className="text-btn"
                  onClick={() => {
                    setMode("register");
                    setError("");
                  }}
                >
                  New candidate? Create an account
                </button>
              </>
            )}
            {mode === "password" && (
              <>
                <button
                  className="text-btn"
                  onClick={() => {
                    setMode("pick");
                    setError("");
                  }}
                >
                  Back to user list
                </button>
                <button
                  className="text-btn"
                  onClick={() => {
                    setMode("register");
                    setError("");
                  }}
                >
                  New candidate? Create an account
                </button>
              </>
            )}
            {register && (
              <button
                className="text-btn"
                onClick={() => {
                  setMode("pick");
                  setError("");
                }}
              >
                Back to sign in
              </button>
            )}
          </div>
          {mode === "pick" ? (
            <>
              {error && (
                <p className="error" role="alert">
                  {error}
                </p>
              )}
              <div className="user-grid">
                {DEMO_USERS.map((u) => (
                  <button
                    key={u.email}
                    className="user-card"
                    disabled={busyEmail !== null}
                    aria-busy={busyEmail === u.email}
                    onClick={() => pick(u.email)}
                  >
                    <span className="avatar" aria-hidden="true">
                      {initials(u.name)}
                    </span>
                    <span className="user-card-text">
                      <strong>{u.name}</strong>
                      <span>{u.role}</span>
                      <span className="mono">
                        {busyEmail === u.email ? "Signing in…" : u.email}
                      </span>
                    </span>
                    <ArrowRight size={16} className="user-card-arrow" />
                  </button>
                ))}
              </div>
            </>
          ) : (
            <form onSubmit={submit}>
              {register && (
                <>
                  <label>
                    Full name
                    <input
                      required
                      name="name"
                      autoComplete="name"
                      minLength={2}
                      maxLength={120}
                    />
                  </label>
                  <label>
                    Date of birth
                    <input
                      required
                      name="dob"
                      type="date"
                      autoComplete="bday"
                      max={new Date().toLocaleDateString("en-CA")}
                    />
                  </label>
                  <label>
                    Mobile number (optional)
                    <input
                      name="phone"
                      type="tel"
                      autoComplete="tel"
                      minLength={8}
                      maxLength={20}
                    />
                  </label>
                </>
              )}
              <label>
                Email address
                <input
                  type="email"
                  autoComplete="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="name@example.com"
                />
              </label>
              <label>
                Password
                <input
                  type="password"
                  required
                  minLength={register ? 8 : undefined}
                  maxLength={register ? 100 : undefined}
                  autoComplete={register ? "new-password" : "current-password"}
                  value={pass}
                  onChange={(e) => setPass(e.target.value)}
                  placeholder="Enter password"
                />
              </label>
              {error && (
                <p className="error" role="alert">
                  {error}
                </p>
              )}
              <button className="primary full" disabled={busy} aria-busy={busy}>
                {busy
                  ? register
                    ? "Creating account…"
                    : "Signing in…"
                  : register
                    ? "Create account"
                    : "Sign in"}
                <ArrowRight size={17} />
              </button>
            </form>
          )}
        </div>
      </main>
    </div>
  );
}
function Brand({ inverse = false }: { inverse?: boolean }) {
  return (
    <div className="brand">
      <img
        className="brand-mark"
        src={
          inverse
            ? "/brand/parikshahub-mark-inverse.svg"
            : "/brand/parikshahub-mark.svg"
        }
        alt=""
        width={42}
        height={42}
      />
      <div>
        <strong>ParikshaHub</strong>
        <span>Recruitment Board</span>
      </div>
    </div>
  );
}
function ApplicationForm({
  data,
  refresh,
}: {
  data: Data;
  refresh: () => void;
}) {
  const app = data.application;
  const [message, setMessage] = useState(""),
    [busy, setBusy] = useState(false),
    [failed, setFailed] = useState(false);
  const {
    data: setup,
    error: setupError,
    refresh: refreshSetup,
  } = useData("/api/exam/public/setup");
  if (!app)
    return (
      <div className="empty">
        No application yet.{" "}
        <Action
          label="Start application"
          path="/api/app/applications"
          refresh={refresh}
        />
      </div>
    );
  if (app.status === "DRAFT" && !setup)
    return setupError ? (
      <div className="error" role="alert">
        <span>{setupError}</span>{" "}
        <button type="button" onClick={refreshSetup}>
          Retry
        </button>
      </div>
    ) : (
      <div className="loading" aria-busy="true" role="status">
        Loading district preferences…
      </div>
    );
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const submitApplication =
      (e.nativeEvent as SubmitEvent).submitter?.getAttribute("value") ===
      "submit";
    setBusy(true);
    setMessage("");
    setFailed(false);
    try {
      const photo = f.get("photo");
      if (
        photo instanceof File &&
        photo.size &&
        (photo.size > 5 * 1024 * 1024 ||
          !["image/png", "image/jpeg"].includes(photo.type))
      )
        throw new Error("Choose a PNG or JPEG photograph up to 5 MB.");
      if (app.status === "DRAFT") {
        const ids = [1, 2, 3].map((i) => String(f.get("district" + i) || ""));
        if (ids.some((id) => !id) || new Set(ids).size !== 3)
          throw new Error("Choose three different districts.");
        if (
          submitApplication &&
          (!String(f.get("education")).trim() ||
            !String(f.get("address")).trim())
        )
          throw new Error(
            "Add your educational qualification and correspondence address.",
          );
        if (
          submitApplication &&
          !app.photoKey &&
          !(photo instanceof File && photo.size)
        )
          throw new Error("Upload a photograph before submitting.");
        await api("/api/app/applications/" + app.id, "PATCH", {
          personal: {
            fatherName: f.get("fatherName"),
            gender: f.get("gender"),
            category: f.get("category"),
            education: f.get("education"),
            address: f.get("address"),
          },
          accessibility: !!f.get("accessibility"),
          needsScribe: !!f.get("needsScribe"),
          waiverRequested: !!f.get("waiverRequested"),
          waiverCategory: f.get("waiverRequested")
            ? f.get("waiverCategory") || null
            : null,
        });
        await api("/api/app/applications/" + app.id + "/preferences", "PUT", {
          preferences: ids.map((id) => ({
            districtId: id,
            districtName: setup?.districts.find((d: Data) => d.id === id)?.name,
          })),
        });
      }
      if (photo instanceof File && photo.size)
        await api("/api/app/applications/" + app.id + "/photo", "PUT", photo);
      if (submitApplication)
        await api(`/api/app/applications/${app.id}/submit`, "POST", {});
      setMessage(
        submitApplication
          ? "Application submitted. Check Payments for your fee status."
          : "Application saved.",
      );
      refresh();
    } catch (e) {
      setFailed(true);
      setMessage((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <div className="application-banner">
        <div>
          <span className="muted">Application reference</span>
          <h3>
            {app.applicationNo || (
              <span className="idval" title={app.id}>
                {String(app.id).slice(0, 8)}…
              </span>
            )}
          </h3>
        </div>
        <Status value={app.status} />
      </div>
      {app.status !== "DRAFT" && (
        <section className="application-summary">
          <h3>Personal details</h3>
          <Fields data={app.personal} />
          <h3>District preferences</h3>
          {data.preferences?.length ? (
            <ol className="pref-list">
              {data.preferences.map((p: Data, i: number) => (
                <li key={p.districtId || i}>
                  {p.districtName || p.districtId}
                </li>
              ))}
            </ol>
          ) : (
            <p className="muted">No preferences recorded.</p>
          )}
          <h3>Accessibility and fee waiver</h3>
          <Fields
            data={{
              accessibility: app.accessibility,
              needsScribe: app.needsScribe,
              waiverStatus: app.waiverStatus,
            }}
          />
        </section>
      )}
      <form onSubmit={save}>
        <div className="form-grid">
          {app.status === "DRAFT" && (
            <>
              {["fatherName", "gender", "category", "education", "address"].map(
                (key) => (
                  <label key={key}>
                    {human(key)}
                    <input
                      name={key}
                      maxLength={
                        (
                          {
                            fatherName: 120,
                            gender: 30,
                            category: 30,
                            education: 200,
                            address: 500,
                          } as Data
                        )[key]
                      }
                      defaultValue={app.personal?.[key] || ""}
                    />
                  </label>
                ),
              )}
              {[1, 2, 3].map((i) => (
                <label key={i}>
                  District preference {i}
                  <select
                    required
                    name={"district" + i}
                    defaultValue={data.preferences?.[i - 1]?.districtId || ""}
                  >
                    <option value="">Select a district</option>
                    {setup?.districts?.map((d: Data) => (
                      <option key={d.id} value={d.id}>
                        {d.name}
                      </option>
                    ))}
                  </select>
                </label>
              ))}
              {["accessibility", "needsScribe", "waiverRequested"].map((k) => (
                <label className="check" key={k}>
                  <input type="checkbox" name={k} defaultChecked={app[k]} />
                  {human(k)}
                </label>
              ))}
              <label>
                Fee waiver category
                <select
                  name="waiverCategory"
                  defaultValue={app.waiverCategory || ""}
                >
                  <option value="">None</option>
                  {["SC", "ST", "EWS", "PWD", "EX_SERVICEMAN"].map((k) => (
                    <option key={k}>{k}</option>
                  ))}
                </select>
              </label>
            </>
          )}
          <label>
            Photograph{" "}
            {app.photoKey ? "(uploaded)" : "(required before submission)"}
            <input name="photo" type="file" accept="image/png,image/jpeg" />
          </label>
        </div>
        <div className="form-actions">
          <button
            className="primary"
            disabled={busy}
            aria-busy={busy}
            value="save"
          >
            {busy
              ? "Saving…"
              : app.status === "DRAFT"
                ? "Save application"
                : "Update photograph"}
          </button>
          {app.status === "DRAFT" && (
            <button disabled={busy} value="submit">
              Save and submit application
            </button>
          )}
        </div>
        {message && (
          <p
            role={failed ? "alert" : "status"}
            className={failed ? "error" : "success"}
          >
            {message}
          </p>
        )}
      </form>
      <h3>Application history</h3>
      <Records data={data.history || []} />
    </>
  );
}
async function download(id: string) {
  const r = await fetch("/api/exam/cards/" + id + "/download", {
    headers: { Authorization: "Bearer " + sessionStorage.getItem("ph-token") },
  });
  if (!r.ok) {
    const body = await r.json().catch(() => null);
    throw new Error(body?.message || "Card download unavailable");
  }
  const url = URL.createObjectURL(await r.blob());
  const a = document.createElement("a");
  a.href = url;
  a.download = "admit-card.pdf";
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function CardDownloadLink({
  id,
  title,
  primary,
}: {
  id: string;
  title: string;
  primary?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  return (
    <span className="download-link">
      <button
        type="button"
        className={primary ? "primary" : "urlval"}
        title={title}
        disabled={busy}
        aria-busy={busy}
        onClick={async () => {
          setBusy(true);
          setError("");
          try {
            await download(id);
          } catch (error) {
            setError((error as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        {busy ? "Downloading…" : "Download PDF"}
      </button>
      {error && (
        <span className="download-error" role="alert">
          {error}
        </span>
      )}
    </span>
  );
}
function ObjectionForm({
  keyVersion,
  refresh,
}: {
  keyVersion: Data;
  refresh: () => void;
}) {
  const [error, setError] = useState(""),
    [message, setMessage] = useState(""),
    [busy, setBusy] = useState(false);
  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError("");
        setMessage("");
        const form = new FormData(e.currentTarget);
        try {
          await api("/api/assess/objections", "POST", {
            keyId: keyVersion.id,
            questionNo: Number(form.get("question")),
            reason: form.get("reason"),
          });
          setMessage("Objection submitted. Open Payments to pay the ₹100 fee.");
          refresh();
        } catch (e) {
          setError((e as Error).message);
        } finally {
          setBusy(false);
        }
      }}
    >
      <h3>Submit an objection</h3>
      <label>
        Question number
        <select name="question">
          {keyVersion.questions.map((q: Data) => (
            <option key={q.questionNo} value={q.questionNo}>
              Question {q.questionNo}
            </option>
          ))}
        </select>
      </label>
      <label>
        Reason
        <textarea
          required
          minLength={10}
          maxLength={2000}
          name="reason"
          placeholder="Explain the correction you are requesting."
        />
      </label>
      <button className="primary" disabled={busy}>
        {busy ? "Submitting…" : "File objection (₹100 fee)"}
      </button>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {message && (
        <p className="success" role="status">
          {message}
        </p>
      )}
    </form>
  );
}
function Candidate({ page }: { page: string }) {
  const [objectionRevision, setObjectionRevision] = useState(0);
  const payTimers = useRef<number[]>([]);
  useEffect(() => {
    const timers = payTimers;
    return () => {
      timers.current.forEach(clearTimeout);
      timers.current = [];
    };
  }, [page]);
  if (page === "Application")
    return (
      <DataPanel path="/api/app/applications/me" title="Application details">
        {(data, refresh) => <ApplicationForm data={data} refresh={refresh} />}
      </DataPanel>
    );
  if (page === "Payments")
    return (
      <DataPanel path="/api/pay/obligations/mine" title="Fee obligations">
        {(data, refresh) =>
          data.obligations?.length ? (
            Array.from(
              new Map<string, Data>(
                data.obligations.map(({ obligation }: Data) => [
                  obligation.id,
                  obligation,
                ]),
              ).values(),
            ).map((o) => (
              <div className="payment-row" key={o.id}>
                <div>
                  <strong>{human(o.purpose)}</strong>
                  <span className="muted">
                    {fmtValue(Number(o.amountPaise || 0), "amountPaise")}
                  </span>
                </div>
                <Status value={o.status} />
                {o.status === "PENDING" && (
                  <Action
                    label="Pay fee"
                    path={"/api/pay/obligations/" + o.id + "/pay"}
                    refresh={refresh}
                    onDone={() => {
                      // The gateway confirms asynchronously; re-check after
                      // its callback has been applied.
                      payTimers.current.forEach(clearTimeout);
                      payTimers.current = [700, 2200].map((ms) =>
                        window.setTimeout(refresh, ms),
                      );
                    }}
                  />
                )}
              </div>
            ))
          ) : (
            <div className="empty">
              Submit an application to receive a fee obligation.
            </div>
          )
        }
      </DataPanel>
    );
  if (page === "Admit card")
    return (
      <DataPanel path="/api/exam/cards/me" title="Your admit card">
        {(data) => (
          <>
            {data.active ? (
              <>
                {data.active.status === "READY" && (
                  <CardDownloadLink
                    id={data.active.id}
                    title="Admit card"
                    primary
                  />
                )}
                <Records
                  data={Object.fromEntries(
                    Object.entries(data.active).filter(
                      ([key]) => key !== "downloadUrl",
                    ),
                  )}
                />
              </>
            ) : (
              <div className="empty">
                <Ticket size={28} />
                Your admit card will appear after seat allocation.
              </div>
            )}
            <h3>Card history</h3>
            <Records data={data.cards} />
          </>
        )}
      </DataPanel>
    );
  if (page === "Objections")
    return (
      <>
        <DataPanel
          key={objectionRevision}
          path="/api/assess/objections/me"
          title="Your objections"
        />
        <DataPanel path="/api/assess/keys/me" title="Published answer keys">
          {(data, refresh) =>
            data.keys?.length ? (
              data.keys.map((keyVersion: Data) => (
                <section key={keyVersion.id} className="record-wide">
                  <h3>
                    Version {keyVersion.version}{" "}
                    <Status value={keyVersion.status} />
                  </h3>
                  <Records data={keyVersion.questions} />
                  {keyVersion.status === "PROVISIONAL" && (
                    <ObjectionForm
                      keyVersion={keyVersion}
                      refresh={() => {
                        refresh();
                        setObjectionRevision((n) => n + 1);
                      }}
                    />
                  )}
                </section>
              ))
            ) : (
              <div className="empty">
                {data.message ||
                  "No key has been published for your shift yet."}
              </div>
            )
          }
        </DataPanel>
      </>
    );
  if (page === "Results")
    return (
      <>
        <DataPanel path="/api/result/me" title="Current result" />
        <DataPanel path="/api/result/me/history" title="Revision history" />
      </>
    );
  if (page === "Notifications")
    return <DataPanel path="/api/notify/me" title="Notifications" />;
  return (
    <>
      <DataPanel path="/api/app/applications/me" title="Application status">
        {(data) => (
          <Records
            data={{ application: data.application, payment: data.payment }}
          />
        )}
      </DataPanel>
      <DataPanel path="/api/exam/cards/me" title="Admit card status">
        {(data) =>
          data.active ? (
            <Records
              data={Object.fromEntries(
                Object.entries(data.active).filter(
                  ([key]) => key !== "downloadUrl",
                ),
              )}
            />
          ) : (
            <div className="empty">Awaiting seat allocation.</div>
          )
        }
      </DataPanel>
    </>
  );
}
type RecordSource = {
  path: string;
  collection: string;
  label: string;
  describe: (record: Data) => string;
  filter?: (record: Data) => boolean;
  searchable?: boolean;
};
function RecordSelect({
  source,
  value,
  onChange,
  revision,
}: {
  source: RecordSource;
  value: Data | null;
  onChange: (record: Data | null) => void;
  revision: number;
}) {
  const [query, setQuery] = useState(""),
    [offset, setOffset] = useState(0);
  const separator = source.path.includes("?") ? "&" : "?";
  const path = `${source.path}${separator}offset=${offset}${source.searchable && query ? `&q=${encodeURIComponent(query)}` : ""}`;
  const { data, error, loading, refresh } = useData(path, revision);
  const rows: Data[] = (data?.[source.collection] || []).filter(
    source.filter || (() => true),
  );
  return (
    <>
      {source.searchable && (
        <label>
          Search {source.label.toLowerCase()}
          <input
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setOffset(0);
              onChange(null);
            }}
            placeholder="Name, reference or code"
          />
        </label>
      )}
      <label>
        {source.label}
        <select
          required
          value={value?.id || ""}
          disabled={loading}
          onChange={(e) =>
            onChange(rows.find((row) => row.id === e.target.value) || null)
          }
        >
          <option value="">
            {loading
              ? "Loading…"
              : rows.length
                ? `Select ${source.label.toLowerCase()}`
                : "No eligible records on this page"}
          </option>
          {rows.map((row) => (
            <option key={row.id} value={row.id}>
              {source.describe(row)}
            </option>
          ))}
        </select>
      </label>
      {error && (
        <p className="error" role="alert">
          {error}{" "}
          <button type="button" onClick={refresh}>
            Retry
          </button>
        </p>
      )}
      {typeof data?.total === "number" && data.total > data.limit && (
        <div className="pagination">
          <button
            type="button"
            disabled={loading || !offset}
            onClick={() => {
              setOffset(Math.max(0, offset - data.limit));
              onChange(null);
            }}
          >
            Previous records
          </button>
          <span>
            {data.offset + 1}–{Math.min(data.offset + data.limit, data.total)}{" "}
            of {data.total}
          </span>
          <button
            type="button"
            disabled={loading || data.offset + data.limit >= data.total}
            onClick={() => {
              setOffset(data.offset + data.limit);
              onChange(null);
            }}
          >
            Next records
          </button>
        </div>
      )}
    </>
  );
}
function Operation({
  title,
  source,
  fields,
  execute,
  refresh,
  revision,
  confirm,
}: {
  title: string;
  source?: RecordSource;
  fields?: (selected: Data | null) => ReactNode;
  execute: (form: FormData, selected: Data | null) => Promise<Data>;
  refresh: () => void;
  revision: number;
  confirm?: string;
}) {
  const [selected, setSelected] = useState<Data | null>(null),
    [busy, setBusy] = useState(false),
    [result, setResult] = useState<Data | null>(null),
    [error, setError] = useState(""),
    [openPanel, setOpenPanel] = useState(true);
  const bodyId = useId().replaceAll(":", "");
  useEffect(() => {
    setSelected(null);
  }, [revision]);
  return (
    <section className="panel">
      <div className="panel-head">
        <h2 className="panel-heading">
          <button
            type="button"
            className="panel-toggle"
            aria-expanded={openPanel}
            aria-controls={bodyId}
            onClick={() => setOpenPanel(!openPanel)}
          >
            <ChevronDown
              size={18}
              className={"panel-chevron" + (openPanel ? "" : " collapsed")}
            />
            <span className="panel-title">{title}</span>
          </button>
        </h2>
      </div>
      {openPanel && (
        <div id={bodyId} className="panel-body">
          <form
        onSubmit={async (event) => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          setBusy(true);
          setError("");
          setResult(null);
          try {
            if (source && !selected) throw new Error("Select a record first.");
            setResult(await execute(form, selected));
            setSelected(null);
            refresh();
          } catch (error) {
            setError((error as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        <fieldset disabled={busy} className="operation-fields">
          {source && (
            <RecordSelect
              source={source}
              value={selected}
              onChange={setSelected}
              revision={revision}
            />
          )}
          {fields?.(selected)}
          {confirm && (
            <label className="check">
              <input
                type="checkbox"
                required
                name="confirm"
                key={selected?.id || revision}
              />
              {confirm}
            </label>
          )}
          <button
            disabled={busy || (!!source && !selected)}
            aria-busy={busy}
            className="primary"
          >
            {busy ? "Submitting…" : title}
          </button>
        </fieldset>
      </form>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
          {result && (
            <>
              <p className="success" role="status">
                Request accepted.
              </p>
              <Records data={result} />
            </>
          )}
        </div>
      )}
    </section>
  );
}
const centresSource: RecordSource = {
  path: "/api/exam/admin/centres?status=ACTIVE",
  collection: "centres",
  label: "Centre",
  searchable: true,
  describe: (r) => `${r.code} · ${r.name} (${r.districtName})`,
};
const cardsSource: RecordSource = {
  path: "/api/exam/admin/cards?status=READY",
  collection: "cards",
  label: "Candidate admit card",
  searchable: true,
  filter: (r) => !!r.centre && !!r.shift,
  describe: (r) =>
    `${r.rollNumber} · ${r.candidateName} · ${r.centre.code} / ${r.shift.code}`,
};
const keysSource: RecordSource = {
  path: "/api/assess/admin/keys",
  collection: "keys",
  label: "Answer key",
  describe: (r) => `${r.shiftCode} · Version ${r.version} · ${human(r.status)}`,
};
const shiftsSource: RecordSource = {
  path: "/api/exam/public/setup",
  collection: "shifts",
  label: "Shift",
  describe: (r) =>
    `${r.code} · ${fmtDateOnly(String(r.exam_date || ""))} · ${String(r.start_time || "").slice(0, 5)}`,
};
const sheetsSource: RecordSource = {
  path: "/api/assess/admin/sheets?status=MANUAL_REVIEW,QUARANTINED",
  collection: "sheets",
  label: "Answer sheet",
  searchable: true,
  describe: (r) =>
    `${r.applicationNo || r.id.slice(0, 8)} · ${r.candidateName || "Unidentified"} · ${human(r.status)}`,
};
const objectionsSource: RecordSource = {
  path: "/api/assess/admin/objections",
  collection: "objections",
  label: "Paid objection",
  filter: (r) => ["PAYMENT_CONFIRMED", "UNDER_REVIEW"].includes(r.status),
  describe: (r) =>
    `${r.applicationNo} · ${r.candidateName} · Question ${r.questionNo} · ${r.shiftCode}`,
};
const normalsSource: RecordSource = {
  path: "/api/result/admin/normalisations",
  collection: "normalisations",
  label: "Normalisation",
  describe: (r) =>
    `Version ${r.version} · ${human(r.status)} · ${Number(r.candidateCount || 0).toLocaleString("en-IN")} candidates`,
};
const revisionsSource: RecordSource = {
  path: "/api/result/admin/revisions",
  collection: "revisions",
  label: "Revision",
  filter: (r) => ["DRAFT", "SCHEDULED"].includes(r.status),
  describe: (r) =>
    `Revision ${r.revisionNo} · ${human(r.status)} · ${r.reason}`,
};
function AnswerResponses({
  name = "responses",
  initial = "",
}: {
  name?: string;
  initial?: string;
}) {
  const [value, setValue] = useState(initial);
  const cleaned = value.replace(/\s/g, "").toUpperCase();
  const charsValid = /^[A-D-]*$/.test(cleaned);
  const complete = charsValid && cleaned.length === 150;
  return (
    <label>
      Responses (150 characters, A–D or - for blank)
      <textarea
        name={name}
        required
        value={value}
        onChange={(e) => setValue(e.target.value)}
        rows={4}
        placeholder="ABCD-…"
        aria-invalid={charsValid ? undefined : true}
      />
      <span className={complete ? "field-note ok" : "field-note"}>
        {cleaned.length}/150 characters
        {charsValid
          ? complete
            ? " · ready"
            : ""
          : " · use only A–D or -"}
      </span>
    </label>
  );
}
function responses(form: FormData) {
  const value = String(form.get("responses") || "")
    .replace(/\s/g, "")
    .toUpperCase();
  if (!/^[A-D-]{150}$/.test(value))
    throw new Error("Enter exactly 150 responses using A–D or - for blank.");
  return value;
}
function answerQuestions(form: FormData) {
  const parts = String(form.get("answers") || "")
    .trim()
    .toUpperCase()
    .split(/[\s,]+/);
  if (
    parts.length !== 150 ||
    parts.some((part) => !/^(?:[A-D]{1,4}|-)$/.test(part))
  )
    throw new Error(
      "Enter exactly 150 answers separated by commas or spaces. Use - for a dropped question.",
    );
  return parts.map((part, i) => ({
    questionNo: i + 1,
    acceptedAnswers: part === "-" ? [] : [...new Set(part)],
    dropped: part === "-",
  }));
}
function NormalisationFields() {
  const { data, error, loading, refresh } = useData("/api/exam/public/setup");
  return (
    <>
      <label>
        Reason
        <input
          name="reason"
          required
          maxLength={500}
          defaultValue="Final key"
        />
      </label>
      <label className="check">
        <input type="checkbox" name="activate" defaultChecked />
        Activate when all keys are final
      </label>
      <details className="objview">
        <summary>Optional shift corrections</summary>
        {loading && <p className="muted">Loading shifts…</p>}
        {error && (
          <p className="error" role="alert">
            {error}{" "}
            <button type="button" onClick={refresh}>
              Retry
            </button>
          </p>
        )}
        {data?.shifts?.map((shift: Data) => (
          <div key={shift.id} className="form-grid">
            <label>
              {shift.code} mean
              <input
                type="number"
                step="any"
                name={`mean-${shift.id}`}
                placeholder="Computed automatically"
              />
            </label>
            <label>
              {shift.code} standard deviation
              <input
                type="number"
                step="any"
                min="0"
                name={`stddev-${shift.id}`}
                placeholder="Computed automatically"
              />
            </label>
          </div>
        ))}
      </details>
    </>
  );
}
function normalisationOverrides(form: FormData) {
  const overrides = new Map<string, Data>();
  for (const [name, value] of form) {
    const match = /^(mean|stddev)-(.+)$/.exec(name);
    if (!match || !String(value).trim()) continue;
    const [, field, shiftId] = match;
    overrides.set(shiftId, {
      ...overrides.get(shiftId),
      shiftId,
      [field]: Number(value),
    });
  }
  return [...overrides.values()];
}
function PublicationFields() {
  const [mode, setMode] = useState("draft");
  return (
    <>
      <label>
        Reason
        <input
          name="reason"
          required
          minLength={3}
          maxLength={1000}
          defaultValue="Final result"
        />
      </label>
      <label>
        Publication mode
        <select
          name="mode"
          value={mode}
          onChange={(event) => setMode(event.target.value)}
        >
          <option value="draft">Save as draft</option>
          <option value="schedule">Schedule publication</option>
          <option value="now">Publish immediately</option>
        </select>
      </label>
      {mode === "schedule" && (
        <label>
          Publication date and time (local time)
          <input type="datetime-local" name="publishAt" required />
        </label>
      )}
    </>
  );
}
const adminPages: Record<string, string[]> = {
  EXAM_ADMIN: [
    "Overview",
    "Applications",
    "Centres",
    "Allocation",
    "Admit cards",
    "Attendance",
    "Scanning",
    "Answer keys",
    "Results",
    "Notifications",
  ],
  FINANCE: ["Overview", "Payments", "Reconciliation"],
  SCANNING_OPERATOR: ["Scanning", "Attendance"],
  REVIEWER: ["Review queue"],
  SUBJECT_EXPERT: ["Answer keys", "Review objections", "Scoring"],
  RESULT_ADMIN: ["Results", "Normalisation", "Publication"],
  HELPDESK: ["Applications", "Attendance"],
  DEPARTMENT: ["Selections"],
};
const panels: Record<string, [string, string][]> = {
  Overview: [["/api/system/status", "Service health"]],
  Applications: [
    ["/api/app/admin/stats", "Application statistics"],
    ["/api/app/admin/applications", "Applications"],
  ],
  Centres: [["/api/exam/admin/centres", "Exam centres"]],
  Allocation: [
    ["/api/exam/admin/overview", "Allocation overview"],
    ["/api/exam/admin/runs", "Allocation runs"],
  ],
  "Admit cards": [["/api/exam/admin/cards", "Admit card queue"]],
  Attendance: [["/api/exam/admin/attendance", "Attendance records"]],
  Scanning: [
    ["/api/assess/admin/overview", "Scanning overview"],
    ["/api/assess/admin/uploads", "Upload batches"],
  ],
  "Review queue": [
    [
      "/api/assess/admin/sheets?status=MANUAL_REVIEW,QUARANTINED",
      "Sheets awaiting review",
    ],
  ],
  "Answer keys": [
    ["/api/assess/admin/keys", "Answer key versions"],
    ["/api/exam/public/setup", "Examination shifts"],
  ],
  "Review objections": [["/api/assess/admin/objections", "Objections"]],
  Scoring: [["/api/assess/admin/overview", "Scoring progress"]],
  Results: [
    ["/api/result/admin/overview", "Result overview"],
    ["/api/result/admin/revisions", "Result revisions"],
  ],
  Normalisation: [
    ["/api/result/admin/normalisations", "Normalisation versions"],
  ],
  Publication: [["/api/result/admin/revisions", "Publication revisions"]],
  Payments: [
    ["/api/pay/admin/overview", "Payment overview"],
    ["/api/pay/admin/obligations", "Fee obligations"],
  ],
  Reconciliation: [
    ["/api/pay/admin/reconciliation-runs", "Reconciliation runs"],
  ],
  Notifications: [
    ["/api/notify/admin/overview", "Delivery overview"],
    ["/api/notify/admin/deliveries", "Webhook deliveries"],
  ],
  Selections: [["/api/result/departments/me", "Selected candidates"]],
};
function Admin({ page, role }: { page: string; role: string }) {
  const [revision, setRevision] = useState(0);
  const refresh = () => setRevision((n) => n + 1);
  const operation = { refresh, revision };
  return (
    <>
      {page === "Allocation" && (
        <section className="panel">
          <h2>Run seat allocation</h2>
          <p className="muted">
            Allocate confirmed candidates and enqueue admit cards according to
            district preference and accessibility requirements.
          </p>
          <Action
            label="Start allocation"
            path="/api/exam/admin/allocations/run"
            body={{ issueCards: true }}
            refresh={refresh}
          />
        </section>
      )}
      {page === "Admit cards" && (
        <section className="panel">
          <h2>Issue admit cards</h2>
          <p className="muted">
            Issue cards for allocated candidates and retry any that failed.
          </p>
          <Action
            label="Issue cards"
            path="/api/exam/admin/cards/issue"
            refresh={refresh}
          />
          <Action
            label="Retry failed cards"
            path="/api/exam/admin/cards/retry-failed"
            refresh={refresh}
          />
        </section>
      )}
      {page === "Reconciliation" && (
        <section className="panel">
          <h2>Payment reconciliation</h2>
          <p className="muted">
            Match gateway payments against candidate fee obligations.
          </p>
          <Action
            label="Reconcile payments"
            path="/api/pay/reconcile"
            refresh={refresh}
          />
        </section>
      )}
      {(panels[page] || []).map(([path, title]) => (
        <DataPanel
          key={`${page}:${path}`}
          path={path}
          title={title}
          revision={revision}
          columns={
            path.includes("/assess/admin/sheets")
              ? [
                  "applicationNo",
                  "candidateName",
                  "status",
                  "confidence",
                  "reviewReason",
                  "updatedAt",
                ]
              : undefined
          }
          empty={
            path.includes("/assess/admin/sheets") ? (
              <div className="empty">
                <CheckCircle2 size={24} />
                <strong>No sheets are awaiting review</strong>
                <span>
                  Flagged or quarantined answer sheets will appear here.
                </span>
              </div>
            ) : undefined
          }
          actionsForRecord={(record, done) => {
            if (path.includes("/exam/admin/centres") && record.id) {
              if (record.status !== "ACTIVE")
                return (
                  <span className="muted">
                    This centre can no longer be cancelled.
                  </span>
                );
              return (
                <Action
                  label="Cancel centre"
                  danger
                  confirm="Cancel this centre and initiate reallocation."
                  path={`/api/exam/admin/centres/${record.id}/cancel`}
                  refresh={refresh}
                  onDone={done}
                />
              );
            }
            if (path.includes("/result/admin/revisions") && record.id) {
              if (!["DRAFT", "SCHEDULED"].includes(record.status))
                return null;
              return (
                <>
                  <Action
                    label="Publish revision"
                    confirm="Publish this result revision to candidates and departments."
                    path={`/api/result/admin/revisions/${record.id}/publish`}
                    refresh={refresh}
                    onDone={done}
                  />
                  <Action
                    label="Cancel revision"
                    danger
                    confirm="Cancel this unpublished revision."
                    path={`/api/result/admin/revisions/${record.id}/cancel`}
                    refresh={refresh}
                    onDone={done}
                  />
                </>
              );
            }
            if (
              path.includes("/exam/admin/cards") &&
              record.candidateId &&
              record.centre?.id &&
              record.shift?.id
            ) {
              const attendance = (status: string) => ({
                centreId: record.centre.id,
                shiftId: record.shift.id,
                candidateId: record.candidateId,
                status,
              });
              return (
                <>
                  <Action
                    label="Mark present"
                    path="/api/exam/admin/attendance"
                    body={attendance("PRESENT")}
                    refresh={refresh}
                    onDone={done}
                  />
                  <Action
                    label="Mark absent"
                    path="/api/exam/admin/attendance"
                    body={attendance("ABSENT")}
                    refresh={refresh}
                    onDone={done}
                  />
                </>
              );
            }
            return null;
          }}
        />
      ))}
      {page === "Centres" && (
        <Operation
          {...operation}
          title="Cancel centre"
          source={centresSource}
          confirm="Cancel this centre and initiate reallocation."
          execute={(_, record) =>
            api(`/api/exam/admin/centres/${record!.id}/cancel`, "POST", {})
          }
        />
      )}
      {page === "Attendance" &&
        (role === "SCANNING_OPERATOR" ? (
          <p className="muted">
            Attendance is recorded by the examination administrator or helpline.
          </p>
        ) : (
          <Operation
            {...operation}
            title="Record attendance"
            source={cardsSource}
            fields={() => (
              <label>
                Attendance status
                <select name="status">
                  <option value="PRESENT">Present</option>
                  <option value="ABSENT">Absent</option>
                </select>
              </label>
            )}
            execute={(form, record) =>
              api("/api/exam/admin/attendance", "POST", {
                centreId: record!.centre.id,
                shiftId: record!.shift.id,
                candidateId: record!.candidateId,
                status: form.get("status"),
              })
            }
          />
        ))}
      {page === "Scanning" && (
        <>
          <Operation
            {...operation}
            title="Upload scanning batch"
            source={cardsSource}
            fields={() => (
              <>
                <label>
                  Hub ID
                  <input
                    name="hubId"
                    required
                    maxLength={64}
                    defaultValue="HUB01"
                  />
                </label>
                <label>
                  Batch reference (leave blank to generate)
                  <input name="batchKey" maxLength={160} />
                </label>
                <label>
                  Sheet type
                  <select name="kind">
                    <option value="valid">Valid</option>
                    <option value="unreadable">Unreadable</option>
                    <option value="corrupt">Corrupt</option>
                    <option value="mismatch">Mismatched identity</option>
                  </select>
                </label>
                <AnswerResponses initial={"A".repeat(150)} />
                <label>
                  Interrupt upload after parts (optional)
                  <input
                    type="number"
                    min="0"
                    max="100000"
                    name="failAfterParts"
                    placeholder="Leave blank to complete upload"
                  />
                </label>
              </>
            )}
            execute={async (form, record) => {
              const hubId = form.get("hubId");
              const batchKey =
                form.get("batchKey") ||
                `web-${Date.now()}-${crypto.randomUUID()}`;
              const result = await api("/sim/hub/upload", "POST", {
                hubId,
                batchKey,
                centreId: record!.centre.id,
                shiftId: record!.shift.id,
                sheets: [
                  {
                    candidateId: record!.candidateId,
                    applicationId: record!.applicationId,
                    responses: responses(form),
                    kind: form.get("kind"),
                  },
                ],
                failAfterParts: String(form.get("failAfterParts") || "").trim()
                  ? Number(form.get("failAfterParts"))
                  : undefined,
                token: sessionStorage.getItem("ph-token"),
              });
              return { hubId, batchKey, ...result };
            }}
          />
          <Operation
            {...operation}
            title="Resume interrupted upload"
            fields={() => (
              <>
                <label>
                  Hub ID
                  <input name="hubId" defaultValue="HUB01" required />
                </label>
                <label>
                  Batch reference
                  <input name="batchKey" required />
                </label>
              </>
            )}
            execute={(form) =>
              api("/sim/hub/resume", "POST", {
                hubId: form.get("hubId"),
                batchKey: form.get("batchKey"),
                token: sessionStorage.getItem("ph-token"),
              })
            }
          />
        </>
      )}
      {page === "Review queue" && (
        <Operation
          {...operation}
          title="Resolve sheet"
          source={sheetsSource}
          fields={(record) => (
            <>
              <p className="muted">{record?.reviewReason}</p>
              <AnswerResponses
                key={record?.id}
                initial={record?.responseString || ""}
              />
              <label>
                Review note
                <textarea name="note" maxLength={500} />
              </label>
            </>
          )}
          execute={(form, record) =>
            api(`/api/assess/admin/sheets/${record!.id}/resolve`, "POST", {
              responses: responses(form),
              note: form.get("note"),
            })
          }
        />
      )}
      {page === "Answer keys" && (
        <>
          <Operation
            {...operation}
            title="Create answer key"
            source={shiftsSource}
            fields={() => (
              <>
                <label>
                  Answers (150, separated by spaces or commas; AC accepts
                  either; - drops a question)
                  <textarea
                    name="answers"
                    required
                    rows={6}
                    defaultValue={Array(150).fill("A").join(" ")}
                  />
                </label>
                <label>
                  Notes
                  <textarea name="notes" maxLength={1000} />
                </label>
              </>
            )}
            execute={(form, record) =>
              api("/api/assess/admin/keys", "POST", {
                shiftId: record!.id,
                notes: form.get("notes"),
                questions: answerQuestions(form),
              })
            }
          />
          <Operation
            {...operation}
            title="Publish answer key"
            source={{ ...keysSource, filter: (r) => r.status === "DRAFT" }}
            fields={() => (
              <label>
                Publication status
                <select name="status">
                  <option value="PROVISIONAL">Provisional</option>
                  <option value="FINAL">Final</option>
                </select>
              </label>
            )}
            confirm="Publish this key and enqueue scoring."
            execute={(form, record) =>
              api(`/api/assess/admin/keys/${record!.id}/publish`, "POST", {
                status: form.get("status"),
              })
            }
          />
        </>
      )}
      {page === "Scoring" && (
        <>
          <section className="panel">
            <h2>Score answer sheets</h2>
            <p className="muted">
              Run scoring for every active answer key, or score one key below.
            </p>
            <Action
              label="Score all active keys"
              path="/api/assess/admin/scoring/run"
              refresh={refresh}
            />
          </section>
          <Operation
            {...operation}
            title="Score selected key"
            source={{
              ...keysSource,
              filter: (r) => ["PROVISIONAL", "FINAL"].includes(r.status),
            }}
            execute={(_, record) =>
              api("/api/assess/admin/scoring/run", "POST", {
                keyId: record!.id,
              })
            }
          />
        </>
      )}
      {page === "Review objections" && (
        <Operation
          {...operation}
          title="Review objection"
          source={objectionsSource}
          fields={(record) => (
            <>
              {record && (
                <div className="review-summary">
                  <p>{record.reason}</p>
                  <dl>
                    <div>
                      <dt>Question</dt>
                      <dd>{record.questionNo}</dd>
                    </div>
                    <div>
                      <dt>Original answers</dt>
                      <dd>
                        <Value
                          value={record.originalAnswers}
                          fieldKey="originalAnswers"
                        />
                      </dd>
                    </div>
                    <div>
                      <dt>Dropped</dt>
                      <dd>{record.originalDropped ? "Yes" : "No"}</dd>
                    </div>
                  </dl>
                </div>
              )}
              <label>
                Decision
                <select name="decision" required defaultValue="">
                  <option value="" disabled>
                    Select a decision
                  </option>
                  <option value="REJECTED">Reject</option>
                  <option value="UPHELD">Uphold</option>
                </select>
              </label>
              <label>
                Resolution
                <textarea
                  required
                  name="resolution"
                  minLength={3}
                  maxLength={2000}
                />
              </label>
              <label>
                Corrected accepted answers (optional, e.g. AC or - to drop)
                <input name="correction" pattern="[A-Da-d]{1,4}|-" />
              </label>
            </>
          )}
          execute={(form, record) => {
            const correction = String(
              form.get("correction") || "",
            ).toUpperCase();
            return api(
              `/api/assess/admin/objections/${record!.id}/review`,
              "POST",
              {
                decision: form.get("decision"),
                resolution: form.get("resolution"),
                correction:
                  form.get("decision") === "UPHELD" && correction
                    ? {
                        dropped: correction === "-",
                        acceptedAnswers:
                          correction === "-" ? [] : [...new Set(correction)],
                      }
                    : undefined,
              },
            );
          }}
        />
      )}
      {page === "Normalisation" && (
        <Operation
          {...operation}
          title="Recompute normalisation"
          fields={() => <NormalisationFields />}
          execute={(form) =>
            api("/api/result/admin/normalisations/recompute", "POST", {
              reason: form.get("reason"),
              activate: !!form.get("activate"),
              overrides: normalisationOverrides(form),
            })
          }
        />
      )}
      {page === "Publication" && (
        <>
          <Operation
            {...operation}
            title="Prepare result revision"
            source={{
              ...normalsSource,
              filter: (r) => r.status !== "SUPERSEDED",
            }}
            fields={() => <PublicationFields />}
            confirm="Apply the selected publication mode."
            execute={(form, record) =>
              api("/api/result/admin/revisions", "POST", {
                normalisationId: record!.id,
                reason: form.get("reason"),
                publishNow: form.get("mode") === "now",
                draft: form.get("mode") === "draft",
                publishAt:
                  form.get("mode") === "schedule"
                    ? new Date(String(form.get("publishAt"))).toISOString()
                    : undefined,
              })
            }
          />
          <Operation
            {...operation}
            title="Schedule result revision"
            source={revisionsSource}
            fields={() => (
              <label>
                Publication date and time (local time)
                <input name="publishAt" type="datetime-local" required />
              </label>
            )}
            execute={(form, record) =>
              api(
                `/api/result/admin/revisions/${record!.id}/schedule`,
                "POST",
                {
                  publishAt: new Date(
                    String(form.get("publishAt")),
                  ).toISOString(),
                },
              )
            }
          />
          <Operation
            {...operation}
            title="Publish result revision"
            source={revisionsSource}
            confirm="Publish this result revision to candidates and departments."
            execute={(_, record) =>
              api(
                `/api/result/admin/revisions/${record!.id}/publish`,
                "POST",
                {},
              )
            }
          />
          <Operation
            {...operation}
            title="Cancel result revision"
            source={revisionsSource}
            confirm="Cancel this unpublished revision."
            execute={(_, record) =>
              api(
                `/api/result/admin/revisions/${record!.id}/cancel`,
                "POST",
                {},
              )
            }
          />
        </>
      )}
    </>
  );
}
const candidatePages = [
  "Overview",
  "Application",
  "Payments",
  "Admit card",
  "Objections",
  "Results",
  "Notifications",
];
const pageIcons: Record<string, typeof LayoutDashboard> = {
  Overview: LayoutDashboard,
  Application: FileText,
  Applications: FileText,
  Payments: CreditCard,
  "Admit card": Ticket,
  "Admit cards": Ticket,
  Objections: ListChecks,
  "Review objections": ListChecks,
  Results: ClipboardCheck,
  Notifications: Bell,
  Centres: Building2,
  Allocation: Users,
  Attendance: ClipboardCheck,
  Scanning: ScanLine,
  "Answer keys": KeyRound,
  Scoring: Gauge,
  Normalisation: Scale,
  Publication: Send,
  Reconciliation: CreditCard,
  "Review queue": ListChecks,
  Selections: CheckCircle2,
};
const pageByPath: Record<string, string> = {
  "/results": "Results",
  "/admit-card": "Admit card",
  "/application": "Application",
  "/payments": "Payments",
  "/objections": "Objections",
  "/notifications": "Notifications",
};
function App() {
  const requestedPage = pageByPath[location.pathname] || "Overview";
  const [user, setUser] = useState<User | null>(null),
    [initial, setInitial] = useState(true),
    [page, setPage] = useState(requestedPage),
    [menu, setMenu] = useState(false);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const sidebarRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (sessionStorage.getItem("ph-token"))
      api("/api/app/auth/me")
        .then((d) => setUser(d.user))
        .catch(() => sessionStorage.removeItem("ph-token"))
        .finally(() => setInitial(false));
    else setInitial(false);
  }, []);
  useEffect(() => {
    const query = window.matchMedia("(max-width: 900px)");
    const onChange = () => {
      if (!query.matches) setMenu(false);
    };
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, []);
  useEffect(() => {
    if (!menu) return;
    sidebarRef.current
      ?.querySelector<HTMLButtonElement>("nav button")
      ?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenu(false);
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      menuButtonRef.current?.focus();
    };
  }, [menu]);
  const login = (u: User) => {
    setUser(u);
    setPage(
      u.role === "CANDIDATE"
        ? requestedPage
        : adminPages[u.role]?.[0] || "Overview",
    );
  };
  if (initial)
    return (
      <main className="splash" role="status" aria-busy="true">
        <h1 className="sr-only">ParikshaHub</h1>
        <Brand />
        Loading…
      </main>
    );
  if (location.pathname.startsWith("/verify/"))
    return (
      <main className="verify">
        <h1 className="sr-only">Admit card verification</h1>
        <Brand />
        <DataPanel
          path={"/api/exam/verify/" + location.pathname.split("/").pop()}
          title="Admit card verification"
        />
      </main>
    );
  if (!user) return <Login onLogin={login} />;
  const pages =
    user.role === "CANDIDATE"
      ? candidatePages
      : adminPages[user.role] || ["Overview"];
  const active = pages.includes(page) ? page : pages[0];
  return (
    <div className="shell">
      {menu && (
        <button
          type="button"
          className="scrim"
          aria-label="Close menu"
          onClick={() => setMenu(false)}
        />
      )}
      <aside
        id="app-sidebar"
        ref={sidebarRef}
        className={"sidebar " + (menu ? "open" : "")}
      >
        <Brand />
        <div className="nav-label">
          {user.role === "CANDIDATE" ? "Candidate" : roleLabel(user.role)}
        </div>
        <nav>
          {pages.map((p) => {
            const Icon = pageIcons[p] || LayoutDashboard;
            return (
              <button
                key={p}
                className={active === p ? "active" : ""}
                aria-current={active === p ? "page" : undefined}
                onClick={() => {
                  setPage(p);
                  setMenu(false);
                }}
              >
                <Icon size={19} />
                {p}
              </button>
            );
          })}
        </nav>
        <div className="sidebar-bottom">
          <span className="avatar" aria-hidden="true">
            {initials(user.name || "ParikshaHub")}
          </span>
          <div title={user.email}>
            <strong>{user.name}</strong>
            <small>{user.email}</small>
          </div>
          <button
            className="icon-btn"
            aria-label="Sign out"
            title="Sign out"
            onClick={async () => {
              await api("/api/app/auth/logout", "POST").catch(() => {});
              sessionStorage.removeItem("ph-token");
              setUser(null);
            }}
          >
            <LogOut size={18} />
          </button>
        </div>
      </aside>
      <main className="main" inert={menu}>
        <header className="topbar">
          <button
            ref={menuButtonRef}
            className="menu-button icon-btn"
            aria-label="Toggle menu"
            aria-expanded={menu}
            aria-controls="app-sidebar"
            onClick={() => setMenu(!menu)}
          >
            <Menu />
          </button>
          <span className="crumb">
            <span className="crumb-root">
              Recruitment examination <span className="muted">/</span>{" "}
            </span>
            {active}
          </span>
          <span className="portal-tag">{roleLabel(user.role)}</span>
        </header>
        <div className="content">
          <div className="page-title">
            <div>
              <h1>{active}</h1>
              <p>
                {user.role === "CANDIDATE"
                  ? "Saptagiri State Recruitment Board"
                  : "Examination operations"}
              </p>
            </div>
          </div>
          {user.role === "CANDIDATE" ? (
            <Candidate key={active} page={active} />
          ) : (
            <Admin key={active} page={active} role={user.role} />
          )}
        </div>
      </main>
    </div>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
