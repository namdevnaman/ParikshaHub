import React, {
  useEffect,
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
  Trophy,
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
} from "lucide-react";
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
};
const human = (key: string) =>
  key.replaceAll("_", "").toLowerCase() === "photokey"
    ? "Photograph"
    : key
        .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
        .replaceAll("_", " ")
        .split(" ")
        .map((w) => ACRONYMS[w.toLowerCase()] || w)
        .join(" ")
        .replace(/^./, (c) => c.toUpperCase());

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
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
    throw new Error(
      details || error?.message || `Request failed (${response.status})`,
    );
  }
  return response.json();
}
function useData(path: string, revision = 0) {
  const [data, setData] = useState<Data | null>(null),
    [error, setError] = useState(""),
    [loading, setLoading] = useState(true);
  const request = useRef(0);
  const refresh = async () => {
    const id = ++request.current;
    setLoading(true);
    setError("");
    try {
      const result = await api(path);
      if (id === request.current) setData(result);
    } catch (e) {
      if (id === request.current) setError((e as Error).message);
    } finally {
      if (id === request.current) setLoading(false);
    }
  };
  useEffect(() => {
    setData(null);
    void refresh();
    return () => {
      ++request.current;
    };
  }, [path, revision]);
  return { data, error, loading, refresh };
}
const positiveStatuses = new Set([
  "READY",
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
function Value({
  value,
  fieldKey,
}: {
  value: any;
  fieldKey?: string;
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
function Records({ data }: { data: any }) {
  if (data == null) return <p className="muted">No data available.</p>;
  if (Array.isArray(data)) {
    if (!data.length)
      return (
        <div className="empty">
          <FileText size={24} />
          <strong>No records yet</strong>
          <span>Records will appear here as processing progresses.</span>
        </div>
      );
    if (typeof data[0] !== "object")
      return (
        <ul>
          {data.map((v, i) => (
            <li key={i}>{String(v)}</li>
          ))}
        </ul>
      );
    const keys = Object.keys(data[0]);
    return (
      <div className="table-scroll">
        <table>
          <thead>
            <tr>
              {keys.map((k) => (
                <th key={k}>{human(k)}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {data.map((r, i) => (
              <tr key={r.id || i}>
                {keys.map((k) => (
                  <td key={k}>
                    <Value value={r[k]} fieldKey={k} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }
  // In card view, internal UUID identifiers are noise (names, numbers and
  // codes identify the record); tables keep them in short form instead.
  const entries = Object.entries(data).filter(
    ([key, v]) =>
      !(isInternalIdKey(key) && typeof v === "string" && UUID_RE.test(v)),
  );
  return (
    <div className="record-grid">
      {entries.map(([key, v]) =>
        Array.isArray(v) ? (
          <section className="record-wide" key={key}>
            <h3>{human(key)}</h3>
            <Records data={v} />
          </section>
        ) : v !== null && typeof v === "object" ? (
          <section className="record-wide" key={key}>
            <h3>{human(key)}</h3>
            <Records data={v} />
          </section>
        ) : (
          <div className="field" key={key}>
            <span>{human(key)}</span>
            <strong>
              <Value value={v} fieldKey={key} />
            </strong>
          </div>
        ),
      )}
    </div>
  );
}
function DataPanel({
  path,
  title,
  children,
}: {
  path: string;
  title: string;
  children?: (data: Data, refresh: () => void) => ReactNode;
}) {
  const [offset, setOffset] = useState(0);
  const [pageSize, setPageSize] = useState(50);
  const pagePath = offset
    ? `${path}${path.includes("?") ? "&" : "?"}offset=${offset}&limit=${pageSize}`
    : path;
  const { data, error, loading, refresh } = useData(pagePath);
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
        <h2>{title}</h2>
        <button
          className="icon-btn"
          title="Refresh"
          aria-label="Refresh"
          onClick={refresh}
          disabled={loading}
        >
          <RefreshCw size={17} />
        </button>
      </div>
      {error ? (
        <div className="error" role="alert">
          {error} <button onClick={refresh}>Retry</button>
        </div>
      ) : loading && !data ? (
        <div className="loading" aria-busy="true">
          Loading records…
        </div>
      ) : data ? (
        children ? (
          children(data, refresh)
        ) : (
          <Records data={data} />
        )
      ) : null}
      {paginated && (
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
              ? `${data!.offset + 1}–${data!.offset + count}`
              : "0 records"}
            {typeof data?.total === "number" ? ` of ${data.total}` : ""}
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
    </section>
  );
}
function Action({
  label,
  method = "POST",
  path,
  body = {},
  refresh,
}: {
  label: string;
  method?: string;
  path: string;
  body?: unknown;
  refresh?: () => void;
}) {
  const [busy, setBusy] = useState(false),
    [message, setMessage] = useState(""),
    [failed, setFailed] = useState(false);
  return (
    <div className="action">
      <button
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setMessage("");
          try {
            await api(path, method, body);
            setFailed(false);
            setMessage("Request accepted.");
            refresh?.();
          } catch (e) {
            setFailed(true);
            setMessage((e as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        {busy ? "Working…" : label}
      </button>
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
        <Brand />
        <div>
          <h1>Applications, examinations and results.</h1>
          <p>
            Candidate portal and examination operations for the current
            recruitment cycle.
          </p>
          <div className="aside-rule" />
          <div className="aside-item">
            <ShieldCheck size={22} /> Application and fee status
          </div>
          <div className="aside-item">
            <Clock3 size={22} /> Admit card and centre details
          </div>
          <div className="aside-item">
            <CheckCircle2 size={22} /> Result and selection status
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
                : "Opens that user's workspace directly."}
          </p>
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
                    onClick={() => pick(u.email)}
                  >
                    <span className="avatar" aria-hidden="true">
                      {initials(u.name)}
                    </span>
                    <span className="user-card-text">
                      <strong>{u.name}</strong>
                      <span>{u.role}</span>
                      <span className="mono">{u.email}</span>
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
                      max={new Date().toLocaleDateString("en-CA")}
                    />
                  </label>
                  <label>
                    Mobile number (optional)
                    <input
                      name="phone"
                      type="tel"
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
              <button className="primary full" disabled={busy}>
                {busy ? "Signing in…" : register ? "Create account" : "Sign in"}
                <ArrowRight size={17} />
              </button>
            </form>
          )}
          <div className="login-links">
            {mode !== "pick" && (
              <button
                className="text-btn"
                onClick={() => {
                  setMode("pick");
                  setError("");
                }}
              >
                Back to user list
              </button>
            )}
            {mode === "pick" && (
              <button className="text-btn" onClick={() => setMode("password")}>
                Sign in with email &amp; password instead
              </button>
            )}
            <button
              className="text-btn"
              onClick={() => {
                setMode(register ? "pick" : "register");
                setError("");
              }}
            >
              {register
                ? "Back to sign in"
                : "New candidate? Create an account"}
            </button>
          </div>
        </div>
      </main>
    </div>
  );
}
function Brand() {
  return (
    <div className="brand">
      <div className="brand-mark">
        <ShieldCheck size={26} />
      </div>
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
        {setupError} <button onClick={refreshSetup}>Retry</button>
      </div>
    ) : (
      <div className="loading">Loading district preferences…</div>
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
          <h3>{app.applicationNo || app.id}</h3>
        </div>
        <Status value={app.status} />
      </div>
      {app.status !== "DRAFT" && (
        <Records
          data={{
            personal: app.personal,
            preferences: data.preferences,
            accessibility: app.accessibility,
            needsScribe: app.needsScribe,
            waiverStatus: app.waiverStatus,
          }}
        />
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
          <button className="primary" disabled={busy} value="save">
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
function CardDownloadLink({ id, title }: { id: string; title: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  return (
    <span className="download-link">
      <button
        type="button"
        className="urlval"
        title={title}
        disabled={busy}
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
                  <span>₹{Number(o.amountPaise || 0) / 100}</span>
                </div>
                <Status value={o.status} />
                {o.status === "PENDING" && (
                  <Action
                    label="Pay fee"
                    path={"/api/pay/obligations/" + o.id + "/pay"}
                    refresh={refresh}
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
                <Records
                  data={Object.fromEntries(
                    Object.entries(data.active).filter(
                      ([key]) => key !== "downloadUrl",
                    ),
                  )}
                />
                {data.active.status === "READY" && (
                  <button
                    className="primary"
                    onClick={() =>
                      download(data.active.id).catch((e) => alert(e.message))
                    }
                  >
                    Download PDF
                  </button>
                )}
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
      <div className="welcome">
        <h2>Your application</h2>
        <p>
          Application status, fee payment and admit card details for the current
          recruitment cycle.
        </p>
      </div>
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
            <Records data={data.active} />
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
    [error, setError] = useState("");
  useEffect(() => {
    setSelected(null);
  }, [revision]);
  return (
    <section className="panel">
      <h2>{title}</h2>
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
  describe: (r) => `${r.code} · ${r.exam_date} · ${r.start_time}`,
};
const sheetsSource: RecordSource = {
  path: "/api/assess/admin/sheets",
  collection: "sheets",
  label: "Answer sheet",
  searchable: true,
  filter: (r) => ["MANUAL_REVIEW", "QUARANTINED"].includes(r.status),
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
    `Version ${r.version} · ${human(r.status)} · ${r.candidateCount} candidates`,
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
  return (
    <label>
      Responses (150 characters, A–D or - for blank)
      <textarea
        name={name}
        required
        defaultValue={initial}
        rows={4}
        placeholder="ABCD-…"
      />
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
  "Review queue": [["/api/assess/admin/sheets", "Answer sheets"]],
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
          <Action
            label="Reconcile payments"
            path="/api/pay/reconcile"
            refresh={refresh}
          />
        </section>
      )}
      {(panels[page] || []).map(([path, title]) => (
        <DataPanel key={`${path}:${revision}`} path={path} title={title} />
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
            title="Simulate scanning hub upload"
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
                  Interrupt after parts (optional failure simulation)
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
                <Records
                  data={{
                    reason: record.reason,
                    originalAnswers: record.originalAnswers,
                    originalDropped: record.originalDropped,
                  }}
                />
              )}
              <label>
                Decision
                <select name="decision">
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
  Results: Trophy,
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
  useEffect(() => {
    if (sessionStorage.getItem("ph-token"))
      api("/api/app/auth/me")
        .then((d) => setUser(d.user))
        .catch(() => sessionStorage.removeItem("ph-token"))
        .finally(() => setInitial(false));
    else setInitial(false);
  }, []);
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
      <div className="splash">
        <Brand />
        Loading portal…
      </div>
    );
  if (location.pathname.startsWith("/verify/"))
    return (
      <div className="verify">
        <Brand />
        <DataPanel
          path={"/api/exam/verify/" + location.pathname.split("/").pop()}
          title="Admit card verification"
        />
      </div>
    );
  if (!user) return <Login onLogin={login} />;
  const pages =
    user.role === "CANDIDATE"
      ? candidatePages
      : adminPages[user.role] || ["Overview"];
  const active = pages.includes(page) ? page : pages[0];
  return (
    <div className="shell">
      <aside className={"sidebar " + (menu ? "open" : "")}>
        <Brand />
        <div className="nav-label">
          {user.role === "CANDIDATE"
            ? "Candidate portal"
            : roleLabel(user.role)}
        </div>
        <nav>
          {pages.map((p) => {
            const Icon = pageIcons[p] || LayoutDashboard;
            return (
              <button
                key={p}
                className={active === p ? "active" : ""}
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
          <span className="avatar">{user.name?.slice(0, 1) || "P"}</span>
          <div>
            <strong>{user.name}</strong>
            <small>{user.email}</small>
          </div>
          <button
            className="icon-btn"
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
      <main className="main">
        <header className="topbar">
          <button
            className="menu-button icon-btn"
            aria-label="Toggle menu"
            onClick={() => setMenu(!menu)}
          >
            <Menu />
          </button>
          <span>
            Recruitment examination <span className="muted">/</span> {active}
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
            <span className="environment">Demo environment</span>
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
